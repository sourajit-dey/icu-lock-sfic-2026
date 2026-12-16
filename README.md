# ICU Bed-Locking System (`icu-lock`)

Prototype for the Seva First Innovation Challenge 2026 (Eastern Region).
The build plan and every rule live in `AGENT.md`. The design contract lives in
`DESIGN.md`.

## Status

**All phases P0-P9 built.** 344 tests green, `npm run build` succeeds, and
`npm run reset && npm start` brings up the full system on one port: ambulance
driver page at `/a/<token>` (QR, GPS replay with `?replay=R1`), hospital
console at `/hospital`, Swasthya Bhawan admin at `/admin` with the Simulator
panel. `npm run scenario:check` plays the whole §17.2 story headless twice
and asserts every `expect` through the real API.

| Path | What it is |
|---|---|
| `DESIGN.md` | The design system: tokens, components, status vocabulary, ambulance rules, accessibility |
| `DESIGN.apple-reference.md` | The untouched Apple analysis `DESIGN.md` was derived from |
| `design/preview.html` | Static gallery of every component and state — open it directly, no build step |
| `web/src/styles/tokens.css` | Tokens, light and dark |
| `web/src/styles/components.css` | Component classes used by both the app and the preview |
| `web/src/styles/preview.css` | Preview-page furniture only, never imported by the app |
| `web/src/components/*.jsx` | The shared components from `DESIGN.md` §6 |
| `.agent/rules/design.md` | The rule file other agents must read before touching UI |
| `server/src/config.js` | Every constant in the system, plus the secrets guard |
| `server/src/domain/*.js` | Pools, freshness, ETA, matching, state machine — pure, tested |
| `server/src/store/eventLog.js` | Hash chain, allowlist, verify against an anchor, `anchors.log` |
| `server/src/store/memoryStore.js` | One transaction queue, draft-then-swap commits, effects, snapshots, spent nurse actions, post-commit subscriptions |
| `server/src/services/tokens.js` | Ambulance HMAC, hospital/admin JWT, nurse action token, gate pass |
| `server/src/services/credentials.js` | PIN comparison in constant time, ambulance allowlist |
| `server/src/services/offering.js` | Ranking/offer composition for create, refill and rejection |
| `server/src/services/watchdog.js` | Injectable clock: ACK escalation, silence/divert prompts, lock expiry |
| `server/src/services/alerts.js` | Derived alerts from the snapshot (AGENT.md §12.3) |
| `server/src/services/notifier.js` | Mock SMS outbox and the clinical-data guard |
| `server/src/services/ocr.js` | Gemini Vision slip OCR, allowlist normalisation, 4 s timeout and cached fallback |
| `server/src/services/photos.js` | Memory-only photo store, magic-byte sniffing, TTL and per-request deletion |
| `server/src/sockets/index.js` | Socket.io auth, room isolation, snapshots/resync, live event fan-out |
| `server/src/http/*.js` | Auth middleware, rate limiter, zod wrapper, presenters, error mapping, views |
| `server/src/routes/*.js` | Auth, ambulance, hospital, gate, nurse, admin and state routes |
| `server/src/app.js` | Express composition: helmet/CSP, CORS, JSON limit, health, routes, 404, error shape |
| `server/src/index.js` | Boot: HTTP + Socket.io + watchdog, graceful shutdown |
| `server/test/` | 344 domain, store, audit, config, API, watchdog, realtime, OCR and photo tests |
| `scripts/gen-secrets.js` | Prints two strong secrets (`npm run secrets`) |
| `scripts/reset.js` | Seeds hospitals/PINs/tokens, QR sheet + credentials card, fresh audit chain (`npm run reset`, §17.1) |
| `scripts/scenario-check.js` | Headless full-story verification, twice in a row (`npm run scenario:check`, §17.2) |
| `scripts/sim-race.js` / `sim-ambulances.js` | Four-ambulance last-bed race / background simulated ambulances (`npm run sim:race`, `sim:ambulances`) |
| `scripts/tamper-test.js` | Tampers a COPY of the audit chain and reports the first broken seq (`npm run tamper-test`) |
| `scripts/fetch-routes.js` | Fetches real road polylines from OSRM into `data/routes/*.json` (`npm run routes:fetch`, dev-time only) |
| `server/src/sim/` | Scenario player (loopback API driver), sim routes (SIMULATOR=true only), world/seed builders, route geometry |
| `scenarios/world.json` + `story.json` | The hardcoded story (§17.2): 5 fictional hospitals on the NH-16 corridor, cast and timeline |
| `web/src/main.jsx` | Router: `/a/:token`, `/hospital`, `/admin` on one port |
| `web/src/pages/hospital/HospitalPage.jsx` | Nodal console: Offers (photo + vitals + accept/reject/ER Full, watchdog prompts), Beds, Gate Scan (camera or paste), History |
| `web/src/pages/admin/AdminPage.jsx` | Live map + Ambulances/Beds/Alerts tabs, audit Verify/Anchor, Simulator panel |

## Run it

```
npm install
npm run secrets          # paste the two lines into .env
npm run reset            # seed hospitals, PINs, QR sheet (out/), fresh audit chain
npm run build            # web build served by Express on the same port (or npm run dev:web)
npm start                # http://localhost:3000/api/health
npm test
npm run dev              # same server, restarts on change
npm run scenario:check   # headless story verification (twice)
```

Presentation flow (§23): with `SIMULATOR=true` and `SCENARIO_SPEED=40` in
`.env`, run `npm run reset`, print `out/qr-sheet.html`, start the server,
open `/admin` (phone-hotspot laptop), press **Play story**, and scan the
WB-01 QR (`?replay=R1`) with the real phone. `npm run sim:race` and
`npm run tamper-test` run against the same live server.

### Deploy checklist (Render)

1. Set strong `JWT_SECRET` / `HMAC_SECRET` (`npm run secrets`), never defaults.
2. Set `PUBLIC_BASE_URL` to the deployed origin - it is printed into every QR.
3. `NODE_ENV=production` requires a real `GEMINI_API_KEY` with `OCR_MODE=gemini`
   (cached OCR is refused in production by design).
4. Build: `npm install && npm run reset && npm run build`; start: `npm start`.
   `trust proxy` is already set for Render's TLS terminator.
5. For the event: `SIMULATOR=true`, `SCENARIO_SPEED=40`, `ACK_SLA_SEC=90`.
   Afterwards set `SIMULATOR=false` (or take the service down) - the sim
   routes and GPS replay then do not exist.

## After hosting

Once hosted over HTTPS (Render, `cloudflared`, or `ngrok`), prepare the scannable QR stickers:

1. Deploy on an HTTPS host (Render) or behind an HTTPS tunnel (`cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`).
2. Set `PUBLIC_BASE_URL` in `.env` / host environment to that HTTPS origin and ensure strong `JWT_SECRET` and `HMAC_SECRET` are set (`npm run secrets`).
3. Run `npm run qr` to generate `out/qr/<ID>.png` and printable `out/qr-sheet.html` encoding `PUBLIC_BASE_URL/a/<token>` (plus `?replay=R1` for `WB-01` when `SIMULATOR=true`). While `PUBLIC_BASE_URL` is unset or localhost, `npm run qr` prints `"Set PUBLIC_BASE_URL after hosting"` and exits cleanly.
4. Scan a sticker with any phone camera to open `/a/<token>`.
5. Note on browser permissions: live gate QR camera (`getUserMedia`) and real phone geolocation require **HTTPS**. The ambulance slip photo (`<input type="file" accept="image/*" capture="environment">`) and `?replay=R1` work over plain HTTP (Wi-Fi / localhost).

Start from the template:

```
copy .env.example .env
```

The server refuses to start unless `JWT_SECRET` and `HMAC_SECRET` are at least
32 characters, differ from each other, and are not defaults (AGENT.md §13).

## The design gallery

```
start design\preview.html
```

`preview.html?theme=dark` opens it in dark mode. The toggle in the top bar works
without reloading.

## Decisions

1. **Design language: Apple's shell, a hospital's rules.** `AGENT.md` asked for
   a Vercel-like monochrome system (Geist, black/white, radius 8). It now uses
   Apple's visual language instead — SF Pro with negative display tracking,
   parchment and white surfaces, hairlines instead of shadows, one accent blue
   `#0066cc` — while keeping the operational status layer from §18 (green /
   amber / red / blue, always icon plus text) exactly as specified.
   Rationale: the shell makes the screen calm; the status layer is what a
   stressed driver reads. Neither replaces the other. `AGENT.md` §18 was
   rewritten to match and no longer mentions Geist or the Vercel style.
2. **Card radius is 18 px, not 8 px.** Apple's card radius, kept for the shell.
   Controls stay at 11 px, small controls 8 px, badges and primary buttons are
   pills. This is the one measurable deviation from the old §18.
3. **Text scale gains an 18 px body step (`body-lg`) and a 56 px numeric step.**
   The ambulance screen needs both; hospital and admin still use 17/14.
4. **Status hues are accessible variants, not Apple's system colours.** ok
   `#248a3d`, warn `#c93400`, bad `#d70015` pass 4.5:1 on their own tints;
   dark mode uses `#30d158 / #ff9f0a / #ff453a` with 14% alpha tints.
5. **Dark-mode filled buttons use `#0071e3` with white text**, not the lighter
   link blue, because `#2997ff` with white text is only 3.0:1.
6. **Container queries, not viewport queries, reflow cards.** `OfferCard` and
   `AlertRow` stack when their own card is under 430 px, so they behave the same
   in a narrow console column and on a phone.
7. **No webfont request.** SF Pro is used when present (macOS/iOS), otherwise
   `system-ui` (Segoe UI on Windows, Roboto on Android). No Google Fonts, no
   Geist, no icon font — icons are inline SVG in `Icon.jsx`.
8. **Express 5.** Chosen for native async error propagation; every future route
   handler can throw and land in one error shape instead of a `try/catch` per
   handler. The dependency versions are the current majors (Express 5.3,
   Zod 4.6, Helmet 9, Vitest 5).
9. **`dotenv` loads `.env` in `index.js`, not in `config.js`.** `config.js`
   stays a pure function of the environment it is handed, which is what makes
   the guard testable without spawning a process. `npm run secrets` exists so a
   fresh clone can satisfy the guard in one step.
10. **The guard reports every problem at once, and rejects phrases, not just
    exact defaults.** Length, exact default values, default-looking fragments
    (`changeme`, `password`, `your-secret`), repeated patterns, and equal
    JWT/HMAC secrets are all refused. `config.js` also refuses
    `PUBLIC_BASE_URL=localhost` in production, because that string is printed
    into every ambulance QR code.
11. **Terminal output is ASCII.** PowerShell on Windows renders `•` and `—` as
    mojibake in a legacy console, so boot errors and logs use `-`.
12. **The absence of `/api/demo/*`, `/api/dev/*` and (when the simulator is off)
    `/api/sim/*` is a test, not a convention.** Three routes are asserted to
    return `404 {"error":"NOT_FOUND"}` before any feature route exists.
13. **Matching has one explicit relaxed pass.** The strict pass needs the
    capability, the pool class and `vacant - softHeld > 0`. If it finds nobody,
    the second pass drops the capability requirement (and the soft-hold
    requirement) and keeps `vacant > 0`, scoring capability at 0.8. Without
    this, the 0.8 "general ICU" score in §7.2 could never happen.
14. **Transitions return effects instead of touching pools.** `state.js` says
    `LOCK_BED`; `memoryStore` will apply it, check the invariant, and on
    `NO_VACANCY` call `lockFailed` with the *previous* request. This is what
    makes the four-way race test (P2) honest.
15. **ETA speed is seeded, then smoothed.** The first ping has no speed sample;
    the second seeds the EMA; below three valid pings the ETA uses the fleet
    average of 40 km/h (AGENT.md §7.1). A sample is clamped before it enters the
    EMA, so a red light cannot make the ETA explode.
16. **Freshness is UI-neutral and pure.** `freshness.js` returns levels and
    factors only; wording such as "verified 12 min ago" lives in one helper, so
    the hospital console and the offer card cannot drift apart.
17. **Transactions draft, then swap.** A transaction mutates private copies of
    the pools and requests; on success the store swaps whole `Map`s, so a throw
    cannot leave half a change. Audit inputs are validated before the swap and
    appended after it. Effects from `state.js` are applied through the pool
    rules inside the transaction, which is why the four-way race test is real.
18. **The audit allowlist rejects keys, not values.** Any field outside the
    fixed event shape is refused by name, so `notes`, `vitals`, `diagnosis`,
    `patientName` and `photoRef` cannot enter the chain even as empty strings.
    Reason codes are a closed list; unknown codes are rejected.
19. **The hash covers `prevHash` twice — deliberately.** The spec reads
    `sha256(prevHash + canonicalJSON(event))`, and `prevHash` is also an event
    field. Keeping both makes the link explicit in the digest and costs nothing.
20. **Anchors are opt-in by path.** `createEventLog()` keeps anchors in memory;
    passing `ANCHORS_LOG_PATH` (`data/anchors.log`) writes NDJSON. Verification
    compares against the latest anchor and reports the first broken `seq`.
    Wiring the path and the hourly anchor happens when the app composes the
    store in P3/P4.
21. **One active request per vehicle is a store rule, not a route rule.** Every
    `saveRequest` checks the committed and drafted requests, so no future route
    can bypass it.
22. **Four credentials, four purposes.** The ambulance token is HMAC over the
    registration number (rotate `HMAC_SECRET` and every QR sheet dies at once);
    hospital and admin sessions are HS256 JWTs with a role claim; nurse actions
    are separate HMAC-signed tokens bound to one hospital, class and prompt; gate
    passes are signed tokens carrying `lockEpoch`. A hospital JWT cannot be
    replayed on an admin route, and an ambulance token cannot be used as a
    session. A failed login records a hospital id only when it matches a seeded
    hospital, so the audit trail cannot be used to smuggle in free text.
23. **A nurse token is spent inside the bed transaction.** `tx.consumeAction(jti)`
    records the `jti` only if the whole transaction commits, so a replay gets
    `ACTION_ALREADY_CONSUMED` and a failed transaction does not burn the token.
24. **Pass expiry uses the injectable clock, session expiry uses the real one.**
    Gate passes are verified with `ignoreExpiration` and compared against
    `clock()`, which keeps the demo on a fixed clock honest. Login JWTs keep
    jsonwebtoken's real expiry, which is what a phone in the field needs.
25. **Rate limits are fixed windows in memory.** Login limits key on hospital
    plus IP, creation and pings on the registration number, nurse actions on IP.
    All limits live in `config.RATE_LIMITS`; the limiter's clock is injectable,
    so the 429 tests do not sleep.
26. **Hospital identity comes only from the JWT.** No route reads a hospital id
    from a body or path to decide *who* is acting; the path only names the
    resource. That is why there is no endpoint where hospital A can address
    hospital B's pool.
27. **A rejection never leaves the board empty while a candidate exists.** If the
    last pending offer is rejected, the next ranked hospital is escalated in the
    same transaction. A lock failure re-fans out to the remaining candidates and
    excludes the hospital that lost the bed. `giveUp` closes the request as
    `REJECTED_ALL` only when nothing is left.
28. **The admin is read-only.** Admin routes expose overview, alerts and audit;
    bed counts and request decisions stay behind a hospital JWT. Admin presenters
    always null `unverifiedVitals` and `photoRef`, and a test asserts the JSON
    does not contain a vital value.
29. **The notifier guard is a deny-list of clinical categories.** Vitals (BP,
    SpO2, temperature, GCS), diagnoses, and patient-identifying fields are
    rejected with `NOTIFIER_SENSITIVE_DATA`; the fixed templates pass. The mock
    outbox never leaves the process.
30. **CSP allows the map, not scripts.** Helmet's defaults stay, with image
    sources for OpenStreetMap/Carto tiles, `connect-src` for sockets, and
    `style-src 'unsafe-inline'` because Leaflet positions markers with inline
    styles. Scripts remain same-origin.
31. **The watchdog picks candidates from a snapshot, then re-checks inside each
    transaction.** A tick never acts on stale state: if a hospital accepted or a
    request ended between the scan and the transaction, the action becomes a
    no-op. All timers still come from the injected clock, so the tests advance
    time instantly instead of sleeping.
32. **Silence is a prompt, never a release by itself.** A silence prompt is sent
    once per contact; auto-release requires all four AGENT.md §9 conditions
    (over `RELEASE_MIN`, last ETA over `ETA_CLOSE_MIN`, no Keep lock, no GPS
    anomaly). Lock expiry applies the same close-arrival, Keep lock and anomaly
    protections. A mock SMS goes to the driver and the hospital gets the
    `watchdog:prompt` socket event with Keep lock / Release actions it already
    had in P3.
33. **The ACK deadline is enforced in the domain, not only by the timer.** An
    accept after `deadlineAt` returns `OFFER_EXPIRED` (410) even if the watchdog
    has not ticked yet, so a slow request cannot jump the escalation rule.
34. **Realtime is driven by post-commit store notifications.** `store.subscribe`
    hands over `{seq, events, requestIds, pools, notes}` after the swap. Audit
    events become `audit:appended` and the named live events; a GPS ping adds the
    `PING` note, so it becomes `request:updated` plus a small `ambulance:moved`
    payload without an audit entry. A photo upload has no audit entry and no
    note, so it refreshes the request without pretending the ambulance moved.
    No route knows about Socket.io.
35. **Every room audience is derived from the request.** A hospital room gets a
    request only while it holds a pending or accepted offer; a hospital whose
    offer was withdrawn gets `offer:cancelled` and nothing else. Admin payloads
    go through the same redacting presenters as REST. On `resync`, a stale
    `sinceSeq` gets a fresh snapshot; a current one gets `state:in-sync`.
36. **Slip photos live in memory and nowhere else.** Multer uses memory storage
    (5 MB, one file). The MIME type is sniffed from magic bytes (JPEG/PNG/WebP),
    not trusted from the multipart header; the original filename is ignored.
    The store keeps bytes under a random UUID `photoRef`, and that ref is the
    only photo detail a request or snapshot ever holds. There is no disk write,
    no audit event, no log line and no raw OCR text.
37. **OCR never blocks the single-writer queue.** The route reads and checks the
    request, awaits Gemini outside `store.transact`, then re-checks the request
    inside the transaction. If the request ended while the provider was
    thinking, the transaction fails and the orphan photo is removed. This keeps
    a 4 second OCR call from freezing every ping, offer and gate scan.
38. **The provider timeout is a race, not just an AbortController.** A client
    that ignores the abort signal still resolves into the fallback after
    `OCR_TIMEOUT_MS`. No key, an HTTP error, unparseable JSON or a timeout all
    return `{ocr:null, fallback:true}` with 200; the UI shows the three bed-type
    buttons. `OCR_MODE=cached` is the test/rehearsal path and is refused in
    production. The API key travels in `x-goog-api-key`, not the URL.
39. **OCR output is normalised through a closed allowlist.** Only age, sex,
    SpO2, BP, pulse, GCS, temperature and chief complaint survive; names,
    phones, addresses, diagnosis and raw text are dropped. Numeric values are
    range-checked, BP must look like `120/80`, and a partial result merges over
    client-entered vitals instead of deleting fields the slip did not show.
40. **Photo access follows the offer, and ends when the request does.** Only a
    pending or accepted hospital can fetch the image (others get 403); a final
    request exposes no clinical fields to hospitals. A post-commit subscription
    drops the bytes as soon as the request reaches a final state, and a lazy TTL
    plus a periodic pruner drop them after one hour. The sister hospital gets
    the same photo through a new offer after ER Full.

41. **Reset writes a seed file; the next start loads it.** The server world
    is in-memory (§4 non-goals), so `scripts/reset.js` writes
    `data/seed.local.json` (hospitals with `verifiedAgoMin` offsets, PINs,
    vehicle allowlist) plus the printable `out/` artefacts, archives the old
    `anchors.log`, and `server/src/index.js` rebuilds hospitals/credentials
    from it on boot - counts open "just verified" whenever the server starts.
    `data/seed.local.json` is gitignored like `.env`.
42. **Story mode vs seed mode.** With `SIMULATOR=true`, reset seeds fixed
    coordinates from `scenarios/world.json` and the WB-01..WB-07 cast from
    `story.json`; otherwise it places the `data/seed.config.json` templates
    at kilometre offsets from `SEED_CENTER` (default Howrah/Kolkata) and
    mints `AMBULANCE_COUNT` vehicles. The WB-01 QR gains `?replay=R1` only in
    story mode.
43. **The scenario player drives the real API over loopback.** `server/src/sim/`
    mints the same tokens a QR/login would, then calls the same routes a
    phone calls - requests, pings, accepts, ER Full, gate scans - so nothing
    is painted by hand (§2). It exists only when `SIMULATOR=true`; the router
    is injected into `createApp` and mounted before the 404 handler, and a
    test asserts `/api/sim/*` is 404 when off. Hospital/admin tokens for
    autopilot steps come from the tokens service (equivalent to logging in).
44. **One honest simplification of the two clocks (§17.2).** Pings carry
    world-clock timestamps (real time x speed), so the jump guard, EMA and
    ETA see a 40 km/h ambulance at any stage speed, and the phone replay uses
    the same world-ts rule. Server timers (ACK SLA, lock expiry, freshness)
    stay on the server clock with a single injectable clock - the story is
    paced for that (`ACK_SLA_SEC=90` on stage), and `scenario:check` covers
    the timer branches deterministically. JWT expiry was already real-clock
    via jsonwebtoken. A full world/real clock split in `offering.js` remains
    future work.
45. **GPS replay is client-side and opt-in.** `web/src/lib/replay.js` fetches
    `/api/sim/replay/<route>` (exists only with the simulator on) when the
    URL carries `?replay=` and substitutes replayed positions/timestamps for
    geolocation in `AmbulanceApp`; any failure falls back to real GPS.
46. **Route polylines ship as waypoints, upgrade with one fetch.** The
    committed `data/routes/*.json` are waypoint polylines along the real
    corridors; `npm run routes:fetch` replaces them with OSRM road geometry
    at dev time (runtime needs no internet beyond optional map tiles, which
    have the §16.3 grid fallback).
47. **Admin page rewritten against the real API.** The previous draft called
    nonexistent `/api/demo/*` routes and missing modules; the shipped page
    uses `/api/admin/overview|audit`, `/api/state` snapshots and the socket
    contract, shows soft-held counts derived from PRE_ACCEPTED requests, and
    the Simulator panel only when `/api/health` reports the simulator on.
48. **Story reset restarts the chain.** `POST /api/sim/reset` swaps in fresh
    hospitals via `store.resetHospitals`, clears requests/spent nurse actions
    and the audit log (`eventLog.reset`), truncates `anchors.log`, and
    re-anchors - the stage equivalent of re-running `npm run reset` without
    a restart. Hourly anchoring is wired in `index.js` (`ANCHOR_INTERVAL_MIN`).
49. **Check-harness ordering.** `scenario:check` runs ER Full/gate-scan
    before the silent branch advances the world clock past the hero lock
    lifetime; on stage the presenter paces those beats by hand. The
    assertions are the §17.2 `expect`s either way.
50. **Manual `/ambulance` entry & 3 km real-time `?replay=R1` alongside full `R1`:**
    `/ambulance` and `POST /api/ambulance/enter` are strictly gated on `SIMULATOR=true`
    (`404` when off). While `scenarios/world.json` and `data/routes/R1.json` (57.6 km)
    stay untouched for `npm run scenario:check` and the Admin `Play story` flow,
    `GET /api/sim/replay/R1` serves `data/routes/R1_SHORT.json` (~3.03 km road leg ending
    at `HOSP-B` at `40 km/h`, `scenarioSpeed=1` real time) so typing `WB-01` at
    `/ambulance` locks `HOSP-B` immediately at Accept and drops ETA naturally without
    needing HTTPS geolocation or triggering `INVALID_TIME`.
51. **Auto-starting 3-ambulance background fleet (`SIMULATOR=true`):**
    `server/src/sim/background.js` boots `WB-06`, `WB-07`, and `WB-08` as `LOCKED`
    and advances them slowly in a loop along saved routes (`R6`, `R7`, `R2`), while
    `HOSP-D`'s `L2_ICU` pool seeds at 400 min age (`STALE`) so Beds and Alerts start
    populated with zero extra controls.
52. **Existing `BedTypeScreen` pools retained:**
    Keeps existing `L3_VENT`, `L2_ICU`, `SISTER_QUOTA` buttons + optional `NEURO_CT` /
    `CARDIAC_CATH` capability filters rather than replacing them with fixed capability buttons.
53. **Dev/Simulator PIN autofill helper (`GET /api/pins`):**
    Hospital and Admin login forms include one-click PIN autofill when running outside
    strict production (`!IS_PRODUCTION || SIMULATOR`); strict production returns `404`.

## Honest limits (kept from AGENT.md)

- The lock is correct inside one process. With a database it must become a
  conditional update, and the race test has to be rewritten.
- `anchors.log` lives on the same server. Tamper-evidence needs the head hash
  published where the admins cannot edit it.
- An offline gate scanner can verify a pass signature but cannot know it was
  invalidated by ER Full.
