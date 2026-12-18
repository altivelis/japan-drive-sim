import Pbf from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { cacheGet, cacheSet } from '../cache/db';
import { tileRequestQueue } from '../requestQueue';
import type { BuildingFootprint, GeoCoord } from '../../types';
import { metersPerDegreeLat, metersPerDegreeLng, tileKey, tileToLatLng } from '../../utils/geo';

const GSI_BVMAP_Z16_URL =
  'https://cyberjapandata.gsi.go.jp/xyz/experimental_bvmap/16/{x}/{y}.pbf';

export interface GsiBuildingFootprint extends BuildingFootprint {
  ftCode: number; // 3101=普通建物, 3102=堅ろう建物, 3111=高層建物, 3103/3112=無壁舎
}

export interface GsiPlaceLabel {
  text: string;
  annoCtg: number; // 210=交差点・街区注記, 800=町丁字名, etc.
  coord: GeoCoord;
}

interface ParsedGsiZ16Tile {
  buildings: GsiBuildingFootprint[];
  labels: GsiPlaceLabel[];
}

function deterministicHash(lat: number, lng: number): number {
  const v = Math.sin(lat * 12989.13 + lng * 78233.57) * 43758.5453;
  return v - Math.floor(v);
}

function estimatePolygonAreaSqM(ring: GeoCoord[]): number {
  if (ring.length < 3) return 0;
  const lat0 = ring[0].lat;
  const mLat = metersPerDegreeLat();
  const mLng = metersPerDegreeLng(lat0);
  let area2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ax = (a.lng - ring[0].lng) * mLng;
    const ay = (a.lat - lat0) * mLat;
    const bx = (b.lng - ring[0].lng) * mLng;
    const by = (b.lat - lat0) * mLat;
    area2 += ax * by - bx * ay;
  }
  return Math.abs(area2) * 0.5;
}

function inferJapaneseBuildingHeight(
  ftCode: number,
  areaSqM: number,
  rand01: number,
): number {
  switch (ftCode) {
    case 3111: // 高層建物
      return Math.round((44 + Math.min(95, Math.sqrt(areaSqM) * 1.1) + rand01 * 22) * 10) / 10;
    case 3102: // 堅ろう建物
      if (areaSqM > 1400) return Math.round((24 + rand01 * 24) * 10) / 10;
      if (areaSqM > 450) return Math.round((16 + rand01 * 16) * 10) / 10;
      if (areaSqM > 160) return Math.round((11.5 + rand01 * 11) * 10) / 10;
      return Math.round((9.5 + rand01 * 6.5) * 10) / 10;
    case 3103: // 普通無壁舎
      return 4.0 + rand01 * 1.5;
    case 3112: // 堅ろう無壁舎
      return 6.5 + rand01 * 3.0;
    case 3101: // 普通建物
    default:
      if (areaSqM > 320) return Math.round((9.5 + rand01 * 4.5) * 10) / 10;
      return Math.round((6.2 + rand01 * 3.4) * 10) / 10;
  }
}

class GsiBuildingService {
  private z16Cache = new Map<string, ParsedGsiZ16Tile>();
  private inFlight = new Map<string, Promise<ParsedGsiZ16Tile>>();

  private parseZ16Tile(buf: ArrayBuffer, x16: number, y16: number): ParsedGsiZ16Tile {
    const key = tileKey(16, x16, y16);
    const vt = new VectorTile(new Pbf(buf));

    const buildings: GsiBuildingFootprint[] = [];
    const layer = vt.layers['building'];
    if (layer) {
      const extent = layer.extent;
      for (let i = 0; i < layer.length; i++) {
        const feat = layer.feature(i);
        if (feat.type !== 3) continue;
        const props = feat.properties as Record<string, unknown>;
        const ftCode = typeof props.ftCode === 'number' ? props.ftCode : 3101;
        const geom = feat.loadGeometry();
        if (!geom.length || geom[0].length < 4) continue;

        const rings: GeoCoord[][] = [];
        let sumLat = 0;
        let sumLng = 0;
        let count = 0;

        for (let ri = 0; ri < Math.min(1, geom.length); ri++) {
          const ring = geom[ri];
          const coords: GeoCoord[] = [];
          for (let pi = 0; pi < ring.length; pi++) {
            const c = tileToLatLng(x16 + ring[pi].x / extent, y16 + ring[pi].y / extent, 16);
            coords.push(c);
            sumLat += c.lat;
            sumLng += c.lng;
            count++;
          }
          rings.push(coords);
        }

        if (count === 0) continue;
        const centroid = { lat: sumLat / count, lng: sumLng / count };
        const area = estimatePolygonAreaSqM(rings[0]);
        if (area < 14) continue;

        const rand = deterministicHash(centroid.lat, centroid.lng);
        const height = inferJapaneseBuildingHeight(ftCode, area, rand);

        buildings.push({
          id: `gsi:${key}:${i}`,
          rings,
          height,
          minHeight: 0,
          centroid,
          ftCode,
        });
      }
    }

    // Extract Japanese place / intersection names from GSI `label` layer
    const labels: GsiPlaceLabel[] = [];
    const labelLayer = vt.layers['label'];
    if (labelLayer) {
      const extent = labelLayer.extent;
      for (let i = 0; i < labelLayer.length; i++) {
        const feat = labelLayer.feature(i);
        const props = feat.properties as Record<string, unknown>;
        const knj = typeof props.knj === 'string' ? props.knj.trim() : '';
        if (!knj || knj.length > 14) continue;
        const annoCtg = typeof props.annoCtg === 'number' ? props.annoCtg : 0;
        const geom = feat.loadGeometry();
        if (!geom.length || !geom[0].length) continue;
        const pt = geom[0][0];
        const coord = tileToLatLng(x16 + pt.x / extent, y16 + pt.y / extent, 16);
        labels.push({ text: knj, annoCtg, coord });
      }
    }

    return { buildings, labels };
  }

  private async loadZ16Tile(x16: number, y16: number): Promise<ParsedGsiZ16Tile> {
    const key = tileKey(16, x16, y16);
    const mem = this.z16Cache.get(key);
    if (mem) return mem;
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const task = (async () => {
      let buf = await cacheGet<ArrayBuffer>('mvt', `gsi-bv16/${key}`);
      if (!buf) {
        const url = GSI_BVMAP_Z16_URL.replace('{x}', String(x16)).replace('{y}', String(y16));
        buf = await tileRequestQueue.run(async () => {
          try {
            const res = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(8000) });
            if (!res.ok) return null;
            return await res.arrayBuffer();
          } catch {
            return null;
          }
        });
        if (buf) {
          cacheSet('mvt', `gsi-bv16/${key}`, buf.slice(0));
        }
      }

      const parsed = buf ? this.parseZ16Tile(buf, x16, y16) : { buildings: [], labels: [] };
      if (this.z16Cache.size > 80) {
        const oldest = this.z16Cache.keys().next().value;
        if (oldest) this.z16Cache.delete(oldest);
      }
      if (buf) this.z16Cache.set(key, parsed);
      return parsed;
    })();

    this.inFlight.set(key, task);
    try {
      return await task;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * Fetch all 2x2 GSI Z16 tiles for one Z15 chunk:
   * - Dense nationwide Japan buildings fused with OSM heights
   * - Authentic Japanese district / intersection place names for signal nameboards
   */
  async loadChunkCityDataZ15(
    x15: number,
    y15: number,
    osmReferenceBuildings: BuildingFootprint[],
  ): Promise<{ buildings: GsiBuildingFootprint[]; labels: GsiPlaceLabel[] }> {
    const bx = x15 * 2;
    const by = y15 * 2;
    const tiles = await Promise.all([
      this.loadZ16Tile(bx, by),
      this.loadZ16Tile(bx + 1, by),
      this.loadZ16Tile(bx, by + 1),
      this.loadZ16Tile(bx + 1, by + 1),
    ]);

    const allGsi = tiles.flatMap((t) => t.buildings);
    const allLabels = tiles.flatMap((t) => t.labels);

    if (allGsi.length === 0) {
      return {
        buildings: osmReferenceBuildings.map((b) => ({ ...b, ftCode: 3102 })),
        labels: allLabels,
      };
    }

    const osmHeightGrid = new Map<string, number>();
    for (const ob of osmReferenceBuildings) {
      if (ob.height < 12) continue;
      const gx = Math.round(ob.centroid.lng / 0.00024);
      const gy = Math.round(ob.centroid.lat / 0.0002);
      const k = `${gx}:${gy}`;
      const prev = osmHeightGrid.get(k) ?? 0;
      if (ob.height > prev) osmHeightGrid.set(k, ob.height);
    }

    const buildings = allGsi.map((b) => {
      const gx = Math.round(b.centroid.lng / 0.00024);
      const gy = Math.round(b.centroid.lat / 0.0002);
      const osmH = osmHeightGrid.get(`${gx}:${gy}`);
      if (osmH && osmH > b.height) {
        return { ...b, height: osmH };
      }
      return b;
    });

    return { buildings, labels: allLabels };
  }

  // Backward-compatible alias
  async loadChunkBuildingsZ15(
    x15: number,
    y15: number,
    osmReferenceBuildings: BuildingFootprint[],
  ): Promise<GsiBuildingFootprint[]> {
    const res = await this.loadChunkCityDataZ15(x15, y15, osmReferenceBuildings);
    return res.buildings;
  }
}

export const gsiBuildingService = new GsiBuildingService();
