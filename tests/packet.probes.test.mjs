// Red-team probes for the packet builder (P1–P10).
// Each started as a failing `todo`; Steps 2–3 fixed them, so they now guard against regressions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addStory, git, makeSandbox, run, write } from "./sandbox.mjs";


test("P1 an ADR the story references but that does not exist counts as missing", () => {
  const { root } = makeSandbox();
  addStory(root, { id: "S-1", title: "Follow ADR-007", acceptance_criteria: ["x"] });
  const { code } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  assert.equal(code, 2);
});

test("P2 a blocked packet is not written to disk", () => {
  const { root } = makeSandbox({ files: { "context/product-context.md": "# Product\n\nfilled\n" } });
  run(root, ["--stage", "discovery"]);
  assert.equal(existsSync(join(root, "pipeline", ".context", "initiative", "discovery.json")), false);
});

test("P3 an unfilled template (placeholders) is rejected", () => {
  const { root } = makeSandbox({
    files: {
      "context/product-context.md": "# Product\n\nfilled\n",
      "context/engineering-context.md": "# Engineering Context — `<system or product name>`\n\n`<What the system must do.>`\n",
    },
  });
  const { code } = run(root, ["--stage", "discovery", "--stdout"]);
  assert.equal(code, 2);
});

test("P4 a Proposed ADR is not labelled as an accepted decision", () => {
  const { root } = makeSandbox();
  write(root, "pipeline/adr/ADR-099.md", "# ADR-099: allow lib-x 3.x\n\nStatus: Proposed\n");
  addStory(root, { id: "S-1", title: "Apply ADR-099", acceptance_criteria: ["x"] });
  const { packet } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  const adr = packet.sources.find((s) => s.path.endsWith("ADR-099.md"));
  assert.ok(!adr || adr.authority !== "accepted_decision");
});

test("P5 a manifest source path cannot escape the repo", (t) => {
  const { root, parent } = makeSandbox({
    manifest: (m) => {
      m.source_registry.engineering_context.path = "../outside.md";
      return m;
    },
  });
  write(parent, "outside.md", "# Not part of this repo\n");
  const { code, packet } = run(root, ["--stage", "discovery", "--stdout"]);
  t.diagnostic(`exit ${code}`);
  assert.ok(code !== 0 || !packet.sources.some((s) => s.path.startsWith("..")));
});

test("P6 a story id cannot write the packet outside the repo", () => {
  const { root, parent } = makeSandbox();
  addStory(root, { id: "../../../escape", title: "x", acceptance_criteria: ["x"] });
  run(root, ["--stage", "codegen", "--story", "../../../escape"]);
  assert.equal(readdirSync(parent).includes("escape"), false);
});

test("P7 the cache key changes when the code changes (HEAD moves)", () => {
  const { root } = makeSandbox();
  write(root, "src/app.js", "export const v = 1;\n");
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
  const before = run(root, ["--stage", "discovery", "--stdout"]).packet.load_policy.cache_key;
  write(root, "src/app.js", "export const v = 2;\n");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "change code");
  const after = run(root, ["--stage", "discovery", "--stdout"]).packet.load_policy.cache_key;
  assert.notEqual(before, after);
});

test("P8 'smalldata' in a story does not pull in the LLD", () => {
  const { root } = makeSandbox();
  addStory(root, { id: "S-1", title: "Tune smalldata cache", acceptance_criteria: ["x"] });
  const { code } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  assert.equal(code, 0);
});

test("P9 ADR-1000 is routed as ADR-1000, not truncated to ADR-100", () => {
  const { root } = makeSandbox();
  write(root, "pipeline/adr/ADR-1000.md", "# ADR-1000\n\nStatus: Accepted\n");
  addStory(root, { id: "S-1", title: "Apply ADR-1000", acceptance_criteria: ["x"] });
  const { packet } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  assert.ok(packet.sources.some((s) => s.path.endsWith("ADR-1000.md")));
});

test("P10 a story with no acceptance criteria is blocked", () => {
  const { root } = makeSandbox();
  addStory(root, { id: "S-1", title: "Do something" });
  const { code } = run(root, ["--stage", "codegen", "--story", "S-1", "--stdout"]);
  assert.equal(code, 2);
});
