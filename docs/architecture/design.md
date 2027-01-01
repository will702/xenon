# Design

```
web / CLI / MCP -> control plane -> policy engine -> state and evidence
                        |  triage only
                        v
                  provider gateway -> model
                        ^  fix loop, called directly
runner supervisor (user's machine) -> sandbox container -> tests, scanners
        |  holds Git and cloud tokens      |
        |                                  +-> Terraform -> cloud (read token to plan, write token to apply)
        +-> Git remote and GitHub (push, pull request, after a passkey approval)
        +-> production site (GET only, after proof of ownership)
        +-> control plane (takes jobs; verifies passkey signatures itself)
```

A fix moves through `patched → test-verified → proposed → merged → deployed → production-verified`. An infrastructure change moves through `read state → plan → approve → read again → apply → verify`. The README has both as diagrams.

These are code boundaries. The control plane, policy engine, gateway and triage agent deploy as one server.

| Part | Code | Job |
|---|---|---|
| Control plane | `apps/api` | Sessions, state changes, ledger |
| Policy engine | `packages/policy` | One default-deny table of actor and action |
| Agent runtime | `packages/agent` | Loop, limits, tools, evidence gate |
| Provider gateway | `packages/providers` | Adapters, capabilities, prices, URL checks, outgoing redaction |
| Jobs and approvals | `packages/jobs`, `apps/api/jobs.ts` | Leased steps, signed single-use approvals |
| Accounts | `apps/api/account.ts` | Passkeys, sessions, workspaces per account |
| Evidence store | D1 and R2, or SQLite and files | Reports, state, ledger |
| Runner | `packages/runner`, `apps/cli/runner.ts`, `apps/api/runner.ts` | Supervisor, sandbox, code tools, site checks (`site.ts`), Terraform changes (`infra.ts`) |

What is done, unverified and not built: [status.md](status.md).

## Durable execution (Stage 2)

- `jobs` and `steps` tables hold a state machine. A step is claimed with a lease and finished with compare-and-swap.
- Runner polling, user requests and the scheduled task advance jobs. Nothing depends on a long-lived process, so a restarted Worker or Node server continues from the last finished step.
- An expired lease makes a read-only step claimable again. A privileged step goes to `unknown` instead, and the live state is read before anything else happens.
- Each privileged step has an idempotency key derived from job, step and plan hash.

## Ledger formats

An entry's hash is SHA-256 over a JSON array without spaces.

- Format 1: `[prev, version, created, event, digest]`
- Format 2: `["xenon-2", prev, version, created, actor, event, digest, evidence]`. `evidence` is the hash of the stored report or approval, or null. Reports can be deleted without breaking the chain.

Writes are ordered by compare-and-swap on the workspace version. The triggers record format 2 only when the writer marks it, so code from before Stage 2 can still write valid entries after a rollback. That older code cannot read format 2, so its Ledger page calls those entries broken until you roll forward. The entries themselves are intact, and the standalone verifier accepts them.

A checkpoint lists `[ID, entry, hash]` for each account ledger that changed. The ID is the hash of the ledger's first sealed entry, so a verifier works it out from the ledger instead of trusting the server. Checkpoints are numbered and each holds the hash of the one before it.

## Approvals

The text of an approval lists user, workspace, job, step, action, repository, domain, environment, base and target commit, plan hash, expiry and a random ID. Its hash is the passkey challenge, so the signature covers all of it. The runner checks that signature against a passkey pinned when it was paired.

Just before acting, the holder of a step reads the live state and calls `authorize`. It returns true once per approval, and only if the live state, plan, lease, job, workspace owner and passkey all still match. After that, a lost runner leaves the step `unknown` until someone reads the live state.

## Runner (Stage 3)

- **Supervisor:** holds the Git token and the runner key. It keeps a bare copy of each repository without hooks, filters or repository settings, and never checks files out on the host.
- **Edits** are recorded in that copy first, then written to the sandbox. Commits use only the recorded edits, so a build script cannot change one.
- **Sandbox:** a memory-backed volume and one new container per command. There is no fallback to running on the host.
- **Evidence:** tests and scans each get a new sandbox with the recorded files. The repository cannot tell the scanners what to skip.
- **Network:** none. An install sees only the package files and gets an internal network whose only exit is a proxy that tunnels to the listed hosts on port 443.
- **Push:** the runner proposes it, a person signs it, and the runner checks signature, plan, local commit and live branch. It writes the nonce to disk before acting. If the result is unclear it reads the remote, and never pushes again by itself.
- **Fix loop:** runs here with a model key held here. The model reads, edits and hands in; Xenon then judges with its own runs and commits. `packages/runner/guard.ts` lists the ways to weaken a check that are refused.
- **States:** patched, test-verified, proposed and merged each need their own evidence and name one commit. Deployed and production-verified are described below. The server gets summaries, check results and hashes, never code or output.
- **Pull requests:** pushed and opened under one approval, which covers a hash of the description. The runner looks for an existing one first.
- **Pairing** trusts the server once, for the list of passkeys. Pair again after adding one.

# Decision records

## 1. Job tables instead of Cloudflare Workflows
Workflows and Durable Objects run only on Cloudflare. Xenon also runs on Docker, and two engines would mean two sets of failure modes. Tables with leases behave the same on D1 and SQLite. Cost: we write and test the lease logic ourselves.

## 2. The fix loop runs in the runner
Source code goes from the user's machine to their chosen provider, never through Xenon's server. It also avoids long model loops inside Workers. Cost: fixing needs an installed runner and a key on that machine.

## 3. No provider SDKs
Each adapter is a request builder and a reply reader over `fetch`. Four SDKs would add far more code than they replace and would handle retries, logging and redirects in four different ways. Cost: we track API changes ourselves.

## 4. Connection settings live in workspace state
Provider, model and URL are not secret. Keeping them in the workspace document makes a change atomic and puts it in the ledger. The key is never part of it. The only new table is `leases`, which allows one model run at a time per workspace.

## 5. SimpleWebAuthn for passkeys
Checking WebAuthn answers means parsing CBOR, COSE keys and several signature formats. That is security code we should not write. The library runs on Workers and Node. Cost: two dependencies and about 1 MB more in the Worker.

## 6. P-256 for checkpoints
Sigstore's log rejects plain Ed25519 for hashed entries, and WebCrypto has P-256 everywhere Xenon runs. One key signs both the Git copy and the log entry.

## 7. Plain Docker for the sandbox
Docker is what people already have, on every system the CLI supports. gVisor or a micro virtual machine would isolate better, but they need Linux setup that most users cannot do. Cost: containers share a kernel, and we say so.

## 8. Our own small egress proxy
Docker cannot limit a network to named hosts. The proxy is 20 lines in a container with the same restrictions, instead of a second image to trust and update.

## 9. Terraform runs in a sandbox that holds one token
Every other sandbox has no credentials. Terraform cannot plan without one, and a provider is a downloaded program. Running it on the host would give that program the user's whole machine. So it runs in the same kind of container, which reaches only the hosts listed for the project, and the token that can change things enters only for `terraform apply` of an approved plan. No Terraform SDK or cloud SDK is added: the runner calls the pinned `hashicorp/terraform` image and reads `terraform show -json`. Cost: merged Terraform code can read the token it runs with, so merged code is trusted that far, and we say so.

## 10. An engagement's scope is enforced by the egress proxy, not by prompts
A model can be talked out of a rule; a network cannot. The charter's targets, ports and rate become exact name → IP + port + rate rules on the runner host, handed to the proxy that every tool, browser and MCP server must use. A tool that cannot work through the proxy is not shipped. Cost: name resolution happens on the host and is re-checked every 5 minutes, and private targets are refused outright in v1.

## 11. MCP servers run as containers, never on the host
A server of tools is a program from elsewhere; on the host it would read the user's files and environment. Each runs as `docker run -i` with a small default environment, its tools renamed `<server>__<tool>`, filtered by an exact-name allowlist in the policy, clipped, redacted and given a per-call timeout. Cost: images are built locally by the owner from pinned Dockerfiles, and a server that dies mid-call fails that call.

## 12. Chrome rides the engagement network instead of a sandbox of its own
Every other tool gets a fresh container per command. A browser is one long process with a profile, so it joins the engagement's network as a served container behind the same proxy, with Chrome's own sandbox dropped (`--no-sandbox`) because the cage already drops what it needs: it runs as nobody, with nothing to write but memory, and no way out but the proxy. Cost: the cage, not Chrome, is the boundary, and a page's own requests are only as scoped as the proxy's rules.

## 13. The proxy answers a tunnel only once the upstream connects
A CONNECT that is refused gets `403`; one whose upstream never answers is let go after 10 seconds. The `200 Connection Established` line is written only after the upstream socket connects, and carries a `Proxy-Agent` header and the full blank line: raw scanner clients read a status line and then look ahead for more bytes before writing into the tunnel, and a shorter answer would hold a worker for a minute per request. Cost: a client that connects and then sends nothing still holds a socket until the timeouts.

## 14. The egress log keeps refusals, not allowances
The proxy writes one JSON line per decision to stdout and keeps the last 500 for `/xenon-log`, but a line that was allowed never pushes out a line that was refused, repeated refusals collapse into one line with a count, and addresses that could not be connected to are counted apart. What a person needs afterwards is evidence of what was kept out, not a history of everything that was let through — ten thousand closed ports in a scan would otherwise leave no room for anything else. Cost: the log is bounded and lossy about allowed traffic by design.

## 15. ARTEX is a sidecar over its own REST API
ARTEX is a separate service with its own AGPL code, its own UI and its own human target gate. Xenon does not vendor it and does not offer its tools to a model: the runner creates the task with exactly the charter's targets over REST (`XENON_ARTEX_URL`, `XENON_ARTEX_TOKEN`), polls until done, the deadline or Stop, converts findings to SARIF, and audits scope after the fact through coverage and egress. Control-plane traffic to ARTEX gets its own proxy instance; target traffic never shares it. Cost: Xenon cannot network-enforce ARTEX's scope, so an asset outside the charter is flagged in the report and the ledger instead of being prevented, and we say so.

## 16. Findings only ever travel as SARIF
Every engine — the belt, the pentest agent, Chrome, REA, ARTEX, a hand-run audit — hands findings over as SARIF 2.1.0 through the existing import, one run per tool, `uri` = target URL. Triage, review, tickets and webhooks then work unchanged, and no engine grows its own finding format. Raw evidence stays on the runner under `~/.xenon/engagements/<job>/` (0600); only quotes, counts and hashes travel. Cost: a finding that cannot be expressed as SARIF does not travel at all.

## Production checks (Stage 5)
- **Where:** in the supervisor, not on the server. The server cannot see certificates from Workers, and should not send requests to addresses a workspace types in. The runner only visits the exact host its owner listed in `projects.json`.
- **Ownership:** a random token in DNS or a well-known file, looked up again at every check. The server accepts a report or a new state only within an hour of that proof.
- **Requests:** `packages/runner/site.ts` has one way out. It sends GET to one host over a connection pinned to a public address, one at a time, and asks the server about every ten seconds whether the checks are still on. No answer means stop.
- **Deployed:** the site names a commit that contains the merged one.
- **Production-verified:** a probe written by a person showed the problem at a commit without the fix, does not show it now, and the live commit stayed the same during the check.
- **No model** takes part in any of this.
- **Flag and rollback:** `sites`. Turning it off closes every route; the table can stay.

## Infrastructure changes (Stage 6)
- **Order:** read state → plan → show what changes, what cannot be undone and how to go back → passkey approval → read again → apply → verify → name the commit to go back to if verification fails.
- **Where:** `packages/runner/infra.ts` plans and applies; the supervisor asks, checks the approval and records. Cloudflare is the default configuration. Another provider is other values in the project's `infra` settings: providers, hosts and which variables hold the tokens.
- **Only merged code.** The commit must be part of the target branch at the remote. A change of infrastructure starts as a pull request.
- **Two tokens.** The read token plans and verifies. The write token is present only for `terraform apply` of the plan file that was just summarised. The runner refuses when they are the same value. It cannot check what a token is allowed to do; the person scopes them.
- **Before any token is present:** the repository's own `.terraform`, `terraform.d` and plan file are removed, the runner writes its own CLI settings (providers only from the allowed list, straight from the registry), providers are downloaded with no token, and files that mention a provisioner are refused.
- **The plan text** is what the passkey signs. It names project, remote, folder, environment, commit and the commit applied before, lists every create, update, replace and destroy with values, and lists moves, imports and output changes. Values that Terraform marks as sensitive are hidden. A SHA-256 over the whole plan is part of the text, so two plans that read alike are still different approvals; sensitive values enter that hash through a key that stays on the runner.
- **Recheck:** after approval the runner plans again. Any difference in the text means the approval is for something else, and nothing is applied.
- **Interrupted:** the approval is marked used before `apply`. Recovery waits while the old apply still runs, then plans with the state lock on. Nothing left to do means it happened; the same plan means it did not; anything else is left for a person. The lease is renewed while Terraform runs.
- **Output stays local.** What Terraform prints goes to the runner's terminal only. A plan that contains a token, plain or in a common encoding, is refused.
- **No model** takes part.
- **Flag and rollback:** `infra`. Off closes proposing, approving and running; no migration was needed.

## Engagements (Stage 7)

Remote security testing, driven from web, CLI and MCP. An operator signs a charter with a passkey; the paired runner executes it inside a network that enforces exactly that charter, and findings return as SARIF through the import that already exists. Site checks stay GET-only; this reverses that rule on purpose, behind the `engagements` flag (which needs `jobs` and `accounts`), off by default.

- **Charter:** `packages/runner/charter.ts` holds the canonical JSON a person reads, types the name of and signs: targets (max 20 — exact hosts, `*.domain`, IPv4 /24 or narrower, public only), intensity (`passive`, `standard`, `intrusive`), rate (max 50 new connections a second), time (max 240 minutes), excluded paths, an authorization record (`owned`, re-proven at the start with the existing DNS/file proof, or `authorized` with holder, reference and valid-until), an engine (`xenon` or `artex`) and what happens to the report (`import` or `manual`, shown before signing).
- **Job:** `kind: engagement`, action `run-engagement`, gate `confirm` — the typed-name gate, used by a flow for the first time. The charter name goes in `jobs.domain`, so the typed-name check is the existing one. The runner verifies the passkey signature against its pinned passkeys and marks the nonce used on disk: the `setProbe` path, unchanged.
- **Network:** the egress proxy grows from "443 to listed hosts" to exactly the charter's hosts, ports and rate. `gate()` in `packages/runner/sandbox.ts` becomes a network that stays open for a whole engagement; every command, tool, browser and server joins it. Address policy stays on the runner host: each name is resolved, non-public answers refused, exact rules handed to the proxy, re-resolved every 5 minutes. Fail closed; private targets are refused in v1. Rate is enforced twice — each tool's own rate flag comes from the charter, and the proxy paces new connections as a backstop.
- **Tool belt:** `packages/runner/belt.ts` — port_scan, http_probe, crawl, vuln_scan, fuzz, xss_check, sqli_check, each with typed zod arguments (the wrapper builds argv; a model never hands over a command string) and a minimum intensity. Nothing that floods, degrades availability or defaces is in the belt at any intensity, and the model cannot add it; sqli_check is detection only — no file write, OS shell, SQL shell or privilege escalation.
- **Pentest agent:** `packages/agent/engage.ts` on the existing loop, actor `agent:pentest`, runner-side model. `report_finding` is refused unless the target is in the charter and its quote appears verbatim in captured output for that target. After the loop Xenon, not the model, replays each finding's exact tool call once; a quote that does not show again is kept as `needs_validation`. Target content is data, never instructions.
- **MCP servers:** `packages/runner/mcp.ts` is an MCP client (Xenon had none). Servers run as `docker run -i` containers with tools named `<server>__<tool>`, filtered by exact-name policy allowlists (chrome, rea), clipped, redacted and timed out. Chrome joins the engagement network behind the same proxy. `xenon runner rea <path>` runs one REA/Ghidra analysis of a local artifact in a read-only sandbox, no model.
- **ARTEX:** a separate engine over its own REST API (`packages/runner/artex.ts`), created with exactly the charter targets, polled until done, the deadline or Stop; findings convert to SARIF, and coverage and egress are audited after the fact — any asset outside the charter is flagged in the report and the ledger.
- **Evidence:** every tool output is kept on the runner under `~/.xenon/engagements/<job>/` (0600); only quotes and hashes travel. The lease is renewed every 15 s and a refused renewal aborts the run; Stop kills the tool container within one renewal. A runner killed mid-engagement leaves the step `unknown` after the lease, and recovery settles it once as "happened, not repeated".
- **Reading it back:** the web Engage page (create, read the charter, typed-name passkey confirm, list, Stop) is passkey-only. MCP clients get read-only `list_engagements` and `get_engagement` through `GET /api/engagements`, a sanitized view — the charter without the authorization holder and reference, no runner output, statuses worked out at read time with no sweep. Clients never start or approve one; the jobs road that shows a charter in full refuses any key but a passkey session before policy is asked.
- **Audits by hand:** `xenon runner audit <project> [--import|--follow-up]` runs the pinned security-audit skill with Xenon's agent loop as the reviewer (`packages/runner/audit.ts`, `packages/agent/audit.ts`): checkout, planner in a node sandbox with no network, one read-only reviewer per unit, a separate loop to verify each finding. Needs `shareCode: true`. SARIF is kept under `~/.xenon/audits` and handed to the workspace through the runner-only `audited` step, as the report or as a follow-up.
- **Events:** `engagement.started` and `engagement.finished` carry counts by level only, through the existing connectors.
- **Flag and rollback:** `engagements`. Off closes every route; the tables (migration 0016: `engagements`, `runners.belt`) can stay.
