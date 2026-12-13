# Deploying Crossing Guide next to Quick Tool Box

Written so Claude Code (or you) can finish the install from the Mac, which has the SSH access to the server.

What changed in this repo, all uncommitted:

- `crossing-guide/` is new: the whole app, with its own Dockerfile, standalone compose file, tests and README.
- `docker-compose.yml`: new `crossing-guide` service in a new `crossings` profile (port 3230, host networking, same ALLOWED_NETWORKS as the other apps), and a `crossing-guide-data` volume.
- `.env.example`: documents `crossings`, `CROSSINGS_PORT` and `CONTACT_EMAIL`.
- `bus-times/public/index.html` and `bus-times/public/app.js`: a "Crossings" link in the Bus times menu. Both edits are marked blocks you can delete.

## Steps on the server

Run these in the Quick Tool Box folder on the server (where `docker-compose.yml` and `.env` live). Do not overwrite `.env`, `data`, `open-webui`, `llm` or `searxng/settings.yml`.

1. Get the changes onto the server: either commit and push from the Mac and `git pull` on the server, or copy just these paths with rsync: `crossing-guide/`, `docker-compose.yml`, `.env.example`, `bus-times/public/index.html`, `bus-times/public/app.js`.
2. In the server's `.env`:
   - add `crossings` to `COMPOSE_PROFILES` (for example `llm,apps,bus,crossings`)
   - set `CONTACT_EMAIL=` to a real address
   - add `CROSSINGS_PORT=3230` (or another free port; then also change the port in the Bus times link, see below)
3. Check the port is free: `ss -ltn | grep 3230` should print nothing.
4. Build and start only what changed. Bus times needs a rebuild because its web files are baked into its image:
   `docker compose up -d --build crossing-guide bus-times`
5. Check:
   - `docker compose ps` shows `crossing-guide` as healthy (about 30 seconds after start)
   - `curl -s http://127.0.0.1:3230/api/health` prints `{"ok":true}`
   - from another device on the network, `http://SERVER:3230/` loads the app, and the Bus times menu has a "Crossings" link that opens it
   - searching a place needs internet access from the server to Nominatim and Overpass; a first search near the server's address should list crossings

## Things to know

- Plain `http://` pages cannot use "Use my current location" or the offline cache on a phone. For that, give the app HTTPS, for example `tailscale serve --bg --https=8443 3230` on the server (check `tailscale serve --help` first). The Bus times link points at `http://<same host>:3230`, so for the HTTPS address just use the Tailscale name directly, or change the link block in `bus-times/public/app.js`.
- Accounts, reports and the leaderboard live in the `crossing-guide-data` Docker volume. Back it up if the reports start to matter.
- To change the port used by the Bus times link, edit the marked block in `bus-times/public/app.js`.

## Removing or separating it

- Switch off: remove `crossings` from `COMPOSE_PROFILES`, then `docker compose stop crossing-guide`.
- Remove the link: delete the marked block in `bus-times/public/app.js` and the marked line in `bus-times/public/index.html`, then rebuild bus-times.
- Move it out: take the `crossing-guide/` folder elsewhere and run `docker compose up -d --build` inside it (its own `docker-compose.yml`). It shares no code with the other apps.

## Private Overpass (Alberta) on the Quick Tool Box server

The public Overpass servers are often busy, so the server runs its own copy for Alberta. It is not in this repo's compose file. In the Quick Tool Box `docker-compose.yml` there is an `overpass` service (image `wiktorn/overpass-api`, group `crossings`, `127.0.0.1:12345`, volume `overpass-data`), and crossing-guide gets `OVERPASS_URLS` pointing at it first, then the public servers.

- First start imports Alberta from Geofabrik (about 350 MB download, 20 to 40 minutes), then updates hourly.
- The import URL in the compose file names a dated file (alberta-YYMMDD.osm.pbf) because the "latest" link is a redirect the image cannot follow. Only used on first import.
- To start over: `docker compose rm -sf overpass`, remove the `overpass-data` volume, start again.
- Searches outside Alberta fall back to the public servers: the local copy answers "nothing here", and an empty answer only counts once a second server agrees.

## Walking router (OSRM, Alberta) on the Quick Tool Box server

Used by the "walking route" search. The `osrm` service (image `ghcr.io/project-osrm/osrm-backend`, group `crossings`, `127.0.0.1:5000`, volume `osrm-data`) serves the foot profile, and crossing-guide gets `OSRM_URL=http://127.0.0.1:5000`.

Build the data once (about 350 MB download, then extract, partition and customize; it needs a few GB of disk). The volume `osrm-data` must hold `alberta.osrm*` files:

    docker run --rm -v osrm-data:/data ghcr.io/project-osrm/osrm-backend osrm-extract -p /opt/foot.lua /data/alberta.osm.pbf
    docker run --rm -v osrm-data:/data ghcr.io/project-osrm/osrm-backend osrm-partition /data/alberta.osrm
    docker run --rm -v osrm-data:/data ghcr.io/project-osrm/osrm-backend osrm-customize /data/alberta.osrm

The router does not update itself. Rebuild the files now and then (every few months is plenty for walking).

## City open data

Nothing to set up: the server downloads city data itself about a minute after it starts (about 2 minutes, about 65 MB added to the `crossing-guide-data` volume), then keeps it up to date. It needs outgoing internet access to the city portals (data.cityofnewyork.us, data.sfgov.org, data.calgary.ca, donnees.montreal.ca, datos.gob.es, datos.madrid.es, data.toulouse-metropole.fr, opendata.paris.fr, maps2.dcgis.dc.gov, gisportal.boston.gov).

- Check: `docker compose exec crossing-guide node server/city/cli.js --list`
- Turn it off: `CITY_SOURCES=none` in the service's environment. Stop only the automatic downloads: `CITY_AUTO_UPDATE=0`.
- The copy of `crossing-guide/` inside Quick Tool Box is older than this folder. Copy this folder over it before rebuilding.
