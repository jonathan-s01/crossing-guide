# Agent guide

## What this is
Crossing Guide (placeholder name): an installable web app showing what is known about pedestrian crossings near a place or along a walk. Data comes from OpenStreetMap, city open data and community reports. Early test version. Plain Node.js, no dependencies, no build step.
For blind and low-vision pedestrians, and the owner, Jonathan, who uses a screen reader.

## Layout
- `server/`: entry `index.js`, routes `app.js`, city importers `city/`.
- `public/`: front end, plain JavaScript.
- `test/`: tests, with a fake Overpass and Nominatim in `mock-upstream.js`.

## Commands
- Run: `npm start` (Node 22.13 or later; see `.env.example`).
- Test: `npm test`
- Import city data: `npm run import-city` (`npm run import-city -- --list` shows status).

## Rules
- Accessibility comes first in every change.
- "Unknown" never means "no".
- Never say a crossing is safe or tell anyone when to cross.
- When sources disagree, say so and show the newer one. A whole-intersection city record never overrides OpenStreetMap on one crossing.
- Keep caching and rate limits for Overpass and Nominatim, and send the contact email. Tests never call live services.
- Do not log requests or locations.
- No new dependencies without a reason.
- Location, Home Screen install and HTTPS need checks on a real device. Say so.
- Do not commit `.env`, `data/` or the admin token.
- Update `README.md` when behaviour changes. New behaviour gets a test.
- The copy in `../quick-tool-box/crossing-guide` is the one Jonathan tests, and it is still in use. After a change, say whether that copy has it, and ask before copying it over. See `DEPLOY.md`.

## Docs
- Full spec: docs/spec.md. Behaviour: README.md. Deploy: DEPLOY.md. Data research: RESEARCH.txt.
- Decisions: docs/decisions.md
- Current work: docs/handoff.md
- Plans: docs/plans/

## Working rules
- Before any medium or large change, write a plan to `docs/plans/<short-name>.md` and wait for approval.
- When a design decision is settled, add a dated entry to `docs/decisions.md` with the reason.
- At the end of a session, or when asked for a handoff, overwrite `docs/handoff.md` with: current goal, what is done, what is in progress, next steps, open questions, and files touched.
- After a change, run the relevant tests or build, and report the result before saying the work is done.
- Never invent facts about this project. If something is unknown, ask.
- Never put account, credential, token, or personal-workflow rules in this file or any project file.
