# Crossing Guide

A web app (installable to the Home Screen) that tells you what is known about pedestrian crossings near a place: audible signals, push buttons, tactile paving, vibrating buttons. It combines OpenStreetMap data with reports from the people who use it, and has a contribution leaderboard.

This is an early test version. The name is a placeholder.

## What works today

- Search by place, address or bus stop, or use your current location. Distance 200, 400 or 800 metres.
- Results listed nearest first, with a direction ("111 metres north") for each crossing.
- For each crossing: audible signal, push button, tactile paving, vibrating button, curb cut (ramp, flush, rolled or full-height curb). "Unknown" is shown when nobody has recorded something. It never means "no".
- When a community report and OpenStreetMap disagree, the newer one is shown and the disagreement is stated.
- Reports from users, with an optional "I am at this crossing" check that uses the phone's location and earns more points.
- Add a crossing that is missing from the map (you must be standing at it).
- Leaderboard (7 days, 30 days, all time), display names only. Accounts need no email or password. A recovery code moves your account to another device.
- Download or copy the results as a plain ASCII text file (suitable for a braille display).
- Deep link: `?lat=53.54&lon=-113.49&name=Bus%20stop&radius=400` on the app address searches straight away (for links from Bus times).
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
- Bus times shows a "Crossing Guide" link. It is one marked block in `bus-times/public/index.html` and one in `bus-times/public/app.js`; delete both blocks to remove it.
- To separate it later: move the `crossing-guide/` folder out. It has its own `docker-compose.yml`, `Dockerfile` and README, and shares no code with the other apps.

Settings that apply: `RESTRICT_ACCESS=0` turns the network check off (not recommended), `ALLOWED_NETWORKS` changes who may connect. The health check is always open so Docker can see the app is running.

## HTTPS is required for the useful parts

Phones only allow location access and offline support on HTTPS pages (plain `localhost` is the one exception). If you open the app over `http://192.168.x.x:3000` it will load and search by place name, but "Use my current location" and the offline shell will not work.

Easy ways to get HTTPS for testing on your phone:

- Tailscale: run `tailscale serve --bg 3000` on the server. It gives you an `https://your-machine.your-tailnet.ts.net` address that works on any phone signed in to your tailnet, and no ports are opened to the internet.
- A reverse proxy (Caddy, nginx proxy manager) on a subdomain of a domain you own, with a Let's Encrypt certificate. Set `TRUST_PROXY=1` when you do this.

## Saving to the iPhone Home Screen

Open the HTTPS address in Safari, then Share, then Add to Home Screen. The Home Screen app has its own storage, separate from Safari. Add it to the Home Screen first, then create your account inside it. If you made an account in Safari already, copy the recovery code from My account and use "Sign in" in the Home Screen app.

## How it works

- `server/` is a small Node server with no dependencies. It serves the web app and a JSON API.
- OpenStreetMap crossings come from the Overpass API and are cached for 24 hours. Place search uses Nominatim. Both are cached and rate-limited, and send a User-Agent with your `CONTACT_EMAIL`, as their usage policies require.
- Tags read from OpenStreetMap: `highway=crossing`, `crossing=*`, `traffic_signals:sound`, `button_operated`, `tactile_paving`, `traffic_signals:vibration`, `kerb`. Plain `highway=traffic_signals` points near a proper crossing are dropped as duplicates.
- Points: 1 per answered field, 3 if you are at the crossing, plus 2 if nobody had recorded that field yet, plus 5 for adding a missing crossing. Reporting the same field on the same crossing again within 7 days earns nothing, and there is a daily cap.
- Privacy: the server does not log requests or locations. Reports store the crossing's location, not yours.

Research on open city data and wheelchair apps is in `RESEARCH.txt`.

## Moderation

Off until you set `ADMIN_TOKEN` (a long random string) in the environment. Then, with curl and the header `Authorization: Bearer <token>`:

- List recent reports (with report numbers): `GET /api/admin/reports` or `GET /api/admin/reports?key=osm:node:123`
- Hide or restore a report: `POST /api/admin/reports/<number>/hide` or `/unhide`
- Block or unblock a user by display name: `POST /api/admin/users/<name>/block` or `/unblock`

Hidden reports and blocked users no longer count in results, points or the leaderboard. Blocked users cannot submit reports. Nothing is deleted.

## Known limits and sensible next steps

1. **Routes.** It searches around one place. It does not yet take a bus route or a walking route and list every crossing along it. Next step: pick two places, get a walking route from a routing service (Valhalla or OpenRouteService, both have free tiers or can be self-hosted), then query crossings along the line. Bus routes could use the city's GTFS transit data.
2. **Write back to OpenStreetMap.** Community reports stay in this app's database. Letting people send confirmed reports to OpenStreetMap (via OSM login) would improve the map for everyone, including other apps.
3. **City datasets.** Where a city publishes audible signal locations (Toronto, Montreal, Halifax and others), importing them would fill gaps. Edmonton did not appear to publish one.
4. **Trust and moderation.** There is no moderation yet. Reports are plain text only and rate limited. If this gets real users you will want a way to hide a bad report or ban a name.
5. **Account recovery.** The recovery code is the only way back into an account. Fine for testing, too fragile for a public launch.
6. **Public Overpass and Nominatim are for light use.** In testing from the home server, 5 of 6 large searches failed because the public Overpass servers were busy. The app retries, tries three mirrors and falls back to an older cached answer, but self-hosting Overpass is the real fix. For wider use, run your own or use a paid provider.
7. **Native app.** If the web app proves useful, a native iPhone app could add background location and better VoiceOver integration.

Map data is from OpenStreetMap contributors (openstreetmap.org/copyright).
