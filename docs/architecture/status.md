# Status and known gaps

As of 24 December 2026, on the branch `feat/motion-and-connectors`, not yet merged or deployed.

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
| B1 | CI on pull requests and `main`: build and the full suite on Node 24; fails when Docker is missing instead of skipping the sandbox tests | none | On branch, not yet run on GitHub |
| B2 | *Probe now*: a check started from the web goes to the runner that knows the site (`sites.runner`, migration 0011), one open check per site, outside the three-job limit, cancelled by *Stop checks* | `sites` | On branch |
| B3 | Results so far: the runner sends them with its regular `site` call every five seconds, kept in `sites.progress` (migration 0012) only while the proof holds; `GET /api/jobs/site-progress` reads without writing | `sites` | On branch |
| B7 | Real reports: one `normalize()` before `parse` in web, CLI and MCP and on the server; most severe 200 results and 8 runs kept, the rest counted by reason and shown; a run that lost results proves no coverage; keys of reports that already fitted are unchanged. Samples from CodeQL, Trivy, Semgrep and a hand-written ZAP one in `fixtures/samples` | none | On branch |
| A1 | Connector contract in `packages/connectors`: types, event schema that refuses any field outside the contract, one HTTPS caller (timeout, size cap, no redirects, `Retry-After`, errors without address, token or answer), a fake service and one contract test run for every registered connector | none | On branch |
| A2 | `xenon pull github owner/repo`: the newest code scanning analysis per tool and category on the branch, Dependabot and secret scanning alerts (`hide_secret=true`, the value never read) as one report; sources that are off are named unavailable; own read token `XENON_GITHUB_READ_TOKEN` | none | On branch, tested against a fake GitHub |
| A3 | GitHub Action `actions/import`: sends SARIF as a follow-up by default, `import` only on purpose; skips with a note when there is no key (fork pull requests); job summary of still there, not seen and new; the CLI retries after a 409. Example workflow in `docs/examples/xenon.yml` | none | On branch, its script tested against a local server; never run on GitHub |
| A4 | Gitleaks, OSV-Scanner and Checkov, on the host and in the sandbox, pinned by digest; repository ignore files (`.gitleaks.toml`, `.gitleaksignore`, `.checkov.yaml`, `osv-scanner.toml`) are deleted first and `gitleaks:allow` is ignored; OSV downloads its database with only the lockfiles in the box, then scans offline. Imports of ZAP and Nuclei keep findings apart by their URL query; `Cookie` and `Authorization` headers are now redacted | none | On branch; all three passed sandbox runs |
| B5, A5 | Events and webhooks: `hooks` and `outbox` (migration 0013), queued in the same batch as their change; sent after the answer, retried with backoff and `Retry-After` by a 5-minute Cron Trigger (Docker: every minute), given up after 8 tries and shown in Connect; URLs sealed with AES-GCM; plain webhooks signed with HMAC-SHA-256 and an event ID. Messages for Slack (escaped, `verbatim`), Discord (code spans, `allowed_mentions` empty, `wait=true`) and plain webhooks | `webhooks` | On branch; never sent to real Slack or Discord |
| B6, A6 | Send approved tickets: `send-ticket` jobs (automatic, in `changing`), one per ticket and tracker (`exports`, migration 0014), only to trackers in the runner's projects.json, which it announces. The runner looks for a hashed marker first and, after a break, looks again instead of sending twice. GitHub Issues (list, not search; public repositories refused unless allowed), Jira Cloud (ADF, label marker) and Linear (GraphQL, errors read from 200 answers) | `tickets` | On branch; tested against fakes only |
| B4 | Probes from the web: `set-probe` (gate `approve`) with the host, finding and whole probe in the plan and zero commits; the runner checks the passkey signature itself, validates the probe with the same schema, accepts only hosts in its projects.json and keeps it in `site-probes`; projects.json wins for the same finding; at most 20 probes from both | `sites` | On branch |
| B8 | The server checks a DNS proof of ownership itself; a runner process killed with SIGKILL mid pull request leaves one pull request after recovery; turning `infra` off refuses approving, authorizing, reading the approval and finishing | none | On branch; the SIGKILL test during `terraform apply` with remote state was not written |
| A7 | GitLab: merge requests in the shape of `github.ts`, chosen by the remote's host; refusals are a `Refused` error type instead of GitHub's wording; findings from a job artifact (SARIF or GitLab's report, only known fields read) with `xenon pull gitlab`; the never-a-second-pull-request test passes through the GitLab client | none | On branch; tested against a fake GitLab only |
| A8 | MCP `list_sites`, `get_site_results`, `check_site` through client-key routes `GET /api/sites` and `POST /api/check-site` (sites already added only, 10 minutes apart, never adding, removing or switching one on); triage tool `site_results` with aliased hosts, as context only; the fix agent may suggest a probe, kept as a draft (`fixes.probe`, migration 0015) until a person asks and signs it through B4 | none | On branch. Real providers, a real GitHub pull request and a real public site were not run |
| Web | Integrations in Connect: GitHub Issues, Jira and Linear receive tickets straight from the server; GitHub and GitLab findings are pulled by the server and imported by the browser the usual way. Tokens sealed (`integrations`, migration 0016). One ticket per tracker even with two clicks; a lost answer stays pending until Check again. Live probing steps shown in Production sites; Webhooks shown right after signing in; webhook form laid out | `integrations` | On branch; real services not tried |

**Checks at this commit:** `npm test` with Docker 252 passed and 1 skipped; `node tests/runner.live.ts` passed; `npm run e2e` passed on the Node server and on local Workers; the Docker image builds and answers its health check.

**Fixed before release:** the 19 December branch would not have started on Workers (a string exported from the entry module), and every webhook and DNS proof would have failed there (`redirect: "error"`). Node tests could not see either; both now have a test. OSV-Scanner also reported paths inside its sandbox instead of the repository; its sandbox test, never run before, now passes.

**Deployed instance:** D1 schema at migration 0010. All seven flags are on. Checkpoints publish nothing yet, because no signing key and no target repository or log are configured.

## Against the brief's "done when"

| Condition | State |
|---|---|
| The same seeded finding goes from import to pull request with two providers and no code changes | Passes with a scripted model through all four adapters. Not run with real models or a real GitHub pull request |
| Killing the Worker or runner mid-run causes no lost or repeated privileged action | Passes in tests for push, pull request and apply, where the result is lost after the action. A real runner process is killed with SIGKILL while GitHub creates a pull request, and a new one settles it with one pull request (19 December branch). No process was killed during an apply |
| Every security test passes, with reproducible commands | Yes: `npm test` and `node tests/runner.live.ts`, synthetic fixtures only |
| The standalone verifier detects an edited, removed or reordered ledger event | Yes |
| No key or credential appears in logs, the ledger, the sandbox or model requests | Passes with synthetic keys. Exception by design: the Terraform sandbox holds a cloud token, and whoever controls Docker on that machine can read it while a command runs |

## Not verified

- **Large real reports.** The samples are the tools' own small test outputs. A CodeQL or Trivy report from a large public project, several megabytes, was not imported. ZAP's sample is hand-written in the shape of its template, not a real scan.
- **Pulling from real GitHub.** `xenon pull github` was tested only against a fake of the REST API.
- **Real Slack and Discord.** Messages were checked against their documented formats only; none was sent to a real channel.
- **Real trackers.** No ticket was sent to a real GitHub, Jira or Linear.
- **Real GitLab.** Merge requests and artifacts were tested against a fake of the REST API only.
- **Probe now against a real site.** As with every site check: a local fake HTTPS site in tests, and in `tests/runner.live.ts` a real runner that refuses a host missing from its projects.json.

- **Real models.** `tests/providers.live.ts` exists and reports per model, but it was never run: it needs keys and costs money.
- **A real GitHub pull request** opened by the runner. The GitHub calls are tested against a fake.
- **A real public site** and a real answer from api.osv.dev. Site checks are tested against a local fake HTTPS site.
- **A real Cloudflare account,** a remote state backend and provider downloads from the registry. Infrastructure tests use Terraform's built-in resource and local state.
- **Recovery after a killed apply with remote state.** The waiting, the state lock and the lease renewal are written but have no test.
- **Package installs from the real npm registry** inside the sandbox.
- **Passkey sign-up on the deployed instance.** The browser test there covers the guest flow only.
- **Any provider other than Cloudflare** for infrastructure. It is configuration only.

## Not built

- **The typed-confirmation gate.** The brief asks for a recent sign-in and a typed name before deleting data, rotating secrets or changing IAM or DNS. The policy table has that gate, but no flow uses it. Through Terraform these changes use the infrastructure gate: a passkey signature over the exact plan, with deletions marked.
- **Merge and deploy by the agent.** A person merges and deploys. Xenon only observes both.
- **Server-side proof of site ownership by file.** The server checks a DNS proof itself (TXT through DNS over HTTPS), but takes the runner's word for a file proof, since it never opens addresses people type.
- **Streaming in the screens.** Adapters support it; answers arrive as tool calls.
- **Checking what a cloud token may do.** The runner only refuses two equal values.
- **Hiding tokens from Docker.** They are kept out of command lines but are visible through `docker inspect` while a command runs.

## Stale elsewhere

- The competition proposal, slides and poster in `docs/competition` still describe a Gemini-only triage agent.
- The legacy `scan` command still runs scanners on the host, not in the sandbox.

Limits that are part of the design, not unfinished work, are in [threat-model.md](threat-model.md) under "Known limits".
