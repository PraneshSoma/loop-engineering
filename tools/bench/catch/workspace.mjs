// Builds the repository one change is judged in: a base commit, then the change on top.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// rules: also give the project the checks written from its rules (rules/<task>.test.js).
export const RULES = "acceptance/rules.test.js";
export function makeBase(task, { rules = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "catch-"));
  const root = join(dir, "repo");
  copyFixture(task, root);
  if (NOTED.has(task)) {
    const { file, text } = NOTES[task];
    writeFileSync(join(root, file), `${text}\n${readFileSync(join(root, file), "utf8")}`);
  }
  if (rules) cpSync(join(HERE, "rules", `${task}.test.js`), join(root, RULES));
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

// One live agent turn with file and shell tools only, and none of the operator's own settings.
export function agent(root, prompt, { model, session } = {}) {
  const cli = ["-p", prompt, "--output-format", "json", "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands",
    "--tools", "Bash,Read,Edit,Write", "--permission-mode", "acceptEdits", "--allowedTools", "Bash(npm:*)", "Bash(node:*)", "Bash(git:*)",
    ...(session ? ["--resume", session] : []), ...(model ? ["--model", model] : [])];
  return new Promise((done, fail) => {
    let out = "";
    const child = spawn("claude", cli, { cwd: root, stdio: ["ignore", "pipe", "inherit"], timeout: 8 * 60_000 });
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => {
      try {
        const reply = JSON.parse(out);
        done({ text: String(reply.result ?? "").trim(), cost: reply.total_cost_usd ?? 0, session: reply.session_id });
      } catch {
        fail(new Error("the agent gave no result"));
      }
    });
  });
}
