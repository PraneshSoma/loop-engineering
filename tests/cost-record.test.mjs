// Step 9: cost record normalisation and the cost-per-accepted-outcome join.
// Usage lines below are SYNTHETIC, shaped after the vendors' documented fields;
// confirm them against a real export in the telemetry spike (runbook step 0b).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCostRecord, normaliseClaudeCode, normaliseCodex } from "../tools/cost-record.mjs";

const otlp = (attrs, resource = {}) => ({
  resourceLogs: [
    {
      resource: { attributes: Object.entries(resource).map(([key, v]) => ({ key, value: { stringValue: v } })) },
      scopeLogs: [
        {
          logRecords: [
            {
              attributes: Object.entries({ "event.name": "api_request", ...attrs }).map(([key, v]) => ({
                key,
                value: typeof v === "number" ? { doubleValue: v } : { stringValue: v },
              })),
            },
          ],
        },
      ],
    },
  ],
});

const claudeLines = [
  otlp({ model: "claude-x", input_tokens: 1200, cache_read_tokens: 50_000, cache_creation_tokens: 4000, output_tokens: 900, cost_usd: 0.042 }, { "ctl.task_id": "CVE-1", "ctl.attempt_id": "a1" }),
  otlp({ model: "claude-x", input_tokens: 300, cache_read_tokens: 54_000, cache_creation_tokens: 0, output_tokens: 400, cost_usd: 0.018 }),
];
const codexLines = [
  { type: "thread.started", thread_id: "t1" },
  { type: "turn.completed", usage: { input_tokens: 24_763, cached_input_tokens: 24_448, output_tokens: 1200, reasoning_output_tokens: 700 } },
];

test("Claude Code: input_tokens excludes cache tokens, cost_usd is an estimate", () => {
  const n = normaliseClaudeCode(claudeLines);
  assert.deepEqual(n.tokens, { uncached_input: 1500, cache_read: 104_000, cache_write: 4000, output: 1300, reasoning: null });
  assert.deepEqual(n.usd, { amount: 0.06, currency: "USD", basis: "estimated" });
});

test("Codex: cached input is a subset of input, so it is subtracted, and there is no USD", () => {
  const n = normaliseCodex(codexLines);
  assert.equal(n.tokens.uncached_input, 315);
  assert.equal(n.tokens.cache_read, 24_448);
  assert.equal(n.tokens.reasoning, 700);
  assert.equal(n.usd, null);
});

// buildCostRecord skips usage files that do not exist on disk; these tests inject their contents.
const round = (n) => Math.round(n * 1e6) / 1e6;
const dir = mkdtempSync(join(tmpdir(), "ctl-cost-"));
const file = (name) => {
  writeFileSync(join(dir, name), "");
  return join(dir, name);
};

test("a failed attempt and a sub-agent are both counted in cost per accepted outcome", () => {
  const usage = { [file("c1.jsonl")]: claudeLines, [file("c2.jsonl")]: claudeLines.slice(1), [file("sub.jsonl")]: claudeLines.slice(1) };
  const paths = Object.keys(usage);
  const r = buildCostRecord({
    task: "CVE-1",
    attempts: [
      { attempt_id: "a1", vendor: "claude-code", usage: paths[0], verdict: "failed" },
      { attempt_id: "a2", vendor: "claude-code", usage: paths[1], verdict: "ok" },
      { attempt_id: "a2-sub", parent_attempt_id: "a2", vendor: "claude-code", usage: paths[2], verdict: null },
    ],
    readUsage: (p) => usage[p],
    readVerdict: (p) => ({ failed: { task_id: "CVE-1", overall: "FAILED" }, ok: { task_id: "CVE-1", overall: "VERIFIED" } })[p],
  });
  assert.equal(r.attempts.length, 3);
  assert.equal(r.accepted_outcomes, 1);
  assert.equal(r.totals.usd.known_amount, 0.096);
  assert.equal(r.cost_per_accepted_outcome.amount, 0.096, "the failed attempt and the sub-agent are both paid for");
});

test("Codex cost is unknown without a rate card, and the record refuses a misleading figure", () => {
  const usage = { [file("x1.jsonl")]: codexLines };
  const [path] = Object.keys(usage);
  const r = buildCostRecord({
    task: "CVE-1",
    attempts: [{ attempt_id: "x1", vendor: "codex", usage: path, verdict: "ok" }],
    readUsage: (p) => usage[p],
    readVerdict: () => ({ task_id: "CVE-1", overall: "VERIFIED" }),
  });
  assert.equal(r.attempts[0].usd.basis, "unknown");
  assert.equal(r.cost_per_accepted_outcome, null);
  assert.match(r.note, /unknown cost share/);
});

test("with a rate card, Codex cost is estimated from tokens", () => {
  const usage = { [file("x2.jsonl")]: [{ type: "session", model: "gpt-x" }, ...codexLines] };
  const [path] = Object.keys(usage);
  const prices = { as_of: "test-only", models: { "gpt-x": { input: 1, cached_input: 0.1, output: 10 } } };
  const r = buildCostRecord({
    task: "CVE-1",
    attempts: [{ attempt_id: "x1", vendor: "codex", usage: path, verdict: "ok" }],
    prices,
    readUsage: (p) => usage[p],
    readVerdict: () => ({ task_id: "CVE-1", overall: "VERIFIED" }),
  });
  assert.equal(r.attempts[0].usd.basis, "estimated");
  assert.equal(r.attempts[0].usd.amount, round((315 * 1 + 24_448 * 0.1 + 1200 * 10) / 1e6));
});

test("a verdict for a different task cannot be attached", () => {
  const usage = { [file("c3.jsonl")]: claudeLines };
  const [path] = Object.keys(usage);
  assert.throws(
    () =>
      buildCostRecord({
        task: "CVE-1",
        attempts: [{ attempt_id: "a1", vendor: "claude-code", usage: path, verdict: "v" }],
        readUsage: (p) => usage[p],
        readVerdict: () => ({ task_id: "CVE-2", overall: "VERIFIED" }),
      }),
    /verdict for CVE-2/,
  );
});

