import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../server/app.js';
import { CENTER, startMock } from './mock-upstream.js';

let mock;
let app;
let base;

before(async () => {
  mock = await startMock();
  app = createApp({
    port: 0,
    host: '127.0.0.1',
    dataDir: null, // in-memory database
    trustProxy: false,
    restrictAccess: false,
    overpassUrls: [`${mock.base}/overpass`],
    nominatimUrl: `${mock.base}/nominatim`,
    osrmUrl: `${mock.base}/osrm`,
    overpassCacheMs: 3600_000,
    userAgent: 'CrossingGuideTest/0.1',
    geocodeIntervalMs: 0,
    overpassRetryDelayMs: 0,
    adminToken: "admin-secret",
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
  await mock.close();
});

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function register(name) {
  const r = await call('/api/users', { method: 'POST', body: { name } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.token;
}

const crossingsUrl = (extra = '') => `/api/crossings?lat=${CENTER.lat}&lon=${CENTER.lon}&radius=400${extra}`;

test('serves the app shell with security headers', async () => {
  const r = await call('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Crossing Guide/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const m = await call('/manifest.webmanifest');
  assert.equal(m.status, 200);
  assert.match(m.headers.get('content-type'), /manifest\+json/);
});

test('static server refuses path traversal', async () => {
  const status = await new Promise((resolve) => {
    const u = new URL(base);
    http.get({ host: u.hostname, port: u.port, path: '/%2e%2e/server/app.js' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
  });
  assert.equal(status, 404);
});

test('geocode returns places, identifies itself, and caches', async () => {
  const a = await call('/api/geocode?q=Test%20Place');
  assert.equal(a.status, 200);
  assert.equal(a.json.results.length, 2);
  assert.equal(a.json.results[0].lat, CENTER.lat);
  assert.equal(mock.counts.lastUserAgent, 'CrossingGuideTest/0.1');
  const before = mock.counts.nominatim;
  await call('/api/geocode?q=test%20place');
  assert.equal(mock.counts.nominatim, before, 'second lookup should come from cache');
  assert.equal((await call('/api/geocode?q=a')).status, 400);
});

test('crossings: interprets OSM tags, names streets, dedupes signal nodes', async () => {
  const r = await call(crossingsUrl());
  assert.equal(r.status, 200, r.text);
  const { crossings, summary } = r.json;
  const keys = crossings.map((c) => c.key);
  assert.deepEqual(keys, [
    'osm:node:1001', 'osm:node:1002', 'osm:node:1003', 'osm:node:1005',
  ].sort((a, b) => crossings.find((c) => c.key === a).distanceM - crossings.find((c) => c.key === b).distanceM));
  assert.ok(!keys.includes('osm:node:1004'), 'signal node next to a crossing should be dropped');

  const c1 = crossings.find((c) => c.key === 'osm:node:1001');
  assert.equal(c1.kind, 'signals');
  assert.equal(c1.label, 'Jasper Avenue and 101 Street');
  assert.equal(c1.fields.audible.value, 'yes');
  assert.equal(c1.fields.audible.source, 'osm');
  assert.equal(c1.fields.button.value, 'yes');
  assert.equal(c1.fields.tactile.value, 'yes');
  assert.equal(c1.fields.kerb.value, 'lowered');
  assert.equal(c1.fields.vibration.value, null, 'unmapped must be null, never "no"');
  assert.equal(c1.direction, 'here');

  const c2 = crossings.find((c) => c.key === 'osm:node:1002');
  assert.equal(c2.kind, 'zebra');
  assert.equal(c2.direction, 'north');
  assert.ok(c2.distanceM > 100 && c2.distanceM < 125);
  assert.equal(c2.fields.audible.value, null);

  const c3 = crossings.find((c) => c.key === 'osm:node:1003');
  assert.equal(c3.kind, 'signal-node');
  assert.equal(c3.direction, 'east');

  const c5 = crossings.find((c) => c.key === 'osm:node:1005');
  assert.equal(c5.fields.tactile.value, 'no');
  assert.equal(c5.direction, 'south');

  assert.equal(summary.total, 4);
  assert.equal(summary.audibleYes, 1);
  assert.equal(summary.audibleUnknown, 3);
});

test('crossings: second request is served from cache', async () => {
  const before = mock.counts.overpass;
  const r = await call(crossingsUrl());
  assert.equal(r.status, 200);
  assert.equal(r.json.source.cached, true);
  assert.equal(mock.counts.overpass, before);
});

test('crossings: input validation', async () => {
  assert.equal((await call('/api/crossings?lat=abc&lon=1')).status, 400);
  assert.equal((await call('/api/crossings?lat=95&lon=1')).status, 400);
  assert.equal((await call(`/api/crossings?lat=${CENTER.lat}&lon=${CENTER.lon}&radius=99999`)).status, 400);
});

test('accounts: validation, uniqueness, rename', async () => {
  assert.equal((await call('/api/users', { method: 'POST', body: { name: 'x' } })).status, 400);
  assert.equal((await call('/api/users', { method: 'POST', body: { name: '<script>' } })).status, 400);
  const token = await register('Alex Walker');
  const dup = await call('/api/users', { method: 'POST', body: { name: 'alex walker' } });
  assert.equal(dup.status, 409);
  const me = await call('/api/me', { token });
  assert.equal(me.json.name, 'Alex Walker');
  assert.equal(me.json.points, 0);
  const renamed = await call('/api/me', { method: 'PATCH', token, body: { name: 'Alex W' } });
  assert.equal(renamed.json.name, 'Alex W');
  assert.equal((await call('/api/me')).status, 401);
  assert.equal((await call('/api/me', { token: 'bogus' })).status, 401);
});

test('reports: auth, validation, unknown crossing', async () => {
  const noAuth = await call('/api/reports', { method: 'POST', body: { key: 'osm:node:1002', audible: 'no' } });
  assert.equal(noAuth.status, 401);
  const token = await register('Reporter One');
  const bad = (body) => call('/api/reports', { method: 'POST', token, body });
  assert.equal((await bad({ key: 'osm:node:1002' })).status, 400, 'needs an answer or note');
  assert.equal((await bad({ key: 'osm:node:1002', audible: 'maybe' })).status, 400);
  assert.equal((await bad({ key: '../etc', audible: 'no' })).status, 400);
  assert.equal((await bad({ key: 'osm:node:999999', audible: 'no' })).status, 404);
});

test('reports: points, unknown bonus, cooldown, conflicts and notes', async () => {
  const token = await register('Points Person');

  // Remote report on a crossing where both fields are unknown: (1 + 2 bonus) per field.
  const first = await call('/api/reports', {
    method: 'POST', token,
    body: { key: 'osm:node:1002', audible: 'no', button: 'no', note: 'Zebra by the library\u0000' },
  });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json.points, 6);
  assert.equal(first.json.onSite, false);
  assert.equal(first.json.stats.points, 6);

  // Same fields again right away: saved, but no farming.
  const again = await call('/api/reports', {
    method: 'POST', token, body: { key: 'osm:node:1002', audible: 'no' },
  });
  assert.equal(again.json.points, 0);

  // Community data shows up, with its note and count.
  let list = (await call(crossingsUrl())).json.crossings;
  let c2 = list.find((c) => c.key === 'osm:node:1002');
  assert.equal(c2.fields.audible.value, 'no');
  assert.equal(c2.fields.audible.source, 'community');
  assert.equal(c2.fields.audible.count, 1);
  assert.equal(c2.notes[0].text, 'Zebra by the library');

  // A second person agrees: count becomes 2.
  const t2 = await register('Second Person');
  await call('/api/reports', { method: 'POST', token: t2, body: { key: 'osm:node:1002', audible: 'no' } });
  list = (await call(crossingsUrl())).json.crossings;
  c2 = list.find((c) => c.key === 'osm:node:1002');
  assert.equal(c2.fields.audible.count, 2);

  // Disagreeing with OSM on a newer report flags a conflict and shows the newer value.
  await call('/api/reports', { method: 'POST', token: t2, body: { key: 'osm:node:1001', audible: 'no' } });
  const c1 = (await call(crossingsUrl())).json.crossings.find((c) => c.key === 'osm:node:1001');
  assert.equal(c1.fields.audible.value, 'no');
  assert.equal(c1.fields.audible.conflict, true);
  assert.deepEqual(c1.fields.audible.other, { source: 'osm', value: 'yes' });
  // Confirming a known OSM value earns only the base point (no unknown bonus).
  const confirm = await call('/api/reports', { method: 'POST', token: t2, body: { key: 'osm:node:1001', button: 'yes' } });
  assert.equal(confirm.json.points, 1);
  const c1b = (await call(crossingsUrl())).json.crossings.find((c) => c.key === 'osm:node:1001');
  assert.equal(c1b.fields.button.source, 'both');
});

test('reports: standing at the crossing earns more, and far-away device does not count', async () => {
  const token = await register('On Site Olivia');
  const c5 = (await call(crossingsUrl())).json.crossings.find((c) => c.key === 'osm:node:1005');

  const far = await call('/api/reports', {
    method: 'POST', token,
    body: { key: 'osm:node:1005', vibration: 'no', deviceLat: c5.lat + 0.01, deviceLon: c5.lon },
  });
  assert.equal(far.json.onSite, false);
  assert.equal(far.json.points, 3); // 1 + 2 unknown bonus

  const near = await call('/api/reports', {
    method: 'POST', token,
    body: { key: 'osm:node:1005', audible: 'no', deviceLat: c5.lat + 0.0002, deviceLon: c5.lon },
  });
  assert.equal(near.json.onSite, true);
  assert.equal(near.json.points, 5); // 3 + 2 unknown bonus
});

test('reports: curb cut answers are accepted, shown, and validated', async () => {
  const token = await register('Curb Cora');
  const ok = await call('/api/reports', { method: 'POST', token, body: { key: 'osm:node:1002', kerb: 'flush' } });
  assert.equal(ok.status, 201, ok.text);
  const c2 = (await call(crossingsUrl())).json.crossings.find((c) => c.key === 'osm:node:1002');
  assert.equal(c2.fields.kerb.value, 'flush');
  assert.equal(c2.fields.kerb.source, 'community');
  const bad = await call('/api/reports', { method: 'POST', token, body: { key: 'osm:node:1002', kerb: 'banana' } });
  assert.equal(bad.status, 400);
});

test('adding a crossing: needs location, appears in results, rejects duplicates', async () => {
  const token = await register('Mapper Mia');
  const spot = { deviceLat: CENTER.lat + 0.0015, deviceLon: CENTER.lon + 0.0015 };
  const post = (body) => call('/api/reports', { method: 'POST', token, body });

  assert.equal((await post({ label: 'Test Lane', kind: 'signals', audible: 'yes' })).status, 400, 'no location');
  assert.equal((await post({ ...spot, kind: 'signals' })).status, 400, 'no label');
  assert.equal((await post({ ...spot, label: 'Test Lane' })).status, 400, 'no kind');

  const ok = await post({ ...spot, label: 'Test Lane', kind: 'signals', audible: 'yes', button: 'yes' });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.newCrossing, true);
  assert.equal(ok.json.onSite, true);
  // new crossing 5 + audible (3 + 2) + button (3 + 2) + kind (3 + 2)
  assert.equal(ok.json.points, 5 + 5 + 5 + 5);
  assert.match(ok.json.key, /^loc:/);

  const found = (await call(crossingsUrl())).json.crossings.find((c) => c.key === ok.json.key);
  assert.ok(found, 'community-added crossing should be listed');
  assert.equal(found.label, 'Test Lane');
  assert.equal(found.kind, 'signals');
  assert.equal(found.fields.audible.value, 'yes');
  assert.equal(found.fields.audible.source, 'community');

  const dupe = await post({ ...spot, label: 'Test Lane again', kind: 'zebra' });
  assert.equal(dupe.status, 409);
  assert.equal(dupe.json.key, ok.json.key);
});

test('leaderboard ranks by points and respects periods', async () => {
  const r = await call('/api/leaderboard?period=all');
  assert.equal(r.status, 200);
  const leaders = r.json.leaders;
  assert.ok(leaders.length >= 3);
  for (let i = 1; i < leaders.length; i++) assert.ok(leaders[i - 1].points >= leaders[i].points);
  assert.equal(leaders[0].name, 'Mapper Mia');
  const week = await call('/api/leaderboard?period=week');
  assert.equal(week.status, 200);
  assert.equal((await call('/api/leaderboard?period=forever')).status, 400);

  const t = await register('Rank Checker');
  const me = await call('/api/me', { token: t });
  assert.equal(me.json.rank, null);
});

test('upstream failure becomes a friendly 502', async () => {
  const lat = 10; const lon = 10;
  const broken = createApp({
    port: 0, host: '127.0.0.1', dataDir: null, trustProxy: false,
    overpassUrls: ['http://127.0.0.1:1/overpass'],
    nominatimUrl: 'http://127.0.0.1:1/nominatim',
    overpassCacheMs: 1000, userAgent: 'x', geocodeIntervalMs: 0,
    overpassRetryDelayMs: 0,
    adminToken: "admin-secret",
  });
  await new Promise((r) => broken.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${broken.server.address().port}/api/crossings?lat=${lat}&lon=${lon}`;
  const res = await fetch(url);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /try again/i);
  await broken.close();
});

test('access list: blocks addresses outside ALLOWED_NETWORKS but keeps the health check open', async () => {
  const make = (allowedNetworks) => createApp({
    port: 0, host: '127.0.0.1', dataDir: null, trustProxy: false,
    restrictAccess: true, allowedNetworks,
    overpassUrls: [], nominatimUrl: 'http://127.0.0.1:1', overpassCacheMs: 1000, userAgent: 'x', geocodeIntervalMs: 0,
    overpassRetryDelayMs: 0,
    adminToken: "admin-secret",
  });
  const open = make('');                 // default: loopback, home networks, Tailscale
  const shut = make('203.0.113.0/24');   // nothing that includes this machine
  for (const a of [open, shut]) await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  const get = (a, p) => fetch(`http://127.0.0.1:${a.server.address().port}${p}`);
  assert.equal((await get(open, '/')).status, 200);
  assert.equal((await get(shut, '/')).status, 403);
  assert.equal((await get(shut, '/api/leaderboard')).status, 403);
  assert.equal((await get(shut, '/api/health')).status, 200);
  await open.close();
  await shut.close();
});

test('TRUST_PROXY: visitor and proxy must both be allowed, using the last forwarded address', async () => {
  const make = (extra) => createApp({
    port: 0, host: '127.0.0.1', dataDir: null, trustProxy: true, restrictAccess: true, allowedNetworks: '',
    overpassUrls: [], nominatimUrl: 'http://127.0.0.1:1', overpassCacheMs: 1000, userAgent: 'x', geocodeIntervalMs: 0,
    overpassRetryDelayMs: 0, ...extra,
  });
  const apps = {
    trusted: make({}),
    foreignProxy: make({ allowedNetworks: '203.0.113.0/24' }), // the test connects from 127.0.0.1
    open: make({ restrictAccess: false }),
    openForeignProxy: make({ restrictAccess: false, allowedNetworks: '203.0.113.0/24' }),
    noProxy: make({ trustProxy: false }),
  };
  const get = (a, fwd, p = '/') => new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: a.server.address().port, path: p, agent: false,
      headers: fwd == null ? {} : { 'X-Forwarded-For': fwd },
    }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  try {
    for (const a of Object.values(apps)) await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
    const { trusted, foreignProxy, open, openForeignProxy, noProxy } = apps;
    for (const ok of ['192.168.1.20', '100.64.3.4', 'fd7a:115c:a1e0::5', '::ffff:10.0.0.4', '8.8.8.8, 192.168.1.20']) {
      assert.equal(await get(trusted, ok), 200, ok);
    }
    for (const bad of [null, '', '8.8.8.8', '192.168.1.20, 8.8.8.8', 'unknown', '192.168.1.20,', '192.168.1.20:5000',
      'localhost', '2001:4860:4860::8888', ['192.168.1.20', '8.8.8.8']]) {
      assert.equal(await get(trusted, bad), 403, String(bad));
    }
    assert.equal(await get(trusted, null, '/api/health'), 200);
    assert.equal(await get(foreignProxy, '203.0.113.9'), 403, 'direct connection with a made-up header');
    assert.equal(await get(open, '8.8.8.8'), 200);
    assert.equal(await get(open, null), 200);
    assert.equal(await get(openForeignProxy, '203.0.113.9'), 403);
    assert.equal(await get(noProxy, '8.8.8.8'), 200, 'the header is ignored without TRUST_PROXY');

    // Changing the made-up part of the header does not dodge the limit (10 routes a minute).
    const codes = [];
    for (let i = 0; i < 11; i += 1) codes.push(await get(trusted, `10.9.9.${i}, 192.168.1.50`, '/api/route?fromLat=x'));
    assert.deepEqual(codes, [...Array(10).fill(400), 429]);
    assert.equal(await get(trusted, '192.168.1.51', '/api/route?fromLat=x'), 400, 'another visitor has their own limit');
  } finally {
    for (const a of Object.values(apps)) await a.close();
  }
});

test('moderation: admin can hide a report and block a user; off without token', async () => {
  const token = await register('Spammy Sam');
  const rep = await call('/api/reports', { method: 'POST', token, body: { key: 'osm:node:1005', button: 'yes', note: 'bad note' } });
  assert.equal(rep.status, 201, rep.text);
  const find = async () => (await call(crossingsUrl())).json.crossings.find((c) => c.key === 'osm:node:1005');
  assert.equal((await find()).fields.button.value, 'yes');

  const admin = { Authorization: 'Bearer admin-secret' };
  const adminCall = async (path, method = 'GET', auth = admin) => {
    const res = await fetch(base + path, { method, headers: auth });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  assert.equal((await adminCall('/api/admin/reports', 'GET', {})).status, 401);
  assert.equal((await adminCall('/api/admin/reports', 'GET', { Authorization: 'Bearer wrong' })).status, 401);

  const list = await adminCall('/api/admin/reports?key=osm:node:1005');
  assert.equal(list.status, 200);
  const mine = list.json.reports.find((r) => r.user === 'Spammy Sam');
  assert.ok(mine);

  assert.equal((await adminCall(`/api/admin/reports/${mine.id}/hide`, 'POST')).status, 200);
  assert.notEqual((await find()).fields.button.value, 'yes', 'hidden report no longer counts');
  assert.equal((await adminCall(`/api/admin/reports/${mine.id}/unhide`, 'POST')).status, 200);
  assert.equal((await find()).fields.button.value, 'yes');

  assert.equal((await adminCall('/api/admin/users/Spammy%20Sam/block', 'POST')).status, 200);
  assert.notEqual((await find()).fields.button.value, 'yes', 'blocked user reports no longer count');
  const again = await call('/api/reports', { method: 'POST', token, body: { key: 'osm:node:1005', tactile: 'yes' } });
  assert.equal(again.status, 403);
  const board = (await call('/api/leaderboard?period=all')).json.leaders;
  assert.ok(!board.some((l) => l.name === 'Spammy Sam'));
  assert.equal((await adminCall('/api/admin/users/Nobody/block', 'POST')).status, 404);
});

test('overpass fetch retries after a failure and explains non-JSON answers', async () => {
  const { fetchCrossings } = await import('../server/osm.js');
  let hits = 0;
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits += 1;
      if (hits === 1 || hits >= 100) { res.writeHead(200); return res.end('<html><body>runtime error: open64</body></html>'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ elements: [] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/`;
    const items = await fetchCrossings({ urls: [url], lat: 1, lon: 1, radius: 100, userAgent: 't', retryDelayMs: 0 });
    assert.deepEqual(items, []);
    assert.equal(hits, 2);
    hits = 100; // from now on the server always answers with an error page
    await assert.rejects(
      fetchCrossings({ urls: [url], lat: 1, lon: 1, radius: 100, userAgent: 't', retryDelayMs: 0, rounds: 1 }),
      /non-JSON/,
    );
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  }
});

test('when Overpass fails, an older cached answer is served and marked stale', async () => {
  const lat = CENTER.lat; const lon = CENTER.lon;
  let fail = false;
  const flaky = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (fail) { res.writeHead(502); return res.end('busy'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ elements: [{ type: 'node', id: 1, lat, lon, tags: { highway: 'crossing' } }] }));
    });
  });
  await new Promise((r) => flaky.listen(0, '127.0.0.1', r));
  const a = createApp({
    port: 0, host: '127.0.0.1', dataDir: null, trustProxy: false, restrictAccess: false,
    overpassUrls: [`http://127.0.0.1:${flaky.address().port}/`],
    nominatimUrl: 'http://127.0.0.1:1/', overpassCacheMs: -1, userAgent: 'x', geocodeIntervalMs: 0, overpassRetryDelayMs: 0,
  });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${a.server.address().port}/api/crossings?lat=${lat}&lon=${lon}&radius=200`;
  try {
    const first = await (await fetch(u)).json();
    assert.equal(first.crossings.length, 1);
    assert.equal(first.source.stale, false);
    fail = true;
    const second = await fetch(u);
    assert.equal(second.status, 200);
    const j = await second.json();
    assert.equal(j.crossings.length, 1);
    assert.equal(j.source.stale, true);
  } finally {
    await a.close();
    flaky.closeAllConnections?.();
    await new Promise((r) => flaky.close(r));
  }
});

test('route: lists crossings along a walking route in order, with distance along', async () => {
  const q = `fromLat=${CENTER.lat}&fromLon=${CENTER.lon}&toLat=${CENTER.lat + 0.001}&toLon=${CENTER.lon}`;
  const r = await call(`/api/route?${q}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.route.distanceM, 111);
  assert.equal(r.json.route.durationMin, 1);
  assert.deepEqual(r.json.crossings.map((c) => c.key), ['osm:node:1001', 'osm:node:1002']);
  assert.equal(r.json.crossings[0].alongM, 0);
  assert.ok(r.json.crossings[1].alongM > 100 && r.json.crossings[1].alongM < 120);
  assert.ok(r.json.crossings[0].fields.audible, 'fields are included');
  assert.equal(r.json.summary.total, 2);
});

test('route: validates input and explains problems', async () => {
  assert.equal((await call('/api/route?fromLat=1')).status, 400);
  const far = await call(`/api/route?fromLat=${CENTER.lat}&fromLon=${CENTER.lon}&toLat=${CENTER.lat + 0.5}&toLon=${CENTER.lon}`);
  assert.equal(far.status, 400);
  assert.match(far.json.error, /too far/);
});
