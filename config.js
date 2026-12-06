'use strict';
/**
 * A kiegészítő futásidejű beállításai. A környezeti változók csak az
 * alapértékeket adják; a /configure oldalon mentett értékek felülírják őket,
 * és a data/config.json fájlban maradnak meg.
 */
const fs = require('node:fs');
const path = require('node:path');

function integer(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function clamp(value, min, max, fallback) {
  const number = integer(value, fallback);
  return Math.max(min, Math.min(max, number));
}

const file = process.env.CONFIG_PATH || path.join(__dirname, 'data', 'config.json');

const LANGUAGES = ['both', 'sub', 'dub'];
const DEFAULT_LANGUAGE = LANGUAGES.includes(String(process.env.DEFAULT_LANGUAGE || '').toLowerCase())
  ? String(process.env.DEFAULT_LANGUAGE).toLowerCase()
  : 'both';

const DEFAULTS = Object.freeze({
  language: DEFAULT_LANGUAGE,
  maxStreams: clamp(process.env.MAX_STREAMS, 1, 4, 2),
  subtitles: process.env.SUBTITLES !== '0',
  imdb: process.env.IMDB_ENABLED !== '0',
  streamCacheMs: clamp(process.env.STREAM_CACHE_MS, 0, 60 * 60_000, 10 * 60_000)
});

const PRESETS = Object.freeze({
  default: {
    label: 'Alap',
    description: 'Sub + Dub, nyelvtől 2 forrás, felirat és IMDb is bekapcsolva.',
    values: { language: 'both', maxStreams: 2, subtitles: true, imdb: true, streamCacheMs: 10 * 60_000 }
  },
  sub: {
    label: 'Csak Sub',
    description: 'Csak feliratos forrás, Dub nélkül. Felirat és IMDb bekapcsolva.',
    values: { language: 'sub', maxStreams: 2, subtitles: true, imdb: true, streamCacheMs: 10 * 60_000 }
  },
  strict: {
    label: 'Csak saját katalógus',
    description: 'IMDb (tt…) címekhez nem ad forrást, csak az AniWaves-katalógusból indítva.',
    values: { language: 'both', maxStreams: 2, subtitles: true, imdb: false, streamCacheMs: 10 * 60_000 }
  }
});

function sanitize(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const language = String(source.language || DEFAULTS.language).toLowerCase();
  return {
    language: LANGUAGES.includes(language) ? language : DEFAULTS.language,
    maxStreams: clamp(source.maxStreams, 1, 4, DEFAULTS.maxStreams),
    subtitles: source.subtitles === undefined ? DEFAULTS.subtitles : Boolean(source.subtitles),
    imdb: source.imdb === undefined ? DEFAULTS.imdb : Boolean(source.imdb),
    streamCacheMs: clamp(source.streamCacheMs, 0, 60 * 60_000, DEFAULTS.streamCacheMs)
  };
}

function clone(value) {
  return { ...value };
}

let current = clone(DEFAULTS);

function load() {
  try {
    const text = fs.readFileSync(file, 'utf8');
    current = sanitize(JSON.parse(text));
    console.info('Konfiguráció betöltve:', file);
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Konfiguráció olvasása sikertelen:', error.message);
    current = clone(DEFAULTS);
  }
  return clone(current);
}

function save() {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(current, null, 2) + '\n');
    fs.renameSync(temporary, file);
    return true;
  } catch (error) {
    console.warn('Konfiguráció mentése sikertelen:', error.message);
    return false;
  }
}

function get() {
  return clone(current);
}

function update(patch) {
  const merged = { ...current };
  if (patch.language !== undefined) merged.language = patch.language;
  if (patch.maxStreams !== undefined) merged.maxStreams = patch.maxStreams;
  if (patch.subtitles !== undefined) merged.subtitles = patch.subtitles;
  if (patch.imdb !== undefined) merged.imdb = patch.imdb;
  if (patch.cacheMinutes !== undefined) merged.streamCacheMs = Number(patch.cacheMinutes) * 60_000;
  else if (patch.streamCacheMs !== undefined) merged.streamCacheMs = patch.streamCacheMs;
  current = sanitize(merged);
  save();
  return clone(current);
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return null;
  current = sanitize({ ...current, ...preset.values });
  save();
  return clone(current);
}

function reset() {
  current = clone(DEFAULTS);
  save();
  return clone(current);
}

load();

module.exports = { get, update, applyPreset, reset, defaults: () => clone(DEFAULTS), presets: PRESETS, file };
