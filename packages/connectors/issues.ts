import { z } from "zod";
import { ConnectorError, http } from "./http.ts";
import { lines, markers, summary } from "./ticket.ts";
import type { Connector, Options, Ticket } from "./types.ts";
const api = "https://api.github.com";
const issue = z.object({ html_url: z.string().url(), body: z.string().nullable().catch(null), pull_request: z.unknown().optional() });
/**
 * GitHub Issues. Found again by reading the newest issues, not by search, which can lag.
 * Labels and assignees are not set: without push access GitHub drops them without a word.
 */
export const issues = (o: Options = {}): Connector => {
  const repo = z.string().regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/, "Give the repository as owner/name.").parse(o.target ?? "");
  const call = (path: string, body?: object) => {
    if (!o.token) throw new ConnectorError("GitHub", "needs a token for issues.");
    return http({
      service: "GitHub", url: api + path, body, send: o.send,
      headers: { authorization: "Bearer " + o.token, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
  };
  return {
    ticket: {
      async find(marker: string) {
        if (!markers.test(marker)) throw new ConnectorError("GitHub", "was given a malformed marker.");
        for (let page = 1; page <= 3; page++) {
          const list = z.array(z.unknown()).parse((await call(`/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`)).json());
          for (const raw of list) {
            const i = issue.safeParse(raw);
            if (i.success && !i.data.pull_request && i.data.body?.includes("xenon-ticket: " + marker)) return { url: i.data.html_url };
          }
          if (list.length < 100) break;
        }
        return undefined;
      },
      async create(t: Ticket, marker: string) {
        const meta = z.object({ private: z.boolean() }).parse((await call(`/repos/${repo}`)).json());
        // Anyone can read a public repository's issues, and the problem is not fixed yet.
        if (!meta.private && o.config?.allowPublic !== true)
          throw new ConnectorError("GitHub", "issues of " + repo + " are public. Set allowPublic for this tracker if everyone may read open problems.", 403);
        const made = issue.parse((await call(`/repos/${repo}/issues`, { title: summary(t), body: lines(t, marker).join("\n") })).json());
        return { url: made.html_url };
      },
    },
  };
};
