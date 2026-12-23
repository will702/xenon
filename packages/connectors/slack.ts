import { words } from "./words.ts";
import type { Connector, Event, Options } from "./types.ts";
/** Slack's own escaping: these three are all it treats as markup. */
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A code span cannot hold a backtick, so one is replaced rather than escaped. */
const code = (s: string) => "`" + escape(s.replace(/`/g, "'")) + "`";
/** An incoming webhook message. `verbatim` stops Slack from turning names and hosts into links. */
export const slack = (_: Options = {}): Connector => ({
  message: (e: Event) => {
    const text = words(e, code);
    return {
      text: escape(words(e, (s) => s.replace(/`/g, "'"))),
      blocks: [
        { type: "section", text: { type: "mrkdwn", text, verbatim: true } },
        { type: "context", elements: [{ type: "mrkdwn", text: "<" + e.link + "|Open Xenon> to look and decide.", verbatim: true }] },
      ],
      unfurl_links: false,
      unfurl_media: false,
    };
  },
});
