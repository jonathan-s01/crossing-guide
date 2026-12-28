// HTTP server: JSON API plus static files for the web app.
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Store } from './db.js';
import { makeAccessCheck } from './access.js';
import { Geocoder } from './geocode.js';
import { fetchWalkingRoute, aroundLine, placeAlongRoute } from './route.js';
import { fetchCrossings, labelFor } from './osm.js';
import { aggregateReports, buildCrossing, communityOnlyItems, summarize } from './crossings.js';
import {
  LIMITS, ON_SITE_METRES, cleanName, cleanText, readAnswers, readDevicePosition, scoreReport,
} from './reports.js';
import { HttpError, RateLimiter, distanceM, parseCoord, readJson, sendJson } from './util.js';
import { SOURCES, SOURCE_BY_ID, enabledSourceIds } from './city/sources.js';
import { matchCity } from './city/match.js';
import { startCityUpdater } from './city/import.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const DAY = 24 * 60 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
};

const MAX_ROUTE_STRAIGHT_M = 6000;
const MAX_ROUTE_M = 10_000;
const ROUTE_BUFFER_M = 12;

function routeBox(line, marginM) {
  const lats = line.map((p) => p.lat);
  const lons = line.map((p) => p.lon);
  const dLat = marginM / 111_000;
  const dLon = dLat / Math.max(0.2, Math.cos((lats[0] * Math.PI) / 180));
  return {
    minLat: Math.min(...lats) - dLat, maxLat: Math.max(...lats) + dLat,
    minLon: Math.min(...lons) - dLon, maxLon: Math.max(...lons) + dLon,
  };
}

export function loadConfig(env = process.env) {
  const contact = env.CONTACT_EMAIL || '';
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || './data',
    trustProxy: env.TRUST_PROXY === '1',
    // Only allow home network and Tailscale addresses unless told otherwise (RESTRICT_ACCESS=0).
    restrictAccess: env.RESTRICT_ACCESS !== '0',
    allowedNetworks: env.ALLOWED_NETWORKS || '',
    overpassUrls: (env.OVERPASS_URLS ||
      'https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter,https://overpass.kumi.systems/api/interpreter')
      .split(',').map((s) => s.trim()).filter(Boolean),
    nominatimUrl: env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search',
    overpassCacheMs: Number(env.OVERPASS_CACHE_HOURS || 24) * 3600 * 1000,
    userAgent: `CrossingGuide/0.1 (${contact || 'self-hosted test instance'})`,
    geocodeIntervalMs: Number(env.GEOCODE_INTERVAL_MS || 1100),
    adminToken: env.ADMIN_TOKEN || '',
    osrmUrl: env.OSRM_URL || 'http://127.0.0.1:5000',
    overpassRetryDelayMs: Number(env.OVERPASS_RETRY_DELAY_MS || 3000),
    // City open data: which sources to use, and whether the server keeps them up to date itself.
    citySources: enabledSourceIds(env.CITY_SOURCES),
    cityAutoUpdate: env.CITY_AUTO_UPDATE !== '0',
  };
}

export function createApp(config) {
  const store = new Store(config.dataDir);
  const addressAllowed = makeAccessCheck(config.allowedNetworks);
  const geocoder = new Geocoder({
    url: config.nominatimUrl,
    userAgent: config.userAgent,
    store,
    minIntervalMs: config.geocodeIntervalMs,
  });

  const limits = {
    read: new RateLimiter(120, 60_000),
    geocode: new RateLimiter(20, 60_000),
    register: new RateLimiter(20, 60 * 60_000),
    report: new RateLimiter(30, 60_000),
    admin: new RateLimiter(60, 60_000),
    route: new RateLimiter(10, 60_000),
  };

  const inflight = new Map();

  const citySources = config.citySources || [];
  const stopCityUpdater = config.cityAutoUpdate && citySources.length
    ? startCityUpdater(store, citySources, { fetch: config.fetch || fetch, userAgent: config.userAgent })
    : () => {};

  function cityMeta() {
    const status = store.citySourceStatus();
    return new Map(citySources.map((id) => {
      const s = SOURCE_BY_ID.get(id);
      return [id, { name: s.name, dateMeaning: s.dateMeaning, dataDate: status.get(id)?.dataDate ?? null }];
    }));
  }

  // City facts for crossings in an area, plus crossings that only the city knows about.
  function cityFor(items, lat, lon, radius) {
    if (!citySources.length) return { facts: new Map(), extra: [] };
    const dLat = (radius + 60) / 111_000;
    const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    const rows = store.cityFeaturesInBox(lat - dLat, lat + dLat, lon - dLon, lon + dLon, citySources);
    if (!rows.length) return { facts: new Map(), extra: [] };
    return matchCity(items, rows, cityMeta());
  }

  // The visitor's address as the nearest proxy saw it: the last X-Forwarded-For entry. Earlier entries
  // come from the client and can be made up. Null when the header is missing or malformed.
  function forwardedIp(req) {
    const last = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    return net.isIP(last) ? last : null;
  }

  function clientIp(req) {
    return (config.trustProxy && forwardedIp(req)) || req.socket.remoteAddress || 'unknown';
  }

  // With TRUST_PROXY=1 the connection comes from the proxy, so the proxy must be allowed (otherwise anyone
  // could connect directly with a made-up header) and so must the visitor it reports.
  function requestAllowed(req) {
    const peerAllowed = addressAllowed(req.socket.remoteAddress);
    if (!config.trustProxy) return !config.restrictAccess || peerAllowed;
    return peerAllowed && (!config.restrictAccess || addressAllowed(forwardedIp(req)));
  }

  function requireUser(req) {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'Sign in required');
    const hash = crypto.createHash('sha256').update(m[1]).digest('hex');
    const user = store.userByTokenHash(hash);
    if (!user) throw new HttpError(401, 'Sign in required');
    if (user.blocked) throw new HttpError(403, 'This account can no longer submit reports.');
    return user;
  }

  function limit(limiter, key) {
    if (!limiter.take(key)) throw new HttpError(429, 'Too many requests. Please wait a moment and try again.');
  }

  async function getItems(lat, lon, radius) {
    const qLat = Math.round(lat * 1e4) / 1e4;
    const qLon = Math.round(lon * 1e4) / 1e4;
    return cachedOverpass(`ovp:${qLat}:${qLon}:${radius}`, { lat: qLat, lon: qLon, radius });
  }

  async function cachedOverpass(key, queryArgs) {
    const hit = store.cacheGet(key, config.overpassCacheMs);
    if (hit) return { items: hit.body, fetchedAt: hit.fetchedAt, cached: true };

    if (!inflight.has(key)) {
      const job = fetchCrossings({
        urls: config.overpassUrls, ...queryArgs, userAgent: config.userAgent,
        retryDelayMs: config.overpassRetryDelayMs,
      })
        .then((items) => {
          store.cachePut(key, items);
          store.upsertKnown(items, labelFor);
          return { items, fetchedAt: Date.now(), cached: false };
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    try {
      return await inflight.get(key);
    } catch (err) {
      console.error('Overpass error:', err.message);
      // Better an older answer than none: the map changes slowly.
      const old = store.cacheGet(key, Infinity);
      // An old empty answer says too little to stand in for a failed lookup.
      if (old?.body.length) return { items: old.body, fetchedAt: old.fetchedAt, cached: true, stale: true };
      throw new HttpError(502, 'The map data service is busy or unreachable. Please try again in a moment.');
    }
  }

  // ---------- API handlers ----------

  async function handleApi(req, res, url) {
    const ip = clientIp(req);
    const route = `${req.method} ${url.pathname}`;

    if (route === 'GET /api/health') {
      return sendJson(res, 200, { ok: true });
    }

    if (route === 'GET /api/geocode') {
      limit(limits.geocode, ip);
      const q = (url.searchParams.get('q') || '').trim();
      if (q.length < 2) throw new HttpError(400, 'Enter a place, address or bus stop to search for.');
      try {
        return sendJson(res, 200, { results: await geocoder.search(q) });
      } catch (err) {
        console.error('Geocode error:', err.message);
        throw new HttpError(502, 'The place search service is busy or unreachable. Please try again in a moment.');
      }
    }

    if (route === 'GET /api/crossings') {
      limit(limits.read, ip);
      const lat = parseCoord(url.searchParams.get('lat'), -90, 90, 'lat');
      const lon = parseCoord(url.searchParams.get('lon'), -180, 180, 'lon');
      const radiusRaw = url.searchParams.get('radius') ?? 400;
      const radius = Math.round(parseCoord(radiusRaw, 100, 1000, 'radius') / 50) * 50;

      // Without the map, city data and reports are still worth showing, as long as we say so.
      let mapError = null;
      const { items, fetchedAt, cached, stale } = await getItems(lat, lon, radius).catch((err) => {
        mapError = err;
        return { items: [], fetchedAt: null, cached: false };
      });

      const dLat = (radius / 111_000) * 1.2;
      const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
      const community = aggregateReports(store.reportsInBox(lat - dLat, lat + dLat, lon - dLon, lon + dLon));
      const center = { lat, lon };
      const extra = communityOnlyItems(community, new Set(items.map((i) => i.key)), center, radius);
      const mapped = [...items, ...extra];
      const city = cityFor(mapped, lat, lon, radius);
      const cityOnly = city.extra.filter((i) => distanceM(lat, lon, i.lat, i.lon) <= radius);
      if (cityOnly.length) store.upsertKnown(cityOnly, labelFor);

      const crossings = [...mapped, ...cityOnly]
        .filter((i) => distanceM(lat, lon, i.lat, i.lon) <= radius)
        .map((i) => buildCrossing(i, community, center, city.facts))
        .sort((a, b) => a.distanceM - b.distanceM);
      if (mapError && !crossings.length) throw mapError;

      return sendJson(res, 200, {
        center, radius, crossings, summary: summarize(crossings),
        source: { fetchedAt, cached, stale: !!stale, mapMissing: !!mapError },
        cityCredits: creditsFor(crossings, city.facts),
      });
    }

    if (route === 'GET /api/sources') {
      limit(limits.read, ip);
      const status = store.citySourceStatus();
      return sendJson(res, 200, {
        sources: SOURCES.map((s) => {
          const st = status.get(s.id) || {};
          return {
            id: s.id, name: s.name, title: s.title, covers: s.covers, page: s.page, licence: s.licence, credit: s.credit,
            enabled: citySources.includes(s.id), off: s.off || null,
            rows: st.rows || 0, dataDate: st.dataDate ?? null, importedAt: st.importedAt ?? null,
            lastError: st.lastError || null,
          };
        }),
      });
    }

    if (route === 'GET /api/route') {
      limit(limits.route, ip);
      const from = {
        lat: parseCoord(url.searchParams.get('fromLat'), -90, 90, 'fromLat'),
        lon: parseCoord(url.searchParams.get('fromLon'), -180, 180, 'fromLon'),
      };
      const to = {
        lat: parseCoord(url.searchParams.get('toLat'), -90, 90, 'toLat'),
        lon: parseCoord(url.searchParams.get('toLon'), -180, 180, 'toLon'),
      };
      if (distanceM(from.lat, from.lon, to.lat, to.lon) > MAX_ROUTE_STRAIGHT_M) {
        throw new HttpError(400, 'Those places are too far apart. Walking routes up to 6 kilometres are supported.');
      }
      const walk = await fetchWalkingRoute({ url: config.osrmUrl, from, to });
      if (walk.distanceM > MAX_ROUTE_M) {
        throw new HttpError(400, 'The walking route is longer than 10 kilometres, which is more than this can list.');
      }
      const routeKey = `rte:${Math.round(from.lat * 1e4)}:${Math.round(from.lon * 1e4)}:${Math.round(to.lat * 1e4)}:${Math.round(to.lon * 1e4)}`;
      const { items, fetchedAt, cached, stale } = await cachedOverpass(routeKey, { around: aroundLine(walk.line, ROUTE_BUFFER_M) });

      const placed = placeAlongRoute(walk.line, items).filter((p) => p.offM <= ROUTE_BUFFER_M);
      const box = routeBox(walk.line, 40);
      const community = aggregateReports(store.reportsInBox(box.minLat, box.maxLat, box.minLon, box.maxLon));
      const known = new Set(items.map((i) => i.key));
      const communityExtra = communityOnlyItems(community, known, { lat: from.lat, lon: from.lon }, Infinity);
      const mid = { lat: (box.minLat + box.maxLat) / 2, lon: (box.minLon + box.maxLon) / 2 };
      const reach = distanceM(mid.lat, mid.lon, box.maxLat, box.maxLon);
      const city = cityFor([...items, ...communityExtra], mid.lat, mid.lon, reach);
      const onRoute = (list) => placeAlongRoute(walk.line, list).filter((p) => p.offM <= ROUTE_BUFFER_M);
      const cityOnly = onRoute(city.extra).map((p) => p.item);
      if (cityOnly.length) store.upsertKnown(cityOnly, labelFor);
      const extraPlaced = onRoute([...communityExtra, ...cityOnly]);

      const crossings = [...placed, ...extraPlaced]
        .sort((a, b) => a.alongM - b.alongM)
        .map((p) => ({
          ...buildCrossing(p.item, community, from, city.facts),
          alongM: p.alongM, offM: p.offM, distanceM: p.alongM, direction: null,
        }));
      return sendJson(res, 200, {
        route: { distanceM: walk.distanceM, durationMin: Math.max(1, Math.round(walk.durationS / 60)), from, to },
        crossings, summary: summarize(crossings), source: { fetchedAt, cached, stale: !!stale },
        cityCredits: creditsFor(crossings, city.facts),
      });
    }

    if (route === 'POST /api/users') {
      limit(limits.register, ip);
      const body = await readJson(req);
      const name = cleanName(body.name);
      const token = crypto.randomBytes(24).toString('base64url');
      const hash = crypto.createHash('sha256').update(token).digest('hex');
      const id = store.createUser(name, hash);
      if (id == null) throw new HttpError(409, 'That display name is already taken. Please choose another.');
      return sendJson(res, 201, { token, user: { name } });
    }

    if (route === 'GET /api/me') {
      const user = requireUser(req);
      return sendJson(res, 200, { name: user.name, ...store.userStats(user.id) });
    }

    if (route === 'PATCH /api/me') {
      const user = requireUser(req);
      const body = await readJson(req);
      const name = cleanName(body.name);
      if (!store.renameUser(user.id, name)) {
        throw new HttpError(409, 'That display name is already taken. Please choose another.');
      }
      return sendJson(res, 200, { name, ...store.userStats(user.id) });
    }

    if (route === 'GET /api/leaderboard') {
      limit(limits.read, ip);
      const period = url.searchParams.get('period') || 'month';
      const spans = { week: 7 * DAY, month: 30 * DAY, all: Date.now() };
      if (!(period in spans)) throw new HttpError(400, 'period must be week, month or all');
      const since = period === 'all' ? 0 : Date.now() - spans[period];
      return sendJson(res, 200, { period, leaders: store.leaderboard(since) });
    }

    if (route === 'POST /api/reports') {
      const user = requireUser(req);
      limit(limits.report, `u${user.id}`);
      const body = await readJson(req);
      return sendJson(res, 201, submitReport(user, body));
    }

    if (url.pathname.startsWith('/api/admin/')) return handleAdmin(req, res, url, ip);

    throw new HttpError(404, 'Not found');
  }

  // Moderation. Off unless ADMIN_TOKEN is set. Used with curl; see README.
  async function handleAdmin(req, res, url, ip) {
    if (!config.adminToken) throw new HttpError(404, 'Not found');
    limit(limits.admin, ip);
    const given = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1] || '';
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(config.adminToken).digest();
    if (!crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'Admin token required');

    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/admin/reports') {
      const key = url.searchParams.get('key');
      return sendJson(res, 200, { reports: store.recentReports(100, key) });
    }
    let m = /^POST \/api\/admin\/reports\/(\d{1,12})\/(hide|unhide)$/.exec(route);
    if (m) {
      if (!store.setReportHidden(Number(m[1]), m[2] === 'hide')) throw new HttpError(404, 'No such report');
      return sendJson(res, 200, { ok: true });
    }
    m = /^POST \/api\/admin\/users\/([^/]{1,60})\/(block|unblock)$/.exec(route);
    if (m) {
      if (!store.setUserBlocked(decodeURIComponent(m[1]), m[2] === 'block')) throw new HttpError(404, 'No such user');
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(404, 'Not found');
  }

  // Which city sources contributed to a result, with the credit their licences ask for.
  function creditsFor(crossings, facts) {
    const ids = new Set();
    for (const c of crossings) {
      for (const f of Object.values(facts.get(c.key) || {})) ids.add(f.sourceId);
      if (c.citySource) ids.add(c.citySource);
    }
    return [...ids].map((id) => SOURCE_BY_ID.get(id)).filter(Boolean)
      .map((s) => ({ id: s.id, name: s.name, credit: s.credit, licence: s.licence, page: s.page }));
  }

  // What OpenStreetMap and the city already say about a crossing, for the "nobody knew" bonus.
  function knownFacts(key, known) {
    const facts = { ...(known.osm || {}) };
    const item = { key, lat: known.lat, lon: known.lon, osm: known.osm };
    const city = cityFor(key.startsWith('city:') ? [] : [item], known.lat, known.lon, 60);
    for (const [f, fact] of Object.entries(city.facts.get(key) || {})) facts[f] ??= fact.value;
    if (key.startsWith('city:')) facts.kind ??= city.extra.find((e) => e.key === key)?.cityKind;
    return facts;
  }

  function submitReport(user, body) {
    const answers = readAnswers(body);
    const note = cleanText(body.note, 280);
    if (Object.keys(answers).length === 0 && !note) {
      throw new HttpError(400, 'Choose at least one answer or add a note.');
    }
    const device = readDevicePosition(body);

    if (store.reportCountSince(user.id, Date.now() - DAY) >= LIMITS.dailyReports) {
      throw new HttpError(429, 'Daily report limit reached. Thank you, and please come back tomorrow.');
    }

    return store.tx(() => {
      let key = body.key ? String(body.key) : null;
      let known;
      let isNewCrossing = false;
      let label = null;

      if (key) {
        if (!/^(osm:node:\d{1,15}|loc:-?\d{1,3}\.\d{5}:-?\d{1,3}\.\d{5}|city:[a-z0-9-]{2,30}:[A-Za-z0-9._,:-]{1,60})$/.test(key)) {
          throw new HttpError(400, 'Invalid crossing key');
        }
        known = store.getKnown(key);
        if (!known) throw new HttpError(404, 'That crossing is not known yet. Search the area again, then retry.');
      } else {
        if (!device) throw new HttpError(400, 'Adding a crossing needs your current location. Allow location access and try again.');
        label = cleanText(body.label, 80);
        if (!label) throw new HttpError(400, 'Describe the crossing, for example the street name.');
        if (!answers.kind) throw new HttpError(400, 'Choose what type of crossing it is.');
        const near = store
          .knownNear(device.lat, device.lon, 0.0004)
          .filter((k) => distanceM(device.lat, device.lon, k.lat, k.lon) <= LIMITS.newCrossingDedupeMetres)[0];
        if (near) {
          const err = new HttpError(409, `A crossing is already recorded within ${LIMITS.newCrossingDedupeMetres} metres: ${near.label}. Report on that one instead.`);
          err.extra = { key: near.key };
          throw err;
        }
        key = `loc:${device.lat.toFixed(5)}:${device.lon.toFixed(5)}`;
        store.addKnown(key, device.lat, device.lon, label);
        known = store.getKnown(key);
        isNewCrossing = true;
      }

      const onSite = !!device && distanceM(device.lat, device.lon, known.lat, known.lon) <= ON_SITE_METRES;
      const scored = scoreReport({
        store, userId: user.id, key, answers, osm: knownFacts(key, known), onSite, isNewCrossing,
      });

      const room = Math.max(0, LIMITS.dailyPoints - store.pointsSince(user.id, Date.now() - DAY));
      const points = Math.min(scored.total, room);

      store.insertReport({
        userId: user.id, key, lat: known.lat, lon: known.lon, label: label || null,
        ...answers, note, onSite, points,
      });

      return {
        ok: true, key, points, awarded: scored.awarded, onSite, newCrossing: isNewCrossing,
        capped: points < scored.total, stats: store.userStats(user.id),
      };
    });
  }

  // ---------- static files ----------

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'Bad path');
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');

    let info;
    try {
      info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
    } catch {
      throw new HttpError(404, 'Not found');
    }
    const etag = `W/"${info.size}-${Math.round(info.mtimeMs)}"`;
    const headers = {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    const data = await readFile(file);
    res.writeHead(200, { ...headers, 'Content-Length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    try {
      const url = new URL(req.url, 'http://localhost');
      // The container health check must work whatever the allowed list says.
      if (url.pathname !== '/api/health' && !requestAllowed(req)) {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else await serveStatic(req, res, url);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message, ...(err.extra || {}) });
      }
      console.error('Unhandled error:', err);
      sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  });

  return {
    server,
    store,
    close: () => new Promise((resolve) => {
      stopCityUpdater();
      server.close(() => { store.close(); resolve(); });
      server.closeAllConnections?.();
    }),
  };
}
