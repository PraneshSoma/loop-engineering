export const toCsv = (orders) =>
  ["ref,cents", ...orders.flatMap((o) => o.ledger.map((e) => `${e.ref},${e.cents}`))].join("\n");
