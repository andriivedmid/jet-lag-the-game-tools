# Hide + Seek · Board Chop

A fan-made, single-page web app for playing **Jet Lag: The Game – Hide + Seek** at home. The game board is a **city boundary** or a **circle of real transit stations**. Ask questions from where you really are (or a custom location), and the app works out the truthful answer from the hider's station, eliminates every station that can't match it, redraws the remaining hiding zones **organically**, and deals the hider's cards — in both **Standard** and **Expert Mode** (the Season 20 ruleset).

> Unofficial companion. Not affiliated with Jet Lag: The Game, Nebula, or Wendover Productions.

## Quick start

```bash
npm install
npm run dev      # open the printed local address (default http://localhost:5173)
```

```bash
npm run build    # type-check + production bundle in dist/
npm run preview  # serve the production build
npm test         # unit tests (Vitest)
```

The app is fully client-side. Game state is saved in `localStorage`, so a refresh mid-round keeps the board, hand, clock and stations.

## How the board works

- **City-boundary boards with automatic size.** Boards are **circular by default** (fresh visits start with a circle at the default city, Kyiv). Click **Use city boundary** in the board summary (or pick a search result tagged **City boundary** / **Region boundary**) and the app loads that city's real administrative boundary (polygon, including enclaves/holes) from OpenStreetMap as the playable board. City presets drop a circle around the city first; the same button switches that circle to the city's full boundary. The game size is then selected automatically using the rulebook's station/area guidance:
  - **Small:** 30–100 stations · 10–100 sq mi
  - **Medium:** 100–500 stations · 100–1,000 sq mi
  - **Large:** 500+ stations · 1,000+ sq mi

  Area and station-count bands are computed independently and the **higher** band wins (so a compact city with a dense metro can be Medium or Large, and a sprawling low-density region can be Large). Station count uses the transit types currently enabled, so toggling types off/on re-selects the size live. Setup shows an `AUTO SIZE` banner with the boundary area, station count and any guidance warnings (e.g. fewer than 30 stations or under 10 sq mi); the three size cards are locked while a city boundary is active. If a boundary cannot be loaded, the app falls back to a circular board and explains what happened. Search results are tagged **City boundary** / **Region boundary** or **Drop circle** so you know what clicking will load before you click.
- **Circular game board.** For a fresh visit, a preset, any non-city search result, GPS position or map click, the playable area is a circle with a chosen centre and radius (0.5–120 km). Default radius: 2.5 km (Small), 10 km (Medium), 35 km (Large). Use **Use city boundary** to switch a circle at a known city to that city's full boundary, and **Use circle instead** to switch an active city boundary back to a circle centred on the city (the city boundary button stays available). In city-boundary mode a stray map click does not replace the city; use **Pick inside boundary** for the seekers or hider instead. Switching cities, presets or board shape aborts in-flight station and boundary lookups (Overpass mirror requests are cancelled immediately) so old searches never keep running in the background or overwrite the new board.
- **Possible hiding locations are real transit stations**, not tiles or arbitrary points. The app loads rail, metro, light-rail, tram, ferry and bus stations from OpenStreetMap inside the boundary (or circle).
  - **Hider:** your hideout is a station. Click a yellow station dot, drag the pin, hit a search/preset, or use GPS to snap to the nearest station. The hideout's **hiding zone** is a circle around that station: 400 m (¼ mi) for Small/Medium, 800 m (½ mi) for Large.
  - **Seekers:** your marker is your real position (drag, click the map, or use GPS). In city-boundary mode both players must start inside the boundary.
  - **Setup:** use current location, search any city/address/landmark (Photon), pick a city preset (Kyiv is the default and top option, followed by Larger Boston Area, New York, Providence, Paris and Tokyo), or click/drag directly on the map to drop/move a circle. Presets store explicit OSM relation IDs: Kyiv `421866`, New York City `175905`, Providence `191210`, Paris `7444`, Tokyo `1543125`. **Larger Boston Area** is a multi-municipality board: Boston `2315704` unioned with Cambridge `1933745`, Somerville `1933746`, Brookline `2306361`, Newton `1942017`, Quincy `2387397`, Braintree `2388233`, Milton `2315739`, Revere `2362362`, Malden `1842140` and Medford `1931997` so every MBTA subway and light-rail station is inside the boundary. Multiple OSM relations are supported generally by `fetchCityBoundary`; for multi-town presets the shared borders between adjacent municipalities are dissolved (`unionBoundaryFromRelations`) so the map shows one clean outer boundary plus genuine enclaves instead of a web of internal city-border lines.
  - **Boundary cleanup:** remote islands/exclaves far from the primary polygon are trimmed using a distance/area heuristic (max of 35 km or 2.5× the main ring's equivalent radius; tiny slivers under 0.5% of the main area are dropped), so far-flung territories like the Farallon Islands or Ogasawara do not distort the board. Enclaves (inner rings) stay as holes.
- **Choose the transit types in play.** Setup shows a toggle for each type with live counts:
  - **Trains** — railway stations & halts
  - **Metro** — subway / underground stations
  - **Trams** — light-rail / express tram stations (`station=light_rail`, `station=tram` stations, and `railway=tram_stop` with `light_rail=yes`). When a board has an express/light-rail tram network (for example Kyiv's express tram T1–T5 on the official rapid-transit map), `Trams` includes only those stations and excludes ordinary on-street tram stops (`railway=tram_stop` without light-rail tags). On boards whose trams are only mapped as ordinary tram stops, those stops are used as the tram network instead. Express tram stations and street tram stops are never deduplicated into each other.
  - **Buses** — bus stations, transit centres & local bus stops (`amenity=bus_station`, `highway=bus_stop`, plus `public_transport=platform/stop_position` with `bus=yes`)
  - **Ferries** — ferry terminals
  - **Aerial & other** — aerial tramways, cable cars and other public-transport stations

  All types are on by default. Toggle any off to exclude those stations from the board entirely: they disappear from the map, hider snapping, candidate lists and organic zones. The hider is automatically moved to a station of an enabled type if their current station is toggled off. At least one type must stay on. Types with zero stations on the board show `0 stations`; if no selected type has a station, setup explains why and disables Start until you enable more types or enlarge the circle (or pick another city). With a city boundary active, toggling types also recalculates the automatic game size.
- **Organic chopping, no tiles.** The map draws the **union of hiding-zone circles around every station that is still possible**, clipped to the board (circle or city-boundary polygon, honoring holes).
  - For **city-boundary boards** the playable boundary stays lightly tinted; eliminated stations' zones are shown as dark hatched chopped blobs and the still-possible zones are drawn in lime with an ink outline. This reads clearly at city scale where each 400 m zone is small relative to the city.
  - Both **circular and city-boundary boards** draw the zone union as real screen-resolution circles on a canvas clipped to the board outline, re-rendered on every pan/zoom. There is no fixed zoom-independent grid: the lime fill is the exact circle union, and the ink outline is computed by erasing the union interior from stroked circles, so overlapping zones show one clean outer border with no inner arcs and no blocky stair-steps at any zoom.
  - Every live station is also shown as a gold dot with a hover tooltip.
  - **Impossible area, not crossed-out stations:** each answered question also records its spatial rule for the **impossible area** overlay. Every rule is stored as a compact exact operation and drawn on a screen-resolution canvas that re-renders on every pan/zoom — there is no fixed geographic raster grid anywhere. Radar circles, Thermometer half-planes and coordinate degree bands are true arcs/half-planes/bands clipped to the board; administrative-division matching uses the exact division polygons and landmass matching uses exact land-component polygons (waterways/rivers/canals subtracted from the board, so opposite river banks are separate landmasses); POI matching and named Tentacles use the exact Voronoi cell polygon of the selected POI; POI measuring, body-of-water measuring and admin-border measuring use true distance buffers (stroked round buffers of radius d); weather higher/lower answers use vector contour polygons of the bilinear weather field. Transit line matching is now a manual **field check** (the hider verifies whether the seekers' nearest line stops at their station), so it never auto-chops. The board boundary is always used as the clip. The impossible area is greyed out on the map; messages, photos and field checks don't cut anything. Every station stays visible as a dot — possible stations stay gold, impossible stations turn grey — but the 400 m/800 m hiding zones of impossible stations are left untouched (no dark chopped-zone blobs around them). Seekers see only the greyed-out impossible area and station dots; possible station zones stay hidden in lime until endgame or the hider view, where hiders see the grey impossible area plus the lime possible zones. Entering Move / completing Move resets the impossible-area state along with the station mask.
  - **Manual station rule-outs:** in the seeker view (seeking phase), click any station dot to rule it out by hand — the station turns grey/dashed and drops out of the remaining count. Its hiding zone (400 m or 800 m depending on game size) is also ruled out on the map as grey impossible area (drawn as an inverse circle clipped to the board), and the possible-zone overlay no longer includes it. Clicking the same station again restores it and removes the manual zone exclusion. Stations already eliminated by an answer can also have their hiding zone manually ruled out; undoing that only restores the zone, never an answer-eliminated station. Manual rule-outs are saved in the round state and reset on Move.
  - **Endgame:** while the round is in the seeking phase the seekers have an **Enter endgame** button. It only succeeds when the seekers' **exact current location** (not a station/nearest-station approximation) is inside the hider's real hiding zone (the 400 m or 800 m circle around the hideout station); otherwise it explains that they must get into the zone. Entering endgame snapshots the zone centre/radius, the hideout station and the seekers' exact coordinates, clears every question (history, pending question, pending reward draws, expert-question cycle, board cuts/impossible area, previews), locks the hideout and closes questions. The map zooms into just the hiding zone, hides stations outside it and fills everything outside the zone with solid grey while showing the dashed zone ring; the round clock keeps running until the hider ends the round. In the hider view the hideout pin is locked during endgame and the “Seekers found me — end round” button stays available. The hider's hideout snapping is also **zone-sticky**: while the current station's hiding zone contains the requested spot, moving within it — even across an overlapping neighbouring station's zone or closer to another station — keeps the current hideout station instead of jumping; leaving the zone allows a switch, and clicking another station dot explicitly selects it.
  - **Hider-mode framing & vector zones:** switching to the hider view automatically frames the hiding zone (the hideout station's 400 m or 800 m circle) so it fills the map; the player can still pan and zoom freely, and switching back to the seeker or opening the Move station picker returns to the whole-board view. Game-map zones are drawn as true circles on a screen-resolution canvas (not a raster image or fixed grid), so zone borders, fills and the dashed hiding-zone ring stay sharp at any zoom level.
  - Stats show stations still possible (`10 of 17 · 59%`); zone coverage (what percentage of the board is covered by possible zones) is shown whenever the zone overlay is visible, alongside boundary area on city boards.
- **Station guard.** The hider's actual station is never eliminated by a truthful answer.

## Questions & automatic chopping

The seeker panel presents the full official question menu for the chosen mode and game size. Each answer is computed from the hider's real station, then every incompatible station is removed and the organic zones are redrawn.

| Category | Standard | Expert Mode | Auto-solved? |
| --- | --- | --- | --- |
| **Radar** | ¼ mi → 100 mi + choose any distance | ¼ mi; small/medium: ½, 1, 3, 5 mi; large: 5, 10, 25, 50 mi | ✅ exact distance check |
| **Thermometer** | ½, 3, 10, 50 mi (by size) | small: 2, 5 mi; medium: 5, 10 mi; large: 25, 50 mi | ✅ travel distance enforced from the last question spot, then hotter/colder half-plane |
| **Matching — POIs** | airport, mountain, park, amusement park, zoo, aquarium, golf, museum, cinema, hospital, library, consulate | airport, park, cinema, zoo-or-aquarium, golf, museum, hospital, library + major city | ✅ nearest-feature identity from OpenStreetMap |
| **Matching — Administrative & settlements** | 1st–4th admin. division | 1st–4th admin. division, **Foreign country**, **Major city** | ✅ administrative divisions and country are looked up via OpenStreetMap boundaries (see below); major city uses `place=city` with population ≥ 1M nearest-feature logic |
| **Matching — coordinates** | — | Degree of latitude, degree of longitude | ✅ integer degree band |
| **Matching — other** | station name length, landmass auto; transit line, street/path **Field check** | landmass, major body of water auto; transit line, elevation band, terrestrial ecoregion **Field check** | ✅ transit line is a manual field check (“Does my nearest transit line stop at your station?”) — the hider answers Yes/No on the ground and the board is not auto-chopped; station name length compares hider station with the seekers' nearest station; landmass is computed from real connected land pieces (OSM water polygons + river/canal lines + islands subtracted from the board with polygon clipping — e.g. Kyiv's left and right banks across the Dnipro count as different landmasses); major body of water uses OSM named water bodies/rivers |
| **Measuring** | 14 POI categories + commercial airport, plus auto sea level, body of water, 1st/2nd admin division borders; high-speed rail, international border, coastline **Field check** | — (removed in Expert) | ✅ POIs + nearest-station-distance rules auto; sea level uses Open-Meteo Elevation API; body of water and admin borders use OSM water geometry/admin polygons |
| **Tentacles** | Medium+: 1 mi museums/libraries/cinemas/hospitals; Large: 15 mi zoos/aquariums/amusement parks + auto metro lines | — (removed in Expert) | ✅ POI tentacles and metro-line tentacles auto (OSM route relations filtered to `route=subway`) |
| **Weather** | — | temperature, humidity, wind speed, chance of rain, air quality | ✅ live Open-Meteo readings sampled across the board, compared to the seekers' reading |
| **Photo** | 6 / 14 / 18 prompts by size | 10 / 16 / 20 prompts by size | ❌ by design — hider confirms photo sent or couldn't answer, then draws cards |

### Administrative divisions & country — how they work

- The app fetches the administrative boundary polygons around the board from Overpass once (a single geometry query, not a per-station `is_in` loop), then determines every station's hierarchy locally by point-in-polygon. Enclosing areas that don't touch the board bounding box (country/state) come from one `is_in` lookup at a station point and apply to the whole board; the seekers' hierarchy comes from their own `is_in` lookup.
- Hierarchy entries include `admin_level` and name (e.g. United States → Massachusetts → Suffolk County → Boston).
- **Foreign country** matches `admin_level=2` (country).
- **1st–4th administrative division** uses one division per distinct OSM `admin_level` above country, in ascending order:
  - 1st = lowest level above country (e.g. state/region or city with special status, level 4)
  - 2nd = next distinct level (e.g. county or district, level 6/10)
  - 3rd = next (e.g. city/borough, level 8)
  - 4th = next (e.g. ward/neighbourhood, level 10)
  - If a point lies in overlapping same-level areas (e.g. consolidated city + county), a deterministic canonical one is chosen (shortest name) so ranks stay stable.
  - If a division does not exist for that point, it's “none mapped”. On a **Yes**, only stations in the same division as the seekers remain; on a **No**, stations in the seekers' division are eliminated (stations in other divisions and unmapped stations remain). Stations whose hierarchy couldn't be resolved are never eliminated.
- **Clear question wording:** admin questions aren't left as vague “1st/2nd administrative division” prompts. The composer shows the seekers' actual division name and OSM admin level (or “none mapped”), the prompt names it (“Is your 2nd administrative division the same as mine — Suffolk County (OSM admin level 6)?”), and that same prompt is stored with the asked question for the hider.
- **Map highlights:** selecting or asking an admin-division question lights up every division at that rank that contains a station (or the seekers' spot) on the map — each division gets its own colour and label, the seekers' division gets a stronger outline and “· yours” in the legend. The polygons are cached and stay lit while the question is pending, then clear when it is answered, vetoed or randomized. Country questions (rank 0) don't draw polygons.
- **Background prefetch + browser cache:** as soon as a round starts, the app warms every admin lookup it will need — the per-station hierarchy, the seekers' hierarchy, and the boundary polygons for ranks 1–4 used by the map highlight. Results are kept in memory and persisted to browser storage (`localStorage`; cookies are limited to ~4 KB and can't hold boundary polygons/hierarchies), so the first admin question is normally instant and survives reloads. The board scan (scanned divisions + enclosing "universal" divisions) is persisted too, so any later point inside the board — a new hideout after **Move**, the seeker walking around, a different station — is resolved locally by point-in-polygon without another Overpass request. If the prefetch hasn't finished yet, the question waits for the same cached promise; if storage is unavailable or full, old cache entries are evicted oldest-first and lookups still work from memory for that session.
- **Everything immutable is cached persistently:** stations/stops and city boundaries, POIs (golf courses, parks, museums, airports, …), transit lines, water bodies, landmasses, elevation readings, geocoder results, admin hierarchies/divisions/board scans, and weather (short TTL) are stored in `localStorage` under `hsc-data-v1:*` via `src/lib/persistentCache.ts`. POI keys ignore seeker points inside the board (already covered by the board-wide expansion) and Tentacles reach queries fetch the whole board expanded by the reach radius, so moving the seekers around does not refetch any of these. Only the first lookup per board/category hits Overpass or Open-Meteo. The persistent cache uses `localStorage` rather than cookies because cookies are limited to ~4 KB, far too small for station lists, POIs and boundary geometry.

### Other rules

- **Repeat pricing (Standard):** asking the same question again pays the full reward once per repeat (2nd ask = twice, 3rd = three times, queued as separate reward draws).
- **No-repeat cycle (Expert):** a question cannot be repeated until every question in its category (for that game size) has been asked; the cycle then resets. Vetoed and randomized originals do not count.
- **Possible-answer previews with map areas:** every question composer (and the waiting-for-hider card) shows a “Possible answers” preview explaining each answer the hider can give — e.g. **Higher / Lower / Equal** for wind speed and other weather readings, **Yes / No** (same/different feature) for matching, **Closer / Further** for measuring, **Named … / Outside reach / Null** for Tentacles, and **Yes, it stops there / No, it doesn't stop there** for the manual Transit line field check. Admin matching includes the seekers' actual division name in the Yes/No hints. The same options are drawn as colored regions on the map showing **where each answer would be true** (green = positive, orange = negative, slate = neutral/null), using the same exact vector rules as the real answer: Voronoi cells for POI matching and Tentacles, weather contour polygons for Higher/Lower/Equal, division/island polygons, coordinate bands and thermometer half-planes, and distance buffers for POI/water/admin-border measuring. Matching option rows show color swatches and the map legend lists the active answer areas.
- **Field checks** are clearly labelled; the hider answers truthfully on the ground and still draws cards, but the stations aren't auto-chopped.

## Expert Mode vs Standard

Based on the Season 20 rules and the published Expert Mode expansion:

- **Expert:** no Measuring or Tentacles; reduced Radar/Thermometer ranges; Weather added.
- **Negative answers pay double:** Radar, Matching and Thermometer give the hider **draw 2, keep 1** on a positive answer and **draw 4, keep 2** on a negative answer.
- Weather pays draw 2, keep 1. Photo pays draw 1, keep 1 (draw 2, keep 1 if the hider can't answer).
- The hider starts each round with a **Veto** in hand.
- **50-card Expert deck:** 21 time bonuses, 18 power-ups, 11 curses — including the published **Curse of the Pocketwatch** and **Curse of the Sandman**, plus a community reconstruction of the remaining Expert slots (the official 50-card list is not public).
- **Standard deck:** the complete 100-card home-game deck — 55 time bonuses, 21 power-ups, 24 curses.

## Hider cards

- Every answered question deals reward cards. The hider sees them face-up and may keep **any number up to the keep limit — including zero**. With the Pocketwatch, any number of time bonuses count as one kept card.
- Hand limit is enforced; over-limit hiders must discard before asking again, and keeping more than fits is blocked. Unwanted cards can be discarded via the bin icon or the card dialog.
- **Time bonuses** count only if still in hand at the end of the round. The hand summary, end-screen breakdown and final total all use the same calculation (`timeBonusSummary`), including unused Duplicate copies — so the listed bonuses always add up to the total time.
- **Power-ups:** Veto (played from a pending question), Randomize, Discard 1 Draw 2, Discard 2 Draw 3, Draw 1 / Expand Hand by 1, Duplicate, Move.
- **Curses (Standard):** all 24 home-game curses with casting costs, blocking, dice rolls, timed durations, bonus conditions, category bans, rerolls, and extra-draw effects.
- **Expert curses:** Pocketwatch, Sandman, and the shared curses in the Expert deck.
- **Move:** pauses the clock, discards the hand, lets the hider pick a **different** station, resets all stations to possible, and resumes the clock.
- **End of round:** clock + banked curse bonuses + time bonuses still in hand (an unused Duplicate copies the highest time bonus). Results go to the persistent leaderboard.

## Two play styles

- **Instant answers ON (default):** solo-friendly. Asking auto-answers from the hider's station, eliminates stations, redraws the zones, deals cards and switches to the hider draw picker, then returns to the seeker.
- **Instant answers OFF (pass-and-play):** the question waits for the hider. They can **Veto**, **Randomize** or answer truthfully; switch views any time with the header toggle.

## Data sources & resilience

- Base map: OpenStreetMap standard tiles.
- City boundaries: Overpass API relation geometry (`rel(id); out geom;`), stitched client-side into polygons with holes, simplified and measured in `src/lib/boundary.ts`. Boundaries are cached per OSM relation ID.
- Transit stations: Overpass API. The app loads all station types (including light-rail/express tram stations, ordinary tram stops and local bus stops) inside the circle, or inside + within 400 m of the boundary for city boards, then filters them locally by the selected transit types. Rail/metro/tram/ferry/bus-station elements are queried separately from ordinary bus stops, so thousands of bus stops in a dense metro (e.g. New York City) can never fill the response limit or the board cap and hide subway/rail stations: non-bus stations are always kept in full, and bus stops fill the remaining slots of the 3,000-station board cap nearest the centre. If the optional bus-stop lookup fails, core stations still load. Queries race across several public mirrors (`overpass.private.coffee`, `maps.vk.com`, `maps.mail.ru`, `overpass.kumi.systems`, `overpass-api.de`); losing mirrors are aborted as soon as one mirror answers, and switching cities aborts the whole lookup (`AbortSignal`). Each lookup is cached per board/mode (`stations-v2` cache key, so older truncated bus-heavy results are refetched). Alive-zone circles are drawn directly to a clipped screen-resolution canvas so thousands of bus stops stay responsive without building a grid.
  - **Classification & interchanges:** each stop is classified by its explicit OSM tags (metro, tram/light-rail, train, bus, ferry, aerial/other; funiculars count as other). Stations under construction, disused, proposed or abandoned are skipped. Duplicate candidates are only merged within the **same mode** (within 120 m), so a metro station, tram stop and railway halt at one interchange all survive as separate stations (for example Vydubychi in Kyiv appears under Metro, as well as rail/tram where mapped), instead of one mode swallowing another. Unnamed duplicates of the same mode are collapsed.
  - **Admin data for all stops:** station hierarchies are computed locally from the board's administrative polygons, so bus stops, tram stops and express tram stations all get admin hierarchies just like rail stations.
- Geocoding/reverse geocoding: Photon (`photon.komoot.io`). Search results include OSM metadata so city/town/municipality/province/state relations can be offered as boundary boards while ordinary places drop a circle.
- POI matching/measuring/tentacles: Overpass API, **searching beyond the board when needed**. Matching/measuring first loads POIs inside the board; if there are none, it widens outward until it finds some. It then measures the worst-case nearest-POI distance `x` over a grid covering the board (plus the seekers' spot and any hider/extra point), and fetches all POIs within `x` of the board (and around the seekers' point) so a nearer POI just outside the boundary — e.g. a commercial airport serving a city — is included and nearest-POI answers stay correct for every spot on the board. Tentacles fetches the full reach circle around the seekers' point, even where it extends outside the board. Park results ignore `leisure=park` elements that are really zoo enclosures/attractions (`attraction=*` tags), and same-category POIs that sit very close together are clustered into one representative feature (220 m for parks, 120 m for most categories, 80 m for peaks/major cities) so split park polygons or duplicate venue parts don't flood the map. POI map dots are coral, visually distinct from the gold station dots.
- Additional auto-chopped map lookups: OSM route relations (`route=subway|light_rail|tram|train|monorail|ferry`, bus fallback when no rail routes exist) for metro-line tentacles (transit-line matching itself is a manual field check and does not query route relations); OSM named water polygons and rivers/canals for body-of-water measuring/matching; for landmass, OSM water polygons (`natural=water`, reservoirs, riverbanks), river/canal line barriers and `place=island/islet` polygons are combined with `polygon-clipping` to build connected land components (land is cut wherever a waterway crosses it, so Kyiv's left and right banks are separate landmasses); admin division polygons already cached for admin questions for 1st/2nd admin-border distances; Open-Meteo Elevation API (`api.open-meteo.com/v1/elevation`, chunked and cached) for sea level. Complex geometry rules auto-chop station candidates; the remaining field checks (transit line, street/path, elevation band, terrestrial ecoregion, high-speed rail, international border, coastline, photos) rely on the hider's ground answer.
- Live weather: Open-Meteo forecast + air-quality APIs (no key required).
- If a lookup fails, the affected UI shows an inline error with a Retry button instead of failing silently. If a city boundary cannot be loaded, the current board (by default the circle) is kept and a toast explains what happened. If no transit stations are found on the board, pick another city, enlarge/move the circle, or retry.

## Notes & limits

- All game data (including the hider's secret station) stays in this browser's `localStorage`.
- Real Hide + Seek still relies on players following tabletop rules: hiders answer photos and remaining field-check questions honestly, confirm manual curse costs, and respect transit/hiding-zone rules. Questions are computed from the station coordinate.
- The app is single-device (pass-and-play), not a networked multiplayer server.
- GPS and live data need network access (and HTTPS/`localhost` for GPS).
- Photos cannot be auto-chopped or generated; the hider confirms sending one or says they can't answer.

## Tech stack

React 19 · TypeScript · Vite · Zustand (persisted store) · Leaflet (OpenStreetMap) · Lucide icons · Vitest.

Key files:

- `src/data/questions.ts`, `src/data/distances.ts` — question catalog for both modes and all sizes.
- `src/data/cards.ts` — decks, card text, casting costs.
- `src/lib/solver.ts` — truthful-answer engine and station keep-predicates (incl. administrative matching).
- `src/lib/boundary.ts` — OSM relation way stitching, polygon/hole assembly, remote-ring filtering, point-in-boundary, area, rulebook auto-size recommendation.
- `src/lib/external.ts` — Overpass mirrors, city-boundary geometry fetch, transit stations (circle and boundary), administrative hierarchies, POI/weather integrations.
- `src/lib/organic.ts` — marching-squares contour extraction, Chaikin smoothing, cut-zone geometry helpers and weather contour support (the live hiding-zone map layer itself is drawn as true circles on the screen-resolution canvas in `MapView`).
- `src/store.ts` — game state, station elimination, draws/deck, curses, Move, scoring; `newGame` filters stations by the active boundary or circle.
- `src/data/presets.ts` — preset cities with OSM relation IDs (Kyiv default).
- `src/components/` — setup map/screen, game header, seeker panel + composer, hider panel + card modal, map view, end modal.
