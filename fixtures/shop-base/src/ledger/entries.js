import { shortHash } from "../util/hash.js";

export const entryRef = (order, line) => shortHash(`${order.id}|${line.sku}`);

export const entriesFor = (order) =>
  order.lines.map((line) => ({ ref: entryRef(order, line), cents: line.unitCents * line.qty }));
