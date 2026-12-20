# Status and known gaps

As of 18 December 2026, `main` at the merge of pull request #7.

## Progress

| Stage | What it added | Flag | State |
|---|---|---|---|
| 0 | Audit, threat model, design, decision records | none | Done |
| 1 | Policy engine, provider gateway (Anthropic, OpenAI, Gemini, OpenAI-compatible), limits, wider secret cleaning, scan coverage | `providers`, `custom-url` | Merged, deployed |
| 2 | Passkey accounts, job tables with leases, signed single-use approvals, sealed ledger, public checkpoints, standalone verifier | `accounts`, `jobs`, `checkpoints` | Merged, deployed |
| 3 | Runner on the user's machine, Docker sandbox, push after a passkey approval | `jobs` | Merged, deployed |
| 4 | Fix loop: reproduce, patch, test, scan, pull request | `jobs` | Merged, deployed |
| 5 | Production site checks; the states deployed and production-verified | `sites` | Merged, deployed |
| 6 | Terraform changes from merged code, Cloudflare by default | `infra` | Merged, deployed |

**Checks at this commit:** `npm test` 178 passed and 1 skipped (jsdom is optional); `node tests/runner.live.ts` passed; `npm run e2e` passed on the Node server, on local Workers and against the deployed instance.

**Deployed instance:** D1 schema at migration 0010. All seven flags are on. Checkpoints publish nothing yet, because no signing key and no target repository or log are configured.

## Against the brief's "done when"

| Condition | State |
|---|---|
| The same seeded finding goes from import to pull request with two providers and no code changes | Passes with a scripted model through all four adapters. Not run with real models or a real GitHub pull request |
| Killing the Worker or runner mid-run causes no lost or repeated privileged action | Passes in tests for push, pull request and apply, where the result is lost after the action. No real process was killed during a pull request or an apply |
| Every security test passes, with reproducible commands | Yes: `npm test` and `node tests/runner.live.ts`, synthetic fixtures only |
| The standalone verifier detects an edited, removed or reordered ledger event | Yes |
| No key or credential appears in logs, the ledger, the sandbox or model requests | Passes with synthetic keys. Exception by design: the Terraform sandbox holds a cloud token, and whoever controls Docker on that machine can read it while a command runs |

## Not verified

- **Real models.** `tests/providers.live.ts` exists and reports per model, but it was never run: it needs keys and costs money.
- **A real GitHub pull request** opened by the runner. The GitHub calls are tested against a fake.
- **A real public site** and a real answer from api.osv.dev. Site checks are tested against a local fake HTTPS site.
- **A real Cloudflare account,** a remote state backend and provider downloads from the registry. Infrastructure tests use Terraform's built-in resource and local state.
- **Recovery after a killed apply with remote state.** The waiting, the state lock and the lease renewal are written but have no test.
- **Turning `infra` off** is tested for proposing. The same check on approving and running has no test.
- **Package installs from the real npm registry** inside the sandbox.
- **Passkey sign-up on the deployed instance.** The browser test there covers the guest flow only.
- **Any provider other than Cloudflare** for infrastructure. It is configuration only.

## Not built

- **The typed-confirmation gate.** The brief asks for a recent sign-in and a typed name before deleting data, rotating secrets or changing IAM or DNS. The policy table has that gate, but no flow uses it. Through Terraform these changes use the infrastructure gate: a passkey signature over the exact plan, with deletions marked.
- **Merge and deploy by the agent.** A person merges and deploys. Xenon only observes both.
- **Server-side proof of site ownership.** The server takes the runner's word that ownership was proven.
- **Streaming in the screens.** Adapters support it; answers arrive as tool calls.
- **Continuous integration.** Tests run by hand.
- **Checking what a cloud token may do.** The runner only refuses two equal values.
- **Hiding tokens from Docker.** They are kept out of command lines but are visible through `docker inspect` while a command runs.

## Stale elsewhere

- The competition proposal, slides and poster in `docs/competition` still describe a Gemini-only triage agent.
- The legacy `scan` command still runs scanners on the host, not in the sandbox.

Limits that are part of the design, not unfinished work, are in [threat-model.md](threat-model.md) under "Known limits".
