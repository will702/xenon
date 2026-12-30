# Engagements: pengujian keamanan jarak jauh di atas rel runner yang sudah ada

Kontrak bersama, aturan dan definisi selesai ada di [README.md](README.md). Rincian desain ada di [design.md](../architecture/design.md) ("Engagements (Stage 7)") dan [status.md](../architecture/status.md).

Satu cabang `feat/engagements` dari `main`, pull request bertumpuk, masing-masing di-merge bila hijau. Flag `engagements` (butuh `jobs` + `accounts`) mati secara bawaan, jadi demo lomba tidak berubah.

| ID | Tugas | Perlu | Status |
|---|---|---|---|
| E1 | Charter, policy, job (control plane) | – | Selesai (31b0407) |
| E2 | Egress yang menegakkan scope | E1 | Selesai (e29b5d5) |
| E3 | Tool belt dan agen pentest | E2 | Selesai (b16650d) |
| E4 | Klien MCP: Chrome DevTools, REA/Ghidra | E2 | Selesai (796ea6c, afd1874) |
| E5 | Engine ARTEX | E4 | Selesai (2a864a5) |
| E6 | Skill audit kode | – | Selesai (f2d4be2, 3f04fc8) |
| E7 | Server MCP dan dokumentasi | E1 | Selesai |

Aturan yang berlaku untuk semua milestone: sepenuhnya otomatis di dalam scope yang ditandatangani — satu-satunya keputusan manusia adalah charter (nama diketik + passkey). Target milik sendiri dibuktikan ulang di awal dengan bukti DNS/berkas yang sudah ada; target `authorized` membawa catatan bertanda tangan (holder, reference, valid-until). Tidak ada mode yang memuat hulk, LOIC, defacement, atau apa pun yang menurunkan ketersediaan: alat memakai argumen bertipe, bukan string perintah, jadi model tidak bisa menambahkannya. Otonomi dibatasi charter (target, port, laju, waktu, intensitas), ditegakkan proxy egress dan pembungkus alat, bukan prompt.

## E1. Charter, policy, migrasi, API, importReport(), event, bagian Engage, tes

**Yang dibangun**
- `packages/runner/charter.ts` (tanpa import Node, pola `probe.ts`): schema zod charter, `charterText()` kanonik, `readCharter()`. Target maks 20 (host persis via `isHost`, `*.domain`, CIDR IPv4 /24 atau lebih sempit, publik saja); intensitas `passive | standard | intrusive`; `maxRequestsPerSecond` maks 50; `maxMinutes` maks 240; `excludedPaths`; otorisasi `{ basis: "owned" }` atau `{ basis: "authorized", holder, reference, validUntil }`; engine `xenon | artex`; report `import | manual`.
- `packages/policy/index.ts`: aktor `agent:pentest`, `agent:audit`; action akun `engage`, `engagements`, `engagement-progress`; action runner `engagement`, `engaged`; gate `run-engagement: confirm`; peta alat belt → kind; allowlist per server MCP (chrome, rea, artex) dengan nama persis.
- `migrations/0016.sql`: tabel `engagements(space, job PK, name, runner, status, charter, progress, report, created, started, ended)` + kolom `runners.belt`.
- `apps/api/jobs.ts`: `engagementsOn(env)`; `POST engage` (bentuk set-probe: `create()` dengan runner, lalu `prepare()` dengan nol commit); `GET engagements`; `GET engagement-progress` (hanya baca, tanpa sweep). Nama charter masuk `jobs.domain`, jadi pemeriksaan nama diketik yang sudah ada dipakai unchanged.
- `apps/api/runner.ts`: step `engagement` (progress JSON) dan `engaged` (SARIF akhir), keduanya step yang ditahan + approval yang dipakai.
- `apps/api/index.ts`: cabang impor diangkat menjadi `importReport()`, dipakai dispatcher dan `engaged`.
- `packages/connectors/types.ts` + renderer Slack, Discord dan webhook: event `engagement.started` dan `engagement.finished`, hanya memuat jumlah per tingkat.
- `packages/runner/supervisor.ts`: `announce()` melaporkan kapabilitas belt; `once()` mendapat cabang `run-engagement` yang memverifikasi tanda tangan.
- Web: `apps/web/src/engage.tsx` (buat, baca charter, konfirmasi passkey dengan nama diketik, daftar, Stop = cancel).

**Selesai bila** — terpenuhi: kunci klien, tamu dan kunci runner tidak bisa membuat; flag mati menolak; confirm butuh nama diketik; cancel menghentikan; impor mencapai ledger. Tes: `tests/engage.test.ts`, `tests/policy.test.ts`.

## E2. Egress yang menegakkan scope

**Yang dibangun**
- `packages/runner/proxy.ts`: `proxySource` mendapat CONNECT pada port yang diizinkan, penerusan HTTP biasa (alat mengirim `http://` lewat `HTTP_PROXY` tanpa CONNECT), pacing koneksi baru, dan log keputusan JSON (allow dan block) dengan ring buffer terbatas.
- `packages/runner/sandbox.ts`: `gate()` menjadi network yang bisa dipakai ulang dan tetap terbuka selama satu engagement; `run()` memakainya ulang.
- Kebijakan alamat tetap di host runner: setiap nama charter di-resolve, jawaban non-publik ditolak (`checkAddresses`, `resolve` di `packages/providers/address.ts`), aturan nama → IP + port + laju persis diberikan ke proxy, di-resolve ulang setiap 5 menit. Gagal tertutup. Target privat ditolak di v1.
- Laju ditegakkan dua kali: flag laju masing-masing alat berasal dari charter, dan proxy memacu koneksi baru sebagai cadangan.

**Selesai bila** — terpenuhi: host dan port dalam scope diizinkan; host lain, port lain, alamat privat dan redirect lintas host diblokir; batas laju hold; jawaban DNS yang berubah diblokir sampai re-resolve. Tes `tests/egress.test.ts` (digerbang Docker lewat `skipIf(await available())`, dengan seam seperti `Door.to` di `site.ts`).

## E3. Tool belt dan agen pentest (engine native)

**Yang dibangun**
- `packages/runner/belt.ts`: image upstream di-pin by digest; argumen zod bertipe per alat, pembungkus yang membangun argv. Alat: `port_scan`, `http_probe`, `crawl`, `vuln_scan`, `fuzz`, `xss_check`, `sqli_check`, masing-masing dengan intensitas minimum. Template bertag `dos`, `flood` atau `intrusive` dikecualikan sesuai intensitas. `sqli_check` hanya deteksi: tanpa tulis berkas, OS shell, SQL shell atau eskalasi privilege.
- `packages/runner/engage.ts`: sesi (sandbox, network, belt, server MCP). Setiap keluaran alat disimpan sebagai bukti; temuan dan log egress dipersisten ke `~/.xenon/engagements/<job>/` (0600). Lease diperbarui setiap 15 d dan abort bila ditolak.
- `packages/agent/engage.ts`: loop pentest di atas `loop()`, aktor `agent:pentest`, model sisi runner. Alat: belt, `report_finding`, `finish`. `report_finding` ditolak kecuali target ada di charter dan kutipannya muncul verbatim di keluaran yang ditangkap untuk target itu. Setelah loop, Xenon memutar ulang panggilan alat persis setiap temuan satu kali; kutipan yang tidak muncul lagi disimpan sebagai `needs_validation`.
- Keluaran: SARIF lewat `entry()` dan `toSarif()` di `packages/reports/`, satu run per alat, `uri` = URL target. Bukti mentah tetap di runner; hash yang berpindah.
- `apps/cli/runner.ts`: `xenon runner belt` melaporkan Docker, image dan model, dan apa yang kurang.

**Selesai bila** — terpenuhi. Tes: `tests/belt.test.ts` (argv, target dan flag yang ditolak, gerbang intensitas) dan `tests/engage.test.ts` (model terskrip via `tests/fakes.ts`: gerbang bukti, isi SARIF, pemeriksaan ulang replay, abort saat cancel).

## E4. Klien MCP: Chrome DevTools, REA dan Ghidra

**Yang dibangun**
- `packages/runner/mcp.ts`: klien MCP pertama Xenon, memakai `Client` dan `StdioClientTransport` dari `@modelcontextprotocol/sdk`. Server berjalan sebagai kontainer `docker run -i`, tidak pernah di host.
- Alat MCP menjadi alat Xenon bernama `<server>__<tool>`, difilter allowlist policy, dipotong dan disamarkan, dengan timeout per panggilan.
- Konfigurasi runner `~/.xenon/mcp.json` dengan versi di-pin; contoh berkas di repo.
- Image di `docker/`, dibangun lokal oleh pemilik (`xenon runner belt` membangun yang kurang): `chrome.Dockerfile` (node, Chrome for Testing, chrome-devtools-mcp, `--headless --isolated --no-usage-statistics`) dan `rea.Dockerfile` (node, JDK, rilis Ghidra di-pin, rea-agents di-pin).
- Chrome masuk network engagement di belakang proxy, jadi browser berada di bawah penegakan scope yang sama.
- CLI: `xenon runner rea <path> [--json]` menjalankan satu analisis REA atas artefak lokal di sandbox read-only.

**Selesai bila** — terpenuhi. Tes `tests/mcp.test.ts` terhadap fixture server MCP in-process: pemetaan nama, allowlist menolak alat yang tidak terdaftar, pemotongan, timeout, server mati di tengah panggilan.

## E5. Engine ARTEX

**Yang dibangun** — ARTEX dipakai lewat REST API-nya sendiri (keputusan saat membangun: bukan MCP).
- `docker/artex-mcp.Dockerfile` dan `docker/artex.compose.yml` menjalankan ARTEX dan servernya; tidak ada source ARTEX yang di-vendor, kode AGPL-nya tetap di image sendiri.
- `packages/runner/artex.ts`: membuat task dengan persis target charter, polling sampai selesai atau tenggat atau Stop, mengubah temuan ke SARIF, dan mengaudit scope setelah fakta lewat coverage dan egress. Aset di luar charter ditandai di laporan dan ledger.
- Server control-plane mendapat instance proxy sendiri yang hanya mengizinkan host dan port ARTEX. Trafik target tidak pernah berbagi dengannya.
- Batas yang dinyatakan: Xenon tidak bisa menegakkan scope ARTEX di network, dan gate target ARTEX tetap hanya-manusia di UI-nya sendiri.

**Selesai bila** — terpenuhi. Tes `tests/artex.test.ts` dengan fixture MCP: muatan pembuatan, polling, tenggat, cancel, aset di luar scope ditandai. Saat commit: 374 lolos / 1 dilewati dengan Docker, build hijau.

## E6. Skill audit kode

**Yang dibangun**
- `packages/runner/skills.ts`: pemuat kecil yang meng-clone skill pada commit di-pin ke `~/.xenon/skills/<name>`.
- `packages/agent/audit.ts` (f2d4be2): alur review unit milik skill (rencanakan unit, satu reviewer read-only per unit, gabung, lintas-unit, laporan akhir, validasi) dengan loop agen Xenon sebagai reviewer, lewat alat baca `openSession()`. Unit berjalan konkuren dengan kap masing-masing di bawah satu budget. Verifikator sebuah temuan adalah run `loop()` terpisah dari yang menemukannya.
- `packages/runner/audit.ts` (3f04fc8): checkout → `AuditSession`, planner skill di sandbox node tanpa network, SARIF disimpan di `~/.xenon/audits`; `xenon runner audit <project> [--import|--follow-up]`; step runner `audited` (impor atau follow-up lewat `importReport`); policy; tes.
- Butuh `shareCode: true`, seperti `xenon runner fix`. Temuan tiba sebagai SARIF lewat impor yang sudah ada.

**Selesai bila** — terpenuhi. Tes: `tests/audit.test.ts` (orkestrasi dengan model terskrip, keluaran SARIF, penolakan tanpa shareCode) dan `tests/audit-runner.test.ts` (termasuk satu tes dengan skill sungguhan di sandbox sungguhan tanpa network, digerbang Docker + network).

## E7. Server MCP dan dokumentasi

**Yang dibangun**
- `apps/mcp/main.ts`: `list_engagements` dan `get_engagement` read-only lewat `GET /api/engagements` — tampilan yang disanitasi (charter tanpa holder/referensi otorisasi, tanpa keluaran runner, status dihitung saat dibaca tanpa sweep). Klien tidak pernah memulai atau menyetujui; jalur jobs yang menampilkan charter utuh menolak kunci bearer sebelum policy ditanyakan.
- `docs/architecture/design.md`: bagian "Engagements (Stage 7)" dan record keputusan 10–16 (scope ditegakkan proxy egress; server MCP di sandbox; Chrome tanpa sandbox sendiri; balasan tunnel; log egress; ARTEX sebagai sidecar lewat REST; temuan hanya sebagai SARIF).
- `docs/architecture/threat-model.md`: baris baru dan batas yang diketahui (eksploitasi otonom, scope ARTEX yang didelegasikan, target publik saja).
- `docs/architecture/status.md`, `.env.example` (termasuk `XENON_ARTEX_*`), bagian README, `.gitignore` untuk `.zcode`, dan berkas ini.

**Selesai bila** — terpenuhi. Tes: `tests/engage.test.ts` (kunci klien membaca daftar yang disanitasi, tidak bisa memulai/menyetujui/membaca charter utuh; tamu ditolak di kedua jalur; status basi dihitung saat dibaca tanpa menulis), `tests/policy.test.ts` (aktor lain ditolak), `tests/mcp.test.ts` (lima belas alat, dua baru read-only).

## Verifikasi akhir

- [x] `npm run build` (termasuk `tsc --noEmit`)
- [x] `npm test` dengan Docker menyala — 382 lolos, 1 dilewati (tes jsdom opsional)
- [x] `npm run e2e` di server Node lokal (wrangler dev, 16 migrasi diterapkan) — "Browser workflow OK"
- [ ] Satu run sungguhan pasif terhadap situs yang dimiliki pengguna (perlu pengguna menyebutkan namanya)
- [ ] Stop di tengah jalan terhadap run sungguhan: kontainer alat mati dalam satu renewal (15 d) dan job berakhir "called off" (sudah dites di level job dan sesi)
- [ ] SIGKILL runner di tengah engagement sungguhan: step menjadi unknown setelah lease, recovery menyelesaikannya sekali, tidak ada yang berulang (sudah dites di level job dan sesi)

Yang belum dicoba dengan layanan sungguhan ditulis apa adanya di [status.md](../architecture/status.md).
