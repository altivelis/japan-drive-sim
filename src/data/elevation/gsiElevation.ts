import { GSI_TILE_URLS } from '../../config/constants';
import { cacheGet, cacheSet } from '../cache/db';
import { tileRequestQueue } from '../requestQueue';
import { latLngToTileFloat, tileKey } from '../../utils/geo';

const TILE_SIZE = 256;
const NO_DATA = 8388608; // 2^23

/**
 * GSI DEM Elevation Loader & Sampler.
 * Uses dem5a_png (Z15) -> dem5b_png (Z15) -> dem10b_png (Z14) fallback cascade.
 */
class GsiElevationService {
  private memCache = new Map<string, Float32Array>();
  private inFlight = new Map<string, Promise<Float32Array>>();
  private dem10bCache = new Map<string, Float32Array | null>();
  private dem10bInFlight = new Map<string, Promise<Float32Array | null>>();

  private async fetchPngPixels(url: string): Promise<Uint8ClampedArray | null> {
    return tileRequestQueue.run(async () => {
      try {
        const res = await fetch(url, { mode: 'cors' });
        if (!res.ok) return null;
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          bitmap.close();
          return null;
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        return ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
      } catch {
        return null;
      }
    });
  }

  private decodeGsiPixels(rgba: Uint8ClampedArray): Float32Array {
    const out = new Float32Array(TILE_SIZE * TILE_SIZE);
    for (let i = 0; i < TILE_SIZE * TILE_SIZE; i++) {
      const r = rgba[i * 4];
      const g = rgba[i * 4 + 1];
      const b = rgba[i * 4 + 2];
      const a = rgba[i * 4 + 3];
      if (a === 0) {
        out[i] = Number.NaN;
        continue;
      }
      const x = (r << 16) + (g << 8) + b;
      if (x === NO_DATA) {
        out[i] = Number.NaN;
      } else {
        out[i] = x < NO_DATA ? x * 0.01 : (x - 16777216) * 0.01;
      }
    }
    return out;
  }

  private async getDem10bTile(x14: number, y14: number): Promise<Float32Array | null> {
    const key = `dem10b/14/${x14}/${y14}`;
    if (this.dem10bCache.has(key)) return this.dem10bCache.get(key)!;
    const pending = this.dem10bInFlight.get(key);
    if (pending) return pending;

    const task = (async () => {
      const cached = await cacheGet<ArrayBuffer>('dem', key);
      if (cached) {
        const arr = new Float32Array(cached);
        this.dem10bCache.set(key, arr);
        return arr;
      }
      const url = GSI_TILE_URLS.dem10b
        .replace('{z}', '14')
        .replace('{x}', String(x14))
        .replace('{y}', String(y14));
      const rgba = await this.fetchPngPixels(url);
      if (!rgba) {
        this.dem10bCache.set(key, null);
        return null;
      }
      const arr = this.decodeGsiPixels(rgba);
      this.dem10bCache.set(key, arr);
      cacheSet('dem', key, arr.buffer.slice(0));
      return arr;
    })();

    this.dem10bInFlight.set(key, task);
    try {
      return await task;
    } finally {
      this.dem10bInFlight.delete(key);
    }
  }

  async loadZ15Tile(x: number, y: number): Promise<Float32Array> {
    const key = tileKey(15, x, y);
    const mem = this.memCache.get(key);
    if (mem) return mem;

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const task = (async () => {
      const cached = await cacheGet<ArrayBuffer>('dem', `dem15/${key}`);
      if (cached && cached.byteLength === TILE_SIZE * TILE_SIZE * 4) {
        const arr = new Float32Array(cached);
        this.memCache.set(key, arr);
        return arr;
      }

      const result = new Float32Array(TILE_SIZE * TILE_SIZE);
      result.fill(Number.NaN);

      const url5a = GSI_TILE_URLS.dem5a
        .replace('{z}', '15')
        .replace('{x}', String(x))
        .replace('{y}', String(y));
      const rgba5a = await this.fetchPngPixels(url5a);
      let missingCount = TILE_SIZE * TILE_SIZE;

      if (rgba5a) {
        const d5a = this.decodeGsiPixels(rgba5a);
        missingCount = 0;
        for (let i = 0; i < d5a.length; i++) {
          if (!Number.isNaN(d5a[i])) {
            result[i] = d5a[i];
          } else {
            missingCount++;
          }
        }
      }

      // Fill missing holes from dem5b
      if (missingCount > 0) {
        const url5b = GSI_TILE_URLS.dem5b
          .replace('{z}', '15')
          .replace('{x}', String(x))
          .replace('{y}', String(y));
        const rgba5b = await this.fetchPngPixels(url5b);
        if (rgba5b) {
          const d5b = this.decodeGsiPixels(rgba5b);
          missingCount = 0;
          for (let i = 0; i < d5b.length; i++) {
            if (Number.isNaN(result[i]) && !Number.isNaN(d5b[i])) {
              result[i] = d5b[i];
            }
            if (Number.isNaN(result[i])) missingCount++;
          }
        }
      }

      // Fill remaining missing pixels from dem10b (Z14)
      if (missingCount > 0) {
        const x14 = x >> 1;
        const y14 = y >> 1;
        const offX = (x & 1) * 128;
        const offY = (y & 1) * 128;
        const d10b = await this.getDem10bTile(x14, y14);
        if (d10b) {
          for (let py = 0; py < TILE_SIZE; py++) {
            const sy = Math.min(255, offY + (py >> 1));
            for (let px = 0; px < TILE_SIZE; px++) {
              const idx = py * TILE_SIZE + px;
              if (Number.isNaN(result[idx])) {
                const sx = Math.min(255, offX + (px >> 1));
                const v = d10b[sy * TILE_SIZE + sx];
                if (!Number.isNaN(v)) result[idx] = v;
              }
            }
          }
        }
      }

      // Sea / remaining NaN -> 0m
      for (let i = 0; i < result.length; i++) {
        if (Number.isNaN(result[i])) result[i] = 0;
      }

      this.memCache.set(key, result);
      cacheSet('dem', `dem15/${key}`, result.buffer.slice(0));
      return result;
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * Sample elevation within a specific Z15 tile using normalized u,v in [0, 1].
   * Guarantees seamless tile boundaries even before adjacent tiles finish loading.
   */
  sampleTileNormalized(x15: number, y15: number, uNorm: number, vNorm: number): number {
    // Prefer exact neighbor edge when uNorm===1 or vNorm===1 if already loaded, else clamp to 255
    let tx = x15;
    let ty = y15;
    let u = uNorm;
    let v = vNorm;

    if (u >= 1 && this.memCache.has(tileKey(15, x15 + 1, y15))) {
      tx = x15 + 1;
      u = 0;
    }
    if (v >= 1 && this.memCache.has(tileKey(15, tx, y15 + 1))) {
      ty = y15 + 1;
      v = 0;
    }

    const grid = this.memCache.get(tileKey(15, tx, ty)) ?? this.memCache.get(tileKey(15, x15, y15));
    if (!grid) return 0;

    const px = Math.max(0, Math.min(TILE_SIZE - 1, u * (TILE_SIZE - 1)));
    const py = Math.max(0, Math.min(TILE_SIZE - 1, v * (TILE_SIZE - 1)));
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const x1 = Math.min(TILE_SIZE - 1, x0 + 1);
    const y1 = Math.min(TILE_SIZE - 1, y0 + 1);
    const du = px - x0;
    const dv = py - y0;

    const h00 = grid[y0 * TILE_SIZE + x0];
    const h10 = grid[y0 * TILE_SIZE + x1];
    const h01 = grid[y1 * TILE_SIZE + x0];
    const h11 = grid[y1 * TILE_SIZE + x1];

    const h0 = h00 + (h10 - h00) * du;
    const h1 = h01 + (h11 - h01) * du;
    return h0 + (h1 - h0) * dv;
  }

  /**
   * Synchronous bilinear height lookup from already-loaded Z15 DEM tiles.
   * Falls back to nearest loaded neighbor edge on boundary points to prevent 0m cliff drops.
   */
  sampleElevation(lat: number, lng: number): number {
    const { fx, fy } = latLngToTileFloat(lat, lng, 15);
    let tx = Math.floor(fx);
    let ty = Math.floor(fy);
    let uFrac = fx - tx;
    let vFrac = fy - ty;

    let grid = this.memCache.get(tileKey(15, tx, ty));
    if (!grid) {
      // Check immediate border fallback (e.g. point sits right on south/east edge of a loaded tile)
      if (uFrac < 0.05 && this.memCache.has(tileKey(15, tx - 1, ty))) {
        tx -= 1;
        uFrac = 1;
        grid = this.memCache.get(tileKey(15, tx, ty));
      } else if (vFrac < 0.05 && this.memCache.has(tileKey(15, tx, ty - 1))) {
        ty -= 1;
        vFrac = 1;
        grid = this.memCache.get(tileKey(15, tx, ty));
      } else if (uFrac < 0.05 && vFrac < 0.05 && this.memCache.has(tileKey(15, tx - 1, ty - 1))) {
        tx -= 1;
        ty -= 1;
        uFrac = 1;
        vFrac = 1;
        grid = this.memCache.get(tileKey(15, tx, ty));
      }
    }
    if (!grid) return 0;

    const u = Math.max(0, Math.min(TILE_SIZE - 1, uFrac * (TILE_SIZE - 1)));
    const v = Math.max(0, Math.min(TILE_SIZE - 1, vFrac * (TILE_SIZE - 1)));
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const x1 = Math.min(TILE_SIZE - 1, x0 + 1);
    const y1 = Math.min(TILE_SIZE - 1, y0 + 1);
    const du = u - x0;
    const dv = v - y0;

    const h00 = grid[y0 * TILE_SIZE + x0];
    const h10 = grid[y0 * TILE_SIZE + x1];
    const h01 = grid[y1 * TILE_SIZE + x0];
    const h11 = grid[y1 * TILE_SIZE + x1];

    const h0 = h00 + (h10 - h00) * du;
    const h1 = h01 + (h11 - h01) * du;
    return h0 + (h1 - h0) * dv;
  }

  hasZ15Tile(x: number, y: number): boolean {
    return this.memCache.has(tileKey(15, x, y));
  }
}

export const elevationService = new GsiElevationService();
