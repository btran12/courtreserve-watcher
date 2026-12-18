# CPL · CT / MA league dashboard

A read-only dashboard for the CrossCourt Pickleball League (CPL) that shows **only the
`CT / MA` region**. It lives next to the DUPR lookup tool and follows the same pattern: a
single `index.html` for the page and a tiny Node server that does the data fetching.

```
tools/cpl/
├── index.html          page, styles and client-side app
├── server.mjs          local HTTP wrapper + short in-memory cache
├── proxy.mjs           AWS Lambda proxy used by the deployed page
├── build-template.mjs  inlines proxy.mjs into aws/cpl-template.yaml
└── README.md
```

## Run it

From the repository root:

```powershell
npm run cpl
# → http://localhost:8788
```

Or run the server directly:

```powershell
node tools/cpl/server.mjs
```

`server.mjs` reads `index.html` **once at startup**, so restart it after editing the page.

## Deploy it on GitHub Pages

The page is published at `https://baoservis.com/courtreserve-watcher/tools/cpl/`, but GitHub
Pages only serves static files: `/api/cpl/*` does not exist there. The page therefore calls the
proxy Lambda deployed from [`aws/cpl-template.yaml`](../../aws/cpl-template.yaml) whenever it is
not running on localhost. Localhost keeps using `server.mjs` (and its cache).

```powershell
npm run cpl:template   # regenerate aws/cpl-template.yaml after editing proxy.mjs
aws cloudformation deploy --stack-name courtreserve-cpl --template-file aws/cpl-template.yaml `
  --capabilities CAPABILITY_IAM
```

The template defaults `AllowedOrigins` to the Pages custom domain and the github.io origin; pass
`--parameter-overrides "AllowedOrigins=https://your.site"` for a different host. Copy the stack's
**FunctionUrl** output into `deployedBase` in `index.html` (already set for the current stack).
The proxy is read-only, maps `/api/cpl/*` to the public API, caches successful responses for 5
minutes per warm container, and the Function URL answers CORS for those origins. To point a page
at a different proxy without editing it, add `?api=https://your-function-url` to the URL.

The page menu is a left drawer on desktop/tablet and the floating bottom bar on phones, with links
to the Watcher, Activity, Membership, DUPR and CPL pages.

## Why a proxy is needed

The CPL dashboard is a React SPA backed by public JSON:

```
https://cplsecureapiproxy.azurewebsites.net/api/CPLSecureApiProxy
```

The API only sends `Access-Control-Allow-Origin` for `https://www.crossclubpickleball.com`, so a
page on `localhost` (or any other origin) cannot call it directly from the browser. `server.mjs`
serves the page and forwards `/api/cpl/*` to the public API, adding a 5-minute in-memory cache so
switching tabs and divisions does not re-hit upstream.

```
/api/cpl/v0/api/...          → /v0/api/...
/api/cpl/gender/v0/api/...   → /gender/v0/api/...
/api/cpl/local/v0/api/...    → /local/v0/api/...
GET /api/cpl/clear           → clears the server cache
```

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8788` | HTTP port |
| `CPL_API_BASE` | the public API base URL | Point at a different API host |
| `CPL_CACHE_MS` | `300000` (5 min) | Upstream response cache TTL |
| `CPL_TIMEOUT_MS` | `25000` | Upstream request timeout |

## What it shows

The page pins the region to **`CT / MA`** (`c44f7404-b3f7-4208-aef4-737b435c3cc9`) and exposes:

- **Overview** — standings snapshot, recent results, upcoming matchups, top players, the
  region feed for the nearest CPL date, and the clubs represented in the division. Once every
  regular-season matchup is final, the recent-results and upcoming cards (and the match counter)
  switch to the playoff bracket automatically.
- **Standings** — season and career (`?careerStats=true`) tables with match record, game
  record, point differential, win rate and mixed/women/men splits.
- **Teams** — team cards with rank, roster size, captain, venue and record. Clicking a team
  opens its roster and schedule.
- **Players** — numbered, searchable/sortable player table with DUPR ID and rating, W–L, win
  rate, games, points per game, rank and strength of opponent. Clicking a player opens a stat card.
- **Schedule** — matchups grouped by week with filters for upcoming/results, plus the
  region-wide `home/date` feed.
- **Playoffs** — the published playoff bracket laid out round by round (RO16 through the
  championship), with seeds, scores, a champion banner when the final is decided and links to
  each playoff scorecard. If a division has no playoff matchups yet, the tab shows an empty state.
- **Match scorecard** — scoreboard, team-stat comparison, all mixed/women's/men's games
  (home pair vs away pair, per-game scores), player stats and any penalties.

League types are selectable: **Mixed**, **Gender** and **Local**. Only divisions whose region
is `CT / MA` are ever added to the page, and the `home/date` feed is filtered to
`region === "CT / MA"`. If a league has no CT/MA division for a season, the page shows an empty
state instead of falling back to another region.

## CPL endpoints used

Read endpoints:

- `GET /v0/api/seasons`, `/gender/v0/api/seasons`
- `GET /v0/api/regions?latitude=..&longitude=..`, `/gender/v0/api/regions?...`
- `GET /local/v0/api/clubs`
- `GET /{league}/v0/api/divisions/{id}/standings[?careerStats=true]`
- `GET /{league}/v0/api/divisions/{id}/players[?careerStats=true]`
- `GET /{league}/v0/api/divisions/{id}/teams`
- `GET /{league}/v0/api/divisions/{id}/matchups`
- `GET /{league}/v0/api/divisions/{id}/matchups?playoffs=true`
- `GET /{league}/v0/api/home/date/{yyyy-mm-dd}`
- `GET /{league}/v0/api/divisions/{id}/matchups/{matchupId}`
- `GET /{league}/v0/api/matchup/{matchupId}/lineups`

`playerPositions` and `matchupCode` are **POST-only** write paths in the CPL frontend (saving a
lineup / team login), and `/matchup/{id}/lineups/submit` and `/v0/api/contact` are also writes.
This dashboard never calls them; it is strictly read-only.

The CPL API uses JSON reference preservation (`$id`/`$ref`/`$values`). The client resolves
`$ref` values after each fetch so nested clubs, teams and rosters render with their real names
and logos rather than `?` placeholders.

## Notes

- Logos are loaded from `https://www.crossclubpickleball.com/logos/{logo}.png`.
- There is no build step and no client framework; everything is in `index.html`.
- The page is not a replacement for the official CPL site — it is a CT/MA-focused viewer over
  the same public data.
