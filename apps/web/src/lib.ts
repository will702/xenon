import type { View } from "../../../packages/shared/state.ts";
import type { Finding } from "../../../packages/reports/index.ts";
import type { Verification } from "../../../packages/agent/verify.ts";
import {
  verifyChain,
  type Check,
  type Entry,
} from "../../../packages/shared/seal.ts";

export const pages = ["review", "tickets", "compare", "ledger", "connect"] as const;
export type Page = (typeof pages)[number];
export type Sync = (
  action?: string,
  input?: object,
  target?: Page,
) => Promise<boolean>;
export type Ledger = {
  entries: Entry[];
  check?: Check;
  /** The whole answer, for download. */
  file: object;
  /** This server publishes checkpoints. */
  publishes: boolean;
  checkpoint?: {
    n: number;
    created: string;
    version: number;
    url: string | null;
    log: object | null;
  };
};

const CONSOLE_ALIASES: Record<string, Page> = {
  overview: "review",
  findings: "review",
  reviews: "review",
  review: "review",
  tickets: "tickets",
  compare: "compare",
  history: "ledger",
  ledger: "ledger",
  cli: "connect",
  connect: "connect",
};

export function resolveRoute(hash = location.hash): Page | undefined {
  const [root, sub] = hash.replace(/^#/, "").split("/");
  if (root !== "console") return undefined;
  return CONSOLE_ALIASES[sub ?? "review"] ?? "review";
}

export const levels: Record<string, string> = {
  error: "Critical",
  warning: "Warning",
  note: "Note",
  none: "Unrated",
  unknown: "Unrated",
};

export const verdicts: Record<string, string> = {
  likely_fixed: "Likely fixed",
  needs_rescan: "Scan again",
  still_present: "Still present",
  new_finding: "New",
};

/** Scrubs em-dashes, en-dashes, and middle-dots from dynamic strings for copy hygiene. */
export const cleanCopy = (value: string) =>
  value
    .replace(/\s*[\u00b7\u2013\u2014]\s*/g, " / ")
    .replace(/\s+\/\s+/g, " / ")
    .trim();

export async function request(path: string, body?: object) {
  const res = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && path === "state") throw Error("expired");
  if (!res.ok) throw Error(result.error ?? "The service is unavailable.");
  return result;
}

export const api = (path: string, body?: object) =>
  request(path, body) as unknown as Promise<View & { key: string }>;

export async function loadLedger(): Promise<Ledger> {
  const file = (await request("proof")) as unknown as Omit<
    Ledger,
    "file" | "check"
  > & {
    state: string;
  };
  const { entries, state, publishes } = file;
  // Browsers only offer hashing on HTTPS and localhost.
  return {
    entries,
    file,
    publishes,
    checkpoint: file.checkpoint ?? undefined,
    check: globalThis.crypto?.subtle
      ? await verifyChain(entries, state)
      : undefined,
  };
}

export const place = (f: Finding) => f.path + (f.line ? ":" + f.line : "");
export const short = (hash: string) => hash.slice(0, 8) + ".." + hash.slice(-6);

export const when = (created: string) => {
  // SQLite timestamps from before sealing carry no time zone; they are UTC.
  const date = new Date(
    /[TZ]/.test(created) ? created : created.replace(" ", "T") + "Z",
  );
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export const plural = (n: number, one: string, many = one + "s") =>
  n + " " + (n === 1 ? one : many);

export const verdictFor = (v: Verification | undefined, id: string) =>
  v?.items.find((i) => i.id === id);
