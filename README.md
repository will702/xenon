<p align="center"><img src="docs/branding/screenshots/landing.png" alt="Xenon" width="100%"></p>

<h1 align="center">Xenon</h1>

<p align="center">
  <b>Pendamping tinjauan keamanan rilis untuk tim pengembang kecil.</b><br>
  Laporan SARIF masuk, prioritas berbasis bukti keluar, manusia yang memutuskan.
</p>

<p align="center">
  <img alt="TypeScript 5.9" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB">
  <img alt="Hono" src="https://img.shields.io/badge/Hono-4-E36002?logo=hono&logoColor=white">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20D1%20%C2%B7%20R2-F38020?logo=cloudflare&logoColor=white">
  <img alt="Model: Anthropic, OpenAI, Gemini" src="https://img.shields.io/badge/Model-Anthropic%20%C2%B7%20OpenAI%20%C2%B7%20Gemini-8E75B2">
  <img alt="Terraform" src="https://img.shields.io/badge/Terraform-sandbox-7B42BC?logo=terraform&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-stdio-4547C4">
</p>

<p align="center">
  <a href="#fitur">Fitur</a> ·
  <a href="#arsitektur">Arsitektur</a> ·
  <a href="#menjalankan-demo">Demo</a> ·
  <a href="#server-sendiri-dengan-docker">Docker</a> ·
  <a href="#cli-dan-mcp">CLI & MCP</a> ·
  <a href="#pengujian-dan-penerapan">Pengujian</a> ·
  <a href="#status-dan-celah-yang-diketahui">Status</a>
</p>

## Fitur

| | Fitur | Penjelasan |
|---|---|---|
| 📥 | **Impor SARIF 2.1.0** | Entri berulang dikelompokkan. Contoh sintetis: 24 entri menjadi 6 temuan. |
| 🤖 | **Agen prioritas** | Model pilihan Anda memanggil alat dan mengusulkan paling banyak 3 prioritas. |
| 🔎 | **Jejak bukti** | Setiap temuan menautkan referensi `runs[i].results[j]`. |
| ✅ | **Persetujuan manusia** | Tiket hanya lahir dari persetujuan di web. |
| 🔁 | **Perbandingan rilis** | Menandai temuan bertahan, tidak terlihat dan baru, serta apakah pemindaian lanjutan memang memeriksanya. |
| 🔌 | **Tiga antarmuka** | Web, CLI dan server MCP memakai API yang sama. |
| 🔑 | **Akun passkey dan catatan tersegel** | Persetujuan ditandatangani passkey atas rencana persis; catatan bisa diperiksa dengan verifier mandiri. |
| 🛠️ | **Runner dan perbaikan** | Di komputer Anda: kode berjalan di sandbox Docker, Xenon sendiri yang menjalankan tes dan pemindai, lalu membuka pull request. |
| 🌐 | **Pemeriksaan situs produksi** | Hanya `GET` ke situs yang terbukti milik Anda; mengikuti perbaikan sampai terlihat di produksi. |
| 🏗️ | **Perubahan infrastruktur** | Terraform dari kode yang sudah di-merge, bawaannya Cloudflare, setelah persetujuan atas rencana persis. |
| 🎯 | **Engagement** | Pengujian keamanan jarak jauh di komputer Anda: charter yang Anda tanda tangani dengan passkey, scope ditegakkan network, temuan kembali sebagai SARIF. |

Lima baris terakhir adalah fitur opsional di balik `XENON_FEATURES`.

## Status dan celah yang diketahui

Keenam tahap pengembangan sudah di-merge ke `main`. Tahap 7 (engagement) ada di cabang `feat/engagements`, belum di-merge, dengan flag yang mati secara bawaan. Rincian lengkap ada di [docs/architecture/status.md](docs/architecture/status.md), dan pembagian tugas lanjutan di [docs/tasks](docs/tasks/README.md). Ringkasnya:

**Belum diverifikasi dengan layanan sungguhan:**
- Model sungguhan dari dua penyedia (perlu kunci API, berbayar). Yang lolos adalah model tiruan lewat keempat adapter.
- Pull request GitHub sungguhan lewat runner, situs publik sungguhan, dan akun Cloudflare sungguhan dengan state jarak jauh.
- Mematikan proses runner di tengah `terraform apply` dengan state jarak jauh. Di tengah pull request sudah diuji dengan `SIGKILL`.
- Webhook ke Slack atau Discord sungguhan, dan tiket ke GitHub, Jira atau Linear sungguhan.
- Pendaftaran passkey di server yang sudah di-deploy.

**Belum dibuat:**
- Gerbang ketik-nama untuk hapus data, rotasi rahasia, IAM dan DNS. Lewat Terraform, semua itu memakai persetujuan passkey atas rencana persis.
- Merge dan deploy oleh agen: manusia yang melakukannya, Xenon hanya mengamati.
- Checkpoint publik perlu kunci dan repositori tujuan; tanpa itu tidak ada yang diterbitkan.

**Batas yang disengaja** (kontainer bukan mesin virtual, deteksi rahasia berbasis pola, kode Terraform yang di-merge bisa membaca token) ada di [threat-model.md](docs/architecture/threat-model.md).

## Arsitektur

```mermaid
flowchart LR
  subgraph Klien
    W["Web (React)"]
    C["CLI"]
    M["Server MCP (stdio)"]
  end
  subgraph CF["Cloudflare"]
    A["Worker: API Hono"]
    D[("D1: keadaan dan riwayat")]
    R[("R2: salinan laporan")]
  end
  G["Penyedia model: Anthropic, OpenAI, Gemini atau yang kompatibel"]
  subgraph PC["Komputer Anda (opsional)"]
    S["Runner: supervisor, memegang kredensial"]
    X["Sandbox Docker: tanpa root, jaringan mati atau daftar host"]
  end
  H["Git remote dan GitHub"]
  P["Situs produksi"]
  T["Cloudflare atau cloud lain"]
  W -- "kuki HttpOnly, passkey" --> A
  C -- "kunci Bearer" --> A
  M -- "kunci Bearer" --> A
  A <--> D
  A --> R
  A <-- "triase: metadata terbatas" --> G
  S -- "kunci runner: ambil pekerjaan, periksa tanda tangan passkey" --> A
  S -- "tes, pemindai, Terraform" --> X
  S <-- "perbaikan: kode, bila diizinkan" --> G
  S -- "push dan pull request, setelah disetujui" --> H
  S -- "GET saja, setelah bukti kepemilikan" --> P
  X -- "plan: token baca. apply: token ubah" --> T
```

Server tidak pernah memegang token Git, token cloud atau berkas kode. Runner memeriksa sendiri setiap tanda tangan passkey dan tidak mempercayai server untuk itu.

### Alur keputusan

```mermaid
sequenceDiagram
  actor U as Pengembang
  participant A as API
  participant G as Model
  participant D as D1
  U->>A: Impor SARIF
  A->>A: Validasi, samarkan, kelompokkan
  A->>D: Simpan temuan
  U->>A: Jalankan analisis
  loop Maksimal 12 putaran
    A->>G: Hasil alat dan metadata
    G-->>A: project_context, inventory, evidence, propose
  end
  A->>A: Tolak ID yang belum diperiksa
  A->>D: Simpan usulan
  U->>A: Setujui atau tolak (web saja)
  A->>D: Tiket dan riwayat, terikat versi
```

### Dari temuan sampai produksi

Bagian ini opsional dan berjalan di runner. Model hanya mengusulkan; Xenon yang menjalankan tes dan pemindai, dan manusia yang menyetujui serta me-merge.

```mermaid
sequenceDiagram
  actor U as Pengembang
  participant A as API
  participant S as Runner
  participant X as Sandbox
  participant G as Model
  participant H as GitHub
  participant P as Situs produksi
  U->>S: runner fix proyek XE-101
  loop Maksimal 3 percobaan
    S->>G: Kode dan hasil alat
    G-->>S: Usulan perubahan dan tes baru
    S->>X: Tes baru harus gagal di kode lama, lalu seluruh tes dan pemindai
  end
  S->>A: Rencana push: commit dan daftar berkas
  U->>A: Setujui dengan passkey
  S->>A: Ambil persetujuan
  S->>S: Periksa tanda tangan, baca ulang remote, tandai terpakai
  S->>H: Push cabang xenon/* dan buka pull request
  U->>H: Tinjau dan merge
  S->>P: GET berkas rilis dan probe temuan
  S->>A: merged, deployed, production-verified
```

```mermaid
stateDiagram-v2
  direction LR
  [*] --> patched
  patched --> test_verified: tes baru gagal di kode lama, semua tes lolos, pemindai bersih
  test_verified --> proposed: pull request terbuka
  proposed --> merged: manusia me-merge
  merged --> deployed: situs menyebut commit yang memuat perbaikan
  deployed --> production_verified: probe pernah menunjukkan masalahnya, sekarang tidak
```

### Perubahan infrastruktur

```mermaid
sequenceDiagram
  actor U as Pengembang
  participant A as API
  participant S as Runner
  participant X as Sandbox Terraform
  participant T as Cloud
  U->>S: runner infra proyek
  S->>S: Commit harus sudah di-merge
  S->>X: init tanpa token, tolak provider asing dan provisioner
  X->>T: plan dengan token baca
  S->>A: Rencana: perubahan, yang tidak bisa dibatalkan, cara kembali
  U->>A: Setujui dengan passkey
  S->>S: Periksa tanda tangan
  X->>T: plan ulang dengan token baca
  S->>S: Teks harus sama persis, tandai terpakai
  X->>T: apply dengan token ubah
  X->>T: plan lagi dengan token baca: harus kosong
  S->>A: Hasil, atau commit untuk kembali
```

## Menjalankan demo

Gunakan Node.js 24.12+ atau 26, npm dan Wrangler 4 (diuji dengan 4.151.1 untuk pengemasan). Jalankan dari akar repositori.

```sh
npm install -g wrangler@4.151.1
npm ci
npm run dev
```

Buka http://127.0.0.1:8787. Peramban menerima ruang PasarKita tersendiri melalui kuki HttpOnly selama 30 hari. Tidak perlu akun atau kata sandi. Bila fitur akun aktif, ruang tamu bisa disimpan dengan passkey. Gunakan profil baru untuk memulai ruang terpisah. Perubahan antarmuka memerlukan pembangunan ulang.

Antarmuka web berbahasa Inggris.

1. Buka **Open workspace**. 24 entri dikelompokkan menjadi 6 temuan. Buka salah satu baris untuk melihat referensi sumber.
2. Di **Review**, pilih **Run analysis**. Buka rincian langkah untuk memeriksa pemanggilan alat.
3. Edit tindakan dan kriteria. Setujui dua usulan dan tolak satu. Periksa dua tiket terbuka di **Tickets**.
4. Di **Compare**, pilih **Use sample follow-up**, lalu **Check fixes**. Dua temuan tidak muncul lagi, empat tetap terlihat dan satu baru muncul. Konfirmasi penyelesaian hanya setelah memeriksa ulang bukti.
5. Di **Ledger**, lihat hasil verifikasi catatan dan simpan tanda terima.
6. Impor contoh awal untuk memulai tinjauan berikutnya. Tiket dan catatan lama tetap tersimpan.

## Server sendiri dengan Docker

Selain Cloudflare, Xenon bisa jalan sebagai server Node.js biasa di VPS. `apps/server/main.ts` memakai API yang sama dengan Worker. Penggantinya: D1 menjadi SQLite (`node:sqlite`), R2 menjadi folder berkas, dan rate limit disimpan di memori. Semua data ada di volume `/data`.

```sh
cp .env.example .env    # isi GEMINI_API_KEY bila ingin mode AI
docker compose up -d --build
```

Buka http://127.0.0.1:8787. Port hanya terbuka di localhost. Untuk HTTPS dengan sertifikat otomatis, arahkan DNS domain ke server, buka port 80 dan 443, lalu jalankan profil Caddy.

```sh
DOMAIN=xenon.contoh.id docker compose --profile https up -d --build
```

| Variabel | Bawaan | Fungsi |
|---|---|---|
| `PORT`, `HOST` | `8787`, `0.0.0.0` di image | Alamat server |
| `DATA_DIR` | `/data` di image | Basis data SQLite dan salinan laporan |
| `TRUST_PROXY` | `1` di compose | Baca `X-Forwarded-For/Proto` dari reverse proxy. Matikan bila port dibuka langsung ke internet |
| `RATE_LIMIT`, `RATE_PERIOD` | `30`, `60` | Batas POST per IP per periode (detik) |
| `RUNNER_RATE_LIMIT` | `300` | Batas terpisah untuk `/api/runner/*`, karena runner menghubungi server setiap beberapa detik dari IP yang biasanya sama dengan peramban pemiliknya. Di Cloudflare: binding `RUNNER_LIMIT` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | kosong | Satu kunci Gemini untuk seluruh server |
| `XENON_FEATURES` | kosong | `providers` mengizinkan kunci model milik pengguna, `custom-url` menambah alamat kompatibel OpenAI, `accounts` mengaktifkan passkey, `checkpoints` menerbitkan catatan, `jobs` mengizinkan runner dan persetujuan push (perlu `accounts`), `sites` mengizinkan pemeriksaan situs produksi (perlu `jobs`), `infra` mengizinkan perubahan infrastruktur lewat Terraform (perlu `jobs`), `webhooks` mengirim kabar ke Slack, Discord atau alamat sendiri (perlu `accounts` dan `XENON_SECRET`), `tickets` mengirim tiket yang disetujui ke pelacak lewat runner (perlu `jobs`), `integrations` menghubungkan pelacak dan sumber temuan langsung di web, dengan token disimpan tersegel di server (perlu `accounts` dan `XENON_SECRET`) |
| `XENON_SECRET` | kosong | Mengenkripsi kunci pengguna di kuki, minimal 32 karakter. Tanpa ini `providers` tetap mati. Menggantinya membuat kunci tersimpan tidak bisa dibuka lagi |
| `XENON_ORIGIN` | kosong, atau `https://DOMAIN` | Alamat persis situs, wajib untuk `accounts` dan semua fitur di atasnya. Bila kosong dan `DOMAIN` diisi, server memakai `https://DOMAIN`. Server memberi peringatan saat mulai bila `accounts` aktif tanpa alamat ini. Di komputer sendiri pakai `http://localhost:8787`, bukan `127.0.0.1` |

Migrasi di `migrations/` diterapkan otomatis saat server mulai. Ruang kedaluwarsa dibersihkan setiap jam. Di Cloudflare, pembersihan berjalan lewat Cron Trigger harian. `GET /api/health` dipakai untuk healthcheck. Tanpa Docker, jalankan `npm run build` lalu `npm start` (Node.js 24). Cadangkan volume dengan `docker compose cp xenon:/data ./cadangan`. Bila Docker Hub membatasi unduhan, ganti base image lewat `--build-arg NODE_IMAGE=<mirror>/node:24-slim`.

## Mesin analisis

Tanpa kunci, demo menggunakan aturan deterministik yang ditandai di layar. Untuk penilaian agen AI, isi berkas lokal `.dev.vars` yang diabaikan Git dengan `GEMINI_API_KEY` dan opsional `GEMINI_MODEL` (bawaan `gemini-3.5-flash-lite`) serta `GEMINI_THINKING` (anggaran token penalaran; tanpa ini memakai bawaan model). Pilih model yang tersedia di akun dan mendukung pemanggilan fungsi. Mulai ulang Wrangler. Uji dengan kunci valid sebelum merekam.

Dengan `XENON_FEATURES=providers` dan `XENON_SECRET`, setiap pengguna dapat memilih Anthropic, OpenAI atau Gemini beserta model dan kuncinya di **Connect**. Kunci dienkripsi di kuki HttpOnly yang berakhir bersama sesi peramban, terikat pada satu ruang, penyedia dan alamat, dan tidak disimpan di server kecuali Anda memilih menyimpannya di akun. Server tetap melihat kunci saat agen berjalan. CLI dan MCP hanya bisa memakai kunci yang disimpan. Jika model pilihan tidak bisa dipakai, analisis diblokir dengan alasannya dan tidak diganti diam-diam. Model di luar daftar `packages/providers/models.ts` harus lulus **Test connection** lebih dulu. `custom-url` menambah alamat HTTPS publik yang kompatibel dengan OpenAI. Di Docker, koneksi dikunci ke alamat IP yang sudah diperiksa. Di Workers, pemeriksaan DNS terjadi sebelum koneksi, sehingga masih ada celah kecil bila jawaban DNS berubah di antaranya.

Setiap proses dibatasi 16 permintaan jaringan, 80 pemanggilan alat, 400.000 token dan $1, dengan satu proses per ruang. Balasan terakhir bisa sedikit melewati batas token atau biaya. Bila harga model tidak diketahui, hanya token yang ditampilkan.

Agen memanggil alat bertahap: konteks proyek, inventaris temuan, bukti untuk temuan yang dipilih, keputusan manusia sebelumnya, lalu usulan dan catatan penundaan. Tujuan analisis bisa dipilih atau ditulis bebas hingga 300 karakter; batas usulan diatur 3–20. Setiap usulan berisi penanggung jawab, tindakan, kriteria penerimaan, alasan prioritas, serta perkiraan kategori OWASP, CWE dari daftar tetap dan tingkat keyakinan. Temuan yang tidak diusulkan dicatat sebagai ditunda beserta alasannya; catatan ini bukan keputusan.

Model menerima ID, tingkat, aturan dan judul yang telah disamarkan untuk seluruh temuan, serta alat, alias lokasi berkas (misalnya `file-01.ts`) dan nomor baris hanya untuk temuan yang diminta lewat alat bukti. Lokasi berkas asli tidak dikirim, termasuk yang Anda ketik di tujuan atau pertanyaan, dan baru dikembalikan saat jawaban ditampilkan. Jalur di dalam teks bebas dikenali dengan pola, jadi tetap gunakan laporan yang sudah dibersihkan. Keputusan sebelumnya, tujuan dan pertanyaan ikut dikirim. Referensi sumber tidak dikirim. Server menolak ID yang belum diperiksa, CWE di luar daftar dan jumlah usulan yang tidak sesuai di ruang demo; penolakan dikembalikan ke model untuk diperbaiki dalam batas 12 langkah dan 90 detik. Satu kegagalan jaringan dicoba ulang sekali. Jika batas tercapai atau penyedia gagal di tengah jalan, usulan yang sudah ada disimpan dan ditandai sebagai sebagian beserta alasannya. Penggunaan token tercatat pada jejak. Hasil ini tidak membuktikan adanya kerentanan maupun keberhasilan perbaikan.

Setelah laporan lanjutan dimuat, **Check fixes** meminta agen menilai setiap temuan yang hilang, bertahan atau baru: kemungkinan diperbaiki, perlu pemindaian ulang, masih terlihat atau temuan baru. "Kemungkinan diperbaiki" ditolak kecuali laporan lanjutan menyatakan aturan itu dijalankan pada berkas itu (`tool.driver.rules` dan `artifacts` di SARIF). Banyak pemindai tidak mencantumkannya, jadi hasilnya sering "tidak diketahui". Penilaian ini saran; status tiket hanya berubah lewat tombol konfirmasi di web. Tanpa kunci, pembanding memakai aturan lokal yang konservatif.

**Ask the agent** menyediakan tanya jawab tentang laporan aktif di web. Jawaban ditulis dalam bahasa Inggris dan boleh merujuk temuan yang sudah diperiksa agen; rujukan ditampilkan sebagai tautan ke bukti. Dua puluh pesan terakhir disimpan per ruang dan dihapus saat laporan baru diimpor.

## Catatan tersegel

Setiap perubahan ruang disimpan dengan hash SHA-256 yang mencakup hash entri sebelumnya, waktu, peristiwa dan isi ruang. `GET /api/proof` mengembalikan seluruh rantai, dan halaman **Ledger** menghitung ulang semuanya di peramban. Mengubah, menghapus atau menukar entri akan terdeteksi.

Mulai migrasi `0006.sql`, hash juga mencakup pelaku (tamu, akun atau klien) dan hash laporan yang disimpan. Entri lama tetap bisa diverifikasi.

Ini bukan blockchain. Tanpa checkpoint, pengelola server dapat menulis ulang seluruh catatan. Tanda terima yang Anda simpan mengungkap penulisan ulang sampai entri itu, bukan entri sesudahnya. Entri sebelum migrasi `0002.sql` tidak tersegel.

### Akun

Dengan `accounts` dan `XENON_ORIGIN`, tamu dapat menyimpan ruangnya beserta seluruh catatan memakai passkey di **Connect**, lalu membukanya di perangkat lain. Satu akun memuat hingga 20 ruang. Sesi berlaku 7 hari dan langsung berakhir di server saat keluar. Menambah passkey, menyimpan kunci model dan menghapus ruang memerlukan passkey yang dipakai dalam 10 menit terakhir. Xenon tidak menyimpan nama atau email, jadi akun tidak bisa dipulihkan bila semua passkey hilang.

### Webhook

Dengan `XENON_FEATURES=accounts,webhooks` dan `XENON_SECRET`, akun passkey dapat menambah tujuan di **Connect**: Slack (incoming webhook), Discord (webhook kanal) atau alamat HTTPS sendiri. Pilih kejadian yang dikirim: laporan diimpor, langkah menunggu passkey, masalah baru di situs, perbaikan mencapai keadaan baru, tiket disetujui. Pesan hanya berisi jumlah, ID, keadaan, nama host dan nama cek, serta tautan ke Xenon; judul temuan, path, kode dan keluaran tidak pernah ikut. Pesan hanya mengajak membuka Xenon, karena keputusan tetap perlu passkey.

Alamat disegel dan tidak ditampilkan lagi. Event dicatat bersama perubahannya dan dikirim setelah jawaban, jadi tujuan yang mati tidak menggagalkan impor atau persetujuan. Yang gagal dicoba lagi dengan jeda yang makin panjang (Cron Trigger setiap 5 menit di Cloudflare, setiap menit di Docker), menghormati `Retry-After`, lalu berhenti setelah 8 kali dan tampil di **Connect**. Alamat sendiri menerima isi event apa adanya dengan header `X-Xenon-Event-Id` dan `X-Xenon-Signature: t=<detik>,v1=<HMAC-SHA-256 dari "t.isi">`; rahasia penandatanganannya ditampilkan sekali saat dibuat. Satu event bisa terkirim dua kali dengan ID yang sama, jadi abaikan ID yang sudah pernah diterima.

### Checkpoint publik

Dengan `checkpoints`, server menandatangani daftar hash terakhir dari catatan milik akun, lalu menerbitkannya ke repositori GitHub, log transparansi Sigstore, atau keduanya. Berkas hanya berisi hash dan nomor entri. Jadwalnya setiap jam di Docker dan mengikuti Cron Trigger harian di Cloudflare. Entri setelah checkpoint terakhir masih bisa ditulis ulang. **Entri di log Sigstore bersifat permanen dan tidak bisa dihapus.**

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -pkeyopt ec_param_enc:named_curve -out checkpoint.pem   # rahasia
openssl pkcs8 -topk8 -nocrypt -in checkpoint.pem -outform DER | openssl base64 -A     # XENON_CHECKPOINT_KEY
openssl pkey -in checkpoint.pem -pubout -out publisher.pem                           # simpan di repositori publik
```

Isi `XENON_CHECKPOINT_REPO` (`pemilik/nama`) dan `XENON_CHECKPOINT_TOKEN` (izin *Contents: write* hanya untuk repositori itu), dan/atau `XENON_CHECKPOINT_LOG=https://rekor.sigstore.dev`.

Pemeriksa mandiri berjalan luring tanpa dependensi. Unduh catatan lewat **Download log**, lalu bandingkan dengan salinan repositori publik:

```sh
node apps/verify/main.ts xenon-log-12.json --key publisher.pem --checkpoints ../repositori-publik/checkpoints
```

Kode keluar 3 berarti tidak ada checkpoint yang mencakup catatan itu: masih baru, milik tamu, atau disusun ulang dari awal. `--receipt <hash>` mencocokkan tanda terima yang pernah Anda simpan. Saat mengganti kunci, tambahkan kunci publik baru ke `publisher.pem` tanpa menghapus yang lama.

## Format dan batas data

Gunakan data sintetis yang telah disamarkan. Lihat [contoh awal](fixtures/before.json) dan [lanjutan](fixtures/after.json). Dukungan SARIF 2.1.0 dibatasi hingga 8 runs, 200 hasil dan 1 MiB per permintaan JSON termasuk pembungkus. Laporan dari alat sungguhan (CodeQL, Semgrep, Trivy, ZAP, Nuclei; lihat [contoh](fixtures/samples/README.md)) dinormalkan dulu di web, CLI dan MCP, sehingga berkas yang lebih besar tetap bisa masuk: dipakai lokasi pertama (juga lewat `artifactLocation.index`), aturan dan pesan diambil dari definisi aturan bila hasilnya tidak menyebutnya, hasil tanpa lokasi masuk dengan tempat `(no location)`, dan bila lebih dari 200 hasil atau 8 runs, yang paling parah disimpan. Jumlah dan alasan yang dibuang tampil di web, CLI dan MCP. Run yang kehilangan hasil tidak dihitung sebagai bukti cakupan, jadi temuan yang terpotong tidak pernah tampak sudah diperbaiki. Laporan yang sudah sesuai menghasilkan temuan dan kunci yang sama seperti sebelumnya. Setiap hasil memerlukan aturan, pesan dan nama alat pada run. Kunci kelompok memadukan alat, aturan, lokasi dan primaryLocationLineHash bila tersedia. Alternatifnya memakai nomor baris dan pesan. Bandingkan laporan dengan cakupan yang sama. Perubahan jalur atau format dapat menghasilkan perbedaan semu.

Satu ruang demo menyimpan satu laporan aktif dan satu pembanding. R2 menyimpan salinan terstruktur dengan penyamaran dasar. D1 menyimpan keadaan, keputusan, penolakan terakhir (maksimal 50) dan riwayat. Kuki merupakan akses pemilik ruang demo, tanpa pengelolaan identitas organisasi. Ruang milik akun tidak kedaluwarsa dan dihapus lewat **Connect**. Kedaluwarsa membatasi akses, data tersimpan hingga dibersihkan operator. Jangan gunakan data pelanggan. Batasi biaya model di akun penyedia sebelum membuka demo.

### Scan dari link

Di **Review**, kotak **Scan a repository**: tempel alamat repositori (`https://github.com/org/repo`, GitLab, atau host `https://` publik lain), pilih branch bila perlu, lalu **Scan**. Runner yang terakhir aktif mengambil satu commit (clone dangkal) ke salinannya sendiri, memindainya dengan Semgrep, Gitleaks, Trivy dan Checkov di sandbox dengan jaringan mati, lalu menyerahkan SARIF-nya. Scan pertama menggantikan data contoh sebagai laporan aktif; scan berikutnya menjadi follow-up, sehingga keputusan tetap ada. Pemindai yang gagal dilewati dan disebutkan. Perlu `XENON_FEATURES=accounts,jobs`, akun passkey, dan `xenon runner start` yang berjalan. Repositori private perlu `XENON_GIT_TOKEN` untuk host-nya di komputer runner. Runner hanya mau mengambil alamat `https://` di host publik, tidak pernah folder di komputernya sendiri, apa pun yang diminta server.

### Pemindaian otomatis dari CI

`.github/workflows/xenon-scan.yml` memindai repositori ini dengan Semgrep di setiap push ke `main` dan mengirim hasilnya ke Xenon sebagai follow-up, tanpa upload manual. Isi secret `XENON_KEY` (kunci klien dari **Connect** › **Create key**, sebaiknya di ruang kerja akun passkey karena ruang tamu kedaluwarsa) dan variabel `XENON_URL` di pengaturan repositori. Jalankan sekali dengan tangan (**Actions** › **Xenon scan** › **Run workflow**, mode `import`) supaya hasil pertama menjadi laporan aktif; setelah itu setiap push hanya menambah follow-up dan tidak menghapus keputusan. Tanpa `XENON_URL` workflow ini dilewati.

## CLI dan MCP

Di menu **Connect**, buat kunci. Rotasi membatalkan kunci sebelumnya. Simpan melalui variabel lingkungan tanpa mencatat kunci di riwayat perintah.

```sh
export XENON_URL=http://127.0.0.1:8787
printf 'Kunci: '; stty -echo; read -r XENON_KEY; stty echo; echo
export XENON_KEY
node apps/cli/main.ts login
unset XENON_KEY
node apps/cli/main.ts import fixtures/before.json
node apps/cli/main.ts analyze "utamakan data pelanggan" --max 5
node apps/cli/main.ts findings
node apps/cli/main.ts tickets
node apps/cli/main.ts compare fixtures/before.json fixtures/after.json
node apps/cli/main.ts scan --target . --import
```

Login menyimpan konfigurasi di ~/.xenon.json dengan izin 0600. Perbandingan dua berkas berjalan lokal. Impor melalui CLI menggantikan laporan aktif seperti impor web. `analyze` menerima tujuan bebas dan `--max n` untuk batas usulan. `verify` menjalankan penilaian perbaikan setelah laporan lanjutan dimuat. `scan` menjalankan pemindai lokal yang terpasang (semgrep, trivy, npm audit), mengubah keluarannya menjadi SARIF Xenon dengan maksimal 200 entri, menyimpan `scan-<waktu>.sarif` dan, dengan `--import` atau `--follow-up`, mengunggahnya sebagai laporan aktif atau pembanding. Pemindai dipanggil tanpa shell dengan batas 180 detik; Semgrep memakai `--metrics=off`. Konverter mengikuti format SARIF Semgrep dan Trivy yang terdokumentasi, jadi cocokkan dengan keluaran versi Anda. Untuk nama perintah singkat, jalankan `npm link` dari akar proyek.

Tambahkan server stdio ke klien MCP dengan jalur absolut instalasi Anda.

```json
{"mcpServers":{"xenon":{"command":"node","args":["/absolute/path/xenon/apps/mcp/main.ts"]}}}
```

Alat baca meliputi list_projects, list_findings, get_finding_evidence, get_proposals, get_decisions, summarize_security_status dan compare_reports. draft_remediation_plan menjalankan analisis dengan tujuan dan batas usulan opsional, verify_fixes menjalankan penilaian perbaikan, dan import_report mengunggah berkas SARIF lokal sebagai laporan aktif atau pembanding. Sumber daya `xenon://report/findings`, `proposals` dan `decisions` serta prompt `triage_release` tersedia untuk klien. Klien tidak bisa memberi persetujuan; tanya agen hanya ada di web. Perlakukan teks laporan sebagai data yang tidak dipercaya. Untuk situs produksi: `list_sites`, `get_site_results` (rinciannya data tidak tepercaya) dan `check_site`, yang hanya memulai pemeriksaan situs yang sudah ditambahkan di **Connect**, paling sering sekali per 10 menit per situs. Kunci klien tidak bisa menambah, menghapus atau menyalakan situs.

## Runner

Runner mengerjakan kode di komputer Anda sendiri. Perlu Docker 28 atau lebih baru, serta server dengan `XENON_FEATURES=accounts,jobs`. Daftarkan proyek di `~/.xenon/projects.json`:

```json
{
  "toko": {
    "source": "/jalur/lengkap/toko",
    "remote": "https://github.com/pemilik/toko.git",
    "install": ["npm", "ci", "--ignore-scripts"],
    "test": ["npm", "test"],
    "shareCode": false
  }
}
```

```sh
node apps/cli/main.ts runner pair https://alamat-xenon     # kode dari Connect
node apps/cli/main.ts runner start                         # menunggu push yang disetujui
node apps/cli/main.ts runner work toko xenon/perbaikan     # satu "alat {json}" per baris
node apps/cli/main.ts runner push toko xenon/perbaikan     # minta persetujuan push
```

- **Alat:** list_files, read_file, search_code, edit_file, delete_file, install, run_command, run_tests, scan, git_diff, git_commit. Contoh baris: `read_file {"path":"src/a.js"}`.
- **MCP:** alat yang sama muncul hanya untuk proyek dengan `"shareCode": true`. Kode proyek itu lalu terlihat oleh klien MCP dan penyedia modelnya. Klien memulai dengan `open_work` dan tidak bisa push.
- **Push:** hanya ke cabang `xenon/*`, dan setiap kali perlu passkey. Runner memeriksa sendiri tanda tangannya. Layar persetujuan dan terminal menampilkan daftar berkas yang berubah, dengan peringatan untuk berkas yang bisa berjalan sendiri seperti alur CI. Terminal juga menampilkan isi perubahannya. Untuk HTTPS, isi `XENON_GIT_TOKEN` dengan token yang hanya berlaku untuk repositori itu. Token hanya dikirim ke `XENON_GIT_TOKEN_HOST`, bawaannya `github.com`.
- **Hasil commit** ada di salinan milik runner di `~/.xenon/repos`, bukan di folder kerja Anda.
- **Passkey baru** tidak dikenal oleh runner lama. Passkey yang dihapus tetap dipercaya runner lama. Pasangkan ulang runner setiap kali passkey berubah.

### Memperbaiki temuan

```sh
export XENON_MODEL_PROVIDER=anthropic XENON_MODEL=claude-sonnet-5-5   # atau openai, gemini, compatible
read -rs XENON_MODEL_KEY && export XENON_MODEL_KEY
node apps/cli/main.ts runner fix toko XE-101
```

Perlu `"shareCode": true` untuk proyek itu, karena penyedia model akan melihat kodenya. Terminal menyebutkan penyedia mana yang menerimanya. Model lokal memakai `compatible` dengan `XENON_MODEL_BASE=http://localhost:11434/v1`. Temuan diambil dari laporan aktif, jadi jalankan `login` lebih dulu.

Model hanya mengusulkan. Xenon sendiri yang memeriksa sebelum membuat commit di `xenon/<id-temuan>`:

1. Tes baru harus gagal pada kode lama, dan bukan karena sesuatu yang diimpornya belum ada.
2. Seluruh tes harus lulus pada berkas yang persis akan di-commit.
3. Pemindai asal tidak lagi melaporkan temuan itu dan tidak menemukan masalah baru.

Mengubah tes lama, membungkam aturan, atau mengubah konfigurasi pemeriksaan dan build ditolak. Berkas tempat temuan berada harus ikut berubah. Setelah tiga kali gagal, pekerjaan berhenti dan alasannya dilaporkan. Bila tidak ada tes atau pemindai yang bisa membuktikan perbaikan, statusnya hanya *patched*, bukan *test-verified*. Usulan positif palsu menunggu keputusan Anda di **Connect**.

Untuk remote `https://github.com/`, runner lalu meminta satu persetujuan untuk push dan pull request sekaligus. Tokennya perlu izin *Contents* dan *Pull requests: write*. Dengan `"automaticPr": true`, pull request dibuka tanpa bertanya, tetapi hanya untuk perbaikan *test-verified* yang cuma mengubah berkas temuan itu dan menambah tes baru. Ingat bahwa push sebuah cabang bisa menjalankan CI Anda dengan kode tersebut sebelum ada yang meninjaunya. Bila permintaan terputus, ulangi dengan `runner pr toko xenon/xe-101`. Cabang tujuan diatur lewat `"into"`, bawaannya `main`. Batas satu pekerjaan: 45 menit, 60 permintaan, 2 juta token dan 3 dolar.

### Agen dan situs

Agen triase mendapat alat `site_results`: nama cek situs dan hasilnya saja, dengan host diganti alias. Hasil situs hanya konteks; temuan kode tetap perlu diperiksa lewat `evidence`. Agen fix boleh mengusulkan probe saat menyerahkan perbaikan. Usulan itu tampil sebagai draf di daftar perbaikan dan baru disimpan setelah Anda memintanya dan menyetujuinya dengan passkey, lewat jalur yang sama dengan probe dari web.

### GitLab

Remote `https://` selain github.com dianggap GitLab, termasuk GitLab yang di-host sendiri; tulis host publiknya di `remote`, dan isi `XENON_GIT_TOKEN` dengan token untuk host itu. Perbaikan lalu membuka merge request, dengan pengamanan yang sama seperti pull request: dicari dulu sebelum dibuat, dan bila koneksi putus dicari lagi, tidak dibuat dua kali.

Temuan dari GitLab diambil dari artefak job, bukan dari Vulnerability Findings API yang sedang dihentikan:

```sh
XENON_GITLAB_READ_TOKEN=… node apps/cli/main.ts pull gitlab https://gitlab.example.com/grup/proyek --job semgrep-sast --artifact gl-sast-report.json --follow-up
```

Artefak boleh berupa SARIF atau laporan keamanan GitLab (`gl-*-report.json`). Dari laporan GitLab hanya kolom yang dikenal yang dibaca; potongan kode berisi rahasia dari secret detection tidak pernah disentuh.

### Integrasi di web

Dengan `XENON_FEATURES=accounts,integrations` dan `XENON_SECRET`, bagian **Integrations** di **Connect** menghubungkan GitHub Issues, Jira Cloud dan Linear untuk tiket, serta GitHub dan GitLab untuk temuan, tanpa runner. Token disimpan tersegel di server, hanya dipakai untuk yang Anda mulai dari web, dan tidak pernah ditampilkan lagi; beri setiap token akses sesempit mungkin. Di **Tickets**, pilih pelacaknya lalu **Send to tracker**. Bila jawaban pelacak hilang di tengah jalan, tiket berstatus belum dikonfirmasi sampai Anda menekan **Check again**, sehingga tidak pernah dibuat dua kali. **Pull as follow-up** dan **Pull as new report** menarik temuan lalu mengimpornya seperti berkas biasa. Ini mengubah prinsip awal bahwa server tidak memegang akses ke pelacak; pelacak lewat runner di bawah tetap tersedia.

### Mengirim tiket ke pelacak

Perlu `XENON_FEATURES=accounts,jobs,tickets`. Tulis pelacak di proyek dalam `projects.json`. Tokennya tetap di komputer runner, disebut lewat nama variabel lingkungan:

```json
"trackers": {
  "tim": { "kind": "issues", "target": "org/repo", "token": "XENON_ISSUES_TOKEN" },
  "jira": { "kind": "jira", "target": "https://nama.atlassian.net", "project": "SEC", "issueType": "Task", "token": "XENON_JIRA_TOKEN" },
  "linear": { "kind": "linear", "target": "<team-id>", "token": "XENON_LINEAR_KEY" }
}
```

Token Jira ditulis sebagai `email:api-token`. Selama `runner start` berjalan, tiket yang disetujui mendapat tombol **Send to tracker**; menyetujui temuan tidak mengirim apa pun dengan sendirinya. Isi tiket: tindakan, cara memeriksa, pemilik, ID dan tingkat temuan, serta tautan ke Xenon. Judul temuan tidak ikut, dan path berkas hanya bila `"sharePath": true`. Repositori GitHub publik ditolak kecuali `"allowPublic": true`, karena siapa pun bisa membaca masalah yang belum diperbaiki. Satu tiket hanya punya satu salinan per pelacak: runner mencari penanda di pelacak dulu, dan bila koneksi putus setelah tiket dibuat, ia mencarinya lagi alih-alih membuat yang kedua. Menutup tiket di pelacak tidak menutupnya di Xenon.

### Memeriksa situs produksi

Perlu `XENON_FEATURES=accounts,jobs,sites`. Tambahkan situs di **Connect**, lalu tulis host yang sama di `projects.json`:

```json
"site": {
  "host": "toko.example.com",
  "probes": { "XE-101": { "path": "/unduh?file=../../etc/passwd", "absent": "root:" } }
}
```

```sh
node apps/cli/main.ts runner check toko
```

Atau tekan **Probe now** pada situs itu di **Connect**. Server membuat job `check-site` untuk runner yang terakhir menanyakan situs itu (runner menanyakannya sekitar setiap 5 menit selama `runner start` berjalan), lalu runner mengambilnya dalam beberapa detik. Runner hanya memeriksa host yang tertulis persis di `projects.json`, apa pun yang diminta server. Klik kedua mengembalikan pemeriksaan yang sama, dan **Stop checks** membatalkan yang masih menunggu. Pemeriksaan tidak dihitung dalam batas 3 job terbuka, jadi tidak menghalangi pull request. Bila runner mati di tengah jalan, pemeriksaan dicoba lagi dan dinyatakan gagal setelah 3 kali. Selama berjalan, hasil yang sudah ada muncul di web satu per satu: runner menitipkannya pada panggilan rutin ke server setiap 5 detik, dan web memintanya setiap 2 detik hanya selama pemeriksaan berjalan. Hasil sementara tidak masuk catatan dan tidak memindahkan perbaikan ke *deployed* atau *production-verified*; hanya laporan akhir yang dihitung.

Sebelum memeriksa, runner memastikan situs itu milik Anda lewat catatan TXT di `_xenon.<host>` atau berkas `/.well-known/xenon-site.txt`. Ini diulang di setiap pemeriksaan. Selama `runner start` berjalan, situs diperiksa sekali sehari, atau setiap jam bila ada perbaikan yang sudah di-merge dan belum selesai diverifikasi.

Yang dilihat: sertifikat dan versi TLS, header keamanan, kuki, CORS, berkas yang tidak seharusnya publik, source map, pustaka dengan celah yang sudah dikenal, dan commit yang sedang berjalan. Runner hanya mengirim `GET` (dan satu jabat tangan TLS) ke host itu saja, paling banyak satu per detik dan 60 per pemeriksaan. Tombol **Stop checks** menghentikan pemeriksaan yang sedang berjalan dalam sekitar 10 detik. Nama dan versi pustaka publik dikirim ke api.osv.dev; nama situs Anda tidak.

Agar Xenon tahu commit mana yang berjalan, terbitkan `/.well-known/xenon-release.json` saat deploy (alamatnya bisa diganti lewat `"release"`):

```json
{ "commit": "<40 karakter SHA>", "digest": "sha256:<opsional>" }
```

- **Deployed:** situs sendiri menyebut commit yang memuat perbaikan itu.
- **Production-verified:** probe untuk temuan itu pernah memperlihatkan masalahnya pada commit tanpa perbaikan, dan sekarang tidak lagi. Halaman yang error, pindah, atau meminta login tidak dihitung sebagai bukti. Jadi tulis probe **sebelum** perbaikannya di-deploy. `runner start` langsung memeriksa begitu pull request untuk temuan itu terbuka; tanpa itu, jalankan `check` sendiri.

Probe juga bisa ditulis di web, di lembar temuan (**Write a probe**): pilih situs, path dan jawaban yang diharapkan. Probe itu baru disimpan setelah Anda menyetujuinya dengan passkey; runner memeriksa tanda tangan atas probe persis itu, hanya untuk host di `projects.json`-nya, lalu menyimpannya di `~/.xenon/site-probes`. Bila `projects.json` punya probe untuk temuan yang sama, yang di `projects.json` yang dipakai. Batas 20 probe berlaku untuk gabungan keduanya. Menghapus probe memakai jalur yang sama. Probe adalah permintaan `GET` yang Anda tulis sendiri. Jangan arahkan ke alamat yang mengubah data. Commit dan digest berasal dari pengakuan situs itu sendiri; Xenon tidak bisa membuktikan bahwa situsnya jujur.

### Mengubah infrastruktur

Perlu `XENON_FEATURES=accounts,jobs,infra`. Xenon menerapkan berkas Terraform yang **sudah di-merge** ke cabang `into`; perubahan infrastruktur dimulai sebagai pull request, bukan panggilan API langsung. Bawaannya untuk Cloudflare:

```json
"infra": { "dir": "infra", "environment": "production" }
```

```sh
export XENON_CF_READ_TOKEN=...   # hanya izin baca
export XENON_CF_WRITE_TOKEN=...  # izin ubah, sesempit mungkin
node apps/cli/main.ts runner infra toko            # atau tambah SHA commit untuk kembali ke versi lama
```

Urutannya: baca keadaan dengan token baca → buat rencana → tampilkan apa yang berubah, apa yang **tidak bisa dibatalkan** (hapus dan ganti), dan cara kembali → Anda menyetujui dengan passkey di **Connect** → runner membaca ulang dan hanya menerapkan bila rencananya masih persis sama → token ubah baru masuk untuk `terraform apply` → runner memeriksa lagi dengan token baca. Bila pemeriksaan gagal, runner menyebut commit sebelumnya; kembali ke sana adalah rencana baru yang Anda setujui lagi. Runner menolak bila kedua token sama.

Yang ditolak sebelum token ada: provider di luar daftar `providers`, provider yang dibawa repositori sendiri, dan `provisioner`. Provider diunduh tanpa token; saat token ada, hanya `hosts` yang bisa dihubungi. Nilai yang ditandai *sensitive* tidak masuk ke rencana. Keluaran Terraform hanya ditulis di terminal runner, tidak dikirim ke server.

Untuk penyedia lain, ganti nilainya, bukan kodenya:

```json
"infra": {
  "dir": "infra", "environment": "staging",
  "providers": ["registry.terraform.io/hashicorp/aws"],
  "hosts": ["sts.amazonaws.com", "s3.ap-southeast-1.amazonaws.com"],
  "read": { "AWS_ACCESS_KEY_ID": "XENON_AWS_READ_ID", "AWS_SECRET_ACCESS_KEY": "XENON_AWS_READ_KEY" },
  "write": { "AWS_ACCESS_KEY_ID": "XENON_AWS_WRITE_ID", "AWS_SECRET_ACCESS_KEY": "XENON_AWS_WRITE_KEY" }
}
```

State harus disimpan di backend jarak jauh yang host-nya ada di `hosts`, dan token baca perlu bisa membacanya. `"state": "runner"` menyimpan berkas state di komputer runner dan hanya untuk mencoba.

**Batasnya:** kode Terraform yang sudah di-merge bisa membaca kedua token (ekspresi seperti `file()` berjalan di proses yang sama), jadi tinjau pull request infrastruktur seperti kode yang memegang kunci. Rencana memperlihatkan apa yang dilaporkan Terraform; provider bisa melakukan lebih dari itu. Siapa pun yang bisa memakai Docker di komputer runner dapat melihat token selama perintah berjalan. Hapus, rotasi rahasia, IAM dan DNS lewat jalur ini memakai gerbang yang sama (persetujuan passkey atas rencana persis), belum gerbang ketik-nama yang terpisah. Belum pernah dicoba terhadap akun Cloudflare sungguhan.

### Engagement: pengujian keamanan jarak jauh

Perlu `XENON_FEATURES=accounts,jobs,engagements` di server, dan runner yang sudah dipasangkan; `node apps/cli/main.ts runner belt` melaporkan Docker, image, model, dan apa yang kurang. Berbeda dari pemeriksaan situs — yang tetap hanya `GET` — engagement boleh aktif, tetapi hanya di dalam scope yang Anda tandatangani.

Alurnya: buka halaman **Engage** di Connect → tulis charter → baca apa yang akan terjadi → ketik nama engagement dan tanda tangani dengan passkey. Setelah itu tidak ada yang menunggu persetujuan lagi; runner yang dipasangkan menjalankannya di dalam network yang menegakkan charter itu.

- **Charter** (`packages/runner/charter.ts`) adalah JSON kanonik yang dibaca, diketik namanya, dan ditandatangani: hingga 20 target (host persis, `*.domain`, atau CIDR IPv4 /24–/32 yang seluruhnya publik), intensitas `passive`/`standard`/`intrusive`, maksimal 50 koneksi baru per detik, maksimal 240 menit, path yang dikecualikan, catatan otorisasi (`owned` — dibuktikan ulang di awal dengan bukti DNS/berkas yang sama seperti pemeriksaan situs — atau `authorized` dengan holder, reference dan valid-until), engine `xenon` atau `artex`, dan laporan `import` (menggantikan laporan workspace) atau `manual` (menunggu seseorang mengimpor).
- **Scope ditegakkan network, bukan prompt.** Proxy egress runner tumbuh dari "443 ke host terdaftar" menjadi persis host, port dan laju dari charter; setiap alat, browser dan server MCP harus lewat situ, dan alat yang tidak bisa tidak dikirim. Alamat di-resolve di host runner, jawaban non-publik ditolak, di-resolve ulang setiap 5 menit; gagal tertutup. Target privat ditolak di v1.
- **Tool belt** (`packages/runner/belt.ts`): `port_scan`, `http_probe`, `crawl`, `vuln_scan`, `fuzz`, `xss_check`, `sqli_check` — argumen bertipe, pembungkus yang membangun argv, intensitas minimum per alat. Tidak ada yang membanjiri, menurunkan ketersediaan atau mengubah tampilan, di intensitas mana pun, dan model tidak bisa menambahkannya; `sqli_check` hanya deteksi.
- **Agen pentest** (`packages/agent/engage.ts`) hanya boleh melaporkan temuan bila targetnya ada di charter dan kutipannya muncul persis di keluaran alat yang ditangkap untuk target itu; setelah selesai Xenon memutar ulang panggilan persis setiap temuan satu kali, dan yang tidak terbukti lagi ditandai `needs_validation`.
- **Browser dan REA** lewat server MCP dalam kontainer (`packages/runner/mcp.ts`, `packages/runner/servers.ts`): Chrome DevTools masuk network engagement di belakang proxy yang sama; `node apps/cli/main.ts runner rea <path>` menganalisis satu artefak lokal dengan Ghidra di sandbox read-only, tanpa model.
- **ARTEX** sebagai engine terpisah lewat REST API-nya sendiri (`XENON_ARTEX_URL` dan `XENON_ARTEX_TOKEN` di mesin runner): task dibuat dengan persis target charter, dan scope diaudit setelah fakta lewat coverage dan egress — aset di luar charter ditandai di laporan dan ledger, tidak dicegah.
- **Bukti** tetap di runner di `~/.xenon/engagements/<job>/` (0600); yang berpindah hanya kutipan, jumlah dan hash. Temuan kembali sebagai SARIF 2.1.0 lewat impor yang sudah ada, jadi triase, tiket dan webhook bekerja seperti biasa. Lease diperbarui setiap 15 detik; **Stop** mematikan kontainer alat dalam satu renewal, dan runner yang di-SIGKILL meninggalkan step `unknown` yang diselesaikan recovery sekali.
- **Membaca kembali:** halaman Engage (passkey saja) dan alat MCP read-only `list_engagements` / `get_engagement`. Kunci klien hanya mendapat tampilan yang disanitasi lewat `GET /api/engagements` — tanpa holder/referensi otorisasi dan tanpa keluaran runner — dan tidak pernah bisa memulai atau menyetujui.
- **Audit kode dengan tangan:** `node apps/cli/main.ts runner audit <proyek> [--import|--follow-up]` menjalankan skill security-audit yang di-pin dengan loop agen Xenon sebagai reviewer (butuh `"shareCode": true`), menyimpan SARIF di `~/.xenon/audits`, dan menyerahkannya ke workspace lewat step `audited` khusus runner.

**Batasnya:** intensitas `intrusive` adalah eksploitasi otonom — akun bisa terkunci dan log target akan menampakkannya; scope ARTEX didelegasikan, bukan ditegakkan Xenon; hanya target publik di v1; log egress dibatasi 500 baris dan sengaja kehilangan catatan lalu-lintas yang diizinkan. Belum pernah dijalankan terhadap situs sungguhan.

**Yang diberikan sandbox:** setiap perintah berjalan di kontainer sekali pakai tanpa root, tanpa jaringan, tanpa kredensial, tanpa folder komputer Anda dan tanpa soket Docker, dengan batas CPU, memori, proses, disk dan waktu. Saat `install`, hanya registri yang terdaftar yang bisa dihubungi, dan hanya berkas paket (`manifests`) yang ada di sana. Tes selalu berjalan di sandbox baru. Pemindai memakai sandbox baru, dan jaringannya mati saat kode ada di dalamnya; npm audit hanya menerima dua berkas paket.

**Yang tidak diberikan:** kontainer berbagi kernel dengan sistem yang menjalankan Docker, jadi lebih lemah daripada mesin virtual. Kode di repositori, termasuk rahasia yang ikut di-commit, terlihat di dalam sandbox. Penyamaran rahasia bekerja berdasarkan pola dan hanya mencegah ketidaksengajaan; model yang sengaja mencari rahasia di proyek `shareCode` bisa melewatinya. Server Xenon melihat nama berkas dalam sebuah push dan ringkasan yang ditulis model, tetapi bukan berkas kode atau keluaran tes. Kutipan kode sepanjang 20 karakter atau lebih dihapus dari ringkasan itu. Deskripsi pull request memuat keluaran tes. Perintah `scan` lama tetap menjalankan pemindai langsung di komputer Anda.

## Pengujian dan penerapan

```sh
npm run build
npm test
# Opsional setelah build, dengan jsdom 31 terpasang
JSDOM_PATH=jsdom npm test
# Di terminal kedua saat npm run dev aktif
npx playwright install chromium
npm run e2e
# Perlu Docker: pasangkan runner, perbaiki, uji, setujui dan push dengan proses sungguhan
node tests/runner.live.ts
# Opsional, berbayar: uji model sungguhan dengan kunci dari variabel lingkungan
node tests/providers.live.ts
wrangler deploy --dry-run
```

CI menjalankan build, seluruh tes dan alur peramban pada setiap pull request. Langkah rilis dan cara mundur ada di [docs/release.md](docs/release.md).

Untuk penerapan terpisah, buat D1 dengan `wrangler d1 create xenon`, ganti `database_id` di wrangler.jsonc dengan ID hasilnya, dan buat bucket privat melalui `wrangler r2 bucket create xenon-reports`. Terapkan `wrangler d1 migrations apply DB --remote`, jalankan `npm run build` dan `wrangler deploy`. Atur rahasia menggunakan `wrangler secret put GEMINI_API_KEY`, dan `XENON_SECRET`, `XENON_CHECKPOINT_KEY` serta `XENON_CHECKPOINT_TOKEN` sesuai fitur yang diaktifkan. Pastikan konfigurasi nama sumber daya, kuota, kunci dan izin sesuai akun. Periksa sesi baru, mode agen, alur persetujuan dan perbandingan pada URL publik sebelum menyerahkan.

## Teknologi dan atribusi

React, React DOM, Hono, Zod, SDK MCP TypeScript, Vite, Phosphor Icons, SimpleWebAuthn dan Vitest (MIT), Source Serif 4, Geist dan JetBrains Mono (OFL-1.1), TypeScript dan Playwright (Apache-2.0). Ketentuan penyedia berlaku untuk Cloudflare dan penyedia model yang dipakai. Lisensi dependensi tetap milik masing-masing pemegang hak. Belum ada lisensi distribusi yang ditetapkan tim untuk kode proyek.

Referensi desain teknis meliputi [GitHub SARIF](https://docs.github.com/en/code-security/reference/code-scanning/sarif-files/sarif-support), [DefectDojo](https://github.com/DefectDojo/django-DefectDojo) dan [Cloudflare Security Audit Skill](https://github.com/cloudflare/security-audit-skill). Data PasarKita sepenuhnya sintetis. Lihat [catatan kompetisi](docs/competition/README.md) untuk batas verifikasi dan penggunaan AI.
