# Aplikasi BTN Bumi Kodya Asri RT 04

Aplikasi manajemen lingkungan perumahan RT 04 dengan backend **Python 3** + database **SQLite3** (tanpa dependency eksternal), lengkap dengan autentikasi berbasis role (Admin RT & Warga), **Manajemen Jalan & Pengelompokan Nomor Rumah**, iuran/tagihan, sumbangan, kas, wajib lapor tamu, dan pengumuman warga.

## Jalankan di Lokal

```bash
python3 server.py
```

Buka di browser: `http://127.0.0.1:4173`
- **PIN Admin awal**: `0404` (segera ubah di menu Pengaturan).

---

## Cara Publikasi Online (Gratis & Permanen)

### Langkah 1 — Push ke GitHub
Buat repositori baru di GitHub (misalnya `btn-bumi-kodya-asri-rt04`), lalu jalankan perintah berikut di folder proyek ini:

```bash
git remote add origin https://github.com/USERNAME_ANDA/btn-bumi-kodya-asri-rt04.git
git branch -M main
git push -u origin main
```

### Langkah 2 — Pilih Platform Deploy

#### Opsi A: Render (Paling Mudah)
1. Buka [https://dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint** (atau **Web Service**).
2. Hubungkan repositori GitHub `btn-bumi-kodya-asri-rt04`.
3. Render otomatis membaca `render.yaml` (`Start Command: python3 server.py`, Health Check: `/api/health`).
4. Klik **Deploy** → dalam ~1 menit Anda akan mendapat link publik HTTPS (mis. `https://btn-bumi-kodya-asri-rt04.onrender.com`).
> **Catatan Penyimpanan Permanen:** Pada paket gratis Render, filesystem dapat ter-reset saat redeploy. Untuk penyimpanan SQLite 100% permanen di Render, tambahkan **Persistent Disk** di `/data` dan ubah env `DATA_DIR=/data` (atau gunakan Railway / Fly.io dengan volume `/data`).

#### Opsi B: Railway (Mendukung Volume Permanen)
1. Buka [https://railway.app](https://railway.app) → **New Project** → **Deploy from GitHub repo**.
2. Pilih `btn-bumi-kodya-asri-rt04` (otomatis mendeteksi `Dockerfile` / `Procfile`).
3. Tambahkan **Volume** yang di-mount ke `/data` agar database SQLite `btn_rt04.db` tersimpan permanen.
4. Klik **Settings → Networking → Generate Domain** untuk mendapatkan link publik HTTPS.

#### Opsi C: Fly.io (Region Singapura `sin` + Volume Permanen)
```bash
fly launch --copy-config
fly volumes create btn_rt04_data --region sin --size 1
fly deploy
```
