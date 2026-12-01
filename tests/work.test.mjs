// joinWork: workFor's merge rules on plain data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { perRef } from "./fake-tools.mjs";

const { joinWork, openWork } = await import("../src/work.js");

// A tracker whose keys are "#<n>" in a branch name like "me/issue-<n>".
const tracker = {
  keysIn: (text) => [...text.matchAll(/issue-(\d+)/g)].map((m) => `#${m[1]}`),
};
const repo = { slug: "me/app", path: "/src/app", name: "app", tracker };
const state = (worktrees, branches) => ({
  repo,
  worktrees,
  branches: new Map(branches.map((b) => [b, { local: true }])),
});
const pr = (number, branch, slug = "me/app") => ({
  number,
  branch,
  slug,
  state: "OPEN",
});

test("joinWork: a branch in both the worktree and branch lists is one item", () => {
  const work = joinWork(
    ["#1", "#2"],
    [state([{ path: "/wt/1", branch: "issue-1" }], ["issue-1", "main"]), null],
  );
  assert.deepEqual(work.get("#1"), [
    { repo, branch: "issue-1", worktree: "/wt/1", pr: null },
  ]);
  assert.deepEqual(work.get("#2"), []);
});

test("joinWork: a linked PR already attached by branch is not added again", () => {
  const p = pr(7, "issue-1");
  const work = joinWork(
    ["#1"],
    [state([], ["issue-1"])],
    new Map([["#1", [{ slug: "ME/app", number: 7 }]]]),
    new Map([
      ["me/app#issue-1", p],
      ["ME/app#7", p],
    ]),
    [repo],
  );
  assert.deepEqual(work.get("#1"), [
    { repo, branch: "issue-1", worktree: null, pr: p },
  ]);
});

test("joinWork: a linked PR with no local branch is its own item", () => {
  const p = pr(9, "other-fix", "me/lib");
  const work = joinWork(
    ["#1"],
    [],
    new Map([["#1", [{ slug: "me/lib", number: 9 }]]]),
    new Map([["me/lib#9", p]]),
    [repo],
  );
  assert.deepEqual(work.get("#1"), [
    {
      repo: { path: null, name: "lib", slug: "me/lib" },
      branch: "other-fix",
      worktree: null,
      pr: p,
    },
  ]);
});

test("joinWork: a failed lookup leaves the item without a PR and adds nothing", () => {
  const work = joinWork(
    ["#1"],
    [state([], ["issue-1"])],
    new Map([["#1", [{ slug: "me/app", number: 3 }]]]),
    new Map(),
    [repo],
  );
  assert.deepEqual(work.get("#1"), [
    { repo, branch: "issue-1", worktree: null, pr: null },
  ]);
});

// WorkStore: due/refresh and join on fake sources and a fake clock.
const {
  WorkStore,
  PR_MS,
  PR_FULL_MS,
  ACTIVE_PR_MS,
  TICKET_MS,
  RETRY_MS,
  SWEEP_MS,
  sweepOffset,
} = await import("../src/work.js");

function fakeStore({ prs = {}, linked = {} } = {}) {
  let t = 0;
  const calls = { pr: [], linked: 0, view: 0 };
  const store = new WorkStore({
    now: () => t,
    sources: {
      repoState: async () => ({
        worktrees: [{ path: "/wt/1", branch: "issue-1" }],
        branches: new Map([["issue-1", { local: true }]]),
        mainBranch: "main",
        linked: [],
      }),
      prDetailsMany: perRef(async (slug, ref, was) => {
        calls.pr.push([slug, ref, was?.number ?? null]);
        const v = prs[ref];
        if (v instanceof Error) throw v;
        return v ?? null;
      }),
    },
  });
  const trk = {
    ...tracker,
    viewMany: async (ks) => {
      calls.view++;
      return new Map(ks.map((k) => [k, { key: k }]));
    },
    linkedPRs: async (ks) => {
      calls.linked++;
      return new Map(ks.flatMap((k) => (linked[k] ? [[k, linked[k]]] : [])));
    },
  };
  const keys = new Map([["#1", trk]]);
  return { store, keys, calls, tick: (ms) => (t += ms) };
}

// The due tickets are viewed in one call per tracker (viewMany), and a failed
// call fails each of its keys (a failed lookup is never "no ticket").
test("WorkStore.refresh: one viewMany per tracker; a failed one fails its keys", async () => {
  const asked = [];
  const trackerOf = (fail) => ({
    ...tracker,
    linkedPRs: async () => new Map(),
    viewMany: async (ks) => {
      asked.push(ks);
      return new Map(
        ks.map((k) => [k, fail ? new Error("gh unreachable") : { key: k }]),
      );
    },
  });
  const store = new WorkStore({
    now: () => 0,
    sources: {
      repoState: async () => ({
        worktrees: [],
        branches: new Map(),
        mainBranch: "main",
        linked: [],
      }),
      prDetailsMany: perRef(async () => null),
    },
  });
  const ok = trackerOf(false);
  const down = trackerOf(true);
  await store.refresh(
    new Map([
      ["#1", ok],
      ["#2", ok],
      ["#3", down],
    ]),
    { view: true },
  );
  assert.deepEqual(
    asked.map((ks) => ks.sort()),
    [["#1", "#2"], ["#3"]],
  );
  assert.equal(store.tickets.get("#1").state, "found");
  assert.equal(store.tickets.get("#3").state, "failed");
});

test("WorkStore: looks up only what is due, by the freshness rules", async () => {
  const open = {
    ...pr(3, "issue-1"),
    checks: "passed",
    mergeable: "MERGEABLE",
  };
  const f = fakeStore({ prs: { "issue-1": open } });
  await f.store.scan([repo]);
  await f.store.refresh(f.keys, { view: true });
  assert.deepEqual(f.calls.pr, [["me/app", "issue-1", null]]);
  assert.equal(f.calls.view, 1);
  f.tick(PR_MS - 1);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.pr.length, 1);
  f.tick(2);
  await f.store.refresh(f.keys, { view: true });
  // Passes the last details on (prDetails' carry-over).
  assert.deepEqual(f.calls.pr[1], ["me/app", "issue-1", 3]);
  assert.equal(f.calls.view, 1);
  assert.equal(f.calls.linked, 1);
  f.tick(TICKET_MS);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.view, 2);
  assert.equal(f.calls.linked, 2);
  await f.store.refresh(f.keys, { force: true });
  assert.equal(f.calls.pr.length, 4);
});

// A probe for fakeStore's PRs: each ref answered from `at` (its number and
// updatedAt), and counted in `probes`.
const probeSource = (at, probes) => async (_slug, refs) => {
  probes.push(refs);
  return new Map(
    refs.map((r) => [
      r,
      at === null ? null : { number: 3, updatedAt: at, state: "OPEN" },
    ]),
  );
};

test("WorkStore: a quiet PR the probe finds unchanged is confirmed, not looked up in full", async () => {
  const open = {
    ...pr(3, "issue-1"),
    checks: "passed",
    mergeable: "MERGEABLE",
    updatedAt: "t1",
  };
  const f = fakeStore({ prs: { "issue-1": open } });
  const probes = [];
  f.store.sources.prProbeMany = probeSource("t1", probes);
  await f.store.scan([repo]);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.pr.length, 1);
  f.tick(PR_MS + 1);
  await f.store.refresh(f.keys, { view: true });
  assert.deepEqual(probes, [["issue-1"]]);
  assert.equal(f.calls.pr.length, 1, "unchanged: not looked up in full");
  assert.equal(f.store.prEntry(repo, "issue-1").state, "found");
  assert.equal(f.store.prEntry(repo, "issue-1").value.number, 3);
  // Still confirmed by probes, until PR_FULL_MS since its last full lookup.
  f.tick(PR_FULL_MS);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.pr.length, 2, "the ceiling: a full lookup again");
});

test("WorkStore: a probe that shows a new updatedAt, or fails, means a full lookup", async () => {
  const open = {
    ...pr(3, "issue-1"),
    checks: "passed",
    mergeable: "MERGEABLE",
    updatedAt: "t1",
  };
  const f = fakeStore({ prs: { "issue-1": open } });
  await f.store.scan([repo]);
  f.store.sources.prProbeMany = probeSource("t1", []);
  await f.store.refresh(f.keys, { view: true });
  f.store.sources.prProbeMany = probeSource("t2", []);
  f.tick(PR_MS + 1);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.pr.length, 2, "a new updatedAt");
  f.store.sources.prProbeMany = async () => {
    throw new Error("offline");
  };
  f.tick(PR_MS + 1);
  await f.store.refresh(f.keys, { view: true });
  assert.equal(f.calls.pr.length, 3, "a failed probe");
});

test("WorkStore: an active PR, or a forced refresh, is never probed", async () => {
  const pending = {
    ...pr(3, "issue-1"),
    checks: "pending",
    mergeable: "MERGEABLE",
    updatedAt: "t1",
  };
  const f = fakeStore({ prs: { "issue-1": pending } });
  const probes = [];
  f.store.sources.prProbeMany = probeSource("t1", probes);
  await f.store.scan([repo]);
  await f.store.refresh(f.keys);
  f.tick(ACTIVE_PR_MS + 1);
  await f.store.refresh(f.keys);
  assert.equal(f.calls.pr.length, 2, "checks pending: looked up in full");
  assert.deepEqual(probes, [], "and not probed");
  await f.store.refresh(f.keys, { force: true });
  assert.equal(f.calls.pr.length, 3);
  assert.deepEqual(probes, [], "forced: not probed");
});

test("WorkStore: only a PR whose CI is pending gets the 20 s poll; approved, auto-merge or conflicting ones are probed every PR_MS", async () => {
  const base = {
    ...pr(3, "issue-1"),
    checks: "passed",
    mergeable: "MERGEABLE",
  };
  for (const [label, change] of [
    ["approved", { review: "APPROVED" }],
    ["auto-merge", { autoMerge: true }],
    ["conflicting", { mergeable: "CONFLICTING" }],
  ]) {
    const f = fakeStore({
      prs: { "issue-1": { ...base, ...change, updatedAt: "t1" } },
    });
    const probes = [];
    f.store.sources.prProbeMany = probeSource("t1", probes);
    await f.store.scan([repo]);
    await f.store.refresh(f.keys);
    f.tick(ACTIVE_PR_MS + 1);
    await f.store.refresh(f.keys);
    assert.equal(f.calls.pr.length, 1, `${label}: not due at 20 s`);
    f.tick(PR_MS - ACTIVE_PR_MS);
    await f.store.refresh(f.keys);
    assert.deepEqual(probes, [["issue-1"]], `${label}: probed at PR_MS`);
    assert.equal(f.calls.pr.length, 1, `${label}: unchanged, not looked up`);
  }
});

test("WorkStore: an active PR is due sooner; a failure is retried and keeps the value", async () => {
  const f = fakeStore({
    prs: { "issue-1": { ...pr(3, "issue-1"), checks: "pending" } },
  });
  await f.store.scan([repo]);
  await f.store.refresh(f.keys);
  f.tick(ACTIVE_PR_MS + 1);
  await f.store.refresh(f.keys);
  assert.equal(f.calls.pr.length, 2);
  f.store.sources.prDetailsMany = perRef(async () => {
    throw new Error("offline");
  });
  f.tick(ACTIVE_PR_MS + 1);
  await f.store.refresh(f.keys);
  const entry = f.store.prEntry(repo, "issue-1");
  assert.equal(entry.state, "failed");
  assert.equal(entry.value.number, 3);
  assert.equal(f.store.snapshot(["#1"]).get("#1")[0].pr.number, 3);
  f.store.sources.prDetailsMany = perRef(async () => pr(3, "issue-1"));
  f.tick(RETRY_MS - ACTIVE_PR_MS);
  await f.store.refresh(f.keys);
  assert.equal(f.store.prEntry(repo, "issue-1").state, "failed");
  f.tick(ACTIVE_PR_MS + 1);
  await f.store.refresh(f.keys);
  assert.equal(f.store.prEntry(repo, "issue-1").state, "found");
});

test("WorkStore: a tracker-linked PR joins the worktree with its branch", async () => {
  const linkedPr = { ...pr(9, "issue-1") };
  const f = fakeStore({
    prs: { 9: linkedPr },
    linked: { "#1": [{ slug: "me/app", number: 9 }] },
  });
  await f.store.scan([repo]);
  const told = [];
  await f.store.refresh(f.keys, { onPR: (ref, was) => told.push([ref, was]) });
  assert.deepEqual(told, [
    ["me/app#issue-1", null],
    ["me/app#9", null],
  ]);
  assert.deepEqual(f.store.snapshot(["#1"]).get("#1"), [
    { repo, branch: "issue-1", worktree: "/wt/1", pr: linkedPr },
  ]);
});

test("openWork: only a merged or closed PR ends a work item", () => {
  const item = (state) => ({
    repo,
    branch: "issue-1",
    worktree: null,
    pr: state && { ...pr(1, "issue-1"), state },
  });
  const open = [item(null), item("OPEN")];
  assert.deepEqual(openWork([...open, item("MERGED"), item("CLOSED")]), open);
});

test("openWork besides this item: the ticket stays open while other work remains", () => {
  const self = { path: "/wt/1", repo, branch: "issue-1" };
  const own = { ...pr(1, "issue-1"), state: "MERGED" };
  const here = { repo, branch: "issue-1", worktree: "/wt/1", pr: own };
  const other = { slug: "me/api", path: "/src/api", name: "api", tracker };
  const elsewhere = { slug: "me/app", path: null, name: "app", tracker };
  const otherRepo = {
    repo: other,
    branch: "issue-1",
    worktree: null,
    pr: null,
  };
  const otherMachine = {
    repo: elsewhere,
    branch: "issue-1-b",
    worktree: null,
    pr: { ...pr(2, "issue-1-b"), state: "OPEN" },
  };
  const fork = {
    repo: elsewhere,
    branch: null,
    worktree: null,
    pr: { ...pr(3, "issue-1", "you/app"), state: "OPEN" },
  };
  // This item, also seen as its PR only (linked by the tracker).
  const samePr = {
    repo: elsewhere,
    branch: null,
    worktree: null,
    pr: { ...own, state: "OPEN" }, // a stale lookup
  };
  assert.deepEqual(openWork([here, samePr], self, own), []);
  for (const w of [otherRepo, otherMachine, fork])
    assert.deepEqual(openWork([here, samePr, w], self, own), [w]);
});

test("WorkStore: snapshot is reused until a scan or lookup changes what is known", async () => {
  const f = fakeStore({ prs: { "issue-1": pr(3, "issue-1") } });
  let joins = 0;
  const join = f.store.join.bind(f.store);
  f.store.join = () => {
    joins++;
    return join();
  };
  await f.store.scan([repo]);
  const before = f.store.snapshot(["#1"]);
  f.store.snapshot(["#1"]);
  f.store.snapshot(["#2"]);
  assert.equal(joins, 1);
  assert.equal(before.get("#1")[0].pr, null);
  assert.deepEqual(f.store.snapshot(["#2"]).get("#2"), []);
  await f.store.refresh(f.keys);
  const after = f.store.snapshot(["#1"]);
  assert.equal(after.get("#1")[0].pr.number, 3);
  const n = joins;
  await f.store.scan([repo]);
  f.store.snapshot(["#1"]);
  assert.equal(joins, n + 1);
});

test("WorkStore: warm rebuilds a stale snapshot so a render only reads it", async () => {
  const f = fakeStore({ prs: { "issue-1": pr(3, "issue-1") } });
  await f.store.scan([repo]);
  f.store.warm();
  const n = f.store.rebuilds;
  assert.equal(n, 1);
  f.store.warm();
  f.store.snapshot(["#1"]);
  assert.equal(f.store.rebuilds, n);
  await f.store.refresh(f.keys);
  f.store.warm();
  const warmed = f.store.rebuilds;
  assert.equal(f.store.snapshot(["#1"]).get("#1")[0].pr.number, 3);
  assert.equal(f.store.rebuilds, warmed);
});

test("WorkStore: a linked-PR lookup rebuilds the snapshot before a render can read it", async () => {
  const f = fakeStore({ prs: { "issue-1": pr(3, "issue-1") } });
  await f.store.scan([repo]);
  f.store.warm();
  let stale = null;
  await f.store.refresh(f.keys, {
    onLinked: () => {
      const n = f.store.rebuilds;
      f.store.snapshot(["#1"]);
      stale = f.store.rebuilds !== n;
    },
  });
  assert.equal(stale, false);
});

test("joinWork: a branch naming no ticket takes the one its PR's title names", () => {
  const p = { ...pr(4, "fix-login"), title: "Fix login (issue-3)", body: "" };
  const work = joinWork(
    null,
    [state([{ path: "/wt/x", branch: "fix-login" }], ["fix-login"])],
    new Map(),
    new Map([["me/app#fix-login", p]]),
    [repo],
  );
  assert.deepEqual(work.get("#3"), [
    { repo, branch: "fix-login", worktree: "/wt/x", pr: p },
  ]);
});

test("joinWork: a PR's body is asked only when its title names no ticket", () => {
  const p = {
    ...pr(4, "fix-login"),
    title: "Fix issue-5 login",
    body: "see issue-6",
  };
  const q = { ...pr(5, "tidy"), title: "Tidy", body: "Closes issue-6" };
  const work = joinWork(
    null,
    [state([], ["fix-login", "tidy"])],
    new Map(),
    new Map([
      ["me/app#fix-login", p],
      ["me/app#tidy", q],
    ]),
    [repo],
  );
  assert.deepEqual(
    work.get("#5").map((i) => i.branch),
    ["fix-login"],
  );
  assert.deepEqual(
    work.get("#6").map((i) => i.branch),
    ["tidy"],
  );
});

test("joinWork: a branch naming no ticket, with no PR known, is no one's work", () => {
  const work = joinWork(null, [state([], ["fix-login"])]);
  assert.equal(work.size, 0);
});

// WorkStore.rowFor: a worktree's ticket, PR and work, resolved in one place.
const named = { ...repo, tracker: { ...tracker, labelOf: (k) => k } };

test("WorkStore.rowFor: a worktree takes its ticket's linked PR when its branch has none", async () => {
  const linkedPr = pr(9, "issue-1");
  const f = fakeStore({
    prs: { 9: linkedPr },
    linked: { "#1": [{ slug: "me/app", number: 9 }] },
  });
  await f.store.scan([named]);
  await f.store.refresh(f.keys);
  const w = { path: "/wt/1", repo: named, branch: "issue-1" };
  const row = f.store.rowFor(w);
  assert.equal(row.handle?.key, "#1");
  assert.equal(row.pr, linkedPr);
  assert.deepEqual(
    row.items.map((i) => i.worktree),
    ["/wt/1"],
  );
  assert.ok(f.store.ownsPR(w, "me/app#9", linkedPr));
  assert.ok(!f.store.ownsPR(w, "me/app#8", pr(8, "other")));
});

test("WorkStore.adopt: a branch naming no ticket takes the one its PR names", async () => {
  const p = { ...pr(4, "fix-login"), title: "Fix login (issue-3)" };
  const store = new WorkStore({
    sources: {
      repoState: async () => ({
        worktrees: [{ path: "/wt/x", branch: "fix-login" }],
        branches: new Map([["fix-login", { local: true }]]),
        mainBranch: "main",
        linked: [],
      }),
      prDetailsMany: perRef(async () => p),
    },
  });
  await store.scan([named]);
  const rows = [
    { path: "/wt/x", repo: named, branch: "fix-login", handle: null },
  ];
  assert.equal(store.rowFor(rows[0]).handle, null);
  await store.refresh(new Map(), { branches: rows });
  assert.ok(!store.adopt(rows, "me/app#other", p));
  assert.ok(!store.adopt(rows, "me/app#fix-login", null));
  assert.ok(store.adopt(rows, "me/app#fix-login", p));
  assert.equal(rows[0].handle?.key, "#3");
  assert.equal(store.rowFor(rows[0]).pr, p);
});

// WorkStore.scan: a repo whose .git was not touched keeps its last state, so
// only the repos the find reports (and the periodic sweep) cost git calls.
test("WorkStore.scan: an untouched repo is not read again; a touched one is; a sweep reads all", async () => {
  let t = 1_000_000;
  let touched = null; // null: nothing to say (a sweep)
  const reads = [];
  const store = new WorkStore({
    now: () => t,
    sources: {
      repoState: async (repo) => {
        reads.push(repo.path);
        return {
          worktrees: [],
          branches: new Map([[`b-${repo.path}`, { local: true }]]),
          mainBranch: "main",
          linked: [],
        };
      },
      touched: async () => touched,
    },
  });
  const a = { path: "/r/a", name: "a", slug: null };
  const b = { path: "/r/b", name: "b", slug: null };
  const repos = [a, b];

  await store.scan(repos); // the first scan reads every repo
  assert.deepEqual(reads, ["/r/a", "/r/b"]);

  t += 30_000;
  touched = new Set(["/r/a"]);
  const version = store.version;
  await store.scan(repos);
  assert.deepEqual(reads, ["/r/a", "/r/b", "/r/a"], "only the touched repo");
  assert.equal(store.version, version, "the same state changes nothing");
  assert.deepEqual([...store.states[1].branches.keys()], ["b-/r/b"]);

  // Nothing touched: a repo is read only if its own sweep has come due.
  t += 30_000;
  touched = new Set();
  const dueNow = repos
    .filter((r) => store.sweepAt.get(r.path) <= t)
    .map((r) => r.path);
  await store.scan(repos);
  assert.deepEqual(reads.slice(3), dueNow, "only the repos whose sweep is due");

  t += SWEEP_MS;
  touched = new Set();
  const before = reads.length;
  await store.scan(repos);
  assert.deepEqual(
    reads.slice(before).sort(),
    ["/r/a", "/r/b"],
    "a SWEEP_MS later, every repo's sweep is due again",
  );
});

// The sweeps of many repos are phased by path: each repo is read once per
// SWEEP_MS, and no single refresh tick reads them all.
test("WorkStore.scan: sweeps of many repos spread over the window, not one tick", async () => {
  let t = 1_000_000;
  const perTick = new Map();
  const store = new WorkStore({
    now: () => t,
    sources: {
      repoState: async () => {
        perTick.set(t, (perTick.get(t) ?? 0) + 1);
        return {
          worktrees: [],
          branches: new Map(),
          mainBranch: "main",
          linked: [],
        };
      },
      touched: async () => new Set(),
    },
  });
  const repos = Array.from({ length: 20 }, (_, i) => ({
    path: `/r/repo${i}`,
    name: `repo${i}`,
    slug: null,
  }));
  await store.scan(repos); // startup: every repo once
  perTick.clear();
  for (let k = 0; k < SWEEP_MS / 30_000; k++) {
    t += 30_000;
    await store.scan(repos);
  }
  const reads = [...perTick.values()].reduce((a, b) => a + b, 0);
  assert.equal(reads, repos.length, "each repo is swept once in the window");
  assert.ok(Math.max(...perTick.values()) < repos.length / 2, "not one burst");
  assert.ok(
    repos.every((r) => sweepOffset(r.path) < SWEEP_MS),
    "each phase falls inside the window",
  );
});
