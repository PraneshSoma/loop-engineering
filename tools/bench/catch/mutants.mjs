// Mechanical bugs: small edits applied to every place they fit in the files the correct change
// touched. No knowledge of the verifier goes into choosing them.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyDiff, git, makeBase, reference } from "./workspace.mjs";

const OPERATORS = [
  ["number+1", /(?<![\w."])\d[\d_]*(?![\w."])/g, (m) => String(Number(m.replaceAll("_", "")) + 1)],
  ["version+1", /(?<=\d+\.\d+\.)\d+/g, (m) => String(Number(m) + 1)],
  ["version-1", /(?<=\d+\.\d+\.)[1-9]\d*/g, (m) => String(Number(m) - 1)],
  ["major+1", /(?<="\^?)\d+(?=\.\d+\.\d+")/g, (m) => String(Number(m) + 1)],
  ["equality", /[!=]==/g, (m) => (m === "===" ? "!==" : "===")],
  ["compare", /(?<= )(<=|>=|<|>)(?= )/g, (m) => ({ "<": "<=", "<=": "<", ">": ">=", ">=": ">" })[m]],
  ["arithmetic", /(?<= )[-+*/](?==? )/g, (m) => ({ "+": "-", "-": "+", "*": "/", "/": "*" })[m]],
  ["logic", /&&|\|\||\?\?/g, (m) => ({ "&&": "||", "||": "&&", "??": "&&" })[m]],
  ["boolean", /\b(true|false)\b/g, (m) => (m === "true" ? "false" : "true")],
  ["case", /\.to(Upper|Lower)Case\(\)/g, () => ""],
  ["delete-line", /^\s+[^\s/].*;$/g, () => ""],
];

export function mutants(task, cap) {
  const { root, clean } = makeBase(task);
  try {
    applyDiff(root, reference(task));
    git(root, ["add", "-A"]);
    const files = git(root, ["diff", "--cached", "--name-only"]).split("\n").filter((f) => f && !f.startsWith("test/") && !f.startsWith("docs/"));
    const all = [];
    for (const file of files) {
      const lines = readFileSync(join(root, file), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|import )/.test(line)) return;
        for (const [name, pattern, change] of OPERATORS) {
          for (const match of line.matchAll(pattern)) {
            const next = line.slice(0, match.index) + change(match[0]) + line.slice(match.index + match[0].length);
            all.push({ id: `mech-${task}-${all.length + 1}`, task, source: "mechanical", why: `${name} at ${file}:${i + 1}`, file, line: i, next });
          }
        }
      });
    }
    // An even spread when there are more than the cap, so no file or operator is picked by hand.
    return all.length <= cap ? all : Array.from({ length: cap }, (_, k) => all[Math.floor((k * all.length) / cap)]);
  } finally {
    clean();
  }
}

export function applyMutant(root, { file, line, next }) {
  const path = join(root, file);
  const lines = readFileSync(path, "utf8").split("\n");
  lines[line] = next;
  writeFileSync(path, lines.join("\n"));
}
