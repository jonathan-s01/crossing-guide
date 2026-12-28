// City open data: loaders, import safeguards, matching to crossings, merging, and the API.
// Every download is faked, so these tests never touch the real city portals.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../server/app.js';
import { Store } from '../server/db.js';
import { mergeField } from '../server/crossings.js';
import { fetchCrossings } from '../server/osm.js';
import { parseCsv, tidy, dateOf } from '../server/city/fetch.js';
import { SOURCE_BY_ID, enabledSourceIds, madridName } from '../server/city/sources.js';
import { cleanFeatures, importSources } from '../server/city/import.js';
import { matchCity } from '../server/city/match.js';
import { CENTER, startMock } from './mock-upstream.js';

// ---------- a fake fetch: first route whose key is part of the URL answers ----------
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const hit = routes.find(([k]) => String(url).includes(k));
    if (!hit) return new Response('not found', { status: 404 });
    const [, body, headers = {}] = hit;
    const value = typeof body === 'function' ? body(String(url)) : body;
    return new Response(typeof value === 'string' ? value : JSON.stringify(value), { status: 200, headers });
  };
  fn.calls = calls;
  return fn;
}
const ctxWith = (routes) => ({ fetch: fakeFetch(routes), userAgent: 'CrossingGuideTest/0.1' });

// ---------- small helpers ----------

test('csv reader handles quotes, separators and a byte order mark', () => {
  const rows = parseCsv('﻿"a";b\n"x;1";"say ""hi"""\r\n2;3\n', ';');
  assert.deepEqual(rows, [{ a: 'x;1', b: 'say "hi"' }, { a: '2', b: '3' }]);
});

test('names are tidied, and Madrid names broken at the source are repaired or dropped', () => {
  assert.equal(tidy('ROOSEVELT WAY NE AND NE 68TH ST'), 'Roosevelt Way NE and NE 68th St');
  assert.equal(tidy('Côte-Saint-Luc'), 'Côte-Saint-Luc');
  assert.equal(madridName('CALLE DE NUESTRA SEÃORA DE VALVERDE'), 'Calle de Nuestra Señora de Valverde');
  assert.equal(madridName('CALLE DE GONZÃLEZ'), '');
  assert.equal(dateOf('14/07/2017'), Date.UTC(2017, 6, 14));
  assert.equal(dateOf('1899-12-30'), null);
});

test('CITY_SOURCES: default leaves out sources without a licence; lists and exclusions work', () => {
  const def = enabledSourceIds('');
  assert.ok(def.includes('nyc-aps') && def.includes('paris-aps'));
  assert.ok(!def.includes('seattle-ramps'));
  assert.deepEqual(enabledSourceIds('none'), []);
  assert.deepEqual(enabledSourceIds('nyc-aps,sf-ramps'), ['nyc-aps', 'sf-ramps']);
  assert.ok(enabledSourceIds('default,seattle-ramps').includes('seattle-ramps'));
  assert.ok(!enabledSourceIds('default,-paris-aps').includes('paris-aps'));
  assert.throws(() => enabledSourceIds('atlantis'), /Unknown city source/);
});

test('cleanFeatures drops bad coordinates, unknown values and rows with no facts', () => {
  const out = cleanFeatures([
    { extId: 'a', lat: 45, lon: -73, type: 'signal', audible: 'yes' },
    { extId: 'b', lat: 0, lon: 0, type: 'signal', audible: 'yes' },
    { extId: 'c', lat: 45, lon: -73, type: 'signal', audible: 'maybe' },
    { extId: '', lat: 45, lon: -73, type: 'ramp', kerb: 'lowered' },
    { extId: 'd', lat: 95, lon: -73, type: 'ramp', kerb: 'lowered' },
    null,
  ]);
  assert.deepEqual(out.map((f) => f.extId), ['a']);
  assert.equal(out[0].scope, 'intersection');
});

test('cleanFeatures ignores dates in the future, so a typing mistake cannot beat newer reports', () => {
  const past = Date.UTC(2020, 0, 1);
  const f = { lat: 45, lon: -73, type: 'signal', audible: 'yes' };
  const out = cleanFeatures([
    { ...f, extId: 'a', observedAt: past }, { ...f, extId: 'b', observedAt: Date.now() + 400 * 86400_000 },
  ]);
  assert.deepEqual(out.map((x) => x.observedAt), [past, null]);
});

// ---------- loaders, against recorded shapes of each portal ----------

test('Calgary loader: yes and no for audible signals and buttons, beacons apart, fire signals skipped', async () => {
  const rows = [
    { unitid: '1', firstroad: '9 AVENUE', secondroad: '11 STREET', quadrant: 'SW', int_type: 'Traffic signal', pedbuttons: 'Yes', accessible_pedestrian_signal: 'Yes', latitude: '51.04', longitude: '-114.08' },
    { unitid: '2', firstroad: '101', secondroad: 'CROWFOOT WAY', quadrant: 'NW', int_type: 'Overhead Flasher', pedbuttons: 'Yes', accessible_pedestrian_signal: 'No', latitude: '51.12', longitude: '-114.20' },
    { unitid: '3', int_type: 'Fire signal', pedbuttons: 'No', accessible_pedestrian_signal: 'No', latitude: '51.1', longitude: '-114.1' },
  ];
  const ctx = ctxWith([['/resource/qr97-4jvx.json', rows], ['/api/views/qr97-4jvx.json', { rowsUpdatedAt: 1796000000 }]]);
  const { features, dataDate } = await SOURCE_BY_ID.get('calgary-signals').load(ctx);
  const clean = cleanFeatures(features);
  assert.equal(dataDate, 1796000000 * 1000);
  assert.equal(clean.length, 2);
  assert.deepEqual([clean[0].type, clean[0].audible, clean[0].button, clean[0].label], ['signal', 'yes', 'yes', '9 Avenue and 11 Street (SW)']);
  assert.deepEqual([clean[1].type, clean[1].audible, clean[1].button], ['beacon', 'no', 'yes']);
  assert.match(ctx.fetch.calls[0], /User|%24select|\$select/);
});

test('DC loader pages through ArcGIS and only trusts clear push button types', async () => {
  const feat = (id, t) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [-77, 38.9] }, properties: { GIS_ID: id, PUSHBUTTON_TYPE: t, YEAR_INSPECTED: 2016 } });
  const ctx = ctxWith([
    ['MapServer/0?f=json', { objectIdField: 'OBJECTID', maxRecordCount: 2 }],
    ['resultOffset=0', { type: 'FeatureCollection', features: [feat('a', 'Type C: Compliant version with Vibro-tactile and arrow'), feat('b', 'None')], exceededTransferLimit: true }],
    ['resultOffset=2', { type: 'FeatureCollection', features: [feat('c', 'Type B: 3-inch button (non-compliant)')] }],
  ]);
  const { features } = await SOURCE_BY_ID.get('dc-aps').load(ctx);
  const clean = cleanFeatures(features);
  assert.deepEqual(clean.map((f) => [f.extId, f.audible, f.button, f.vibration]), [['a', 'yes', 'yes', 'yes'], ['c', null, 'yes', null]]);
  assert.equal(clean[0].observedAt, Date.UTC(2016, 6, 1));
});

test('Toulouse and Montreal loaders read Opendatasoft and GeoJSON', async () => {
  const t = await SOURCE_BY_ID.get('toulouse-aps').load(ctxWith([
    ['/exports/json', [
      { geo_point_2d: { lon: 1.43, lat: 43.63 }, numero: 37, nom: 'FERRY - ETATS UNIS', date_maj: '2017-12-05', sonore: 'VOCAL', etat: 'En service' },
      { geo_point_2d: { lon: 1.44, lat: 43.64 }, numero: 38, nom: 'X', sonore: 'SONORE', etat: 'Hors service' },
      { geo_point_2d: { lon: 1.45, lat: 43.65 }, numero: 39, nom: 'JEAN-JAURES - BAYARD', sonore: 'SONORE', etat: 'En service' },
    ]],
    ['/catalog/datasets/carrefours-feux-sonores', { metas: { default: { data_processed: '2026-12-03T03:02:05+00:00' } } }],
  ]));
  assert.equal(t.features.filter(Boolean).length, 2);
  assert.equal(t.features[2].label, 'Jean-Jaures and Bayard', 'a hyphen inside a name stays');
  assert.equal(t.features[0].label, 'Ferry and Etats Unis');
  assert.match(t.features[0].detail, /voice message/);
  assert.equal(t.dataDate, Date.parse('2026-12-03T03:02:05+00:00'));

  const m = await SOURCE_BY_ID.get('montreal-aps').load(ctxWith([
    ['.geojson', { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-73.65, 45.47] }, properties: { INT_NO: 9, RUE_1: 'Coronation', RUE_2: 'Côte-Saint-Luc', PERMANENT_OU_TEMPORAIRE: 'Temporaire' } }] },
      { 'last-modified': 'Tue, 08 Dec 2026 02:16:16 GMT' }],
  ]));
  assert.equal(m.features[0].label, 'Coronation and Côte-Saint-Luc');
  assert.match(m.features[0].detail, /temporary/);
  assert.equal(m.dataDate, Date.parse('Tue, 08 Dec 2026 02:16:16 GMT'));
});

test('Madrid loader finds this month\'s CSV through the catalogue', async () => {
  const csv = '"tipo_elem";distrito;id;id_cruce;"localizaci";"num";"fecha_inst";utm_x;utm_y;longitud;latitud\n' +
    '"AVISADOR";8;7812;901;"CALLE DE NUESTRA SEÃORA DE VALVERDE";"46";"14/07/2017";1;2;-3.6875;40.4947\n';
  const ctx = ctxWith([
    ['datos.gob.es/apidata', { result: { items: [{ distribution: [
      { format: 'http://publications.europa.eu/resource/authority/file-type/PDF', accessURL: 'https://x/doc.pdf' },
      { format: 'http://publications.europa.eu/resource/authority/file-type/CSV', accessURL: 'https://datos.madrid.es/avisadores_12-2026.csv' },
    ] }] } }],
    ['avisadores_12-2026.csv', csv],
  ]);
  const { features } = await SOURCE_BY_ID.get('madrid-aps').load(ctx);
  assert.equal(features.length, 1);
  assert.equal(features[0].label, 'Calle de Nuestra Señora de Valverde 46');
  assert.equal(features[0].scope, 'device');
  assert.equal(features[0].observedAt, Date.UTC(2017, 6, 14));
});

// ---------- import safeguards ----------

test('import: replaces data, refuses a suspicious shrink, records failures, respects the refresh interval', async () => {
  const store = new Store(null);
  const rows = (n) => Array.from({ length: n }, (_, i) => ({
    the_geom: { type: 'Point', coordinates: [-73.9 - i / 1e4, 40.8] }, location: `A and B ${i}`, date_insta: '2023-12-16T00:00:00.000',
  }));
  let size = 200;
  const ctx = ctxWith([['/resource/de3m-c5p4.json', () => rows(size)], ['/api/views/de3m-c5p4.json', { rowsUpdatedAt: 1795110179 }]]);

  let [r] = await importSources(store, ['nyc-aps'], ctx);
  assert.equal(r.ok, true);
  assert.equal(store.citySourceStatus().get('nyc-aps').rows, 200);

  // Not due yet: nothing happens.
  assert.deepEqual(await importSources(store, ['nyc-aps'], ctx), []);

  size = 50;
  [r] = await importSources(store, ['nyc-aps'], ctx, { force: true });
  assert.equal(r.ok, true, 'force accepts the shrink');
  size = 200;
  await importSources(store, ['nyc-aps'], ctx, { force: true });

  // Without force, a big drop is refused and the old rows stay.
  const st = store.citySourceStatus();
  store.db.prepare('UPDATE city_sources SET imported_at = 0').run();
  size = 10;
  [r] = await importSources(store, ['nyc-aps'], ctx);
  assert.equal(r.ok, false);
  assert.match(r.error, /Kept the old data/);
  assert.equal(store.citySourceStatus().get('nyc-aps').rows, st.get('nyc-aps').rows);
  assert.match(store.citySourceStatus().get('nyc-aps').lastError, /Kept the old data/);

  // A failed source waits a day before the next automatic try.
  assert.deepEqual(await importSources(store, ['nyc-aps'], ctx), []);

  // A download error is recorded, not thrown.
  const broken = ctxWith([]);
  [r] = await importSources(store, ['sf-ramps'], broken);
  assert.equal(r.ok, false);
  assert.match(store.citySourceStatus().get('sf-ramps').lastError, /404/);
  store.close();
});

// ---------- matching and merging ----------

const META = new Map([
  ['nyc-aps', { name: 'City of New York', dateMeaning: 'installed', dataDate: Date.UTC(2026, 10, 1) }],
  ['madrid-aps', { name: 'Ayuntamiento de Madrid', dateMeaning: 'installed', dataDate: null }],
  ['sf-ramps', { name: 'City of San Francisco', dateMeaning: 'updated', dataDate: null }],
]);
const at = (dLat, dLon) => ({ lat: 40.8 + dLat, lon: -73.9 + dLon });
const row = (o) => ({ scope: null, audible: null, button: null, vibration: null, tactile: null, kerb: null, label: null, detail: null, observed_at: null, ...o });

test('matching: intersection points cover nearby signal crossings, device points only the nearest', () => {
  const items = [
    { key: 'osm:node:1', ...at(0, 0), osm: { kind: 'signals' } },
    { key: 'osm:node:2', ...at(0.0003, 0), osm: { kind: 'signals' } }, // 33 m north
    { key: 'osm:node:3', ...at(0.0001, 0), osm: { kind: 'zebra' } },
  ];
  const { facts, extra } = matchCity(items, [
    row({ source: 'nyc-aps', ext_id: 'i1', ...at(0.00015, 0), type: 'signal', scope: 'intersection', audible: 'yes' }),
    row({ source: 'madrid-aps', ext_id: 'd1', ...at(0.00028, 0), type: 'signal', scope: 'device', button: 'yes' }),
  ], META);
  assert.equal(facts.get('osm:node:1').audible.value, 'yes');
  assert.equal(facts.get('osm:node:2').audible.value, 'yes');
  assert.equal(facts.get('osm:node:3'), undefined, 'a signal never describes a zebra crossing');
  assert.equal(facts.get('osm:node:2').button.value, 'yes');
  assert.equal(facts.get('osm:node:1').button, undefined, 'device point goes to the nearest crossing only');
  assert.equal(facts.get('osm:node:1').audible.wide, true);
  assert.equal(facts.get('osm:node:1').audible.at, Date.UTC(2026, 10, 1), 'no row date: the list date is used');
  assert.equal(extra.length, 0);
});

test('matching: unmatched signals become one crossing per cluster; ramps attach to them, worst case first', () => {
  const { facts, extra } = matchCity([], [
    row({ source: 'nyc-aps', ext_id: 'b', ...at(0, 0), type: 'signal', scope: 'intersection', audible: 'yes', label: 'A and B', observed_at: 5 }),
    row({ source: 'nyc-aps', ext_id: 'a', ...at(0.0001, 0), type: 'signal', scope: 'intersection', audible: 'yes' }),
    row({ source: 'sf-ramps', ext_id: 'r1', ...at(0.00005, 0), type: 'ramp', kerb: 'lowered', tactile: 'yes' }),
    row({ source: 'sf-ramps', ext_id: 'r2', ...at(-0.00005, 0), type: 'ramp', kerb: 'raised' }),
    row({ source: 'sf-ramps', ext_id: 'far', ...at(0.01, 0), type: 'ramp', kerb: 'lowered' }),
  ], META);
  assert.equal(extra.length, 1);
  assert.equal(extra[0].key, 'city:nyc-aps:a', 'key comes from the lowest id, so it is stable');
  assert.equal(extra[0].label, 'A and B');
  assert.equal(extra[0].cityKind, 'signals');
  const f = facts.get('city:nyc-aps:a');
  assert.equal(f.audible.value, 'yes');
  assert.equal(f.kerb.value, 'raised');
  assert.equal(f.kerb.detail, '1 curb ramp recorded near this crossing, and 1 corner recorded without one.');
  assert.equal(f.tactile.value, 'yes');
});

test('matching: a combined ramp fact is dated by a corner that says it, not by a newer different corner', () => {
  const old = Date.UTC(2010, 0, 1);
  const recent = Date.UTC(2022, 0, 1);
  const { facts } = matchCity([{ key: 'osm:node:1', ...at(0, 0), osm: { kind: 'marked' } }], [
    row({ source: 'sf-ramps', ext_id: 'r1', ...at(0.00005, 0), type: 'ramp', kerb: 'raised', observed_at: old }),
    row({ source: 'sf-ramps', ext_id: 'r2', ...at(0, 0.00005), type: 'ramp', kerb: 'lowered', tactile: 'no', observed_at: old }),
    row({ source: 'sf-ramps', ext_id: 'r3', ...at(-0.00005, 0), type: 'ramp', kerb: 'lowered', tactile: 'yes', observed_at: recent }),
  ], META);
  const f = facts.get('osm:node:1');
  assert.deepEqual([f.kerb.value, f.kerb.at], ['raised', old]);
  assert.deepEqual([f.tactile.value, f.tactile.at], ['no', old]);
});

test('merging: newest wins, an intersection-wide city record does not override a specific crossing', () => {
  const osmTs = Date.UTC(2024, 0, 1);
  const cityWide = { value: 'yes', at: Date.UTC(2026, 0, 1), wide: true, name: 'City', atMeaning: 'updated' };
  let m = mergeField('no', osmTs, null, cityWide);
  assert.equal(m.value, 'no');
  assert.equal(m.conflict, true);
  assert.equal(m.other.source, 'city');
  assert.equal(m.other.wide, true);

  m = mergeField('no', osmTs, null, { ...cityWide, wide: false });
  assert.equal(m.value, 'yes', 'a point-by-point city record that is newer wins');
  assert.deepEqual(m.sources, ['city']);

  m = mergeField(null, 0, null, cityWide);
  assert.equal(m.value, 'yes');
  assert.equal(m.source, 'city');
  assert.equal(m.city.name, 'City');

  m = mergeField('yes', osmTs, { value: 'yes', lastAt: Date.UTC(2026, 5, 1), count: 2 }, cityWide);
  assert.deepEqual(m.sources.sort(), ['city', 'community', 'osm']);
  assert.equal(m.source, 'several');
  assert.equal(m.conflict, false);

  m = mergeField(null, 0, { value: 'no', lastAt: Date.UTC(2026, 11, 1), count: 1 }, { ...cityWide, wide: false });
  assert.equal(m.value, 'no', 'a newer community report beats the city');
  assert.equal(m.other.name, 'City');
});

// ---------- the API with city data loaded ----------

let mock;
let app;
let base;

before(async () => {
  mock = await startMock();
  app = createApp({
    port: 0, host: '127.0.0.1', dataDir: null, trustProxy: false, restrictAccess: false,
    overpassUrls: [`${mock.base}/overpass`], nominatimUrl: `${mock.base}/nominatim`, osrmUrl: `${mock.base}/osrm`,
    overpassCacheMs: 3600_000, userAgent: 'CrossingGuideTest/0.1', geocodeIntervalMs: 0, overpassRetryDelayMs: 0,
    adminToken: '', citySources: ['calgary-signals', 'sf-ramps'], cityAutoUpdate: false,
  });
  const near = (dLat, dLon) => ({ lat: CENTER.lat + dLat, lon: CENTER.lon + dLon });
  app.store.replaceCityFeatures('calgary-signals', cleanFeatures([
    // 22 m from crossing 1001 (OpenStreetMap says sound yes, button yes).
    { extId: 'u1', ...near(0.0002, 0), type: 'signal', scope: 'intersection', audible: 'no', button: 'yes', label: 'Jasper Avenue and 101 Street (NW)' },
    // 111 m south of 1001 and 111 m north of 1005: no mapped crossing nearby.
    { extId: 'u2', ...near(-0.001, 0), type: 'signal', scope: 'intersection', audible: 'yes', label: 'Test Road and Other Street (SW)' },
  ]), Date.UTC(2026, 11, 1));
  app.store.replaceCityFeatures('sf-ramps', cleanFeatures([
    { extId: 'r1', ...near(0.00005, 0), type: 'ramp', kerb: 'lowered', tactile: 'yes', observedAt: Date.UTC(2026, 0, 1) },
    { extId: 'r2', ...near(-0.00005, 0), type: 'ramp', kerb: 'raised', observedAt: Date.UTC(2026, 0, 1) },
  ]), Date.UTC(2026, 9, 24));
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
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('API: city facts are merged into crossings, with sources, conflicts and credits', async () => {
  const r = await call(`/api/crossings?lat=${CENTER.lat}&lon=${CENTER.lon}&radius=400`);
  assert.equal(r.status, 200);
  const c1 = r.json.crossings.find((c) => c.key === 'osm:node:1001');

  // Calgary lists the intersection without a sound; OpenStreetMap says this crossing has one.
  assert.equal(c1.fields.audible.value, 'yes');
  assert.equal(c1.fields.audible.conflict, true);
  assert.equal(c1.fields.audible.other.source, 'city');
  assert.equal(c1.fields.audible.other.name, 'City of Calgary');

  // Both agree on the button.
  assert.deepEqual(c1.fields.button.sources, ['osm', 'city']);
  assert.equal(c1.fields.button.city.atMeaning, 'updated');

  // San Francisco ramps (newer than the OpenStreetMap edit): one corner has none.
  assert.equal(c1.fields.kerb.value, 'raised');
  assert.equal(c1.fields.kerb.other.source, 'osm');
  assert.match(c1.fields.kerb.city.detail, /1 corner recorded without one/);

  // A city signal with no mapped crossing is listed on its own.
  const own = r.json.crossings.find((c) => c.key === 'city:calgary-signals:u2');
  assert.ok(own, 'city-only crossing is listed');
  assert.equal(own.label, 'Test Road and Other Street (SW)');
  assert.equal(own.kind, 'signals');
  assert.equal(own.citySource, 'calgary-signals');
  assert.equal(own.osmUrl, null);
  assert.equal(own.fields.audible.value, 'yes');

  assert.deepEqual(r.json.cityCredits.map((c) => c.id).sort(), ['calgary-signals', 'sf-ramps']);
  assert.match(r.json.cityCredits.find((c) => c.id === 'calgary-signals').credit, /Open Government Licence/);
});

test('API: reports work on city-only crossings, and city facts count as already known', async () => {
  const reg = await call('/api/users', { method: 'POST', body: { name: 'City Tester' } });
  const token = reg.json.token;
  const r = await call('/api/reports', { method: 'POST', token, body: { key: 'city:calgary-signals:u2', audible: 'yes', button: 'yes' } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.awarded.audible, 1, 'the city already knew: no bonus');
  assert.equal(r.json.awarded.button, 3, 'nobody knew: bonus');

  const bad = await call('/api/reports', { method: 'POST', token, body: { key: 'city:../etc:1', audible: 'yes' } });
  assert.equal(bad.status, 400);
});

test('API: /api/sources lists every source with licence and status', async () => {
  const r = await call('/api/sources');
  assert.equal(r.status, 200);
  const cal = r.json.sources.find((s) => s.id === 'calgary-signals');
  assert.equal(cal.enabled, true);
  assert.equal(cal.rows, 2);
  assert.equal(cal.dataDate, Date.UTC(2026, 11, 1));
  const sea = r.json.sources.find((s) => s.id === 'seattle-ramps');
  assert.equal(sea.enabled, false);
  assert.match(sea.off, /licence/);
  assert.ok(r.json.sources.every((s) => s.licence.name && s.licence.url && s.page));
});

// ---------- map servers: regional copies and outages ----------

async function withServers(handlers, fn) {
  const servers = await Promise.all(handlers.map((h) => new Promise((resolve) => {
    const srv = http.createServer((req, res) => { srv.hits += 1; req.resume(); req.on('end', () => h(res)); });
    srv.hits = 0;
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  })));
  try {
    return await fn(servers.map((s) => `http://127.0.0.1:${s.address().port}/`), servers);
  } finally {
    for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  }
}
const answer = (elements) => (res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ elements })); };
const fail = (res) => { res.writeHead(504); res.end(); };
const one = answer([{ type: 'node', id: 7, lat: 40.758, lon: -73.9855, tags: { highway: 'crossing' } }]);
const query = (urls) => fetchCrossings({ urls, lat: 40.758, lon: -73.9855, radius: 100, userAgent: 't', retryDelayMs: 0 });

test('map lookup: an empty answer from a regional server moves on to the next one', async () => {
  await withServers([answer([]), one], async (urls) => assert.equal((await query(urls)).length, 1));
  // Two servers agree that nothing is there: believed, and the third is not bothered.
  await withServers([answer([]), answer([]), one], async (urls, s) => {
    assert.deepEqual(await query(urls), []);
    assert.equal(s[2].hits, 0);
  });
  // Empty from one and errors from the rest is not an answer.
  await withServers([answer([]), fail], async (urls, s) => {
    await assert.rejects(query(urls), /504/);
    assert.equal(s[0].hits, 1, 'the empty server is not asked twice');
  });
});

test('API: when the map is unreachable, city data is still shown and marked as partial', async () => {
  await withServers([answer([]), fail], async (urls) => {
    const down = createApp({
      port: 0, host: '127.0.0.1', dataDir: null, restrictAccess: false, overpassUrls: urls,
      nominatimUrl: `${mock.base}/nominatim`, overpassCacheMs: 3600_000, userAgent: 't', geocodeIntervalMs: 0,
      overpassRetryDelayMs: 0, adminToken: '', citySources: ['nyc-aps'], cityAutoUpdate: false,
    });
    down.store.replaceCityFeatures('nyc-aps', cleanFeatures([
      { extId: 'x', lat: 40.758, lon: -73.9855, type: 'signal', scope: 'intersection', audible: 'yes', label: 'A and B' },
    ]), Date.UTC(2026, 10, 1));
    await new Promise((r) => down.server.listen(0, '127.0.0.1', r));
    const search = (lat, lon) => fetch(`http://127.0.0.1:${down.server.address().port}/api/crossings?lat=${lat}&lon=${lon}&radius=400`);
    try {
      const r = await search(40.758, -73.9855);
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.deepEqual(j.crossings.map((c) => c.key), ['city:nyc-aps:x']);
      assert.equal(j.source.mapMissing, true);
      // Nothing known at all there: an error, never "no crossings".
      assert.equal((await search(10, 10)).status, 502);
    } finally {
      await down.close();
    }
  });
});
