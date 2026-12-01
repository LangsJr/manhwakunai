# Deploy ManhwaKunai ke Vercel

ManhDes tetap di VPS kamu. ManhwaKunai jalan terpisah di Vercel — tidak saling ganggu, tidak perlu Nginx / PM2 / certbot.

> **Sumber data: MangaDex API saja. Tidak ada scraping.**
> Judul, cover, dan chapter dari MangaDex. Tombol “Baca juga di Komiku / Komikindo” di halaman detail hanya tautan keluar, bukan scraping.

## 0. Yang perlu disiapkan

1. Akun GitHub (gratis) dan akun Vercel (gratis, daftar pakai GitHub).
2. Folder ini: `manhwakunai-vercel/`.

## 1. Push ke GitHub

Dari laptop/PC kamu:

```bash
cd manhwakunai-vercel
git init
git add .
git commit -m "ManhwaKunai versi Vercel"
git branch -M main
git remote add origin https://github.com/LangsJr/manhwakunai.git
git push -u origin main
```

Kalau repo `LangsJr/manhwakunai` belum ada, buat dulu di github.com/new — namanya `manhwakunai`, Public, **jangan** centang “Add a README” (nanti bentrok).

## 2. Import di Vercel

1. Buka https://vercel.com/new — pilih repo `LangsJr/manhwakunai` → **Import**.
2. Framework Preset: pilih **Other**.
3. Root Directory: biarkan `/` (root project ini).
4. Build Command: kosongkan / biarkan default. Output Directory: biarkan default.
5. Environment Variables: **tidak ada yang wajib**.
6. Klik **Deploy**. Tunggu 1–2 menit.

Setelah selesai, Vercel memberi URL, misalnya `https://manhwakunai.vercel.app`. Buka URL itu dan cek:
- Beranda menampilkan “ManhwaKunai” dan daftar judul
- Klik satu kartu → halaman detail terbuka
- Klik satu chapter → reader terbuka

## 3. Domain sendiri (opsional, tapi disarankan)

Misalnya `kunai.manhdes.biz.id`:

1. Di Vercel: Project → **Settings → Domains** → tambah `kunai.manhdes.biz.id`.
2. Di Cloudflare (tempat DNS `manhdes.biz.id`): buat record **CNAME**:
   - Name: `kunai`
   - Target: `cname.vercel-dns.com.`
   - Proxy: matikan dulu (DNS only, awan abu-abu) saat verifikasi, setelah SSL aktif boleh dinyalakan lagi.
3. Tunggu 5–30 menit. SSL diurus otomatis oleh Vercel.

## 4. Refresh katalog harian

Refresh otomatis lewat GitHub Actions (`.github/workflows/refresh-catalog.yml`):
- Setiap hari jam 03:00 WIB, Action menjalankan `npm run fetch`, commit `data/catalog.json` kalau berubah, dan push.
- Setiap push memicu redeploy otomatis di Vercel.
- Mau refresh manual: di GitHub buka **Actions → Refresh katalog ManhwaKunai → Run workflow**.

> **Catatan 2026-12-02:** file workflow itu belum ikut ter-push ke GitHub karena token GitHub yang dipakai Kavi tidak punya scope `workflow` — GitHub menolak push file `.github/workflows/` dari token itu. File-nya ada di folder lokal ini. Tambahkan manual lewat web GitHub: di repo buka **Add file → Create new file**, path `.github/workflows/refresh-catalog.yml`, salin isi file lokal itu, lalu **Commit**. Setelah itu refresh harian jalan otomatis.

## Troubleshooting

- **Deploy gagal / 500:** buka Vercel → Deployments → klik deployment yang gagal → lihat **Function Logs**. Penyebab paling umum: `data/catalog.json` tidak ikut ter-push.
- **Halaman 404 untuk semua rute:** pastikan `vercel.json` ada di root dan berisi rewrite ke `/api/index.js`.
- **Chapter tidak muncul untuk sebagian judul:** itu keterbatasan MangaDex (tidak semua judul punya chapter Bahasa Indonesia). Halaman detail tetap tampil dengan kotak “Chapter Tidak Tersedia di Sini” + tombol link-out.
- **Mau kembali ke VPS:** paket VPS-nya tetap ada di `~/workspace/manhwakunai-vps/` dengan `DEPLOY.md`-nya — tidak perlu membangun ulang.
