# AniWaves – Nuvio / Stremio kiegészítő

Az [aniwaves.org](https://aniwaves.org/home/) anime-streaming oldalhoz készült kiegészítő.
Név a Nuvióban: **AniWaves**. A kiegészítő nem csak linkeket ad: a forrásokat
lejátszható HLS-folyammá alakítja a saját relay-én keresztül.

**Verzió: 1.1.0** – Docker image: `aniwaves-nuvio-addon:1.1.0`, konténer: `aniwaves`,
port: `17009`.

## Mit tud

- **Katalógus**: az aniwaves.org teljes listája (kb. 8000 cím) filmekre és sorozatokra
  bontva, 30 cím / oldal.
- **Keresés**: cím, japán cím és alternatív címek alapján; műfajszűrővel.
- **Adatlap**: borító, leírás, év, műfajok, játékidő, IMDb-pontszám és a teljes
  epizódlista (a One Piece-nél pl. 1180 epizód).
- **Források**: Sub és Dub változat a MegaPlay lejátszóból, 1080p/720p HLS-ként.
- **Lejátszás**: a kiválasztott forrás a kiegészítő saját relay-én megy keresztül,
  a szükséges `Referer` / `User-Agent` fejlécekkel. A master token 90 másodperces
  lejárata után a relay automatikusan új tokent kér, így a lejátszás nem áll meg.
- **Feliratok**: a MegaPlay angol VTT-feliratai külön feliratként jelennek meg
  (szintén relay-en át, mert a VTT-kiszolgáló is kéri a referert).
- **IMDb-kompatibilitás**: a Nuvio saját katalógusából indított `tt…` azonosítójú
  filmekhez és sorozatokhoz is ad forrást (`tt30472557`, `tt0388629:1:1` formában).
  A cím → aniwaves slug megfeleltetés a Cinemeta adatai és a helyi keresőindex alapján
  történik; évadnál a „Season N” oldalt választja, ha van ilyen.

## Indítás Dockerrel

A lejátszáshoz add meg a szolgáltatótól kapott értékeket a helyi `.env` fájlban.
A katalógus és a manifest ezek nélkül is elérhető.

```dotenv
ANIWAVES_PAGE_KEY=
ANIWAVES_SOURCE_ENC_KEY=
ANIWAVES_SOURCE_ENC_IV=
ANIWAVES_CDN_TOKEN_SECRET=
```

```sh
docker compose up -d --build
```

- Konténer: `aniwaves`, port: `17009` → `7000`
- Állapot: `http://127.0.0.1:17009/api/health`
- Napló: `docker logs -f aniwaves`

A Nuvióban add hozzá a katalógusos változatot:

```
http://127.0.0.1:17009/manifest.json
```

Tévén, telefonon vagy másik gépen a gép LAN-címével:

```
http://addon.example.invalid:17009/manifest.json
```

Ha csak a Nuvio saját katalógusát használod, és nem kell az AniWaves böngészője,
a csak forrásokat tartalmazó manifestet is hozzáadhatod:

```
http://addon.example.invalid:17009/lite/manifest.json
```

Ez **AniWaves (csak forrás)** néven jelenik meg, katalógus és adatlap nélkül.

### Nuvio-beállítások

- A forrásfeloldás tipikusan 1–2 másodperc, ezért a **Stream Selection Timeout**
  alapértéke is elég. Ha nagyon lassú a hálózat, állítsd 30 másodpercre.
- A feliratok a lejátszó **Subtitles** menüjében, az „AniWaves” bejegyzés alatt
  jelennek meg.
- A Sub és Dub források külön listaelemek; a `bingeGroup` miatt a következő epizódnál
  a Nuvio ugyanazt a nyelvet választja.

## Beállítások böngészőből (`/configure`)

A kiegészítőnek saját beállítási oldala van; a Nuvióban a **fogaskerék** ikon is
ezt nyitja meg.

```
http://127.0.0.1:17009/configure
```

Tévéről vagy telefonról a gép LAN-címével:

```
http://addon.example.invalid:17009/configure
```

A lite manifesthez a `/lite/configure` cím tartozik; ugyanaz az oldal.

| Beállítás | Mit csinál |
| --- | --- |
| **Nyelv** | `Sub + Dub`, `Csak Sub` vagy `Csak Dub`. Dub hiányában a „Csak Dub” üres listát ad. |
| **Források száma** | Legfeljebb 1–4 AniWaves-forrás jelenjen meg a Nuvio listájában. |
| **Feliratok** | Az angol VTT-feliratok ki-/bekapcsolása. |
| **IMDb (tt…) címek** | Kikapcsolva csak a saját AniWaves-katalógusból indított címekhez ad forrást. Ez a legbiztonságosabb, ha egyáltalán nem akarsz nem anime találatot. |
| **Gyorsítótár** | A forráslista tárolása 0–60 percig; a „Nincs gyorsítótár” mindig friss feloldást jelent. |

Három előbeállítás is van: **Alap**, **Csak Sub** és **Csak saját katalógus**.
A mentett értékek a `data/config.json` fájlba kerülnek, ezért a konténer
újraindítása után is megmaradnak. A `compose.yaml` a `./data` mappát köti be,
így a beállítások a Docker-image újraépítését is túlélik.

A beállítások JSON-ban is elérhetők: `GET /api/config`. Mentéskor a forrás- és
felirat-gyorsítótár törlődik, így a következő kérés már az új értékekkel indul.

## Hogyan működik

1. **Katalógus / keresés**: a `https://aniwaves.org/filter-index.json` teljes
   címadatbázisa (kb. 2,6 MB), memóriában gyorsítva, 6 óránként frissítve.
2. **Adatlap**: a `https://aniwaves.org/watch/{slug}/` HTML-jéből olvassuk a
   JSON-LD adatokat és az epizódlistát (`data-num`).
3. **Lejátszó token**: ugyanebből a HTML-ből jön a `k` token és az elérhető
   szerverek / nyelvek listája.
4. **Embed URL**: `https://play.aniwaves.org/get/{token}.{ep}.{server}.{lang}`
   → AES-GCM-mel titkosított válasz → MegaPlay embed cím.
5. **Videó**: a MegaPlay `stream/getSources` válasza AES-CBC-vel titkosított
   `master.m3u8` címet ad. A CDN token HMAC-SHA256-tel készül, 90 mp-ig érvényes.
6. **Relay**: a master és a szegmensek a saját `/media/…`, `/asset/…` címeinkre
   íródnak át; a relay a MegaPlay `Referer`-rel és a böngésző User-Agentjével
   tölti le őket. A szegmensek ál-kiterjesztése (`.jpg`, `.html`, `.js`) nem gond,
   a relay `video/mp2t`-ként szolgálja ki őket.
7. **Feliratok**: a MegaPlay `tracks` VTT-címei a `/subtitle/…` relay-en át
   mennek, így a referer-ellenőrzés itt sem akadály.

Chromium / headless böngésző nem kell hozzá, ezért az image kicsi és gyorsan indul.

## Beállítások (környezeti változók)

| Változó | Alapérték | Leírás |
| --- | --- | --- |
| `PORT` | `7000` | A szerver portja a konténerben. |
| `CONFIG_PATH` | `data/config.json` | A `/configure` által mentett beállítások fájlja (Dockerben `/app/data/config.json`). |
| `DEFAULT_LANGUAGE` | `both` | Kezdő nyelv: `both`, `sub` vagy `dub`. |
| `MAX_STREAMS` | `2` | Kezdő forrásszám (1–4). |
| `SUBTITLES` | `1` | `0` esetén alapból nincs felirat. |
| `IMDB_ENABLED` | `1` | `0` esetén alapból nincs IMDb (`tt…`) feloldás. |
| `ADDON_URL` | – | A kifelé látszó cím. Üresen a kérés `Host` fejlécéből számol, így LAN-on automatikusan jó. |
| `ANIWAVES_BASE` | `https://aniwaves.org` | Az oldal címe, ha a domain változik. |
| `ANIWAVES_IMG` | `https://img.aniwaves.org` | A borítók kiszolgálója. |
| `ANIWAVES_PLAY` | `https://play.aniwaves.org` | A lejátszó oldal. |
| `MEGAPLAY_BASE` | `https://megaplay.buzz` | A beágyazó lejátszó. |
| `INDEX_TTL_MS` | `21600000` | A címadatbázis frissítési ideje (6 óra). |
| `WATCH_TTL_MS` | `600000` | Egy adatlap gyorsítótárazása (10 perc). |
| `STREAM_CACHE_MS` | `600000` | Egy epizód forráslistájának gyorsítótárazása (10 perc). |
| `RELAY_LIFETIME_MS` | `2700000` | A relay-bejegyzések élettartama (45 perc). |
| `RELAY_FETCH_TIMEOUT_MS` | `20000` | Egy CDN-kérés felső ideje. |

Ha a kiegészítő fordított proxy mögött fut, vagy a relay-linkekhez nem a kérés
`Host` fejlécéből származtatható cím kell, állítsd be a `.env` fájlban:

```dotenv
ANIWAVES_ADDON_URL=http://addon.example.invalid:17009
```

## Végpontok

- `GET /manifest.json` – **AniWaves** (katalógus + adatlap + forrás + felirat)
- `GET /lite/manifest.json` – **AniWaves (csak forrás)**
- `GET /catalog/series/aniwaves-series.json` – sorozatok (`skip`, `genre`, `search`)
- `GET /catalog/movie/aniwaves-movies.json` – filmek
- `GET /catalog/{type}/{id}/search=….json` – keresés
- `GET /meta/{type}/aniwaves:{slug}.json` – adatlap
- `GET /stream/{type}/aniwaves:{slug}:{ep}.json` – források
- `GET /stream/{type}/tt…json` – IMDb-alapú forrás (`tt…:évad:epizód`)
- `GET /subtitles/{type}/aniwaves:{slug}:{ep}.json` – feliratok
- `GET /media/…`, `GET /asset/…`, `GET /subtitle/…` – relay
- `GET /configure`, `GET /lite/configure`, `POST /configure`, `POST /configure/reset` – beállítási oldal
- `GET /api/config` – a jelenlegi beállítások JSON-ban
- `GET /api/health` – állapot
- `GET /api/debug/watch?slug=one-piece-5773` – adatlap-diagnosztika
- `GET /api/debug/resolve?slug=one-piece-5773&ep=1&server=2&lang=sub` – feloldás-diagnosztika

## Önteszt

```sh
node check.js
```

A szkript a 7198-as porton elindítja a szervert, majd végigpróbálja a katalógust,
az adatlapot, a forrásfeloldást, a relay playlist/szegmens-továbbítást és a feliratot.
Sikeres futás esetén `MINDEN TESZT SIKERES` a vége. A helyi `node_modules` a
Docker nélküli futtatáshoz kell; Dockerben a `npm install` telepíti.

## Korlátok

- Az aniwaves.org-on jelenleg a **2-es szerver (MegaPlay)** ad valódi forrást; az
  1-es és 3-as szerver a legtöbb epizódnál nem elérhető (a lejátszó `mode: mock`
  választ ad). Ha egy másik beágyazó jelenik meg, a kiegészítő megpróbálja abból
  kiolvasni az m3u8/mp4 címet; ha ez nem sikerül, „Megnyitás böngészőben” bejegyzést
  ad, hogy a lejátszóoldal kézzel is elérhető legyen.
- A MegaPlay angol feliratot ad; más nyelvű felirat nincs az oldalon.
- A források a MegaPlay CDN-jéről jönnek, amely kérheti a `Referer` fejlécet és
  időnként lassabb; a relay ezt kezeli, de a CDN kiesése esetén a forrás nem
  játszható.
- Az IMDb → aniwaves megfeleltetés szigorú: csak akkor ad találatot, ha a Cinemeta
  **Animation/Anime** műfajt jelez, és a cím pontosan – vagy csak
  „movie / season / part” toldalékkal – egyezik. Így a *Succession*,
  *The Hunger Games: Sunrise on the Reaping*, *The Hitman’s Bodyguard* és hasonló
  nem anime címek nem kapnak hamis forrást. Ha egy anime angol címe nagyon eltér,
  előfordulhat, hogy nincs találat; ilyenkor a saját AniWaves-katalógusból indítsd.
- A kiegészítő nem tárol és nem terjeszt tartalmat; a linkeket az aniwaves.org
  oldaláról olvassa, és a saját hálózatodon belül továbbítja.

## Jogi megjegyzés

A kiegészítő nem tartalmaz és nem tárol videót. A harmadik fél által közzétett
linkeket jeleníti meg és továbbítja a saját hálózatodon belül. A használatért és a
letöltött tartalmakért a felhasználó felel.
