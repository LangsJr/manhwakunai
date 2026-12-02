'use strict';
/**
 * ManhwaKunai — versi Vercel (serverless).
 * Diadaptasi dari versi VPS (Express, Node 22). Tidak ada listen() / port —
 * Vercel memanggil app ini sebagai serverless function via api/index.js.
 *
 * Sumber data: MangaDex API publik + katalog lokal data/catalog.json.
 * TIDAK scraping komikindo.ch / komiku.org / situs lain.
 * Gambar chapter dimuat dari CDN MangaDex (at-home server), bukan diunduh
 * lalu di-host ulang.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const PORT = 'vercel';
const CATALOG_PATH = path.join(__dirname, '..', 'data', 'catalog.json');
const MD_API = 'https://api.mangadex.org';
const UA = { 'User-Agent': 'ManhwaKunai/1.0 (manhwakunai.example.com)' };

const app = express();
app.disable('x-powered-by');

// ---------- katalog lokal (cache) ----------
let catalogCache = { mtimeMs: 0, data: { titles: [], count: 0, generatedAt: '' } };
function loadCatalog() {
  try {
    const st = fs.statSync(CATALOG_PATH);
    if (st.mtimeMs !== catalogCache.mtimeMs) {
      const raw = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
      catalogCache = { mtimeMs: st.mtimeMs, data: raw };
    }
  } catch (e) {
    // Kalau katalog belum ada (mis. sebelum npm run fetch), pakai kosong —
    // halaman tetap render dengan pesan yang jelas, bukan crash.
    catalogCache.data = catalogCache.data.titles.length ? catalogCache.data : { titles: [], count: 0, generatedAt: '' };
  }
  return catalogCache.data;
}
function findTitle(id) {
  return loadCatalog().titles.find(t => t.id === id);
}

// ---------- cache MangaDex (in-memory, TTL 10 menit) ----------
const mdCache = new Map(); // key -> { at, value }
function mdGet(key) {
  const e = mdCache.get(key);
  if (e && Date.now() - e.at < 10 * 60 * 1000) return e.value;
  mdCache.delete(key);
  return null;
}
function mdSet(key, value) { mdCache.set(key, { at: Date.now(), value }); }

async function mdFetch(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`MangaDex ${res.status}`);
  return res.json();
}

// Daftar chapter: Bahasa Indonesia dulu, lalu Inggris (fallback).
// Mengembalikan [{ id, chapter, title, language, publishAt, group }]
async function getChapters(mangaId) {
  const key = 'feed:' + mangaId;
  const hit = mdGet(key);
  if (hit) return hit;
  // Tanpa filter contentRating di feed: manga-nya sendiri sudah difilter
  // safe/suggestive saat fetch katalog; filter di sini malah membuang
  // chapter yang sah (terbukti: 24 chapter vs 16 untuk satu judul yang sama).
  const qs = 'translatedLanguage[]=id&translatedLanguage[]=en'
    + '&limit=100&order[chapter]=desc&order[publishAt]=desc'
    + '&includes[]=scanlation_group';
  const json = await mdFetch(`${MD_API}/manga/${encodeURIComponent(mangaId)}/feed?${qs}`);
  const seen = new Map();
  for (const c of json.data || []) {
    const a = c.attributes || {};
    const num = (a.chapter || '').trim();
    const lang = a.translatedLanguage || 'en';
    // Satu nomor chapter cukup satu entri; utamakan Bahasa Indonesia.
    const k = num || c.id;
    if (!seen.has(k) || (seen.get(k).language !== 'id' && lang === 'id')) {
      const group = (c.relationships || []).find(r => r.type === 'scanlation_group');
      seen.set(k, {
        id: c.id, chapter: num, title: a.title || '',
        language: lang, publishAt: a.publishAt || '',
        group: (group && group.attributes && group.attributes.name) || ''
      });
    }
  }
  const list = [...seen.values()];
  // Urutkan menurun menurut nomor chapter (angka), lalu tanggal.
  list.sort((a, b) => (parseFloat(b.chapter) || 0) - (parseFloat(a.chapter) || 0)
    || new Date(b.publishAt) - new Date(a.publishAt));
  mdSet(key, list);
  return list;
}

async function getChapterPages(chapterId) {
  const key = 'pages:' + chapterId;
  const hit = mdGet(key);
  if (hit) return hit;
  const json = await mdFetch(`${MD_API}/at-home/server/${encodeURIComponent(chapterId)}`);
  const ch = json.chapter || {};
  // Kualitas penuh (/data/) dan hemat (/data-saver/) punya nama file BERBEDA
  // (saver adalah .jpg terkompresi, ~8x lebih kecil) — jangan tukar path-nya.
  // Reader memakai saver sebagai bawaan (cepat di koneksi lambat); kalau
  // keduanya kosong, chapter memang tidak punya gambar di MangaDex
  // (bukan gambar gagal dimuat) — penanganannya ada di rute /baca.
  const full = (ch.data && ch.data.length ? ch.data : ch.dataSaver || [])
    .map(f => `${json.baseUrl}/data/${ch.hash}/${f}`);
  const saver = (ch.dataSaver && ch.dataSaver.length ? ch.dataSaver : ch.data || [])
    .map(f => `${json.baseUrl}/data-saver/${ch.hash}/${f}`);
  const pages = full;
  const out = { pages, saverPages: saver, chapterTitle: '', hash: ch.hash || '' };
  mdSet(key, out);
  return out;
}

// ---------- helpers HTML ----------
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function statusLabel(s) {
  return { ongoing: 'Ongoing', completed: 'Completed', hiatus: 'Hiatus', cancelled: 'Dibatalkan' }[s] || (s || '-');
}
function coverImg(t, cls) {
  if (t.coverUrl) return `<img class="${cls}" src="${esc(t.coverUrl)}" alt="Cover ${esc(t.title)}" loading="lazy" onerror="this.style.display='none'">`;
  return `<div class="${cls} cover-kosong">📖<span>${esc(t.title)}</span></div>`;
}
// Tombol link-out ke Komiku / Komikindo — HANYA tautan keluar biasa.
// BUKAN scraping, BUKAN crawler, BUKAN fetch konten/chapter dari situs itu,
// bukan hotlink gambar mereka. Klik membuka situs tersebut di tab baru.
function linkOutBox(t) {
  const q = encodeURIComponent(t.title);
  return `<div class="kotak"><h2>🔗 Baca Juga di Situs Lain</h2>
<p class="sub">Tautan keluar — dibuka di tab baru. Konten di situs tersebut milik situs tersebut, bukan ManhwaKunai. ManhwaKunai tidak mengambil atau menyalin konten dari situs-situs ini.</p>
<p><a class="tombol tombol-gelap" href="https://komiku.org/?s=${q}" target="_blank" rel="noopener">Baca juga di Komiku ↗</a>
<a class="tombol tombol-gelap" href="https://komikindo.ch/?s=${q}" target="_blank" rel="noopener">Baca juga di Komikindo ↗</a></p></div>`;
}
function card(t) {
  const badge = t.externalOnly
    ? `<span class="badge badge-eksternal">Tautan Resmi</span>`
    : `<span class="badge">${esc(statusLabel(t.status))}</span>`;
  return `<a class="kartu" href="/judul/${esc(t.id)}">
    ${coverImg(t, 'kartu-cover')}
    <div class="kartu-info">${badge}
      <h3>${esc(t.title)}</h3>
      <p class="kartu-meta">${t.year ? esc(t.year) + ' · ' : ''}${esc((t.tags || []).slice(0, 3).join(', '))}</p>
      ${t.rating ? `<p class="kartu-rating">★ ${esc(t.rating)}</p>` : ''}
    </div></a>`;
}
const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0d0f14;color:#e8eaf0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;line-height:1.5}
a{color:inherit;text-decoration:none}
header{position:sticky;top:0;z-index:20;background:#12151d;border-bottom:1px solid #232838}
.nav{max-width:1180px;margin:0 auto;display:flex;gap:16px;align-items:center;padding:12px 16px;flex-wrap:wrap}
.logo{font-size:22px;font-weight:800;color:#fff}.logo span{color:#f5b301}
.nav a.menu{color:#c6cad6;font-size:14px}.nav a.menu:hover{color:#fff}
.cari{margin-left:auto;display:flex;gap:8px}
.cari input{background:#1c2130;border:1px solid #2c3347;color:#fff;border-radius:8px;padding:8px 10px;min-width:200px}
.cari button{background:#f5b301;border:0;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer}
main{max-width:1180px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:24px;margin:4px 0 12px}h2{font-size:20px;margin:28px 0 12px}
.sub{color:#9aa3b5;font-size:14px;margin-bottom:16px}
.fitur{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
.fitur .kartu:first-child{grid-column:span 2;grid-row:span 2}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
.kartu{display:block;background:#161a24;border:1px solid #232838;border-radius:12px;overflow:hidden}
.kartu:hover{border-color:#f5b301}
.kartu-cover{width:100%;height:230px;object-fit:cover;display:block;background:#222}
.cover-kosong{height:230px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:#1c2130;color:#9aa3b5;text-align:center;padding:12px;font-size:13px}
.kartu-info{padding:10px}
.kartu-info h3{font-size:14px;line-height:1.35;min-height:38px}
.kartu-meta{color:#9aa3b5;font-size:12px;margin-top:4px}
.kartu-rating{color:#f5b301;font-size:13px;font-weight:700;margin-top:4px}
.badge{display:inline-block;background:#26314d;color:#cdd7ff;font-size:11px;border-radius:999px;padding:2px 8px;margin-bottom:6px}
.badge-eksternal{background:#3a2b00;color:#f5b301}
.top10{list-style:none;background:#161a24;border:1px solid #232838;border-radius:12px;overflow:hidden}
.top10 li{display:flex;gap:12px;align-items:center;padding:10px 12px;border-bottom:1px solid #232838}
.top10 li:last-child{border-bottom:0}
.ranking{font-size:22px;font-weight:800;color:#f5b301;width:32px;text-align:center;flex:none}
.top10 img{width:48px;height:64px;object-fit:cover;border-radius:6px}
.top10 .t-judul{font-weight:700;font-size:14px}
.top10 .t-meta{color:#9aa3b5;font-size:12px}
.tab{display:inline-block;background:#1c2130;border:1px solid #2c3347;border-radius:999px;padding:6px 14px;margin:0 6px 8px 0;font-size:13px;color:#c6cad6}
.tab.aktif{background:#f5b301;color:#111;border-color:#f5b301;font-weight:700}
.detail{display:grid;grid-template-columns:220px 1fr;gap:20px}
.detail-cover{width:220px;border-radius:12px}
.kotak{background:#161a24;border:1px solid #232838;border-radius:12px;padding:16px;margin-top:16px}
.kotak-eksternal{border-color:#6b5300;background:#1d1805}
.tombol{display:inline-block;background:#f5b301;color:#111;font-weight:700;border-radius:8px;padding:10px 16px;margin:6px 8px 0 0}
.tombol-gelap{background:#1c2130;color:#fff;border:1px solid #2c3347}
.chapter{display:flex;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid #232838;font-size:14px}
.chapter:hover{background:#1c2130}
.bahasa{font-size:11px;background:#26314d;border-radius:999px;padding:2px 8px}
.reader{max-width:760px;margin:0 auto}
.reader img{width:100%;display:block;margin-bottom:4px;background:#161a24}
.nav-chapter{display:flex;justify-content:space-between;gap:10px;margin:16px 0;flex-wrap:wrap}
footer{border-top:1px solid #232838;color:#9aa3b5;text-align:center;padding:20px;font-size:13px}
.pesan{background:#1d1805;border:1px solid #6b5300;border-radius:12px;padding:16px;margin:16px 0}
@media(max-width:640px){.detail{grid-template-columns:1fr}.detail-cover{width:160px}.cari{margin-left:0;width:100%}.cari input{flex:1}}
`;
function layout(title, body, active) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — ManhwaKunai</title>
<meta name="description" content="ManhwaKunai — baca manhwa berbahasa Indonesia. Data dari MangaDex.">
<style>${CSS}</style></head><body>
<header><nav class="nav">
<a class="logo" href="/">Manhwa<span>Kunai</span></a>
<a class="menu" href="/">Beranda</a>
<a class="menu" href="/daftar">Daftar Manhwa</a>
<a class="menu" href="/daftar?sort=populer">Populer</a>
<a class="menu" href="/daftar?sort=terbaru">Terbaru</a>
<form class="cari" action="/daftar" method="get"><input name="q" placeholder="Cari judul…" aria-label="Cari judul"><button type="submit">Cari</button></form>
</nav></header>
<main>${body}</main>
<footer>ManhwaKunai — baca manhwa berbahasa Indonesia.<br>
Data judul, cover, dan chapter dari <a href="https://mangadex.org" style="text-decoration:underline">MangaDex</a>.
Judul berlisensi hanya ditautkan ke penerbit resmi. Bukan situs scraping.</footer>
</body></html>`;
}

// ---------- routes ----------
app.get('/healthz', (req, res) => res.json({ ok: true, app: 'manhwakunai', port: PORT }));

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send('User-agent: *\nAllow: /\nSitemap: /sitemap.xml\n');
});

app.get('/sitemap.xml', (req, res) => {
  const { titles } = loadCatalog();
  const host = req.get('host') || 'manhwakunai.example.com';
  const proto = req.get('x-forwarded-proto') || 'https';
  const urls = titles.filter(t => !t.externalOnly).slice(0, 200)
    .map(t => `  <url><loc>${proto}://${host}/judul/${esc(t.id)}</loc></url>`).join('\n');
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`);
});

app.get('/api/catalog', (req, res) => res.json(loadCatalog()));

app.get('/api/manga/:id/chapters', async (req, res) => {
  const t = findTitle(req.params.id);
  if (!t) return res.status(404).json({ error: 'Judul tidak ditemukan' });
  if (t.externalOnly) return res.json({ id: t.id, externalOnly: true, chapters: [] });
  try { res.json({ id: t.id, chapters: await getChapters(t.id) }); }
  catch (e) { res.status(502).json({ error: 'MangaDex sedang tidak bisa dihubungi, coba lagi nanti.' }); }
});

app.get('/', (req, res) => {
  const { titles, generatedAt } = loadCatalog();
  const biasa = titles.filter(t => !t.externalOnly);
  const populer = [...biasa].sort((a, b) => (b.followedCount || 0) - (a.followedCount || 0));
  const terbaru = [...biasa].sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  const semuaGenre = [...new Set(biasa.flatMap(t => t.tags || []))].sort();
  const genrePopuler = ['Action', 'Fantasy', 'Romance', 'Adventure', 'Comedy', 'Drama', 'Supernatural', 'Mystery']
    .filter(g => semuaGenre.includes(g));
  const kosong = titles.length === 0;
  const body = `
<h1>Baca Manhwa Bahasa Indonesia</h1>
<p class="sub">${kosong
    ? 'Katalog belum dibuat — jalankan <code>npm run fetch</code> di server, lalu refresh halaman ini.'
    : `${titles.length} judul dari MangaDex · diperbarui ${esc(generatedAt ? new Date(generatedAt).toLocaleString('id-ID') : '-')}. Chapter Bahasa Indonesia diutamakan, Inggris sebagai cadangan.`}</p>

<h2>⭐ Featured</h2>
<div class="grid fitur">${populer.slice(0, 5).map(card).join('') || '<p>Belum ada data.</p>'}</div>

<h2>🔥 Top 10 Populer</h2>
<ol class="top10">${populer.slice(0, 10).map((t, i) => `<li><span class="ranking">${i + 1}</span>
  ${t.coverUrl ? `<img src="${esc(t.coverUrl)}" alt="" loading="lazy">` : ''}
  <div><a class="t-judul" href="/judul/${esc(t.id)}">${esc(t.title)}</a>
  <div class="t-meta">${t.rating ? '★ ' + esc(t.rating) + ' · ' : ''}${esc(statusLabel(t.status))}${t.year ? ' · ' + esc(t.year) : ''}</div></div></li>`).join('')}</ol>

<h2>🏷️ Genre</h2>
<div>${genrePopuler.map(g => `<a class="tab" href="/daftar?genre=${encodeURIComponent(g)}">${esc(g)}</a>`).join('')}
<a class="tab" href="/daftar">Semua Genre →</a></div>

<h2>🆕 Terbaru Diperbarui</h2>
<div class="grid">${terbaru.slice(0, 18).map(card).join('') || '<p>Belum ada data.</p>'}</div>
<p style="margin-top:16px"><a class="tombol" href="/daftar">Lihat Semua Manhwa →</a></p>`;
  res.send(layout('Beranda', body));
});

app.get('/daftar', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const genre = String(req.query.genre || '');
  const status = String(req.query.status || '');
  const sort = String(req.query.sort || 'populer');
  let list = loadCatalog().titles.filter(t => !t.externalOnly);
  if (q) list = list.filter(t => (t.title + ' ' + (t.altTitle || '') + ' ' + (t.tags || []).join(' ')).toLowerCase().includes(q));
  if (genre) list = list.filter(t => (t.tags || []).includes(genre));
  if (status) list = list.filter(t => t.status === status);
  if (sort === 'terbaru') list = [...list].sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
  else if (sort === 'judul') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  else if (sort === 'rating') list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else list = [...list].sort((a, b) => (b.followedCount || 0) - (a.followedCount || 0));
  const semuaGenre = [...new Set(loadCatalog().titles.flatMap(t => t.tags || []))].sort();
  const body = `
<h1>Daftar Manhwa</h1>
<p class="sub">${list.length} judul ditemukan${q ? ` untuk “${esc(q)}”` : ''}${genre ? ` · genre ${esc(genre)}` : ''}.</p>
<div>
  <a class="tab ${!genre ? 'aktif' : ''}" href="/daftar">Semua</a>
  ${['Action', 'Fantasy', 'Romance', 'Adventure', 'Comedy', 'Drama', 'Supernatural', 'Mystery', 'Horror', 'Thriller', 'Slice of Life'].filter(g => semuaGenre.includes(g)).map(g => `<a class="tab ${genre === g ? 'aktif' : ''}" href="/daftar?genre=${encodeURIComponent(g)}${q ? '&q=' + encodeURIComponent(q) : ''}">${esc(g)}</a>`).join('')}
</div>
<div style="margin:8px 0 16px">
  <a class="tab ${sort === 'populer' ? 'aktif' : ''}" href="/daftar?sort=populer">Populer</a>
  <a class="tab ${sort === 'terbaru' ? 'aktif' : ''}" href="/daftar?sort=terbaru">Terbaru</a>
  <a class="tab ${sort === 'rating' ? 'aktif' : ''}" href="/daftar?sort=rating">Rating</a>
  <a class="tab ${sort === 'judul' ? 'aktif' : ''}" href="/daftar?sort=judul">A–Z</a>
  <a class="tab ${status === 'ongoing' ? 'aktif' : ''}" href="/daftar?status=ongoing">Ongoing</a>
  <a class="tab ${status === 'completed' ? 'aktif' : ''}" href="/daftar?status=completed">Completed</a>
</div>
<div class="grid">${list.map(card).join('') || '<p>Tidak ada hasil. Coba kata kunci lain.</p>'}</div>`;
  res.send(layout('Daftar Manhwa', body));
});

app.get('/judul/:id', async (req, res) => {
  const t = findTitle(req.params.id);
  if (!t) return res.status(404).send(layout('Tidak Ditemukan', '<h1>Judul tidak ditemukan</h1><p><a href="/daftar">← Kembali ke daftar</a></p>'));
  if (t.externalOnly) {
    const body = `<p><a href="/">← Beranda</a></p>
<div class="detail"><div>${coverImg(t, 'detail-cover')}</div>
<div><h1>${esc(t.title)}</h1><p class="sub">${esc(t.altTitle || '')}</p>
<p>${esc(statusLabel(t.status))}${t.year ? ' · ' + esc(t.year) : ''} · ${esc((t.tags || []).join(', '))}</p>
<p style="margin-top:10px">${esc(t.description)}</p></div></div>
<div class="kotak kotak-eksternal"><h2>🔗 Hanya Tautan Resmi</h2>
<p>Judul ini berlisensi dan tidak menyediakan chapter gratis di MangaDex, jadi ManhwaKunai <b>tidak menampilkannya sebagai bacaan di sini</b>. Silakan baca lewat penerbit resmi:</p>
<p>${(t.externalLinks || []).map(l => `<a class="tombol" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('')}</p></div>
${linkOutBox(t)}`;
    return res.send(layout(t.title, body));
  }
  let chapters = [], mdError = '';
  try { chapters = await getChapters(t.id); }
  catch (e) { mdError = 'Daftar chapter sedang tidak bisa dimuat dari MangaDex. Coba lagi beberapa menit lagi.'; }
  const idCh = chapters.filter(c => c.language === 'id');
  const enCh = chapters.filter(c => c.language !== 'id');
  const first = chapters.length ? chapters[chapters.length - 1] : null; // chapter pertama (paling lama)
  const latest = chapters[0] || null;
  const chapterRow = c => `<a class="chapter" href="/baca/${esc(t.id)}/${esc(c.id)}">
    <span>Chapter ${esc(c.chapter || '?')}${c.title ? ' — ' + esc(c.title) : ''}</span>
    <span><span class="bahasa">${esc(c.language === 'id' ? 'ID' : 'EN')}</span> ${c.publishAt ? esc(new Date(c.publishAt).toLocaleDateString('id-ID')) : ''}</span></a>`;
  const body = `<p><a href="/">← Beranda</a> · <a href="/daftar">Daftar</a></p>
<div class="detail"><div>${coverImg(t, 'detail-cover')}</div>
<div><h1>${esc(t.title)}</h1><p class="sub">${esc(t.altTitle || '')}</p>
<p>${t.rating ? '★ ' + esc(t.rating) + ' · ' : ''}${esc(statusLabel(t.status))}${t.year ? ' · ' + esc(t.year) : ''}${t.followedCount ? ' · ' + Number(t.followedCount).toLocaleString('id-ID') + ' pengikut' : ''}</p>
<p style="margin-top:8px">${esc((t.tags || []).join(' · '))}</p>
<p style="margin-top:10px">${esc(t.description)}</p>
<p>${latest ? `<a class="tombol" href="/baca/${esc(t.id)}/${esc(latest.id)}">Baca Chapter ${esc(latest.chapter)} (Terbaru)</a>` : ''}
${first ? `<a class="tombol tombol-gelap" href="/baca/${esc(t.id)}/${esc(first.id)}">Mulai dari Chapter ${esc(first.chapter)}</a>` : ''}</p>
</div></div>
${mdError ? `<div class="pesan">${esc(mdError)}</div>` : ''}
${linkOutBox(t)}
${chapters.length === 0 && !mdError ? `<div class="kotak kotak-eksternal"><h2>🔗 Chapter Tidak Tersedia di Sini</h2>
<p>Judul ini tidak menyediakan chapter di MangaDex (kemungkinan berlisensi). ManhwaKunai tidak menampilkan chapter bajakan — silakan baca lewat penerbit resmi atau cari judul lain.</p>
<p><a class="tombol" href="https://mangadex.org/title/${esc(t.id)}" target="_blank" rel="noopener">Lihat di MangaDex ↗</a></p></div>` : ''}
${idCh.length ? `<div class="kotak"><h2>Chapter Bahasa Indonesia (${idCh.length})</h2>${idCh.map(chapterRow).join('')}</div>` : ''}
${enCh.length ? `<div class="kotak"><h2>Chapter Bahasa Inggris — cadangan (${enCh.length})</h2><p class="sub">Ditampilkan karena belum ada versi Indonesianya untuk chapter ini.</p>${enCh.map(chapterRow).join('')}</div>` : ''}`;
  res.send(layout(t.title, body));
});

app.get('/baca/:mangaId/:chapterId', async (req, res) => {
  const t = findTitle(req.params.mangaId);
  if (!t || t.externalOnly) return res.status(404).send(layout('Tidak Ditemukan', '<h1>Chapter tidak tersedia</h1><p>Judul ini hanya ditautkan ke penerbit resmi.</p><p><a href="/">← Beranda</a></p>'));
  let chapters = [];
  try { chapters = await getChapters(t.id); } catch (e) { /* tetap coba muat halaman */ }
  const cur = chapters.find(c => c.id === req.params.chapterId);
  const idx = chapters.findIndex(c => c.id === req.params.chapterId);
  // chapters urut menurun: idx-1 = chapter lebih baru, idx+1 = chapter lebih lama.
  const next = idx > 0 ? chapters[idx - 1] : null;
  const prev = idx >= 0 && idx < chapters.length - 1 ? chapters[idx + 1] : null;
  let pages = [];
  let saverPages = [];
  try { ({ pages, saverPages } = await getChapterPages(req.params.chapterId)); }
  catch (e) {
    return res.status(502).send(layout('Chapter Gagal Dimuat',
      `<h1>${esc(t.title)} — Chapter ${esc(cur ? cur.chapter : '?')}</h1>
       <div class="pesan">Gambar chapter sedang tidak bisa dimuat dari MangaDex. Coba lagi beberapa menit lagi.</div>
       <p><a href="/judul/${esc(t.id)}">← Kembali ke detail</a></p>`));
  }
  const body = `<p><a href="/judul/${esc(t.id)}">← ${esc(t.title)}</a></p>
<h1>${esc(t.title)} — Chapter ${esc(cur ? cur.chapter : '?')}${cur && cur.title ? ' — ' + esc(cur.title) : ''}</h1>
<p class="sub">${cur ? `Bahasa: ${cur.language === 'id' ? 'Indonesia' : 'Inggris'}${cur.group ? ' · ' + esc(cur.group) : ''} · ` : ''}Gambar dimuat dari CDN MangaDex.</p>
<p><button class="tombol tombol-gelap" id="btn-kualitas" type="button">📶 Mode Hemat aktif — tap untuk Kualitas Penuh</button>
<span class="sub"> Mode Hemat memuat gambar terkompresi (~8x lebih kecil), jauh lebih cepat di koneksi lambat.</span></p>
<script>
function __mkImgErr(img){var s=img.getAttribute('data-saver');if(img.dataset.mode==='full'&&s&&img.src!==s&&!img.dataset.fellBack){img.dataset.fellBack='1';img.dataset.mode='saver';img.src=s;return;}img.style.display='none';}
document.getElementById('btn-kualitas').addEventListener('click',function(){var b=this;var toFull=b.dataset.mode!=='full';document.querySelectorAll('.reader img').forEach(function(img){img.src=toFull?(img.getAttribute('data-full')||img.src):(img.getAttribute('data-saver')||img.src);img.dataset.mode=toFull?'full':'saver';img.style.display='';});b.dataset.mode=toFull?'full':'saver';b.textContent=toFull?'🖼️ Kualitas Penuh aktif — tap untuk Mode Hemat':'📶 Mode Hemat aktif — tap untuk Kualitas Penuh';});
</script>
<div class="nav-chapter">
  ${prev ? `<a class="tombol tombol-gelap" href="/baca/${esc(t.id)}/${esc(prev.id)}">← Chapter ${esc(prev.chapter)}</a>` : '<span></span>'}
  ${next ? `<a class="tombol" href="/baca/${esc(t.id)}/${esc(next.id)}">Chapter ${esc(next.chapter)} →</a>` : `<a class="tombol" href="/judul/${esc(t.id)}">Kembali ke Detail</a>`}
</div>
${pages.length === 0 ? `<div class="kotak kotak-eksternal"><h2>📖 Chapter Ini Tidak Ada Gambar di MangaDex</h2>
<p>MangaDex mengembalikan daftar gambar kosong untuk chapter ini — kemungkinan chapternya sudah dihapus atau tidak pernah diunggah di sana. Ini bukan salah koneksi kamu, dan bukan gambar yang gagal dimuat.</p>
<p>Coba chapter lain dari judul ini, atau baca lewat situs lain:</p>
<p><a class="tombol tombol-gelap" href="https://komiku.org/?s=${encodeURIComponent(t.title)}" target="_blank" rel="noopener">Baca juga di Komiku ↗</a>
<a class="tombol tombol-gelap" href="https://komikindo.ch/?s=${encodeURIComponent(t.title)}" target="_blank" rel="noopener">Baca juga di Komikindo ↗</a></p></div>`
: `<div class="reader">${pages.map((p, i) => { const s = saverPages[i] || p; return `<img src="${esc(s)}" data-full="${esc(p)}" data-saver="${esc(s)}" data-mode="saver" alt="Halaman ${i + 1}" loading="lazy" referrerpolicy="no-referrer" onerror="__mkImgErr(this)">`; }).join('')}</div>`}
<div class="nav-chapter">
  ${prev ? `<a class="tombol tombol-gelap" href="/baca/${esc(t.id)}/${esc(prev.id)}">← Chapter ${esc(prev.chapter)}</a>` : '<span></span>'}
  ${next ? `<a class="tombol" href="/baca/${esc(t.id)}/${esc(next.id)}">Chapter ${esc(next.chapter)} →</a>` : `<a class="tombol" href="/judul/${esc(t.id)}">Kembali ke Detail</a>`}
</div>`;
  res.send(layout(`${t.title} Chapter ${cur ? cur.chapter : ''}`, body));
});

app.use((req, res) => res.status(404).send(layout('Tidak Ditemukan', '<h1>Halaman tidak ditemukan</h1><p><a href="/">← Kembali ke Beranda</a></p>')));

// Vercel serverless: jangan listen(). Vercel memanggil app ini.
// Kalau dijalankan langsung dengan `node api/index.js` untuk tes lokal, baru listen.
if (require.main === module) {
  const port = parseInt(process.env.PORT || '3000', 10);
  app.listen(port, () => console.log(`ManhwaKunai (Vercel dev) jalan di http://localhost:${port} (katalog: ${loadCatalog().count} judul)`));
}
module.exports = app;
