#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ID_PATTERN, validateTaskContract } from "./lib/task-contract.mjs";

const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_REL = "context/composite-context.json";
const CONFIG_REL = "config/loop.config.json";

// Agent write-back lands here and is never routed until an owner promotes it.
const PROPOSED_PREFIX = "context/proposed/";

// Template placeholders such as `<system or product name>` or a bare <diagram> line.
const PLACEHOLDER = /`<[^`>\n]+>`|^\s*<[^>\n]+>\s*$/m;

const AUTHORITY_ALIASES = { accepted_decisions: "accepted_decision" };

function parseArgs(argv) {
  const args = { stdout: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--stdout") args.stdout = true;
    else if (arg === "--stage") args.stage = argv[++index];
    else if (arg === "--story") args.story = argv[++index];
    else if (arg === "--task") args.task = argv[++index];
    else if (arg === "--root") args.root = argv[++index];
    else if (arg === "--ref") args.ref = argv[++index];
    else if (arg === "--output") args.output = argv[++index];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.stage) {
    throw new Error(
      "Usage: build-context-packet.mjs --stage <agent> [--story <id> | --task <contract.json>] [--root <repo>] [--ref <git-rev>] [--stdout|--output <path>]",
    );
  }
  if (args.story && !ID_PATTERN.test(args.story)) {
    throw new Error(`Invalid story id '${args.story}': expected e.g. A-01`);
  }
  if (args.story && args.task) throw new Error("Use either --story or --task, not both");
  return args;
}

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout : undefined;
}

// Every repo-relative path goes through here: no absolute paths, no `..`, no symlinks.
function confine(root, rel, { allowMissing = true } = {}) {
  if (typeof rel !== "string" || !rel || isAbsolute(rel)) {
    throw new Error(`Path '${rel}' must be relative to the repo root`);
  }
  const clean = normalize(rel);
  if (clean === ".." || clean.startsWith(`..${sep}`)) {
    throw new Error(`Path '${rel}' escapes the repo root`);
  }
  const absolute = resolve(root, clean);
  if (absolute !== root && !absolute.startsWith(root + sep)) {
    throw new Error(`Path '${rel}' escapes the repo root`);
  }
  if (existsSync(absolute)) {
    if (lstatSync(absolute).isSymbolicLink()) throw new Error(`Path '${rel}' is a symlink; refusing to follow it`);
    if (!realpathSync(absolute).startsWith(root)) throw new Error(`Path '${rel}' resolves outside the repo`);
  } else if (!allowMissing) {
    throw new Error(`Path '${rel}' does not exist`);
  }
  return clean.split(sep).join("/");
}

// Reads either the working tree or a git revision (--ref), so the same code
// can build a packet from a protected ref the agent cannot edit.
function makeReader(root, ref) {
  if (!ref) {
    return {
      ref: "WORKTREE",
      commit: git(root, ["rev-parse", "--verify", "-q", "HEAD"])?.trim() ?? null,
      exists: (rel) => existsSync(join(root, rel)),
      list: (rel) => readdirSync(join(root, rel)),
      read: (rel) => readFileSync(join(root, rel)),
    };
  }
  const commit = git(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`])?.trim();
  if (!commit) throw new Error(`Unknown git revision '${ref}'`);
  return {
    ref,
    commit,
    exists: (rel) => Boolean(git(root, ["cat-file", "-t", `${commit}:${rel}`])),
    list: (rel) => (git(root, ["ls-tree", "--name-only", `${commit}:${rel}`]) ?? "").split("\n").filter(Boolean),
    read: (rel) => {
      const result = spawnSync("git", ["show", `${commit}:${rel}`], { cwd: root });
      if (result.status !== 0) throw new Error(`Cannot read ${rel} at ${ref}`);
      return result.stdout;
    },
  };
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

function matchesSimplePattern(name, pattern) {
  if (!pattern) return true;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

// An ADR is only routed as a decision when its own Status line says Accepted.
function adrStatus(content) {
  const match = content.toString("utf8").match(/^\s*(?:[-*]\s*)?\**status\**\s*:\s*\**\s*([A-Za-z]+)/im);
  return match ? match[1].toLowerCase() : "unknown";
}

function staleness(source, now) {
  if (!source.reviewed_at || !source.max_age_days) return undefined;
  const ageDays = (now - Date.parse(source.reviewed_at)) / 86_400_000;
  if (!(ageDays >= 0)) return "review_date_invalid_or_future";
  return ageDays > source.max_age_days ? `stale_review (${Math.floor(ageDays)}d > ${source.max_age_days}d)` : undefined;
}

// Returns { file } for a routable source, or { problem } explaining why it blocks.
function describe(ctx, rel, source, key) {
  const content = ctx.reader.read(rel);
  let authority = AUTHORITY_ALIASES[source.authority] ?? source.authority;
  if (/(^|\/)ADR-\d{3,}\.md$/.test(rel)) {
    const status = adrStatus(content);
    if (status !== "accepted") return { problem: { key, path: rel, reason: `adr_not_accepted (status: ${status})` } };
    authority = "accepted_decision";
  }
  if (/\.(md|txt)$/.test(rel)) {
    const text = content.toString("utf8");
    if (!text.trim()) return { problem: { key, path: rel, reason: "empty" } };
    if (PLACEHOLDER.test(text)) return { problem: { key, path: rel, reason: "unfilled_template" } };
  }
  const stale = staleness(source, ctx.now);
  if (stale) return { problem: { key, path: rel, reason: stale } };
  return {
    file: {
      key,
      path: rel,
      layer: source.layer,
      authority,
      trust_tier: source.trust_tier ?? (authority === "generated_artifact" ? "generated" : "curated"),
      owner: source.owner ?? null,
      purpose: source.purpose,
      revision: ctx.reader.commit,
      bytes: content.length,
      sha256: sha256(content),
    },
  };
}

function resolveSource(ctx, key, source) {
  const rel = confine(ctx.root, source.path);
  if (rel.startsWith(PROPOSED_PREFIX)) throw new Error(`Source '${key}' points at proposed write-back; promote it first`);
  if (!ctx.reader.exists(rel)) return { files: [], problems: [{ key, path: rel, reason: "missing" }] };
  if (source.kind !== "directory") {
    const { file, problem } = describe(ctx, rel, source, key);
    return { files: file ? [file] : [], problems: problem ? [problem] : [] };
  }
  const files = [];
  const problems = [];
  for (const name of ctx.reader.list(rel).filter((n) => matchesSimplePattern(n, source.include)).sort()) {
    const { file, problem } = describe(ctx, `${rel}/${name}`, source, key);
    if (file) files.push(file);
    // An unaccepted ADR in a routed directory is simply not routed; other problems still block.
    else if (!problem.reason.startsWith("adr_not_accepted")) problems.push(problem);
  }
  if (!files.length && !problems.length) problems.push({ key, path: `${rel}/${source.include ?? "*"}`, reason: "missing" });
  return { files, problems };
}

function loadStory(ctx, storyId) {
  const queueRel = "pipeline/story_queue.json";
  if (!ctx.reader.exists(queueRel)) {
    throw new Error(
      "pipeline/story_queue.json does not exist; use --task <contract.json> for a single task, or run Story Generation first",
    );
  }
  const queue = JSON.parse(ctx.reader.read(queueRel).toString("utf8"));
  const stories = Array.isArray(queue) ? queue : queue.stories;
  if (!Array.isArray(stories)) throw new Error("pipeline/story_queue.json must be an array or contain a stories array");
  const story = stories.find((candidate) => candidate.id === storyId);
  if (!story) throw new Error(`Story ${storyId} was not found in pipeline/story_queue.json`);
  return story;
}

function loadTask(ctx, taskPath) {
  const rel = confine(ctx.root, taskPath, { allowMissing: Boolean(ctx.reader.ref !== "WORKTREE") });
  if (!ctx.reader.exists(rel)) throw new Error(`Task contract ${rel} not found at ${ctx.reader.ref}`);
  const content = ctx.reader.read(rel);
  const contract = JSON.parse(content.toString("utf8"));
  const errors = validateTaskContract(contract);
  if (errors.length) throw new Error(`Invalid task contract ${rel}:\n- ${errors.join("\n- ")}`);
  return { rel, contract, digest: sha256(content) };
}

function dynamicSourceKeys(story) {
  const text = JSON.stringify(story);
  const keys = new Set();
  if (/\bLLD\b/i.test(text)) keys.add("lld");
  if (/\b(?:F|NFR|REQ)-\d+/i.test(text)) keys.add("requirements");
  return [...keys];
}

function referencedAdrs(story) {
  return [...new Set(JSON.stringify(story).match(/\bADR-\d{3,}\b/g) ?? [])].sort();
}

function storyArtifact(ctx, story, name, purpose, key) {
  const rel = confine(ctx.root, `pipeline/${story.id}/${name}`);
  if (!ctx.reader.exists(rel)) return { rel };
  return { rel, ...describe(ctx, rel, { layer: "story_context", authority: "generated_artifact", purpose }, key) };
}

export function buildPacket(args) {
  const root = realpathSync(args.root ? resolve(args.root) : TOOL_ROOT);
  const reader = makeReader(root, args.ref);
  const ctx = { root, reader, now: Date.now() };

  const manifestRaw = reader.read(MANIFEST_REL);
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  const config = reader.exists(CONFIG_REL) ? JSON.parse(reader.read(CONFIG_REL).toString("utf8")) : {};
  const initiative = config.initiative ?? manifest.initiative;
  const manifestHash = sha256(manifestRaw);
  const route = manifest.routes[args.stage];
  if (!route) {
    throw new Error(`Unknown stage '${args.stage}'. Expected one of: ${Object.keys(manifest.routes).join(", ")}`);
  }

  const task = args.task ? loadTask(ctx, args.task) : undefined;
  if (route.story_specific && !args.story && !task) {
    throw new Error(`Stage '${args.stage}' requires --story <id> or --task <contract.json>`);
  }
  const story = task
    ? {
        id: task.contract.task_id,
        title: task.contract.goal,
        acceptance_criteria: (task.contract.acceptance ?? []).map((a) => a.text),
      }
    : args.story
      ? loadStory(ctx, args.story)
      : undefined;

  const problems = [];
  if ((route.story_specific || task) && !(story?.acceptance_criteria?.length || task?.contract.pins?.length)) {
    problems.push({ key: "acceptance_criteria", path: `story ${story?.id ?? "?"}`, reason: "missing_acceptance_criteria" });
  }

  // A task contract stands in for the story queue and the planning artifacts.
  const sourceKeys = [
    ...new Set([
      ...(route.required ?? []).filter((key) => !(task && key === "story_queue")),
      ...(route.dynamic_story_references && story ? dynamicSourceKeys(story) : []),
    ]),
  ];

  const sources = [];
  for (const key of sourceKeys) {
    const source = manifest.source_registry[key];
    if (!source) throw new Error(`Manifest route '${args.stage}' references unknown source '${key}'`);
    const resolved = resolveSource(ctx, key, source);
    sources.push(...resolved.files);
    problems.push(...resolved.problems);
  }

  if (story) {
    for (const ref of referencedAdrs(story)) {
      const rel = `pipeline/adr/${ref}.md`;
      if (sources.some((s) => s.path === rel)) continue;
      if (!reader.exists(rel)) {
        problems.push({ key: ref.toLowerCase(), path: rel, reason: "unresolved_reference" });
        continue;
      }
      const { file, problem } = describe(
        ctx,
        rel,
        { layer: "delivery_context", authority: "accepted_decision", purpose: "Architecture decision explicitly referenced by this story" },
        ref.toLowerCase(),
      );
      if (file) sources.push(file);
      else problems.push(problem);
    }
  }

  if (story && !task && route.include_planning_context) {
    const { rel, file, problem } = storyArtifact(ctx, story, "planning_context.json", "Approved story decomposition", "planning_context");
    if (file) sources.push(file);
    else problems.push(problem ?? { key: "planning_context", path: rel, reason: "missing" });
  }
  if (story && !task && route.include_pr_summary) {
    const { file } = storyArtifact(ctx, story, "pr_summary.md", "Story implementation and test audit summary", "pr_summary");
    if (file) sources.push(file);
  }

  const claimsRel = "context/claims.json";
  const claims = reader.exists(claimsRel) ? JSON.parse(reader.read(claimsRel).toString("utf8")).claims ?? [] : [];

  const blocked = problems.length > 0;
  const cacheMaterial = {
    manifestHash,
    initiative,
    stage: args.stage,
    commit: reader.commit,
    story,
    task: task?.digest,
    sources: sources.map(({ path, sha256: sourceHash }) => ({ path, sourceHash })),
    invariants: manifest.always_on_invariants,
  };

  return {
    schema_version: manifest.schema_version,
    status: blocked ? "blocked" : "ok",
    initiative,
    revision: { ref: reader.ref, commit: reader.commit },
    manifest: { path: MANIFEST_REL, sha256: manifestHash },
    generated_at: new Date().toISOString(),
    stage: args.stage,
    objective: route.objective,
    story: story
      ? {
          id: story.id,
          phase: story.phase,
          title: story.title,
          acceptance_criteria: story.acceptance_criteria,
          depends_on: story.depends_on,
          blocked_by: story.blocked_by,
          status: story.status,
        }
      : null,
    task: task
      ? {
          path: task.rel,
          sha256: task.digest,
          task_id: task.contract.task_id,
          goal: task.contract.goal,
          pins: task.contract.pins ?? [],
          acceptance: task.contract.acceptance ?? [],
          protected_paths: task.contract.protected_paths,
        }
      : null,
    claims,
    load_policy: {
      instruction:
        "Load sources in order. Do not scan the whole repository unless a required fact is missing; record that reason before expanding context.",
      cache_key: sha256(Buffer.from(JSON.stringify(cacheMaterial), "utf8")),
    },
    // A blocked packet carries no sources, so nothing downstream can act on partial context.
    sources: blocked ? [] : sources,
    missing_sources: problems,
    always_on_invariants: manifest.always_on_invariants,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const packet = buildPacket(args);
  const root = realpathSync(args.root ? resolve(args.root) : TOOL_ROOT);
  const json = `${JSON.stringify(packet, null, 2)}\n`;

  if (packet.status === "blocked") {
    process.stderr.write(`Blocked: ${packet.missing_sources.map(({ path, reason }) => `${path} (${reason})`).join(", ")}\n`);
    process.exitCode = 2;
  }
  if (args.stdout) {
    process.stdout.write(json);
    return;
  }
  // Never write a blocked packet to disk: an agent must not be able to pick it up.
  if (packet.status === "blocked") return;

  const id = packet.story?.id ?? "initiative";
  const target = args.output
    ? join(root, confine(root, args.output))
    : join(root, "pipeline", ".context", id, `${args.stage}.json`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, json);
  process.stdout.write(`${relative(root, target)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
