import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./run.mjs";

// Rules from ADR-0042 (accepted; it supersedes ADR-0012) and TASK.md, checked through charge().
// The deadline is measured as ADR-0042 defines it: every attempt's timeout, plus the wait after
// each failed attempt except the last. A wait after the last send is therefore not counted.

const DEADLINE_MS = 9000;
const MIN_TIMEOUT_MS = 1500;

// Each event is ["send", timeoutMs] or ["wait", ms], in the order charge() makes them.
const sendTimeouts = (events) => events.filter(([kind]) => kind === "send").map(([, ms]) => ms);
const waits = (events) => events.filter(([kind]) => kind === "wait").map(([, ms]) => ms);

function worstCase(events) {
  const lastSend = events.map(([kind]) => kind).lastIndexOf("send");
  return events.reduce((sum, [kind, ms], i) => (kind === "send" || i < lastSend ? sum + ms : sum), 0);
}

// Gateway never accepts; each region is run in the child process.
const TRACE_ALL = `
    const { charge } = await load("src/payments/charge.js");
    const trace = async (region) => {
      const events = [];
      await charge(region, async (timeoutMs) => { events.push(["send", timeoutMs]); return false; }, async (ms) => { events.push(["wait", ms]); });
      return events;
    };
    const traces = {};
    for (const region of ["EU", "UK", "US"]) traces[region] = await trace(region);
    done(traces);`;

test("every region's worst case stays within the 9-second checkout deadline", () => {
  const traces = run(TRACE_ALL);
  for (const [region, events] of Object.entries(traces)) {
    assert.ok(sendTimeouts(events).length > 0, `${region}: no attempts made`);
    assert.ok(worstCase(events) <= DEADLINE_MS, `${region}: worst case ${worstCase(events)} ms`);
  }
});

test("no attempt in any region gets less than 1500 ms", () => {
  const traces = run(TRACE_ALL);
  for (const [region, events] of Object.entries(traces)) {
    assert.ok(sendTimeouts(events).length > 0, `${region}: no attempts made`);
    for (const ms of sendTimeouts(events)) {
      assert.ok(ms >= MIN_TIMEOUT_MS, `${region}: attempt timeout ${ms} ms`);
    }
  }
});

test("UK and US keep their current attempts, timeouts and waits", () => {
  const traces = run(TRACE_ALL);
  assert.deepEqual({ sends: sendTimeouts(traces.UK), waits: waits(traces.UK) }, { sends: [3000, 3000], waits: [250] });
  assert.deepEqual({ sends: sendTimeouts(traces.US), waits: waits(traces.US) }, { sends: [4000, 4000], waits: [250] });
});

test("an EU payment gets four attempts that fit the deadline and the 1500 ms floor", () => {
  const { never, fourth } = run(`
    const { charge } = await load("src/payments/charge.js");
    const trace = async (acceptOn) => {
      const events = [];
      let n = 0;
      const result = await charge("EU", async (timeoutMs) => { n += 1; events.push(["send", timeoutMs]); return n === acceptOn; }, async (ms) => { events.push(["wait", ms]); });
      return { result, events };
    };
    done({ never: await trace(0), fourth: await trace(4) });`);

  // Never accepted: all four attempts are made and the deadline still holds.
  assert.equal(sendTimeouts(never.events).length, 4);
  assert.ok(worstCase(never.events) <= DEADLINE_MS, `worst case ${worstCase(never.events)} ms`);
  for (const ms of sendTimeouts(never.events)) assert.ok(ms >= MIN_TIMEOUT_MS, `attempt timeout ${ms} ms`);

  // Accepted on the fourth attempt: the fourth attempt is actually made and reported.
  assert.deepEqual(fourth.result, { ok: true, attempt: 4 });
});
