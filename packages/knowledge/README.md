# Knowledge search (RAG)

Finds the parts of a repository that bear on a task, and gives them to the agent before it starts.

```bash
node packages/accelerator/cli.mjs search "limit how often an alias can be expanded" --repo ../yaml
node packages/accelerator/cli.mjs run --repo ../yaml --budget-usd 0.50 --search keyword
```

## How it works

1. **Split.** Tracked files at the current commit are cut into pieces of up to 40 lines, at headings or between functions. Lockfiles, binaries, build output and files that usually hold secrets are skipped.
2. **Search.** By keyword (BM25, in SQLite), by meaning (vectors from `all-MiniLM-L6-v2`), or both, with the two rankings combined by reciprocal rank fusion.
3. **Give.** The best 8 pieces go into the agent's prompt, each with its file and line numbers, marked as reference material and not instructions. The same text is saved as evidence for the run.

It's off unless you ask for it with `--search`.

| Mode | Needs |
|---|---|
| `keyword` | Nothing extra |
| `meaning`, `both` | `npm ci --ignore-scripts --prefix packages/knowledge` (about 215 MB), and an 83 MB model downloaded on first use and checked against a fixed digest |

The model runs on your machine. No code is sent anywhere to be indexed, though the pieces found do go to the model provider as part of the agent's prompt.

## Choices

| Choice | Why | Cost |
|---|---|---|
| No vector database | Comparing every vector is quick at this size | Would be slow on a very large repository |
| Vectors kept by content | A new commit only costs the pieces that changed | One more file, `~/.ctl/vectors.db` |
| Index read from the commit, not your working files | A run can be repeated exactly | Uncommitted work isn't searched |

## Results and limits

How well it finds the right files, and which mode won, is in [docs/knowledge-search.md](../../docs/knowledge-search.md).

- **Finding the right files isn't the same as better changes.** Whether it helps the agent hasn't been tested yet.
- A repository can contain text written to mislead an agent. Marking it as reference material lowers that risk but doesn't remove it. The sandbox and the checks are the real protection.
- Splitting is by layout, not by parsing the language.
- The tests use a stand-in for the model. The real one was checked by hand and in the scored test.
