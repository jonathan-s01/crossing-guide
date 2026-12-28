import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchCrossings } from '../server/osm.js';
import { parseCoord } from '../server/util.js';

const node = (id) => ({ type: 'node', id, lat: 53.5, lon: -113.5, tags: { highway: 'crossing' } });

async function serve(t, body) {
  const server = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify(body)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}/`;
}

test('a map answer that stopped early is not used as if it were complete', async (t) => {
  const partial = await serve(t, { remark: 'runtime error: Query timed out in "query" at line 1', elements: [node(1)] });
  const full = await serve(t, { elements: [node(1), node(2)] });
  const args = { lat: 53.5, lon: -113.5, radius: 200, userAgent: 'test', retryDelayMs: 1 };
  assert.equal((await fetchCrossings({ ...args, urls: [partial, full] })).length, 2);
  await assert.rejects(fetchCrossings({ ...args, urls: [partial] }), /timed out/);
});

test('missing coordinates are refused, not read as 0', () => {
  for (const v of [null, undefined, '', ' ']) assert.throws(() => parseCoord(v, -90, 90, 'lat'), { status: 400 });
  assert.equal(parseCoord('0', -90, 90, 'lat'), 0);
  assert.equal(parseCoord(0, -90, 90, 'lat'), 0);
});
