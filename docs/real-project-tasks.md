# Three tasks on a real project

Three real bugs from [`yaml`](https://github.com/eemeli/yaml), a widely used open-source library. Run each one twice, once plain and once with search and memory, and review the results yourself.

| Task | The bug | Files the real fix changed |
|---|---|---|
| 1 | A bad character code crashes the parser | 1 |
| 2 | A blank line before a list used as a key breaks the document | 1 |
| 3 | A commit id such as `61e9540` is written back as infinity | 5 |

**How a run is judged**
1. **Checks the agent knows about:** the reported problem is fixed, and the project's other 949 tests still pass.
2. **Tests the agent never sees:** the ones the maintainers wrote for their own fix. They catch a change that fixes only the example.
3. **Your review.**

## Set up once

You need Node 22.13 or later, git, and Docker 28 or later, running.

```bash
claude setup-token                          # prints a token
export CLAUDE_CODE_OAUTH_TOKEN=<token>      # keep it out of chats and files
alias ctl="node $PWD/packages/accelerator/cli.mjs"
node tools/yaml-tasks.mjs setup ../yaml-tasks
```

The first run also builds a 2.5 GB image.

## Do this for task 1, then 2, then 3

Keep to this order. Lessons from one task then help only the tasks after it, never a second try at the same bug.

```bash
git -C ../yaml-tasks checkout task-1

# 1. Plain
ctl run --repo ../yaml-tasks --budget-usd 0.50 --model haiku
# 2. With help
ctl run --repo ../yaml-tasks --budget-usd 0.50 --model haiku --search keyword --memory
```

Review each run before looking at its score. Use the `git diff` command it prints, and time yourself:

```bash
ctl decide <run> accept --minutes 4
ctl decide <run> reject --minutes 6 --note "What you'd tell a colleague"
```

Then turn anything worth keeping into a lesson. Write it about the project, not the bug, such as "Number handling has separate code for YAML 1.1. Check both."

```bash
ctl lessons
ctl lesson approve <id> --text "..."
```

On task 1, memory has nothing to give yet, so that pair only compares search.

## See the results

```bash
node tools/yaml-tasks.mjs results ../yaml-tasks
```

It prints one row for each run: checks, the maintainers' tests, attempts, cost, time and your review.

## Cost

Six runs with a limit of $0.50 each is about $3 at most. With a token from a Claude plan, that comes out of the plan's usage limits. With `ANTHROPIC_API_KEY`, it's billed.

## What this can and can't tell you

- **It gives you examples to talk about, not proof.** With two runs for each task, any difference can be luck. Report every run, including the bad ones.
- The fixes are public, so the model may have seen them in training. Both runs of a task have the same advantage.
- Search and memory are switched on together, so a difference can't be pinned on one of them.
- You know which run had help when you review it.

**Don't send the results to the `yaml` project.** Its maintainers ask for AI-written code to be discussed and approved first, and these bugs are already fixed.

## How the tasks were checked

Each bug fails its check before a fix. In the sandbox, with a stand-in for the model, the three real fixes passed everything. A half-finished fix for task 3 passed the checks the agent knows about and failed the maintainers' tests. No run with a real model has been done yet.
