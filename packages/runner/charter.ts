import { z } from "zod";
import { isHost, isPublic } from "../providers/address.ts";
/**
 * What an engagement may do. A person reads it, types its name and signs it with a passkey;
 * from then on the runner enforces it, not the model. No Node imports: the server and the web
 * read it too.
 */
/** Typed to approve the engagement, so nothing that could be mistaken for another name. */
export const engagementName = z.string().trim().min(3).max(60).regex(/^[\w][\w .-]*$/, "Use 3 to 60 letters, digits, spaces, dots and dashes.");
const domain = z.string().trim().toLowerCase().max(253).refine(isHost, "Give a public host name, like shop.example.com.");
const cidr4 = z.string().regex(/^(\d{1,3}\.){3}\d{1,3}\/(2[4-9]|3[0-2])$/, "Give an IPv4 range with 24 to 32 bits, like /24.");
const octets = (ip: string) => ip.split(".").map(Number);
const whole = (ip: number[]) => (((ip[0] << 24) | (ip[1] << 16) | (ip[2] << 8) | ip[3]) >>> 0);
/** Whether an IPv4 address lies in a range like 8.8.8.0/24. */
export const inCidr = (ip: string, cidr: string) => {
  const [net, bits] = cidr.split("/"),
    size = Number(bits);
  if (size < 24 || size > 32 || ![...octets(ip), ...octets(net)].every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return false;
  const mask = (0xffffffff << (32 - size)) >>> 0,
    first = (whole(octets(net)) & mask) >>> 0;
  return ((whole(octets(ip)) & mask) >>> 0) === first;
};
/** What may be tested. A wildcard covers a domain and everything under it. */
export const target = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("host"), host: domain }),
  z.strictObject({ kind: z.literal("wildcard"), domain }),
  z.strictObject({
    kind: z.literal("cidr"),
    cidr: cidr4.refine((cidr) => {
      // The whole range must be on the public internet, so no range can straddle a private one.
      const [net, bits] = cidr.split("/"),
        mask = (0xffffffff << (32 - Number(bits))) >>> 0,
        first = whole(octets(net)) & mask;
      if ([...octets(net)].some((n) => n > 255)) return false;
      return isPublic(toIp(first)) && isPublic(toIp((first | ~mask) >>> 0));
    }, "Give a range that is wholly on the public internet."),
  }),
]);
const toIp = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
export const intensities = ["passive", "standard", "intrusive"] as const;
export type Intensity = (typeof intensities)[number];
/** What each level means, in the words the person reads before signing. */
export const meaning: Record<Intensity, string> = {
  passive: "Looks the way any visitor could: which ports answer, what software runs, which links and files are public, and the headers. Nothing is sent that a browser would not send.",
  standard: "Passive, and checks for known weaknesses with requests that only read. Nothing is meant to change.",
  intrusive:
    "Standard, and sends test input to forms and parameters: injection checks, guessing hidden pages, and the proof of a known weakness, within the rate signed here. Accounts can be locked and the target's logs will show it. Nothing is meant to crash the target, change what it stores, or stay on it.",
};
/** Ports a server or a browser answers on. */
export const web = [80, 443, 3000, 5000, 8000, 8008, 8080, 8081, 8443, 8888];
const between = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** The ports the network opens at each level. */
export const ports: Record<Intensity, number[]> = {
  passive: web,
  standard: [...between(1, 1024), ...web.filter((p) => p > 1024)],
  intrusive: between(1, 10000),
};
/** Who says these targets may be tested. `owned` is proven again by the runner at the start. */
export const authorization = z.discriminatedUnion("basis", [
  z.strictObject({ basis: z.literal("owned") }),
  z.strictObject({
    basis: z.literal("authorized"),
    holder: z.string().trim().min(2).max(120),
    /** Where the permission is written down: a contract, a ticket, a mail. */
    reference: z.string().trim().min(2).max(200),
    until: z.string().date(),
  }),
]);
export const charter = z
  .strictObject({
    version: z.literal(1),
    name: engagementName,
    targets: z.array(target).min(1).max(20),
    intensity: z.enum(intensities),
    /** New connections a second, at most. Every tool gets its own rate from this too. */
    rps: z.number().int().min(1).max(50),
    /** How long the engagement may run. */
    minutes: z.number().int().min(5).max(240),
    /** Paths that must never be asked for. Kept wherever a tool takes exact addresses; otherwise as good as the tool's own filter. */
    excludedPaths: z.array(z.string().regex(/^\/[\w\-./~%@]*$/).max(200)).max(50).default([]),
    authorization,
    engine: z.enum(["xenon", "artex"]),
    /** `import` replaces the workspace's report when the engagement ends. `manual` keeps it there for a person to import. */
    report: z.enum(["import", "manual"]),
  })
  .superRefine((c, add) => {
    // Ownership is proven for one host at a time, so it cannot cover a range or a wildcard.
    if (c.authorization.basis === "owned" && c.targets.some((t) => t.kind !== "host"))
      add.addIssue({ code: "custom", message: "Only single hosts can be proven as owned. Choose authorized for ranges and wildcards.", path: ["targets"] });
  });
export type Charter = z.infer<typeof charter>;
export type Target = z.infer<typeof target>;
/** The one way to write a charter down. This text is what the passkey signs. */
export const charterText = (c: Charter) => JSON.stringify(c, null, 2);
export function readCharter(text: string): Charter {
  return charter.parse(JSON.parse(text));
}
/** Whether a name or an IPv4 address is among these targets. */
export function covers(all: Target[], given: string): boolean {
  const name = given.trim().toLowerCase().replace(/\.$/, "");
  return all.some((t) =>
    t.kind === "cidr"
      ? inCidr(name, t.cidr)
      : t.kind === "host"
        ? name === t.host
        : name === t.domain || name.endsWith("." + t.domain),
  );
}
/** One line each, for the screen the person signs on and for the ledger. */
export function describe(c: Charter): string[] {
  const said = c.authorization;
  return [
    "Targets: " + c.targets.map((t) => (t.kind === "host" ? t.host : t.kind === "wildcard" ? "*." + t.domain : t.cidr)).join(", "),
    "Intensity " + c.intensity + ": " + meaning[c.intensity],
    "At most " + c.rps + " new connections a second.",
    "At most " + c.minutes + " minutes.",
    ...(c.excludedPaths.length ? ["Never asked for: " + c.excludedPaths.join(", ") + ". Kept wherever a tool takes exact addresses."] : []),
    said.basis === "owned"
      ? "Authorization: these hosts are ours. The runner proves it again before anything is sent."
      : "Authorization: " + said.holder + " allowed it (" + said.reference + "), until " + said.until + ".",
    "Engine: " + (c.engine === "xenon" ? "Xenon's own tools, run by this runner" : "ARTEX, a separate service this runner talks to"),
    c.report === "import" ? "When it ends, its findings replace this workspace's report." : "When it ends, its report waits for someone to import it.",
  ];
}
