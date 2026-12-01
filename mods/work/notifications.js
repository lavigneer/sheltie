// GitHub's Notifications as a change signal for PR refreshes (#373, from the
// #372 spike). One conditional GET (If-None-Match with the last ETag) says
// whether the list changed; the repos of the notifications that did are the
// only ones whose PRs need a lookup. A 304 costs nothing against the rate limit
// (docs/notifications-poll-spike.md). The list only covers what the user is
// involved in, so work.js still looks every PR up in full every PR_FULL_MS.

import { firstLine, tool } from "./lib.js";
import { RETRY_MS } from "./polling.js";

// The advertised X-Poll-Interval is never shorter than this.
const MIN_INTERVAL_MS = 60_000;

/**
 * What one conditional GET found: a 304 (`status` only), or a 200 with the
 * first page of notifications (`items`: "id@updated_at" -> repo slug, lowercase,
 * or "" when the notification names none) and the ETag and poll interval.
 * @typedef {{ status: 304 } | { status: 200, etag: string | null, intervalMs: number, items: Map<string, string> }} Asked
 */

// The GET itself, through tool() so the rate limiter applies.
/** @param {string | null} etag @returns {Promise<Asked>} */
export async function askGitHub(etag) {
  const args = ["api", "-i"];
  if (etag) args.push("-H", `If-None-Match: ${etag}`);
  args.push("notifications");
  return parseAsk(await tool("gh", args));
}

// What `gh api -i notifications` answered ({ code, stdout, stderr }). gh exits 1
// on a 304 but still prints the headers, so the status line decides, not the
// exit code. Anything else that isn't a 200 throws.
/** @param {{ code: number, stdout?: string, stderr?: string }} r @returns {Asked} */
export function parseAsk(r) {
  const out = r.stdout ?? "";
  const split = out.search(/\r?\n\r?\n/);
  const head = split === -1 ? out : out.slice(0, split);
  const status = Number(/^HTTP\/\S+ (\d{3})/.exec(head)?.[1]);
  /** @type {Record<string, string>} */
  const h = {};
  for (const line of head.split(/\r?\n/).slice(1)) {
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (m) h[m[1].toLowerCase()] = m[2].trim();
  }
  const intervalS = Number(h["x-poll-interval"]);
  const intervalMs = Math.max(
    MIN_INTERVAL_MS,
    Number.isFinite(intervalS) ? intervalS * 1000 : 0,
  );
  if (status === 304) return { status };
  if (r.code !== 0 || status !== 200)
    throw new Error(
      firstLine(r.stderr) || `gh api notifications: HTTP ${status || "?"}`,
    );
  const body = JSON.parse(out.slice(split).replace(/^\r?\n\r?\n/, ""));
  return {
    status: 200,
    etag: h.etag ?? null,
    intervalMs,
    items: new Map(
      body.map((/** @type {any} */ n) => [
        `${n.id}@${n.updated_at}`,
        String(n.repository?.full_name ?? "").toLowerCase(),
      ]),
    ),
  };
}

// Which repos' notifications changed, asked at most once per advertised
// interval (and RETRY_MS after a failure). Holds the last ETag and the last
// page it saw, so a 200 is diffed against the one before it.
export class Notifications {
  /**
   * @param {{ ask?: typeof askGitHub, now?: () => number, retryMs?: number }} [opts]
   */
  constructor({ ask = askGitHub, now = Date.now, retryMs = RETRY_MS } = {}) {
    this.ask = ask;
    this.now = now;
    this.retryMs = retryMs;
    /** @type {string | null} */
    this.etag = null;
    /** @type {Map<string, string> | null} the last 200's page, null before one */
    this.seen = null;
    this.intervalMs = MIN_INTERVAL_MS;
    this.nextAt = 0;
    // Whether the answer is current: false before the first 200 and after a failure.
    this.known = false;
  }

  // The repos (lowercase slugs) whose notifications changed since the last
  // call, as a Set (empty when nothing did, or when not asked yet). null when
  // that isn't known: the first 200 (it sets the baseline), or a failed ask.
  /** @returns {Promise<Set<string> | null>} */
  async changed() {
    const now = this.now();
    if (now < this.nextAt) return this.known ? new Set() : null;
    /** @type {Asked} */
    let r;
    try {
      r = await this.ask(this.etag);
    } catch {
      this.known = false;
      this.nextAt = now + this.retryMs;
      return null;
    }
    if (r.status === 304) {
      this.known = true;
      this.nextAt = now + this.intervalMs;
      return new Set();
    }
    this.etag = r.etag;
    this.intervalMs = r.intervalMs;
    this.nextAt = now + this.intervalMs;
    const before = this.seen;
    this.seen = r.items;
    // The first 200 only sets the baseline: what changed before it is unknown.
    if (!before) {
      this.known = false;
      return null;
    }
    const changed = new Set();
    for (const [k, slug] of r.items) if (!before.has(k)) changed.add(slug);
    for (const [k, slug] of before) if (!r.items.has(k)) changed.add(slug);
    // A notification that names no repo can't say which PRs moved.
    if (changed.has("")) {
      this.known = false;
      return null;
    }
    this.known = true;
    return changed;
  }
}
