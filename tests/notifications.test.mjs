// Notifications (#373): the conditional GET's answer, and which repos it says changed.
import assert from "node:assert/strict";
import { test } from "node:test";

const { Notifications, parseAsk } = await import("../src/notifications.js");

const page = (rows) =>
  rows.map(([id, updated, repo]) => ({
    id,
    updated_at: updated,
    repository: { full_name: repo },
  }));
// What a 200 of `rows` looks like from gh: headers, a blank line, the JSON body.
const ok = (rows, etag = 'W/"e1"') => ({
  code: 0,
  stdout: `HTTP/2.0 200 OK\nEtag: ${etag}\nX-Poll-Interval: 60\n\n${JSON.stringify(page(rows))}`,
  stderr: "",
});
const notModified = () => ({
  code: 1,
  stdout: `HTTP/2.0 304 Not Modified\nEtag: "e1"\nX-Poll-Interval: 60\n\n`,
  stderr: "gh: HTTP 304",
});

// A Notifications whose `ask` answers from `replies` (each an Error to throw, or
// a parsed Asked) and records the ETags it was sent; `clock.t` is its time.
function gate(replies) {
  const clock = { t: 0 };
  const sent = [];
  const n = new Notifications({
    now: () => clock.t,
    retryMs: 5_000,
    ask: async (etag) => {
      sent.push(etag);
      const r = replies.shift();
      if (r instanceof Error) throw r;
      return r;
    },
  });
  return { n, clock, sent, replies };
}
const ask200 = (rows, etag) => parseAsk(ok(rows, etag));

test("parseAsk: a 304 is not modified, even though gh exits 1", () => {
  assert.deepEqual(parseAsk(notModified()), { status: 304 });
});

test("parseAsk: a 200 gives the ETag, the poll interval and each item's repo", () => {
  const a = parseAsk(ok([[1, "t1", "Me/App"]], 'W/"x"'));
  assert.equal(a.status, 200);
  assert.equal(a.etag, 'W/"x"');
  assert.equal(a.intervalMs, 60_000);
  assert.deepEqual([...a.items], [["1@t1", "me/app"]]);
});

test("parseAsk: a failure (rate limit, HTTP error, bad body) throws", () => {
  assert.throws(() =>
    parseAsk({ code: 1, stdout: "", stderr: "gh: rate limited, retrying" }),
  );
  assert.throws(() =>
    parseAsk({ code: 1, stdout: "HTTP/2.0 502 Bad Gateway\n\n", stderr: "" }),
  );
  assert.throws(() =>
    parseAsk({ code: 0, stdout: "HTTP/2.0 200 OK\n\nnot json", stderr: "" }),
  );
});

test("Notifications: the first 200 only sets the baseline, so it's unknown", async () => {
  const { n, sent } = gate([ask200([[1, "t1", "me/app"]])]);
  assert.equal(await n.changed(), null);
  assert.deepEqual(sent, [null]);
});

test("Notifications: a 304 says nothing changed, and the next ask sends the ETag", async () => {
  const { n, clock, sent } = gate([
    ask200([[1, "t1", "me/app"]], "etag-1"),
    { status: 304 },
  ]);
  await n.changed();
  clock.t += 60_000;
  assert.deepEqual(await n.changed(), new Set());
  assert.equal(sent[1], "etag-1", "If-None-Match: the last 200's ETag");
});

test("Notifications: asks at most once per X-Poll-Interval", async () => {
  const { n, clock, sent } = gate([
    ask200([[1, "t1", "me/app"]]),
    { status: 304 },
  ]);
  await n.changed();
  clock.t += 59_999;
  assert.equal(await n.changed(), null, "too soon, and not known yet");
  clock.t += 1;
  assert.deepEqual(await n.changed(), new Set());
  clock.t += 30_000;
  assert.deepEqual(await n.changed(), new Set(), "throttled: no ask");
  assert.equal(sent.length, 2);
});

test("Notifications: a new or removed item names its repo as changed", async () => {
  const { n, clock } = gate([
    ask200([
      [1, "t1", "me/app"],
      [2, "t1", "me/lib"],
    ]),
    ask200(
      [
        [1, "t2", "me/app"], // updated
        [3, "t1", "Me/Other"], // new
      ],
      'W/"e2"',
    ),
    { status: 304 },
  ]);
  await n.changed();
  clock.t += 60_000;
  assert.deepEqual(
    await n.changed(),
    new Set(["me/app", "me/lib", "me/other"]),
    "updated (new version), removed (me/lib), and new",
  );
  clock.t += 60_000;
  assert.deepEqual(await n.changed(), new Set(), "already reported");
});

test("Notifications: a failed ask is unknown, and retried after RETRY_MS, not sooner", async () => {
  const { n, clock, sent } = gate([
    ask200([[1, "t1", "me/app"]]),
    new Error("offline"),
    { status: 304 },
  ]);
  await n.changed();
  clock.t += 60_000;
  assert.equal(await n.changed(), null, "failed");
  clock.t += 4_999;
  assert.equal(await n.changed(), null, "no ask before the retry");
  assert.equal(sent.length, 2);
  clock.t += 1;
  assert.deepEqual(await n.changed(), new Set(), "retried: known again");
  assert.equal(sent.length, 3);
});

test("Notifications: an item with no repo can't say what moved, so it's unknown", async () => {
  const { n, clock } = gate([
    ask200([[1, "t1", "me/app"]]),
    ask200([
      [1, "t1", "me/app"],
      [2, "t1", null],
    ]),
  ]);
  await n.changed();
  clock.t += 60_000;
  assert.equal(await n.changed(), null);
});
