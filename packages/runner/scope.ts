import { inCidr, ports } from "./charter.ts";
import type { Intensity, Target } from "./charter.ts";
import { isPublic, resolve } from "../providers/address.ts";

/** Whether a name or address lies inside one entry: an exact name, `*.domain` or a CIDR. */
const hits = (entry: string, name: string): boolean =>
  entry.includes("/")
    ? inCidr(name, entry)
    : entry.startsWith("*.")
      ? name === entry.slice(2) || name.endsWith("." + entry.slice(2))
      : name === entry;

/**
 * Whether a host is covered by these rules' hosts: an exact name, a name under a
 * `*.domain` (the domain itself counts), or an IPv4 address inside a range.
 */
export const covered = (hosts: string[], given: string): boolean => {
  const name = given.trim().toLowerCase().replace(/\.$/, "");
  return hosts.some((h) => hits(h.trim().toLowerCase(), name));
};

/**
 * The network rules for an engagement's targets. Every name is resolved here and
 * pinned, so the proxy never trusts DNS again.
 */
export async function rulesFor(
  targets: Target[],
  intensity: Intensity,
  o: { resolve?: (host: string) => Promise<string[]>; lab?: string[] } = {},
): Promise<{ hosts: string[]; ports: number[]; pinned: Record<string, string[]> }> {
  const find = o.resolve ?? resolve;
  const hosts: string[] = [];
  const pinned: Record<string, string[]> = {};
  for (const t of targets) {
    if (t.kind === "wildcard") {
      hosts.push("*." + t.domain);
      // Names found under it are resolved by the proxy as they come. The domain itself is pinned here, when it can be.
      const apex = await find(t.domain).catch(() => [] as string[]);
      const four = apex.filter((a) => !a.includes(":") && (o.lab?.includes(a) || isPublic(a)));
      if (apex.length && four.length === apex.length) pinned[t.domain] = four;
    } else if (t.kind === "cidr") hosts.push(t.cidr);
    else {
      hosts.push(t.host);
      const found = await find(t.host);
      // `lab` exists only so tests can attach a container of their own; never honour it anywhere else.
      const safe = found.filter((a) => o.lab?.includes(a) || isPublic(a));
      const four = safe.filter((a) => !a.includes(":"));
      if (safe.length !== found.length) throw Error(t.host + " is not on the public internet.");
      if (!four.length) throw Error(t.host + " has no IPv4 address to pin.");
      pinned[t.host] = four;
    }
  }
  return { hosts, ports: ports[intensity], pinned };
}
