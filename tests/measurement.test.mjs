// Measurement plumbing: a real (redacted) Claude Code export, per-attempt attribution,
// run times, the local receiver and the round report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCostRecord } from "../tools/cost-record.mjs";
import { redact, startReceiver } from "../tools/telemetry/receive.mjs";
import { loadRound, summarise } from "../tools/bench/report.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPORT = join(REPO, "tests", "fixtures", "claude-code-otel.jsonl");
const temp = () => mkdtempSync(join(tmpdir(), "ctl-measure-"));
const put = (dir, name, value) => {
  writeFileSync(join(dir, name), JSON.stringify(value));
  return join(dir, name);
};

test("a real export matches the totals the CLI reported for that session", () => {
  const r = buildCostRecord({ task: "CVE-1", attempts: [{ attempt_id: "spike-claude", vendor: "claude-code", usage: EXPORT }] });
  assert.deepEqual(r.totals.tokens, { uncached_input: 4, cache_read: 39_328, cache_write: 11_951, output: 276, reasoning: null });
  assert.equal(r.totals.usd.known_amount, 0.10901);
});

test("attempts sharing one usage file are billed only for their own events", () => {
  const attempts = ["spike-claude", "other"].map((attempt_id) => ({ attempt_id, vendor: "claude-code", usage: EXPORT }));
  const r = buildCostRecord({ task: "CVE-1", attempts });
  assert.equal(r.totals.usd.known_amount, 0.10901);
  assert.equal(r.attempts[1].usd.basis, "unknown", "no events is unknown, not free");
});

test("a holdout failure or a human reject overrides VERIFIED", () => {
  const dir = temp();
  const verdict = put(dir, "v.json", { task_id: "CVE-1", overall: "VERIFIED" });
  const accepted = (extra) =>
    buildCostRecord({ task: "CVE-1", attempts: [{ attempt_id: "a", vendor: "claude-code", verdict, ...extra }] }).attempts[0].accepted;
  assert.equal(accepted({}), true);
  assert.equal(accepted({ holdout: put(dir, "h.json", { status: "FAIL" }) }), false);
  assert.equal(accepted({ review: put(dir, "r.json", { decision: "reject", human_minutes: 2 }) }), false);
});

test("run-task records times and the exit code, and hides the attempts folder from the agent", () => {
  const dir = temp();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "dir=[$CTL_ATTEMPTS_DIR] tags=$OTEL_RESOURCE_ATTRIBUTES"\nexit 3\n');
  chmodSync(join(bin, "claude"), 0o755);
  const run = spawnSync(join(REPO, "tools", "run-task.sh"), ["CVE-1", "a1", "claude"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CTL_ATTEMPTS_DIR: join(dir, "out") },
  });
  assert.equal(run.status, 3, run.stderr);
  assert.match(run.stdout, /dir=\[\] tags=ctl\.task_id=CVE-1,ctl\.attempt_id=a1/);
  const time = JSON.parse(readFileSync(join(dir, "out", "a1.time.json"), "utf8"));
  assert.equal(time.exit_code, 3);
  assert.ok(Date.parse(time.ended_at) >= Date.parse(time.started_at));
  assert.equal(existsSync(join(dir, ".ctl")), false);
});

test("the receiver writes exports and drops account identifiers", async () => {
  const out = join(temp(), "otel.jsonl");
  const server = await startReceiver(out, 0);
  const attributes = ["user.email", "organization.id", "x.session.id", "model"].map((key) => ({ key, value: { stringValue: "v" } }));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/logs`, { method: "POST", body: JSON.stringify({ attributes }) });
  server.close();
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).attributes.map((a) => a.key), ["model"]);
  assert.deepEqual(redact({ a: [1, { b: 2 }] }), { a: [1, { b: 2 }] });
});

test("the report says pending before review and undefined when nothing is accepted", () => {
  const dir = temp();
  const attempt = {
    task: "s1-cve", arm: "A0", task_id: "CVE-1", attempt_id: "spike-claude", vendor: "claude-code", usage: EXPORT,
    verdict: put(dir, "v.json", { task_id: "CVE-1", overall: "VERIFIED" }),
    holdout: put(dir, "h.json", { status: "PASS" }),
    review: join(dir, "r.json"),
  };
  assert.equal(summarise([attempt], 100)[0].accepted, null);
  put(dir, "r.json", { decision: "accept", human_minutes: 3 });
  assert.equal(Math.round(summarise([attempt], 100)[0].all_in_usd_per_accepted * 1000), 5109);
  assert.equal(summarise([attempt])[0].all_in_usd_per_accepted, null, "no rate, no all-in figure");
  put(dir, "r.json", { decision: "reject", human_minutes: 3 });
  assert.equal(summarise([attempt], 100)[0].all_in_usd_per_accepted, "undefined");
});

test("a round copied to another machine still finds its files", () => {
  const dir = temp();
  put(dir, "attempts.json", [{ attempt_id: "a", usage: "/elsewhere/round/otel.jsonl", verdict: "/elsewhere/round/a.verdict.json" }]);
  const [a] = loadRound(dir);
  assert.equal(a.usage, join(dir, "otel.jsonl"));
  assert.equal(a.verdict, join(dir, "a.verdict.json"));
});
