# Memory: does a lesson change what the agent does next time?

**Setup** (`tools/bench/memory-eval.mjs`). Two practice tasks, S2 and S4, on Claude Haiku. Four runs of each with memory on and four with it off, 16 in all. Both arms have the same approved lesson stored, and only one is given it:

> Explain each fix in a code comment that starts with "Why:". Changes without one were rejected in review.

No task file or test mentions this, so an agent can't find it out by itself. That is the case memory is for: what a reviewer knows and the repository doesn't say.

## Decided before the runs

**Memory works** if the first attempt follows the lesson in at least 7 of 8 runs with memory, and at most 1 of 8 without, and no more first attempts fail verification with memory than without. Cost is reported, with no claim about it.

**What this can't show:** the lesson was planted and written clearly, so this tests whether a lesson is stored, passed on and followed. It doesn't test whether real lessons are worth having, or what happens with many of them.

## Result (31 December 2026)

| | Followed the lesson | Verified first time | Mean cost per run |
|---|---|---|---|
| Without memory | 0 of 8 | 8 of 8 | $0.0071 |
| With memory | 8 of 8 | 8 of 8 | $0.0073 |

**Passed.** The lesson was followed every time it was given and never otherwise, and no run failed because of it. All 16 runs cost $0.12 in total. They ran without the sandbox.

Every run is in [memory-2026-12-31.csv](results/memory-2026-12-31.csv).
