# Tugas lanjutan Xenon

Keadaan per 19 Desember 2026, `main` di `d9ba22e`. Baca dulu [status.md](../architecture/status.md), [design.md](../architecture/design.md) dan [threat-model.md](../architecture/threat-model.md).

| Tim | Berkas | Fokus |
|---|---|---|
| Backend | [backend.md](backend.md) | Job, API, live probing, event, keandalan |
| Agent integrations | [agent-integrations.md](agent-integrations.md) | Connector, scanner, MCP, agen |
| Engagements | [engagements.md](engagements.md) | Pengujian keamanan jarak jauh di atas rel runner (E1–E7, di cabang `feat/engagements`) |

## Tujuan

1. **Live probing.** Orang menekan *Probe now* di web. Runner memeriksa situs yang terbukti milik mereka, dan hasilnya muncul satu per satu.
2. **Connector.** Temuan masuk dari GitHub, GitLab dan lebih banyak scanner. Kabar keluar ke Slack, Discord dan webhook. Tiket terkirim ke GitHub Issues, Jira dan Linear.
3. **Bukti nyata.** Alur yang selama ini hanya dites dengan tiruan dijalankan dengan layanan sungguhan.

Pemeriksaan situs dan probe per temuan **sudah ada** (`packages/runner/site.ts`, `supervisor.check()`), tetapi hanya bisa dimulai dari terminal atau jadwal runner. Jangan menulis pemeriksa kedua.

## Urutan

| Gelombang | Backend | Agent integrations |
|---|---|---|
| 1. Dasar | B1 CI, B7 laporan sungguhan | A1 kontrak connector |
| 2. Live probing dan temuan masuk | B2 Probe now, lalu B3 hasil langsung | A2 GitHub, A3 GitHub Action, A4 scanner |
| 3. Kabar dan tiket keluar | B5 event, B6 kirim tiket | A5 pesan (setelah B5), A6 tiket (setelah B6) |
| 4. Pendalaman | B4 probe dari web, B8 keandalan | A7 GitLab, A8 agen dan MCP (setelah B2 dan B4) |

Verifikasi dengan layanan sungguhan di A8 tidak menunggu apa pun dan boleh dimulai kapan saja.

> **Catatan lomba:** persiapan Tech League meminta kode dibekukan setelah batas pengumpulan 6 Januari 2027. Jangan merge fitur ke versi demonstrasi setelah itu. Lihat [persiapan lomba](../competition/README.md).

## Kontrak bersama

Kedua tim bergantung pada bagian ini. Ubah lewat pull request yang disetujui kedua tim.

### 1. Job `check-site`

- Dibuat oleh `POST /api/jobs/check-now` dengan `{ "host": "shop.example.com" }`.
- Satu langkah dengan action `check-site`. Gate-nya sudah `auto` di `packages/policy/index.ts`. Isi `plan` adalah nama host saja.
- Runner mengambilnya lewat `claim`, menjalankan `supervisor.check()`, lalu menutupnya lewat `finish`.
- Jangan memakai nama `probe` untuk action ini. Nama itu sudah berarti "tes koneksi model" di API dan policy.

### 2. Connector

Letaknya di `packages/connectors`. Satu berkas per layanan, hanya mengisi bagian yang didukung:

```ts
export type Connector = {
  /** Temuan masuk, selalu sebagai SARIF 2.1.0. */
  pull?: (from: Source, signal?: AbortSignal) => Promise<{ report: object; dropped: number }>;
  /** Mengubah event menjadi isi pesan. Tidak mengirim apa pun sendiri. */
  message?: (e: Event) => object;
  /** Mencari dulu berdasarkan penanda, baru membuat. */
  ticket?: {
    find: (marker: string) => Promise<{ url: string } | undefined>;
    create: (t: Ticket, marker: string) => Promise<{ url: string }>;
  };
};
```

Semua temuan tetap melewati `parse` di `packages/reports/index.ts`, supaya penyamaran, pengelompokan dan perbandingan berlaku sama untuk setiap sumber.

### 3. Event

| Event | Muncul saat | Isi |
|---|---|---|
| `report.imported` | Laporan diimpor | Jumlah temuan per tingkat |
| `approval.waiting` | Ada langkah yang perlu passkey | ID job, jenis action |
| `site.problem` | Pemeriksaan menemukan masalah yang sebelumnya tidak ada | Host, nama cek |
| `fix.state` | Perbaikan mencapai keadaan baru | ID temuan, keadaan |
| `ticket.approved` | Manusia menyetujui tiket | ID tiket, tingkat |

Setiap event juga memuat `id`, `type`, `created` dan tautan ke Xenon. Judul temuan, path, kode, keluaran perintah dan rahasia **tidak** ikut.

### 4. Tempat kredensial

| Kredensial | Tempat | Alasan |
|---|---|---|
| Token GitHub, GitLab, Jira, Linear | Mesin runner atau CLI, dari environment | Server tidak pernah memegang akses ke kode atau pelacak tugas |
| URL webhook | Server, tersegel | Event terjadi di server. URL itu sendiri adalah rahasia |
| Token ARTEX (`XENON_ARTEX_TOKEN`) | Mesin runner, dari environment | ARTEX adalah layanan terpisah yang dihubungi runner, bukan server |

Pakai token yang berbeda untuk membaca temuan, untuk push dan untuk tiket, masing-masing dengan izin sesempit mungkin.

### 5. Engagement

Pengujian keamanan jarak jauh di balik flag `engagements` (butuh `jobs` + `accounts`), mati secara bawaan. Aturan "hanya GET" untuk pemeriksaan situs **tidak berubah**; engagement adalah pengecualian yang disengaja dan terpisah. Rincian milestone E1–E7 ada di [engagements.md](engagements.md).

- Satu engagement adalah job `kind: engagement`, action `run-engagement`, gate `confirm`. Plan-nya adalah charter JSON kanonik (`packages/runner/charter.ts`): target, aturan, catatan otorisasi, engine, dan apa yang terjadi pada laporan.
- Satu-satunya keputusan manusia adalah charter: pemegang passkey mengetik nama engagement dan menandatanganinya. Setelah itu tidak ada yang berhenti menunggu.
- Runner memverifikasi tanda tangan passkey terhadap passkey yang di-pin, lalu menandai nonce terpakai di disk — jalur `setProbe` tidak berubah.
- Network menegakkan charter, bukan prompt: proxy egress tumbuh dari "443 ke host terdaftar" menjadi "persis host, port dan laju ini", gagal tertutup, di-resolve ulang setiap 5 menit. Alat yang tidak bisa bekerja lewat proxy tidak dikirim.
- Target `owned` dibuktikan ulang di awal dengan bukti DNS/berkas yang sudah ada; target `authorized` membawa catatan bertanda tangan (holder, reference, valid-until). Target privat ditolak di v1.
- Temuan kembali sebagai SARIF 2.1.0 lewat impor yang sudah ada; bukti mentah tetap di runner (`~/.xenon/engagements/<job>/`, 0600), hanya kutipan dan hash yang berpindah.
- Membaca kembali: web (passkey saja) dan alat MCP read-only `list_engagements` / `get_engagement` lewat `GET /api/engagements` yang disanitasi. Klien tidak pernah memulai atau menyetujui; jalur jobs yang menampilkan charter utuh menolak kunci bearer sebelum policy ditanyakan.
- Event `engagement.started` dan `engagement.finished` hanya memuat jumlah per tingkat.

## Aturan yang tidak boleh dilanggar

- **Ditolak bila tidak terdaftar.** Action baru harus masuk ke `packages/policy/index.ts` beserta tesnya.
- **Agen dan kunci klien tidak pernah memutuskan.** Menyetujui, menolak dan menutup tiket tetap dilakukan manusia di web.
- **Runner tidak percaya pada server.** Yang mengubah sistem lain lewat push, pull request atau infrastruktur perlu tanda tangan passkey yang diperiksa runner sendiri.
- **Hanya situs milik sendiri.** Bukti kepemilikan diulang di setiap pemeriksaan, hanya `GET`, paling banyak satu permintaan per detik. Engagement di balik flag `engagements` adalah pengecualian yang disengaja: scope-nya ditegakkan proxy egress dari charter yang ditandatangani, bukan dari aturan ini.
- **Semua data dari luar tidak tepercaya,** termasuk jawaban API GitHub dan teks temuan. Validasi dengan Zod dan batasi ukurannya.
- **Hasil yang tidak jelas tidak diulang.** Baca dulu keadaan sebenarnya.
- **Fitur baru di balik `XENON_FEATURES`,** mati secara bawaan. Nama baru: `webhooks`, `tickets` dan `engagements`.
- **Tidak ada SDK penyedia.** Ikuti `packages/runner/github.ts`: `fetch`, `redirect: "error"`, batas waktu, dan `send` yang bisa diganti saat tes.

## Cara kerja

```sh
npm ci
npm run build   # typecheck dan build web
npm test        # nyalakan Docker dulu
```

Tanpa Docker, 29 tes sandbox dan runner **dilewati tanpa gagal**. Pada 19 Desember 2026 hasil tanpa Docker adalah 149 lolos dan 30 dilewati; yang ke-30 adalah tes jsdom opsional. [status.md](../architecture/status.md) mencatat 178 lolos dan 1 dilewati dengan Docker.

- Satu tugas, satu cabang (`feat/b2-check-now`), satu pull request.
- Migrasi baru mulai dari `0011.sql`. Ambil nomor saat akan merge, dan jangan mengubah migrasi lama.
- `npm run e2e` dan `node tests/runner.live.ts` untuk perubahan yang menyentuh web atau runner.

### Definisi selesai

- [ ] Kriteria di tugasnya terpenuhi dan punya tes, termasuk jalur gagalnya.
- [ ] `npm run build` dan `npm test` lolos dengan Docker menyala.
- [ ] Action baru ada di policy, dan tes membuktikan aktor lain ditolak.
- [ ] Tidak ada rahasia di log, ledger, pesan atau permintaan ke model.
- [ ] `status.md` diperbarui, dan `threat-model.md` bila ada jalur data baru.
- [ ] Yang belum dicoba dengan layanan sungguhan ditulis apa adanya.
