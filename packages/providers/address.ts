import { ProviderError, type Fetch } from "./types.ts";
export const v4 = (ip: string) => {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n < 256)
    ? parts
    : undefined;
};
/** True only for an address on the public internet. Unknown formats are not public. */
export function isPublic(ip: string): boolean {
  const p = v4(ip);
  if (p) {
    const [a, b, c] = p;
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  // Only global unicast (2000::/3), without ranges that wrap or tunnel IPv4.
  const groups = ip.toLowerCase().split(":");
  if (groups.length < 3 || !/^[0-9a-f:]+$/.test(ip.toLowerCase())) return false;
  const first = parseInt(groups[0] || "0", 16),
    second = parseInt(groups[1] || "0", 16);
  return (
    first >= 0x2000 &&
    first <= 0x3fff &&
    first !== 0x2002 &&
    first !== 0x3fff &&
    !(first === 0x2001 && (second < 0x200 || second === 0xdb8))
  );
}
/** Accept a public HTTPS base URL, or throw. Returns it without a trailing slash. */
export function checkBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError("address");
  }
  const host = url.hostname.replace(/\.$/, "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !host.includes(".") ||
    host.startsWith("[") ||
    v4(host) ||
    /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|onion)$/.test(host)
  )
    throw new ProviderError("address");
  return url.origin + url.pathname.replace(/\/+$/, "");
}
/** A public host name by itself, in the form the rest of the code compares. */
export const isHost = (host: string) => {
  try {
    return /^[a-z0-9.-]+$/.test(host) && checkBase("https://" + host) === "https://" + host;
  } catch {
    return false;
  }
};
/** Every address must be public: one private answer is enough to refuse. */
export const checkAddresses = (list: string[]) => {
  if (!list.length || !list.every(isPublic)) throw new ProviderError("address");
};
/** A and AAAA answers through DNS over HTTPS, so the machine's own resolver settings never matter. */
export async function resolve(host: string): Promise<string[]> {
  const found = await Promise.all(
    ["A", "AAAA"].map(async (type) => {
      const res = await fetch(
        "https://cloudflare-dns.com/dns-query?type=" + type + "&name=" + encodeURIComponent(host),
        { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
      );
      if (!res.ok) throw new ProviderError("address");
      const { Answer = [] } = (await res.json()) as {
        Answer?: { type: number; data: string }[];
      };
      return Answer.filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
    }),
  );
  return found.flat();
}
/** TXT records of a name, through DNS over HTTPS. Each record as its strings. */
export async function txt(name: string): Promise<string[][]> {
  const res = await fetch("https://cloudflare-dns.com/dns-query?type=TXT&name=" + encodeURIComponent(name), {
    headers: { accept: "application/dns-json" },
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new ProviderError("address");
  const { Answer = [] } = (await res.json()) as { Answer?: { type: number; data: string }[] };
  // "a" "b" for a record split into strings; quotes inside are escaped.
  return Answer.filter((a) => a.type === 16).map((a) => [...a.data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1")));
}
/** For Workers, where an address cannot be pinned: check DNS just before the request.
 * The request resolves the name again, so a hostile DNS server could still switch. */
export const checkedFetch: Fetch = async (url, init) => {
  checkAddresses(await resolve(new URL(url).hostname));
  return fetch(url, init);
};
