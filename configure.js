'use strict';
/**
 * A /configure oldal HTML-je. Külső CSS/JS nélkül, hogy a kiegészítő
 * önállóan, internet nélkül is használható legyen.
 */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}"${String(value) === String(selected) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

function renderPage({
  settings,
  version,
  manifestUrl,
  liteManifestUrl,
  configurePath = '/configure',
  saved = false,
  reset = false,
  presets = {}
}) {
  const languageOptions = [
    option('both', 'Sub + Dub', settings.language),
    option('sub', 'Csak Sub', settings.language),
    option('dub', 'Csak Dub', settings.language)
  ].join('');

  const streamOptions = [1, 2, 3, 4]
    .map(value => option(value, value + ' forrás', settings.maxStreams))
    .join('');

  const cacheMinutes = Math.round(Number(settings.streamCacheMs || 0) / 60_000);
  const cacheValues = [...new Set([0, 5, 10, 20, 30, 60, cacheMinutes])].sort((a, b) => a - b);
  const cacheOptions = cacheValues
    .map(value => option(value, value === 0 ? 'Nincs gyorsítótár' : value + ' perc', cacheMinutes))
    .join('');

  const presetButtons = Object.entries(presets).map(([key, preset]) =>
    `<button class="preset" type="submit" name="preset" value="${escapeHtml(key)}" formnovalidate>
      <strong>${escapeHtml(preset.label)}</strong>
      <span>${escapeHtml(preset.description)}</span>
    </button>`).join('');

  const notice = saved
    ? `<div class="notice">Beállítások mentve. A következő forráskérés már ezeket használja.
       ${reset ? ' Az alapértelmezett értékek visszaálltak.' : ''}</div>`
    : '';

  return `<!doctype html>
<html lang="hu">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AniWaves – beállítások</title>
<style>
:root{--bg:#f5f5f7;--card:#fff;--text:#1c1c1e;--muted:#6e6e73;--line:#d9d9de;--accent:#7c3aed;--accent-soft:#f0e9ff;--ok:#1a7f37;--ok-soft:#e8f5ec}
@media (prefers-color-scheme: dark){:root{--bg:#111214;--card:#1c1d20;--text:#f2f2f4;--muted:#a1a1a8;--line:#34353a;--accent:#a78bfa;--accent-soft:#251b3a;--ok:#71d58a;--ok-soft:#17301f}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}
header.top{max-width:860px;margin:0 auto;padding:34px 20px 10px;display:flex;gap:16px;align-items:flex-start;justify-content:space-between}
h1{font-size:clamp(24px,4vw,34px);line-height:1.15;margin:0 0 8px}
.sub{margin:0;color:var(--muted);max-width:620px}
.badge{border:1px solid var(--line);border-radius:999px;padding:5px 12px;color:var(--muted);font-size:13px;white-space:nowrap}
main{max-width:860px;margin:0 auto;padding:0 20px 60px}
.install{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 16px;margin:14px 0}
.install span{color:var(--muted);font-size:14px}
.install code{background:var(--accent-soft);color:var(--text);border-radius:8px;padding:5px 9px;font-size:14px;overflow-wrap:anywhere}
.notice{background:var(--ok-soft);color:var(--ok);border:1px solid color-mix(in srgb,var(--ok) 35%,transparent);border-radius:12px;padding:11px 14px;margin:14px 0;font-size:15px}
.presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin:18px 0}
.preset{display:flex;flex-direction:column;gap:3px;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:13px 15px;color:var(--text);font:inherit;cursor:pointer}
.preset:hover{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.preset strong{font-size:15px}
.preset span{color:var(--muted);font-size:13px;line-height:1.35}
section.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px;margin:0 0 14px}
section.card h2{font-size:19px;margin:0 0 4px}
section.card .lead{color:var(--muted);font-size:14px;margin:0 0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px 20px}
.field label{display:block;font-weight:600;font-size:14px;margin-bottom:5px}
.field .hint{color:var(--muted);font-size:12.5px;margin-top:4px;line-height:1.4}
select{width:100%;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:10px;padding:9px 11px;font:inherit}
select:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
.check{display:flex;gap:10px;align-items:flex-start;font-size:14px;margin:4px 0 14px}
.check input{margin-top:3px;width:18px;height:18px;accent-color:var(--accent)}
.actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:18px 0 0}
button.primary,button.ghost,.reset{font:inherit;font-weight:650;border-radius:11px;padding:10px 18px;cursor:pointer}
button.primary{background:var(--accent);border:1px solid var(--accent);color:#fff}
button.primary:hover{filter:brightness(1.06)}
button.ghost,.reset{background:transparent;border:1px solid var(--line);color:var(--text)}
button.ghost:hover,.reset:hover{border-color:var(--accent)}
.actions a{margin-left:auto;font-size:14px;text-decoration:none}
.footer{color:var(--muted);font-size:13px;margin-top:18px}
.footer code{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:2px 5px}
@media(max-width:560px){header.top{flex-direction:column}.badge{align-self:flex-start}.actions a{margin-left:0}}
</style>
</head>
<body>
<header class="top">
  <div>
    <h1>AniWaves · beállítások</h1>
    <p class="sub">Itt állíthatod be, milyen forrásokat és feliratokat adjon a kiegészítő.
    Mentés után a következő kérés már az új értékekkel indul, a Nuvióban nem kell újratelepíteni.</p>
  </div>
  <div class="badge">v${escapeHtml(version)}</div>
</header>
<main>
  <div class="install"><span>Nuvio kiegészítő címe:</span><code>${escapeHtml(manifestUrl)}</code></div>
  <div class="install"><span>Csak forrás (katalógus nélkül):</span><code>${escapeHtml(liteManifestUrl)}</code></div>
  ${notice}
  <form method="post" action="${escapeHtml(configurePath)}">
    <div class="presets">${presetButtons}</div>
  </form>

  <form method="post" action="${escapeHtml(configurePath)}">
    <section class="card">
      <h2>Források</h2>
      <p class="lead">A MegaPlay Sub és Dub sávja külön forrásként jelenik meg.</p>
      <div class="grid">
        <div class="field">
          <label for="language">Nyelv</label>
          <select id="language" name="language">${languageOptions}</select>
          <div class="hint">A „Csak Dub” akkor is üres listát ad, ha az adott epizódhoz nincs Dub.</div>
        </div>
        <div class="field">
          <label for="maxStreams">Források száma</label>
          <select id="maxStreams" name="maxStreams">${streamOptions}</select>
          <div class="hint">Legfeljebb ennyi AniWaves-forrás jelenjen meg a Nuvio listájában.</div>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>Feliratok és címek</h2>
      <label class="check"><input type="checkbox" name="subtitles" value="1"${settings.subtitles ? ' checked' : ''}>
        <span><strong>Angol feliratok</strong><br><span class="hint">A MegaPlay VTT-feliratai külön feliratként jelenjenek meg.</span></span></label>
      <label class="check"><input type="checkbox" name="imdb" value="1"${settings.imdb ? ' checked' : ''}>
        <span><strong>IMDb (tt…) címek feloldása</strong><br><span class="hint">Kikapcsolva csak a saját AniWaves-katalógusból indított címekhez ad forrást. Így nem jelenhet meg semmilyen nem anime találat.</span></span></label>
    </section>

    <section class="card">
      <h2>Gyorsítótár</h2>
      <div class="grid">
        <div class="field">
          <label for="cacheMinutes">Forráslista tárolása</label>
          <select id="cacheMinutes" name="cacheMinutes">${cacheOptions}</select>
          <div class="hint">A „Nincs gyorsítótár” minden kérésnél friss feloldást jelent, lassabb lehet.</div>
        </div>
      </div>
      <div class="actions">
        <button class="primary" type="submit">Mentés</button>
        <a href="${escapeHtml(manifestUrl)}">Manifest</a>
        <a href="/api/config">JSON</a>
      </div>
    </section>
  </form>

  <form method="post" action="${escapeHtml(configurePath)}/reset">
    <button class="reset" type="submit">Alapértelmezett értékek visszaállítása</button>
  </form>

  <p class="footer">A beállítások a <code>data/config.json</code> fájlba kerülnek, ezért a konténer
  újraindítása után is megmaradnak. A beállítási oldalt csak a helyi hálózatról használd.</p>
</main>
</body>
</html>`;
}

module.exports = { renderPage };
