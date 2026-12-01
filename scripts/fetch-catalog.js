#!/usr/bin/env node
/**
 * fetch-catalog.js — tarik katalog manhwa dari MangaDex API, simpan ke data/catalog.json
 * TIDAK scraping situs mana pun. Hanya memakai MangaDex API publik:
 *   GET https://api.mangadex.org/manga
 * Jalankan:  npm run fetch
 * Dijadwalkan harian lewat scripts/refresh-catalog.sh (cron).
 *
 * Model per judul:
 * { id, title, altTitle, description, status, year, tags[], rating, followedCount,
 *   coverUrl, updatedAt, externalOnly?, externalLinks? }
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'data', 'catalog.json');
const API = 'https://api.mangadex.org/manga';
const UA = { 'User-Agent': 'ManhwaKunai/1.0 (catalog fetcher; contact: admin@manhwakunai.example.com)' };

async function fetchJson(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`MangaDex ${res.status} untuk ${url}`);
  return res.json();
}

function pickTitle(attr) {
  // Judul Indonesia dulu kalau ada, lalu Inggris, lalu judul asli.
  const t = attr.title || {};
  return t.id || t.en || t['en'] || Object.values(t)[0] || 'Tanpa Judul';
}

function pickDescription(attr) {
  const d = attr.description || {};
  return d.id || d.en || Object.values(d)[0] || '';
}

// Judul berlisensi yang TIDAK punya chapter di MangaDex.
// Ditampilkan HANYA sebagai kartu tautan eksternal ke penerbit resmi —
// tidak ada chapter, tidak ada gambar chapter, tidak ada scraping.
const EXTERNAL_ONLY = [
  {
    id: 'external-solo-leveling',
    title: 'Solo Leveling',
    altTitle: 'Na Honjaman Level Up',
    description:
      'Sung Jinwoo, Hunter terlemah, mendapat kesempatan kedua lewat System misterius dan naik dari yang terlemah menjadi yang terkuat.',
    status: 'completed',
    year: 2018,
    tags: ['Action', 'Fantasy', 'Adventure'],
    rating: 9.3,
    followedCount: 0,
    coverUrl: '',
    updatedAt: '',
    externalOnly: true,
    externalLinks: [
      { label: 'Baca resmi di Tapas', url: 'https://tapas.io/series/solo-leveling' },
      { label: 'KakaoPage (resmi)', url: 'https://page.kakao.com/' },
      { label: 'Yen Press (edisi cetak / digital)', url: 'https://yenpress.com/series/solo-leveling' }
    ]
  }
];

async function main() {
  const params = new URLSearchParams({
    limit: '100',
    offset: '0',
    'originalLanguage[]': 'ko',
    'contentRating[]': 'safe',
    'contentRating[]': 'suggestive',
    'order[followedCount]': 'desc',
    'includes[]': 'cover_art'
  });
  // MangaDex memakai key berulang; bangun query secara manual agar semua
  // contentRating[] dan includes[] terkirim.
  const qs = [
    'limit=100', 'offset=0',
    'originalLanguage[]=ko',
    'contentRating[]=safe', 'contentRating[]=suggestive',
    'order[followedCount]=desc',
    'includes[]=cover_art'
  ].join('&');
  console.log('Mengambil katalog dari MangaDex…');
  const json = await fetchJson(`${API}?${qs}`);
  void params;
  const titles = [];
  for (const item of json.data || []) {
    const a = item.attributes || {};
    const coverRel = (item.relationships || []).find(r => r.type === 'cover_art');
    const fileName = coverRel && coverRel.attributes ? coverRel.attributes.fileName : '';
    const coverUrl = fileName
      ? `https://uploads.mangadex.org/covers/${item.id}/${fileName}.256.jpg`
      : '';
    const tags = (a.tags || [])
      .map(t => (t.attributes && t.attributes.name && t.attributes.name.en) || '')
      .filter(Boolean)
      .slice(0, 8);
    titles.push({
      id: item.id,
      title: pickTitle(a),
      altTitle: ((a.altTitles || []).map(o => Object.values(o)[0]).filter(Boolean)[0]) || '',
      description: pickDescription(a).slice(0, 1200),
      status: a.status || 'unknown',
      year: a.year || null,
      tags,
      rating: null, // rating butuh endpoint /statistics — diisi 0 agar tidak mengarang angka
      followedCount: 0,
      coverUrl,
      updatedAt: a.updatedAt || '',
      externalOnly: false
    });
  }

  // Statistik (rating / pengikut) diambil terpisah, dalam 1 batch call.
  // Kalau gagal, katalog tetap tersimpan — rating dibiarkan null.
  try {
    const ids = titles.map(t => t.id);
    const statQs = ids.map(id => `manga[]=${encodeURIComponent(id)}`).join('&');
    const stats = await fetchJson(`https://api.mangadex.org/statistics/manga?${statQs}`);
    for (const t of titles) {
      const s = stats.statistics && stats.statistics[t.id];
      if (s) {
        t.rating = s.rating ? Math.round(s.rating.bayesian * 10) / 10 : null;
        t.followedCount = s.follows || 0;
      }
    }
    // Urutkan ulang menurut pengikut setelah statistik didapat.
    titles.sort((a, b) => (b.followedCount || 0) - (a.followedCount || 0));
  } catch (e) {
    console.warn('Statistik MangaDex gagal diambil, lanjut tanpa rating:', e.message);
  }

  const out = {
    generatedAt: new Date().toISOString(),
    source: 'MangaDex API (https://api.mangadex.org) — tanpa scraping',
    count: titles.length + EXTERNAL_ONLY.length,
    titles: [...EXTERNAL_ONLY, ...titles]
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`Tersimpan: ${OUT} — ${out.count} judul (${titles.length} dari MangaDex + ${EXTERNAL_ONLY.length} tautan eksternal)`);
}

main().catch(err => {
  console.error('GAGAL mengambil katalog:', err.message);
  // Jangan hapus katalog lama kalau ada — situs tetap jalan dari cache.
  if (fs.existsSync(OUT)) {
    console.log('Katalog lama dipertahankan, situs tetap bisa jalan.');
    process.exit(0);
  }
  process.exit(1);
});
