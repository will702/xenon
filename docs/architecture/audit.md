# Audit of the triage tool

State of the code at commit `7aba686`, before any provider work.

## How it works

- **Agent loop.** `packages/agent/loop.ts` calls Gemini `generateContent` in forced tool mode. `analyze` (12 turns, 90 s), `verifyFixes` (12 turns, 75 s) and `ask` (6 turns, 45 s) share it. Without a key, `analyze` and `verifyFixes` run the same tools from fixed local rules.
- **Tools.** `packages/agent/tools.ts` has five read tools. `gate()` refuses any finding whose evidence was not opened. File paths are replaced by aliases before they reach the model.
- **Keys.** One server-wide `GEMINI_API_KEY`.
- **Access.** A random cookie token, stored as a SHA-256 hash, is the workspace. One bearer key per workspace can import, analyze, compare and verify, and can read all state. Only the cookie can decide.
- **Storage.** One JSON document per workspace in D1, changed with compare-and-swap on `version`. SQL triggers append to `history`. The Node server replaces D1, R2 and the rate limiter in `apps/server/bindings.ts`.
- **Ledger.** SHA-256 over previous hash, version, time, event and state digest. The browser recomputes it.
- **Tests.** 29 Vitest tests (one needs jsdom) and one Playwright script. No CI.

## Problems found

| # | Problem | Where | Fixed in |
|---|---|---|---|
| 1 | Secrets typed into a goal or question reach the model; only paths are masked | `agent/index.ts`, `agent/ask.ts` | Stage 1 |
| 2 | Question, owner and action text enters the permanent ledger as typed | `apps/api/index.ts` | Stage 1 |
| 3 | Secret patterns miss AWS key IDs, quoted JSON secrets, PEM blocks and URL passwords | `reports/index.ts` | Stage 1 |
| 4 | A timeout or provider error discards proposals already made | `agent/loop.ts` | Stage 1 |
| 5 | Permissions are separate `if` checks | `apps/api/index.ts` | Stage 1 |
| 6 | `scan` drops results past 200, which can look like fixes in a follow-up | `reports/scans.ts` | Stage 1 |
| 7 | `gemini-2.5-flash`, the default, is deprecated and routed to another model | `agent/loop.ts` | Stage 1 |
| 8 | `history` rows can be changed in SQL, and expiry deletes the ledger | `migrations/` | Stage 2 |
| 9 | Scanners run on the host inside possibly untrusted repositories | `reports/scans.ts` | Stage 3 |

## Conflicts with the brief

| Brief | Finding | Decision |
|---|---|---|
| One loop for every provider | Several current Claude models reject forced tool use with a 400 | Use automatic tool choice with one reminder where forcing is unsupported or undocumented |
| Replace the cookie | The competition demo must work without login | A guest sample workspace stays |
| Saved keys are encrypted at rest | Saving requires a passkey, which arrives in Stage 2 | Stage 1 keys last for the browser session only |
| Check addresses after DNS resolution | Workers `fetch` offers no documented way to pin an address | Node pins the address; Workers checks DNS just before the request. See the threat model |
| Choose the key in Connect | Fixing code through the server would send it the source | The Connect key is for triage. The fix loop uses a key held by the runner |
