// What the packet builder already does correctly. These must stay green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addStory, makeSandbox, run } from "./sandbox.mjs";

test("discovery packet builds from filled context and exits 0", () => {
  const { root } = makeSandbox();
  const { code, packet } = run(root, ["--stage", "discovery", "--stdout"]);
  assert.equal(code, 0);
  assert.deepEqual(packet.sources.map((s) => s.key).sort(), ["engineering_context", "product_context"]);
  assert.deepEqual(packet.missing_sources, []);
});

test("a missing required source exits 2", () => {
  const { root } = makeSandbox({ files: { "context/product-context.md": "# Product\n\nfilled\n" } });
  const { code, packet } = run(root, ["--stage", "discovery", "--stdout"]);
  assert.equal(code, 2);
  assert.ok(packet.missing_sources.some((m) => m.key === "engineering_context"));
});

test("same inputs produce the same cache key", () => {
  const { root } = makeSandbox();
  const first = run(root, ["--stage", "discovery", "--stdout"]).packet.load_policy.cache_key;
  const second = run(root, ["--stage", "discovery", "--stdout"]).packet.load_policy.cache_key;
  assert.equal(first, second);
});

test("codegen packet carries the story's acceptance criteria", () => {
  const { root } = makeSandbox();
  addStory(root, { id: "S-1", title: "Fix CVE", acceptance_criteria: ["lib-x >= 2.4.3 and < 3"] });
  const { code, packet } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  assert.equal(code, 0);
  assert.deepEqual(packet.story.acceptance_criteria, ["lib-x >= 2.4.3 and < 3"]);
});
