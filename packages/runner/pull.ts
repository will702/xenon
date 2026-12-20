import { redactCode } from "../reports/index.ts";
import type { Fix } from "../agent/fix.ts";
/** Kept on this machine, next to the commit it describes. */
export type Record = { fix?: string; project: string; title: string; result: Fix };
/** A model wrote this and GitHub acts on some text: no mentions, issue links, images or HTML. */
const plain = (s = "") =>
  redactCode(s)
    .replace(/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/([@#!])(?=[\w[-])/g, "$1\u200b")
    .replace(/\b(GH)-(?=\d)/gi, "$1\u200b-")
    .replace(/:\/\//g, ":\u200b//")
    .split("\n")
    .map((l) => "> " + l)
    .join("\n");
const block = (s: string) => {
  const longest = Math.max(2, ...(s.match(/`+/g) ?? []).map((t) => t.length));
  const fence = "`".repeat(longest + 1);
  return fence + "text\n" + redactCode(s).replace(/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g, " ") + "\n" + fence;
};
const meaning = {
  "test-verified": "**Test-verified.** Xenon ran the checks below itself. The same model wrote the fix and its tests, so check that the tests show the real problem. It is not merged, deployed or checked in production.",
  patched: "**Not verified.** No test or scanner could show that this fixes the problem. Review it with extra care.",
};
export function pullText(r: Record, changes: (readonly [string, string])[]) {
  const { result: f } = r;
  if (f.state !== "test-verified" && f.state !== "patched") throw Error("Only a committed fix can become a pull request.");
  const title = ("fix: " + r.title).replace(/[\x00-\x1f@#]/g, " ").slice(0, 120);
  const body = [
    meaning[f.state],
    "## Cause\n" + plain(f.cause),
    "## Change\n" + plain(f.summary),
    "Files:\n" + changes.map(([kind, path]) => "- " + kind + " `" + path.replace(/[`\x00-\x1f]/g, " ") + "`").join("\n"),
    "## Remaining risk\n" + plain(f.risk),
    "## Checks run by Xenon",
    ...f.proofs.map((p) => `<details><summary>${p.check}: ${p.ok ? "passed" : "not confirmed"}</summary>\n\nFiles at \`${p.tree}\`\n\n${block(p.detail)}\n\n</details>`),
    `The text in quotes was written by ${f.mode} ${f.model ?? ""}, for finding ${f.finding.replace(/[^\w.-]/g, "")}.`,
  ].join("\n\n");
  return { title, body: body.slice(0, 60000) };
}
