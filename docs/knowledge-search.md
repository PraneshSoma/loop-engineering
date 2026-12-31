# Knowledge search (RAG): does it find the right files?

**Question:** given the description of a bug, does the search put a file that needs changing in front of the agent?

**Method** (`tools/bench/search-eval.mjs`). Each past fix in [eemeli/yaml](https://github.com/eemeli/yaml), up to commit `528ef30`, gives a question (its commit message) and an answer (the files under `src/` it changed). The search sees the repository as it was just before that fix. Only fixes that changed five source files or fewer are used.

- **Tuning set:** the 88 older fixes. Everything was chosen on these.
- **Test set:** the newest 80. Not looked at while tuning.

**Measures**
- **Top 5 files:** one of the changed files is among the first five files found.
- **Best 8 pieces:** one of the 8 pieces an agent would be given comes from a changed file.

**Rivals:** always naming the five files changed most often so far, and keyword search alone.

## Tuning set

| | Top 5 files | Best 8 pieces |
|---|---|---|
| Most-changed files | 26% | not applicable |
| Keywords | 72% | 75% |
| Meaning | 61% | 65% |
| Both, meaning at half weight | 67% | 76% |

Three settings were chosen here: tests and docs count half, at most two pieces from one file, and meaning counts half.

## Decided before the test set was run

1. **Search is worth using** if keywords, or both together, give a changed file in the best 8 pieces for at least 60% of fixes, and beat the most-changed files on the top 5 (exact McNemar test, p < 0.05).
2. **Meaning is on by default** only if both together beat keywords alone on the best 8 pieces (same test, p < 0.05). Otherwise keywords are the default, because they need no model and no extra package, and meaning stays an option.

## Test set (29 December 2026, run once)

| | Top 5 files | Best 8 pieces |
|---|---|---|
| Most-changed files | 26% | not applicable |
| Keywords (default) | 66% | 70% |
| Meaning | 79% | 80% |
| Both, meaning at half weight | 75% | 78% |

A first attempt hit a time limit before printing or saving any result, and was started again unchanged.

1. **Search is worth using: passed.** Keywords beat the most-changed files on the top 5 (40 fixes only keywords got, 8 only the other, p < 0.0001). So did both together (47 and 8).
2. **Meaning on by default: not passed.** Both together beat keywords on 7 fixes and lost on 1, p = 0.07. Keywords stay the default, and meaning stays an option.

**What this doesn't settle**
- Meaning did worse than keywords on the tuning set and better on the test set, so which is better is still open. 80 fixes in one project are too few to say.
- The questions are commit messages, written by someone who knew the answer. They often name the code, which favours keywords. A bug report in plain words would be harder.
- It's one TypeScript library with about 70 source files.
- It measures finding the right file, not whether the agent then does better work.

Every fix's score is in [knowledge-search-test.csv](results/knowledge-search-test.csv) and [knowledge-search-tuning.csv](results/knowledge-search-tuning.csv).
