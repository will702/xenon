import type { Command, Network, Result, Sandbox, ScopeRules } from "../packages/runner/sandbox.ts";

/**
 * The sandbox of an engagement session, without Docker: its network answers as told, and it
 * remembers what ran in it and what it was asked to write.
 */
export function fakeSandbox(answer: Result | ((c: Command) => Result | Promise<Result>)) {
  const ran: Command[] = [], wrote: [string, string][] = [], closed: string[] = [];
  let rules: ScopeRules | undefined;
  const net: Network = {
    proxy: "http://172.18.0.3:3128",
    async run(c) {
      ran.push(c);
      return typeof answer === "function" ? answer(c) : answer;
    },
    log: async () => '{"allowed":3,"blocked":1}',
    serve: async () => {
      throw Error("This fake starts no server.");
    },
    close: async () => void closed.push("network"),
  };
  const sandbox = {
    scope: async (r: ScopeRules) => ((rules = r), net),
    write: async (path: string, content: string | Buffer) => void wrote.push([path, String(content)]),
    run: async () => ({ code: 0, output: "" }),
    close: async () => void closed.push("sandbox"),
  } as unknown as Sandbox;
  return { sandbox, ran, wrote, closed, rules: () => rules };
}
