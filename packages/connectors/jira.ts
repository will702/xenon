import { z } from "zod";
import { ConnectorError, http } from "./http.ts";
import { lines, markers, summary } from "./ticket.ts";
import type { Connector, Options, Ticket } from "./types.ts";
/** Atlassian Document Format: Jira Cloud's v3 API takes no Markdown. One paragraph per line. */
export const adf = (text: string[]) => ({
  type: "doc",
  version: 1,
  content: text.map((line) => (line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph", content: [] })),
});
/**
 * Jira Cloud. `target` is the site (https://name.atlassian.net), `config.project` its key and
 * `config.issueType` the type to create. The marker is a label, which search finds; search can
 * lag behind a create, so "not found" right after a break is not proof.
 */
export const jira = (o: Options = {}): Connector => {
  const site = z.string().regex(/^https:\/\/[\w-]+\.atlassian\.net$/, "Give the Jira site as https://name.atlassian.net.").parse(o.target ?? "");
  const project = z.string().regex(/^[A-Z][A-Z0-9_]{1,20}$/, "Give the Jira project key, like SEC.").parse(o.config?.project ?? "");
  const type = z.string().min(1).max(60).parse(o.config?.issueType ?? "Task");
  const call = (path: string, body: object) => {
    // email:api-token, as Atlassian asks for Basic authentication.
    if (!o.token || !o.token.includes(":")) throw new ConnectorError("Jira", "needs a token as email:api-token.");
    return http({ service: "Jira", url: site + path, body, send: o.send, headers: { authorization: "Basic " + btoa(o.token), accept: "application/json" } });
  };
  return {
    ticket: {
      async find(marker: string) {
        if (!markers.test(marker)) throw new ConnectorError("Jira", "was given a malformed marker.");
        const found = z
          .object({ issues: z.array(z.object({ key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/) })).catch([]) })
          .parse((await call("/rest/api/3/search/jql", { jql: `project = ${project} AND labels = "${marker}"`, fields: ["key"], maxResults: 1 })).json());
        return found.issues[0] ? { url: site + "/browse/" + found.issues[0].key } : undefined;
      },
      async create(t: Ticket, marker: string) {
        const made = z.object({ key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/) }).parse(
          (await call("/rest/api/3/issue", {
            fields: { project: { key: project }, issuetype: { name: type }, summary: summary(t), labels: [marker], description: adf(lines(t, marker)) },
          })).json(),
        );
        return { url: site + "/browse/" + made.key };
      },
    },
  };
};
