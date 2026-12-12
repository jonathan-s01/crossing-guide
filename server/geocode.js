// Place search via Nominatim (OpenStreetMap). Polite: serialized, cached, identified.

export class Geocoder {
  constructor({ url, userAgent, store, minIntervalMs = 1100 }) {
    this.url = url;
    this.userAgent = userAgent;
    this.store = store;
    this.minIntervalMs = minIntervalMs;
    this.queue = Promise.resolve();
    this.lastAt = 0;
  }

  async search(query) {
    const q = query.trim().slice(0, 200);
    const cacheKey = `geo:${q.toLowerCase()}`;
    const hit = this.store.cacheGet(cacheKey, 30 * 24 * 60 * 60 * 1000);
    if (hit) return hit.body;

    // One request at a time, at least minIntervalMs apart (Nominatim usage policy).
    const run = async () => {
      const wait = this.lastAt + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastAt = Date.now();
      const u = new URL(this.url);
      u.searchParams.set('q', q);
      u.searchParams.set('format', 'jsonv2');
      u.searchParams.set('limit', '5');
      const res = await fetch(u, {
        headers: { 'User-Agent': this.userAgent, 'Accept-Language': 'en' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Nominatim responded ${res.status}`);
      const rows = await res.json();
      return rows
        .map((r) => ({ name: String(r.display_name || q), lat: Number(r.lat), lon: Number(r.lon) }))
        .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    };

    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    const places = await result;
    if (places.length) this.store.cachePut(cacheKey, places);
    return places;
  }
}
