#!/bin/bash
# refresh-catalog.sh — refresh harian katalog ManhwaKunai.
# Dipanggil cron setiap hari 03:00 WIB (lihat DEPLOY.md).
# Dijalankan dari /var/www/manhwakunai di VPS; di laptop/PC, jalankan dari folder proyek.
set -e
cd "$(dirname "$0")/.."
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Refresh katalog ManhwaKunai…"
node scripts/fetch-catalog.js
# Muat ulang PM2 agar server membaca katalog baru (tanpa downtime lama).
if command -v pm2 >/dev/null 2>&1; then
  pm2 reload manhwakunai || pm2 restart manhwakunai || true
fi
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Selesai."
