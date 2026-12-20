# Tugas tim backend

Kontrak bersama, aturan dan definisi selesai ada di [README.md](README.md).

| ID | Tugas | Perlu | Membuka |
|---|---|---|---|
| B1 | CI | – | Semua |
| B2 | Probe now | – | B3, A8 |
| B3 | Hasil langsung | B2 | – |
| B4 | Probe dari web | B2 | A8 |
| B5 | Event dan webhook | A1 | A5 |
| B6 | Kirim tiket | A1 | A6 |
| B7 | Laporan sungguhan | – | A2, A3, A4 |
| B8 | Keandalan | – | – |

## B1. CI

**Sekarang:** tidak ada `.github`. Tes dijalankan dengan tangan.

**Kerjakan**
- Workflow untuk pull request dan `main`: `npm ci`, `npm run build`, `npm test`, dengan Node 24.
- Gagalkan CI bila tes sandbox dilewati. Saat Docker tidak ada, tes itu dilewati dan hasilnya tetap hijau.
- Izin workflow `contents: read`. Pin setiap action dengan SHA.

**Selesai bila**
- Pull request dengan tes rusak ditandai gagal.
- Log memperlihatkan tes sandbox benar-benar berjalan.

## B2. Probe now

**Tujuan:** tombol di web memulai pemeriksaan situs di runner.

**Sekarang**
- `supervisor.check()` sudah memeriksa kepemilikan, menjalankan `inspect()` dan probe, lalu mengirim `site-report`.
- `once()` di `packages/runner/supervisor.ts` menolak semua action selain push, open-pr dan change-infrastructure.
- Tabel `sites` tidak mencatat runner mana yang mengenal host itu. Tanpa itu, runner lain bisa mengambil job lalu gagal.

**Kerjakan**
1. Migrasi: kolom `runner` di `sites`. Isi dengan `me.id` saat langkah `site` dipanggil di `apps/api/runner.ts`. `patrol()` memanggilnya sekitar setiap 5 menit, jadi runner dikenal tanpa perintah tambahan.
2. `check-now` di `apps/api/jobs.ts`, dan izinnya untuk `account` di policy. Buat job lewat `create()` dengan `runner` terisi dan tenggat pendek.
3. Tolak dengan pesan jelas bila situs tidak ada, pemeriksaan dimatikan, atau tidak ada runner yang mengenal host itu.
4. Satu job `check-site` terbuka per host. Klik kedua mengembalikan job yang sama.
5. Cabang `check-site` di `once()`: cari proyek dengan `site.host` yang sama persis di `projects.json`, lalu panggil `check()`.
6. Perpanjang lease dengan `renew` selama berjalan. Lease 10 menit, sedangkan 60 permintaan yang lambat bisa lebih lama.
7. Tombol **Probe now** di `apps/web/src/runners.tsx`, dengan keadaan menunggu, berjalan dan selesai. Bila runner offline, katakan itu.

**Perhatikan**
- `most.jobs` membatasi 3 job terbuka per ruang kerja. Putuskan apakah pemeriksaan ikut dihitung. Pemeriksaan tidak boleh menghalangi pull request.
- Saat **Stop checks** ditekan, job yang masih menunggu harus ikut batal.
- `check()` memakai lock per host. Bila pemeriksaan terjadwal sedang berjalan, job gagal dengan pesan yang bisa dimengerti.

**Selesai bila**
- Klik di web menghasilkan laporan tanpa perintah terminal, selama `runner start` berjalan.
- Tes: host di luar `projects.json` ditolak runner walau server memintanya.
- Tes: kunci klien, tamu dan kunci runner tidak bisa memanggil `POST /api/jobs/check-now`.
- Tes: runner yang mati di tengah jalan membuat job dicoba lagi, lalu gagal setelah 3 kali.

## B3. Hasil langsung

**Tujuan:** hasil muncul satu per satu, bukan sekaligus di akhir.

**Sekarang:** `inspect()` mengumpulkan semua hasil lalu mengembalikannya. Web memuat ulang `GET /api/jobs` setiap 10 detik.

**Kerjakan**
1. Callback opsional di `inspect()` yang dipanggil setiap kali satu cek selesai. Cek probe di `look()` memakai callback yang sama.
2. Titipkan hasil sementara pada panggilan `site` yang sudah dilakukan `still()`, dengan jarak 5 detik selama job berjalan.
3. Simpan di kolom `progress` pada `sites`, dengan skema dan penyamaran yang sama seperti `site-report`. Kosongkan saat selesai, gagal atau dihentikan.
4. `GET /api/jobs/site-progress` yang ringan untuk web, dipanggil setiap 2 detik hanya selama pemeriksaan berjalan. `GET /api/jobs` terlalu berat karena menjalankan `sweep`, yang menulis ke basis data.

**Perhatikan**
- Batasnya 30 `POST` per menit **per alamat IP**. Runner dan browser sering berbagi IP, jadi jangan kirim satu permintaan per hasil.
- Simpan hasil sementara hanya bila bukti kepemilikan masih berlaku (`checkable`).
- Ledger hanya mencatat laporan akhir.
- Hasil sementara tidak boleh memindahkan perbaikan ke *deployed* atau *production-verified*.

**Selesai bila**
- Hasil pertama terlihat di web sebelum pemeriksaan berakhir.
- **Stop checks** masih menghentikan pemeriksaan dalam sekitar 10 detik.
- Tes: satu pemeriksaan penuh tidak pernah mendapat jawaban 429.

## B4. Probe dari web

**Tujuan:** menulis probe untuk satu temuan tanpa menyunting `projects.json`.

**Sekarang:** probe hanya dibaca dari `site.probes` di `projects.json`. Server tidak bisa menambahkannya, dan itu disengaja.

**Kerjakan**
1. Form di temuan: path, status yang diharapkan, teks yang harus ada, teks yang harus hilang.
2. Action baru `set-probe` dengan gate `approve`. `plan` memuat host, ID temuan dan definisi probe secara utuh.
3. Runner memeriksa tanda tangan dengan `approved()`, memvalidasi dengan skema probe yang sama, lalu menyimpannya di folder Xenon. Folder `probes` sudah dipakai untuk commit tempat masalah terakhir terlihat, jadi pilih nama lain.
4. Bila ID yang sama ada di `projects.json`, berkas itu yang menang.
5. Menghapus probe memakai jalur yang sama.

**Perhatikan**
- Persetujuan mewajibkan `base` dan `target`. Probe tidak punya commit, jadi pakai 40 nol seperti konstanta `none`.
- Peringatkan bahwa path tidak boleh mengubah data. `GET /logout` atau `GET /hapus?id=1` tetap berbahaya.
- Jangan terima host dari form. Host selalu berasal dari proyek.

**Selesai bila**
- Tes: server yang mengubah path setelah ditandatangani ditolak runner.
- Tes: batas 20 probe per proyek berlaku untuk gabungan kedua sumber.

## B5. Event dan webhook

**Tujuan:** mengabarkan kejadian ke luar tanpa memperlambat atau menggagalkan permintaan.

**Sekarang:** kejadian hanya tercatat di `history`. Tidak ada pengiriman keluar.

**Kerjakan**
1. Tabel `hooks` (tujuan, jenis, event yang dipilih, URL tersegel) dan `outbox` (event, tujuan, percobaan, waktu berikutnya, hasil terakhir).
2. Tulis ke `outbox` dalam `db.batch` yang sama dengan perubahannya, hanya bila perubahan itu jadi. Contoh polanya ada di `apps/api/runner.ts` (`marked`).
3. Kirim setelah respons lewat `waitUntil`, lalu ulangi yang gagal secara terjadwal dengan jeda yang makin panjang. Berhenti setelah beberapa kali dan tampilkan kegagalannya di web.
4. Segel URL dengan AES-GCM seperti `sealKey` di `apps/api/engine.ts`, dengan `info` HKDF yang berbeda dan terikat ke ruang kerja serta hook. URL tidak pernah ditampilkan lagi.
5. Untuk webhook umum, tanda tangani `timestamp.body` dengan HMAC-SHA-256 dan kirim ID event, supaya penerima bisa menolak pemutaran ulang.
6. Di Connect: tambah, kirim pesan tes, matikan, hapus. Hanya untuk akun passkey.

**Perhatikan**
- Cron Workers sekarang hanya sekali sehari (`17 3 * * *` di `wrangler.jsonc`), dan server Node setiap jam. Keduanya terlalu jarang untuk percobaan ulang. Cron yang lebih sering tidak boleh ikut menjalankan `purge` dan `checkpoint` setiap kali.
- URL ini diketik pengguna, jadi ada risiko SSRF. Pakai `checkBase`, lalu `env.EGRESS` di Node atau `checkedFetch` di Workers, tanpa mengikuti redirect. `checkBase` menolak query string.
- Hapus `hooks` dan `outbox` di `erase()` saat ruang kerja dihapus.
- Hormati `Retry-After` pada jawaban 429.

**Selesai bila**
- Tes: tujuan yang mati tidak menggagalkan impor atau persetujuan.
- Tes: URL ke alamat privat ditolak, termasuk lewat DNS.
- Tes: setiap event hanya memuat kolom di kontrak. Masukkan rahasia sintetis ke judul temuan dan pastikan tidak terkirim.
- Pengiriman bisa terulang setelah gangguan, dan penerima mengenalinya dari ID event.

## B6. Kirim tiket

**Tujuan:** tiket yang sudah disetujui bisa dikirim ke pelacak tugas tim.

**Sekarang:** tiket hanya ada di state ruang kerja (`TK-1`, dan seterusnya).

**Kerjakan**
1. Tombol **Send to tracker** pada tiket. Menyetujui temuan tidak mengirim apa pun secara otomatis.
2. Job `send-ticket` yang diambil runner. `plan` berisi teks tiket persis seperti yang dilihat orang itu.
3. Runner hanya mengirim ke pelacak yang tertulis di `projects.json`.
4. Tabel `exports` dengan kunci `(space, ticket, tracker)`, supaya satu tiket hanya punya satu salinan per pelacak.
5. Simpan URL hasilnya. Web hanya menampilkannya sebagai tautan bila host-nya sesuai jenis pelacak.

**Perhatikan**
- Masukkan `send-ticket` ke `gates` sebagai `auto` dan ke `changing` di policy. Dengan begitu, runner yang hilang menghasilkan `unknown`, bukan percobaan ulang.
- `auto` berarti server yang tidak jujur bisa membuat tiket palsu di pelacak yang diizinkan pemilik runner. Catat risiko ini di threat model.
- `recover()` sekarang melewati action yang tidak dikenalnya. Tambahkan cabang yang memanggil `ticket.find(marker)`, lalu `settle`.
- Penanda dibuat dari hash ruang kerja dan nomor tiket. Jangan menulis ID ruang kerja apa adanya.

**Selesai bila**
- Tes: koneksi putus setelah tiket dibuat tidak menghasilkan tiket kedua.
- Tes: dua klik bersamaan menghasilkan satu tiket.
- Menutup tiket di pelacak tidak menutup tiket di Xenon.

## B7. Laporan sungguhan

**Tujuan:** laporan dari proyek nyata bisa masuk.

**Sekarang:** `parse` di `packages/reports/index.ts` menolak **seluruh** laporan bila ada lebih dari 200 hasil atau 8 run, hasil dengan nol atau lebih dari satu lokasi, atau path di atas 160 karakter. Badan permintaan dibatasi 1 MiB dan state ruang kerja 1,5 MB. `toSarif` di `packages/reports/scans.ts` sudah memotong ke 200, tetapi hanya untuk hasil scan CLI.

**Kerjakan**
1. Kumpulkan contoh laporan dari CodeQL, Semgrep, Trivy dan ZAP pada repositori publik. Catat alasan setiap penolakan sebelum mengubah batas.
2. Satu fungsi normalisasi bersama: ambil lokasi pertama, tangani hasil tanpa lokasi, urutkan menurut tingkat, potong sesuai batas.
3. Kembalikan jumlah yang dibuang dan alasannya. Tampilkan di web, CLI dan MCP.
4. Naikkan batas hanya bila ukuran state dan biaya model sudah dihitung.

**Perhatikan**
- Hasil yang dibuang tidak boleh terlihat seperti sudah diperbaiki. `toSarif` sudah menghapus bukti cakupan untuk run yang terpotong; pertahankan itu.
- Mengubah isi `identity` di `parse` mengubah semua kunci temuan dan merusak perbandingan dengan laporan lama.

**Selesai bila**
- Keempat contoh bisa diimpor atau ditolak dengan alasan yang bisa ditindaklanjuti.
- Tes: temuan yang terpotong dari laporan lanjutan tidak pernah berstatus `covered`.

## B8. Keandalan

Celah yang tercatat di [status.md](../architecture/status.md):

1. **Bukti kepemilikan di server.** Server sekarang percaya pada kata runner. Saat runner melaporkan bukti `DNS`, periksa sendiri catatan TXT `_xenon.<host>`. `resolve()` di `packages/providers/address.ts` sudah memakai DNS over HTTPS, tetapi hanya untuk A dan AAAA. Bukti lewat berkas tetap diperiksa runner, karena server tidak boleh membuka alamat yang diketik pengguna.
2. **Proses yang benar-benar mati.** Tes yang menghentikan proses runner dengan `SIGKILL` di tengah pull request dan di tengah `terraform apply`, termasuk dengan state jarak jauh. Sekarang hanya hasil yang hilang yang ditiru.
3. **Mematikan `infra`.** Tes untuk mematikan fitur saat persetujuan dan saat berjalan. Sekarang baru pengajuannya yang dites.

**Selesai bila** setiap butir punya tes dan barisnya dihapus dari "Not verified" atau "Not built".
