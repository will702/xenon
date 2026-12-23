import { z } from "zod";
import { ConnectorError, http } from "./http.ts";
import { lines, markers, summary } from "./ticket.ts";
import type { Connector, Options, Ticket } from "./types.ts";
const api = "https://api.linear.app/graphql";
/**
 * Linear. `target` is the team's ID. A personal API key goes in Authorization without
 * "Bearer". GraphQL answers 200 with `errors` when it fails, so those are read too.
 */
export const linear = (o: Options = {}): Connector => {
  const team = z.string().regex(/^[\w-]{4,64}$/, "Give the Linear team ID.").parse(o.target ?? "");
  async function ask<T>(query: string, variables: object, data: z.ZodType<T>) {
    if (!o.token) throw new ConnectorError("Linear", "needs an API key.");
    const res = (await http({ service: "Linear", url: api, body: { query, variables }, send: o.send, headers: { authorization: o.token } })).json() as { data?: unknown; errors?: unknown[] };
    if (res.errors?.length) throw new ConnectorError("Linear", "refused the request.");
    const parsed = data.safeParse(res.data);
    if (!parsed.success) throw new ConnectorError("Linear", "answered in an unexpected shape.");
    return parsed.data;
  }
  return {
    ticket: {
      async find(marker: string) {
        if (!markers.test(marker)) throw new ConnectorError("Linear", "was given a malformed marker.");
        const { issues } = await ask(
          "query($team: ID!, $marker: String!) { issues(first: 1, filter: { team: { id: { eq: $team } }, description: { contains: $marker } }) { nodes { url } } }",
          { team, marker: "xenon-ticket: " + marker },
          z.object({ issues: z.object({ nodes: z.array(z.object({ url: z.string().url() })) }) }),
        );
        return issues.nodes[0];
      },
      async create(t: Ticket, marker: string) {
        const { issueCreate } = await ask(
          "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { url } } }",
          { input: { teamId: team, title: summary(t), description: lines(t, marker).join("\n\n") } },
          z.object({ issueCreate: z.object({ success: z.literal(true), issue: z.object({ url: z.string().url() }) }) }),
        );
        return issueCreate.issue;
      },
    },
  };
};
