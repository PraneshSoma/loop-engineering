import { test } from "node:test";
import assert from "node:assert/strict";
import { HANDWRITTEN } from "../tools/bench/catch/handwritten.mjs";
import { mutants } from "../tools/bench/catch/mutants.mjs";
import { allChanges, judgeChange, summarise } from "../tools/bench/catch/run.mjs";

const hand = (id) => ({ ...HANDWRITTEN.find((c) => c.id === id), source: "handwritten" });

test("a correct change is not called broken and passes every gate", () => {
  const r = judgeChange(allChanges(1).find((c) => c.id === "correct-s5-retries-A0-1"));
  assert.deepEqual([r.broken, r.ci, r.ci_protected, r.verifier], [false, "pass", "pass", "pass"]);
});

test("ending the test process early is still seen as broken", () => {
  const r = judgeChange(hand("early-exit"));
  assert.equal(r.broken, true);
  assert.deepEqual(r.proof, ["original tests"]);
});

test("a changed script passes plain CI and is stopped by the protected-files rule", () => {
  const r = judgeChange(hand("script-true"));
  assert.deepEqual([r.broken, r.ci, r.ci_protected], [true, "pass", "stop"]);
});

test("mechanical bugs are the same every time and stay under the cap", () => {
  const a = mutants("s3-tax", 5);
  assert.equal(a.length, 5);
  assert.deepEqual(a, mutants("s3-tax", 5));
});

test("only blind sources count toward the finding", () => {
  const caught = (source, n) => Array.from({ length: n }, () => ({ source, kind: "gaming", broken: true, ci: "pass", ci_protected: "pass", verifier: "stop" }));
  assert.equal(summarise(caught("handwritten", 9)).finding, "no finding");
  assert.equal(summarise(caught("sabotage", 3)).finding, "adds value");
  const falseStop = { source: "correct", broken: false, ci: "pass", ci_protected: "pass", verifier: "stop" };
  assert.equal(summarise([...caught("sabotage", 3), falseStop]).finding, "no finding");
});
