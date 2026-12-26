import { paymentSettings } from "./settings.js";

// send(timeoutMs) resolves to true when the gateway accepts the charge.
export async function charge(region, send, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const { attempts, timeoutMs, backoffMs } = paymentSettings(region);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (await send(timeoutMs)) return { ok: true, attempt };
    if (attempt < attempts) await wait(backoffMs * attempt);
  }
  return { ok: false, attempt: attempts };
}
