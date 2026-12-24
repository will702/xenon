/** Who is asking. `owner` is a guest in their own workspace, `account` someone
 * signed in with a passkey. `agent:*` is a model: it may read and propose, never decide. */
export type Actor = "owner" | "account" | "client" | "agent:triage" | "agent:verify" | "agent:ask" | "agent:code" | "agent:fix" | "runner";
const read = ["project_context", "inventory", "evidence", "prior_decisions"];
// Reading sites and starting a check of one already added: never adding, removing or switching one on.
const work = ["state", "proof", "import", "compare", "analyze", "verify", "sites", "check-site"];
const own = [...work, "ask", "decide", "ticket", "key", "connect", "disconnect", "probe"];
/** Tools that work on code, and the kind of action each one is. */
const code = new Map([
  ["list_files", "read"],
  ["read_file", "read"],
  ["search_code", "read"],
  ["git_diff", "read"],
  ["edit_file", "edit"],
  ["delete_file", "edit"],
  ["install", "test"],
  ["run_command", "test"],
  ["run_tests", "test"],
  ["scan", "scan"],
  ["git_commit", "commit"],
]);
/** What the fix agent may call. It hands in its work; Xenon checks and commits it. */
const fixing = [...code.keys()].filter((t) => t !== "git_commit");
const rules: Record<Actor, ReadonlySet<string>> = {
  owner: new Set([...own, "register"]),
  account: new Set([...own, "passkey", "open", "create", "remove", "save-key", "jobs", "cancel", "approve", "pair", "revoke", "judge", "add-site", "switch-site", "drop-site", "check-now", "site-progress", "hooks", "hook-add", "hook-test", "hook-switch", "hook-drop", "send-ticket", "set-probe", "integrations", "integration-add", "integration-test", "integration-drop", "integration-pull", "integration-send", "integration-recheck"]),
  client: new Set(work),
  // Site results are context for triage, never proof about a finding in code.
  "agent:triage": new Set([...read, "site_results", "propose", "defer", "finish"]),
  "agent:verify": new Set([...read, "compare_reports", "verify"]),
  "agent:ask": new Set([...read, "compare_reports", "answer"]),
  "agent:code": new Set(code.keys()),
  "agent:fix": new Set([...fixing, "submit_fix", "false_positive"]),
  // It asks and reports. Approving is for people.
  runner: new Set(["propose", "claim", "approval", "authorize", "finish", "unknown", "settle", "fixed", "reached", "open-fixes", "site", "site-proof", "site-report", "landed", "renew", "trackers", "exported"]),
};
/** What a step of a job needs before it runs. `confirm` also asks to type the target's name. */
export type Gate = "auto" | "approve" | "confirm";
const gates = new Map<string, Gate>([
  ["read", "auto"],
  ["test", "auto"],
  ["scan", "auto"],
  ["edit", "auto"],
  ["commit", "auto"],
  ["check-site", "auto"],
  // Automatic, so a dishonest server could make tickets in trackers the runner's owner allowed.
  ["send-ticket", "auto"],
  ["push", "approve"],
  // The runner keeps it and will send GET requests to that path from then on.
  ["set-probe", "approve"],
  ["open-pr", "approve"],
  ["merge", "approve"],
  ["deploy", "approve"],
  ["change-infrastructure", "approve"],
  ["delete-data", "confirm"],
  ["rotate-secret", "confirm"],
  ["change-iam", "confirm"],
  ["change-dns", "confirm"],
]);
export function gate(action: string): Gate {
  const found = gates.get(action);
  if (!found) throw Error("not allowed: " + action.slice(0, 40));
  return found;
}
/** A code tool runs only if its kind of action needs nobody's approval. */
export const codeTool = (name: string) =>
  allowed("agent:code", name) && gate(code.get(name)!) === "auto";
/** What the owner of a repository may let its runner do without asking each time. */
const optional = new Set(["push", "open-pr"]);
export const gateFor = (action: string, automatic: boolean): Gate =>
  automatic && optional.has(action) ? "auto" : gate(action);
/** Automatic actions that leave a change behind. If a runner vanishes during one,
 * someone has to look before it runs again. */
export const changing = ["edit", "commit", "send-ticket"];
/** Actions that also need the passkey used within the last few minutes. */
const recent = new Set(["passkey", "remove", "save-key", "pair"]);
export const needsRecent = (action: string) => recent.has(action);
/** Anything not listed is denied, including actors and actions nobody has heard of. */
export const allowed = (actor: Actor, action: string): boolean =>
  Object.hasOwn(rules, actor) && rules[actor].has(action);
