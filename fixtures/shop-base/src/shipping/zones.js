const ZONES = { US: "home", CA: "near", EU: "far", UK: "far" };
export const zoneFor = (region) => ZONES[region] ?? "far";
