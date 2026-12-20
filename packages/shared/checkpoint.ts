import { sha256, type Entry } from "./seal.ts";
/** One file: `body` is exact text, signed with ECDSA P-256 over SHA-256. */
export type Signed = { body: string; signature: string; key: string };
/** `heads` holds [ID of the log, entry number, hash of that entry]. The ID is the
 * hash of the log's first sealed entry, so anyone can work it out from the log. */
export type Body = {
  xenon: "checkpoint-1";
  n: number;
  created: string;
  prev: string;
  heads: [string, number, string][];
};
export type LogEntry = {
  body: string;
  integratedTime: number;
  logID: string;
  logIndex: number;
  verification: { signedEntryTimestamp: string };
};
/** Sigstore's public transparency log, read from rekor.sigstore.dev on 2026-12-18. */
export const rekorKey =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2G2Y+2tabdTV5BcGiBIx0a9fAFwrkBbmLSGtks4L3qX6yYY0zufBnhC8Ur/iy55GhWP/9A/bY2LhC30M9+RYtw==";
const ec = { name: "ECDSA", namedCurve: "P-256" };
const how = { name: "ECDSA", hash: "SHA-256" };
const text = new TextEncoder();
export const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** WebCrypto signs as two 32-byte numbers. Everyone else writes them as DER. */
export function toDer(raw: Uint8Array) {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && !b[i]) i++;
    const v = b[i] & 128 ? [0, ...b.slice(i)] : [...b.slice(i)];
    return [2, v.length, ...v];
  };
  const both = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([48, both.length, ...both]);
}
export function fromDer(der: Uint8Array) {
  const out = new Uint8Array(64);
  let at = 2;
  if (der[0] !== 48 || der[1] !== der.length - 2) throw Error("not a signature");
  for (const end of [32, 64]) {
    const size = der[at + 1];
    const int = der.slice(at + 2, at + 2 + size);
    if (der[at] !== 2 || int.length !== size) throw Error("not a signature");
    const value = int[0] ? int : int.slice(1);
    if (value.length > 32) throw Error("not a signature");
    out.set(value, end - value.length);
    at += 2 + size;
  }
  if (at !== der.length) throw Error("not a signature");
  return out;
}
async function signedBy(key: string, message: string, signature: string) {
  try {
    const pub = await crypto.subtle.importKey("spki", fromBase64(key), ec, false, ["verify"]);
    return await crypto.subtle.verify(how, pub, fromDer(fromBase64(signature)), text.encode(message));
  } catch {
    return false;
  }
}
/** `secret` is a P-256 private key, PKCS #8 as base64. */
export async function sign(secret: string, body: string): Promise<Signed> {
  const key = await crypto.subtle.importKey("pkcs8", fromBase64(secret), ec, true, ["sign"]);
  const { kty, crv, x, y } = (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
  const pub = await crypto.subtle.importKey("jwk", { kty, crv, x, y }, ec, true, ["verify"]);
  return {
    body,
    signature: toBase64(toDer(new Uint8Array(await crypto.subtle.sign(how, key, text.encode(body))))),
    key: toBase64(new Uint8Array((await crypto.subtle.exportKey("spki", pub)) as ArrayBuffer)),
  };
}
export const pem = (key: string) =>
  "-----BEGIN PUBLIC KEY-----\n" + key.match(/.{1,64}/g)!.join("\n") + "\n-----END PUBLIC KEY-----\n";
/** What the transparency log stores about a checkpoint: its hash, signature and key. */
export const record = async (s: Signed) => ({
  apiVersion: "0.0.1",
  kind: "hashedrekord",
  spec: {
    data: { hash: { algorithm: "sha256", value: await sha256(s.body) } },
    signature: { content: s.signature, publicKey: { content: btoa(pem(s.key)) } },
  },
});
/** The log signed a promise that it holds exactly this checkpoint. Returns when. */
export async function logged(s: Signed, e: LogEntry, key = rekorKey): Promise<Date | undefined> {
  const { body, integratedTime, logID, logIndex } = e;
  const promise = JSON.stringify({ body, integratedTime, logID, logIndex });
  if (!(await signedBy(key, promise, e.verification.signedEntryTimestamp))) return;
  const { kind, spec } = JSON.parse(atob(body));
  const want = (await record(s)).spec;
  return kind === "hashedrekord" &&
    spec.data.hash.algorithm === "sha256" &&
    spec.data.hash.value === want.data.hash.value &&
    spec.signature.content === want.signature.content &&
    atob(spec.signature.publicKey.content).trim() === atob(want.signature.publicKey.content).trim()
    ? new Date(integratedTime * 1000)
    : undefined;
}
export const logId = (entries: Entry[]) => entries.find((e) => e.hash)?.hash ?? undefined;
export type Anchored = { ok: boolean; through?: number; checked: number; reason?: string };
/**
 * Compare a log with published checkpoints, given in order from number 1 or as a
 * single file. `keys` are the publisher's, past ones included. They must come from
 * somewhere other than the server being checked.
 */
export async function checkAnchors(
  entries: Entry[],
  files: Signed[],
  keys: string[],
): Promise<Anchored> {
  const id = logId(entries);
  const result: Anchored = { ok: true, checked: 0 };
  const fail = (reason: string): Anchored => ({ ...result, ok: false, reason });
  let last: { n: number; hash: string } | undefined;
  for (const file of files) {
    if (!keys.includes(file.key) || !(await signedBy(file.key, file.body, file.signature)))
      return fail("A checkpoint is not signed with the expected key.");
    const body = JSON.parse(file.body) as Body;
    if (body.xenon !== "checkpoint-1") return fail("A checkpoint has an unknown format.");
    if (files.length > 1 && (body.n !== (last?.n ?? 0) + 1 || body.prev !== (last?.hash ?? "")))
      return fail("Checkpoint " + body.n + " does not follow the one before it.");
    last = { n: body.n, hash: await sha256(file.body) };
    result.checked++;
    for (const [log, version, hash] of body.heads) {
      if (log !== id) continue;
      if (entries.find((e) => e.version === version)?.hash !== hash)
        return fail("Checkpoint " + body.n + " published a different entry " + version + ".");
      result.through = Math.max(result.through ?? 0, version);
    }
  }
  return result;
}
