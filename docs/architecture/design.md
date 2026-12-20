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
