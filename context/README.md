# Composite Context

Composite Context gives every loop stage the smallest authoritative context it
needs. It prevents later agents from repeatedly rediscovering the product,
architecture, repository, and prior decisions.

## Context layers

| Layer               | File                     | Owned by                  | Purpose                                                                                                              |
| ------------------- | ------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Product Context     | `product-context.md`     | Product/business          | Why the product exists, who it serves, scope, outcomes, language, and priorities.                                    |
| Engineering Context | `engineering-context.md` | Engineering/platform      | What exists now: architecture, module boundaries, runtime/data flows, integrations, constraints, and local commands. |
| Build Rules         | `CONTEXT.md`             | Tech leads                | The short list of non-negotiable implementation and test rules applied to every story.                               |
| Delivery Context    | `pipeline/` artifacts    | Loop stages and approvers | Discovery, requirements, ADRs, LLD, story queue, plans, tests, and review evidence.                                  |

`composite-context.json` is the machine-readable routing manifest. The
Supervisor resolves it before each handoff with
`tools/build-context-packet.mjs`.

## Why loops are faster

- Discovery reads Product and Engineering Context once instead of reconstructing
  them from the repository.
- Design stages reuse the current architecture and load only approved artifacts.
- Build stages receive story acceptance criteria plus only the specification,
  LLD, and ADRs referenced by that story.
- Every source is SHA-256 hashed. Unchanged inputs produce the same cache key.
- Generated packets are pointers, not copies of every document, so the full
  accumulated transcript is never passed downstream.
- Repository-wide search requires a recorded missing-context reason.

## Setup

1. Fill `product-context.md`, `engineering-context.md`, and `CONTEXT.md` for the
   consuming project.
2. Adjust paths or stage routes in `composite-context.json` if the project uses
   different artifact locations.
3. Set `config/loop.config.json#initiative`; packet metadata reads the initiative
   from that single source of truth.
4. Generate a packet:

```bash
node tools/build-context-packet.mjs --stage discovery
node tools/build-context-packet.mjs --stage planning --story A-01
node tools/build-context-packet.mjs --stage codegen --story A-01 --stdout
# A single task with no pipeline, read from a protected commit of another repo:
node tools/build-context-packet.mjs --root ../my-service --ref origin/main --stage codegen --task task-contract.json --stdout
```

Packets are written under the git-ignored `pipeline/.context/` directory. A packet is
**blocked** (exit code `2`, `status: "blocked"`, no sources, nothing written to disk) when
any of the following is true:
- a required source is missing, empty, or still contains template placeholders;
- a source is past its `max_age_days` review window;
- a referenced ADR doesn't exist or isn't `Status: Accepted`;
- a story has no acceptance criteria.

Paths are confined to the repo. Sources under `context/proposed/` are never routed.

`--ref` reads the manifest and every source from a git revision instead of the working
tree, so uncommitted or agent-made edits can't change what an agent is told. Each source
records the `revision`, `trust_tier` and `owner` it was read with. The cache key changes
when the commit changes.

## Maintenance

- Update Product Context when users, outcomes, priorities, scope, or product
  language changes.
- Update Engineering Context when architecture, integrations, local topology,
  module ownership, or engineering constraints change.
- Keep Build Rules compact. Move explanatory architecture into Engineering
  Context instead of growing the always-loaded rules file.
- Accepted ADRs are immutable; add a superseding ADR instead of rewriting one.
