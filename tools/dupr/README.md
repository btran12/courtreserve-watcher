# DUPR lookup proxy

Small local server + page that looks up DUPR ratings for a list of names, using your own
logged-in `dashboard.dupr.com` session.

## Why a proxy

`POST https://api.dupr.com/player/v1.0/search` is the endpoint the DUPR dashboard itself uses.

- It answers **only** when the request carries a logged-in session cookie (anonymous requests get
  `401 "Authentication error. Please provide a valid API key."`).
- It sends **no CORS headers** (preflight from `http://localhost:8787` → `403`), so a browser page
  on another origin cannot call it directly.

So this server keeps the cookie and does the calls; the page in `index.html` talks to the server.

## Setup

1. Sign in at <https://dashboard.dupr.com>.
2. DevTools → **Application** → **Cookies**. Copy the two cookies whose **domain is `api.dupr.com`**:

   | Cookie | What it is |
   |---|---|
   | `__Host-dupr_at` | JWT **access token** — this is the one that authenticates the API |
   | `__Host-dupr_rt` | refresh token — lets the proxy renew the session by itself (`POST /auth/v2.0/refresh`) |

   Everything else in that list is noise: `_ga*`, `_fbp`, `_gcl_au`, `ab.storage.*`, `__stripe_mid`,
   `__stripe_sid`, `_s` (app.link), `NID`, `JSESSIONID` / `action.mediadegrees.com`, Facebook `fr`/`_acl`,
   `SEARCH_SAMESITE`, `test cookie`, … None of those are sent to `api.dupr.com`.

   `__Host-` cookies are **HttpOnly**, so they can't be read from page JavaScript — copy the values from DevTools.
3. Save them as a single line to `tools/dupr/cookie.txt` (git-ignored):

   ```
   __Host-dupr_at=eyJraWQiOi...; __Host-dupr_rt=eyJraWQiOi...
   ```

   or set `DUPR_COOKIE` in the environment.

   With `__Host-dupr_rt` in the cookie the proxy renews the access token on its own and writes the
   rotated cookie back to `cookie.txt`, so a restart keeps working. Without it the cookie simply
   expires when DUPR ends the session and you copy a fresh one.
4. Run the proxy and open the page:

   ```bash
   npm run dupr          # → http://localhost:8787
   ```

The proxy sends the cookie on each request; if DUPR rejects it (`401`/`403`) it refreshes the
session once and retries; if DUPR instead wants the access token as a bearer header it retries once
with `Authorization: Bearer <__Host-dupr_at>` and keeps using that mode (you can force it with
`DUPR_AUTH="Bearer …"`).

### Using your own cookie from the page

The cookie on the server is only a **default**. Any visitor can use their own session instead:

* click the **gear icon** in the header, paste `__Host-dupr_at=eyJ…` (or just the JWT), **Save**;
* the page keeps it in `localStorage` and sends it on every call as the `x-dupr-cookie` header;
* the settings modal reports the session it is using (`my cookie`, `no cookie`, `needs api key`,
  `proxy error …`) and **Test cookie** reports `cookie works` / `cookie rejected (yours)` /
  `cookie rejected (server)`. The line stays empty while the server's own cookie is working;
* **Clear both** (or saving an empty value) drops back to the server's cookie.

The override is per request — it is never written to a file and never replaces the server's cookie,
so one person's expired session can't break anyone else. When a supplied cookie is rejected the
error is explicit about it:

```json
{ "error": "cookie-rejected", "userCookie": true,
  "hint": "The cookie you supplied was rejected — it is probably expired; copy a fresh __Host-dupr_at from dashboard.dupr.com." }
```

Server-side the same thing is just a header:

```bash
curl -H "x-dupr-cookie: __Host-dupr_at=eyJ…" "http://localhost:8787/api/search?q=Kha%20Lam"
```

## Deploying it as an AWS Lambda (console, no CLI)

Two templates are **generated** from `app.mjs` + `lambda.mjs` (the code is inlined as
`Code.ZipFile`; the page is not bundled). Re-build both after any change to those files:

```bash
npm run dupr:template
#   aws/dupr-template.yaml        Lambda + public Function URL  (API only, 60 s timeout)
#   aws/dupr-apigw-template.yaml  Lambda + API Gateway HTTP API (API only, 30 s cap)
```

### Option A — API Gateway, page hosted separately (recommended for sharing)

Use `aws/dupr-apigw-template.yaml`. It creates a Lambda function, an **HTTP API** with a
`$default` route/stage, and the `lambda:InvokeFunction` permission for `apigateway.amazonaws.com`.
CORS is configured on the API (headers `content-type, x-dupr-token, x-dupr-cookie`).

1. **CloudFormation → Create stack → With new resources** → upload `aws/dupr-apigw-template.yaml`.
2. Parameters: `AllowedOrigin` = the origin that hosts your page (e.g. `https://you.github.io`) or
   `*` while testing; `DuprCookie` **may be left empty** (each visitor then supplies their own via
   the page's **Settings** modal, or the stack reads the shared session from `CookieParam`);
   `ApiToken` = a long random string if you want `/api/*` locked.
3. Create, then copy the **Outputs → `ApiBaseUrl`** value, e.g.
   `https://abc123.execute-api.us-east-1.amazonaws.com`.
4. Host `tools/dupr/index.html` anywhere static (GitHub Pages, S3 + CloudFront, Netlify…). The page
   always calls the endpoint baked into it (`https://5me448fxzl.execute-api.us-east-1.amazonaws.com`),
   so visitors never configure anything. To target a different stack, change `API_BASE` at the top of
   the page's script and redeploy the page.
5. If you set `ApiToken`, supply it once via **Settings** → **API key**, or in the URL:
   `https://your.site/?key=YOUR_TOKEN` (also accepted as `?token=…`). It is saved in `localStorage`
   and then removed from the address bar.

`/api/*` paths are identical in both options, so the same page works against either.

> **30-second ceiling.** An API Gateway integration is cut off at 30 s no matter what the Lambda
> timeout is, so this template defaults `Timeout: 29`, `MaxPages: 2`. For big rosters send a few
> names per request (the page already splits long lists into batches of 8) or use option B.

### Option B — Lambda Function URL (single artifact, 60 s timeout)

Use `aws/dupr-template.yaml`:

1. **CloudFormation → Create stack → With new resources (standard)**.
2. **Template is ready → Upload a template file** → pick `aws/dupr-template.yaml`.
3. Stack name, e.g. `courtreserve-dupr`, then fill the parameters:

   | Parameter | What to put |
   |---|---|
   | `DuprCookie` | optional fallback: `__Host-dupr_at=eyJ…; __Host-dupr_rt=eyJ…`. The cookie normally lives in `CookieParam` (SSM) instead |
   | `CookieParam` | SSM SecureString path holding the cookie, default `/free-dupr/dupr-cookie` — the function reads, renews and rewrites it (see below) |
   | `RefreshSchedule` | optional EventBridge schedule (e.g. `rate(1 day)`, `rate(10 days)`) that renews the cookie while nobody is using the API; empty = renew on demand only |
   | `ApiToken` | a long random string; then `/api/*` requires it in the `x-dupr-token` header. Leave blank only if you really want an open endpoint |
   | `AllowedOrigin` | `*` for testing, or your site origin to restrict CORS |
   | `States` / `SearchLat` / `SearchLng` | defaults are CT,MA and East Hartford |
   | `MaxPages` / `CacheMinutes` / `ThrottleMs` | 3 / 360 / 250 are fine |
   | `Timeout` / `MemorySize` | 60 s / 512 MB (a 14-name bulk run takes ~15–25 s) |

4. Acknowledge the IAM capability (`AWS::IAM::Role`) and create. The **Outputs** tab gives you
   `FunctionUrl`, `SearchEndpoint`, `BulkEndpoint`, `StatusEndpoint` and whether a token is required.
5. Host `tools/dupr/index.html` separately (as in Option A, step 4) and set `API_BASE` to the
   `FunctionUrl` output. If you set `ApiToken`, supply it once via **Settings** → **API key** or in
   the URL: `?key=YOUR_TOKEN`; it is kept in `localStorage` and then removed from the address bar.

If a Function URL answers `403 Forbidden` / `AccessDeniedException`, the function is missing the
`lambda:InvokeFunctionUrl` statement (Permissions tab → *Add permissions* → **Function URL**, auth
type `NONE`) or you are testing the URL of a different function.

Calling it from another app:

```bash
# one name
curl "$URL/api/search?q=John%20Doe" -H "x-dupr-token: $TOKEN"

# a roster (one request, sequential upstream calls)
curl "$URL/api/bulk" -H "x-dupr-token: $TOKEN" -H 'content-type: application/json' \
     -d '{"names":["John Doe","Jane Doe"]}'

# health / cache info
curl "$URL/api/status" -H "x-dupr-token: $TOKEN"

# player profile + recent matches (duprId from a search hit)
curl "$URL/api/player/99V2GJ" -H "x-dupr-token: $TOKEN"
curl "$URL/api/player/99V2GJ/matches?limit=10&offset=0" -H "x-dupr-token: $TOKEN"
```

Notes for the Lambda flavour:

- **Cookie renewal.** The full cookie — both `__Host-dupr_at` and `__Host-dupr_rt` — belongs in an
  SSM SecureString, which the function reads instead of the stack parameter:

  ```bash
  aws ssm put-parameter --name /free-dupr/dupr-cookie --type SecureString --overwrite \
    --value "__Host-dupr_at=eyJ…; __Host-dupr_rt=eyJ…"
  ```

  - **Cold start** reads the parameter (falling back to `DuprCookie` when it is empty or missing).
  - **On `401`/`403`** the function calls `POST /auth/v2.0/refresh`, merges the returned `Set-Cookie`
    values over its copy, retries the request once, and writes the rotated cookie back to the
    parameter. That is single-flight per container, and a refused refresh is retried at most once a
    minute so a dead session does not hammer DUPR.
  - **When another warm container rotated the token first**, the refresh is rejected; the function
    re-reads the parameter, picks up that container's cookie and retries — so a warm container never
    needs a cold start to notice a new session.
  - **Proactively**, set `RefreshSchedule` (e.g. `rate(1 day)` or `rate(10 days)` — EventBridge
    wants the plural unit for values above 1). The rule invokes the function with
    `{"action":"refresh"}`, which rotates the cookie and returns `{"refreshed":true}`; each run logs
    one line in CloudWatch. Leave it empty and the cookie is only renewed when a request is rejected.

  A manual re-login is only needed if DUPR invalidates the refresh token or logs the session out —
  `/api/status` (`refreshTokenFound`) tells you whether the stored cookie still has one, and the
  `401` hint says whether renewal was attempted.
- With the API Gateway template the cookie is optional: visitors can bring their own.
- The cache is per warm container (no shared `/tmp`), so a cold start refetches. Fine for occasional use.
- Cold start ≈ 0.5–1 s; the first bulk call after idle is the slow one.
- The stack keeps one small log group (`/aws/lambda/<stack>-dupr-lookup`, 14-day retention).

## Using the page

Styled after the DUPR dashboard (navy `#05155E`, accent `#3A79E0`, white cards, pill controls).

- **One name** — type a full name and press Enter. Every same-name DUPR profile comes back as a list
  row (photo/initials, name, DUPR ID, city-state · age · gender, doubles/singles chips with
  reliability). Click a row to open that player's profile and recent match history.
- **Multiple names** — paste a roster (one per line, the box shows placeholder examples such as
  `John Doe` / `Jane Doe` and starts empty), **Look up all**. Each name gets its own group with its
  candidate profiles; unmatched names show why (`no match in "CT, MA" — 3 same-name profiles elsewhere`).
  Whatever you type is remembered locally (`localStorage`), nothing is baked into the page.
- **Research** — same roster input, but the answer is one compact table instead of per-name groups:

  | Column | Meaning |
  |---|---|
  | Player | name, DUPR ID, city/state (`outside filter` when the location filter matched nobody), plus 🔥/💧 heat icons — see below. When several profiles share the name, a dropdown under it lists each one (address · doubles rating) so you can switch to the right person |
  | Age/Sex | as published on the profile |
  | Doubles / Singles | rating, its reliability score (0–100, coloured green/amber/red), `P` = provisional, `NR` = not rated |
  | Last 10 | wins–losses over that player's 10 most recent decided matches, plus `W4`/`L4` when they are on a run of three or more |
  | Last match | date of the most recent match in that slice |

  The first profile matching the location filter is selected by default; the name is still a button
  that opens the full profile and match history, and picking a different profile reloads that player's
  ratings and Last 10. One match-history request is made per player (four at a time), so a long roster
  takes a few seconds and the table fills in as answers land.

  **Heat icons** next to the name rate how dangerous a player currently is, 1–3 flames. The count is
  the number of these signals the last ten matches show:

  | 🔥 Fire signal | 💧 Water signal |
  |---|---|
  | two or more games won 11-2 or better (in matches they won) | four or more straight losses |
  | three or more wins with every game by 6+ | average margin −3 or worse per game |
  | average margin +4 or better per game | two or more games lost 2-11 or worse |
  | four or more straight wins | no wins at all (three or more decided) |

  One signal = 1 icon, two = 2, three or four = 3 icons (maximum danger). The two sides are exclusive:
  a player on four or more straight losses shows water instead of fire, however lopsided their earlier
  wins were. Hovering the icons shows the exact numbers behind the count.
- **Link players** (research only) — click one row to start a team, then click a second to link the two:
  both rows get a numbered badge in the team's colour, with the team's **average doubles rating** right
  after it, and the card above the table lists every team with its **combined doubles rating** (the sum,
  with the average alongside). Keep clicking pairs to build as many teams as you need; each one is
  numbered and removed individually (×), or all at once with **Clear all**. Clicking a linked row
  unlinks that team, clicking the pending row cancels it, and the name still opens the profile. Handy
  for league caps and picking a doubles pairing.
- **Location filter** — matched against the address text DUPR returns for each profile
  (`shortAddress`, e.g. `Granby, CT, US`), not against any geocoding or radius. Format:
  - comma-separated tokens, any match passes (`CT, MA`);
  - a **2-character** token must equal the state code exactly (`CT` → only Connecticut, so it no longer
    matches "Vi**ct**oria");
  - anything **longer** is a case-insensitive substring of the address (`Quincy`, `Hartford`, `Connecticut`);
  - empty = no filter (every hit); defaults to `CT, MA`.
  Filtering runs client-side because DUPR's own `filter.locationText` parameter is ignored server-side
  (verified: identical totals for `""`, `"CT"`, `"Connecticut"`). Only the first 30 hits per name are
  fetched (`DUPR_MAX_PAGES`), so for very common names widen that if the local match is not in the top 3 pages.
- **Sort by doubles** re-orders rows; in research mode it also ranks the table by doubles rating and
  picks the highest-rated same-name profile for each name.
- **Share Results** — copies the current search as a link (a research search carries
  `mode=research` and, with linking on, `pair=1`). When this browser holds an API key the
  endpoint accepts, the copied link also carries it (`?key=…`), so whoever opens it can run the same
  lookups without pasting anything — anyone holding that link holds the key. Without a working key the
  link only describes the search. The sharer's address bar never keeps the key; the recipient's page
  saves it to `localStorage` and strips it from the address bar just like any other `?key=` link.

## Notes

- DUPR sorts by proximity, so the club's coordinates (`DUPR_LAT`/`DUPR_LNG`, default East Hartford)
  are sent with each query. Only the first 3 pages (30 hits) are scanned per name.
- `limit` must be ≤ 10 — larger values return `400`.
- Profile and match history load on demand when a result row is clicked. The proxy maps the
  6-character DUPR id to DUPR's internal numeric user id (`/player/search/byDuprId`) and caches the
  lookup, profile and first match page per warm container. Match history uses the dashboard's player
  history route (`POST /player/v1.0/{userId}/history`), which replaced the retired unauthenticated
  history route and works with a normal (non-admin) session.
- Ratings carry `doublesReliabilityScore` / `singlesReliabilityScore` (0–100). The page colours them:
  green ≥ 80, amber ≥ 50, red below that. A high rating with low reliability (e.g. rel 10) is weak.
- Results are cached in `tools/dupr/cache.json` for 6 h (`DUPR_CACHE_MINUTES`), so re-running a
  roster costs no extra DUPR requests.
- The cookie expires when DUPR logs the session out. With the refresh token stored (see the Lambda
  notes) the proxy renews it on its own; otherwise copy a fresh one and restart the proxy.

## Env vars

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | HTTP port for the local page |
| `DUPR_COOKIE` / `DUPR_COOKIE_FILE` | `tools/dupr/cookie.txt` | `__Host-dupr_at` (+ `__Host-dupr_rt`) cookie string |
| `DUPR_COOKIE_PARAM` | – | Lambda only: SSM SecureString path read (and rewritten on refresh) instead of `DUPR_COOKIE` |
| `DUPR_AUTH` | – | send this verbatim as `Authorization` instead of a cookie (e.g. `Bearer eyJ…`) |
| `DUPR_LAT` / `DUPR_LNG` | `41.5623209` / `-72.6506488` | search bias location (East Hartford) |
| `DUPR_STATES` | `CT,MA` | comma-separated states treated as "local" |
| `DUPR_MAX_PAGES` | `3` | pages of 10 hits scanned per name |
| `DUPR_CACHE_MINUTES` | `360` | cache TTL |
| `DUPR_THROTTLE_MS` | `250` | pause between DUPR requests |

## About the partner API key

`api.dupr.gg` (the documented API) rejects anonymous calls with
`401 "Authentication error. Please provide a valid API key."`. Per <https://api.dupr.gg/docs>:

- **Public APIs** — "endpoints accessible with external read-only tokens", i.e. tokens **issued by DUPR**;
- **Internal APIs** — swagger login restricted to `@dupr.com` / `@mydupr.com` accounts.

There is no self-serve key page — a partner token is provisioned through DUPR's partner/integration
program (contact via <https://www.dupr.com/partners> or your DUPR account manager). That is why this
tool reuses your own dashboard session instead.

Automated querying may be restricted by DUPR's terms — this is intended for occasional lookups of
your own league rosters against your own account.
