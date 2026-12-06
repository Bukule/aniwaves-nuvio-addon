'use strict';
/**
 * aniwaves.org scraper.
 *
 * A katalógus a https://aniwaves.org/filter-index.json fájlból jön (kb. 8000 cím),
 * az adatlap és a lejátszó adatai pedig a /watch/{slug}/ HTML-ből.
 * A tényleges videó a play.aniwaves.org → MegaPlay láncon keresztül érhető el,
 * ezt a resolve.js oldja fel.
 */
const { load } = require('cheerio');

const BASE = process.env.ANIWAVES_BASE || 'https://aniwaves.org';
const IMG = process.env.ANIWAVES_IMG || 'https://img.aniwaves.org';
const UA = process.env.ANIWAVES_UA ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

const INDEX_TTL_MS = Number(process.env.INDEX_TTL_MS || 6 * 60 * 60_000);
const WATCH_TTL_MS = Number(process.env.WATCH_TTL_MS || 10 * 60_000);

const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror',
  'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance',
  'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'
];

async function request(url, { headers = {}, timeout = 20_000 } = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'en-US,en;q=0.9',
      ...headers
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res;
}

async function text(url, options) {
  return (await request(url, options)).text();
}

async function json(url, options) {
  return (await request(url, options)).json();
}

// ---------------------------------------------------------------------------
// Név-normalizálás és egyezés
// ---------------------------------------------------------------------------

function normalize(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]+/g, ' ')
    .trim();
}

function yearOf(item) {
  const m = /\b(19|20)\d{2}\b/.exec(String(item && item.y || ''));
  return m ? m[0] : null;
}

// ---------------------------------------------------------------------------
// filter-index.json
// ---------------------------------------------------------------------------

const indexState = { items: null, at: 0, promise: null };

function prepareItem(raw) {
  const item = {
    s: String(raw.s || '').trim(),
    n: String(raw.n || '').trim(),
    j: String(raw.j || '').trim(),
    an: Array.isArray(raw.an) ? raw.an.map(String) : [],
    g: Array.isArray(raw.g) ? raw.g.map(String) : [],
    y: String(raw.y || ''),
    se: String(raw.se || ''),
    f: String(raw.f || 'TV'),
    st: String(raw.st || ''),
    r: String(raw.r || ''),
    sc: Number(raw.sc) || 0,
    sb: Number(raw.sb) || 0,
    le: String(raw.le || ''),
    ca: String(raw.ca || ''),
    rd: String(raw.rd || '')
  };
  item.type = item.f === 'Movie' ? 'movie' : 'series';
  item.norm = normalize(item.n);
  item.search = normalize([item.n, item.j, ...item.an].join(' '));
  item.rawSearch = [item.n, item.j, ...item.an].join(' ').toLowerCase();
  return item;
}

async function getIndex(force = false) {
  if (!force && indexState.items && Date.now() - indexState.at < INDEX_TTL_MS) {
    return indexState.items;
  }
  if (indexState.promise) return indexState.promise;
  indexState.promise = (async () => {
    const data = await json(BASE + '/filter-index.json', { timeout: 60_000 });
    if (!Array.isArray(data)) throw new Error('filter-index.json: unexpected payload');
    const seen = new Set();
    const items = [];
    for (const raw of data) {
      const item = prepareItem(raw || {});
      if (!item.s || !item.n || seen.has(item.s)) continue;
      seen.add(item.s);
      items.push(item);
    }
    items.sort((a, b) => String(b.le || b.ca || b.rd || '').localeCompare(String(a.le || a.ca || a.rd || '')));
    indexState.items = items;
    indexState.at = Date.now();
    console.log('[aniwaves] filter-index betöltve:', items.length, 'cím');
    return items;
  })().finally(() => { indexState.promise = null; });
  try {
    return await indexState.promise;
  } catch (error) {
    if (indexState.items) {
      console.warn('[aniwaves] filter-index frissítés hiba, a régi lista marad:', error.message);
      return indexState.items;
    }
    throw error;
  }
}

function matchesType(item, type) {
  return type === 'movie' ? item.type === 'movie' : item.type === 'series';
}

function searchIndex(items, query, type) {
  const q = normalize(query);
  if (!q) return items.filter(item => matchesType(item, type));
  const rawQ = String(query).toLowerCase().trim();
  const tokens = q.split(' ').filter(Boolean);
  const out = [];
  for (const item of items) {
    if (!matchesType(item, type)) continue;
    const hay = item.search + ' ' + item.rawSearch;
    if (!tokens.every(token => hay.includes(token))) continue;
    out.push(item);
  }
  // Keresésnél a pontszám, majd az év számít.
  out.sort((a, b) => (b.sc - a.sc) || String(b.y).localeCompare(String(a.y)));
  return out;
}

function toCatalogMeta(item, type) {
  return {
    id: 'aniwaves:' + item.s,
    type,
    name: item.n,
    poster: `${IMG}/poster/w_360/h_480/${item.s}.webp`,
    posterShape: 'poster',
    ...(item.y ? { releaseInfo: item.y } : {}),
    ...(item.g.length ? { genres: item.g } : {})
  };
}

async function catalog(type, { search = '', genre = '', skip = 0 } = {}) {
  const items = await getIndex();
  let list = search ? searchIndex(items, search, type) : items.filter(item => matchesType(item, type));
  if (genre) {
    const g = normalize(genre);
    list = list.filter(item => item.g.some(value => normalize(value) === g));
  }
  const pageSize = 30;
  const start = Math.max(0, Number(skip) || 0);
  return list.slice(start, start + pageSize).map(item => toCatalogMeta(item, type));
}

// ---------------------------------------------------------------------------
// /watch/{slug}/ adatlap
// ---------------------------------------------------------------------------

const watchCache = new Map();

function parseIsoDuration(value) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(String(value || ''));
  if (!m) return undefined;
  const minutes = (Number(m[1]) || 0) * 60 + (Number(m[2]) || 0) + Math.round((Number(m[3]) || 0) / 60);
  return minutes > 0 ? `${minutes} min` : undefined;
}

function ldObjects($) {
  const out = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) out.push(...parsed);
      else if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch { /* elrontott JSON-LD – kihagyjuk */ }
  });
  return out;
}

function parseWatch(html, slug) {
  const $ = load(html);
  const objects = ldObjects($);
  const ld = objects.find(obj => {
    const kind = String((obj && obj['@type']) || '');
    return /^(TVSeries|Movie|TVSeason|VideoObject)$/i.test(kind);
  }) || {};

  const ogType = String($('meta[property="og:type"]').attr('content') || '');
  const ldKind = String(ld['@type'] || '');
  const type = /movie/i.test(ldKind) || /video\.movie/i.test(ogType) ? 'movie' : 'series';

  let title = String(ld.name || '').trim();
  if (!title) title = String($('h1').first().text() || '').trim();
  if (!title) {
    title = String($('meta[property="og:title"]').attr('content') || '').replace(/^Aniwave\s*[-–]\s*/i, '').replace(/\s*[–-]\s*Watch.*$/i, '').trim();
  }

  const description = String(ld.description || $('meta[name="description"]').attr('content') || '').trim() || undefined;
  const poster = String(ld.image || $('meta[property="og:image"]').attr('content') || '').trim() || undefined;
  const releaseInfo = String(ld.datePublished || '').slice(0, 4) || undefined;
  const genres = Array.isArray(ld.genre) ? ld.genre.map(String) : (ld.genre ? [String(ld.genre)] : []);
  const runtime = parseIsoDuration(ld.duration);
  const rating = ld.aggregateRating && ld.aggregateRating.ratingValue != null
    ? String(ld.aggregateRating.ratingValue) : undefined;

  const episodes = [];
  const seen = new Set();
  $('.eplist a[data-num]').each((_, el) => {
    const ep = Number($(el).attr('data-num'));
    if (!Number.isFinite(ep) || ep <= 0 || seen.has(ep)) return;
    seen.add(ep);
    const name = String(
      $(el).find('.d-title').first().text() ||
      $(el).attr('title') ||
      $(el).find('b').first().text() ||
      `Episode ${ep}`
    ).trim();
    episodes.push({ ep, name: name || `Episode ${ep}` });
  });
  episodes.sort((a, b) => a.ep - b.ep);

  // A lejátszó tokenje: const O="https://play.aniwaves.org",k="..."
  const token = (
    /play\.aniwaves\.org["']\s*,\s*k\s*=\s*["']([^"']+)["']/.exec(html) ||
    /\bk\s*=\s*["']([A-Za-z0-9_-]{30,})["']/.exec(html) ||
    []
  )[1] || null;

  const servers = [];
  $('button.sv-pill').each((_, el) => {
    if ($(el).attr('disabled') !== undefined) return;
    const value = Number($(el).attr('data-sv'));
    if (Number.isFinite(value) && value > 0 && !servers.includes(value)) servers.push(value);
  });
  if (!servers.length) servers.push(2);

  const langs = [];
  $('button.lang-pill').each((_, el) => {
    if ($(el).attr('disabled') !== undefined) return;
    const value = String($(el).attr('data-lang') || '').trim().toLowerCase();
    if (/^(sub|dub|ssub)$/.test(value) && !langs.includes(value)) langs.push(value);
  });
  if (!langs.length) langs.push('sub');

  return {
    slug,
    type,
    title: title || slug,
    description,
    poster,
    background: poster,
    releaseInfo,
    genres,
    runtime,
    imdbRating: rating,
    token,
    servers,
    langs: langs.includes('sub') ? ['sub', ...langs.filter(l => l !== 'sub')] : langs,
    episodes
  };
}

async function watchData(slug, { force = false } = {}) {
  const key = String(slug || '');
  const cached = watchCache.get(key);
  if (!force && cached && Date.now() - cached.at < WATCH_TTL_MS) return cached.data;
  const html = await text(`${BASE}/watch/${encodeURIComponent(key)}/`, {
    headers: { Referer: BASE + '/' },
    timeout: 25_000
  });
  const data = parseWatch(html, key);
  if (!data.title) throw new Error('az adatlap nem értelmezhető: ' + key);
  watchCache.set(key, { data, at: Date.now() });
  return data;
}

async function meta(type, slug) {
  const data = await watchData(slug);
  const base = {
    id: 'aniwaves:' + data.slug,
    type: data.type,
    name: data.title,
    poster: data.poster,
    background: data.background || data.poster,
    description: data.description,
    ...(data.releaseInfo ? { releaseInfo: data.releaseInfo } : {}),
    ...(data.genres.length ? { genres: data.genres } : {}),
    ...(data.runtime ? { runtime: data.runtime } : {}),
    ...(data.imdbRating ? { imdbRating: data.imdbRating } : {})
  };
  if (data.type === 'series' && data.episodes.length) {
    base.videos = data.episodes.map(ep => ({
      id: `aniwaves:${data.slug}:${ep.ep}`,
      season: 1,
      episode: ep.ep,
      name: ep.name,
      title: ep.name
    }));
  }
  return base;
}

// ---------------------------------------------------------------------------
// IMDb (tt…) → aniwaves slug
// ---------------------------------------------------------------------------

const cinemetaCache = new Map();

async function cinemeta(type, imdbId) {
  const key = type + ':' + imdbId;
  const cached = cinemetaCache.get(key);
  if (cached && Date.now() - cached.at < 6 * 60 * 60_000) return cached.meta;
  try {
    const payload = await json(`https://v3-cinemeta.strem.io/meta/${type}/${encodeURIComponent(imdbId)}.json`, { timeout: 12_000 });
    const meta = payload && payload.meta ? payload.meta : null;
    if (meta) cinemetaCache.set(key, { meta, at: Date.now() });
    return meta;
  } catch (error) {
    console.warn('[aniwaves] Cinemeta hiba', imdbId, error.message);
    return null;
  }
}

const MATCH_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'on', 'in', 'to', 'and', 'or', 'for', 'with', 'at',
  'by', 'from', 'is', 'it', 'its', 'this', 'that', 'his', 'her', 'their',
  's', 'movie', 'film', 'series', 'tv', 'ova', 'ona', 'special'
]);

const ANY_SEASON = /\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season)\b/;

function seasonPattern(number) {
  return new RegExp(`\\b(?:season\\s*${number}|${number}(?:st|nd|rd|th)\\s+season)\\b`);
}

// A címek végéről levágható általános minősítők ("The Movie", "Season 2", ...).
function cleanTitle(value) {
  return String(value || '')
    .replace(/\((?:[^)]*)\)/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\b(?:the\s+)?(?:movie|film|series|tv|ova|ona|special)\s*$/i, ' ')
    .replace(/^the\s+/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function genericSuffix(value) {
  const text = String(value || '').replace(/^[\s:–—-]+/, '').trim();
  return /^(?:the\s+)?(?:movie|film|series|tv|ova|ona|special|final season|season\s+\d+|\d+(?:st|nd|rd|th)\s+season|part\s+\d+)$/.test(text);
}

function contentTokens(value) {
  return [...new Set(String(value || '').split(' ').filter(token => token && !MATCH_STOPWORDS.has(token)))];
}

function diceCoefficient(left, right) {
  const a = new Set(left);
  const b = new Set(right);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection++;
  return (2 * intersection) / (a.size + b.size);
}

/**
 * Szigorú címegyeztetés. Csak teljes egyezést, általános toldalékkal
 * (movie/season/part) bővített egyezést, vagy nagyon magas token-átfedést
 * fogad el – így a "Succession" nem talál rá a "B: The Beginning Succession"
 * címre, és a "The Hunger Games" sem egy tetszőleges anime-filmre.
 */
function titleScore(item, qNorm, year, season) {
  const names = [item.norm, normalize(item.j), ...item.an.map(normalize)].filter(Boolean);
  const query = cleanTitle(qNorm);
  if (!query) return 0;
  const wantedSeason = Math.max(1, Number(season) || 1);
  const queryHasSeason = ANY_SEASON.test(query);
  const queryHasFinal = /\bfinal season\b/.test(query);
  let best = 0;

  for (const rawName of names) {
    const name = cleanTitle(rawName);
    if (!name) continue;
    const nameHasFinal = /\bfinal season\b/.test(name);
    if (wantedSeason > 1 && !seasonPattern(wantedSeason).test(name) && !(queryHasFinal && nameHasFinal)) continue;
    if (wantedSeason === 1 && ANY_SEASON.test(name) && !queryHasSeason) continue;

    let score = 0;
    if (name === query) score = 1000;
    else if (name === qNorm) score = 990;
    else if (name.startsWith(query + ' ') && genericSuffix(name.slice(query.length + 1))) score = 900;
    else if (query.startsWith(name + ' ') && genericSuffix(query.slice(name.length + 1))) score = 900;
    else {
      const nameTokens = contentTokens(name);
      const queryTokens = contentTokens(query);
      if (nameTokens.length >= 2 && queryTokens.length >= 2) {
        const similarity = diceCoefficient(nameTokens, queryTokens);
        if (similarity >= 0.85) score = Math.round(1000 * similarity);
      }
    }
    if (!score) continue;

    const itemYear = Number(yearOf(item));
    const wantedYear = Number(year);
    if (wantedYear && itemYear) {
      const difference = Math.abs(itemYear - wantedYear);
      if (wantedSeason > 1) {
        // Az évadoldal éve eltérhet a sorozat első évadának évétől (pl. AoT S2).
        if (difference === 0) score += 60;
        else if (difference <= 2) score += 30;
      } else if (score >= 900) {
        if (difference === 0) score += 80;
        else if (difference <= 2) score += 40;
        else continue;
      } else {
        if (difference !== 0) continue;
        score += 60;
      }
    }
    if (wantedSeason > 1 && (seasonPattern(wantedSeason).test(name) || (queryHasFinal && nameHasFinal))) score += 40;
    score += Math.min(20, (item.sc || 0) / 5);
    if (score > best) best = score;
  }
  return best;
}

function ordinal(number) {
  const value = Number(number) || 0;
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return value + 'th';
  return value + ({ 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] || 'th');
}

async function resolveImdb(type, imdbId, season = 1, episode = 1) {
  const info = await cinemeta(type, imdbId);
  if (!info || !info.name) return null;

  // Az aniwaves.org anime-oldal: ha a Cinemeta nem animációként jelöli a
  // címet, biztosan nem ugyanaz a tartalom (pl. Succession, The Hunger Games).
  const genres = Array.isArray(info.genres)
    ? info.genres.map(genre => String(genre).toLowerCase())
    : [];
  if (genres.length && !genres.some(genre => genre === 'animation' || genre === 'anime')) {
    return null;
  }

  const items = await getIndex();
  const pool = items.filter(item => matchesType(item, type));
  if (!pool.length) return null;

  const year = /(19|20)\d{2}/.exec(String(info.year || info.releaseInfo || ''))?.[0] || '';
  const wantedSeason = Math.max(1, Number(season) || 1);
  const baseName = String(info.name).trim();
  const queries = [];
  if (wantedSeason > 1) {
    queries.push(`${baseName} Season ${wantedSeason}`);
    queries.push(`${baseName} ${ordinal(wantedSeason)} Season`);
    queries.push(`${baseName} ${wantedSeason}`);
  }
  if (wantedSeason >= 4) {
    queries.push(`${baseName} Final Season`);
    queries.push(`${baseName} The Final Season`);
  }
  queries.push(baseName);
  if (info.originalName && info.originalName !== baseName) queries.push(String(info.originalName));

  let best = null;
  for (const query of [...new Set(queries)]) {
    const qNorm = normalize(query);
    if (!qNorm) continue;
    for (const item of pool) {
      const score = titleScore(item, qNorm, year, wantedSeason);
      if (!best || score > best.score) best = { item, score };
    }
  }

  if (!best || best.score < 800) return null;
  return {
    slug: best.item.s,
    episode: Math.max(1, Number(episode) || 1),
    title: best.item.n
  };
}

module.exports = {
  BASE,
  IMG,
  UA,
  GENRES,
  getIndex,
  catalog,
  meta,
  watchData,
  parseWatch,
  resolveImdb,
  normalize
};
