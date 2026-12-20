export type Entry = {
  version: number;
  created: string;
  event: string;
  prev: string | null;
  digest: string | null;
  hash: string | null;
  /** Format 2 also seals the next two. Older entries have none of them. */
  format?: number | null;
  actor?: string | null;
  /** SHA-256 of the report stored with this entry. */
  evidence?: string | null;
};
export const genesis = "0".repeat(64);
export async function sha256(s: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
/** The exact text that is hashed: a JSON array in this order, without spaces. */
export const seal = (e: Omit<Entry, "hash">) =>
  sha256(
    JSON.stringify(
      e.format === 2
        ? ["xenon-2", e.prev, e.version, e.created, e.actor, e.event, e.digest, e.evidence ?? null]
        : [e.prev, e.version, e.created, e.event, e.digest],
    ),
  );
export type Check = {
  ok: boolean;
  sealed: number;
  unsealed: number;
  broken?: number;
  reason?: string;
};
/** Recompute a log, oldest entry first. `state` is the exact stored workspace text. */
export async function verifyChain(
  entries: Entry[],
  state?: string,
): Promise<Check> {
  const start = entries.findIndex((e) => e.hash);
  const unsealed = start < 0 ? entries.length : start;
  const result = { sealed: 0, unsealed };
  const fail = (broken: number, reason: string): Check => ({
    ...result,
    ok: false,
    broken,
    reason,
  });
  // Entries from before sealing run 1, 2, 3 up to the first sealed one. Anything
  // else was inserted later.
  const odd = entries
    .slice(0, unsealed)
    .findIndex((e, i) => e.version !== i + 1);
  if (odd >= 0)
    return fail(entries[odd].version, "It does not belong in this log.");
  // A sealed log starts at 0, or right after its unsealed part.
  const first = entries[start]?.version;
  if (start >= 0 && first !== unsealed + 1 && (unsealed || first !== 0))
    return fail(entries[start].version, "An entry before it is missing.");
  let last: Entry | undefined;
  for (const e of entries.slice(unsealed)) {
    if (e.prev !== (last?.hash ?? genesis))
      return fail(e.version, "It does not link to the entry before it.");
    if (last && e.version !== last.version + 1)
      return fail(e.version, "An entry before it is missing.");
    if (e.hash !== (await seal(e)))
      return fail(e.version, "Its content no longer matches its hash.");
    result.sealed++;
    last = e;
  }
  if (last && state !== undefined && last.digest !== (await sha256(state)))
    return fail(last.version, "The workspace changed without a log entry.");
  return { ...result, ok: result.sealed > 0 };
}
