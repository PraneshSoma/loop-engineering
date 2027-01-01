# A three-minute demo

A shop charges a different total depending on the order you enter coupons. An agent fixes it, you reject the fix for a reason no test covers, and the next run gets it right.

**Before you start.** You need Node 22.13 or later, git, and Claude Code signed in. It cost under one cent on Haiku in rehearsal, and used about 35 seconds of agent time.

This demo uses `--trusted`, which runs the agent **without the sandbox**, so it needs no Docker. That's fine for this small project, which comes from this repository. Don't use it on code you don't trust.

```bash
alias ctl="node $PWD/packages/accelerator/cli.mjs"
export CTL_HOME=$(mktemp -d)          # keeps the demo out of your real record
node tools/demo-project.mjs ../shop-demo
```

## 1. Knowledge (30 seconds)

```bash
ctl search "coupon order changes the total" --repo ../shop-demo
```

> "The agent doesn't get the whole repository. It gets the few pieces that match the task, with file and line numbers, so I can see what it was told."

## 2. Run and check (45 seconds)

```bash
ctl run --repo ../shop-demo --budget-usd 0.10 --search keyword --trusted --model haiku
```

> "It works on a copy, with a budget. When it says it's done, I don't take its word for it. A separate checker runs the tests against the contract from before the change."

It ends with `VERIFIED` and prints the next two commands. Copy the first to show the change.

## 3. Reject it (30 seconds)

```bash
ctl decide <run> reject --minutes 2 --note 'Explain each fix in a code comment that starts with "Why:".'
ctl lessons
```

> "The tests pass, but I'm the reviewer and I want the reason written down. No test knows that. My note is now a draft lesson, and a draft changes nothing."

## 4. Remember it (60 seconds)

```bash
ctl lesson approve 1
ctl run --repo ../shop-demo --budget-usd 0.10 --search keyword --memory --trusted --model haiku
```

> "Only a person can approve a lesson. If the agent could write its own memory, it could teach itself to skip a check."

Show the new change with the `git diff` command it prints. The comments now start with "Why:".

## 5. What it cost (15 seconds)

```bash
ctl decide <second run> accept --minutes 1
ctl report
```

> "This is the cost of each accepted change, with the rejected run included. Failures are part of the price."

## If something goes wrong

| What you see | What to do |
|---|---|
| The first run already has "Why:" comments | Reject it for something else you'd want, and approve that |
| `Stopped`, or a rejected attempt | Say so and show the reason. Stopping safely is part of the design. |
| No internet | Show `ctl search`, which works offline, and walk through [the one-page explanation](one-page.md) |

To start again, delete `../shop-demo` and set a new `CTL_HOME`.
