# Decisions

Each entry: date, decision, reason, alternatives considered, source. Newest last.

## 2026-12-12: No server dependencies
- Reason: on purpose; prefer built-in Node features. May not stay this way.
- Alternatives considered: not recorded.
- Source: PLAN.md in `quick-tool-box/crossing-guide`; README.md.

## 2026-12-12: Relative paths in the web app
- Reason: so the app works under a `/crossings/` prefix.
- Alternatives considered: not recorded.
- Source: commit 5251aa5.

## 2026-12-12: Show older cached crossings when Overpass is down
- Reason: the public servers are often busy.
- Alternatives considered: not recorded.
- Source: commit b6a9cac; README.md.

## 2026-12-12: Private Overpass for Alberta
- Reason: the public Overpass servers are often busy.
- Alternatives considered: public servers only (kept as fallback).
- Source: DEPLOY.md; commit ee67929.

## 2026-12-12: OSRM for walking routes
- Reason: not recorded.
- Alternatives considered: Valhalla and OpenRouteService were suggested earlier.
- Source: commit 2354c4f; DEPLOY.md; PLAN.md.

## 2026-12-12: Seattle data is off by default
- Reason: the city states no licence.
- Alternatives considered: not recorded.
- Source: README.md; RESEARCH.txt.

## 2026-12-12: Only Calgary, San Francisco and Washington DC data may say "no"
- Reason: not being on a city list is never "no"; only these record absence.
- Alternatives considered: not recorded.
- Source: README.md; RESEARCH.txt; commit 2354c4f.

## 2026-12-12: Intersection-wide city records do not override OpenStreetMap on one crossing
- Reason: not recorded.
- Alternatives considered: not recorded.
- Source: README.md; commit 2354c4f.

## 2026-12-13: An empty map answer needs a second server to agree
- Reason: the Alberta-only server's empty answers for other places were accepted as final.
- Alternatives considered: not recorded.
- Source: commit f2c0eda.

## 2026-12-13: When OpenStreetMap is unreachable, show the rest, marked partial
- Reason: city data and community reports are still useful; before, the search was an error.
- Alternatives considered: not recorded.
- Source: commit f2c0eda.
