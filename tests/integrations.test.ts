import { expect, it } from "vitest";
import { harness, jar } from "./harness.ts";
import { passkey } from "./passkey.ts";
import { service, type Seen } from "./services.ts";
const origin = "http://localhost";
const read = async (res: Response) => (await res.json()) as any;
const token = "ghp_SYNTHETICintegrationTOKEN0123456789";
async function setup() {
  let drop = false;
  const made: { title: string; body: string; url: string }[] = [];
  const out = service((r: Seen) => {
    if (r.url.origin !== "https://api.github.com") return { status: 404 };
    if (r.headers.authorization !== "Bearer " + token) return { status: 401 };
    if (r.url.pathname === "/repos/o/r") return { json: { private: true } };
    if (r.url.pathname === "/repos/o/r/issues" && r.method === "POST") {
      const b = JSON.parse(r.body);
      made.push({ ...b, url: "https://github.com/o/r/issues/" + (made.length + 1) });
      return drop ? { drop: true } : { status: 201, json: { html_url: made.at(-1)!.url, body: b.body } };
    }
    if (r.url.pathname === "/repos/o/r/issues") return { json: made.map((m) => ({ html_url: m.url, body: m.body })) };
    if (r.url.pathname.endsWith("/code-scanning/analyses")) return { json: [{ id: 1, ref: "refs/heads/main", category: "", created_at: "2026-12-01T00:00:00Z", tool: { name: "CodeQL" } }] };
    if (r.url.pathname.endsWith("/analyses/1"))
      return { json: { version: "2.1.0", runs: [{ tool: { driver: { name: "CodeQL" } }, results: [{ ruleId: "js/xss", level: "error", message: { text: "XSS" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/a.js" } } }] }] }] } };
    return { status: 404 };
  });
  const h = harness({ XENON_FEATURES: "accounts,jobs,integrations", XENON_ORIGIN: origin, XENON_SECRET: "s".repeat(40), EGRESS: (u: string, i: RequestInit) => out.send(u, i) });
  const web = jar(h),
    key = passkey(origin);
  await web.go("session", {});
  await web.go("account/register", key.create(await read(await web.go("account/register-options", { name: "t" }))));
  const state = async () => read(await web.go("state"));
  const add = (body: object) => web.go("integrations/add", body);
  return { h, web, out, made, state, add, setDrop: (v: boolean) => (drop = v) };
}
it("connects services in the web with sealed tokens, and refuses private or odd addresses", async () => {
  const t = await setup();
  for (const bad of [
    { kind: "jira", name: "j", target: "https://10.0.0.1", token: "me@x.io:tok12345", config: { project: "SEC" } },
    { kind: "jira", name: "j", target: "https://evil.example", token: "me@x.io:tok12345", config: { project: "SEC" } },
    { kind: "gitlab-findings", name: "g", target: "https://localhost/group/x", token: "glpat-12345678", config: { job: "sast", artifact: "a.json" } },
    { kind: "gitlab-findings", name: "g", target: "https://gitlab.example.com/group/x?private_token=1", token: "glpat-12345678", config: { job: "sast", artifact: "a.json" } },
    { kind: "issues", name: "i", target: "../x", token },
  ])
    expect((await t.add(bad)).status, JSON.stringify(bad)).toBe(400);
  expect((await t.add({ kind: "issues", name: "team", target: "o/r", token })).status).toBe(200);
  expect((await t.add({ kind: "github-findings", name: "code", target: "o/r", token, config: { ref: "main" } })).status).toBe(200);
  const listed = await read(await t.web.go("integrations"));
  expect(listed.integrations.map((i: any) => i.name)).toEqual(["team", "code"]);
  // The token is nowhere: not in what the page gets, not in the database.
  expect(JSON.stringify(listed) + JSON.stringify(t.h.db.prepare("SELECT * FROM integrations").all())).not.toContain("SYNTHETIC");
  const [team] = listed.integrations;
  expect(await read(await t.web.go("integrations/test", { id: team.id }))).toEqual({ ok: true });
  // Guests and client keys never reach a stored token.
  const guest = jar(t.h);
  await guest.go("session", {});
  expect((await guest.go("integrations")).status).toBe(401);
  const { key } = await read(await t.web.go("key", { version: (await t.state()).version }));
  const asKey = await t.h.app.request("http://localhost/api/integrations/pull", { method: "POST", body: JSON.stringify({ id: team.id }), headers: { "content-type": "application/json", authorization: "Bearer " + key } }, t.h.env);
  expect(asKey.status).toBe(401);
});
it("sends a ticket from the server once, even after two clicks or a break after it was made", async () => {
  const t = await setup();
  await t.add({ kind: "issues", name: "team", target: "o/r", token });
  const [team] = (await read(await t.web.go("integrations"))).integrations;
  let s = await t.state();
  await t.web.go("analyze", { version: s.version });
  s = await t.state();
  for (const d of s.run.drafts.slice(0, 2)) {
    s = await t.state();
    await t.web.go("decide", { version: s.version, id: d.id, status: "approved", owner: "Backend", action: d.action, check: d.check });
  }
  const send = (ticket: string) => t.web.go("integrations/send", { id: team.id, ticket }).then(read);
  const both = await Promise.all([send("TK-1"), send("TK-1")]);
  expect(t.made).toHaveLength(1);
  // The other click waits for, or gets, the same one.
  for (const b of both) expect(b.url === "https://github.com/o/r/issues/1" || b.pending === true).toBe(true);
  expect(await send("TK-1")).toEqual({ url: "https://github.com/o/r/issues/1", again: true });
  // No finding title in the ticket, and no path unless allowed.
  expect(t.made[0].title).toMatch(/^TK-1: /);
  expect(t.made[0].body).not.toMatch(/\.js|\.ts/);
  // Made, then the answer is lost: pending, never made twice.
  t.setDrop(true);
  const lost = await send("TK-2");
  expect(lost.pending).toBe(true);
  expect(await send("TK-2")).toEqual({ pending: true });
  t.setDrop(false);
  expect(await read(await t.web.go("integrations/recheck", { id: team.id, ticket: "TK-2" }))).toEqual({ url: "https://github.com/o/r/issues/2" });
  expect(t.made).toHaveLength(2);
  const { sent } = await read(await t.web.go("integrations"));
  expect(sent.map((x: any) => [x.ticket, x.url])).toEqual([["TK-1", "https://github.com/o/r/issues/1"], ["TK-2", "https://github.com/o/r/issues/2"]]);
});
it("pulls findings through the server for the browser to import the usual way", async () => {
  const t = await setup();
  await t.add({ kind: "github-findings", name: "code", target: "o/r", token, config: { ref: "main" } });
  const [code] = (await read(await t.web.go("integrations"))).integrations;
  const got = await read(await t.web.go("integrations/pull", { id: code.id }));
  expect(got.report.runs[0].results[0].ruleId).toBe("js/xss");
  expect(got.unavailable).toEqual(["Dependabot", "secret scanning"]);
  const s = await t.state();
  expect((await t.web.go("import", { version: s.version, report: got.report, dropped: got.dropped })).status).toBe(200);
  expect((await t.state()).findings.map((f: any) => f.rule)).toEqual(["js/xss"]);
});
