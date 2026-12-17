# Agent guide

Read this first if you are an AI coding session (or a new human) working in this repository. Keep it short and current; update it when something here stops being true.

## What this is

Crossing Guide (placeholder name): an installable web app that tells you what is known about pedestrian crossings near a place (audible signals, push buttons, tactile paving, vibrating buttons, curb cuts). It combines OpenStreetMap (Overpass, Nominatim), city open data and community reports. Plain Node.js, no framework, no build step.

## Who it is for

Blind and low-vision pedestrians, and the owner, Jonathan, who uses a screen reader. Accessibility comes first in every change.

## Layout

- `server/`: `index.js` (entry), `app.js` (routes), `osm.js`, `geocode.js`, `crossings.js`, `route.js`, `reports.js`, `access.js`, `db.js`, `util.js`, and `city/` (city open-data importers, plus `cli.js`).
- `public/`: the front end (`index.html`, `app.js`, `style.css`, `sw.js`, `manifest.webmanifest`, `icons/`). Plain JavaScript.
- `test/`: `api.test.js`, `city.test.js`, and `mock-upstream.js` (fake Overpass/Nominatim; tests never hit the real services).
- `README.md` (behaviour, city sources, moderation, limits), `DEPLOY.md`, `RESEARCH.txt`, `Dockerfile`, `docker-compose.yml`, `.env.example`.
- A copy of this app also lives in `../quick-tool-box/crossing-guide`. Check whether a change needs to be made there too.

## Commands

- Run: `npm start` (Node 22.13 or later; settings from environment, see `.env.example`).
- Test: `npm test` (`node --test test/*.test.js`).
- Import a city's data: `npm run import-city`.

## Rules

- "Unknown" is shown when nobody has recorded a fact. It never means "no". Keep that everywhere.
- When sources disagree, show the newer one and state the disagreement.
- Be polite to Overpass and Nominatim: keep caching, identify the app with the contact email setting, never hammer them. Do not add tests that call live services.
- Real-device features (location, Home Screen install, HTTPS) need manual checks; say so rather than claiming they work.
- Do not commit `.env`, `data/` or the admin token.
