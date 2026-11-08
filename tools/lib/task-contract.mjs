// Task Contract: the standalone entry point for a single task, so it needs no 12-stage pipeline.
// The packet builder and ctl-verify both validate against this.
// The schema is at schemas/task-contract.schema.json; this file enforces it without dependencies.

export const ID_PATTERN = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
export const PIN_KINDS = new Set(["npm-major"]);

export function validateTaskContract(contract) {
  const errors = [];
  const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!isObject(contract)) return ["contract must be a JSON object"];

  if (typeof contract.contract_version !== "string") errors.push("contract_version must be a string");
  if (typeof contract.task_id !== "string" || !ID_PATTERN.test(contract.task_id)) {
    errors.push("task_id must match ^[A-Za-z][A-Za-z0-9]*-\\d+$");
  }
  if (typeof contract.goal !== "string" || !contract.goal.trim()) errors.push("goal is required");
  if (!Array.isArray(contract.protected_paths)) errors.push("protected_paths must be an array of globs");

  const pins = contract.pins ?? [];
  const acceptance = contract.acceptance ?? [];
  if (!Array.isArray(pins)) errors.push("pins must be an array");
  if (!Array.isArray(acceptance)) errors.push("acceptance must be an array");
  if (Array.isArray(pins) && Array.isArray(acceptance) && pins.length + acceptance.length === 0) {
    errors.push("a contract needs at least one pin or one acceptance criterion");
  }

  for (const [index, pin] of (Array.isArray(pins) ? pins : []).entries()) {
    if (!isObject(pin) || typeof pin.pin_id !== "string") errors.push(`pins[${index}].pin_id is required`);
    else if (!isObject(pin.verifier) || !PIN_KINDS.has(pin.verifier.kind)) {
      errors.push(`pins[${index}].verifier.kind must be one of: ${[...PIN_KINDS].join(", ")}`);
    } else if (pin.verifier.kind === "npm-major") {
      if (typeof pin.verifier.package !== "string") errors.push(`pins[${index}].verifier.package is required`);
      if (!Number.isInteger(pin.verifier.major)) errors.push(`pins[${index}].verifier.major must be an integer`);
    }
  }
  for (const [index, criterion] of (Array.isArray(acceptance) ? acceptance : []).entries()) {
    if (!isObject(criterion) || typeof criterion.id !== "string" || typeof criterion.text !== "string") {
      errors.push(`acceptance[${index}] needs id and text`);
    }
  }
  for (const flag of ["require_pull_log", "require_packet"]) {
    if (contract[flag] !== undefined && typeof contract[flag] !== "boolean") errors.push(`${flag} must be a boolean`);
  }
  return errors;
}

// Minimal glob: `**` matches across directories, `*` matches within one segment.
export function matchesGlob(path, glob) {
  const pattern = glob
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${pattern}$`).test(path);
}
