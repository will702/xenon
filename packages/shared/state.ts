import type { Finding } from "../reports/index.ts";
import type { Run, Draft } from "../agent/index.ts";
import type { Verification } from "../agent/verify.ts";
import type { Message } from "../agent/ask.ts";
import type { Coverage } from "../reports/coverage.ts";
import type { Dropped } from "../reports/normalize.ts";
import type { Connection, Probe } from "../providers/index.ts";
export type Decision = Draft & {
  status: "approved" | "rejected";
  ticket?: string;
};
export type State = {
  project: string;
  demo: boolean;
  report: string;
  findings: Finding[];
  run?: Run;
  decisions: Decision[];
  rejections?: (Decision & { rule: string; title: string; report: string })[];
  after?: Finding[];
  /** Results of the active report and of the follow-up that could not be imported, and why. */
  dropped?: Dropped;
  afterDropped?: Dropped;
  /** For each finding missing from `after`: whether that scan looked for it. */
  coverage?: Record<string, Coverage>;
  /** The chosen model. Never holds the key. */
  connection?: Connection & { tested?: Probe };
  verification?: Verification;
  chat?: Message[];
  tickets: (Decision & { finding: Finding; report: string; done: boolean })[];
};
export type View = State & {
  version: number;
  ai: boolean;
  /** This server lets people keep a workspace with a passkey. */
  accounts: boolean;
  engine: {
    /** Who supplies the model: the user, the server, or nobody (local rules). */
    source: "own" | "server" | "rules";
    name?: string;
    model?: string;
    /** Why a chosen model cannot run now. Xenon never swaps in another one. */
    blocked?: string;
    /** What this server lets the owner set up. */
    allows: { own: boolean; custom: boolean; save: boolean };
    /** The key is stored with the account, not only in this browser. */
    saved?: boolean;
  };
  history: { version: number; event: string; created: string; hash: string | null }[];
};
