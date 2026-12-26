import { expect, it } from "vitest";
import { issues } from "../packages/connectors/issues.ts";
import { jira } from "../packages/connectors/jira.ts";
import { linear } from "../packages/connectors/linear.ts";
import type { Ticket } from "../packages/connectors/types.ts";
import { service, type Seen } from "./services.ts";
const ticket: Ticket = { ticket: "TK-1", finding: "XE-101", level: "error", action: "Mask customer IDs before logging payments.", check: "Run a synthetic payment and read the log.", owner: "Backend", link: "https://xenon.example/", path: "src/pay.ts" };
const marker = "xenon-0123456789abcdef01234567";
/** A tracker that keeps what it was given, and finds it again. */
function store(answer: (r: Seen, made: { body: string; url: string }[]) => unknown) {
  const made: { body: string; url: string }[] = [];
  return { made, ...service((r) => ({ json: answer(r, made) })) };
}
it("GitHub Issues: finds by reading recent issues, refuses public repositories unless allowed", async () => {
  const gh = store((r, made) => {
    if (r.url.pathname === "/repos/o/r") return { private: r.headers.authorization === "Bearer t2" ? false : true };
    if (r.method === "POST") {
      const b = JSON.parse(r.body);
      made.push({ body: b.body, url: "https://github.com/o/r/issues/" + (made.length + 1) });
      return { html_url: made.at(-1)!.url, body: b.body };
    }
    return made.map((m) => ({ html_url: m.url, body: m.body }));
  });
  const c = issues({ token: "t", target: "o/r", send: gh.send }).ticket!;
  expect(await c.find(marker)).toBeUndefined();
  const { url } = await c.create(ticket, marker);
  expect(await c.find(marker)).toEqual({ url });
  const post = gh.seen.find((r) => r.method === "POST")!;
  const body = JSON.parse(post.body);
  expect(body.title).toBe("TK-1: Mask customer IDs before logging payments.");
  expect(body.body).toContain("xenon-ticket: " + marker);
  // No labels or assignees: GitHub would drop them without a word for a token that cannot push.
  expect(Object.keys(body).sort()).toEqual(["body", "title"]);
  // Search can lag; the list of issues does not.
  expect(gh.seen.some((r) => r.url.pathname.includes("search"))).toBe(false);
  await expect(issues({ token: "t2", target: "o/r", send: gh.send }).ticket!.create(ticket, marker)).rejects.toThrow("public");
  await expect(issues({ token: "t2", target: "o/r", config: { allowPublic: true }, send: gh.send }).ticket!.create(ticket, marker)).resolves.toBeTruthy();
});
it("Jira: describes in Atlassian Document Format, labels with the marker, and signs in with email and token", async () => {
  const jr = store((r, made) => {
    if (r.url.pathname === "/rest/api/3/issue") {
      made.push({ body: r.body, url: "SEC-" + (made.length + 1) });
      return { key: made.at(-1)!.url };
    }
    const jql = JSON.parse(r.body).jql as string;
    return { issues: made.filter((m) => jql.includes(JSON.parse(m.body).fields.labels[0])).map((m) => ({ key: m.url })) };
  });
  const c = jira({ token: "me@example.com:tok", target: "https://acme.atlassian.net", config: { project: "SEC", issueType: "Bug" }, send: jr.send }).ticket!;
  expect(await c.find(marker)).toBeUndefined();
  expect(await c.create(ticket, marker)).toEqual({ url: "https://acme.atlassian.net/browse/SEC-1" });
  expect(await c.find(marker)).toEqual({ url: "https://acme.atlassian.net/browse/SEC-1" });
  const { fields } = JSON.parse(jr.made[0].body);
  expect(fields).toMatchObject({ project: { key: "SEC" }, issuetype: { name: "Bug" }, labels: [marker] });
  expect(fields.description.type).toBe("doc");
  expect(fields.description.content[0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "Action: " + ticket.action }] });
  expect(jr.seen[0].headers.authorization).toBe("Basic " + btoa("me@example.com:tok"));
  expect(() => jira({ token: "x", target: "https://evil.example", config: { project: "SEC" } })).toThrow();
});
it("Linear: sends its key without Bearer, and reads errors from a 200 answer", async () => {
  const ln = store((r, made) => {
    const { query, variables } = JSON.parse(r.body);
    if (query.startsWith("mutation")) {
      made.push({ body: variables.input.description, url: "https://linear.app/acme/issue/SEC-" + (made.length + 1) });
      return { data: { issueCreate: { success: true, issue: { url: made.at(-1)!.url } } } };
    }
    return { data: { issues: { nodes: made.filter((m) => m.body.includes(variables.marker)).map((m) => ({ url: m.url })) } } };
  });
  const c = linear({ token: "lin_api_x", target: "team-0123", send: ln.send }).ticket!;
  expect(await c.find(marker)).toBeUndefined();
  const { url } = await c.create(ticket, marker);
  expect(await c.find(marker)).toEqual({ url });
  expect(ln.seen[0].headers.authorization).toBe("lin_api_x");
  const failing = service(() => ({ json: { errors: [{ message: "Authentication required, not authenticated" }] } }));
  await expect(linear({ token: "bad", target: "team-0123", send: failing.send }).ticket!.find(marker)).rejects.toThrow("Linear refused the request.");
});
