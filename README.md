# isochrone-engine

Travel-time reachability ("isochrone") engine for OpenStreetMap data. Routing runs
in a Web Worker so a 15 km search cannot block map interaction.

Given a coordinate, a travel mode and a time budget, the engine fetches the local
road network from Overpass, builds a time-weighted graph, and runs a binary-heap
Dijkstra search that returns every reachable node with its travel time under the
profile's speed model, plus the traversed road segments tagged by arrival time.

## Stack

Vite · React 19 · TypeScript · Tailwind CSS v4 · MapLibre GL JS · Vitest

## Commands

```bash
npm install
npm run dev        # dev server
npm run build      # typecheck + production build
npm test           # Vitest (engine tests, synthetic grid graph)
npm run lint       # oxlint
npm run preview    # serve the production build locally
```

## Data flow

```
  map click / origin drag
            │
            ▼
   useIsochrone (React hook)
            │  runIsochrone() ── client.ts ── postMessage ──┐
            │                                               ▼
            │                                          worker.ts
            │                                               │
            │                                    isochrone.ts (orchestrator)
            │                                               │
            │      ┌────────────────────┬───────────────────┴─────────┐
            │      ▼                    ▼                             ▼
            │  overpass.ts          graph.ts                    polygonize.ts
            │  QL from bbox +       speed tables (profiles.ts)  50–100 m raster,
            │  mode allowlist       OSM ways → CSR adjacency    marching squares,
            │  mirror fallback      nearest-node snapping       Chaikin + DP
            │  IndexedDB cache          │                            ▲
            │      │                    ▼                            │
            │      └─────────►  dijkstra.ts + heap.ts  ──────────────┘
            │                 time-limited search
            │                                               │
            │◄─────── result: reached nodes, path-tree edges, timings
            ▼
   MapLibre layers + GeoJSON export
```

## Engine layout (`src/engine/`)

| File | Role |
| --- | --- |
| `overpass.ts` | Radius derivation (capped at 15 km), Overpass QL builder, mirror fallback (`overpass-api.de` → `maps.mail.ru` → `kumi`), one retry pass, 2×2 tiling when every mirror refuses the full bbox, IndexedDB-backed mode-aware bbox cache |
| `cache.ts` | IndexedDB store keyed by travel mode + quantised bbox (2 decimal places) |
| `profiles.ts` | `walk` / `bike` / `drive` speed tables, surface penalties, access + one-way rules |
| `graph.ts` | OSM ways → compact CSR adjacency list (`offsets`/`targets`/`seconds`), nearest-node snapping |
| `heap.ts` | Allocation-light binary min-heap (lazy deletion) |
| `dijkstra.ts` | Time-limited Dijkstra; returns reached nodes and shortest-path-tree edges |
| `polygonize.ts` | Rasterises reached edges with a distance-decay buffer, extracts bands with marching squares, smooths/simplifies and nests rings into `MultiPolygon` features |
| `export.ts` | RFC 7946 export helpers: contour + road-network `.geojson`, download and clipboard |
| `geojson.ts` | Local RFC 7946 type definitions (no dependency) |
| `isochrone.ts` | Pipeline orchestrator used by the worker |
| `worker.ts` | Worker entry point and message loop |
| `client.ts` | Promise wrapper around the worker for the UI |

## How it works

1. **Radius.** `averageSpeedKmh × minutes × 1.2`, clamped to `[300 m, 15 km]`.
2. **Bounding box.** Expanded outward and quantised to 2 decimals (~1.1 km grid), so
   repeated clicks in the same city and travel mode hit the same cache entry and
   skip Overpass.
3. **Ingestion.** Overpass QL restricts `highway` classes to the ones the profile can
   use; nodes referenced by those ways come back in the same payload.
4. **Weights.** `seconds = haversine(a, b) / (kmh / 3.6)`.
5. **Search.** Binary min-heap Dijkstra from the nearest graph node; stops as soon as
   the cheapest frontier entry exceeds `maxMinutes × 60`. Unreachable and
   over-budget nodes are omitted.

`maxMinutes` is clamped to 120 and the radius to 15 km, which bounds both the
Overpass payload and the raster grid (2.5 M cells, ~20 MB of `Float64Array`).

## Design decisions

- **Web Worker, not the main thread.** The largest search rasterises 2.5 M cells
  and walks tens of thousands of nodes. On the main thread that stalls map pan and
  zoom for the duration. The worker keeps the UI responsive, and because each
  request carries an id, `client.ts` can drop a superseded result without unwinding
  work already in flight. Cost: everything crossing the boundary must be
  structured-cloneable, so the engine types stay plain data.
- **Plain Dijkstra, not A\* or contraction hierarchies.** An isochrone has no single
  target, so there is nothing for a heuristic to aim at — the search is
  all-destinations bounded by time. Contraction hierarchies would cut the query
  time but need per-bbox preprocessing, which is wasted on a one-shot query against
  a graph the user just picked.
- **Lazy deletion instead of `decreaseKey`.** `heap.ts` pushes duplicates and skips
  stale pops rather than maintaining an index map. That trades a little memory for
  a much simpler heap, which wins at this graph size.
- **CSR adjacency in typed arrays.** `graph.ts` stores `offsets`/`targets`/
  `seconds` rather than an object per edge. Allocation drops and traversal stays
  cache-friendly; the graph is immutable once built, which is fine because each
  query builds its own.
- **Cache key = mode + quantised bbox.** Quantising to ~1.1 km means neighbouring
  clicks reuse one Overpass extract instead of re-fetching. Invalidation is purely
  time-based: entries older than 7 days are ignored on read and swept on write.
  There is no OSM change-feed subscription, so up to a week of road-network
  staleness is the accepted trade.
- **No convex hull.** A hull would bridge lakes, ridges and fenced blocks. Rasterising
  reached edges with a per-mode buffer keeps contours bending around barriers, at
  the cost of a more expensive polygonize step.

## Isochrone polygons

`polygonizeIsochrone({ result, mode, bands, origin })` turns a Dijkstra result into
one `MultiPolygon` feature per band, ordered largest → smallest, with properties
`{ minutes, mode, areaKm2, nodeCount }`. `origin` is supplied by the worker; if it
is omitted the polygon is centred on the grid centroid instead.

- No convex hull: reached edges are stamped into a 50–100 m grid with a
  per-mode buffer (walk 180 m, bike 150 m, drive 120 m) and a quadratic
distance-decay penalty. Each cell stores the **minimum** travel time.
- Marching squares extracts each level set. Cells no accessible street touches
  (lakes, ridges, fenced blocks) stay empty and become holes, so contours bend
  around barriers instead of bridging them.
- Rings are Chaikin-smoothed (2 passes) and Douglas–Peucker-simplified
  (0.35 × cell), then nested into exterior rings (CCW) and holes (CW).
- Bands overlap by design (each is the cumulative reachable area); the
  largest-first ordering lets renderers paint tight bands on top.

`export.ts` provides `isochroneContoursToGeoJSON`, `traversedRoadNetworkToGeoJSON`,
`downloadGeoJSON` and `copyGeoJSONToClipboard`.

## Frontend

The app is a MapLibre map on the free CARTO Dark Matter vector basemap (no key):

- **North Macedonia quick-jump bar**: Skopje (Centar), Ohrid (Old Town), Bitola
  (Širok Sokak), Gostivar, Tetovo, Štip and Mavrovo, plus a Photon
  (`photon.komoot.io`) search box for any place worldwide, falling back to
  Nominatim when Photon returns nothing.
- **Live recompute**: click anywhere on the map or drag the origin pin; the
  worker reruns the whole pipeline.
- **Layers**: toggleable 5/10/15 or 10/20/30 minute bands (emerald → teal → amber
  → coral, 35% fill, 2px borders) and a **Graph X-Ray** layer showing the
  Dijkstra edges coloured by arrival time.
- **Telemetry**: reachable area (km²), road nodes, Overpass `Live`/`Cached`,
  and Dijkstra / polygonize timings.
- **Export**: `Download Isochrone GeoJSON` and `Download Road Graph GeoJSON`
  use the RFC 7946 helpers in `src/engine/export.ts`.

## Notes

- Speeds are tuned for Balkan/European networks: `unclassified` 40 km/h,
  `track` 15 km/h for cars, `steps` 2 km/h on foot, plus gravel/unpaved/dirt penalties.
- `walk` ignores one-way tags; `bike` and `drive` respect them, with
  `oneway:bicycle=no` handling contraflow cycling.
- `motorway` and `trunk` are excluded from walking and cycling.
- The UI renders the contour polygons and the optional Graph X-Ray road layer on the
  MapLibre basemap; both layers come straight from the worker payload.

## Known limitations

- **Public Overpass mirrors are unreliable.** They rate-limit, and busy ones answer
  with an HTML error page instead of JSON. The engine tries mirrors in order,
  retries once, and falls back to 2×2 tiling of the bbox — but sustained use can
  still fail, and there is no API key or paid fallback.
- **One configured mirror is currently broken**, so the fallback chain is effectively
  two hosts. The mirror list is hardcoded in `overpass.ts`.
- **Superseded requests are not cancelled inside the worker.** A new search rejects
  the pending promise, but the abandoned Overpass round-trip still runs to
  completion. Rapid clicks can therefore stack redundant requests against the
  mirrors.
- **Speeds are a model, not measurements.** There is no congestion, no turn
  penalties and no elevation. Output is "time under these speed assumptions", not
  observed travel time.
- **The cache is coarse.** A small radius inside an already-cached large bbox still
  re-derives the graph from the full extract, and nothing is shared between users
  because there is no server.
- **No rate limiting or authentication** — the whole pipeline is client-side, so
  abuse control is whatever Overpass applies to the user's own IP.
