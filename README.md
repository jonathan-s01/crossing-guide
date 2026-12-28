# Crossing Guide

A web app (installable to the Home Screen) that tells you what is known about pedestrian crossings near a place: audible signals, push buttons, tactile paving, vibrating buttons, curb cuts. It combines OpenStreetMap data, open data published by cities, and reports from the people who use it, and has a contribution leaderboard.

This is an early test version. The name is a placeholder.

## What works today

- Search by place, address or bus stop, or use your current location. Distance 200, 400 or 800 metres.
- Results listed nearest first, with a direction ("111 metres north") for each crossing.
- For each crossing: audible signal, push button, tactile paving, vibrating button, curb cut (ramp, flush, rolled or full-height curb). "Unknown" is shown when nobody has recorded something. It never means "no".
- City open data on audible signals, push buttons and curb ramps for New York, Calgary, Montreal, Madrid, Toulouse, Paris, Washington DC, San Francisco and Boston (see "City open data" below). Each fact says which city it came from and how old it is.
- When sources disagree, the newer one is shown and the disagreement is stated.
- Reports from users, with an optional "I am at this crossing" check that uses the phone's location and earns more points.
- Add a crossing that is missing from the map (you must be standing at it).
- Leaderboard (7 days, 30 days, all time), display names only. Accounts need no email or password. A recovery code moves your account to another device.
- Download or copy the results as a plain ASCII text file (suitable for a braille display). It gives the date of the search and says when a filter leaves crossings out.
- Deep link: `?lat=53.54&lon=-113.49&name=Bus%20stop&radius=400` on the app address searches straight away (for links from Bus times).
- Walking routes: enter a start (or leave it empty for your location) and an end, and get the crossings on or next to the walk in walking order, with the distance from the start. Needs a walking router (see below). Up to 6 km.
- Last search is kept, so it still shows when you are offline.
- Built screen-reader-first: real headings, labelled forms, announcements for status changes, focus management on page changes, no hover-only features. The automated accessibility audit (axe) reports no violations. Please test it with VoiceOver and tell me what is awkward, because automated checks only catch part of it.

## Run it

Needs Node 22.13 or newer. There are no dependencies to install.

```
CONTACT_EMAIL=you@example.com npm start
```

Then open http://localhost:3000. Data is stored in `./data/crossing-guide.db` (SQLite).

### With Docker (matches how you run other things)

```
# edit CONTACT_EMAIL in docker-compose.yml first
docker compose up -d --build
```

Data lives in `./data` next to the compose file. Put that folder in your backups.

### Tests

```
npm test
```

These run against a fake Overpass and Nominatim, so they never touch the real services.

## Inside the Quick Tool Box stack

On Jonathan's server this runs as a service named `crossing-guide` in the Quick Tool Box `docker-compose.yml`, in its own group (profile) called `crossings`, next to Bus times. It listens on port 3230 and uses the same `ALLOWED_NETWORKS` setting as Quick Tool Box and Bus times (home network and Tailscale by default, nothing from the internet).

- Turn it on: add `crossings` to `COMPOSE_PROFILES` in `.env`, set `CONTACT_EMAIL`, then `docker compose up -d --build crossing-guide`.
- Turn it off: remove `crossings` from `COMPOSE_PROFILES` (or `docker compose stop crossing-guide`). Its data stays in the `crossing-guide-data` Docker volume.
- Bus times shows a "Crossing Guide" link. It goes to `/crossings/`, which `bus-times/server.js` passes to this app. The link code is in marked blocks in `bus-times/public/index.html` and `bus-times/public/app.js`; delete the blocks to remove it.
- To separate it later: move the `crossing-guide/` folder out. It has its own `docker-compose.yml`, `Dockerfile` and README, and shares no code with the other apps.

Settings that apply: `RESTRICT_ACCESS=0` turns the network check on visitors off (not recommended), `ALLOWED_NETWORKS` changes who may connect. If the app is behind a reverse proxy, see `TRUST_PROXY` under "HTTPS is required for the useful parts". The health check is always open so Docker can see the app is running.

## HTTPS is required for the useful parts

Phones only allow location access and offline support on HTTPS pages (plain `localhost` is the one exception). If you open the app over `http://192.168.x.x:3000` it will load and search by place name, but "Use my current location" and the offline shell will not work.

Easy ways to get HTTPS for testing on your phone:

- Tailscale: run `tailscale serve --bg 3000` on the server. It gives you an `https://your-machine.your-tailnet.ts.net` address that works on any phone signed in to your tailnet, and no ports are opened to the internet.
- A reverse proxy (Caddy, nginx proxy manager) on a subdomain of a domain you own, with a Let's Encrypt certificate. Set `TRUST_PROXY=1` when you do this. Then:
  - The proxy must add the visitor's address to the `X-Forwarded-For` header (Caddy and nginx proxy manager do). Only the last address in it is used, because a visitor can make up the earlier ones. With two proxies in a row, the last address is the first proxy's, not the visitor's, so this setup is not supported.
  - The proxy's own address and the visitor's address must both be in `ALLOWED_NETWORKS`. A missing or unreadable header is refused, so opening the app directly, without the proxy, is refused too (except the health check).
  - With `RESTRICT_ACCESS=0` visitors may come from anywhere, but the proxy's address must still be allowed.

## Saving to the iPhone Home Screen

Open the HTTPS address in Safari, then Share, then Add to Home Screen. The Home Screen app has its own storage, separate from Safari. Add it to the Home Screen first, then create your account inside it. If you made an account in Safari already, copy the recovery code from My account and use "Sign in" in the Home Screen app.

## How it works

- `server/` is a small Node server with no dependencies. It serves the web app and a JSON API.
- OpenStreetMap crossings come from the Overpass API and are cached for 24 hours. Place search uses Nominatim. Both are cached and rate-limited, and send a User-Agent with your `CONTACT_EMAIL`, as their usage policies require.
- Tags read from OpenStreetMap: `highway=crossing`, `crossing=*`, `traffic_signals:sound`, `button_operated`, `tactile_paving`, `traffic_signals:vibration`, `kerb`. Plain `highway=traffic_signals` points near a proper crossing are dropped as duplicates.
- Points: 1 per answered field, 3 if you are at the crossing, plus 2 if nobody had recorded that field yet, plus 5 for adding a missing crossing. Reporting the same field on the same crossing again within 7 days earns nothing, and there is a daily cap.
- Privacy: the server does not log requests or locations. Reports store the crossing's location, not yours.

Research on open city data and wheelchair apps is in `RESEARCH.txt`.

## Walking routes

Routes come from an OSRM walking router, set with `OSRM_URL` (default `http://127.0.0.1:5000`). On Jonathan's server it runs as the `osrm` service next to Overpass, built from the Alberta extract; see DEPLOY.md. Without a router, the route search shows "walking route service is not available" and everything else still works. Crossings are those within 12 metres of the route line, so a crossing next to the route that the walk does not actually use can appear.

## City open data

The server downloads city datasets by itself and keeps them up to date: about a minute after it starts, and then every 6 hours it checks which sources are due (most weekly, frozen surveys every 60 days). A full first download is about 400,000 rows, takes about 2 minutes and adds about 65 MB to the database. A failed download is retried a day later. A download that suddenly has less than half the rows of the last one is refused and the old data kept.

| Source | What | Licence |
|---|---|---|
| `nyc-aps` | New York audible signals (about 4,500 intersections) | NYC Open Data Terms of Use |
| `nyc-ramps` | New York curb ramps (about 218,000, surveyed 2017 to 2019) | NYC Open Data Terms of Use |
| `calgary-signals` | Calgary traffic signals, with yes or no for audible signal and push button (about 1,800) | Open Government Licence - City of Calgary |
| `montreal-aps` | Montreal audible signals (about 340 intersections) | CC BY 4.0 |
| `madrid-aps` | Madrid audible signal devices (about 11,000) | CC BY 4.0 |
| `toulouse-aps` | Toulouse intersections with audible signals (about 500) | Licence Ouverte 2.0 |
| `paris-aps` | Paris audible modules (about 10,000) | ODbL (same as OpenStreetMap) |
| `dc-aps`, `dc-ramps` | Washington DC push buttons and curb ramps, 2016 survey | CC BY 4.0 |
| `sf-ramps` | San Francisco curb ramps, including corners without one, and tactile paving (about 50,000) | PDDL |
| `boston-ramps` | Boston curb ramps (about 24,000, inspected 2009 to 2014) | PDDL |
| `seattle-ramps` | Seattle curb ramps and tactile paving. **Off by default**: the city states no licence. | not stated |

How it is used:

- A city point that stands for a whole intersection describes every signal-controlled crossing within 40 metres. A point per device (Madrid, Paris, DC) describes the nearest crossing within 20 metres. Curb ramps within 20 metres of a crossing are combined, and the worst one is shown ("2 curb ramps recorded near this crossing, and 1 corner recorded without one").
- If OpenStreetMap cannot be reached, the search still shows city data and community reports, and says that the rest is missing.
- A city signal with no mapped crossing nearby is listed as its own crossing, and people can report on it.
- The newest source wins, except that an intersection-wide city record never overrides what OpenStreetMap says about one particular crossing. Disagreements are always stated.
- Not being on a city list is never "no". Only Calgary (audible signal and push button), San Francisco and DC (missing curb ramps) say "no" outright, and only those are shown as "no".
- Credits and licences are on the About page and in the text download.

Settings:

- `CITY_SOURCES`: empty means every source except Seattle. `none` turns city data off. A list picks sources: `nyc-aps,sf-ramps`. Combine with the default: `default,seattle-ramps` adds Seattle, `default,-paris-aps` drops Paris.
- `CITY_AUTO_UPDATE=0` stops the server from downloading by itself.
- By hand: `npm run import-city -- --list` shows the status of each source; `npm run import-city -- nyc-aps` imports one now; `--force` imports everything now. In Docker: `docker compose exec crossing-guide node server/city/cli.js --list`.

Adding a city: add an entry to `server/city/sources.js` (where to download, licence, and how a row becomes facts) and a test with a few sample rows in `test/city.test.js`.

## Moderation

Off until you set `ADMIN_TOKEN` (a long random string) in the environment. Then, with curl and the header `Authorization: Bearer <token>`:

- List recent reports (with report numbers): `GET /api/admin/reports` or `GET /api/admin/reports?key=osm:node:123`
- Hide or restore a report: `POST /api/admin/reports/<number>/hide` or `/unhide`
- Block or unblock a user by display name: `POST /api/admin/users/<name>/block` or `/unblock`

Hidden reports and blocked users no longer count in results, points or the leaderboard. Blocked users cannot submit reports. Nothing is deleted.

## Known limits and sensible next steps

1. **Bus routes.** Walking routes work, but it does not yet take a bus route and list the crossings along it. The city's GTFS transit data could be used.
2. **Write back to OpenStreetMap.** Community reports stay in this app's database. Letting people send confirmed reports to OpenStreetMap (via OSM login) would improve the map for everyone, including other apps.
3. **More city datasets.** Nine cities are in (see above). Not imported: Toronto and Bern (licence not stated), Halifax (a field in a larger table, not yet looked at), and lists published only as PDF, Word or web pages (Regina, Saskatoon, San Francisco audible signals, Tokyo, Saitama). Edmonton publishes no such data, so OpenStreetMap and community reports remain the only sources there.
4. **Trust and moderation.** Moderation is by hand with curl (see "Moderation"). Reports are plain text only and rate limited.
5. **Account recovery.** The recovery code is the only way back into an account. Fine for testing, too fragile for a public launch.
6. **Public Overpass and Nominatim are for light use.** In testing from the home server, 5 of 6 large searches failed because the public Overpass servers were busy. The app retries, tries three mirrors and falls back to an older cached answer, but self-hosting Overpass is the real fix. For wider use, run your own or use a paid provider.
7. **Native app.** If the web app proves useful, a native iPhone app could add background location and better VoiceOver integration.

Map data is from OpenStreetMap contributors (openstreetmap.org/copyright). City data credits are in the table above and on the app's About page.

## License

GNU General Public License, version 3 or later. See [LICENSE](LICENSE). Map and city data keep their own licences, listed above.
