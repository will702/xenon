import { it, expect } from "vitest";
import { allowed, type Actor } from "../packages/policy/index.ts";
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
