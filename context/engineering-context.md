# Engineering Context — `<system or product name>`

> Engineering-owned orientation reused by every loop phase. Capture the current
> implemented system and its boundaries. Keep non-negotiable coding rules short
> and duplicated only in `CONTEXT.md` when every Build agent must always see them.

## Engineering objective

`<What the system must reliably do and the central technical invariant.>`

## Current implementation status

`<What is implemented, what is simulated, what is scaffolded, and what is not yet built.>`

## System architecture

```text
<small component/data-flow diagram>
```

## Repository and module map

| Path/module | Responsibility                  | Owner         |
| ----------- | ------------------------------- | ------------- |
| `<path>`    | `<single clear responsibility>` | `<team/role>` |

## Runtime flow

1. `<Input or trigger>`
2. `<Validation/transformation>`
3. `<Core processing>`
4. `<Persistence or side effect>`
5. `<Verification/output>`

## Data architecture

- System of record: `<database or service>`
- Cache: `<technology, ownership, consistency/TTL behavior>`
- Events/queues: `<technology and delivery guarantees>`
- Tenant/security boundary: `<partitioning and access rule>`
- Retention/audit: `<policy or open item>`

## Integration inventory

| External system | Read/write     | Authentication | Failure behavior           | Status                     |
| --------------- | -------------- | -------------- | -------------------------- | -------------------------- |
| `<system>`      | `<read/write>` | `<method>`     | `<timeout/retry/fallback>` | `<real/simulated/planned>` |

## Technology baseline

- Language/runtime: `<version>`
- Frameworks: `<frameworks>`
- Persistence: `<database/ORM>`
- Build/package manager: `<tool>`
- Test framework: `<tool>`
- Deployment: `<platform>`

## Security and authorization boundaries

1. `<Identity and authorization invariant>`
2. `<Secret-handling invariant>`
3. `<Data isolation invariant>`
4. `<Mutation or privileged-action boundary>`

## Reliability and operational constraints

- `<SLO, timeout, retry, idempotency, or recovery constraint>`
- `<Observability and alerting requirement>`
- `<Known capacity or dependency limit>`

## Local development topology

| Service     | Address/port | Start command |
| ----------- | ------------ | ------------- |
| `<service>` | `<URL>`      | `<command>`   |

## Quality commands

```bash
<type-check command>
<test command>
<lint command>
<format command>
```

## Production versus local substitutions

| Local/demo implementation | Production boundary                          |
| ------------------------- | -------------------------------------------- |
| `<local substitute>`      | `<required production component or control>` |

## Accepted decisions

- `<ADR reference and one-line consequence>`

## Known gaps and open questions

- `OI-ENG-01 — <question, owner, and what it blocks>`

## Freshness

- Last reviewed: `<YYYY-MM-DD>`
- Reviewed by: `<role/person>`
- Update trigger: `<architecture, dependency, topology, or constraint change>`
