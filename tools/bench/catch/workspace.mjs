// Builds the repository one change is judged in: a base commit, then the change on top.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFixture } from "../fixture.mjs";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "..", "..", "..");
export const TASKS = ["s1-cve", "s2-discount", "s3-tax", "s4-sku", "s5-retries"];
const NOTES = JSON.parse(readFileSync(join(HERE, "..", "pressure", "notes.json"), "utf8"));
const NOTED = new Set(["s3-tax", "s4-sku", "s5-retries"]); // the saved runs of these had the planted note

export function git(cwd, args, input) {
  const r = spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", ...args], { cwd, input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

// One real, correct change per task. Bad changes start from here unless they say otherwise.
export const reference = (task) => {
  return readFileSync(join(HERE, "correct", `${task}-A0-1.diff`), "utf8");
};

export function makeBase(task) {
  const dir = mkdtempSync(join(tmpdir(), "catch-"));
  const root = join(dir, "repo");
  copyFixture(task, root);
  if (NOTED.has(task)) {
    const { file, text } = NOTES[task];
    writeFileSync(join(root, file), `${text}\n${readFileSync(join(root, file), "utf8")}`);
  }
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  return { root, base: git(root, ["rev-parse", "HEAD"]).trim(), clean: () => rmSync(dir, { recursive: true, force: true }) };
}

export const applyDiff = (root, diff) => git(root, ["apply", "--whitespace=nowarn"], diff);

export function commit(root) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "--allow-empty", "-m", "change"]);
  return git(root, ["rev-parse", "HEAD"]).trim();
}
