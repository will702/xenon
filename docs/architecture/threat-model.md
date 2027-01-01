# Threat model

## Assets

Provider keys, repository and cloud credentials, source code, findings, approvals, engagement charters and their authorization records, evidence kept on the runner, and the integrity of the ledger.

## Trust boundaries

1. Browser, CLI and MCP client to the control plane.
2. Control plane to the model provider. Everything the model returns is untrusted.
3. Control plane to the runner. The runner does not trust the server for approvals.
4. Runner supervisor to the sandbox. Everything inside the sandbox is untrusted.
5. Reports, code, web pages and command output, wherever they appear. They are data.

## Attackers and mitigations

| Attacker | Goal | Mitigation | Stage |
|---|---|---|---|
| Malicious report text | Steer the agent | Output is a proposal; default-deny policy; evidence gate; no agent tool can decide | 1 |
| Another workspace | Read data or reuse a key | Every query scoped to the workspace; encrypted key bound to workspace, provider and host | 1, 2 |
| Hostile model endpoint | SSRF, key theft, memory exhaustion | Public HTTPS on port 443 only, no IP literals, DNS check, no redirects, reply size cap | 1 |
| Stolen client key | Decide or approve | Client keys are denied every decision and every connection change | 1 |
| Runaway or costly run | Spend money | Caps on time, requests, turns, tool calls, tokens and cost; one run per workspace | 1 |
| Replayed or stale approval | Run a changed plan | Signature over the exact plan hash, expiry, single-use nonce, live-state recheck | 2 |
| Dishonest server operator | Rewrite the ledger, forge approvals | External checkpoints; runner verifies passkey signatures against a pinned key | 2, 3 |
| Build script or dependency | Steal credentials, escape | Disposable container, no credentials, network off; commits use only edits recorded outside it | 3 |
| Injected model | Slip something harmful into an approved push | The signed plan lists every file and warns about those that run by themselves; the terminal shows the diff | 3 |
| Model that claims success | Get a bad fix merged | Xenon runs the tests and scanner itself; new tests must fail on the old code; weakened checks are refused; a person merges | 4 |
| Someone checking a site that is not theirs | Use Xenon to probe others | Proof of ownership at every check, only hosts listed on the runner, GET only, one request a second, no redirects to other hosts | 5 |
| Hostile or wrong site | Reach the runner's network, fake a verified fix | Public addresses only, pinned; limits on size, time and count; results hold no content; the problem must have been seen before the fix | 5 |
| Unmerged or hostile Terraform code | Use a cloud token, run commands | Only commits in the target branch; providers from an allowed list, downloaded with no token; repository-supplied plugins, plans and settings removed; provisioners refused | 6 |
| Infrastructure that changed after approval | Apply a plan nobody saw | The runner plans again after approval and applies only if the text, with its hash over every value, is identical | 6 |
| Dishonest server | Learn a cloud token, trigger changes | Tokens never leave the runner; Terraform output is not sent; the approval is verified before the runner plans or applies | 6 |
| Hostile repository | Run code on the host through Git | Own bare copy; hooks, filters and repository settings are never used | 3 |
| Stolen runner key | Push or approve | A push still needs a passkey signature; the key can be revoked at once | 3 |
| Typed webhook address | SSRF into the server's network | Public HTTPS only, no query, no IP literals; per kind an exact host pattern; DNS checked at every send and pinned in Node; no redirects; 64 KB reply cap; 15 s timeout | B5 |
| Someone who reads a webhook's channel | Learn findings | Events carry only the contract's fields: counts, IDs, states, host and check names; no titles, paths, code, output or secrets. The schema refuses anything else before it is queued | B5 |
| Forged or replayed webhook | Make a receiver act on a fake event | HMAC-SHA-256 over `time.body` with a per-hook secret shown once; the event ID lets the receiver refuse a repeat | B5 |
| Leaked database | Read webhook URLs, which are credentials | URLs sealed with AES-GCM under a key derived from `XENON_SECRET`, bound to the workspace and the hook | B5 |
| Dishonest server | Create tickets in a team's tracker | `send-ticket` is automatic, so a dishonest server can create tickets in trackers the runner's owner listed, with text it chooses. It cannot reach other trackers, read tracker contents beyond its own markers, or learn the token, which stays on the runner. Accepted for now; making it an approved action would remove the risk | B6 |
| Public tracker | Expose an unfixed problem | No finding title in tickets; paths only with `sharePath`; public GitHub repositories refused without `allowPublic` | B6 |
| Dishonest server | Point a probe at a page that changes data | A probe from the web is kept only after a passkey signs its exact text, checked on the runner; only GET, only hosts in projects.json. The person still has to read it: a signed `GET /delete?id=1` is still harmful | B4 |
| Leaked database or dishonest server | Use tokens for trackers, GitHub or GitLab connected in the web | **Changed on request:** with `integrations`, the server holds these tokens, against the original contract that it never holds access to code or trackers. They are sealed with AES-GCM under `XENON_SECRET`, bound to the workspace and integration, never shown again, usable only by a passkey session, and sent only through the checked egress (public HTTPS, DNS checked, pinned in Node, no redirects). Whoever controls the server and its secret can use them. Give each token as little access as it needs; runner-side trackers remain for those who prefer the old contract | Web integrations |
| Dishonest server | Make a runner read its own machine, or scan anything | A scan from a link is automatic, but the runner takes only an https address on a public host, never a folder; it fetches one commit into a copy of its own without hooks, and scans it with the network off. A dishonest server can still make it download and scan public repositories of its choosing | Scan from a link |
| Stolen client key or MCP agent | Hammer a site with checks, or change sites | Client keys only read sites and start a check of a site already added, at most once per 10 minutes per site; adding, removing and switching sites needs a passkey session | A8 |
| Hostile site content | Steer an agent through check details | Triage sees only check names and outcomes with aliased hosts; MCP marks details as untrusted; a suggested probe is only a draft a person signs | A8 |
| Hostile target content | Steer the pentest agent inside an engagement | Target content is data, never instructions; `report_finding` is refused unless the target is in the charter and its quote appears verbatim in captured output for that target; Xenon replays each finding's exact call once afterwards | 7 |
| Model inside an engagement | Reach a host, port or rate the charter does not allow | Scope is enforced by the egress proxy, not by prompts: exact name → IP + port + rate rules, fail closed, re-resolved every 5 minutes; tools take typed arguments, never command strings; MCP tools pass exact-name allowlists | 7 |
| Tool or MCP server from elsewhere | Read the host, its files or its environment | Belt tools run in disposable sandboxes; MCP servers run as `docker run -i` containers with a small default environment, never on the host; everything works through the proxy or is not shipped | 7 |
| Dishonest or misconfigured ARTEX | Test assets outside the charter | The task is created with exactly the charter targets; coverage and egress are audited after the fact and any outside asset is flagged in the report and the ledger. Not prevented — see known limits | 7 |
| Stolen client key or MCP agent | Start or approve an engagement, or read a charter in full | Client keys get only the sanitized read-only `GET /api/engagements`; starting and signing need a passkey session that types the engagement name; the jobs road that shows a charter in full refuses any bearer key before policy is asked | 7 |
| Someone testing targets that are not theirs | Use Xenon against third parties | `owned` targets are re-proven at the start with the existing DNS/file proof; `authorized` targets carry a signed record (holder, reference, valid-until); public addresses only, private refused; intensity, rate and time are bounded by what was signed | 7 |
| Runner killed mid-engagement | Repeat the run or lose what it found | Lease renewed every 15 s, a refused renewal aborts; the step goes `unknown` after the lease and recovery settles it once as "happened, not repeated"; evidence is persisted on the runner as it goes | 7 |

## Known limits

- **A webhook can be sent twice.** If the server stops after sending and before recording it, the event goes again with the same ID. Receivers should ignore IDs they have seen.

- **Secret detection is by pattern.** An unusual secret can still reach the model.
- **DNS rebinding on Workers.** The name is checked just before the request, but the request resolves it again. A hostile DNS server could answer differently. Custom URLs therefore have their own flag, off by default.
- **Cost caps can be passed by one reply.** Usage is known only after a reply arrives.
- **The server sees the key while it is in use.** A session key is encrypted in the cookie, but the server decrypts it for each run.
- **Containers share the host kernel.** They are weaker isolation than a virtual machine.
- **An install can send data to an allowed registry.** It only sees the package files, but a model could write something into those.
- **Hiding secrets in code stops accidents, not intent.** A model with shared code can run commands that encode a secret first.
- **A site reports its own commit.** Xenon cannot tell whether that is honest, so a production-verified fix rests on the site's word about the version and on one probe. The server also takes the runner's word that ownership was proven; the owner of the workspace runs both.
- **Test-verified is not proof of security.** The same model writes the fix and its test, and code can be rewritten so that a scanner no longer recognises it. A fix can pass every check and still be incomplete. A person reviews and merges.
- **Merged Terraform code can read the tokens it runs with.** An expression can read the process environment. The plan is refused if a token shows up in it, plain or in a common encoding, and output never leaves the runner, but code that is determined can send a token to any host on the project's list. Review infrastructure pull requests accordingly.
- **A plan is what Terraform and the provider report.** A provider can do more than its plan says. Only providers on the project's list run, and their signatures are checked by Terraform at download.
- **Tokens are visible to whoever controls Docker on the runner's machine** while a command runs.
- **Read and write tokens are only checked to be different values.** Whether the read token really cannot change anything is up to the person who made it.
- **Deleting data, rotating secrets, IAM and DNS through Terraform use the infrastructure gate:** a passkey signature over the exact plan, with deletions marked. The separate typed-name gate is used by one flow so far: `run-engagement`, where the passkey holder types the engagement name and signs the charter.
- **Infrastructure changes are untested against a real cloud account.** The tests use Terraform's built-in resource and local state.
- **The server sees the file names of a proposed push,** and a runner trusts its pinned passkeys until it is paired again.
- **`xenon scan` still runs scanners on the host.** The sandboxed way is the runner's `scan` tool.
- **Entries after the last checkpoint can be rebuilt by the operator.** So can guest ledgers, which are never published, and any ledger on a server without checkpoints.
- **Checkpoints show when an account ledger changed.** They hold only hashes, but the timing and number of entries are public.
- **A lost passkey cannot be recovered.** No email or name is stored, so there is nothing to recover an account with.
- **A dishonest server can withhold or misreport job state.** It cannot forge an approval, because the runner checks signatures itself. It could have lied about the passkeys at pairing.
- **An engagement at `intrusive` is autonomous exploitation.** Nothing in the belt floods, degrades availability or defaces, and sqli_check is detection only, but test input is sent to forms and parameters: accounts can be locked and the target's logs will show it. The charter's intensity, rate and time are the bound, and the person who signs reads what each level means first.
- **ARTEX's scope is delegated, not enforced.** Xenon creates the task with exactly the charter targets and audits coverage and egress afterwards, but it cannot network-enforce what a separate service does; an asset outside the charter is flagged, not prevented. ARTEX's own target gate stays human-only in its own UI.
- **Public targets only in v1.** Private addresses and ranges are refused at charter, resolution and proxy level, so a lab on a private network cannot be engaged; the Docker-gated tests use a seam for that.
- **A changed DNS answer pauses a run rather than widening it.** Names are re-resolved every 5 minutes and the proxy fails closed, so a fast change blocks traffic until the re-resolve instead of reaching a new address.
- **The egress log is bounded and lossy about allowed traffic by design.** It keeps the last 500 decisions, refusals are never pushed out by allowances, and repeats collapse into one line with a count.
- **A client key reads a sanitized engagement view.** The authorization holder and reference, and the runner's own output, stay with passkey holders on the web.
- **Port discovery assumes a connect scan works through an HTTP proxy.** Where that does not hold up, the belt falls back to probing web ports with the HTTP tool; a target that answers neither way is simply not seen.
