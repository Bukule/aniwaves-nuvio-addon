'use strict';

const express = require('express');
const cors = require('cors');
const { version } = require('./package.json');
const { BASE, GENRES, catalog, meta, watchData, resolveImdb } = require('./site');
const { findStreams, findSubtitles, resolveServer } = require('./resolve');
const { register, registerSubtitle, mount, originOf } = require('./relay');
const config = require('./config');
const { renderPage: renderConfigure } = require('./configure');

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use(express.urlencoded({ extended: false }));

const types = ['movie', 'series'];
const catalogIds = { movie: 'aniwaves-movies', series: 'aniwaves-series' };
const catalogNames = { movie: 'AniWaves · Filmek', series: 'AniWaves · Sorozatok' };
const streamCache = new Map();
const subtitleCache = new Map();
const pending = new Map();

function parseId(value) {
  const match = /^aniwaves:([a-z0-9][a-z0-9-]*?)(?::([0-9]+))?$/i.exec(String(value || ''));
  if (!match) return null;
  return { slug: match[1], episode: match[2] ? Number(match[2]) : null };
}

function manifest({ lite = false } = {}) {
  const resources = lite
    ? [
      { name: 'stream', types, idPrefixes: ['aniwaves:', 'tt'] },
      { name: 'subtitles', types, idPrefixes: ['aniwaves:', 'tt'] }
    ]
    : [
      'catalog',
      { name: 'meta', types, idPrefixes: ['aniwaves:'] },
      { name: 'stream', types, idPrefixes: ['aniwaves:', 'tt'] },
      { name: 'subtitles', types, idPrefixes: ['aniwaves:', 'tt'] }
    ];
  return {
    id: lite ? 'community.aniwaves.lite' : 'community.aniwaves',
    version,
    name: lite ? 'AniWaves (csak forrás)' : 'AniWaves',
    description: 'Anime sorozatok és filmek az aniwaves.org oldalról, lejátszható HLS-forrásokkal (Sub / Dub).',
    logo: BASE + '/img/favicons/favicon-96x96.png',
    background: BASE + '/img/og-default.png',
    behaviorHints: { configurable: true },
    resources,
    types,
    catalogs: lite ? [] : types.map(type => ({
      type,
      id: catalogIds[type],
      name: catalogNames[type],
      extra: [
        { name: 'search', isRequired: false },
        { name: 'genre', isRequired: false, options: GENRES },
        { name: 'skip', isRequired: false }
      ]
    }))
  };
}

app.get('/api/health', (_req, res) => res.json({ ok: true, version, uptime: Math.round(process.uptime()) }));

app.get('/manifest.json', (req, res) => {
  res.json(req.query.lite === '1' ? manifest({ lite: true }) : manifest());
});
app.get('/lite/manifest.json', (_req, res) => res.json(manifest({ lite: true })));

function applySettings() {
  streamCache.clear();
  subtitleCache.clear();
  pending.clear();
}

function configurePage(req, res) {
  const lite = String(req.path || '').startsWith('/lite');
  const root = originOf(req).replace(/\/+$/, '');
  const fullUrl = root + '/manifest.json';
  const liteUrl = root + '/lite/manifest.json';
  res.type('html').send(renderConfigure({
    settings: config.get(),
    version,
    manifestUrl: lite ? liteUrl : fullUrl,
    liteManifestUrl: liteUrl,
    configurePath: lite ? '/lite/configure' : '/configure',
    saved: req.query.saved === '1',
    reset: req.query.reset === '1',
    presets: config.presets
  }));
}

app.get(['/configure', '/lite/configure'], configurePage);

app.post(['/configure', '/lite/configure'], (req, res) => {
  const base = String(req.path || '').startsWith('/lite') ? '/lite/configure' : '/configure';
  const preset = String(req.body.preset || '');
  if (preset && config.applyPreset(preset)) {
    applySettings();
    return res.redirect(base + '?saved=1');
  }
  config.update({
    language: req.body.language,
    maxStreams: req.body.maxStreams,
    subtitles: req.body.subtitles === '1' || req.body.subtitles === 'on',
    imdb: req.body.imdb === '1' || req.body.imdb === 'on',
    cacheMinutes: req.body.cacheMinutes
  });
  applySettings();
  res.redirect(base + '?saved=1');
});

app.post(['/configure/reset', '/lite/configure/reset'], (req, res) => {
  const base = String(req.path || '').startsWith('/lite') ? '/lite/configure' : '/configure';
  config.reset();
  applySettings();
  res.redirect(base + '?saved=1&reset=1');
});

app.get('/api/config', (_req, res) => res.json({ version, ...config.get(), presets: config.presets }));

app.get(['/catalog/:type/:id.json', '/catalog/:type/:id/:extra.json'], async (req, res) => {
  const { type, id, extra = '' } = req.params;
  if (!types.includes(type) || catalogIds[type] !== id) return res.json({ metas: [] });
  const params = new URLSearchParams(extra);
  const search = String(params.get('search') || req.query.search || '').trim().slice(0, 120);
  const genre = String(params.get('genre') || req.query.genre || '').trim().slice(0, 60);
  const skip = Math.max(0, Number(params.get('skip') || req.query.skip) || 0);
  try {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ metas: await catalog(type, { search, genre, skip: Math.trunc(skip) }) });
  } catch (error) {
    console.warn('catalog hiba', type, search, error.message);
    res.json({ metas: [] });
  }
});

app.get('/meta/:type/:id.json', async (req, res) => {
  const { type, id } = req.params;
  const parsed = parseId(id);
  if (!types.includes(type) || !parsed || parsed.episode) return res.json({ meta: null });
  try {
    res.set('Cache-Control', 'public, max-age=600');
    res.json({ meta: await meta(type, parsed.slug) });
  } catch (error) {
    console.warn('meta hiba', id, error.message);
    res.json({ meta: null });
  }
});

async function resolveRequest(type, rawId, allowImdb = true) {
  const direct = parseId(rawId);
  if (direct) {
    const episode = direct.episode || (type === 'movie' ? 1 : null);
    return { slug: direct.slug, episode };
  }
  if (!allowImdb) return null;
  if (/^tt\d+/i.test(rawId)) {
    const parts = String(rawId).split(':');
    const season = Math.max(1, Number(parts[1]) || 1);
    const episode = Math.max(1, Number(parts[2]) || 1);
    const mapped = await resolveImdb(type, parts[0], season, episode);
    if (!mapped) return null;
    return { slug: mapped.slug, episode: mapped.episode };
  }
  return null;
}

async function handleStream(req, res) {
  const { type, id } = req.params;
  res.set('Cache-Control', 'no-store');
  try {
    if (!types.includes(type)) return res.json({ streams: [] });
    const settings = config.get();
    const target = await resolveRequest(type, id, settings.imdb);
    if (!target || !target.slug) return res.json({ streams: [] });
    if (type === 'series' && !target.episode) target.episode = 1;

    const origin = originOf(req);
    const key = `${type}:${target.slug}:${target.episode}:${origin}`;
    const cached = streamCache.get(key);
    if (cached && cached.expires > Date.now()) return res.json({ streams: cached.streams });
    if (!pending.has(key)) {
      pending.set(key, findStreams(target.slug, target.episode, origin, register, {
        language: settings.language,
        maxStreams: settings.maxStreams
      })
        .then(result => result.streams)
        .finally(() => pending.delete(key)));
    }
    const streams = await pending.get(key);
    if (streams.length && settings.streamCacheMs > 0) {
      streamCache.set(key, { streams, expires: Date.now() + settings.streamCacheMs });
    }
    console.log('stream', type, target.slug, target.episode, '→', streams.length, 'forrás');
    res.json({ streams });
  } catch (error) {
    console.warn('stream hiba', id, error.message);
    res.json({ streams: [] });
  }
}

app.get(['/stream/:type/:id.json', '/lite/stream/:type/:id.json'], handleStream);

async function handleSubtitles(req, res) {
  const { type, id } = req.params;
  res.set('Cache-Control', 'no-store');
  try {
    if (!types.includes(type)) return res.json({ subtitles: [] });
    const settings = config.get();
    if (!settings.subtitles) return res.json({ subtitles: [] });
    const target = await resolveRequest(type, id, settings.imdb);
    if (!target || !target.slug) return res.json({ subtitles: [] });
    if (type === 'series' && !target.episode) target.episode = 1;
    const origin = originOf(req);
    const key = `${type}:${target.slug}:${target.episode}:${origin}`;
    const cached = subtitleCache.get(key);
    if (cached && cached.expires > Date.now()) return res.json({ subtitles: cached.subtitles });
    const subtitles = await findSubtitles(target.slug, target.episode, origin, registerSubtitle, {
      language: settings.language
    });
    if (subtitles.length) subtitleCache.set(key, { subtitles, expires: Date.now() + 10 * 60_000 });
    res.json({ subtitles });
  } catch (error) {
    console.warn('subtitle hiba', id, error.message);
    res.json({ subtitles: [] });
  }
}

app.get([
  '/subtitles/:type/:id.json',
  '/subtitles/:type/:id/:extra.json',
  '/lite/subtitles/:type/:id.json',
  '/lite/subtitles/:type/:id/:extra.json'
], handleSubtitles);

app.get('/api/debug/watch', async (req, res) => {
  try {
    const data = await watchData(String(req.query.slug || ''), { force: req.query.force === '1' });
    res.json({
      slug: data.slug,
      title: data.title,
      type: data.type,
      token: data.token ? data.token.slice(0, 6) + '…' : null,
      servers: data.servers,
      langs: data.langs,
      episodes: data.episodes.length
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/debug/resolve', async (req, res) => {
  try {
    const slug = String(req.query.slug || '');
    const data = await watchData(slug);
    const episode = Math.max(1, Number(req.query.episode || req.query.ep || 1));
    const server = Number(req.query.server || data.servers[0] || 2);
    const lang = String(req.query.lang || 'sub');
    const result = await resolveServer(data.token, episode, server, lang);
    res.json({
      slug,
      episode,
      server,
      lang,
      embed: result?.embed || null,
      media: result?.media ? {
        url: result.media.url,
        quality: result.media.quality,
        serverName: result.media.serverName,
        tracks: result.media.tracks.length
      } : null
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/', (_req, res) => {
  const root = `${req.protocol}://${req.get('host')}`;
  res.type('html').send(`<!doctype html><html lang="hu"><meta charset="utf-8"><title>AniWaves – Nuvio kiegészítő</title>
  <style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;background:#111;color:#eee}a{color:#b48cff}code{background:#222;padding:2px 6px;border-radius:4px}</style>
  <h1>AniWaves – Nuvio / Stremio kiegészítő</h1>
  <p>Telepítés a Nuvióban (katalógusos változat):</p>
  <p><code>${root}/manifest.json</code></p>
  <p>Csak forrás (a Nuvio saját katalógusához):</p>
  <p><code>${root}/lite/manifest.json</code></p>
  <p>Beállítások: <a href="/configure">/configure</a> · Állapot: <a href="/api/health">/api/health</a> ·
  Hibakeresés: <code>/api/debug/watch?slug=one-piece-5773</code></p>`);
});

mount(app);

setInterval(() => {
  for (const [key, entry] of streamCache) if (entry.expires < Date.now()) streamCache.delete(key);
}, 60_000).unref();

const port = Number(process.env.PORT || 7000);
app.listen(port, '0.0.0.0', () => {
  console.log(`AniWaves addon running on :${port}`);
});
