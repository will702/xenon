import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest();
/** Just enough CBOR for an attestation: small ints, bytes, text and maps. */
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) =>
    n < 24
      ? Buffer.from([(major << 5) | n])
      : n < 256
        ? Buffer.from([(major << 5) | 24, n])
        : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v < 0 ? head(1, -1 - v) : head(0, v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  const map = v as Map<unknown, unknown>;
  return Buffer.concat([head(5, map.size), ...[...map].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
/** A passkey in software that makes real ES256 signatures. */
export function passkey(origin: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const id = randomBytes(16);
  let count = 0;
  const data = (o: string, flags: number) => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(++count);
    return Buffer.concat([sha(new URL(o).hostname), Buffer.from([flags]), counter]);
  };
  const client = (type: string, challenge: string, o: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
  const wrap = (response: object) => ({
    id: b64(id),
    rawId: b64(id),
    type: "public-key",
    clientExtensionResults: {},
    response,
  });
  return {
    id: b64(id),
    create(options: { challenge: string }, at = origin) {
      const key = cbor(
        new Map<number, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x!, "base64url")],
          [-3, Buffer.from(jwk.y!, "base64url")],
        ]),
      );
      const authData = Buffer.concat([
        data(at, 0x45),
        Buffer.alloc(16),
        Buffer.from([0, id.length]),
        id,
        key,
      ]);
      return wrap({
        clientDataJSON: b64(client("webauthn.create", options.challenge, at)),
        attestationObject: b64(
          cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]])),
        ),
        transports: ["internal"],
      });
    },
    get(options: { challenge: string }, at = origin, flags = 0x05) {
      const clientData = client("webauthn.get", options.challenge, at),
        authenticatorData = data(at, flags);
      return wrap({
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authenticatorData),
        signature: b64(sign("sha256", Buffer.concat([authenticatorData, sha(clientData)]), privateKey)),
      });
    },
  };
}
