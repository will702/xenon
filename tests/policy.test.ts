import { it, expect } from "vitest";
import { allowed, belt, beltTool, gate, type Actor } from "../packages/policy/index.ts";
import { redact } from "../packages/reports/index.ts";
import { aliases } from "../packages/agent/tools.ts";
import { harness } from "./harness.ts";
import type { View } from "../packages/shared/state.ts";
it("denies everything that is not listed", () => {
  for (const actor of ["client", "agent:triage", "agent:verify", "agent:ask"] as const)
    for (const action of ["decide", "ticket", "key", "connect", "probe", "deploy", "__proto__", "constructor", ""])
      expect(allowed(actor, action), actor + " " + action).toBe(false);
  expect(allowed("owner", "deploy")).toBe(false);
  expect(allowed("constructor" as Actor, "decide")).toBe(false);
  expect(allowed("owner", "decide")).toBe(true);
  expect(allowed("agent:triage", "answer")).toBe(false);
});
it("lets an agent that tests use the belt and the MCP tools listed for it, and nothing else", () => {
  for (const name of ["port_scan", "http_probe", "crawl", "vuln_scan", "fuzz", "xss_check", "sqli_check", "report_finding", "finish_engagement"]) {
    expect(allowed("agent:pentest", name), name).toBe(true);
    expect(beltTool(name), name).toBe(belt.has(name));
  }
  // It never touches code, never decides, and never runs a command of its own.
  for (const name of ["run_command", "edit_file", "git_commit", "scan", "propose", "decide", "deploy", "run-engagement", "__proto__", "constructor", ""])
    expect(allowed("agent:pentest", name), name).toBe(false);
  expect(beltTool("run_command")).toBe(false);
  // MCP tools: written `<server>__<tool>`, admitted by exact name.
  for (const name of ["chrome__navigate_page", "chrome__evaluate_script", "chrome__take_snapshot", "rea__list_procedures", "rea__procedure_pseudo_code"])
    expect(allowed("agent:pentest", name), name).toBe(true);
  for (const name of [
    "chrome__install_extension", "chrome__trigger_extension_action", "chrome__upload_file", "chrome__mock_network", "chrome__evaluate", "chrome__", "__navigate_page",
    "rea__start_gdb_session", "rea__inspect_adb_client", "rea__export_evidence_bundle", "artex__artex_create_task", "artex__artex_get_task", "msf__run",
  ])
    expect(allowed("agent:pentest", name), name).toBe(false);
  // No other agent is offered a server at all.
  for (const actor of ["agent:fix", "agent:code", "agent:triage", "agent:verify", "agent:ask", "agent:audit", "runner", "client"] as const)
    expect(allowed(actor, "chrome__navigate_page"), actor).toBe(false);
  // The audit agent reads and hands in; a second run of it gives a verdict.
  for (const name of ["list_files", "read_file", "search_code", "submit_unit_findings", "verdict"]) expect(allowed("agent:audit", name), name).toBe(true);
  for (const name of ["edit_file", "delete_file", "run_command", "install", "git_commit", "port_scan"]) expect(allowed("agent:audit", name), name).toBe(false);
});
it("keeps an engagement behind a passkey account that types its name", () => {
  expect(gate("run-engagement")).toBe("confirm");
  for (const name of ["engage", "engagement-progress"]) {
    expect(allowed("account", name), name).toBe(true);
    for (const actor of ["owner", "client", "agent:triage", "agent:pentest"] as const) expect(allowed(actor, name), actor).toBe(false);
  }
  // The list is read by a passkey account in full on the jobs road, and by a client key only as
  // the sanitized read-only view of the API's own road; the jobs road refuses a key before policy.
  expect(allowed("account", "engagements")).toBe(true);
  expect(allowed("client", "engagements")).toBe(true);
  for (const actor of ["owner", "agent:triage", "agent:pentest", "agent:audit", "agent:fix", "runner"] as const)
    expect(allowed(actor, "engagements"), actor).toBe(false);
  for (const name of ["belt", "engagement", "engaged"]) expect(allowed("runner", name), name).toBe(true);
  // An audit made by hand is handed over by a runner, and by nobody else: not from the web, not by a model.
  expect(allowed("runner", "audited")).toBe(true);
  for (const actor of ["owner", "account", "client", "agent:audit", "agent:pentest"] as const) expect(allowed(actor, "audited"), actor).toBe(false);
  expect(allowed("account", "engaged")).toBe(false);
  expect(allowed("account", "belt")).toBe(false);
});
it("removes secrets in the shapes people paste", () => {
  for (const [text, secret] of [
    ["key AKIAIOSFODNN7EXAMPLE leaked", "AKIAIOSFODNN7EXAMPLE"],
    ['{"password":"hunter2"}', "hunter2"],
    ["api_key = abc123", "abc123"],
    ["jwt eyJhbGciOi.eyJzdWIi.c2ln here", "eyJzdWIi"],
    ["use postgres://app:s3cr$t@db.internal/x", "s3cr$t"],
    ["sk-live-abc123def456", "abc123def456"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "MIIabc"],
    ["mail budi@example.com", "budi"],
  ]) {
    expect(redact(text)).not.toContain(secret);
    expect(redact(redact(text))).toBe(redact(text));
    expect(aliases([]).hide(text)).not.toContain(secret);
  }
  expect(redact("SQL injection in the token parser, CWE-89")).toBe("SQL injection in the token parser, CWE-89");
});
it("aliases a long known file name instead of redacting it", () => {
  const path = "src/customer-payment-reconciliation-service.ts";
  const names = aliases([
    { id: "XE-101", key: "k", rule: "R", tool: "T", title: "t", path, level: "error", refs: [], conflict: false },
  ]);
  expect(names.hide("Look at " + path)).toBe("Look at file-01.ts");
});
it("keeps typed secrets out of the ledger and the report reference in it", async () => {
  const web = harness().browser();
  await web("session", {});
  await web("analyze", { version: 0, goal: "Check password=hunter2 first" });
  let state = (await (await web("state")).json()) as View;
  expect(state.run!.goal).not.toContain("hunter2");
  await web("decide", {
    ...state.run!.drafts[0],
    version: 1,
    status: "approved",
    owner: "budi@example.com",
    action: "Rotate AKIAIOSFODNN7EXAMPLE",
  });
  const proof = await (await web("proof")).text();
  const { entries } = JSON.parse(proof) as { entries: { event: string }[] };
  const events = entries.map((e) => e.event).join("\n");
  expect(events).not.toMatch(/hunter2|budi@|AKIA/);
  state = (await (await web("state")).json()) as View;
  expect(events).toContain(state.report);
  expect(state.tickets[0].owner).toBe("budi@example.com");
});
