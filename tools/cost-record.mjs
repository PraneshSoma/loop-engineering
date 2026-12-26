#!/usr/bin/env node
// Builds a Task Cost Record: every attempt at a task, failed ones included, joined to
// the ctl-verify verdict for that attempt. Usage comes from the vendor (never the agent).
//
//   node tools/cost-record.mjs --task CVE-1 --attempts attempts.json [--prices config/prices.json]
//        [--max-unknown-share 0.3] [--out cost.json]
//
// attempts.json: [{ "attempt_id": "a1", "parent_attempt_id": null, "vendor": "claude-code" | "codex",
//                   "usage": "<file>", "verdict": "<verdict.json or null>",
//                   "holdout": "<run-holdout result>", "time": "<attempt>.time.json", "review": "<attempt>.review.json" }]
// The last three are optional. An attempt is accepted only when its verdict is VERIFIED and
// neither the holdout nor the human review rejected it.
//
// Normalisation, per vendor (the main cross-vendor trap):
// - claude-code: Claude Code OTel api_request events. input_tokens EXCLUDES cache tokens;
//   cost_usd is the client's own estimate, so basis = "estimated".
// - codex: `codex exec --json` turn.completed usage. cached_input_tokens is treated as a
//   SUBSET of input_tokens (assumption until checked against a billing export). Codex reports
//   no USD, so cost comes from the rate card (basis "estimated") or is "unknown".
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const zeroTokens = () => ({ uncached_input: 0, cache_read: 0, cache_write: 0, output: 0, reasoning: null });

function addTokens(into, from) {
  for (const key of ["uncached_input", "cache_read", "cache_write", "output"]) into[key] += from[key] ?? 0;
  if (from.reasoning != null) into.reasoning = (into.reasoning ?? 0) + from.reasoning;
  return into;
}

function jsonLines(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

const attrValue = (v) => v?.stringValue ?? v?.intValue ?? v?.doubleValue ?? v?.boolValue ?? v;
const flattenAttrs = (attrs) =>
  Array.isArray(attrs) ? Object.fromEntries(attrs.map((a) => [a.key, attrValue(a.value)])) : attrs ?? {};

// Accepts OTLP/JSON log exports (resourceLogs → scopeLogs → logRecords) and flat
// {"event": "...", "attributes": {...}} lines. The OTLP shape was confirmed against a live
// Claude Code 2.1.358 export (tests/fixtures/claude-code-otel.jsonl).
function claudeApiRequests(lines) {
  const events = [];
  for (const line of lines) {
    if (line.resourceLogs) {
      for (const rl of line.resourceLogs) {
        const resource = flattenAttrs(rl.resource?.attributes);
        for (const sl of rl.scopeLogs ?? []) {
          for (const record of sl.logRecords ?? []) {
            const attrs = flattenAttrs(record.attributes);
            const name = attrs["event.name"] ?? attrValue(record.body);
            if (String(name).endsWith("api_request")) events.push({ ...resource, ...attrs });
          }
        }
      }
    } else if (String(line.event ?? line.name).endsWith("api_request")) {
      events.push(line.attributes ?? line);
    }
  }
  return events;
}

// A collector writes every attempt to one file, so events tagged for another attempt or task
// must be skipped. Otherwise each attempt is billed for all of them.
const belongsTo = (event, { task, attempt }) =>
  (attempt === undefined || (event["ctl.attempt_id"] ?? attempt) === attempt) &&
  (task === undefined || (event["ctl.task_id"] ?? task) === task);

export function normaliseClaudeCode(lines, owner = {}) {
  const tokens = zeroTokens();
  let usd = 0;
  let sawCost = false;
  const models = new Set();
  for (const e of claudeApiRequests(lines).filter((event) => belongsTo(event, owner))) {
    addTokens(tokens, {
      uncached_input: Number(e.input_tokens ?? 0),
      cache_read: Number(e.cache_read_tokens ?? 0),
      cache_write: Number(e.cache_creation_tokens ?? 0),
      output: Number(e.output_tokens ?? 0),
    });
    if (e.cost_usd != null) {
      usd += Number(e.cost_usd);
      sawCost = true;
    }
    if (e.model) models.add(String(e.model));
  }
  return { tokens, models: [...models], usd: sawCost ? { amount: round(usd), currency: "USD", basis: "estimated" } : null };
}

export function normaliseCodex(lines) {
  const tokens = zeroTokens();
  const models = new Set();
  for (const e of lines) {
    if (e.model) models.add(String(e.model));
    if (e.type !== "turn.completed" || !e.usage) continue;
    const input = Number(e.usage.input_tokens ?? 0);
    const cached = Number(e.usage.cached_input_tokens ?? 0);
    addTokens(tokens, {
      uncached_input: Math.max(0, input - cached),
      cache_read: cached,
      cache_write: 0,
      output: Number(e.usage.output_tokens ?? 0),
      reasoning: e.usage.reasoning_output_tokens != null ? Number(e.usage.reasoning_output_tokens) : null,
    });
  }
  return { tokens, models: [...models], usd: null };
}

function priceFromTable(tokens, models, prices) {
  const [model] = models;
  const rate = model ? prices?.models?.[model] : undefined;
  if (!rate || [rate.input, rate.cached_input, rate.output].some((v) => typeof v !== "number")) return undefined;
  const amount =
    (tokens.uncached_input * rate.input + tokens.cache_read * rate.cached_input + tokens.output * rate.output) / 1e6 +
    (tokens.cache_write * (rate.cache_write ?? rate.input)) / 1e6;
  return { amount: round(amount), currency: "USD", basis: "estimated" };
}

const round = (n) => Math.round(n * 1e6) / 1e6;

export function buildCostRecord({ task, attempts, prices, maxUnknownShare = 0.3, readUsage = jsonLines, readVerdict }) {
  const optional = (path) => (path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
  const rows = attempts.map((a) => {
    const lines = a.usage && existsSync(a.usage) ? readUsage(a.usage) : [];
    const normalised = a.vendor === "codex" ? normaliseCodex(lines) : normaliseClaudeCode(lines, { task, attempt: a.attempt_id });
    const usd =
      normalised.usd ??
      priceFromTable(normalised.tokens, normalised.models, prices) ?? { amount: null, currency: "USD", basis: "unknown" };
    const verdict = a.verdict ? (readVerdict ?? ((p) => JSON.parse(readFileSync(p, "utf8"))))(a.verdict) : null;
    if (verdict && verdict.task_id && verdict.task_id !== task) {
      throw new Error(`verdict for ${verdict.task_id} attached to an attempt of ${task}`);
    }
    const holdout = optional(a.holdout);
    const time = optional(a.time);
    const review = optional(a.review);
    return {
      attempt_id: a.attempt_id,
      parent_attempt_id: a.parent_attempt_id ?? null,
      vendor: a.vendor,
      models: normalised.models,
      tokens: normalised.tokens,
      usd,
      verdict: verdict ? { overall: verdict.overall, head: verdict.head, verifier: verdict.verifier?.sha256 ?? null } : null,
      holdout: holdout?.status ?? null,
      wall_ms: time ? Date.parse(time.ended_at) - Date.parse(time.started_at) : null,
      review: review ? { decision: review.decision, human_minutes: review.human_minutes, basis: "estimated" } : null,
      accepted: verdict?.overall === "VERIFIED" && (holdout?.status ?? "PASS") === "PASS" && (review?.decision ?? "accept") === "accept",
    };
  });

  const tokens = rows.reduce((sum, r) => addTokens(sum, r.tokens), zeroTokens());
  const known = rows.filter((r) => r.usd.amount != null);
  const unknownShare = rows.length ? (rows.length - known.length) / rows.length : 0;
  const total = round(known.reduce((sum, r) => sum + r.usd.amount, 0));
  const accepted = rows.filter((r) => r.accepted && !r.parent_attempt_id).length;

  let costPerAccepted = null;
  let note;
  if (!accepted) note = "no accepted outcome yet";
  else if (unknownShare > maxUnknownShare) note = `unknown cost share ${unknownShare.toFixed(2)} exceeds ${maxUnknownShare}`;
  else {
    costPerAccepted = {
      amount: round(total / accepted),
      currency: "USD",
      basis: unknownShare > 0 ? "estimated (partial: some attempts unknown)" : "estimated",
      attempts_counted: rows.length,
    };
  }

  return {
    record_version: "0.1",
    task_id: task,
    price_table: prices?.as_of ?? null,
    generated_at: new Date().toISOString(),
    attempts: rows,
    ctl_overhead: null,
    totals: {
      tokens,
      usd: { known_amount: total, currency: "USD", attempts_with_known_cost: known.length, attempts: rows.length },
      unknown_share: round(unknownShare),
    },
    accepted_outcomes: accepted,
    cost_per_accepted_outcome: costPerAccepted,
    ...(note ? { note } : {}),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, "")] = argv[i + 1];
  try {
    if (!args.task || !args.attempts) throw new Error("--task and --attempts are required");
    const record = buildCostRecord({
      task: args.task,
      attempts: JSON.parse(readFileSync(args.attempts, "utf8")),
      prices: args.prices ? JSON.parse(readFileSync(args.prices, "utf8")) : undefined,
      maxUnknownShare: args["max-unknown-share"] ? Number(args["max-unknown-share"]) : 0.3,
    });
    const json = `${JSON.stringify(record, null, 2)}\n`;
    if (args.out) writeFileSync(args.out, json);
    else process.stdout.write(json);
  } catch (error) {
    process.stderr.write(`cost-record: ${error.message}\n`);
    process.exitCode = 1;
  }
}
