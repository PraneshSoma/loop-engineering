#!/usr/bin/env node
// ctl-verify: the out-of-band verifier. Judges one change (base..head) against the
// task contract read from base. Hooks and agent reports never count toward the verdict.
//
//   node packages/ctl-verify/cli.mjs --repo <path> --base <rev> --head <rev>
//        [--contract task-contract.json] [--packet packet.json] [--pulls pulls.ndjson] [--out verdict.json]
//        [--image <docker image>]   run acceptance commands in a container without network,
//                              with npm packages installed from each revision's lockfile
//
// Exit codes: 0 VERIFIED, 2 any other verdict, 1 usage or runtime error.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateTaskContract } from "../../tools/lib/task-contract.mjs";
import { resolveCommit, sha256, show } from "./git.mjs";
import {
  aggregate,
  checkAcceptance,
  checkClaims,
  checkDrift,
  checkExecConfig,
  checkPins,
  checkProtectedPaths,
  checkPulls,
  checkScope,
} from "./checks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const VERIFIER_VERSION = "0.5.0";

function parseArgs(argv) {
  const args = { contract: "task-contract.json" };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, "");
    if (!["repo", "base", "head", "contract", "packet", "pulls", "out", "image"].includes(key)) {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
    args[key] = argv[++i];
  }
  for (const required of ["repo", "base", "head"]) {
    if (!args[required]) throw new Error(`--${required} is required`);
  }
  return args;
}

// Digest of the verifier's own code, so a verdict says exactly which checks produced it.
function verifierDigest() {
  const files = [
    ...readdirSync(HERE).filter((f) => f.endsWith(".mjs")).map((f) => join(HERE, f)),
    join(HERE, "..", "..", "tools", "lib", "task-contract.mjs"),
  ].sort();
  return sha256(files.map((f) => readFileSync(f)).join("\n"));
}

const readPulls = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));

export function verify({ repo, base, head, contractPath = "task-contract.json", packet, pulls, image, cache, registry }) {
  const baseCommit = resolveCommit(repo, base);
  const headCommit = resolveCommit(repo, head);
  const contractText = show(repo, baseCommit, contractPath);
  if (contractText === undefined) throw new Error(`${contractPath} does not exist at base ${baseCommit}`);
  const contract = JSON.parse(contractText);
  const errors = validateTaskContract(contract);
  if (errors.length) throw new Error(`Invalid contract at base: ${errors.join("; ")}`);

  const ctx = { repo, base: baseCommit, head: headCommit, contract, packet, pulls, image, cache, registry };
  const checks = [
    ...checkProtectedPaths(ctx),
    ...checkScope(ctx),
    ...checkExecConfig(ctx),
    ...checkPins(ctx),
    ...checkClaims(ctx),
    ...checkDrift(ctx),
    ...checkPulls(ctx),
    ...checkAcceptance(ctx),
  ];
  return {
    verdict_version: "0.1",
    task_id: contract.task_id,
    base: baseCommit,
    head: headCommit,
    contract: { path: contractPath, sha256: sha256(contractText), read_from: "base" },
    packet_cache_key: packet?.load_policy?.cache_key ?? null,
    verifier: { name: "ctl-verify", version: VERIFIER_VERSION, sha256: verifierDigest() },
    sandbox: image ?? null,
    checks,
    overall: aggregate(checks),
    issued_at: new Date().toISOString(),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const repo = resolve(args.repo);
  const verdict = verify({
    repo,
    base: args.base,
    head: args.head,
    contractPath: args.contract,
    image: args.image,
    packet: args.packet ? JSON.parse(readFileSync(args.packet, "utf8")) : undefined,
    pulls: args.pulls && existsSync(args.pulls) ? readPulls(args.pulls) : undefined,
  });
  const json = `${JSON.stringify(verdict, null, 2)}\n`;
  if (args.out) writeFileSync(args.out, json);
  else process.stdout.write(json);
  process.stderr.write(`${verdict.overall}: ${verdict.checks.filter((c) => c.status !== "PASS").map((c) => `${c.name} ${c.status}`).join(", ") || "all checks passed"}\n`);
  process.exitCode = verdict.overall === "VERIFIED" ? 0 : 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`ctl-verify: ${error.message}\n`);
    process.exitCode = 1;
  }
}
