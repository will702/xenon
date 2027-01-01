/** Who is asking. `owner` is a guest in their own workspace, `account` someone
 * signed in with a passkey. `agent:*` is a model: it may read and propose, never decide. */
export type Actor = "owner" | "account" | "client" | "agent:triage" | "agent:verify" | "agent:ask" | "agent:code" | "agent:fix" | "agent:pentest" | "agent:audit" | "runner";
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
/** Tools of the tool belt, and the kind of action each one is. They run on their own, inside a signed engagement. */
export const belt = new Map([
  ["port_scan", "scan"],
  ["http_probe", "scan"],
  ["crawl", "scan"],
  ["vuln_scan", "scan"],
  ["fuzz", "test"],
  ["xss_check", "test"],
  ["sqli_check", "test"],
]);
/** Tools of MCP servers, by server. Exact names: a tool nobody listed here is denied. */
const mcp: Record<string, ReadonlySet<string>> = {
  // Looking, clicking and typing. No extensions, no mocks, no memory tools, nothing that uploads a file.
  chrome: new Set([
    "close_page", "list_pages", "navigate_page", "new_page", "select_page", "wait_for",
    "click", "drag", "fill", "fill_form", "handle_dialog", "hover", "press_key", "type_text",
    "emulate", "resize_page", "get_network_request", "list_network_requests",
    "evaluate_script", "get_console_message", "list_console_messages", "take_screenshot", "take_snapshot",
  ]),
  // Reading what a program is made of. Nothing attaches to a running process.
  rea: new Set([
    "open_binary", "close_binary", "binary_session", "reset_investigation", "inspect_artifact", "inventory_artifact",
    "analyze_javascript_application", "analyze_function", "inspect_binary_layout", "inspect_api_contract",
    "list_procedures", "search_procedures", "procedure_pseudo_code", "procedure_address", "procedure_callees", "procedure_callers",
    "get_call_graph", "xrefs", "list_strings", "search_strings", "list_names", "batch_decompile", "resolve_containing_procedure",
    "inspect_native_instruction", "inspect_analysis_view", "list_unknowns", "record_unknown", "update_unknown",
    "guided_workflows", "search_guidance", "read_guidance_section",
  ]),
  // ARTEX is not a server of tools here: the runner itself talks to its API for an engagement whose
  // engine it is, and no model is offered a word of it.
};
/** Which servers each agent may be offered. */
const servers: Partial<Record<Actor, ReadonlySet<string>>> = {
  "agent:pentest": new Set(["chrome", "rea"]),
};
const rules: Record<Actor, ReadonlySet<string>> = {
  owner: new Set([...own, "register"]),
  account: new Set([...own, "passkey", "open", "create", "remove", "save-key", "jobs", "cancel", "approve", "pair", "revoke", "judge", "add-site", "switch-site", "drop-site", "check-now", "site-progress", "hooks", "hook-add", "hook-test", "hook-switch", "hook-drop", "send-ticket", "set-probe", "engage", "engagements", "engagement-progress", "integrations", "integration-add", "integration-test", "integration-drop", "integration-pull", "integration-send", "integration-recheck", "scan-repo"]),
  // A client key reads the engagement list on the API's own read-only road. The jobs road that
  // shows a charter in full refuses any key but a passkey session before policy is ever asked.
  client: new Set([...work, "engagements"]),
  // Site results are context for triage, never proof about a finding in code.
  "agent:triage": new Set([...read, "site_results", "propose", "defer", "finish"]),
  "agent:verify": new Set([...read, "compare_reports", "verify"]),
  "agent:ask": new Set([...read, "compare_reports", "answer"]),
  "agent:code": new Set(code.keys()),
  "agent:fix": new Set([...fixing, "submit_fix", "false_positive"]),
  // It tests what the charter allows and reports what it saw. The charter itself is a person's signature.
  "agent:pentest": new Set([...belt.keys(), "report_finding", "finish_engagement"]),
  // It reads, and hands in what it found. A second run of it checks each finding.
  "agent:audit": new Set(["list_files", "read_file", "search_code", "submit_unit_findings", "verdict"]),
  // It asks and reports. Approving is for people.
  runner: new Set(["propose", "claim", "approval", "authorize", "finish", "unknown", "settle", "fixed", "reached", "open-fixes", "site", "site-proof", "site-report", "landed", "renew", "trackers", "exported", "scanned", "belt", "engagement", "engaged", "audited"]),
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
  // Clones and reads code in the sandbox with the network off; nothing outside changes.
  ["scan-repo", "auto"],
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
  // From here on the tools run on their own, so the person types the name of what will be tested.
  ["run-engagement", "confirm"],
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
/** Anything not listed is denied, including actors and actions nobody has heard of.
 * A tool of an MCP server is written `<server>__<tool>`. */
export const allowed = (actor: Actor, action: string): boolean => {
  if (!Object.hasOwn(rules, actor)) return false;
  const cut = action.indexOf("__");
  if (cut < 1) return rules[actor].has(action);
  const server = action.slice(0, cut);
  return !!servers[actor]?.has(server) && !!mcp[server]?.has(action.slice(cut + 2));
};
/** A belt tool, as the model is offered it and may call it. It runs only where its kind of action needs nobody's approval. */
export const beltTool = (name: string) =>
  allowed("agent:pentest", name) && belt.has(name) && gate(belt.get(name)!) === "auto";
