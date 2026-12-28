// The sandbox: one private network per run, holding the agent's container and the gateway.
// The agent has no route to the internet or to this machine. Needs Docker 28 or later.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LIMITS, docker, mount } from "../../ctl-verify/container.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
export const CLAUDE_CODE_VERSION = "2.1.358";
const GATEWAY = "http://gateway:8080";

const must = (args, options) => {
  const r = docker(args, options);
  if (r.status !== 0) throw new Error(`docker ${args.slice(0, 2).join(" ")}: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout.trim();
};

export function dockerProblem() {
  const r = docker(["version", "--format", "{{.Server.Version}}"]);
  if (r.status !== 0) return "Docker isn't running";
  return Number.parseInt(r.stdout, 10) >= 28 ? undefined : `Docker 28 or later is needed, and this is ${r.stdout.trim()}`;
}

export function credentialFrom(env) {
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return { kind: "oauth", value: env.CLAUDE_CODE_OAUTH_TOKEN };
  if (env.ANTHROPIC_API_KEY) return { kind: "api_key", value: env.ANTHROPIC_API_KEY };
  throw new Error("the sandbox needs CLAUDE_CODE_OAUTH_TOKEN (for a Claude plan: run `claude setup-token`) or ANTHROPIC_API_KEY (billed per use)");
}

// Builds the image once for each version of its Dockerfile.
export function ensureImage(log = () => {}) {
  const file = join(ROOT, "packages", "accelerator", "sandbox", "Dockerfile");
  const image = `ctl-sandbox:${createHash("sha256").update(readFileSync(file)).update(CLAUDE_CODE_VERSION).digest("hex").slice(0, 12)}`;
  if (docker(["image", "inspect", image]).status === 0) return image;
  log("building the sandbox image (first run only, about 2.5 GB)");
  const proxy = process.env.HTTPS_PROXY ? ["--network", "host", "--build-arg", "HTTPS_PROXY"] : [];
  const ca = process.env.NODE_EXTRA_CA_CERTS ? ["--secret", `id=ca,src=${process.env.NODE_EXTRA_CA_CERTS}`] : [];
  must(["build", "-q", "-t", image, "--build-arg", `CLAUDE_CODE_VERSION=${CLAUDE_CODE_VERSION}`, ...proxy, ...ca, "-"], { input: readFileSync(file) });
  return image;
}

export async function openSandbox({ runId, dir, work, credential, image, lifetimeMs, upstream = "https://api.anthropic.com" }) {
  const net = `ctl-${runId}`;
  const gateway = `ctl-${runId}-gateway`;
  const out = join(dir, "gateway");
  const names = new Set([gateway]);
  const lifetime = String(Math.ceil(lifetimeMs / 1000));
  mkdirSync(out, { recursive: true });
  const close = () => {
    docker(["rm", "-f", ...names]);
    docker(["network", "rm", net]);
  };
  try {
    // Left behind only if ctl itself was killed. Containers end by themselves at their time limit.
    docker(["network", "prune", "-f", "--filter", "label=ctl", "--filter", "until=24h"]);
    // "isolated" also removes the address through which containers normally reach the host.
    must(["network", "create", "--internal", "--label", "ctl", "-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated", net]);
    must([
      "create", "--name", gateway, ...LIMITS, ...mount(ROOT, "/ctl", true), ...mount(out, "/out"),
      "--env", "CTL_CREDENTIAL", "--env", `CTL_CREDENTIAL_KIND=${credential.kind}`, "--env", `CTL_UPSTREAM=${upstream}`,
      image, "timeout", lifetime, "node", "/ctl/packages/accelerator/sandbox/gateway.mjs",
    ], { env: { ...process.env, CTL_CREDENTIAL: credential.value } });
    must(["network", "connect", "--alias", "gateway", net, gateway]);
    must(["start", gateway]);
    for (let i = 0; !docker(["logs", gateway]).stdout.includes("ready"); i += 1) {
      if (i > 50) throw new Error(`the gateway didn't start: ${docker(["logs", gateway]).stderr}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (error) {
    close();
    throw error;
  }
  const placeholder = credential.kind === "oauth" ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  return {
    close,
    usageFile: join(out, "usage.jsonl"),
    calls: () => (existsSync(join(out, "calls.jsonl")) ? readFileSync(join(out, "calls.jsonl"), "utf8").split("\n").length - 1 : 0),
    // Starts a command in the agent's container.
    spawn(name, command, env = {}) {
      const container = `ctl-${name}`;
      names.add(container);
      const child = spawn("docker", [
        "run", "--name", container, ...LIMITS, "--network", net, "--workdir", "/work", ...mount(work, "/work"),
        ...Object.entries({
          HOME: "/tmp", ANTHROPIC_BASE_URL: GATEWAY, [placeholder]: "held-by-the-gateway", OTEL_EXPORTER_OTLP_ENDPOINT: GATEWAY,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ...env,
        }).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
        image, "timeout", "-k", "5", lifetime, ...command,
      ], { stdio: ["ignore", "pipe", "pipe"], detached: true });
      return { child, stop: (signal) => (signal === "SIGKILL" ? docker(["rm", "-f", container]) : docker(["kill", "-s", "TERM", container])) };
    },
  };
}
