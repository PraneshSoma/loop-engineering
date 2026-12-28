import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export function git(repo, args, { allowFail = false, encoding = "utf8" } = {}) {
  const result = spawnSync("git", args, { cwd: repo, encoding });
  if (result.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr?.toString().trim()}`);
  }
  return result.status === 0 ? result.stdout : undefined;
}

export const resolveCommit = (repo, rev) => git(repo, ["rev-parse", "--verify", `${rev}^{commit}`]).trim();

// File content at a revision, or undefined when the path does not exist there.
export const show = (repo, rev, path) => git(repo, ["show", `${rev}:${path}`], { allowFail: true });

export const showJson = (repo, rev, path) => {
  const text = show(repo, rev, path);
  return text === undefined ? undefined : JSON.parse(text);
};

export const listFiles = (repo, rev) => git(repo, ["ls-tree", "-r", "--name-only", rev]).split("\n").filter(Boolean);

export const changedFiles = (repo, base, head) =>
  git(repo, ["diff", "--name-only", "--no-renames", base, head]).split("\n").filter(Boolean);

// True only when `ancestor` is a commit in `rev`'s history. Unknown commits are not ancestors.
export const isAncestor = (repo, ancestor, rev) =>
  typeof ancestor === "string" &&
  /^[0-9a-f]{7,64}$/.test(ancestor) &&
  spawnSync("git", ["merge-base", "--is-ancestor", ancestor, rev], { cwd: repo }).status === 0;

export const sha256 =(data) => createHash("sha256").update(data).digest("hex");
