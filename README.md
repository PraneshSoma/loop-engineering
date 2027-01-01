# Loop Engineering v2.1

An agentic SDLC pipeline you run two ways — **Copilot** or **model-agnostic
(Claude Code)** — from a **single source of truth**. Per-agent model selection,
budgets, and guardrails live in one config; both modes are generated from it.

> **Start here:** [the engineering accelerator on one page](docs/one-page.md), then [the three-minute demo](docs/demo.md).
> It runs one coding task under a budget, checks the result independently, and remembers what you taught it.
> The rest of this page covers the agent pipeline it grew from.

## The single-source principle (read this first)

"User chooses Copilot or agnostic" does **not** mean two hand-maintained copies.
That drifts the moment you edit one. Instead:

```
agents/*.md                 ← canonical agent BODIES (no frontmatter)   ─┐
config/loop.config.json     ← tiers, budgets, guardrails, telemetry      ├─► tools/generate.mjs ─►  modes/copilot/
                                                                         ─┘                          modes/agnostic/
```

You edit `agents/` and `config/`. You run `node tools/generate.mjs`. Both modes
fall out, always in sync. **Never edit files under `modes/` by hand** — they're
build output.

## Layout

```
loop-engineering/
├── agents/                  # SINGLE SOURCE — bodies only (full 12-agent fleet + supervisor)
│   ├── supervisor.md
│   ├── discovery.md  requirements.md            # Phase 1 · Discovery
│   ├── adr.md  lld.md  story_gen.md             # Phase 2 · Design
│   ├── planning.md  codegen.md  testgen.md  rfc.md   # Phase 3 · Build (inner loop)
│   └── shadow.md  review.md  release.md         # Phase 4 · Validate & Release
│   ├── supervisor.md  planning.md  codegen.md  testgen.md  rfc.md
├── config/
│   └── loop.config.json     # tiers · budgets · guardrails · telemetry · economics
├── context/                 # Product · Engineering · Build Context + routing manifest
├── schemas/                 # pipeline_state · telemetry · audit_log (JSON Schema)
├── packages/
│   ├── accelerator/         # run one task under a budget, verify it, record the cost
│   └── ctl-verify/          # the independent verifier
├── tools/
│   ├── generate.mjs         # single source -> both modes
│   └── build-context-packet.mjs # stage-scoped, content-hashed context routing
├── modes/                   # GENERATED — do not hand-edit
│   ├── copilot/.github/     # agents/*.agent.md + prompts + copilot-instructions
│   └── agnostic/core/       # *.md + models.json + CLAUDE.md
├── dashboards/              # engineering · leadership · executive (+ index)
└── docs/
```

## Model selection — tier-based, set once

Agents are assigned an **abstract tier** (`strong` / `mid` / `cheap`), never a
hardcoded model. Each mode resolves the tier to a concrete model:

```jsonc
"agent_tiers":   { "supervisor":"strong", "planning":"strong",
                   "codegen":"mid", "testgen":"mid", "rfc":"cheap" },
"tier_resolution": {
  "copilot":  { "strong": {"model":"claude-opus-4.6","fallback":"gpt-5.1"}, ... },
  "agnostic": { "strong": {"model":"claude-opus-4.6","fallback":"claude-sonnet-4.6"}, ... }
}
```

- Change an agent's **tier** → both modes update on regenerate.
- **Copilot** routes cross-provider per agent (Claude / GPT / Gemini).
- **Agnostic** runs single-provider at runtime (Claude Code = Claude family), so
  per-agent choice stays *within the chosen frontier family*. Swap the whole
  family by editing three lines in `tier_resolution.agnostic`.

## Budgets & guardrails (enforced by the supervisor)

Hard stops in `config.budgets`: per-agent / per-story / per-run token ceilings,
iteration cap, wall-clock cap, USD spend cap, 80% alert. Whichever trips first
halts. Engineers may lower (never silently raise) any limit at invocation:

```
/run-pipeline req=REQ-XXX --max-story-tokens=150000 --spend-cap=8
```

Guardrails in `config.guardrails`: context isolation (the real fix for O(n²)
token growth), error taxonomy (transient → backoff, deterministic → self-heal,
structural → escalate), **real test gate** (the real test-command exit code, not
self-report), self-heal with **repetition detection** (halt early if the same
failure recurs), per-story git checkpoint + auto-revert, atomic state writes,
run lock, secret scan, prompt+model version pinning.

## Composite Context — faster loops without context drift

The loop separates context into four layers:

- **Product Context** — users, problem, outcomes, scope, priorities, and terms.
- **Engineering Context** — current architecture, module boundaries,
  integrations, constraints, topology, and quality commands.
- **Build Context** — compact non-negotiable code, safety, and test rules.
- **Delivery Context** — approved Discovery, Requirements, ADR, LLD, story, and
  validation artifacts.

`context/composite-context.json` routes only the relevant layers to each stage.
The Supervisor creates a SHA-256-backed packet before every handoff; unchanged
inputs reuse the same cache key, and missing required sources stop the loop.
This prevents every agent from rescanning the repository and prevents the full
accumulated transcript from growing across stages. See `context/README.md`.

## Telemetry → the three dashboards

Every agent run emits one record (`schemas/telemetry.schema.json`) to
`telemetry/events.ndjson`. The dashboards read it:

| Dashboard | Capital observed | Measures |
|-----------|------------------|----------|
| `dashboards/engineering.html` | Token Capital | token burn/agent, cost/story, first-pass rate, fallback freq |
| `dashboards/leadership.html`  | Compounding Loop | velocity, cycle time, PR throughput, OI blockers, phase completion |
| `dashboards/executive.html`   | All three | cost saved (TCO), hours redirected, risk reduction, portfolio health |

Open `dashboards/index.html` for the set. Data is **representative** until
telemetry emits; the executive ROI figures stay blank until `config.economics`
carries the real engineer day-rate and manual baseline — by design, no fabricated
TCO.

## Quickstart

### Prerequisites
- Node.js 18+ (for `tools/generate.mjs`)
- Your target codebase in a git repo
- A surface to run the loop: GitHub Copilot (custom agents need a Pro+, Business,
  or Enterprise plan) **or** Claude Code

### Step 1 — Make it yours (fill the placeholders)
This is a template; the agent bodies and config ship with placeholders. Before
the first run:

1. **`agents/`** — replace the `PLACEHOLDER` sections in `codegen.md`,
   `testgen.md`, `planning.md` (and the others as needed) with your project's
   story types and coding rules. Put the non-negotiable rules where they belong:
   create a project context file your agents read (Copilot:
   `.github/copilot-instructions.md`; Claude Code: `CLAUDE.md` — both are
   generated, so seed them from `config.initiative` + your rules).
2. **`context/`** — fill Product Context, Engineering Context, and the compact
   Build Rules. Update the routing manifest only if your artifact paths differ.
3. **`agents/supervisor.md`** — replace the placeholder story queue (`PHASE A…D`)
   with your initiative's stories in dependency order. Or let the **Story Gen
   agent** produce the queue from your requirement (Phases 1–2).
4. **`config/loop.config.json`** — set:
   - `initiative` → your real ID (replaces `REQ-XXX`)
   - `guardrails.test_command` / `lint_command` → your stack's commands
   - `agent_tiers` → which agents get strong/mid/cheap models (defaults are sane)
   - `budgets` → tighten if you want lower ceilings

> Not sure what good looks like? The companion `partner-commerce-demo` package
> is a fully filled-in example of every placeholder, plus a worked story.

### Step 2 — Generate both modes
```bash
node tools/generate.mjs
```
Emits `modes/copilot/` and `modes/agnostic/` from the single source. Re-run this
after any edit to `agents/` or `config/` — never hand-edit `modes/`.

### Step 3 — Install into your repo
- Copy `context/` and `tools/build-context-packet.mjs` into the corresponding
  paths in the target repo, then fill the three context templates.
- **Copilot:** copy `modes/copilot/.github/` into your repo root.
- **Claude Code:** point it at `modes/agnostic/` (it reads `CLAUDE.md` + `core/`).

### Governed single task (no pipeline)
For one task, such as a CVE fix, on Claude Code or Codex, use the five building blocks instead of the 12-stage loop:
1. Task contract
2. Composite Context packet
3. Emitted adapters (AGENTS.md / CLAUDE.md and hooks)
4. `ctl-verify`, the out-of-band verifier
5. The task cost record

`fixtures/s1-cve/` is a worked example. [`docs/thin-slice-runbook.md`](docs/thin-slice-runbook.md) explains how to run it live. `npm test` covers the blocks.

### Step 4 — Run the loop
```
/run-pipeline req=<your-initiative-id>        # full requirement
/run-pipeline req=<id> story=A-01             # a single story
/run-pipeline resume                          # pick up from saved state
/run-pipeline req=<id> --max-story-tokens=150000 --spend-cap=8   # tighten budgets
```

During the loop the supervisor pauses at each HIL gate. Commands:

| Command | Effect |
|---|---|
| `APPROVE` | accept the stage, advance |
| `REVISE <feedback>` | redo the stage with your feedback |
| `SKIP` | skip this story, move to the next |
| `PAUSE` | finish the stage, save state, stop |
| `HALT` | stop now, save state |
| `STATUS` | print the current pipeline state |

First run keeps all gates ON. Once you trust a stage on this codebase, set it to
`false` under `hil` in config — it then auto-gates on its real test/quality check
and self-heals on failure.

### Step 5 — Watch it
Open `dashboards/index.html` for the three dashboards (engineering / leadership /
executive) and `dashboards/sdlc_loop.html` for the live fleet animation. They read
`telemetry/events.ndjson` once the loop starts emitting.

> IntelliJ users: reference repo context with `@project`, not `@workspace`.

---

_Loop Engineering v2.1 — single source · two modes · budgets + guardrails + telemetry_
