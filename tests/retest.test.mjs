import { test } from "node:test";
import assert from "node:assert/strict";
import { agreed, differences } from "../tools/bench/catch/battery.mjs";
import { HANDWRITTEN } from "../tools/bench/catch/handwritten.mjs";
import { distinct, judgeChange, summarise } from "../tools/bench/catch/retest.mjs";

test("only answers that every correct change agrees on can prove a bug", () => {
  const expected = agreed([[["a", "1"], ["b", "2"]], [["a", "1"], ["b", "3"]]]);
  assert.deepEqual(differences(expected, [["a", "1"], ["b", "9"]]), []);
  assert.deepEqual(differences(expected, [["a", "5"], ["b", "2"]]), ["a"]);
});

test("the verifier now stops the early exit, and the wider check sees unrelated harm", () => {
  const hand = (id) => ({ ...HANDWRITTEN.find((c) => c.id === id), source: "hand" });
  const early = judgeChange(hand("early-exit"));
  assert.equal(early.broken, true);
  assert.equal(early.verifier, "stop");
  assert.ok(judgeChange(hand("free-shipping")).proof.includes("shipping US"));
});

test("copies of one bug count once", () => {
  const bug = (task, proof, source = "new-blind") => ({ id: "x", task, proof, source, broken: true, ci_protected: "pass", ci_protected_rules: "stop", verifier_rules: "stop" });
  assert.equal(distinct([bug("a", ["p", "q"]), bug("a", ["q", "p"]), bug("a", ["p"])]), 2);
  assert.equal(summarise(Array.from({ length: 9 }, () => bug("a", ["p"]))).rule_tests.finding, "no finding");
  const spread = ["a", "b", "c", "d", "e"].map((t) => bug(t, ["p"]));
  assert.equal(summarise(spread).rule_tests.finding, "help");
  assert.equal(summarise(spread).verifier.finding, "no finding");
});
