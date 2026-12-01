# ManhwaKunai — versi Vercel

Situs baca manhwa berbahasa Indonesia, versi Vercel (serverless) dari paket VPS.

- **Data:** MangaDex API saja. Tidak ada scraping komiku.org / komikindo.ch.
  Di halaman detail ada tombol link-out “Baca juga di Komiku” dan “Baca juga di Komikindo” — tautan keluar biasa, bukan scraping.
- **Katalog:** 101 judul di `data/catalog.json` (100 dari MangaDex + 1 tautan eksternal Solo Leveling). Direfresh harian lewat GitHub Actions (`.github/workflows/refresh-catalog.yml`), Vercel redeploy otomatis tiap ada push.
- **Rute:** `/` (beranda), `/daftar`, `/judul/:id`, `/baca/:mangaId/:chapterId`, `/api/catalog`, `/healthz`, `/robots.txt`, `/sitemap.xml`
- **Jalankan lokal:** `npm install && npm start` — lalu buka http://localhost:3000

Lihat [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md) untuk langkah deploy ke Vercel.
