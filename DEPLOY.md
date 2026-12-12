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
