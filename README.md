# Aplikasi BTN Bumi Kodya Asri RT 04 (Node.js + MongoDB)

Aplikasi manajemen lingkungan perumahan RT 04 berbasis **Node.js + Express + MongoDB (Mongoose)**, lengkap dengan fitur **Manajemen Jalan & Pengelompokan Nomor Rumah**, autentikasi berbasis role (Admin RT & Warga), iuran/tagihan, sumbangan, kas, wajib lapor tamu, dan pengumuman warga.

## Struktur Koleksi MongoDB
- `residents` — Data 86 rumah/warga asli (`W-001`–`W-086`) tanpa duplikasi.
- `streets` — Daftar nama jalan buatan Admin (`nameLower` unique index).
- `housestreetassignments` — Relasi rumah ke jalan (`residentId` unique index → menjamin 1 rumah = maksimal 1 jalan, 1 jalan = banyak rumah; menghapus jalan tidak menghapus data rumah/warga).
- `announcements` — Pengumuman RT untuk warga.
- `auditlogs` — Jejak audit seluruh perubahan data.
- `sessions` — Sesi autentikasi Admin/Warga (TTL 7 hari).
- `appkvs` — Pengaturan, tagihan, sumbangan, kas, dan laporan tamu.

## Jalankan di Lokal
```bash
npm install
# Set MONGODB_URI (MongoDB Atlas atau MongoDB lokal)
export MONGODB_URI="mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/btn_rt04"
npm start
```
Buka: `http://127.0.0.1:4173` (PIN Admin awal: `0404`).

## Deploy Permanen (Render / Railway)
1. Buat cluster gratis di [MongoDB Atlas](https://www.mongodb.com/atlas) dan salin `MONGODB_URI`.
2. Di **Render** (`dashboard.render.com`) → **New +** → **Blueprint** → pilih repo `Cipoy404/btn-bumi-kodya-asri-rt04`.
3. Masukkan environment variable `MONGODB_URI` saat diminta → klik **Apply**.
4. Link publik HTTPS permanen langsung aktif dengan database **MongoDB**!
