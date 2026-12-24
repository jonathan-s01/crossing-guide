# Crossing Guide spec

How the app behaves today is described in `../README.md`; this file does not repeat it.

## Purpose

Before going somewhere new on foot or by bus, a blind or low-vision person can find out what is known about the crossings on the way, and where nothing is known.

Source: PLAN.md (2026-12-12), in `quick-tool-box/crossing-guide`.

## Scope

- Crossings near a place, and along a walking route up to 6 km.
- Facts: audible signal, push button, tactile paving, vibrating button, curb cut.
- Data: OpenStreetMap, city open data, community reports.
- Plain text export, reports, leaderboard, moderation.

Source: README.md.

## Out of scope

- Saying that a crossing is safe, or telling anyone when to cross.
- For now: public hosting, a native iPhone app, and background location. PLAN.md puts these off until the web app proves useful.

Source: PLAN.md (2026-12-12). It is partly outdated.

## Architecture

- A Node server with no dependencies serves a JSON API and a plain JavaScript web app.
- Storage is SQLite (`node:sqlite`).
- Outside services: Overpass, Nominatim, an OSRM walking router, city open data portals.

Source: README.md, `server/`.

## Components

- `server/app.js`: HTTP server and routes. `server/index.js` starts it.
- `server/osm.js`: Overpass query and OpenStreetMap tags.
- `server/geocode.js`: place search.
- `server/route.js`: walking routes.
- `server/crossings.js`: merges the sources.
- `server/city/`: city data download, import and matching.
- `server/reports.js`: report checks and points.
- `server/db.js`: SQLite.
- `server/access.js`: allowed networks.
- `public/`: web app and offline service worker (`sw.js`).

## Interfaces

- Web app, including the deep link `?lat=&lon=&name=&radius=`.
- JSON API under `/api/`. TODO: list the routes and their parameters.
- Settings from environment variables: `.env.example`, README.md, DEPLOY.md.
- Command line: `npm run import-city`.

## Open questions

- TODO: final name of the app.
- TODO: VoiceOver and iPhone testing of the version in this repo. Only the Quick Tool Box version has been deployed and tried.
