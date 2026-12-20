# Tugas tim agent integrations

Kontrak bersama, aturan dan definisi selesai ada di [README.md](README.md). Detail API dicocokkan dengan dokumentasi resmi pada 19 Desember 2026; periksa lagi saat mengerjakan.

| ID | Tugas | Perlu |
|---|---|---|
| A1 | Kontrak connector | – |
| A2 | Temuan dari GitHub | A1, B7 |
| A3 | GitHub Action | B7 |
| A4 | Scanner baru | B7 |
| A5 | Slack, Discord, webhook | A1, B5 |
| A6 | GitHub Issues, Jira, Linear | A1, B6 |
| A7 | GitLab | A1, B7 |
| A8 | MCP, agen dan layanan sungguhan | B2, B4 (sebagian) |

## A1. Kontrak connector

**Sekarang:** satu-satunya layanan luar adalah `packages/runner/github.ts`, khusus pull request.

**Kerjakan**
- `packages/connectors/types.ts` sesuai kontrak, dan satu pemanggil HTTP bersama: batas waktu, batas ukuran jawaban, `redirect: "error"`, penanganan 429, dan pesan galat tanpa isi jawaban.
- Server tiruan untuk tes, dengan gaya seperti `tests/fakes.ts`.
- Satu tes kontrak yang dijalankan untuk setiap connector.

**Selesai bila** connector baru cukup menambah satu berkas dan satu baris pendaftaran, dan tes membuktikan token tidak muncul di pesan galat mana pun.

## A2. Temuan dari GitHub

**Tujuan:** `xenon pull github <owner/repo>` mengambil temuan yang sudah ada di GitHub.

| Sumber | Endpoint | Catatan |
|---|---|---|
| [Code Scanning](https://docs.github.com/en/rest/code-scanning/code-scanning) | `GET /repos/{owner}/{repo}/code-scanning/analyses`, lalu `/analyses/{analysis_id}` | `Accept: application/sarif+json` mengembalikan SARIF 2.1.0 |
| [Dependabot](https://docs.github.com/en/rest/dependabot/alerts) | `GET /repos/{owner}/{repo}/dependabot/alerts` | Bukan SARIF, perlu diubah. Sebagian API ini masih public preview |
| [Secret scanning](https://docs.github.com/en/rest/secret-scanning/secret-scanning) | `GET /repos/{owner}/{repo}/secret-scanning/alerts` | Lokasi ada di endpoint terpisah per alert |

**Kerjakan**
1. Untuk Code Scanning, ambil analisis terbaru per alat dan kategori pada cabang yang dipilih. Mengambil semua analisis akan mencampur hasil lama.
2. Ubah Dependabot dan secret scanning menjadi SARIF dengan fungsi `entry` di `packages/reports/scans.ts`.
3. Pilihan `--import` dan `--follow-up`, sama seperti perintah `scan`. Tanpa keduanya, simpan berkas saja.
4. Token baca dari variabel sendiri, misalnya `XENON_GITHUB_READ_TOKEN`. Jangan memakai `XENON_GIT_TOKEN`, yang bisa push.

**Perhatikan**
- `hide_secret` bawaannya **`false`**, jadi GitHub mengirim nilai rahasianya. Selalu kirim `hide_secret=true`, dan tetap buang kolom `secret` sebelum data dipakai.
- SARIF dari GitHub hanya sebagian dari data yang diunggah. Jangan anggap lengkap saat menilai cakupan laporan lanjutan.
- Fitur yang tidak aktif di repositori harus dilaporkan sebagai "tidak tersedia", bukan "tidak ada temuan".

**Selesai bila**
- Ketiga sumber dari satu repositori masuk sebagai satu laporan, dengan halaman lanjutan ikut terbaca.
- Tes: jawaban tiruan yang berisi rahasia sintetis tidak meninggalkan jejak di berkas, log atau permintaan ke server.

## A3. GitHub Action

**Tujuan:** CI mengirim laporan SARIF ke Xenon.

**Sekarang:** `xenon import` mengganti laporan aktif, sekaligus **menghapus hasil analisis, keputusan dan percakapan yang sedang berjalan** (`apps/api/index.ts`). Menjalankannya di setiap push akan menghapus tinjauan orang. CLI belum bisa mengirim berkas sebagai laporan lanjutan; hanya `scan --follow-up` dan alat MCP `import_report` yang bisa.

**Kerjakan**
1. `xenon import <file> --follow-up`.
2. Composite action dengan masukan `file`, `url`, `key` dan `mode`. Bawaannya `follow-up`. Mode `import` harus dipilih dengan sadar.
3. Ringkasan di job summary: temuan bertahan, tidak terlihat dan baru.
4. Contoh workflow yang memakai kunci klien dari GitHub Secrets.

**Perhatikan**
- Kunci klien hanya bisa impor, analisis dan bandingkan. Jangan menambah haknya demi action ini.
- Pull request dari fork tidak mendapat secrets. Lewati dengan pesan jelas, dan jangan memakai `pull_request_target` untuk mengakalinya.
- Dua CI bersamaan bisa mendapat jawaban 409. Baca versi terbaru lalu coba lagi secara terbatas.

**Selesai bila** workflow contoh berjalan di satu repositori sungguhan dan keputusan yang sudah ada tetap utuh.

## A4. Scanner baru

**Sekarang:** `semgrep`, `trivy` dan `npm-audit` di `packages/reports/scans.ts`. Versi sandbox-nya di `packages/runner/scan.ts`, dengan image dipin digest.

| Scanner | Menambah | Hal yang perlu ditangani |
|---|---|---|
| [Gitleaks](https://github.com/gitleaks/gitleaks) | Rahasia di kode | `gitleaks dir`, `--report-format sarif`, `--redact`. Kode keluar 1 bila ada temuan |
| [OSV-Scanner](https://google.github.io/osv-scanner/output/) | Dependensi banyak bahasa | `scan --format sarif`. Kode 1 berarti ada temuan, 128 berarti tidak ada paket, 127 galat umum |
| [Checkov](https://github.com/bridgecrewio/checkov) | Terraform dan konfigurasi | `--output sarif`, `--skip-download` |

**Kerjakan**
1. Tambahkan ketiganya di kedua berkas. Alat `scan` untuk agen dan MCP mengambil daftarnya dari `scanners`, jadi ikut terbarui.
2. Unduh basis data sebelum kode masuk, lalu jalankan dengan jaringan mati, seperti Trivy.
3. Abaikan konfigurasi pengecualian milik repositori, seperti yang sudah dilakukan untuk `.semgrepignore`.
4. Contoh laporan untuk impor berkas dari CodeQL, [ZAP](https://www.zaproxy.org/docs/desktop/addons/report-generation/report-sarif-json/) dan [Nuclei](https://github.com/projectdiscovery/nuclei) (`-sarif-export`).

**Perhatikan**
- ZAP dan Nuclei hanya sebagai **impor laporan**. Xenon tidak menjalankan pemindai aktif; pemeriksaan situs tetap `GET` saja.
- Temuan ZAP dan Nuclei menunjuk URL, bukan berkas. `parse` memotong query string dari path, jadi pastikan dua temuan berbeda tidak tampak sama.
- Jangan percaya bahwa `--redact` juga membersihkan SARIF. Buktikan dengan tes.

**Selesai bila** setiap scanner punya tes sandbox dengan satu kasus bersih dan satu kasus bermasalah, dan rahasia sintetis tidak muncul di hasil Gitleaks.

## A5. Slack, Discord dan webhook umum

**Kerjakan:** fungsi `message` untuk tiap tujuan. Pengiriman, percobaan ulang dan penyegelan URL adalah bagian B5.

| Tujuan | Format | Hal yang perlu ditangani |
|---|---|---|
| [Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks) | `text`, boleh ditambah `blocks` | Sekitar satu pesan per detik per kanal. Jawaban 429 membawa `Retry-After` |
| [Discord](https://docs.discord.com/developers/resources/webhook) | `content`, paling banyak 2000 karakter | Kirim `allowed_mentions: { "parse": [] }`. Pakai `wait=true` agar kegagalan terlihat |
| Webhook umum | JSON event apa adanya | Ditandatangani di B5 |

**Perhatikan**
- Escape semua teks. Host atau nama yang aneh tidak boleh menjadi mention atau tautan.
- `checkBase` menolak query string, jadi `wait=true` ditambahkan oleh kode saat mengirim, bukan oleh pengguna.
- Pesan hanya mengajak orang membuka Xenon. Jangan membuat tombol setuju di Slack atau Discord, karena persetujuan perlu passkey.

**Selesai bila** kelima event punya contoh pesan yang dites untuk tiap tujuan, dan satu pesan sungguhan terkirim ke Slack dan Discord.

## A6. GitHub Issues, Jira dan Linear

**Kerjakan:** bagian `ticket` (`find` dan `create`) untuk tiap pelacak. Job dan pemulihannya adalah bagian B6.

| Pelacak | Membuat | Hal yang perlu ditangani |
|---|---|---|
| [GitHub Issues](https://docs.github.com/en/rest/issues/issues) | `POST /repos/{owner}/{repo}/issues` | Label dan assignee dibuang diam-diam bila token tidak punya akses push |
| [Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/) | `POST /rest/api/3/issue` | Deskripsi memakai [Atlassian Document Format](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/), bukan Markdown. Kolom wajib berbeda per proyek |
| [Linear](https://linear.app/developers/graphql) | Mutation `issueCreate` di `https://api.linear.app/graphql` | Kunci pribadi dikirim tanpa `Bearer`. Periksa `errors` di isi jawaban, bukan hanya status HTTP |

**Perhatikan**
- Simpan penanda di tempat yang bisa dicari: label di Jira, isi tiket di GitHub dan Linear. Indeks pencarian bisa terlambat, jadi "tidak ditemukan" sesaat setelah gangguan belum membuktikan tiketnya tidak ada.
- Untuk GitHub, baca daftar issue terbaru alih-alih memakai pencarian.
- Isi tiket: tindakan, cara memeriksa, ID temuan dan tautan ke Xenon. Path berkas hanya bila pemilik proyek mengizinkannya, karena pelacak bisa publik.
- Peringatkan bila repositori GitHub tujuan bersifat publik. Temuan yang belum diperbaiki akan terbuka untuk semua orang.

**Selesai bila** tes kontrak lolos untuk ketiganya, dan satu tiket sungguhan terkirim ke setiap pelacak.

## A7. GitLab

**Kerjakan**
1. **Temuan masuk:** ambil laporan SARIF atau laporan keamanan GitLab dari [job artifacts](https://docs.gitlab.com/api/job_artifacts/). Jangan bergantung pada [Vulnerability Findings API](https://docs.gitlab.com/api/vulnerability_findings/): API itu sedang dihentikan dan hanya untuk tier Ultimate.
2. **Merge request:** `GET` dan `POST` ke `/projects/:id/merge_requests` ([dokumentasi](https://docs.gitlab.com/api/merge_requests/)), dengan bentuk yang sama seperti `find` dan `open` di `packages/runner/github.ts`.
3. Supervisor memilih GitHub atau GitLab dari host remote.

**Perhatikan**
- `apps/cli/runner.ts` hanya mengajukan pull request untuk remote `https://github.com/`, dan `apps/web/src/runners.tsx` hanya mengenali tautan GitHub. Keduanya perlu diperluas.
- `land()` mengenali penolakan dari teks `GitHub answered 4`. Ganti dengan tipe galat sebelum menambah penyedia kedua.
- GitLab yang di-host sendiri tetap harus host publik yang ditulis pemilik runner.

**Selesai bila** tes "never opens a second pull request" di `tests/runner.test.ts` juga lolos untuk GitLab.

## A8. MCP, agen dan layanan sungguhan

### MCP untuk situs (perlu B2)

**Sekarang:** server MCP memakai kunci klien, sedangkan `/api/jobs` hanya menerima sesi passkey.

- Bersama tim backend, tambahkan jalur baca situs dan jalur memulai pemeriksaan untuk kunci klien. Jangan membuka `/api/jobs` untuk kunci klien.
- Alat: `list_sites`, `get_site_results`, `check_site`.
- `check_site` hanya menerima host yang sudah ditambahkan di Connect. Beri jeda minimum per host.
- Detail hasil adalah data tidak tepercaya. Pakai peringatan yang sama seperti alat temuan.
- Kunci klien tidak boleh menambah, menghapus atau menyalakan situs.

### Hasil situs sebagai bukti triase (perlu B2)

- Alat baca `site_results` untuk agen triase di `packages/agent/tools.ts`, dengan izinnya di policy.
- Kirim nama cek dan hasilnya saja. Host diganti alias, seperti path berkas.
- Hasil situs tidak membuktikan atau membantah temuan kode. Agen boleh menyebutnya sebagai konteks, dan ID temuan tetap harus diperiksa lewat `evidence`.

### Usulan probe dari agen fix (perlu B4)

- Isian opsional di `submit_fix`: path dan jawaban yang diharapkan.
- Usulan tampil di web sebagai draf. Manusia yang menandatanganinya lewat alur B4.
- Probe harus dijalankan sebelum perbaikan di-deploy. Tanpa itu, *production-verified* tidak bisa tercapai.

### Layanan sungguhan

1. `node tests/providers.live.ts` dengan minimal dua penyedia. **Berbayar**, jadi sepakati anggarannya dulu. Catat model, tanggal, biaya dan kegagalannya.
2. Satu alur penuh di repositori uji: temuan, perbaikan, tes, persetujuan, pull request GitHub sungguhan.
3. Satu situs publik milik tim: bukti kepemilikan, probe sebelum perbaikan, deploy, probe sesudahnya.

**Selesai bila** butir terkait di "Not verified" pada [status.md](../architecture/status.md) diganti dengan tanggal dan hasilnya, termasuk bila hasilnya gagal.
