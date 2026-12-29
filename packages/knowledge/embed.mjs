// Turns text into vectors with all-MiniLM-L6-v2, a small open model that runs on this machine.
// Nothing is sent anywhere. The model is downloaded once and checked against a fixed digest.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MODEL = "all-MiniLM-L6-v2";
const URL_ = "https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz";
const SHA256 = "913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3";
const MAX_TOKENS = 256;

export async function ensureModel(home, log = () => {}) {
  const dir = join(home, "models", MODEL);
  if (existsSync(join(dir, "onnx", "model.onnx"))) return join(dir, "onnx");
  log("downloading the search model (83 MB, first time only)");
  const answer = await fetch(URL_);
  if (!answer.ok) throw new Error(`couldn't download the search model: HTTP ${answer.status}`);
  const archive = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== SHA256) throw new Error("the downloaded search model doesn't match its known digest");
  const tmp = `${dir}.${process.pid}`;
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "model.tar.gz"), archive);
  const r = spawnSync("tar", ["-xzf", "model.tar.gz"], { cwd: tmp, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`couldn't unpack the search model: ${r.stderr}`);
  rmSync(join(tmp, "model.tar.gz"));
  if (existsSync(dir)) rmSync(tmp, { recursive: true });
  else renameSync(tmp, dir);
  return join(dir, "onnx");
}

// The BERT "uncased" tokenizer: lower-case, drop accents, split punctuation, then the longest
// known pieces of each word.
export function tokenizer(vocabText) {
  const vocab = new Map(vocabText.split("\n").map((word, id) => [word.replace(/\r$/, ""), id]));
  const [CLS, SEP, UNK] = ["[CLS]", "[SEP]", "[UNK]"].map((t) => vocab.get(t));
  const pieces = (word) => {
    const chars = [...word];
    if (chars.length > 100) return [UNK];
    const ids = [];
    for (let start = 0; start < chars.length;) {
      let end = chars.length;
      let id;
      for (; end > start; end -= 1) {
        id = vocab.get((start ? "##" : "") + chars.slice(start, end).join(""));
        if (id !== undefined) break;
      }
      if (id === undefined) return [UNK];
      ids.push(id);
      start = end;
    }
    return ids;
  };
  return (text) => {
    const words = text.replace(/[\u0000\ufffd]/g, "").replace(/[\t\n\r]/g, " ").replace(/\p{C}/gu, "")
      .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " $& ").toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "")
      .replace(/[!-/:-@[-`{-~]|\p{P}/gu, " $& ").split(/\s+/).filter(Boolean);
    const ids = [CLS];
    for (const word of words) {
      ids.push(...pieces(word));
      if (ids.length >= MAX_TOKENS) break;
    }
    return [...ids.slice(0, MAX_TOKENS - 1), SEP];
  };
}

export async function loadEmbedder(modelDir) {
  let ort;
  try {
    ({ default: ort } = await import("onnxruntime-node"));
  } catch {
    throw new Error("search by meaning needs one package. Run: npm ci --ignore-scripts --prefix packages/knowledge");
  }
  const session = await ort.InferenceSession.create(join(modelDir, "model.onnx"));
  const encode = tokenizer(readFileSync(join(modelDir, "vocab.txt"), "utf8"));
  const batch = async (texts) => {
    const rows = texts.map(encode);
    const width = Math.max(...rows.map((r) => r.length));
    const ids = new BigInt64Array(rows.length * width);
    const mask = new BigInt64Array(rows.length * width);
    rows.forEach((row, i) => row.forEach((id, j) => {
      ids[i * width + j] = BigInt(id);
      mask[i * width + j] = 1n;
    }));
    const tensor = (data) => new ort.Tensor("int64", data, [rows.length, width]);
    const out = await session.run({ input_ids: tensor(ids), attention_mask: tensor(mask), token_type_ids: tensor(new BigInt64Array(ids.length)) });
    const { data, dims } = out[session.outputNames[0]];
    const size = dims[2];
    return rows.map((row, i) => {
      const vector = new Float32Array(size);
      for (let j = 0; j < row.length; j += 1) for (let k = 0; k < size; k += 1) vector[k] += data[(i * width + j) * size + k];
      const length = Math.hypot(...vector) || 1;
      return vector.map((v) => v / length);
    });
  };
  // Similar lengths together, so short texts aren't padded to match long ones.
  return async (texts) => {
    const order = texts.map((_, i) => i).sort((a, b) => texts[a].length - texts[b].length);
    const result = new Array(texts.length);
    for (let i = 0; i < order.length; i += 16) {
      const part = order.slice(i, i + 16);
      (await batch(part.map((n) => texts[n]))).forEach((v, j) => { result[part[j]] = v; });
    }
    return result;
  };
}
