// Installs a revision's npm packages in a container that can only read from the package registry,
// with install scripts turned off. The result is mounted read-only wherever it's used.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIMITS, caCertificate, createPrivateNetwork, docker, mount, must, waitUntilReady } from "./container.mjs";
import { listFiles, sha256, show } from "./git.mjs";
import { folderInside, writeInside } from "./paths.mjs";

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json"];
const INSTALL_SECONDS = 600;
// Tools write caches into node_modules, so these stay writable, in memory, and are never shared.
const SCRATCH = [".cache", ".vite", ".vite-temp"];

// A problem with the project itself, as opposed to Docker or the network.
export class DependencyError extends Error {}

const parse = (text, name) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new DependencyError(`${name} isn't valid JSON`);
  }
};

function manifests(repo, base, rev) {
  const files = listFiles(repo, rev);
  const text = (path) => show(repo, rev, path);
  const lock = LOCKFILES.find((f) => files.includes(f));
  if (!files.includes("package.json")) return undefined;
  if (!lock) {
    const pkg = parse(text("package.json"), "package.json");
    const wanted = ["dependencies", "devDependencies", "optionalDependencies"].some((k) => Object.keys(pkg?.[k] ?? {}).length);
    // Committed packages are already there.
    if (!wanted || files.some((f) => f.startsWith("node_modules/"))) return undefined;
    throw new DependencyError("the project has dependencies but no package-lock.json. Only npm lockfiles are supported.");
  }
  if (!Object.keys(parse(text(lock), lock)?.packages ?? {}).some((k) => k !== "")) return undefined;
  const wanted = files.filter((f) => f === lock || (/(^|\/)package\.json$/.test(f) && !/(^|\/)node_modules\//.test(f)));
  // Like the other npm settings, .npmrc always comes from base.
  const npmrc = show(repo, base, ".npmrc");
  return [...wanted.map((f) => [f, text(f)]), ...(npmrc === undefined ? [] : [[".npmrc", npmrc]])];
}

// Every node_modules folder, workspaces' own ones included, but not those nested in packages.
const packageFolders = (dir, at = "") => readdirSync(join(dir, at), { withFileTypes: true }).filter((e) => e.isDirectory())
  .flatMap((e) => (e.name === "node_modules" ? [join(at, e.name)] : packageFolders(dir, join(at, e.name))));

// Returns the folders to mount: [{ source, path }]. Installs once for each set of manifests.
export function installDependencies({ repo, base, rev, image, cache, registry = "https://registry.npmjs.org", log = () => {} }) {
  const files = manifests(repo, base, rev);
  if (!files) return [];
  const done = join(cache, sha256(JSON.stringify([image, registry, files])).slice(0, 24));
  if (!existsSync(done)) {
    log("installing dependencies");
    const id = `ctl-install-${randomBytes(6).toString("hex")}`;
    const tmp = join(cache, `.${id}`);
    const tree = join(tmp, "tree");
    const npm = join(tmp, "npm");
    mkdirSync(tree, { recursive: true });
    mkdirSync(npm);
    for (const [path, text] of files) writeInside(tree, path, text);
    try {
      createPrivateNetwork(id);
      must(["create", "--name", `${id}-registry`, ...LIMITS, ...mount(import.meta.dirname, "/ctl", true), ...caCertificate(), "--env", `CTL_REGISTRY=${registry}`,
        image, "timeout", String(INSTALL_SECONDS + 60), "node", "/ctl/registry.mjs"]);
      must(["network", "connect", "--alias", "registry", id, `${id}-registry`]);
      must(["start", `${id}-registry`]);
      waitUntilReady(`${id}-registry`);
      const r = docker(["run", "--name", id, ...LIMITS, "--network", id, "--workdir", "/tree", ...mount(tree, "/tree"), ...mount(npm, "/npm"), "--env", "HOME=/npm",
        image, "timeout", "-k", "5", String(INSTALL_SECONDS), "npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier",
        "--loglevel=error", "--fetch-retries=1", "--cache=/npm/cache", "--registry=http://registry:8080"], { timeout: (INSTALL_SECONDS + 60) * 1000 });
      if (r.status !== 0) {
        const detail = (r.stderr || r.error?.message || "").split("\n").filter((l) => !/complete log|\/npm\/|^\s*$/.test(l)).slice(0, 6).join("\n").slice(0, 1000);
        // Ours to report, not the change's fault: Docker, a timeout, or the registry being unreachable.
        if ([null, 124, 125].includes(r.status) || /code E5\d\d/.test(detail)) throw new Error(`couldn't install dependencies: ${detail || "timed out"}`);
        throw new DependencyError(`npm ci failed. Only packages from the npm registry can be installed.\n${detail}`);
      }
      const folders = packageFolders(tree);
      for (const folder of folders) for (const name of SCRATCH) folderInside(join(tree, folder), name);
      writeFileSync(join(tree, "folders.json"), JSON.stringify(folders));
      try {
        renameSync(tree, done);
      } catch (error) {
        if (!existsSync(done)) throw error; // another run finished the same install first
      }
    } finally {
      docker(["rm", "-f", id, `${id}-registry`]);
      docker(["network", "rm", id]);
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return JSON.parse(readFileSync(join(done, "folders.json"), "utf8")).map((path) => ({ source: join(done, path), path }));
}

// Docker arguments that attach installed packages to a tree. `at` is where the container sees it.
export function attach(folders, tree, at = tree) {
  return folders.flatMap(({ source, path }) => {
    folderInside(tree, path);
    return [...mount(source, join(at, path), true), ...SCRATCH.flatMap((name) => ["--tmpfs", `${join(at, path, name)}:rw,mode=1777,size=256m`])];
  });
}
