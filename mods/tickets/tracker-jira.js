// Jira (Cloud or Server/Data Center) through jira-cli. Keys look like WEB-142
// and are their own branch part. Settings: C.jira.

import { firstLine, must, NOT_FOUND, pool, tool } from "./lib.js";

// Keys looked up in one search (viewMany): jira-cli pages 100 at a time.
export const KEYS_PER_SEARCH = 50;

// A tracker using settings `s` (the global ones, or a repo's: config.js).
/** @param {import("./config.js").Settings} s @returns {import("./types.js").Tracker} */
export function create(s) {
  const name = "jira";

  /** @param {any} i */
  const ticketOf = (i) => ({
    key: i.key,
    label: i.key,
    ref: i.key,
    summary: i.fields?.summary ?? "",
    status: i.fields?.status?.name ?? "",
    components: (i.fields?.components ?? []).map(
      (/** @type {any} */ c) => c.name,
    ),
    labels: i.fields?.labels ?? [],
    project: i.key.split("-")[0],
    repo: null,
  });

  async function list() {
    const out = await must(
      "jira",
      [
        "issue",
        "list",
        "--raw",
        "--jql",
        s.jira.jql,
        "--order-by",
        "updated",
        "--paginate",
        "0:100",
      ],
      "jira issue list",
    );
    return JSON.parse(out || "[]").map(ticketOf);
  }

  // Each of `keys` as view(key) gives it, from one search per KEYS_PER_SEARCH
  // keys (`key in (...)`): Map key -> ticket, null for none (a key the search
  // doesn't return), or an Error for a failed search.
  /** @param {string[]} keys @returns {Promise<Map<string, import("./types.js").TrackerTicket | Error | null>>} */
  async function viewMany(keys) {
    /** @type {Map<string, any>} */
    const out = new Map();
    /** @type {Promise<void>[]} */
    const searches = [];
    for (let at = 0; at < keys.length; at += KEYS_PER_SEARCH) {
      const chunk = keys.slice(at, at + KEYS_PER_SEARCH);
      searches.push(
        (async () => {
          try {
            const r = await tool("jira", [
              "issue",
              "list",
              "--raw",
              "--jql",
              `key in (${chunk.join(", ")})`,
              "--paginate",
              "0:100",
            ]);
            if (r.code !== 0)
              throw new Error(
                firstLine(r.stderr) ||
                  firstLine(r.stdout) ||
                  "jira issue list failed",
              );
            const found = new Map(
              JSON.parse(r.stdout || "[]").map((/** @type {any} */ i) => [
                i.key,
                ticketOf(i),
              ]),
            );
            for (const k of chunk) out.set(k, found.get(k) ?? null);
          } catch (/** @type {any} */ e) {
            for (const k of chunk)
              out.set(k, NOT_FOUND.test(e.message) ? null : e);
          }
        })(),
      );
    }
    await Promise.all(searches);
    return new Map(keys.map((k) => [k, out.get(k)]));
  }

  /** @param {string} key */
  async function view(key) {
    const r = await tool("jira", ["issue", "view", key, "--raw"]);
    if (r.code !== 0) {
      const why = firstLine(r.stderr) || firstLine(r.stdout);
      if (NOT_FOUND.test(why)) return null;
      throw new Error(why || `jira issue view ${key} failed`);
    }
    return ticketOf(JSON.parse(r.stdout));
  }

  // Moves the ticket for workflow step "start" | "review" | "done" (the
  // transitions in s.jira), unless it's already in that state. Returns a note,
  // or null when there's nothing to do. Only steps that a click runs reach
  // here, so the move is urgent (lib.js).
  /** @param {string} key @param {"start" | "review" | "done"} step @param {string | null} [status] */
  async function move(key, step, status = null) {
    const to = s.jira.transitions?.[step];
    if (!to || status === to) return null;
    const resolution = step === "done" ? s.jira.resolution : null;
    const r = await tool(
      "jira",
      [
        "issue",
        "move",
        key,
        to,
        ...(resolution ? ["--resolution", resolution] : []),
      ],
      { urgent: true },
    );
    if (r.code !== 0) {
      // jira-cli says which transition names it accepts on a later line; the
      // first line alone doesn't tell the user what to put in transitions.
      const why =
        firstLine(r.stderr) || firstLine(r.stdout) || "jira issue move failed";
      const available = `${r.stderr}\n${r.stdout}`.match(
        /Available states for issue \S+: (.+)/,
      )?.[1];
      throw new Error(
        `${key} → ${to}: ${why}${available ? ` (available: ${available})` : ""}`,
      );
    }
    return `${key} → ${to}`;
  }

  // Where to see the ticket. The work report asks for every row on each poll,
  // so only a click (`urgent`, lib.js) gets past a rate-limit backoff.
  /** @param {string} key @param {boolean} [urgent] */
  async function url(key, urgent = false) {
    const r = await tool("jira", ["open", key, "--no-browser"], {
      urgent,
    }).catch(() => null);
    return r?.code === 0 ? r.stdout.trim() || null : null;
  }

  /** @param {string} key */
  const viewCommand = (key) => `jira issue view ${key} --plain --comments 20`;
  /** @param {string} key */
  const labelOf = (key) => key;

  // Jira keys in a branch name or PR text: "me/WEB-142-fix" -> ["WEB-142"].
  /** @param {string | null | undefined} text */
  const keysIn = (text) => [
    ...new Set(
      (text || "").toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [],
    ),
  ];

  // The orgs/users to search for PRs: s.githubOwners plus owners of known repos.
  /** @param {{ slug?: string | null }[]} repos */
  function owners(repos) {
    const all = new Set(s.githubOwners);
    for (const r of repos) if (r.slug) all.add(r.slug.split("/")[0]);
    for (const rule of s.repoRules)
      if (/^[^/~][^/]*\/[^/]+$/.test(rule.repo ?? ""))
        all.add(rule.repo.split("/")[0]);
    return [...all];
  }

  // PRs that mention each key (title or body), across those owners:
  // Map key -> [{ slug, number }].
  /** @param {string[]} keys @param {{ slug?: string | null }[]} repos */
  async function linkedPRs(keys, repos) {
    /** @type {Map<string, { slug: string, number: number }[]>} */
    const out = new Map(keys.map((k) => [k, []]));
    const who = owners(repos);
    if (!keys.length || !who.length) return out;
    /** @type {string[][]} */
    const chunks = [];
    for (let i = 0; i < keys.length; i += 6) chunks.push(keys.slice(i, i + 6));
    const found = await pool(
      chunks.map((chunk) => async () => {
        const args = [
          "search",
          "prs",
          // Bare keys: ticket keys are single tokens, and GitHub search
          // returns nothing when quoted terms are OR-ed together.
          chunk.join(" OR "),
          "--limit",
          "100",
          "--json",
          "number,title,body,repository",
        ];
        for (const o of who) args.push("--owner", o);
        return JSON.parse(await must("gh", args, "gh search prs"));
      }),
      2,
    );
    for (const p of found.flat().filter(Boolean)) {
      const mentioned = keysIn(`${p.title}\n${p.body ?? ""}`);
      for (const k of keys)
        if (mentioned.includes(k))
          out
            .get(k)
            ?.push({ slug: p.repository?.nameWithOwner, number: p.number });
    }
    return out;
  }

  // Jira has no repo of its own: repoRules decide.
  const suggest = () => [];

  return {
    name,
    list,
    view,
    move,
    url,
    viewCommand,
    labelOf,
    keysIn,
    linkedPRs,
    viewMany,
    suggest,
  };
}
