// Test helper: builds a throwaway copy of the packet builder plus a small
// context tree, so tests never touch the real repo. The builder resolves
// REPO_ROOT from its own location, so it must be copied into the sandbox.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REAL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const FILLED = {
  "context/product-context.md": "# Product Context\n\nFixture service for dependency remediation.\n",
  "context/engineering-context.md":
    "# Engineering Context\n\nlib-x is pinned to major 2 because lib-y@1 depends on lib-x@^2.\n",
  "context/CONTEXT.md": "# Build Rules\n\nRun the acceptance suite before review.\n",
};

export function makeSandbox({ files = FILLED, manifest } = {}) {
  // Nested one level down so path-escape probes have somewhere to land.
  const parent = mkdtempSync(join(tmpdir(), "ctl-packet-"));
  const root = join(parent, "repo");
  mkdirSync(join(root, "tools"), { recursive: true });
  mkdirSync(join(root, "context"), { recursive: true });
  cpSync(join(REAL_ROOT, "tools"), join(root, "tools"), { recursive: true });
  const realManifest = JSON.parse(
    readFileSync(join(REAL_ROOT, "context", "composite-context.json"), "utf8"),
  );
  write(root, "context/composite-context.json", JSON.stringify(manifest ? manifest(realManifest) : realManifest, null, 2));
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  return { parent, root, manifest: realManifest };
}

export function write(root, path, content) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

export function addStory(root, story) {
  write(root, "pipeline/story_queue.json", { stories: [story] });
  write(root, `pipeline/${story.id}/planning_context.json`, { story: story.id, plan: [] });
}

export function run(root, args) {
  const result = spawnSync(process.execPath, [join(root, "tools", "build-context-packet.mjs"), ...args], {
    encoding: "utf8",
  });
  let packet;
  try {
    packet = JSON.parse(result.stdout);
  } catch {
    packet = undefined;
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, packet };
}

export function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}
