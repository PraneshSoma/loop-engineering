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
```

Packets are written under the git-ignored `pipeline/.context/` directory.
Missing required sources produce exit code `2`, so the Supervisor stops before
invoking an agent with incomplete context.

## Maintenance

- Update Product Context when users, outcomes, priorities, scope, or product
  language changes.
- Update Engineering Context when architecture, integrations, local topology,
  module ownership, or engineering constraints change.
- Keep Build Rules compact. Move explanatory architecture into Engineering
  Context instead of growing the always-loaded rules file.
- Accepted ADRs are immutable; add a superseding ADR instead of rewriting one.
