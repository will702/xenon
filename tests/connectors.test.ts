import { expect, it } from "vitest";
import { connectors, ConnectorError, event, eventTypes, http, RateLimited, type Event } from "../packages/connectors/index.ts";
import { failures, service } from "./services.ts";
const token = "xtok_SYNTHETIC_0123456789abcdef";
/** One example of every event in the contract. */
export const examples: Event[] = [
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "report.imported", levels: { error: 2, warning: 1 } },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "approval.waiting", job: "j1", action: "open-pr" },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "site.problem", host: "shop.example.com", check: "Cookies" },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "fix.state", finding: "XE-101", state: "merged" },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "ticket.approved", ticket: "TK-1", level: "error" },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "engagement.started", job: "j1", name: "Shop spring test" },
  { id: crypto.randomUUID(), created: new Date(0).toISOString(), link: "https://xenon.example/", type: "engagement.finished", job: "j1", name: "Shop spring test", levels: { error: 1, note: 3 }, state: "done" },
];
it("knows every event of the contract and nothing more", () => {
  expect(eventTypes.sort()).toEqual(["approval.waiting", "engagement.finished", "engagement.started", "fix.state", "report.imported", "site.problem", "ticket.approved"]);
  for (const e of examples) expect(event.parse(e)).toEqual(e);
  // A title, path or secret is not part of any event.
  expect(() => event.parse({ ...examples[0], title: "password=hunter2" })).toThrow();
  expect(() => event.parse({ ...examples[3], path: "src/a.ts" })).toThrow();
  // Nor is a target of an engagement.
  expect(() => event.parse({ ...examples[5], host: "shop.example.com" })).toThrow();
});
it("calls services only over HTTPS, without redirects, and says nothing of the answer when it fails", async () => {
  for (const answer of failures(token)) {
    const s = service(() => answer);
    const error = await http({ service: "Test", url: "https://api.example/x?key=" + token, headers: { authorization: token }, send: s.send, max: 1 << 20 })
      .then((r) => r.json())
      .then(() => undefined, (e: Error) => e);
    expect(error, JSON.stringify(answer).slice(0, 80)).toBeInstanceOf(ConnectorError);
    expect(error!.message).not.toContain(token);
    expect(error!.message).not.toContain("elsewhere");
  }
  const slow = service(() => ({ hang: true }));
  await expect(http({ service: "Test", url: "https://api.example/", send: slow.send, timeout: 50 })).rejects.toThrow("Test did not answer in time.");
  await expect(http({ service: "Test", url: "http://api.example/" })).rejects.toThrow("only be reached over HTTPS");
  const wait = await http({ service: "Test", url: "https://api.example/", send: service(() => ({ status: 429, headers: { "retry-after": "7" } })).send }).catch((e) => e);
  expect(wait).toBeInstanceOf(RateLimited);
  expect(wait.retryAfter).toBe(7);
  const later = new Date(Date.now() + 120000).toUTCString();
  expect((await http({ service: "T", url: "https://a.example/", send: service(() => ({ status: 429, headers: { "retry-after": later } })).send }).catch((e) => e)).retryAfter).toBeGreaterThan(100);
});
/** What each connector needs to be made; the token is in every one, so a leak would show. */
const made: Record<string, { target?: string; config?: Record<string, string | boolean>; token: string }> = {
  issues: { target: "owner/repo", token },
  jira: { target: "https://acme.atlassian.net", config: { project: "SEC" }, token: "me@example.com:" + token },
  linear: { target: "team-0123", token },
};
/** The contract, for every registered connector. */
for (const [name, make] of Object.entries(connectors)) {
  const base = made[name] ?? { target: "owner/repo", token };
  it(`${name}: keeps to the contract`, async () => {
    const c = make({ ...base, send: service(() => ({ status: 500 })).send });
    expect(c.pull || c.message || c.ticket, name + " does nothing").toBeTruthy();
    if (c.message)
      for (const e of examples) {
        const body = JSON.stringify(c.message(e));
        expect(body.length).toBeGreaterThan(2);
        expect(body).not.toContain(token);
      }
    for (const answer of failures(token)) {
      const broken = make({ ...base, send: service(() => answer).send });
      const tries = [
        broken.pull?.({ repository: "owner/repo", token }),
        broken.ticket?.find("xenon-marker"),
        broken.ticket?.create({ ticket: "TK-1", finding: "XE-101", level: "error", action: "a", check: "c", owner: "o", link: "https://xenon.example/" }, "xenon-marker"),
      ].filter(Boolean);
      for (const t of tries) {
        const error = await t!.then(() => undefined, (e: Error) => e);
        // An answer that looks fine may still be refused; it must never leak the token.
        if (error) expect(error.message, name).not.toContain(token);
      }
    }
  });
}
