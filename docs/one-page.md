# The engineering accelerator on one page

**The problem.** Coding agents write changes quickly. What a team still has to know is whether a change is right, what it cost, and whether the agent stayed inside its limits.

**The idea.** Treat the agent as a fast contributor you don't have to trust. Give it a clear task, a budget and a closed room to work in. Check its work somewhere it can't reach. Let a person decide, and keep what was learned.

```
task + contract
      │
      ▼
 knowledge and memory ──► agent, in a sandbox, on a budget ──► independent check ──► a person decides
      ▲                                  ▲                          │                       │
      │                                  └── rejected: try again ───┘                       │
      └───────────────────── lessons a person approves ◄────────────────────────────────────┘
```

## Six layers

| Layer | Question it answers | What's here |
|---|---|---|
| **Knowledge** | What does the code say? | Search by keyword, by meaning or both (RAG) |
| **Persistence** | What happened, and what did we learn? | A record of every run, and lessons a person approves (memory) |
| **Execution** | Who does the work, and when does it stop? | One command, with limited retries, time and spending |
| **Governance** | What is the agent allowed to do? | A sandbox with no internet and no credentials; protected files; a person's decision |
| **Assurance** | Is the change right? | A separate checker that judges against the contract from before the change |
| **Value** | Was it worth it? | Cost and review time per accepted change, counting the failures |

## What has been measured

| Question | Result |
|---|---|
| Does search find the code a fix needs? | On 80 past fixes in one open-source project, a changed file was in the best 8 pieces for 70% with keywords and 78% with both. The gain missed the mark set beforehand (p = 0.07), so keywords are the default. [Details](knowledge-search.md) |
| Does the agent use a lesson? | 8 of 8 runs with memory, 0 of 8 without. [Details](memory.md) |
| Does more setup around the agent always help? | No. On three small practice tasks, adding context, instructions and hooks together raised cost by 22 to 42% with no gain in quality. [Details](thin-slice-runbook.md) |

## What it doesn't show yet

- Whether search or memory leads to better changes on real work. [Three tasks on a real project](real-project-tasks.md) are ready to run.
- Cost per accepted change on a real project.
- Use by a team. It's one person, one machine, one agent (Claude Code), and npm projects in the sandbox.
- It's an alpha. No security specialist has reviewed the sandbox.

Try it: [a three-minute demo](demo.md). How it's built: [packages/accelerator](../packages/accelerator).
