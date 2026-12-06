'use strict';
/**
 * AniWaves lejátszó-feloldás.
 *
 * Lánc:
 *   https://aniwaves.org/watch/{slug}/  →  token (k)
 *   https://play.aniwaves.org/get/{token}.{ep}.{server}.{lang}  →  AES-GCM titkosított embed URL
 *   https://megaplay.buzz/stream/...  →  /stream/getSources  →  AES-CBC titkosított fájl
 *   https://fetch.nexabloom.top/.../master.m3u8?token=…  (HMAC-SHA256, 90 mp)
 *
 * A master.m3u8 csak Referer + User-Agent fejléccel jön le, ezért a relay
 * továbbítja a szegmenseket is. Chromium nem kell hozzá.
 */
const crypto = require('node:crypto');
const { watchData, UA } = require('./site');

const PLAY = process.env.ANIWAVES_PLAY || 'https://play.aniwaves.org';
const MEGAPLAY = process.env.MEGAPLAY_BASE || 'https://megaplay.buzz';

// A lejátszáshoz szükséges értékeket a környezet adja meg.
const PAGE_KEY = process.env.ANIWAVES_PAGE_KEY;
const SOURCE_ENC_KEY = process.env.ANIWAVES_SOURCE_ENC_KEY;
const SOURCE_ENC_IV = process.env.ANIWAVES_SOURCE_ENC_IV;
const CDN_TOKEN_SECRET = process.env.ANIWAVES_CDN_TOKEN_SECRET;
const CDN_TOKEN_TTL_SEC = 90;

function unb64url(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function padBytes(value, size) {
  const out = Buffer.alloc(size);
  const src = Buffer.from(String(value));
  src.copy(out, 0, 0, Math.min(size, src.length));
  return out;
}

function decryptPage(info) {
  const buf = unb64url(info);
  if (buf.length < 29) throw new Error('rövid info payload');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const ciphertext = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', unb64url(PAGE_KEY), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function decryptSources(enc) {
  const decipher = crypto.createDecipheriv(
    'aes-256-cbc',
    padBytes(SOURCE_ENC_KEY, 32),
    padBytes(SOURCE_ENC_IV, 16)
  );
  const plain = Buffer.concat([decipher.update(unb64url(enc)), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

function extractPathKey(fileUrl) {
  try {
    const match = /\/([a-f0-9]{32})\/([a-f0-9]{32})\//i.exec(new URL(fileUrl).pathname);
    return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
  } catch {
    return null;
  }
}

function createCdnToken(pathKey) {
  const expires = Math.floor(Date.now() / 1000) + CDN_TOKEN_TTL_SEC;
  const message = `${expires}|${pathKey}`;
  const signature = crypto.createHmac('sha256', CDN_TOKEN_SECRET).update(message).digest();
  return `${b64url(Buffer.from(message))}.${b64url(signature)}`;
}

function withCdnToken(fileUrl) {
  const key = extractPathKey(fileUrl);
  if (!key) return fileUrl;
  const token = createCdnToken(key);
  const separator = fileUrl.includes('?') ? '&' : '?';
  return fileUrl + separator + 'token=' + encodeURIComponent(token);
}

function qualityFromMaster(text) {
  let maxWidth = 0;
  let maxHeight = 0;
  for (const match of text.matchAll(/RESOLUTION=(\d+)x(\d+)/gi)) {
    maxWidth = Math.max(maxWidth, Number(match[1]) || 0);
    maxHeight = Math.max(maxHeight, Number(match[2]) || 0);
  }
  if (maxHeight >= 1000 || maxWidth >= 1800) return '1080p';
  if (maxHeight >= 650 || maxWidth >= 1200) return '720p';
  if (maxHeight >= 420 || maxWidth >= 800) return '480p';
  if (maxHeight >= 300 || maxWidth >= 600) return '360p';
  return 'HLS';
}

async function request(url, { headers = {}, timeout = 15_000 } = {}) {
  return fetch(url, {
    headers: { 'User-Agent': UA, ...headers },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
}

async function fetchText(url, options) {
  const res = await request(url, options);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.text();
}

async function fetchJson(url, options) {
  const res = await request(url, options);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.json();
}

function absoluteFile(file) {
  if (!file) return null;
  if (file.startsWith('//')) return 'https:' + file;
  return /^https?:\/\//i.test(file) ? file : null;
}

async function resolveMegaplay(embedUrl) {
  const embedOrigin = new URL(embedUrl).origin;
  const html = await fetchText(embedUrl, {
    headers: { Referer: PLAY + '/', 'Accept-Language': 'en-US,en;q=0.9' },
    timeout: 20_000
  });
  const id = (
    /data-id="([^"]+)"/.exec(html) ||
    /episodeId\s*[:=]\s*["']?(\d+)/.exec(html) ||
    /data-mediaid="([^"]+)"/.exec(html) ||
    []
  )[1];
  if (!id) return null;

  const sourcesUrl = `${MEGAPLAY}/stream/getSources?id=${encodeURIComponent(id)}&platform=OTHER&st=other`;
  const payload = await fetchJson(sourcesUrl, {
    headers: {
      Referer: embedUrl,
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    timeout: 20_000
  });
  if (!payload || payload.error) return null;

  let file = null;
  if (payload.enc) {
    try {
      file = absoluteFile(decryptSources(payload.enc).file);
    } catch (error) {
      console.warn('[aniwaves] getSources enc feloldás hiba:', error.message);
    }
  }
  if (!file && Array.isArray(payload.sources)) {
    file = absoluteFile(payload.sources.find(source => source && source.file)?.file);
  }
  if (!file && payload.file) file = absoluteFile(payload.file);
  if (!file) return null;

  const signed = withCdnToken(file);
  const headers = {
    Referer: `${embedOrigin}/`,
    'User-Agent': UA,
    Accept: '*/*'
  };
  const master = await fetchText(signed, { headers, timeout: 20_000 });
  if (!master.trimStart().startsWith('#EXTM3U')) return null;

  const tracks = Array.isArray(payload.tracks)
    ? payload.tracks
      .filter(track => track && track.kind === 'captions' && track.file)
      .map(track => ({
        url: String(track.file).startsWith('//') ? 'https:' + track.file : String(track.file),
        label: String(track.label || track.lang || 'Sub'),
        lang: String(track.label || 'en').slice(0, 2).toLowerCase(),
        default: Boolean(track.default)
      }))
    : [];

  return {
    url: signed,
    format: 'hls',
    headers,
    quality: qualityFromMaster(master),
    tracks,
    serverName: 'MegaPlay',
    embedUrl
  };
}

async function resolveGeneric(embedUrl) {
  const embedOrigin = new URL(embedUrl).origin;
  const html = await fetchText(embedUrl, {
    headers: { Referer: PLAY + '/' },
    timeout: 18_000
  });
  const found = new Set();
  const pattern = /https?:\\?\/\\?\/[^"'\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?/gi;
  for (const match of html.matchAll(pattern)) {
    const value = match[0].replace(/\\\//g, '/').replace(/&amp;/g, '&');
    if (/^https?:\/\//i.test(value)) found.add(value);
  }
  for (const candidate of found) {
    const headers = { Referer: `${embedOrigin}/`, 'User-Agent': UA, Accept: '*/*' };
    try {
      const res = await request(candidate, { headers, timeout: 12_000 });
      if (!res.ok) { await res.body?.cancel(); continue; }
      if (/\.m3u8/i.test(candidate)) {
        const text = await res.text();
        if (!text.trimStart().startsWith('#EXTM3U')) continue;
        return {
          url: candidate,
          format: 'hls',
          headers,
          quality: qualityFromMaster(text),
          tracks: [],
          serverName: 'Beágyazó',
          embedUrl
        };
      }
      await res.body?.cancel();
      return {
        url: candidate,
        format: 'mp4',
        headers,
        quality: 'MP4',
        tracks: [],
        serverName: 'Beágyazó',
        embedUrl
      };
    } catch { /* következő jelölt */ }
  }
  return null;
}

async function resolveEmbed(embedUrl) {
  const host = new URL(embedUrl).hostname.toLowerCase();
  if (host === 'megaplay.buzz' || host.endsWith('.megaplay.buzz')) {
    const media = await resolveMegaplay(embedUrl);
    if (media) return media;
  }
  return resolveGeneric(embedUrl);
}

async function resolveServer(token, episode, server, lang) {
  if (!token || !PAGE_KEY || !SOURCE_ENC_KEY || !SOURCE_ENC_IV || !CDN_TOKEN_SECRET) return null;
  const url = `${PLAY}/get/${token}.${episode}.${server}.${lang}`;
  const res = await request(url, {
    headers: { Referer: PLAY + '/watch', 'Accept-Language': 'en-US,en;q=0.9' },
    timeout: 15_000
  });
  if (!res.ok) return null;
  const payload = await res.json();
  if (!payload || payload.mode !== 'embed' || !payload.info) return null;

  let embed = decryptPage(payload.info).trim();
  if (embed.startsWith('{')) {
    try {
      const parsed = JSON.parse(embed);
      embed = parsed.url || parsed.file || parsed.embed || '';
    } catch { /* sima URL marad */ }
  }
  if (!/^https?:\/\//i.test(embed)) return null;

  let media = null;
  try {
    media = await resolveEmbed(embed);
  } catch (error) {
    console.warn('[aniwaves] embed feloldás hiba', embed, error.message);
  }
  return { embed, media };
}

function languageLabel(lang) {
  return lang === 'dub' ? 'DUB' : 'SUB';
}

function withTimeout(promise, ms) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); })
      .catch(() => { clearTimeout(timer); resolve(null); });
  });
}

function buildStreams(watch, episode, results, origin, register, limit = 2) {
  const streams = [];
  const seen = new Set();
  const external = [];
  for (const result of results) {
    if (!result) continue;
    const { combo, embed, media } = result;
    if (media) {
      const key = extractPathKey(media.url) || media.url;
      if (seen.has(key)) continue;
      seen.add(key);
      const refresh = async () => {
        const freshWatch = await watchData(watch.slug, { force: true });
        const fresh = await resolveServer(freshWatch.token, episode, combo.server, combo.lang);
        return fresh && fresh.media ? fresh.media : null;
      };
      const relayUrl = register(origin, media, refresh);
      const episodeLabel = watch.type === 'movie' ? 'Film' : `E${episode}`;
      streams.push({
        name: `AniWaves · ${media.serverName} · ${languageLabel(combo.lang)}`,
        title: `${media.quality} · HLS`,
        url: relayUrl,
        behaviorHints: {
          bingeGroup: `aniwaves-${watch.slug}-${combo.lang}`,
          filename: `AniWaves - ${watch.title} - ${episodeLabel} - ${languageLabel(combo.lang)}.m3u8`
        }
      });
    } else if (embed) {
      external.push({
        name: `AniWaves · Server ${combo.server} · ${languageLabel(combo.lang)}`,
        title: 'Megnyitás böngészőben',
        externalUrl: embed,
        behaviorHints: {
          bingeGroup: `aniwaves-${watch.slug}-${combo.lang}`
        }
      });
    }
  }
  const limitValue = Math.max(1, Number(limit) || 2);
  return streams.length ? streams.slice(0, limitValue) : external.slice(0, Math.min(2, limitValue));
}

async function collectStreams(watch, episode, origin, register, options = {}) {
  const language = options.language === 'sub' || options.language === 'dub' ? options.language : 'both';
  const wanted = language === 'both' ? watch.langs : [language];
  const combos = [];
  for (const lang of watch.langs) {
    if (!wanted.includes(lang)) continue;
    for (const server of watch.servers) {
      combos.push({ lang, server });
    }
  }
  combos.sort((a, b) => (a.lang === 'sub' ? 0 : 1) - (b.lang === 'sub' ? 0 : 1) || a.server - b.server);

  const settled = await Promise.allSettled(combos.map(async combo => {
    const result = await withTimeout(resolveServer(watch.token, episode, combo.server, combo.lang), 15_000);
    return result ? { combo, ...result } : null;
  }));

  const results = settled
    .filter(entry => entry.status === 'fulfilled' && entry.value)
    .map(entry => entry.value);

  return buildStreams(watch, episode, results, origin, register, options.maxStreams);
}

async function findStreams(slug, episode, origin, register, options = {}) {
  const watch = await watchData(slug);
  if (!watch.token) return { watch, streams: [] };

  let streams = await collectStreams(watch, episode, origin, register, options);
  if (streams.some(stream => stream.url)) return { watch, streams };

  // Ha a gyorsítótárazott oldal tokenje elavult, egyszer frissítjük.
  const fresh = await watchData(slug, { force: true }).catch(() => null);
  if (fresh && fresh.token && fresh.token !== watch.token) {
    streams = await collectStreams(fresh, episode, origin, register, options);
    return { watch: fresh, streams };
  }
  return { watch, streams };
}

async function findSubtitles(slug, episode, origin, registerSubtitle, options = {}) {
  const watch = await watchData(slug);
  if (!watch.token) return [];
  const preferred = options.language === 'dub' ? ['dub', 'sub'] : ['sub', 'dub'];
  const langs = preferred.filter(lang => watch.langs.includes(lang));
  for (const lang of langs) {
    for (const server of watch.servers) {
      let result = null;
      try {
        result = await withTimeout(resolveServer(watch.token, episode, server, lang), 15_000);
      } catch {
        continue;
      }
      const media = result && result.media;
      if (!media || !media.tracks || !media.tracks.length) continue;
      return media.tracks.map((track, index) => ({
        id: `aniwaves-${watch.slug}-${episode}-${lang}-${index}`,
        url: registerSubtitle(origin, { url: track.url, headers: media.headers }),
        lang: track.lang || 'en',
        label: track.label || 'English'
      }));
    }
  }
  return [];
}

module.exports = {
  resolveServer,
  resolveEmbed,
  findStreams,
  findSubtitles,
  extractPathKey,
  decryptPage,
  decryptSources,
  createCdnToken,
  withCdnToken,
  qualityFromMaster
};
