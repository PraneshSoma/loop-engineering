// Runs acceptance commands in a container with no network, a read-only system and one writable
// folder. The accelerator uses the same limits for the agent.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export const docker = (args, options = {}) => spawnSync("docker", args, { encoding: "utf8", maxBuffer: 1 << 26, ...options });

// Marks what each ctl process created, so leftovers can be found.
export const LABEL = `ctl=${process.pid}`;

// Limits for any container that runs code we don't trust.
export const LIMITS = [
  "--label", LABEL, "--rm", "--init", "--pull", "never", "--read-only", "--tmpfs", "/tmp:rw,exec,mode=1777,size=1g",
  "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "512", "--memory", "4g", "--cpus", "2",
  ...(process.getuid ? ["--user", `${process.getuid()}:${process.getgid()}`] : []),
];

export const mount = (source, target, readonly = false) => {
  if (/[,"\n]/.test(source)) throw new Error(`can't mount a path with a comma, quote or newline: ${source}`);
  return ["--mount", `type=bind,source=${source},target=${target}${readonly ? ",readonly" : ""}`];
};

export const must = (args, options) => {
  const r = docker(args, options);
  if (r.status !== 0) throw new Error(`docker ${args.slice(0, 2).join(" ")}: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout.trim();
};

// A network with no way out. "isolated" also removes the address through which containers
// normally reach the host.
export const createPrivateNetwork = (name) =>
  must(["network", "create", "--internal", "--label", LABEL, "-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated", name]);

// For networks that inspect TLS: containers that go out trust the certificate this process does.
export const caCertificate = () => (process.env.NODE_EXTRA_CA_CERTS
  ? [...mount(process.env.NODE_EXTRA_CA_CERTS, "/ca.pem", true), "--env", "NODE_EXTRA_CA_CERTS=/ca.pem"] : []);

export function waitUntilReady(name) {
  for (let i = 0; !docker(["logs", name]).stdout?.includes("ready"); i += 1) {
    if (i > 50) throw new Error(`${name} didn't start: ${docker(["logs", name]).stderr}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

// Returns the exit code, or null on timeout. The timeout runs inside the container, because
// killing the docker client would leave the container running.
export function runInContainer({ image, command, worktree, writable = [], readable = [], extra = [], env, timeoutMs }) {
  const name = `ctl-check-${randomBytes(6).toString("hex")}`;
  const seconds = Math.ceil(timeoutMs / 1000);
  try {
    const r = docker([
      "run", "--name", name, ...LIMITS, "--network", "none", "--workdir", worktree,
      ...[worktree, ...writable].flatMap((p) => mount(p, p)), ...readable.flatMap((p) => mount(p, p, true)), ...extra,
      ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
      image, "timeout", "-k", "5", String(seconds), "sh", "-c", command,
    ], { timeout: timeoutMs + 60_000 });
    // 125 is docker's own failure. It says nothing about the change, so it can't be a verdict.
    if (r.status === 125 || r.error?.code === "ENOENT") throw new Error(`the sandbox couldn't start: ${(r.stderr || r.error?.message || "").trim()}`);
    return r.status === 124 || r.status === null ? null : r.status;
  } finally {
    docker(["rm", "-f", name]);
  }
}
