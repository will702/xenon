import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Intensity } from "./charter.ts";
import type { Tool } from "../providers/types.ts";
import { redactCode } from "../reports/index.ts";

/** An MCP server a runner may start, and the tools of it that agents may see. */
export type McpServer = {
  /** Its name in tool names: `<name>__<tool>`. Lower-case letters, digits and dashes. */
  name: string;
  /** Started as a process, without a shell. */
  command: string[];
  /** Given to the process on top of a small safe default set, never the whole environment. */
  env?: Record<string, string>;
  /** Milliseconds one call may take. */
  ms?: number;
  /** Characters kept of one answer: the start and the end. */
  max?: number;
  /** Whether a tool may be offered, called with `<name>__<tool>`. Default deny: whatever this refuses is neither offered nor callable. */
  allow: (tool: string) => boolean;
  /** The lowest intensity of an engagement that may call a tool. Every tool, when not said. */
  least?: (tool: string) => Intensity;
};

/** The tools of one running MCP server and the way to call them. */
export type McpSession = {
  /** The server's tools that `allow` admitted, named `<server>__<tool>`, ready to hand to an agent. */
  tools: Tool[];
  /** Returns the tool's answer, or `{ error }` whose text never quotes the server. Never throws. */
  call(name: string, args: unknown): Promise<unknown>;
  /** Ends the connection and makes sure the server process is gone. */
  close(): Promise<void>;
};

const namePattern = /^[a-z0-9][a-z0-9-]{0,30}$/;

const clip = (s: string, max: number) => {
  if (s.length <= max) return s;
  const head = Math.ceil(max / 2), tail = max - head;
  return s.slice(0, head) + `\n[… ${s.length - max} characters left out]\n` + (tail ? s.slice(-tail) : "");
};

/** One piece of a tool answer, as far as this module reads it. */
type Piece = {
  type?: unknown;
  text?: unknown;
  data?: unknown;
  mimeType?: unknown;
  resource?: { blob?: unknown; mimeType?: unknown };
};
/** The result of a tool call, as far as this module reads it. */
type Answer = { content?: Piece[]; structuredContent?: unknown; isError?: unknown };

/** Secrets never reach the model: redact first, then keep the start and the end. */
const fit = (value: unknown, max: number): unknown => {
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  const clean = redactCode(raw);
  // A structured answer stays structured when the redaction left the JSON whole.
  if (typeof value !== "string" && clean.length <= max) {
    try {
      return JSON.parse(clean) as unknown;
    } catch {
      // The redaction cut across the JSON: hand back the text.
    }
  }
  return clip(clean, max);
};

/**
 * Starts an MCP server as a process, learns its tools and returns the way to call them.
 * With `keep`, a picture or other binary an answer holds is given to it, and what it returns says where.
 */
export async function openMcp(s: McpServer, o: { signal?: AbortSignal; keep?: (mime: string, bytes: Buffer) => string } = {}): Promise<McpSession> {
  if (!namePattern.test(s.name))
    throw Error('"' + s.name + '" is not a valid MCP server name: lower-case letters, digits and dashes.');
  if (!Array.isArray(s.command) || !s.command.length || !s.command.every((c) => typeof c === "string"))
    throw Error("Give an MCP server command as [executable, ...arguments].");
  const ms = s.ms ?? 120_000, max = s.max ?? 60_000;
  if (o.signal?.aborted) throw Error(s.name + " did not start.");
  const transport = new StdioClientTransport({
    command: s.command[0],
    args: s.command.slice(1),
    env: s.env,
    // Piped and dropped: a server's stderr may hold secrets.
    stderr: "pipe",
  });
  transport.stderr?.on("data", () => {});
  const client = new Client({ name: "xenon", version: "1.1.0" });
  let tools: Tool[];
  try {
    await client.connect(transport, { signal: o.signal });
    const found = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { signal: o.signal });
      found.push(...page.tools.filter((t) => s.allow(t.name)));
      cursor = page.nextCursor;
    } while (cursor);
    tools = found.map((t) => ({
      name: s.name + "__" + t.name,
      description: t.description ?? "",
      parameters: t.inputSchema,
    }));
  } catch (cause) {
    try {
      await client.close();
    } catch {
      // It never started.
    }
    // The message stays fixed: stderr and stack may name secrets or paths.
    throw new Error(s.name + " did not start.", { cause });
  }
  const offered = new Map(tools.map((t): [string, string] => [t.name, t.name.slice(s.name.length + 2)]));
  const pid = transport.pid;
  return {
    tools,
    async call(name: string, args: unknown): Promise<unknown> {
      const bare = offered.get(name);
      if (!bare) return { error: "not allowed: " + String(name).slice(0, 40) };
      if (o.signal?.aborted) return { error: "The call was stopped." };
      const timer = AbortSignal.timeout(ms);
      const signal = o.signal ? AbortSignal.any([timer, o.signal]) : timer;
      let out: Answer;
      try {
        // The SDK's own timer sits a little past ours, so ours is the one that fires.
        out = (await client.callTool(
          { name: bare, arguments: args as Record<string, unknown> | undefined },
          undefined,
          { timeout: ms + 5000, signal },
        )) as Answer;
      } catch {
        if (o.signal?.aborted) return { error: "The call was stopped." };
        if (timer.aborted) return { error: s.name + " did not answer in time." };
        return { error: s.name + " failed." };
      }
      const pieces = Array.isArray(out.content) ? out.content : [];
      const words = pieces
        .filter((p) => p.type === "text")
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n");
      // A tool that reports its own failure answers like one of ours: redacted, capped.
      if (out.isError === true) return { error: redactCode(words).slice(0, 500) || s.name + " failed." };
      // Pictures and other binaries stay behind: only their size travels.
      const media = pieces
        .filter((p) => p.type !== "text")
        .map((p) => {
          const mime = typeof p.mimeType === "string" ? p.mimeType : typeof p.resource?.mimeType === "string" ? p.resource.mimeType : "";
          const bytes = Buffer.from(
            typeof p.data === "string" ? p.data : typeof p.resource?.blob === "string" ? p.resource.blob : "",
            "base64",
          );
          return { type: String(p.type ?? ""), mime, bytes: bytes.byteLength, ...(o.keep && bytes.length ? { kept: o.keep(mime, bytes) } : {}) };
        });
      const value = out.structuredContent !== undefined
        ? out.structuredContent
        : (() => {
          try {
            return JSON.parse(words) as unknown;
          } catch {
            return words;
          }
        })();
      const answer = fit(value, max);
      return media.length ? { answer, media } : answer;
    },
    async close(): Promise<void> {
      try {
        await client.close();
      } catch {
        // Closing a session that died already.
      }
      // The transport ends stdin and signals the child, but only the child. A
      // moment later, finish the job, taking the process group too when the
      // server made itself a group leader.
      await new Promise((done) => setTimeout(done, 250));
      if (pid !== null) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // No such group, or already gone.
        }
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    },
  };
}
