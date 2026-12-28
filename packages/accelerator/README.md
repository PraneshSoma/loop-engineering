# ctl: one task, start to finish

Runs a coding task under a budget, has the change checked independently, and keeps a record of what it cost.

> **Alpha, and not sandboxed.** The agent and the project's tests run on your machine, as you. Use it only on code you trust.

## Try it

You need Node 22.13 or later, git, and Claude Code signed in. Runs use your Claude plan or API credit.

The repository needs a committed `task-contract.json`: the goal, the files that may change, the files that may not, and at least one command that must pass ([schema](../../schemas/task-contract.schema.json), [example](../../fixtures/s2-discount/task-contract.json)). If there's a `TASK.md`, the agent is told to follow it.

```bash
node packages/accelerator/cli.mjs run --repo ../my-project --budget-usd 0.50 --trusted
node packages/accelerator/cli.mjs list
node packages/accelerator/cli.mjs show <run>
node packages/accelerator/cli.mjs decide <run> accept --minutes 4
node packages/accelerator/cli.mjs report --hourly-rate 100
```

## What a run does

1. Copies the repository. The agent works in the copy, which has no remote to push to.
2. Starts the agent with what's left of the budget, and watches its reported cost as it works.
3. Turns the result into one commit, and has [`ctl-verify`](../ctl-verify) judge it against the contract from before the change.
4. If it's rejected, tries again with the reasons, up to `--attempts` (3).
5. If it's verified, adds a `ctl/<run>` branch to your repository. It never merges, and never touches your working files.

A run ends **ready** (for you to review) or **stopped**: budget, time limit, attempts used up, nothing changed, agent error, cost unknown, or interrupted. If the cost can't be measured the run stops, because the budget couldn't be enforced.

Verified isn't accepted. Only `decide`, typed in a terminal, does that, and it records your review time. `report` divides the cost of **every** run, failures included, by the changes you accepted.

## The record

One SQLite file, `~/.ctl/ctl.db` (or `$CTL_HOME`): tasks with the exact contract, runs, attempts, decisions, state changes, and a SHA-256 for each evidence file. Transcripts, diffs and verdicts are in `~/.ctl/runs/<run>/`. They can contain your source code, so treat them as you would the repository.

## Choices

| Choice | Why | Cost |
|---|---|---|
| SQLite built into Node | Nothing to install or run | Node still calls it experimental. One machine only. |
| Two stops for the budget: Claude Code's own cap, and a watcher that kills the agent | Neither has to be trusted alone | Both only know a call's cost once it finishes |
| The accelerator reads changes into its own git database | A hook planted in the agent's `.git` ran during testing. Its `.git` is no longer read. | A second copy on disk |
| Retry only after a failed check | An agent error or an unknown cost would probably repeat, and spend more | You start those again yourself |

## Known limits

- **A run can end slightly over budget,** by up to the cost of the model call in progress. In one live run with a $0.002 budget, it stopped at $0.0026.
- **No sandbox.** An agent running as you could reach your files, including this record. The checks catch bad changes, not a hostile agent.
- **An interrupted run is marked as interrupted, not resumed.** Start it again.
- **Costs are Claude Code's own estimate,** not a bill. On a subscription they show usage, not money charged.
- **Dependencies aren't installed.** The checks run in a clean checkout, so a project that needs `npm install` first has to do it in its acceptance command.
- **Claude Code only.** The adapter is one file, but no second agent has been tried.
- Live-tested on three runs of two small practice tasks, not on a real project.
