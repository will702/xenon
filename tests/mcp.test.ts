import { it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { harness } from "./harness.ts";
it("drives triage over MCP but cannot approve", async () => {
  const { app, bindings, browser } = harness();
  const web = browser();
  await web("session", {});
  const { key } = (await (await web("key", { version: 0 })).json()) as {
    key: string;
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await app.fetch(
      new Request("http://" + req.headers.host! + req.url, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === "GET" ? undefined : Buffer.concat(chunks),
      }),
      bindings,
    );
    res.writeHead(
      response.status,
      Object.fromEntries(response.headers as unknown as [string, string][]),
    );
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const client = new Client({ name: "test", version: "1" });
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args }) as Promise<{
      isError?: boolean;
      content: { text: string }[];
    }>;
  const data = async (name: string, args?: Record<string, unknown>) =>
    JSON.parse((await call(name, args)).content[0].text);
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["apps/mcp/main.ts"],
        env: {
          ...getDefaultEnvironment(),
          XENON_URL: "http://127.0.0.1:" + port,
          XENON_KEY: key,
        },
      }),
    );
    expect(await data("list_projects")).toEqual([
      {
        name: "PasarKita",
        report: expect.any(String),
        demo: true,
        ai: false,
        engine: "Local rules",
        findings: 6,
        followUp: false,
      },
    ]);
    expect(await data("list_findings", { level: "error" })).toHaveLength(1);
    const run = await data("draft_remediation_plan", {
      goal: "Fokus data pelanggan",
      maxProposals: 2,
    });
    expect(run).toMatchObject({ mode: "Local rules", goal: "Fokus data pelanggan" });
    expect(run.drafts).toHaveLength(2);
    expect((await data("get_proposals")).proposals.map((p: { status: string }) => p.status)).toEqual([
      "pending",
      "pending",
    ]);
    expect((await data("get_finding_evidence", { id: run.drafts[0].id })).proposal.id).toBe(run.drafts[0].id);
    expect((await call("decide_ticket")).isError).toBe(true);
    expect((await call("verify_fixes")).isError).toBe(true);
    // Engagements are read only here, and only where the server runs them: this one does not.
    expect((await call("list_engagements")).isError).toBe(true);
    expect((await call("get_engagement", { id: "x" })).isError).toBe(true);
    expect(await data("import_report", { path: "fixtures/after.json", mode: "follow_up" })).toMatchObject({
      mode: "follow_up",
      findings: 5,
      missing: 2,
    });
    expect((await data("verify_fixes")).items).toHaveLength(7);
    expect(await data("import_report", { path: "fixtures/before.json" })).toMatchObject({
      mode: "active",
      findings: 6,
    });
    expect((await call("import_report", { path: "package.json" })).isError).toBe(true);
    expect(await data("summarize_security_status")).toMatchObject({
      findings: 6,
      analyzed: false,
      verified: 0,
    });
  } finally {
    await client.close();
    server.close();
  }
});
it("serves fifteen tools, three resources and one prompt over MCP stdio with no approval capability", async () => {
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["apps/mcp/main.ts"],
      }),
    );
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "check_site",
      "compare_reports",
      "draft_remediation_plan",
      "get_decisions",
      "get_engagement",
      "get_finding_evidence",
      "get_proposals",
      "get_site_results",
      "import_report",
      "list_engagements",
      "list_findings",
      "list_projects",
      "list_sites",
      "summarize_security_status",
      "verify_fixes",
    ]);
    expect(tools.every((t) => !/approv|reject|decide|close/.test(t.name))).toBe(
      true,
    );
    expect(
      tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort(),
    ).toEqual(["check_site", "draft_remediation_plan", "import_report", "verify_fixes"]);
    expect((await client.listResources()).resources.map((r) => r.name).sort()).toEqual(
      ["decisions", "findings", "proposals"],
    );
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toEqual([
      "triage_release",
    ]);
  } finally {
    await client.close();
  }
});
it("compares files from the CLI", () => {
  const result = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "apps/cli/main.ts",
        "compare",
        "fixtures/before.json",
        "fixtures/after.json",
      ],
      { encoding: "utf8" },
    ),
  );
  expect(result.missing.length).toBe(2);
});
