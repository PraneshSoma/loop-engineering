# ctl: one task, start to finish

Runs a coding task under a budget, has the change checked independently, and keeps a record of what it cost.

> **Alpha.** The sandbox has been tested against the escapes listed below, not reviewed by a security specialist.

## Try it

You need Node 22.13 or later, git, and Docker 28 or later. The sandbox also needs a credential to hand to its gateway:

```bash
claude setup-token                         # for a Claude plan. Prints a token.
export CLAUDE_CODE_OAUTH_TOKEN=<token>     # or ANTHROPIC_API_KEY, billed per use
```

The first run builds a 2.5 GB image.

The repository needs a committed `task-contract.json`: the goal, the files that may change, the files that may not, and at least one command that must pass ([schema](../../schemas/task-contract.schema.json), [example](../../fixtures/s2-discount/task-contract.json)). If there's a `TASK.md`, the agent is told to follow it.

```bash
node packages/accelerator/cli.mjs run --repo ../my-project --budget-usd 0.50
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

## The sandbox

```
your machine ── ctl ──┬── agent container ── private network ── gateway container ── api.anthropic.com
                      └── check container (no network)
```

| | Agent | Checks |
|---|---|---|
| Files | Its copy of the repository, nothing else of yours | A clean checkout, nothing else of yours |
| Network | The gateway only | None |
| Credential | None. The gateway adds it. | None |
| Limits | 4 GB memory, 2 CPUs, 512 processes, a time limit | The same, and 2 minutes for each command |

The gateway passes on model calls and telemetry only. It refuses features that make the provider fetch an address, because those could carry your code out.

`tests/sandbox.accelerator.test.mjs` tries to read a host file, reach the host, reach another address, look up a name, write to the system, find the Docker socket and see the credential. All are blocked, and all but the name lookup are confirmed to work from an ordinary container, so the probes themselves are sound.

### Packages

If the project has a `package-lock.json`, its packages are installed before the agent starts, by `npm ci` in a separate container. That container can only read from the npm registry, sees only the package files, and runs no install scripts. The agent and the checks get the result read-only.

If a change alters the lockfile, the checks install that version and judge the change with it. Packages from another host, or that don't match their digest, fail the change. Installs are kept in `~/.ctl/packages` and reused. You can delete that folder at any time.

### Without Docker

If Docker isn't available the run fails. It never continues without the sandbox. `--trusted` turns the sandbox off, for code you trust: the agent then runs as you, with your Claude Code sign-in.

## The record

One SQLite file, `~/.ctl/ctl.db` (or `$CTL_HOME`): tasks with the exact contract, runs, attempts, decisions, state changes, and a SHA-256 for each evidence file. Transcripts, diffs and verdicts are in `~/.ctl/runs/<run>/`. They can contain your source code, so treat them as you would the repository.

## Memory

The record says what happened. Memory is what was learned from it, given to later runs in the same repository.

1. **Draft.** A failed check, or a rejection with a note, leaves a draft that says what went wrong.
2. **Approve.** You turn a draft into a lesson, in your own words. A reviewer's note can be approved as it is.
3. **Use.** With `--memory`, a run gives the agent the approved lessons. Up to five are all given. Beyond that, it's the five that best match the task's words.

```bash
ctl lessons
ctl lesson approve 3 --text "Every change to a parser needs a test with an empty input."
ctl lesson retire 3
ctl run --repo ../app --budget-usd 0.50 --memory --search keyword
```

- **A person approves every lesson.** An agent that could write its own memory could teach itself to skip a check, so approving needs a terminal.
- **Each run records the lessons it was given**, word for word. `ctl lessons` shows how many of those runs were verified first time, so you can retire one that isn't helping.
- **Lessons belong to the folder a repository is in.** Move the repository and they don't follow.
- In a small live test the agent followed a lesson in 8 of 8 runs with memory and 0 of 8 without: [docs/memory.md](../../docs/memory.md).

## Choices

| Choice | Why | Cost |
|---|---|---|
| SQLite built into Node | Nothing to install or run | Node still calls it experimental. One machine only. |
| Two stops for the budget: Claude Code's own cap, and a watcher that kills the agent | Neither has to be trusted alone | Both only know a call's cost once it finishes |
| The accelerator reads changes into its own git database | A hook planted in the agent's `.git` ran during testing. Its `.git` is no longer read. | A second copy on disk |
| Docker, rather than Claude Code's own sandbox | That one covers shell commands only, and its docs say it isn't a security boundary | Docker has to be installed |
| Retry only after a failed check | An agent error or an unknown cost would probably repeat, and spend more | You start those again yourself |

## Known limits

- **A run can end slightly over budget,** by up to the cost of the model call in progress. In one live run with a $0.002 budget, it stopped at $0.0026.
- **A container isn't a virtual machine.** It shares the host's kernel, so a kernel flaw could be a way out.
- **What the agent reads goes to the model provider.** That's how it works, so don't run it on code you can't send there.
- **Costs come from the agent's own container.** Totals that fall, or miss calls the gateway saw, stop the run, but a hostile agent could still understate them.
- **Code written to attack the checks could still forge a test result.** The sandbox stops it reaching your machine, not lying about its own tests.
- **An interrupted run is marked as interrupted, not resumed.** Start it again.
- **Costs are Claude Code's own estimate,** not a bill. On a subscription they show usage, not money charged.
- **npm projects only,** with a committed `package-lock.json` and packages from the public npm registry. Yarn, pnpm, private registries and Git dependencies aren't supported.
- **The agent can't add or upgrade a package,** because it has no way to download one.
- **Packages that need an install script to work,** such as some native modules, may fail.
- **Claude Code only.** The adapter is one file, but no second agent has been tried.
- **No live model run in the sandbox yet.** The real Claude Code was tested in it with a stand-in for the model. The three live runs, on two small practice tasks, came before the sandbox. Tested on Linux only, not on a Mac.
- Networks that inspect TLS work if `NODE_EXTRA_CA_CERTS` is set. Ones that need an HTTP proxy work for building the image only.
