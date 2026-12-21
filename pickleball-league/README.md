# DinkLeague — pickleball league manager

A small, self-contained league HQ for a recreational pickleball league:

- **Setup wizard** — league name, season, venue, weekly league nights, game format (singles or doubles),
  games per match (1–7), win-by, scoring style (side-out or rally), standings points, roster limits,
  courts and start times.
- **Players & teams** — searchable player directory with DUPR, gender, active/inactive status and
  optional contact notes (only shown to the organizer). Teams hold more than two players and every
  player can be on one team at a time.
- **Weekly auto-scheduling** — flag who is available each week, add week-scoped substitutes, then let
  the scheduler pair every eligible team into one match per league night. It minimizes rematches,
  respects `minRosterSize` / `minAvailablePerTeam`, balances home/away and fills `courts × start times`.
- **Courtside scoring console** — full-screen mobile-first scoring with +1/−1 per side, game-by-game
  tabs, lineup selection from the week's effective roster (permanent roster + subs), partner-rotating
  lineup suggestions (teammates partner with everyone before repeating; cross-team matchups are
  randomized), draft saving, automatic local backup, and server-side validation on finalize.
- **Standings** — team standings and player standings derived from finalized matches only, with a
  "hide players with 0 games" filter.
- **Substitutions & roster management** — free agents can replace a rostered player for a single week;
  finals lock a week's substitutes until the match is reopened.
- **Safe reopen** — a finalized match can be reopened, re-scored and finalized again; standings always
  recompute from finals.

The brand is **DinkLeague**. The app is a vanilla HTML/CSS/JS single-page app with no build step; the API
is one AWS Lambda function with a single DynamoDB table. Everything is deployed from this folder with
CloudFormation.

## Architecture

```
Browser (desktop + mobile SPA, hash routing, bundled fonts)
        │
        │  https://<cloudfront-domain>          (static app)
        ▼
CloudFront (OAC, HTTPS only, security headers)
        │
        ▼
Private S3 bucket  (index.html, config.js, lineups.js, app.js, styles.css, fonts, icons)

        │  fetch(apiBase + "/bootstrap" | "/players" | …)  +  x-admin-pin header for writes
        ▼
Lambda Function URL  →  Lambda (Node.js 22, arm64)  →  DynamoDB (one on-demand table, PITR on)
        │
        └─ CloudWatch Logs (14-day retention)
```

| Resource | Purpose |
| --- | --- |
| `pickleball-league/infra/template.yaml` | CloudFormation template for every resource below |
| DynamoDB table `<stack>-data` | Single table (`pk = "LEAGUE"`, `sk` per item type), on-demand, encrypted, PITR enabled |
| Lambda `<stack>-api` + Function URL | Framework-free JSON API (`lambda/app.mjs` + `lambda/domain.mjs` + `lambda/dynamo-store.mjs`) |
| S3 bucket `<stack>-site-<account>` | Private; only this CloudFront distribution can read it (OAC + bucket policy) |
| CloudFront distribution | HTTPS site, managed caching disabled, response headers policy (CSP, HSTS, nosniff, frame DENY) |

## Local development

Requirements: Node.js 22+ for the local server and tests. No `npm install` is needed — the backend uses
only Node built-ins; the AWS SDK is provided by the Lambda runtime once deployed.

```bash
cd pickleball-league
npm run dev            # http://localhost:8790, organizer PIN 2468
# or from the repository root:
npm run league
```

The dev server serves `web/` and `/api/*` on the same origin using the same API code as Lambda, with a
JSON file store (`.data/league.json`, git-ignored). Nothing is pre-seeded: open the page, sign in with
the PIN, and the setup wizard appears.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8790` | Local HTTP port |
| `HOST` | `127.0.0.1` | Bind address |
| `ADMIN_PIN` | `2468` | Organizer PIN for local dev |
| `LEAGUE_DATA` | `.data/league.json` | JSON file used as the local store |

`web/config.js` stays as `apiBase: "/api"` in the repo for local dev. The deploy script writes the
production API base into its own staged copy (`.deploy/web/config.js`) before uploading.

### Tests

```bash
npm test               # from pickleball-league/ (node --test tests/*.test.mjs)
# or from the repository root:
npm run league:test
```

`tests/domain.test.mjs` covers league/player/team validation, roster rules, substitutions, the
auto-scheduler, match validation and standings. `tests/api.test.mjs` exercises the HTTP router
end-to-end against an in-memory store (auth, setup, teams, subs, scheduling, scoring, reopen).
`tests/lineups.test.mjs` covers the suggested-lineup planner: full partner round-robin when enough
games are played, fresh partnerships and balanced appearances otherwise, manual-pick preservation,
singles rotation and randomized cross-team matchups.

## Deploy to AWS

Requirements: AWS CLI v2 configured with credentials (`aws sts get-caller-identity` must work) and a
lowercase stack name (used in S3 bucket names). The default target is `us-east-1`.

```bash
cd pickleball-league
npm run deploy         # or: node scripts/deploy.mjs [--stack pickleball-league] [--region us-east-1]
# from the repository root:
npm run league:deploy
```

What the script does:

1. Verifies the AWS caller identity and resolves the organizer PIN: `LEAGUE_ADMIN_PIN` if set,
   otherwise `.deploy/admin-pin`, otherwise generates a random 6-digit PIN and saves it there.
   `.deploy/` is git-ignored.
2. Creates the artifact bucket `pickleball-league-artifacts-<account>-<region>` if needed.
3. Runs `aws cloudformation package` on `infra/template.yaml` (zips `lambda/` into S3).
4. Runs `aws cloudformation deploy --capabilities CAPABILITY_IAM` for the stack (`pickleball-league` by
   default), passing the PIN as the `NoEcho` parameter `AdminPin`. Takes a few minutes the first time
   (CloudFront distribution creation).
5. Reads the stack outputs `SiteUrl`, `ApiBase`, `SiteBucketName`, `DistributionId`.
6. Stages `web/` in `.deploy/web/` with a generated `config.js` pointing at `ApiBase`, uploads each
   file to the private site bucket with the right `Content-Type` and `Cache-Control` (HTML/config are
   `no-cache`, fonts one day, other assets one hour), and removes stale keys.
7. Creates a CloudFront invalidation for `/*`.
8. Calls `GET <ApiBase>/health` as a smoke check and prints the site URL, API base and organizer PIN.

The stack outputs are also visible with:

```bash
aws cloudformation describe-stacks --stack-name pickleball-league \
  --query "Stacks[0].Outputs" --output table
```

### Organizer PIN

There are no user accounts; one shared organizer PIN protects every write. The browser keeps it in
`sessionStorage` (`dinkleague_pin`) after you unlock, and sends it as the `x-admin-pin` header. It is
never stored in the static site. Requests without a valid PIN can still read public league data
(teams, schedules, scores, standings) but never contact details, and every mutation returns `401`.

- The deployed PIN lives in `pickleball-league/.deploy/admin-pin` (git-ignored) and in the stack
  parameter `AdminPin` (`NoEcho`) / Lambda environment. Anyone with access to the AWS account or Lambda
  configuration can read it.
- To rotate it: `LEAGUE_ADMIN_PIN=123456 npm run deploy` (any 4–64 character value). The script updates
  the saved PIN file and the stack; users with the old PIN are prompted to unlock again.
- To lock a browser: use "Lock organizer mode" in the sidebar/top bar or simply close the tab.

CORS on the Function URL allows any origin because authentication is a custom header, not cookies;
a wildcard origin grants nothing a direct HTTP client could not already do. The API also works when
called directly with bare paths (`GET https://<function-url>/bootstrap`). If you want to restrict
origins to your CloudFront domain, add a `Cors` / `AllowedOrigins` restriction in the template after the
first deploy.

### Cost

At typical recreational-league volume everything fits in free/low tiers: DynamoDB on-demand has no
fixed cost (storage is a few KB, PITR costs cents), Lambda and CloudFront have generous free tiers, S3
storage is under a megabyte. The stack keeps its data and bucket on stack deletion (`Retain`).

## Data model

One DynamoDB table with partition key `pk` (always `LEAGUE`) and sort key `sk`:

| `type` | `sk` | Notes |
| --- | --- | --- |
| `league` | `LEAGUE` | Settings, courts, time slots, recent activity feed (last 60 entries) |
| `player` | `PLAYER#<uuid>` | Name, DUPR, gender, active flag, optional contact fields |
| `team` | `TEAM#<uuid>` | Name, colour, captain, active flag, roster (player ids) |
| `week` | `WEEK#01` … | Date, availability map, substitutions, auto-scheduler report |
| `match` | `MATCH#01#<uuid>` | Week, date/time/court, teams, status, games with lineups/scores |

A single consistent `Query` loads the whole league, which is what `buildState()` turns into bootstrap
state (league, players, teams, weeks, matches, computed standings, activity). Reads use
`consistentRead: true`; writes use batch writes with retry on unprocessed items.

## API

Base URL: local dev `/api`, production `<ApiBase>`. All responses are JSON with
`cache-control: no-store`. Organizer routes require the `x-admin-pin` header.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | public | `{ ok, storage, time }` |
| `POST` | `/auth` | PIN | Verify the organizer PIN |
| `GET` | `/bootstrap` | public (admin extras with PIN) | Full app state; contact fields and `meta.isAdmin` only with a valid PIN |
| `PUT` | `/league` | admin | Create the league (+ weeks) or update settings (validated against existing schedules/results) |
| `POST` | `/players` | admin | Add player |
| `PUT` / `DELETE` | `/players/:id` | admin | Edit / remove player (removal blocked if rostered, subbing or has match history) |
| `POST` | `/teams` | admin | Create team |
| `PUT` / `DELETE` | `/teams/:id` | admin | Edit / remove team (removal blocked if linked to matches) |
| `POST` | `/teams/:id/roster` | admin | Add a free agent to the roster |
| `DELETE` | `/teams/:id/roster/:playerId` | admin | Remove from roster (also clears subs that referenced them) |
| `PATCH` | `/weeks/:n/availability` | admin | Set a player's availability for week `n` |
| `POST` | `/weeks/:n/subs` | admin | Add a week-scoped substitution (out rostered player → in free agent) |
| `DELETE` | `/weeks/:n/subs/:subId` | admin | Remove a substitution |
| `POST` | `/weeks/:n/auto-schedule` | admin | Auto-schedule one week (replaces non-final matches; blocked if the week has a final) |
| `POST` | `/schedule/auto` | admin | Auto-schedule `{ weekNumbers: [...] }` (or every week without finals) |
| `POST` | `/weeks/:n/matches` | admin | Add a manual match (team pair, time slot, court) |
| `PUT` | `/matches/:id` | admin | Save a draft (`{ status: "scheduled", games }`) or finalize (`{ status: "final", games }`) |
| `DELETE` | `/matches/:id` | admin | Delete a non-final match |
| `POST` | `/matches/:id/reopen` | admin | Reopen a final match (clears games/status; removes its result from standings) |

Errors use `{ error: "<code>", message: "<human readable>" }` with status `400`, `401`, `404`, `409`
or `413`.

## Rules implemented in the backend

- **Formats** — `gameType` is `doubles` (2 players per side per game) or `singles` (1). `gamesPerMatch`
  is 1–7. Scoring is `sideout` or `rally`; games are played to `pointsToWin` and must be won by `winBy`.
  `winPoints`, `drawPoints` and `lossPoints` feed team standings.
- **Match validation** — a match can be finalized only when every configured game has a legal lineup
  from that week's effective roster and a valid winning score (a tie or a score inside `winBy` fails with
  a specific message). Drafts may be partial.
- **Rosters & subs** — teams have `minRosterSize`…`maxRosterSize`; only active free agents (not on a
  roster, not already subbing that week) can substitute, at most `maxSubsPerWeek` per team per week.
  A team needs at least `minRosterSize` rostered players and `minAvailablePerTeam` available effective
  players to be scheduled. Subs in a week with final results are blocked until those finals are reopened.
- **Auto-scheduler** — each active team plays at most once per week; eligible teams are paired to
  minimise rematches (exact bitmask DP up to 16 teams, greedy above), with fairness ordering and
  home/away balance; matches are placed into `timeSlots × courts` and the report is stored on the week
  (`ineligible` teams with reasons, `sitOuts`, open slots). Re-running replaces non-final matches.
- **Standings** — team standings: played, wins, losses, draws, games won/lost (diff), points, points
  for/against (diff); player standings: games played, wins, losses, win percentage, points
  for/against (diff) and sub games — all computed from final matches only. Team ties break by wins,
  game differential, point differential, points for, then name; player ties by wins, win percentage,
  point differential, games played, then name.
- **Suggested lineups** — when a match opens (or an organizer taps auto-fill), each team's empty
  lineup spots are filled from that week's available effective roster. Doubles partnerships rotate so
  every teammate pairs with every other teammate before any pair repeats (a full round robin fits in
  `N × (N − 1) ÷ 2` games, e.g. 3 games for 3 players or 6 games for 4), appearances stay balanced,
  and the two teams' pairings are matched into games in random order. Existing manual picks are kept;
  "Shuffle lineups" re-rolls all pairings when every spot is already full.

## Folder layout

```
pickleball-league/
├─ infra/template.yaml      CloudFormation: DynamoDB, Lambda + Function URL, S3, CloudFront, headers policy
├─ lambda/
│  ├─ domain.mjs            validation, scheduling, match validation, standings, buildState
│  ├─ app.mjs               HTTP router + handlers (shared by Lambda and local dev server)
│  ├─ dynamo-store.mjs      DynamoDB single-table store
│  └─ index.mjs             Lambda Function URL entry point
├─ scripts/
│  ├─ dev.mjs               local server (static files + /api) on port 8790
│  ├─ file-store.mjs        JSON file store for local development
│  └─ deploy.mjs            package + deploy + upload web + invalidate CloudFront
├─ tests/                   node --test suites (domain + API + lineup planner)
└─ web/                     index.html, app.js, lineups.js, styles.css, config.js, fonts/, icons
```

The existing CourtReserve Watcher app in the repository root is untouched; it only links here from its
README, `package.json` scripts and `.gitignore`.
