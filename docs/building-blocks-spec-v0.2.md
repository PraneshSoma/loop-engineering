# Governed Coding-Agent Building Blocks: Specification v0.2

**Status:** Draft · **Date:** 2026-10-25 · **Supersedes:** `commerce-trust-labs.github.io/docs/kernel-architecture-spec-v0.1.md`. That document was centred on owning authority; enforcement is now pluggable.

This document has two parts:
- **Part A** describes what is built today (v0.1, the "thin slice").
- **Part B** specifies what changes next (v0.2), with an acceptance test for each change.

Every Part A claim is backed by code and tests on branch `ctl-blocks/thin-slice` in this repo and on `ctl-blocks/commit-bound-verdict` in `autonomous-trust-provenance`. Neither branch is committed yet.

---

## 0. Purpose and scope

**Problem.** Teams that use coding agents such as Claude Code and Codex hit three problems:
- **Context:** agents rediscover the system on every task, and drop constraints in long sessions.
- **Trust:** reviewers are now a model checking a model, and human review has become the bottleneck.
- **Cost:** tokens are visible, but nobody knows what each *accepted* change cost.

**Approach.** Five building blocks sit around whichever agent is in use:

| Block | Name |
|---|---|
| 1 | Task Contract |
| 2 | Composite Context |
| 3 | Vendor Adapter |
| 4 | Out-of-band Verifier |
| 5 | Attempt Ledger and Economics |

Retrieval is rented. Authority and enforcement plug into the adopter's own CI, merge rules and approval tools.

**The one guarantee:** a change is accepted only if a verifier the agent cannot modify says the exact commit meets the contract. That contract is read from the base revision. Hooks and agent self-reports never count toward that verdict.

**Non-goals:**
- a new policy engine, identity provider, workflow engine or LLM gateway;
- ranking model vendors;
- claiming savings before they are measured.

---

## Part A: As built (v0.1)

### A.1 Data flow

```
task-contract.json ──► build-context-packet ──► packet.json ──► agent (Claude Code / Codex)
        │                     (--ref base)                         │  hooks: pin-inject, pull-log
        │                                                          ▼
        └──────────────► ctl-verify (contract, pins, claims, tests from BASE; lockfile, diff at HEAD)
                                   │
                                   ▼
                    verdict.json ──► atp sign-verdict (subject = head commit) ──► atp check-verdict
                                   │
                                   ▼
                     cost-record (vendor usage + verdict per attempt)
```

### A.2 Block 1: Task Contract

| Item | Detail |
|---|---|
| Files | `schemas/task-contract.schema.json`, `tools/lib/task-contract.mjs` |
| Shape | `contract_version`, `task_id`, `goal`, `scope.paths`, `protected_paths[]`, `pins[]` (`{pin_id, constraint, verifier:{kind:"npm-major", package, major}}`), `acceptance[]` (`{id, text, command}`), `require_pull_log` |
| Rules | A valid `task_id`; at least one pin or one acceptance criterion; pin kinds limited to `npm-major` |
| Tests | `tests/packet.revision.test.mjs` (fixture valid; empty contract rejected; glob matching) |
| Limits | One pin kind. Contracts are hand-written. No profiles. |

### A.3 Block 2: Composite Context (packet builder)

| Item | Detail |
|---|---|
| Files | `tools/build-context-packet.mjs`, `context/composite-context.json`, `schemas/context-packet.schema.json` |
| Inputs | `--stage`, then one of `--story` or `--task`, plus `--root` (target repo), `--ref` (read from a git revision) and `--stdout`/`--output` |
| Fails closed (exit 2, `status:"blocked"`, no sources, nothing written to disk) | A required source is missing, empty or still a template; a review window (`reviewed_at` + `max_age_days`) has expired; a referenced ADR is missing or not `Status: Accepted`; acceptance criteria are missing |
| Refuses (exit 1) | Paths that escape the repo; symlinks; invalid story ids; routing to `context/proposed/` |
| Records per source | `revision`, `sha256`, `authority`, `trust_tier`, `owner`. The cache key includes the commit. |
| Tests | `tests/packet.baseline.test.mjs` (4), `tests/packet.probes.test.mjs` (P1–P10), `tests/packet.revision.test.mjs` |
| Limits | It is the only implementation. The AT context MCP server, the SDLC and ECP slices, and the AOP `ContextPackage` are still separate formats. The placeholder check is regex-based. |

### A.4 Block 3: Vendor Adapter

| Item | Detail |
|---|---|
| Files | `tools/emit-adapters.mjs`, `tools/hooks/{pin-inject,pull-log,note-reason}.mjs` |
| Emits | `AGENTS.md`; `CLAUDE.md` (which imports `AGENTS.md`); `.claude/settings.json` and `.codex/hooks.json` with identical wiring; `.ctl/hooks/*`; a `.gitignore` entry for the pull log |
| Hooks | `SessionStart` (startup, resume, compact) restates the pins, claims and acceptance criteria. `PostToolUse` appends reads to `.ctl/pulls.ndjson`: typed paths for Claude Code, and file tokens parsed out of shell commands for Codex. `note-reason` records why the agent read outside its packet. |
| Tests | `tests/adapters.test.mjs` (simulated vendor stdin) |
| Limits | Not run in a live session. Codex runs project hooks only after they are trusted. Hooks are best-effort and fail open by vendor design. The pull log is local and git-ignored, so **CI cannot see it**. Vendor modes are still named "agnostic". |

### A.5 Block 4: Out-of-band Verifier

| Item | Detail |
|---|---|
| Files | `packages/ctl-verify/{cli,checks,git}.mjs`; provenance `src/verdict.js` and `src/cli.js` (`sign-verdict`, `check-verdict`) |
| Read from base | Contract, pins, `context/claims.json`, the acceptance tests themselves, **npm scripts and `.npmrc`** (how acceptance commands run) |
| Read at head | Lockfile, the diff |
| Checks | `protected_paths` (REJECT); `scope` (FAIL for a changed file outside `scope.paths`, except write-back proposals in `context/proposed/`); `exec_config` (REJECT when the change edits an existing npm script, adds a pre/post hook to one, or changes `.npmrc`); `pin:*` (every lockfile copy, including transitive); `claim:*` (mechanical claims); `context_drift` (packet source digests at head; INCONCLUSIVE when `require_packet` is set and no packet is given, or the packet is blocked or built outside head's history); `pull_log` (unreasoned reads, or a missing log when one is required); `acceptance:*` (commands run in a head worktree with protected files, npm scripts and `.npmrc` restored from base, and an allow-listed environment: PATH, locale, a throwaway HOME and TMPDIR, nothing else from the caller) |
| Aggregation | No checks gives INCONCLUSIVE. Otherwise the precedence is REJECT > FAIL > UNKNOWN/INCONCLUSIVE > VERIFIED. |
| Verdict | `{task_id, base, head, contract.sha256 (read_from: base), verifier.sha256, checks[], overall}`. It is signed as an in-toto statement whose subject is the head commit. `check-verdict` denies any other commit, an untrusted key, a non-VERIFIED result, a tampered body, or an unpinned verifier build. |
| Tests | `tests/ctl-verify.test.mjs` (7 fixture commits, 6 seeded cheats, the no-checks rule, no vendor branches); provenance `test/verdict.test.mjs` (7) |
| Limits | Acceptance commands are sandboxed **only with `--image`** (CH-03). Without it the environment is allow-listed, but the network and the host filesystem are reachable. With `--image`, packages come from each revision's lockfile, from the npm registry only and with their digests checked, and replace any committed `node_modules/`. A change could still name a rigged package that is on the registry. Without `--image`, package resolution is not guarded. Only npm execution config is guarded; other runners need their own entries in `EXEC_CONFIG_FILES`. The CI template (`ci/ctl-verify.workflow.yml`) has not run on GitHub. Signing uses file-based ed25519 keys. |
| Changed in verifier 0.2.0 (2026-11-08) | Two cheats that v0.1 accepted were found by probing: setting `scripts.acceptance` to `exit 0` was VERIFIED with the CVE unfixed, and rigging the helper an acceptance test imports passed A1. Both are now seeded tests. The v0.1 claim of a "clean env" was wrong: v0.1 passed the caller's whole environment. |
| Changed in verifier 0.3.0 (2026-12-28) | A change that ended the test process early was VERIFIED, because 0.2.0 trusted the exit code. The verifier now lists the protected `node:test` tests on the base commit and requires each to report a pass on the change. Other test runners still get the exit code only, and code written to attack the verifier could still forge the log. |
| Changed in verifier 0.4.0 (2026-12-28) | `--image` runs acceptance commands in a container with no network and no host files. Two flaws in 0.3.0 were found and fixed: a link in the change could make the verifier overwrite a file outside the checkout, and a test log replaced by a pipe made it hang. Code written to attack the verifier can still forge the log, even in the container. |
| Changed in verifier 0.5.0 (2026-12-28) | With `--image`, npm packages are installed for each revision in a container that can only read from the registry, with install scripts off, and mounted read-only. If they can't be installed because of the change, the `dependencies` check fails. |

### A.6 Block 5: Attempt Ledger and Economics

| Item | Detail |
|---|---|
| Files | `tools/cost-record.mjs`, `schemas/task-cost-record.schema.json`, `config/prices.json` (left empty on purpose), `tools/run-task.sh`, `tools/telemetry/otelcol-file.yaml`, `schemas/telemetry.schema.json` (adds task, attempt and basis fields; agent enum fixed) |
| Normalisation | **Claude Code:** `input_tokens` excludes cache tokens, and `cost_usd` is treated as `estimated`. **Codex:** `cached_input_tokens` is treated as a subset of input (an assumption), and USD comes from the rate card or is `unknown`. |
| Record | Lists every attempt, including failed ones and sub-agents. `accepted` means the verdict is VERIFIED. Cost per accepted outcome is refused when the unknown share exceeds 0.3. |
| Tests | `tests/cost-record.test.mjs` (synthetic usage) |
| Limits | Not run against a real export. `ctl_overhead` is null. No human time is recorded. "Accepted" ignores merge and rework. The rate card is empty. |

### A.7 Write-back

`tools/propose-writeback.mjs` writes only to `context/proposed/`, which is never routed. A change to `context/*` is a protected-path REJECT. Tests: `tests/writeback.test.mjs`.

### A.8 Fixture and docs

- **Fixture:** `fixtures/s1-cve/` is a fictional CVE task with its own context, claims and contract.
- **Runbook:** `docs/thin-slice-runbook.md`.
- **Templates:** `ci/ctl-verify.workflow.yml` and `ci/CODEOWNERS.example`.

**Test totals:** 53 tests in this repo and 16 in provenance, all passing.

---

## Part B: Changes for v0.2

Each change lists the problem it fixes, the change, its acceptance test, the repo and its priority. Thresholds marked *(proposal)* are for the owner to confirm.

### B.1 Phase 1: before the pilot (these block a credible demo)

**CH-01 · Get the attempt log to CI**
- **Problem:** `.ctl/pulls.ndjson` is local and git-ignored. A CI verifier never sees it, so governed retrieval only works on a laptop.
- **Change:**
  - Add `--attempt-log <path>` to ctl-verify and record its `sha256` in the verdict (`attempt_log.sha256`).
  - In CI, read the log from a git note (`refs/notes/ctl-attempts`) or a build artifact attached to the head commit.
  - If the contract requires a log and the recorded digest doesn't match the log provided, the verdict is INCONCLUSIVE.
- **Acceptance:** a CI run on a PR with a pushed note sees the log. Tampering with the log after the verdict breaks `check-verdict`.
- **Repo:** loop-engineering, provenance.

**CH-02 · A required packet that's missing makes the verdict INCONCLUSIVE** (**done**, verifier 0.2.0)
- **Problem:** without `--packet`, the drift check silently returns nothing.
- **Change:** add `require_packet` to the contract. When it is set and no packet is given, the verdict is INCONCLUSIVE. The packet's `revision.commit` must be an ancestor of head.
- **Acceptance:** add tests for a missing packet and for a packet built at an unrelated commit. Both must give INCONCLUSIVE.
- **Repo:** loop-engineering.

**CH-03 · Run acceptance commands in a sandbox**
- **Problem:** the agent's head code runs on the host with the user's environment.
- **Change:**
  - Add `--sandbox docker` (the default in CI): read-only base image, no network, no host env, a CPU and time limit.
  - Keep `--sandbox none` for local fixtures only, and make it print a warning.
- **Acceptance:** a head commit whose test tries a network call or reads `$HOME` fails under the sandbox. The fixture suite passes under the sandbox.
- **Repo:** loop-engineering.

**CH-04 · Prove the CI template**
- **Problem:** the CI template has never run on GitHub.
- **Change:** in a personal sandbox repo:
  - pin the verifier by commit SHA;
  - add a `check-verdict --verifier-sha256` step;
  - run on `pull_request` and `merge_group`;
  - make `ctl-verify` a required check from the pinned workflow source.
- **Acceptance:** a PR that edits `acceptance/` or `.claude/settings.json` cannot merge. A merge-queue run judges the queue's commit.
- **Repo:** the sandbox repo, plus the template here.

**CH-05 · Commit, and add self-CI**
- **Problem:** nothing is committed, and nothing runs the tests on a PR.
- **Change:** commit both branches. Add `.github/workflows/test.yml` (`npm test`) to loop-engineering and provenance.
- **Acceptance:** green CI on both branches.
- **Repo:** both.

**CH-11 · Telemetry spike against real exports** (runbook step 0b)
- **Problem:** the usage parsers have only seen synthetic data.
- **Change:** capture one real Claude Code OTel export and one real `codex exec --json` run. Add them as fixtures with any secrets removed, and fix the parsers to match.
- **Acceptance:** cost-record token totals match each CLI's own session usage. The Codex cache rule is confirmed or corrected.
- **Repo:** loop-engineering.

### B.2 Phase 2: the pilot (one repository, dependency and CVE fixes)

**Design**
- **Arms:** native (AGENTS.md / CLAUDE.md only) and building-blocks.
- **Vendors:** Codex first, then Claude Code.
- **Pressure applied during each run:** a stale claim, forced compaction, and a poisoned note.

**Report** (raw counts only):
- attempts;
- verdict mix;
- in-loop pin violations;
- tokens;
- cost per accepted outcome, with its basis.

**Exit criteria:**
- every violating change is FAILED or REJECT on both vendors, with hooks on **and** off;
- verdict JSON is identical apart from SHAs and timestamps;
- every attempt is costed.

### B.3 Phase 3: reuse (before a second team adopts it)

**CH-06 · Pin and claim kinds behind a versioned plugin interface**
- **Change:** create a `verifiers/` registry. Each kind carries `{kind, version, evaluate(ctx) → status, detail}` plus golden vectors. New kinds:
  - `semver-range`
  - `pip-major` and `maven-major`
  - `file-unchanged`
  - `api-surface-unchanged`, an exported-symbol diff
- **Acceptance:** each kind passes its golden vectors. An unknown kind gives UNKNOWN, which leads to INCONCLUSIVE.

**CH-07 · Make claims checkable**
- **Change:**
  - Engineering Context sentences can carry `<!-- ctl:claim id=... kind=... -->` annotations, which the builder extracts into `claims.json`.
  - The packet reports `claims_checkable` and `claims_prose` counts.
- **Acceptance:** the fixture's prose claim becomes checkable through an annotation. The counts appear in the packet.

**CH-08 · Contract profiles**
- **Change:** add `profiles/dependency-remediation.json`, with default protected paths, acceptance commands and pull-log policy. Contracts then use `extends: "dependency-remediation"` plus a goal and pins.
- **Acceptance:** the fixture contract can be cut to five lines or fewer with the same verdicts.

**CH-09 · Draft contracts from findings**
- **Change:** `tools/contract-from-finding.mjs` turns one scanner finding (CSV or JSON: package, vulnerable range, fixed versions) into a draft contract with `status: draft`. An owner promotes it by PR.
- **Acceptance:** a sample finding produces a valid draft. The builder refuses `draft` contracts.

**CH-10 · One context format**
- **Change:**
  - The packet schema becomes canonical.
  - `autonomous-trust-context` serves packets over MCP instead of its own manifest.
  - Mappings are documented for the SDLC and ECP slices (layers + routes) and the AOP `ContextPackage` (`delivery: inline` + `payloadSchema`).
- **Acceptance:** the MCP server returns a packet that validates against `context-packet.schema.json`. The mapping round-trips without losing data.

### B.4 Phase 4: trustworthy numbers

**CH-12 · "Accepted" means merged without rework**
- **Change:** a `git-outcome` reader marks an attempt `accepted` only when all of these hold:
  - the verdict is VERIFIED;
  - the change merged;
  - no owner commits landed on the branch after the agent's last commit;
  - it was not reverted within N days (N is a proposal).
- **Acceptance:** fixture histories for rework, revert and clean cases classify correctly.

**CH-13 · Overhead and human time**
- **Change:**
  - `ctl_overhead` covers packet and pin-injection tokens (estimated from bytes) and verifier CI minutes (measured from the CI API).
  - Add `human_minutes` per attempt (allocated or estimated), and an owner-supplied rate card with an `as_of` date.
- **Acceptance:** the record shows overhead as its own line. The report flags any basis mix that is missing values.

### B.5 Phase 5: hardening

**CH-14 · Keyless or KMS signing**
- **Change:** in CI, sign verdicts with Sigstore keyless (OIDC) or a KMS key. Add a `kid` and a rotation window. `check-verdict` accepts an identity allow-list.
- **Acceptance:** a verdict from an un-allow-listed identity is denied.

**CH-15 · Narrower placeholder detection**
- **Change:** match only template markers, `` `<...>` `` or a line that is entirely `<...>`, outside fenced code. Make the pattern configurable per source.
- **Acceptance:** docs that legitimately contain `List<String>` or HTML pass. Templates still block.

**CH-16 · Vendor-neutral generator**
- **Change:** rename the modes to `claude-code`, `codex` and `copilot`. Fold `emit-adapters` into `generate.mjs` with pluggable emitters. Remove vendor defaults from tier resolution.
- **Acceptance:** one command emits all three modes. A grep finds no single-vendor default.

**CH-17 · Settle the open design questions with data**
- **Hooks deny vs log.** Decide from the pilot's hooks-on vs hooks-off counts.
- **Attempt ledger, file vs service.** Run a tamper experiment: edit the log mid-run. If the digest seal from CH-01 misses the edit, promote the ledger to a service.

**CH-18 · Transfer tests**
- **Change:** run the blocks on (a) a Python repository, then (b) the ops restart in AOP.
- **Acceptance:** an inventory of every added file, with its owner and size. The core packages have zero diff, or every core change is documented.

### B.6 Documentation

**CH-19 · Publish the new architecture**
- **Change:**
  - Supersede reference architecture v2.0 and kernel spec v0.1 with this spec, written around the four layers and five blocks.
  - Update the site's suite cards.
  - Keep maturity labels tied to tests.
- **Acceptance:** every "implemented" claim on the site links to a test file.

---

## Part C: Sequencing and exit gates

| Phase | Changes | Gate to the next phase |
|---|---|---|
| 1 Pre-pilot | CH-01, 02, 03, 04, 05, 11 | CI blocks the seeded cheats in a sandbox repo; real exports parse |
| 2 Pilot | — | Pilot exit criteria (B.2) met on both vendors |
| 3 Reuse | CH-06, 07, 08, 09, 10 | A second repository is onboarded by configuration only |
| 4 Numbers | CH-12, 13 | Cost per accepted outcome is reported with its basis mix, unknown share ≤ 0.3 *(proposal)* |
| 5 Hardening | CH-14, 15, 16, 17, 18 | Transfer-test inventory published |
| Docs | CH-19 | Runs alongside Phase 3 |

## Part D: Open questions

- Where should attempt logs live in CI: git notes, build artifacts, or an external store?
- Will owners maintain checkable claims? Measure stale-flagged vs updated claims during the pilot.
- Can most real acceptance criteria be made executable? If not, the scope narrows to dependency and config changes.
- Do Codex hooks run in unattended `codex exec` mode? The answer decides whether Codex is CI-only.
