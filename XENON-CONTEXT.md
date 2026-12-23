# Konteks Proyek Xenon (handoff)

> **Cara pakai:** tempel atau lampirkan file ini di awal chat baru, lalu tulis: "Ini konteks proyek gw, lanjutin dari sini." Isinya ringkasan semua yang sudah dibahas sampai **23 Desember 2026**.
>
> Gaya ngobrol yang dipakai: bahasa Indonesia santai (gw/lu). Jawab langsung ke intinya.

---

## 1. Ringkasan singkat

- **Lomba:** Tech League 2026, kategori **Software Development**.
  - Batas pengumpulan **6 Januari 2027, 23.59 WIB**.
  - Final 17 Januari 2027.
  - PDF maks. 2 MB, dengan 3–6 tangkapan layar di lampiran.
  - Kode dibekukan setelah 6 Januari: jangan merge fitur baru ke versi demo setelah tanggal itu.
- **Produk:** **Xenon** (dulu bernama *CyberKaka*). Repo: `will702/cyberkaka`.
- **Ide inti:** platform untuk **tim pengembang kecil (2–10 orang) tanpa engineer keamanan**. Cara kerjanya:
  1. Mengimpor hasil pemindai keamanan (SARIF).
  2. Agen AI memilah temuan (triase).
  3. Agen AI memperbaiki kode di sandbox.
  4. Xenon membuktikan perbaikan itu dengan tes dan pemindai ulang.
  5. Push dan PR hanya terjadi setelah persetujuan **passkey** dari manusia.
  6. Semuanya tercatat di **ledger tersegel**.
- **Kalimat posisi:** *"Scanner menemukan kandidat celah, Xenon mengubahnya jadi perbaikan yang terbukti."*

## 2. Tim

| Nama | Peran |
|---|---|
| Wilson (Gregorius Willson, GitHub "wilzon") | Agentic AI, kontributor utama repo |
| Josh | Backend, bantu Agentic AI |
| Vincent (VincentLee25) | Product, Frontend, deployment |
| Luis | Project Manager |

---

## 3. Cara kerja Xenon (desain di `main`)

### Komponen
- **Klien:**
  - Web dashboard (React 19, login passkey).
  - CLI `xenon` (impor, analisis, runner).
  - Server MCP (`xenon-mcp`) untuk agen koding seperti Claude Code dan Cursor. Server MCP **tidak bisa menyetujui** apa pun.
- **Server Xenon:** Hono di Cloudflare Workers, atau Node.js lewat Docker/Caddy untuk self-host.
  - Penyimpanan: D1/SQLite untuk state, jobs, dan ledger; R2 untuk salinan laporan.
  - **Policy engine:** tabel izin *default-deny*. Setiap panggilan alat oleh agen diperiksa di sini.
  - **Provider gateway:** Anthropic, OpenAI, Gemini, dan API yang kompatibel dengan OpenAI. Memakai `fetch` tanpa SDK. Menerapkan redaksi data serta batas token dan biaya.
  - **Server tidak pernah memegang kode, token Git, maupun token cloud.**
- **Runner di komputer pengguna:**
  - Runner supervisor memegang token Git dan cloud, dan memeriksa sendiri tanda tangan passkey.
  - Fix Agent bekerja di **sandbox Docker sekali pakai** dengan jaringan dibatasi.
  - Kode dikirim langsung dari komputer pengguna ke penyedia model yang dipilih pengguna.

### Empat agen AI

| Agen | Tempat jalan | Tugas | Batas per run |
|---|---|---|---|
| **Triase** | Server | `project_context` → `inventory` → `evidence` (maks. 20 ID) → `propose` (maks. 3 temuan, dengan OWASP, CWE, dan keyakinan) / `defer` (sisanya, wajib beralasan) → `finish`. Hanya boleh mengusulkan ID yang buktinya sudah dibuka. Path disamarkan jadi `file-01.ts`. | 12 giliran, 90 detik, 80 panggilan alat, 400 ribu token, US$1 |
| **Tanya** | Server | Chat hanya-baca, wajib menyebut ID temuan | |
| **Verifikasi** | Server | Menilai laporan lanjutan: `likely_fixed` / `needs_rescan` / `still_present` / `new_finding` (sifatnya saran) | |
| **Fix Agent** | Runner (sandbox) | Membaca dan mengedit kode, menulis tes, menjalankan tes dan pemindai, `submit_fix` / `false_positive`. **Tidak punya `git_commit`.** | 60 giliran, 45 menit, US$3, 2 juta token, 3 percobaan |

### Gerbang deterministik untuk perbaikan (yang menilai bukan AI)

1. Xenon mengukur *baseline* dulu: apakah suite lulus dan apakah temuan masih dilaporkan pemindai.
2. Agen wajib membaca berkas sebelum mengedit.
3. Fungsi `judge()` memeriksa:
   - `guard.ts`/`weakens()` menolak edit pada konfigurasi pemindai, tes lama, setelan, dan build, serta peredam seperti `nosemgrep`, `eslint-disable`, `test.skip`, dan `process.exit`.
   - Tes baru harus **gagal di kode lama**, dan bukan gara-gara import yang hilang.
   - Seluruh suite harus lulus.
   - Pemindai tidak lagi melaporkan temuan itu, dan tidak ada temuan baru.
4. Kalau lulus, **Xenon** yang membuat commit (status `test-verified`). Kalau gagal, alasannya dikembalikan ke agen, maksimal 3 kali, lalu berhenti.

**Urutan status:** patched → test-verified → proposed → merged → deployed → production-verified.

### Policy dan persetujuan
- **auto:** read, test, scan, edit, commit, check-site.
- **approve (passkey):** push, open-pr, merge, deploy, change-infrastructure.
- **confirm (ketik nama):** delete-data, rotate-secret, change-iam, change-dns. Alurnya **belum dibangun**.

### Fitur pendukung
- **Ledger tersegel:** rantai hash SHA-256 dengan checkpoint. Bisa diverifikasi terpisah dengan `xenon-verify`.
- **Cek situs produksi:** butuh bukti kepemilikan lewat DNS TXT atau file `/.well-known/xenon-site.txt`. Hanya GET, maks. 1 permintaan per detik, tanpa AI.
- **Terraform (Cloudflare):** plan dengan token baca → persetujuan passkey atas plan yang persis → plan ulang → apply dengan token tulis.

### Pemindai
- **Di `main`:** Semgrep, Trivy, npm audit. Bisa mengimpor SARIF dari alat apa pun.
- **Di branch:** tambah Gitleaks, OSV-Scanner, Checkov, plus impor ZAP dan Nuclei (lihat §4).

### Tech stack (versi di `main`)

| Komponen | Library atau layanan | Versi |
|---|---|---|
| Frontend | React, React DOM | 19.3.1 |
| Build | Vite | 8.4.1 |
| Backend | Hono, @hono/node-server | 4.13.24, 2.1.13 |
| Validasi | Zod | 4.6.7 |
| Passkey | @simplewebauthn/browser, @simplewebauthn/server | 14.2.0, 14.2.1 |
| MCP | @modelcontextprotocol/sdk | 1.32.2 |
| Bahasa dan uji | TypeScript, Vitest, Playwright | 5.9.3, 5.1.2, 1.65.2 |
| Runtime | Node.js | 24 ke atas |

Model yang terdaftar (diperiksa 17 Desember 2026):
- Anthropic: claude-opus/sonnet/haiku-5-5, claude-fable-5-2.
- OpenAI: gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna, gpt-6.3-astra.
- Gemini: gemini-3.5-flash-lite, gemini-3.8-flash, gemini-4-hydrogen.

---

## 4. Update repo terbaru (dicek 23 Desember 2026)

### `main` = `34503bb` ("WIP sync 2026-12-20", oleh Gregorius Willson)
- **Tugas lanjutan baru:** `docs/tasks/README.md`, `backend.md`, dan `agent-integrations.md`.
  - **Tujuan:** (1) live probing lewat tombol *Probe now* di web; (2) connector: temuan masuk dari GitHub/GitLab/scanner lain, kabar keluar ke Slack/Discord/webhook, tiket ke GitHub Issues/Jira/Linear; (3) bukti nyata dengan layanan sungguhan.
  - **Aturan penting:** action baru wajib terdaftar di policy; agen dan kunci klien tidak pernah memutuskan; runner tidak percaya pada server; hanya situs milik sendiri; semua data dari luar dianggap tidak tepercaya (divalidasi dengan Zod); fitur baru di balik `XENON_FEATURES` dan mati secara bawaan; tanpa SDK penyedia.
  - Nama action `probe` sudah dipakai untuk "tes koneksi model". Action untuk cek situs bernama `check-site`.
- **Materi lomba** di `docs/competition/`:
  - Sumber HTML untuk poster, proposal, dan presentasi ada di `src/`, dibuild dengan `node docs/competition/src/build.mjs`.
  - Ada video intro (`intro/*.mp4`, versi post dan story).
  - Draf pengungkapan AI sekarang menyebut **Codex dan Claude Code**.
  - Catatan: `proposal.html` di repo **masih versi lama** (Gemini saja, skenario sintetis PasarKita). Proposal yang sedang digarap ada di **Google Doc** (§5), bukan di repo.

### Branch `claude/blissful-rubin-h3oa0h` (belum di-merge ke `main`, terakhir 21 Desember)
Branch ini mengerjakan hampir semua tugas di `docs/tasks`:

| Kode | Isi | Catatan |
|---|---|---|
| B1 | CI untuk PR dan `main` | Belum pernah jalan di GitHub Actions |
| B2, B3 | **Probe now** dari web; hasil muncul bertahap | Diuji dengan situs HTTPS tiruan |
| B4 | Probe per temuan ditulis dari web (`set-probe`, gate passkey) | |
| B5, A5 | Event dan webhook ke Slack, Discord, dan alamat biasa (URL disegel AES-GCM, ditandatangani HMAC) | Belum dikirim ke Slack atau Discord sungguhan |
| B6, A6 | Tiket yang disetujui dikirim ke GitHub Issues, Jira, Linear | Diuji dengan tiruan saja |
| B7 | Impor laporan nyata (`normalize()`); contoh dari CodeQL, Trivy, Semgrep, ZAP | |
| B8 | Server memeriksa bukti DNS sendiri; tes SIGKILL saat membuat PR; `infra` bisa dimatikan | |
| A1 | Kontrak connector `packages/connectors` | |
| A2 | `xenon pull github owner/repo` (code scanning, Dependabot, secret scanning) | Diuji dengan GitHub tiruan |
| A3 | GitHub Action `actions/import` | Belum pernah jalan di GitHub |
| A4 | Gitleaks, OSV-Scanner, Checkov di host dan sandbox | OSV belum teruji |
| A7 | Merge request GitLab dan temuan dari artifact | Diuji dengan tiruan |
| A8 | MCP `list_sites`, `get_site_results`, `check_site`; alat triase `site_results`; Fix Agent boleh **mengusulkan probe** (disimpan sebagai draf sampai manusia menandatangani lewat B4) | |

> Arti "probe" di Xenon: permintaan **GET** ke situs milik sendiri untuk memastikan jawabannya sesuai harapan, sebelum dan sesudah perbaikan di-deploy. Ini **bukan** uji IDOR atau auth yang aktif (lihat §7).

### Branch lain
- `feat/xenon-optical-ui` (Vincent): homepage dan dashboard baru, sistem motion yang aman untuk CSP. Sudah di-sync dengan `main` 34503bb pada 20 Desember, **belum di-merge**.
- `feat/quiet-ui`, `feat/providers`, dan branch tahap lama: sudah masuk `main` atau tidak aktif.

### Tes dan verifikasi (`status.md`)
- `npm test`: **178 lolos, 1 dilewati** dengan Docker. Tanpa Docker: 149 lolos, 30 dilewati.
- **Belum diverifikasi dengan layanan sungguhan:** model sungguhan (berbayar), PR GitHub sungguhan, situs publik sungguhan, akun Cloudflare sungguhan, Slack/Discord/Jira/Linear/GitLab sungguhan, CI di GitHub, laporan besar sungguhan.
- **Belum dibangun:** alur konfirmasi ketik nama, merge dan deploy oleh agen (sengaja, dilakukan manusia), bukti kepemilikan via file di sisi server, streaming di layar, cara menyembunyikan token dari `docker inspect`.
- UI web masih berbahasa Inggris.

---

## 5. Proposal (Google Doc), sumber utama

- **Link:** https://docs.google.com/document/d/1fUg7NiFSCqS4FLuM2KzCKWpO847ZP7TCC1SZZZ_guF8/edit
- Nama file di Drive: "gdgcipbnich". Font Times New Roman, A4. Header tabel berlatar abu-abu.

### Status per bagian

| Bagian | Status |
|---|---|
| Sampul (nama tim, ketua, anggota, institusi) | **Belum diisi**, pakai sampul resmi panitia |
| **B. Latar Belakang** | Selesai. Kasus nyata: Tokopedia 91 juta akun (2020), ransomware di PDNS 2 dengan 282 instansi (2024), Equifax 2017 (patch tidak dipasang). Data: Veracode 252 hari, Verizon DBIR (ransomware 88% di UKM), GitGuardian 23,8 juta secret, Pearce (sekitar 40% kode Copilot rentan), Johnson (false positive), denda UU PDP 2%. Ada tabel Bukti Pendukung dan Batasan Ruang Lingkup (dalam/luar). |
| **C. Solusi** | Selesai. Bentuk produk, 5 fitur (bernomor), tabel kompetitor (Copilot Autofix, Semgrep Assistant, Pixee, DefectDojo, Xenon), dan tabel peran agen vs manusia (9 baris). |
| **D. Rancangan Teknis** | Teks dan tabel selesai: D.3 (11 tools + kolom persetujuan) dan D.4 (tech stack). **Gambar 1–3 BELUM ada di doc** (0 gambar per 23 Desember). |
| E. Rencana Pengerjaan | Sengaja dilewati, diisi tim (pembagian tanggung jawab dan jadwal) |
| **F. Dampak** | Selesai. Metrik uji coba dengan 3–5 tim selama 4 minggu, potensi implementasi, rencana lanjutan. Angka target (misal 60% PR di-merge) adalah sasaran, bukan hasil. |
| G. Kesimpulan | Sengaja dilewati |
| **H. Daftar Pustaka** | Selesai: 21 referensi IEEE, bernomor sesuai urutan kemunculan |
| I. Lampiran | Dilewati. Nomor "Gambar 1–3" di lampiran **bentrok** dengan diagram di D, jadi nanti ganti ke 4 dan seterusnya |

### Daftar referensi (urutan [n] di doc)
1. Google, Temasek, Bain: e-Conomy SEA 2024 (GMV Indonesia US$90 miliar)
2. detikInet: 91 juta akun Tokopedia dijual (Mei 2020)
3. CNN Indonesia: PDNS 2 diserang, 282 korban (Juni 2024)
4. US House Oversight: The Equifax Data Breach (Desember 2018)
5. Veracode: State of Software Security 2025
6. Verizon: 2025 DBIR SMB Snapshot
7. GitGuardian: State of Secrets Sprawl 2025
8. Pearce dkk.: Asleep at the Keyboard (IEEE S&P 2022)
9. Johnson dkk.: Why Don't Developers Use Static Analysis Tools (ICSE 2013)
10. UU No. 27/2022 tentang Pelindungan Data Pribadi
11. GitHub Docs: Copilot Autofix for code scanning
12. Semgrep Pricing
13. DefectDojo AI (Pro)
14. GitHub Blog: Found means fixed (median 28 menit vs 1,5 jam)
15. OASIS SARIF 2.1.0
16. Model Context Protocol Specification
17. OWASP Top 10:2021
18. W3C WebAuthn Level 2
19. Semgrep Assistant overview
20. Pixee triage automation
21. DefectDojo GitHub repo

Semua bertanda "(Accessed: Dec. 18, 2026)".

### Diagram
- Versi **v2** (portrait, lebar 800 px, teks terkecil sekitar 7,5 pt di halaman) ada di Google Drive:
  - Xenon - Diagram Arsitektur v2.png: `1JiFFv6HyiEQHP11mrFuQQwrO7QiWoiWU`, untuk **Gambar 1** di D.1.
  - Xenon - Alur Pengguna v2.png: `1R-DDo1Hwn556PvE0U7PyjnlT8f8So7Ub`, untuk **Gambar 2** di D.2.
  - Xenon - Alur Agen v2.png: `1BntkmOPoa1JYiKZFJDR1vZ_BD_dnHtNG`, untuk **Gambar 3** di D.2.
- Cara memasukkan: taruh kursor di paragraf kosong di atas caption "Gambar n. …", lalu Insert → Image → Drive. Lebar sekitar 396 pt (Gambar 3 sekitar 380 pt supaya muat satu halaman).
- Agar Claude bisa menyisipkan sendiri lewat API: file gambarnya (bukan doc-nya) harus di-share "Anyone with the link", lalu URL `https://drive.google.com/uc?export=download&id=<ID>`. Setelah masuk, akses boleh dikembalikan ke Restricted.
- Versi lama (tanpa v2) boleh dihapus. File "Xenon - Alur Agen.png" yang lama masih terbuka publik.
- Sumber HTML diagram ada di scratchpad sesi lama dan **tidak permanen**. Kalau perlu digambar ulang, minta Claude membuat ulang dari deskripsi di §3.

### Preferensi penulisan proposal
- Gaya sitasi **IEEE**, sumber **nyata**, **tanpa contoh kasus sintetis** (user tidak suka PasarKita).
- Tech stack dan spesifikasi cukup dalam bentuk **tabel**.
- Arsitektur dan alur wajib punya **visualisasi yang terbaca** (jangan terlalu kecil).
- Jangan menulis klaim negatif soal kompetitor yang tidak bisa diverifikasi.

---

## 6. Kompetitor (riset awal)

| Produk | Inti | Catatan |
|---|---|---|
| GitHub Copilot Autofix | Usulan perbaikan untuk peringatan CodeQL di PR | Repo privat butuh lisensi Code Security; perbaikan untuk alat pihak ketiga tidak dijamin |
| Semgrep Assistant | Triase dan perbaikan dengan AI untuk temuan Semgrep | Terikat Semgrep; gratis 60 kredit AI, berbayar sekitar US$30 per kontributor per bulan |
| Pixee | Terima SARIF dari banyak scanner, triase, PR perbaikan | Klaim vendor: false positive turun 95%, merge rate 76% |
| DefectDojo | Open source, manajemen temuan | Triase AI hanya di versi Pro; tidak memperbaiki kode |
| Lainnya | Corgea, Metis, dll. | |

**Pembeda Xenon:**
1. Perbaikan dinilai oleh **gerbang deterministik**, bukan oleh AI.
2. Agen **tidak pernah memegang kunci**; aksi berisiko butuh passkey.
3. **Tidak terikat** pada satu scanner maupun satu penyedia model; bisa di-host sendiri; cocok untuk tim kecil.

---

## 7. Diskusi terakhir: scanner, IDOR, dan rencana Access Agent

### Apa itu scanner
Program otomatis yang mencari *pola* celah, seperti spell-checker.

| Jenis | Yang diperiksa | Alat |
|---|---|---|
| SAST | Kode sumber, tanpa dijalankan | Semgrep, CodeQL |
| SCA | Library rentan (CVE) | npm audit, Trivy, OSV-Scanner |
| Secret | Kunci atau password di kode | Trivy, Gitleaks |
| Config/IaC | Docker, Terraform | Trivy, Checkov |
| DAST | Aplikasi yang sedang jalan | OWASP ZAP, Nuclei |

**Kelemahan scanner:** banyak false positive, tidak paham logika aplikasi, dan hanya melapor tanpa memperbaiki.

### "Pencari celah aktif belum ada"
- Sekarang input Xenon **sepenuhnya dari scanner**. Celah yang tidak ditangkap scanner tidak akan pernah masuk ke Xenon.
- Yang belum ada adalah agen yang (1) membuat **peta endpoint** dari kode, (2) **mengecek auth** per endpoint, dan (3) **mengecek IDOR**.

### IDOR
*Insecure Direct Object Reference.* Data diberikan berdasarkan ID yang diminta tanpa mengecek siapa pemiliknya. Contoh: `/api/orders/1001` diganti jadi `/api/orders/1002` dan pesanan orang lain ikut terlihat.

- Penyebab: kode hanya mengecek "sudah login?", bukan "ini punya dia?".
- Perbaikan: tambahkan syarat pemilik di query, misalnya `userId: req.user.id`.
- Termasuk kategori **Broken Access Control**, peringkat 1 di OWASP Top 10.
- Scanner sulit menangkapnya karena kode yang rentan terlihat normal.

### Apakah bundel scanner kita kurang lengkap?
- Untuk celah yang bisa dideteksi pola (kode, dependensi, secret, konfigurasi), bundelnya **sudah standar**. Branch terbaru menambah Gitleaks, OSV-Scanner, dan Checkov.
- Kekurangan nyata:
  - Semgrep versi gratis menganalisis per file, bukan lintas file. Solusi murah: impor SARIF dari CodeQL.
  - Belum ada DAST. Cek situs kita sengaja hanya GET.
- Celah kontrol akses dan logika bisnis tidak tertangkap scanner **mana pun**.
- **Framing untuk juri:** "Xenon tidak bersaing di deteksi. Xenon menerima SARIF dari pemindai apa pun dan mengerjakan bagian yang tidak dikerjakan pemindai: memilah, memperbaiki, membuktikan. Celah akses seperti IDOR adalah rencana berikutnya lewat agen tes otorisasi."

### Kalau ditambah agen pemeta endpoint + auth + IDOR, apakah jadi lengkap?
**Jauh lebih lengkap, tapi jangan pernah diklaim "lengkap".** Yang masih belum tertutup:
- logika bisnis lain (kupon dipakai berkali-kali, harga diubah dari request)
- race condition
- brute force dan rate limit
- konfigurasi runtime atau cloud di server live
- paket berbahaya yang belum punya CVE

Kalimat aman: *"mencakup celah kode, dependensi, secret, konfigurasi, dan kontrol akses; logika bisnis lain di luar cakupan."*

### Keputusan arsitektur yang direkomendasikan: dua agen terpisah
- **Access Agent** (baru, pencari):
  - Membaca kode dan membuat peta endpoint, peran user, dan model data.
  - Menulis **tes otorisasi** di sandbox, misalnya "login sebagai user A, ambil data user B, harus ditolak".
  - Tes yang gagal dijadikan **temuan** (SARIF + tes sebagai bukti).
  - **Tidak boleh** mengedit kode aplikasi.
  - **Tidak** menyerang situs live.
- **Fix Agent** (sudah ada, perbaikan): memperbaiki sampai tes dari Access Agent lulus. **Tes itu tidak boleh diubah**; guard Xenon sudah menolak edit pada tes lama.

**Alasan dipisah:**
1. Yang mencari bukan yang memperbaiki, sehingga tidak ada tes yang dibuat sekadar gampang lulus.
2. Hak aksesnya berbeda (prinsip hak seminimal mungkin).
3. Konteks yang dibutuhkan berbeda: pencari butuh gambaran seluruh aplikasi, perbaikan fokus ke satu celah.
4. Langsung masuk ke alur yang sudah ada.

**Tidak perlu** agen ketiga khusus untuk mengecek hasil perbaikan, karena peran itu sudah dipegang gerbang deterministik Xenon.

**Risiko:** tes dari Access Agent bisa salah, misalnya endpoint yang memang sengaja publik. Karena itu temuannya tetap lewat Triase dan keputusan manusia dulu.

**Alur:**
```
Scanner ─────────────┐
                     ├─► Triase ─► Manusia ─► Fix Agent ─► Gerbang Xenon ─► passkey ─► PR
Access Agent ────────┘
(peta endpoint → tes otorisasi → tes gagal = temuan)
```

**Status:** baru ide. Belum ada di repo maupun di Google Doc. Opsi berikutnya: tambahkan ke "Rencana Setelah Kompetisi" (bagian F), atau ke Batasan Ruang Lingkup kalau sempat dibangun sebelum 6 Januari.

### Konteks lama (WhatsApp dari wilzon)
- Live probing belum dibangun, dan Anthropic menolak permintaan untuk itu.
- Urutan yang disarankan: bangun auth dulu, lalu lapisan orkestrasi.
- Setiap agen diberi "komputer" sendiri. Ini yang sekarang menjadi runner + sandbox Docker sekali pakai per tugas: isinya checkout repo yang diperbaiki, toolchain, tes, dan pemindai, tanpa token.
- Live probing versi aman (GET ke situs milik sendiri) sekarang sudah dikerjakan di branch `claude/blissful-rubin-h3oa0h` (B2–B4).

---

## 8. Daftar pekerjaan yang masih terbuka

**Proposal (Google Doc):**
- [ ] Sisipkan Gambar 1–3 (file v2 di Drive).
- [ ] Isi sampul resmi dan identitas tim.
- [ ] Isi E (tanggung jawab tiap anggota dan jadwal), G, dan I (3–6 tangkapan layar, potongan kode).
- [ ] Ubah nomor gambar di Lampiran menjadi 4 dan seterusnya.
- [ ] Tambahkan data lapangan nyata (wawancara berizin) di Bukti Pendukung, kalau ada.
- [ ] Sesuaikan D.3/D.4 kalau branch `claude/blissful-rubin-h3oa0h` di-merge: tambah Gitleaks/OSV/Checkov, connector, webhook, tiket, Probe now.
- [ ] Opsional: masukkan Access Agent ke bagian F.
- [ ] Pengungkapan penggunaan AI (panduan hal. 12/20): sebutkan Codex, Claude Code, dan AI yang dipakai menyusun proposal.

**Repo:**
- [ ] Review dan merge branch `claude/blissful-rubin-h3oa0h` dan `feat/xenon-optical-ui` sebelum 6 Januari.
- [ ] Verifikasi dengan layanan sungguhan: model (berbayar, sepakati anggaran), PR GitHub sungguhan, situs publik milik tim.
- [ ] Perbarui `docs/competition/src/proposal.html` supaya sama dengan Google Doc, atau putuskan mana yang jadi sumber resmi.

---

## 9. Glosarium singkat
- **SARIF:** format laporan standar hasil scanner (OASIS 2.1.0).
- **Triase:** memilah temuan mana yang nyata dan perlu dikerjakan.
- **Passkey/WebAuthn:** login dan persetujuan dengan sidik jari atau kunci perangkat, tanpa password.
- **Ledger tersegel:** catatan berantai hash; kalau satu entri diubah, rantainya ketahuan rusak.
- **Runner:** program Xenon di komputer pengguna yang memegang token dan menjalankan sandbox.
- **Sandbox:** container Docker sekali pakai tempat agen bekerja.
- **Probe (situs):** permintaan GET ke situs milik sendiri untuk mengecek jawaban sebelum dan sesudah deploy.
- **IDOR / Broken Access Control:** celah akses data milik orang lain lewat ID.
- **MCP:** protokol supaya agen koding (Claude Code, Cursor) bisa memakai Xenon sebagai alat.
