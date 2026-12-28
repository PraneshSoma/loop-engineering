import { createHash } from "node:crypto";
export const shortHash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
