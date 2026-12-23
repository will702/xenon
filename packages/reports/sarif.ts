/** Building blocks for SARIF results. No Node imports: connectors use these in Workers too. */
export type Entry = {
  ruleId: string;
  level?: string;
  message: { text: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string };
      region?: { startLine: number };
    };
  }[];
};
export const clip = (s: unknown, max: number) =>
  String(s ?? "")
    .replace(/[\x00-\x1f\u202a-\u202e]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
export const uri = (u: unknown) => {
  let s = String(u ?? "");
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return clip(s.replace(/^file:\/\//, "").replace(/^\/+/, ""), 160);
};
export const severity = (s: unknown) => {
  const v = String(s ?? "").toLowerCase();
  return ["critical", "high", "error"].includes(v)
    ? "error"
    : ["medium", "moderate", "warning"].includes(v)
      ? "warning"
      : ["low", "note", "info"].includes(v)
        ? "note"
        : "none";
};
export const entry = (
  ruleId: string,
  text: string,
  path: string,
  level: string,
  startLine?: number,
): Entry | undefined =>
  ruleId && text && path
    ? {
        ruleId,
        level,
        message: { text },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: path },
              ...(startLine ? { region: { startLine } } : {}),
            },
          },
        ],
      }
    : undefined;
