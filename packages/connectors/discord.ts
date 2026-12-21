import { words } from "./words.ts";
import type { Connector, Event, Options } from "./types.ts";
/** Inline code shows text as it is: no links, no mentions, no formatting. */
const code = (s: string) => "`" + s.replace(/`/g, "'").replace(/\n/g, " ") + "`";
/** An execute-webhook body. `allowed_mentions` with nothing in it means nobody is pinged. */
export const discord = (_: Options = {}): Connector => ({
  message: (e: Event) => ({
    content: (words(e, code) + "\nOpen Xenon to look and decide: <" + e.link + ">").slice(0, 2000),
    allowed_mentions: { parse: [] },
  }),
});
