// A fake Overpass + Nominatim so tests never touch the real services.
import http from 'node:http';

export const CENTER = { lat: 53.5461, lon: -113.4938 };

const node = (id, dLat, dLon, tags) => ({
  type: 'node', id, lat: CENTER.lat + dLat, lon: CENTER.lon + dLon,
  timestamp: '2024-05-01T00:00:00Z', tags,
});

export const OVERPASS_RESPONSE = {
  elements: [
    node(1001, 0, 0, {
      highway: 'crossing', crossing: 'traffic_signals',
      'traffic_signals:sound': 'yes', button_operated: 'yes', tactile_paving: 'yes', kerb: 'lowered',
    }),
    node(1002, 0.001, 0, { highway: 'crossing', crossing: 'zebra' }),
    node(1003, 0, 0.002, { highway: 'traffic_signals' }),
    node(1004, 0.0001, 0, { highway: 'traffic_signals' }), // ~11 m from 1001: should be dropped
    node(1005, -0.002, 0, { highway: 'crossing', crossing: 'uncontrolled', tactile_paving: 'no' }),
    { type: 'way', id: 1, nodes: [1001, 1002, 1004, 1005], tags: { highway: 'primary', name: 'Jasper Avenue' } },
    { type: 'way', id: 2, nodes: [1001, 1003], tags: { highway: 'residential', name: '101 Street' } },
  ],
};

export const NOMINATIM_RESPONSE = [
  { display_name: 'Test Place, Edmonton, Alberta, Canada', lat: String(CENTER.lat), lon: String(CENTER.lon) },
  { display_name: 'Test Place, Calgary, Alberta, Canada', lat: '51.0447', lon: '-114.0719' },
];

export function startMock() {
  const counts = { overpass: 0, nominatim: 0, lastUserAgent: '' };
  const server = http.createServer((req, res) => {
    counts.lastUserAgent = req.headers['user-agent'] || '';
    if (req.url.startsWith('/overpass')) {
      counts.overpass += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(OVERPASS_RESPONSE));
      });
      return;
    }
    if (req.url.startsWith('/osrm/route/v1/foot/')) {
      counts.osrm = (counts.osrm || 0) + 1;
      if (req.url.includes('noroute')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ code: 'NoRoute' })); }
      // A straight walk north from the test centre, 0.001 degrees (about 111 m).
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        code: 'Ok',
        routes: [{ distance: 111.2, duration: 80, geometry: { coordinates: [[CENTER.lon, CENTER.lat], [CENTER.lon, CENTER.lat + 0.0005], [CENTER.lon, CENTER.lat + 0.001]] } }],
      }));
      return;
    }
    if (req.url.startsWith('/nominatim')) {
      counts.nominatim += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(NOMINATIM_RESPONSE));
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}`,
        counts,
        close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }),
      });
    });
  });
}
