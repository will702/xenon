import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

/** A tiny MCP server for the client tests: echo, big, slow, die and image. Runs with plain node. */
const server = new McpServer({ name: "fixture", version: "1.0.0" });

const stop = async (): Promise<never> => process.exit(0);

// Short words only, so the client's secret filter has nothing to match.
const row = (i: number) => "row " + i + " " + "abc def ghi jkl mno pqr stu vwx yaz ".repeat(3);

server.registerTool(
  "echo",
  { description: "Sends the text back.", inputSchema: { text: z.string() } },
  async ({ text }) => ({ content: [{ type: "text" as const, text }] }),
);
server.registerTool("big", { description: "Returns a very long text." }, async () => ({
  content: [{ type: "text" as const, text: Array.from({ length: 2600 }, (_, i) => row(i)).join("\n") }],
}));
server.registerTool(
  "slow",
  {
    description: "Waits that long before answering.",
    inputSchema: { ms: z.number().int().min(0).max(60_000) },
  },
  async ({ ms }) => {
    await new Promise((done) => setTimeout(done, ms));
    return { content: [{ type: "text" as const, text: "finally" }] };
  },
);
// Dies before answering, so the client sees the transport end mid-call.
server.registerTool("die", { description: "Exits at once." }, stop);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
server.registerTool("image", { description: "Returns a small picture and a text." }, async () => ({
  content: [
    { type: "image" as const, data: png, mimeType: "image/png" },
    { type: "text" as const, text: "A tiny picture." },
  ],
}));

// Leave when the client hangs up: its stdin ending is the hangup.
process.stdin.on("end", stop);
await server.connect(new StdioServerTransport());
