# 🏓 CourtReserve Watcher

Automated 24/7 background scanner for CourtReserve event schedules and registrant lists. 

It tracks evening events (Monday through Friday after 7:00 PM), monitors registrations and waitlists, logs roster changes (joins, leaves, waitlist promotions), and uploads state updates to AWS for real-time viewing. It also keeps persistent year-to-date attendance for the defined tracking window and a running roster of every member seen in any calendar event (all hours).

---

## 🏗️ Architecture

```
┌─────────────────────────┐
│ CourtReserve Web Server │ (Public calendar & details)
└───────────▲─────────────┘
            │ 1. Fetches calendar & participant tables
┌───────────┴─────────────┐
│ GitHub Actions Runner   │ (Runs watcher.js every 15 min)
└───────────┬─────────────┘
            │ 2. Computes diffs & posts updated state.json
┌───────────▼─────────────┐
│ AWS Lambda & S3 Bucket  │ (Backend storage)
└───────────┬─────────────┘
            │ 3. Serves latest data
┌───────────▼─────────────┐
│ Web Viewer UI           │ (Mobile-optimized web frontend)
└─────────────────────────┘
```

---

## 📁 Repository Structure

```
.
├── .github/
│   └── workflows/
│       └── watcher.yml    # GitHub Actions cron schedule (runs every 15 mins)
├── package.json           # Node.js dependencies
├── watcher.js             # Core Node.js scraper & diffing engine
└── README.md              # Project documentation
```

---

## ⚙️ How It Works

1. **Scheduled Runs**: GitHub Actions runs `watcher.js` every 15 minutes using Node.js.
2. **Fetch History**: The script downloads the current `state.json` from the CloudFront distribution to maintain state continuity.
3. **Scan Events**: It scans the upcoming 4 weeks of the CourtReserve calendar for organization `17397`.
4. **Scrape Registrants**: For matching slots (Mon-Fri starting at or after 7:00 PM), it reads the event's `EventsApi/ApiDetails` payload. Requesting it with the member portal's React headers (`X-Requested-By: ReactApp` + `ajaxCall=true`) returns the portal JSON model instead of the legacy HTML tables, which is the only variant that includes each registrant's `OrganizationMemberId` (guests and waitlist entries have none). Names, member ids and spots/capacity come from that model; the old HTML tables are still parsed as a fallback. If one event's details cannot be read (for example a private League Practice Session returns `NotFound`), its previous roster is carried over and the other events in the same time slot still refresh.
5. **Diff & Log**: It compares current participant lists with historical snapshots to detect:
   - ➕ **Joined** / **Waitlist Joined**
   - ➖ **Left** / **Waitlist Left**
   - ⬆️ **Promoted** (Moved from waitlist to registered)
   - ⬇️ **Demoted** (Moved from registered to waitlist)
6. **Upload**: It uploads the refreshed state and change logs back to the AWS Lambda endpoint using a secure header token.
7. **Open Courts** (AWS Lambda, `aws/index.mjs`): Each run reads the booking scheduler for the next 7 days (`CONFIG.courtDaysAhead`) and stores each court's free time windows in `state.courts`. It uses the same feed the CourtReserve booking page renders (`GET /Online/Reservations/ReadConsolidated/{orgId}` with the `X-Requested-By: ReactApp` header), which returns, per slot, the courts that are still bookable. That feed already excludes public events **and other members' reservations** ("Reserved" blocks) and court closures — unlike the older `/api/scheduler/member-expanded` endpoint, which only returns public events to anonymous callers and therefore over-reported free time. Opening hours, courts and the reservation interval come from the scheduler model (`/Online/Reservations/Bookings/{orgId}?sId=...` requested as JSON). Each run also refreshes `state.eventDays` with every calendar event for the scanned days (adding new events and dropping deleted ones), while participant tracking stays limited to the configured days/times; the viewer uses `state.eventDays` to label blocked event blocks in the Open Courts timeline. Event start/end times also refine the booking feed's rounded 30-minute boundaries so a 7:15 PM event does not appear as a 7:30 PM block. The viewer shows the windows in the Day view (per court) and Week view (combined, with number of free courts).
8. **Member IDs & barcodes** (viewer, `barcode.js`): Every roster name is a button. Tapping one opens a participant sheet with the stored `OrganizationMemberId` plus a Code 128 barcode generated from it (the renderer lives in `barcode.js`, no external library) so it can be scanned at check-in. The same file powers **`barcode.html`** ("Check-in barcode" in the menu): it reads the name saved in this browser (`localStorage.crw_user_name`), finds that person in the latest `state.json`, and shows their details, member id and barcode full-size — with their attendance (sessions/hours for the selected week, month, year or all-time) and upcoming sessions listed below. The participant sheet shows the same period stats under the barcode. If the name has no upcoming session, the last seen id is cached in `localStorage.crw_member_id` so the barcode still works. Snapshots keep the id next to each person in `people[name].id`, while the roster arrays stay plain name lists, so older `state.json` files keep rendering.
9. **Activity feed** (viewer, `activity.html` + `activity.js`): The change log is a standalone page in the page menu rather than a Day/Activity tab. It reads the same `state.json`, groups joins/leaves/promotions by day, and refreshes every minute (and when the tab becomes visible).
10. **Haptic feedback** (`haptic.js`): A short vibration tick acknowledges taps — participant names (before the member-ID/barcode sheet opens), watch stars, copy buttons, day navigation, refresh, and page-menu links. `navigator.vibrate` is silently ignored on browsers without support (iOS Safari, desktops).
11. **Offline cache** (viewer): Every successful `state.json` load is kept in `localStorage.crw_data_cache`. If a fetch fails — no connection, server down, flaky mobile data — the Watcher, Activity feed and Check-in barcode pages render that last good snapshot instead of an error, and the header switches to "Offline — showing cached data". Cached renders are read-only (no change alerts), and the next successful poll replaces them automatically. The service worker still serves the app shell offline, so the whole viewer opens without a network.
12. **Members & attendance history** (`members.html` + `members.js`): The scanner also fetches participant details for every event on the calendar, not only the tracked evening slots.
    - `state.attendance.slots` is a persistent per-slot ledger of registered players in the configured tracking window (`CONFIG.days` + `startAtOrAfterMinutes`), with their event duration. It survives snapshot pruning, so the **Tracked hours** tab can summarise sessions and hours per player by year. Only sessions that have started are counted; waitlist entries are excluded.
    - `state.members.list` is a running list of every registered player seen in any event (all hours, including daytime events), with member id, first/last event date, all-time sessions/hours, per-day buckets (`days`, kept for the current and upcoming year) and last event. `state.members.occurrences` tracks the current scan window so cancellations update totals without double-counting reruns, then ages out as history stays in the list. The **All members** tab searches/sorts this complete roster (guests are tagged) and its **Period** selector (This week / This month / This year / All time) shows each member's sessions and hours for that period. The **Tracked hours** tab has the same period selector plus a year selector under All time for year-end summaries.

---

## 🚀 Setup & Installation

### 1. Local Setup
To run the script locally on your machine:

```bash
# 1. Clone the repository
git clone https://github.com/YOUR_USERNAME/courtreserve-watcher.git
cd courtreserve-watcher

# 2. Install dependencies
npm install

# 3. Run the watcher manually
node watcher.js
```

### 2. GitHub Actions Automation
1. Push all files (`watcher.js`, `package.json`, and `.github/workflows/watcher.yml`) to your GitHub repository.
2. Ensure GitHub Actions is enabled under **Settings > Actions > General > Allow all actions**.
3. The workflow will run automatically every 15 minutes. You can also trigger it manually from the **Actions** tab by selecting **CourtReserve Watcher Automated Scan** and clicking **Run workflow**.

---

## ⚙️ Configuration Options

You can adjust tracking filters directly in `watcher.js` inside the `CONFIG` object:

```javascript
const CONFIG = {
  orgId: '17397',                      // CourtReserve Organization ID
  days: [1, 2, 3, 4, 5],               // Target days: 0=Sun, 1=Mon, ..., 6=Sat
  startAtOrAfterMinutes: 19 * 60,      // Filter events starting at or after 7:00 PM
  weeksAhead: 4,                       // Number of weeks ahead to scan
  maxLogEntries: 3000,                 // Maximum log history retained
  concurrency: 3,                      // Parallel HTTP request limit
  stateUrl: '...',                     // Public CloudFront URL for historical state
  upload: { 
    url: '...',                        // AWS Lambda endpoint URL
    token: '...',                      // Authorization token header
    maxLog: 500 
  }
};
```

---

## 📱 Viewing Results

Access the viewer interface from any desktop or mobile browser at:

---

## 🧰 Tools

### `tools/dupr` — DUPR rating lookup
Local proxy + page for pulling DUPR ratings for a list of names (filtered to CT/MA) using your own
logged-in DUPR session: `npm run dupr` → <http://localhost:8787>. Setup and caveats:
[`tools/dupr/README.md`](tools/dupr/README.md). The session cookie lives in
`tools/dupr/cookie.txt`, which is git-ignored.
`https://d22bq7zsasshul.cloudfront.net/viewer.html`

### `tools/cpl` — CrossCourt Pickleball League dashboard
Read-only dashboard for the public CPL data, pinned to the **CT / MA** region: standings
(season and career), teams and rosters, searchable players, schedules, the playoff bracket, and
match scorecards.
The upstream API only allows CORS from the CPL site, so this tool ships its own small proxy:
`npm run cpl` → <http://localhost:8788>. The GitHub Pages copy calls the proxy Lambda from
[`aws/cpl-template.yaml`](aws/cpl-template.yaml) (deploy notes, region filter and the read-only
endpoint list: [`tools/cpl/README.md`](tools/cpl/README.md)).

**Day view navigation:** the day strip above the day scrolls on its own (swipe on touch, scroll
horizontally on a trackpad, or drag the scrollbar) and spans the dates present in `state.json`,
padded out to full weeks — tap any day to open it. On phones exactly seven days fill the screen at
once; on desktop the day cells are wider. The page content itself also moves one day at a time with a
left/right swipe, a horizontal trackpad gesture, or the ← / → keys. Vertical scrolling is unaffected.

**Device notifications:** when you star an event, the app asks once for notification permission
(the bell in the header does the same, and toggles alerts off/on afterwards). Every watch-change
toast for a watched event is mirrored to the device, so it still reaches you with the tab in the
background or another app open. Tapping the notification opens the app on that event's day, and
dismissing the toast dismisses its system notification. Toasts can be dismissed with their close
button, by tapping them, or with a left/right swipe.

---

## DinkLeague - pickleball league manager

[`pickleball-league/`](pickleball-league/README.md) is a separate, self-contained pickleball league
manager (setup wizard, players and teams of any size, weekly availability and substitutions,
rematch-aware auto-scheduling, mobile courtside scoring with lineups, and team + player standings).
It runs locally with `npm run league` (http://localhost:8790; set `ADMIN_PIN` or read the startup log
for the organizer PIN) and deploys to AWS with
`npm run league:deploy` (Lambda Function URL + DynamoDB + S3/CloudFront). Details, API and rules:
[`pickleball-league/README.md`](pickleball-league/README.md).