'use strict';
/**
 * Önteszt: elindítja a szervert a 7198-as porton, majd végigpróbálja a
 * katalógust, az adatlapot, a forrásfeloldást, a relay-t és a feliratot.
 *
 *   node check.js
 */
process.env.PORT = process.env.CHECK_PORT || '7198';
require('./server');

const base = `http://127.0.0.1:${process.env.PORT}`;
const timeout = ms => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

async function get(path, options) {
  const res = await fetch(base + path, options);
  const body = await res.text();
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return body;
}

async function main() {
  await Promise.race([(async () => {
    for (let i = 0; i < 40; i++) {
      try {
        const health = await (await fetch(base + '/api/health')).json();
        if (health.ok) return health;
      } catch { /* még indul */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('a szerver nem indult el');
  })(), timeout(15_000)]);
  console.log('✓ health');

  const manifest = JSON.parse(await get('/manifest.json'));
  if (!manifest.resources.some(r => (r.name || r) === 'stream')) throw new Error('manifest: nincs stream');
  if (!manifest.catalogs.length) throw new Error('manifest: nincs katalógus');
  console.log('✓ manifest', manifest.name, manifest.version);

  const lite = JSON.parse(await get('/lite/manifest.json'));
  if (lite.catalogs.length) throw new Error('lite manifest: nem lehet katalógusa');
  console.log('✓ lite manifest');

  const search = JSON.parse(await get('/catalog/series/aniwaves-series/search=one%20piece.json'));
  const onePiece = search.metas.find(item => item.id === 'aniwaves:one-piece-5773');
  if (!onePiece) throw new Error('katalógus-keresés: nincs One Piece');
  console.log('✓ katalógus-keresés', search.metas.length, 'találat');

  const meta = JSON.parse(await get('/meta/series/aniwaves:one-piece-5773.json'));
  if (!meta.meta || !meta.meta.videos || meta.meta.videos.length < 100) throw new Error('meta: kevés epizód');
  console.log('✓ meta', meta.meta.name, meta.meta.videos.length, 'epizód');

  const stream = JSON.parse(await get('/stream/series/aniwaves:one-piece-5773:1.json'));
  const direct = stream.streams.find(item => item.url);
  if (!direct) throw new Error('stream: nincs lejátszható forrás (csak külső link?)');
  console.log('✓ stream', direct.name, direct.title);

  const master = await get(new URL(direct.url).pathname);
  if (!master.startsWith('#EXTM3U')) throw new Error('relay master: nem m3u8');
  const variantPath = master.split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'));
  const variant = await get(new URL(variantPath, direct.url).pathname);
  if (!variant.startsWith('#EXTM3U')) throw new Error('relay variant: nem m3u8');
  const segmentPath = variant.split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'));
  const segmentRes = await fetch(new URL(segmentPath, direct.url).href, { headers: { range: 'bytes=0-15' } });
  const segment = Buffer.from(await segmentRes.arrayBuffer());
  if (![200, 206].includes(segmentRes.status) || segment[0] !== 0x47) throw new Error('relay szegmens: nem TS');
  console.log('✓ relay master + variant + szegmens', segmentRes.status, segment.subarray(0, 4).toString('hex'));

  const subtitles = JSON.parse(await get('/subtitles/series/aniwaves:one-piece-5773:1.json'));
  if (!subtitles.subtitles.length) throw new Error('felirat: nincs találat');
  const vtt = await get(new URL(subtitles.subtitles[0].url).pathname);
  if (!vtt.startsWith('WEBVTT')) throw new Error('felirat: nem VTT');
  console.log('✓ felirat', subtitles.subtitles[0].label, vtt.length, 'byte');

  const movie = JSON.parse(await get('/stream/movie/tt30472557.json'));
  if (!movie.streams.some(item => item.url)) throw new Error('IMDb film: nincs forrás');
  console.log('✓ IMDb → film', movie.streams[0].name, movie.streams[0].title);

  // Ezek nem anime-tartalmak: nem adhat rájuk forrást.
  for (const [type, id, name] of [
    ['series', 'tt7660850', 'Succession'],
    ['movie', 'tt32558705', 'The Hunger Games: Sunrise on the Reaping'],
    ['movie', 'tt1959563', "The Hitman's Bodyguard"]
  ]) {
    const result = JSON.parse(await get(`/stream/${type}/${id}.json`));
    if (result.streams.length) throw new Error(`hamis találat: ${name} → ${result.streams[0].name}`);
    console.log('✓ nincs hamis találat:', name);
  }

  console.log('\nMINDEN TESZT SIKERES');
  process.exit(0);
}

main().catch(error => {
  console.error('\nHIBA:', error.message);
  process.exit(1);
});
