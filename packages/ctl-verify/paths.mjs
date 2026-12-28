// Writing into a tree the change under test controls. It can contain links, and following one
// would land wherever it points, outside the tree. Anything in the way is replaced.
import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const clear = (path, keep) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !keep(stat)) rmSync(path, { recursive: true, force: true });
};

export function folderInside(root, path) {
  let at = root;
  for (const part of path.split("/").filter((p) => p && p !== ".")) {
    at = join(at, part);
    clear(at, (stat) => stat.isDirectory());
    mkdirSync(at, { recursive: true });
  }
  return at;
}

export function writeInside(root, path, text) {
  const parts = path.split("/");
  const at = join(folderInside(root, parts.slice(0, -1).join("/")), parts.at(-1));
  clear(at, () => false);
  writeFileSync(at, text, { flag: "wx" });
}
