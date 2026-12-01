// demo/state.sh's state_set: parallel writers lose no update, and a writer
// killed while it holds the lock doesn't block the next. The fake gh runs
// state_tick before every call, so the mods' concurrent calls all queue on
// this lock.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { root } from "./demo.mjs";

const run = promisify(execFile);

// A demo folder whose state.json is { n: 0 }.
function demoFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-state-"));
  fs.writeFileSync(path.join(dir, "state.json"), '{"n":0}');
  return dir;
}

// Runs `script` with state.sh sourced and HERDR_DEMO set to dir.
const sourced = (dir, script) =>
  run("bash", ["-c", `. "$0"; ${script}`, path.join(root, "demo/state.sh")], {
    env: { ...process.env, HERDR_DEMO: dir },
  });

test("state_set: parallel writers lose no update", async () => {
  const dir = demoFolder();
  const writers = Array.from({ length: 30 }, () =>
    sourced(dir, "state_set '.n += 1'"),
  );
  await Promise.all(writers);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "state.json"))).n, 30);
});

test("state_set: a writer killed while holding the lock does not block the next", async () => {
  const dir = demoFolder();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "fake-jq-"));
  // A jq that reports its pid on stderr, then hangs, so the writer holds the lock.
  fs.writeFileSync(
    path.join(bin, "jq"),
    "#!/bin/sh\necho $$ >&2\nexec sleep 600\n",
    { mode: 0o755 },
  );
  const writer = spawn(
    "bash",
    ["-c", `. "$0"; state_set '.n += 1'`, path.join(root, "demo/state.sh")],
    {
      env: {
        ...process.env,
        HERDR_DEMO: dir,
        PATH: `${bin}:${process.env.PATH}`,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const jqPid = Number(
    await new Promise((resolve) => writer.stderr.once("data", resolve)),
  );
  const exited = once(writer, "exit");
  process.kill(jqPid, "SIGKILL");
  writer.kill("SIGKILL");
  await exited;
  await sourced(dir, "state_set '.n += 1'");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "state.json"))).n, 1);
});
