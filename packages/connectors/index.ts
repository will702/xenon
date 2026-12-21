import type { Connector, Options } from "./types.ts";
import { webhook } from "./webhook.ts";
import { github } from "./github.ts";
import { slack } from "./slack.ts";
import { discord } from "./discord.ts";
/** Every connector. A new one is one file and one line here. */
export const connectors = {
  webhook,
  github,
  slack,
  discord,
} satisfies Record<string, (o: Options) => Connector>;
export type Service = keyof typeof connectors;
export * from "./types.ts";
export { ConnectorError, RateLimited, http } from "./http.ts";
