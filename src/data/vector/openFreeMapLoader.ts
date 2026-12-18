import { clipRoads } from './roadClip';
import Pbf from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { JAPAN_ROAD_DEFAULTS, OPENFREEMAP_TILEJSON_URL } from '../../config/constants';
import { cacheGet, cacheSet } from '../cache/db';
import { fetchTile, vectorRequestQueue } from '../requestQueue';
import type {
  BuildingFootprint,
  GeoCoord,
  LandmarkPoi,
  PoiCategory,
  RoadClass,
  RoadSegment,
  VectorTileParsedData,
} from '../../types';
import { tileKey, tileToBounds, tileToLatLng } from '../../utils/geo';

const VALID_ROAD_CLASSES = new Set<RoadClass>([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'minor',
  'service',
]);

function mapPoiCategory(cls: string, sub: string): PoiCategory | null {
  if (sub === 'convenience') return 'convenience';
  if (sub === 'fuel' || cls === 'fuel') return 'fuel';
  if (cls === 'railway' || sub === 'station' || sub === 'subway') return 'station';
  if (sub === 'supermarket') return 'supermarket';
  if (sub === 'department_store' || sub === 'mall') return 'department';
  if (sub === 'fast_food') return 'fast_food';
  if (sub === 'hospital') return 'hospital';
  if (sub === 'park' || cls === 'park') return 'park';
  return null;
}

function pickJapaneseName(props: Record<string, unknown>): string {
  const candidates = [props['name:ja'], props['name:nonlatin'], props['name'], props['name:en']];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return '';
}

function mvtPointToGeo(
  px: number,
  py: number,
  extent: number,
  tx: number,
  ty: number,
  tz: number,
): GeoCoord {
  return tileToLatLng(tx + px / extent, ty + py / extent, tz);
}

class OpenFreeMapVectorService {
  private tileTemplatePromise: Promise<string> | null = null;
  private parsedZ14Cache = new Map<string, VectorTileParsedData>();
  private inFlightZ14 = new Map<string, Promise<VectorTileParsedData>>();

  private async resolveTileTemplate(): Promise<string> {
    if (!this.tileTemplatePromise) {
      this.tileTemplatePromise = (async () => {
        const cached = await cacheGet<string>('meta', 'openfreemap-tile-template', 1000 * 60 * 60 * 6);
        if (cached) return cached;
        const res = await fetchTile(OPENFREEMAP_TILEJSON_URL);
        if (!res.ok) throw new Error(`OpenFreeMap TileJSON error: ${res.status}`);
        const json = (await res.json()) as { tiles?: string[] };
        const tpl = json.tiles?.[0];
        if (!tpl) throw new Error('OpenFreeMap TileJSON missing tiles[]');
        cacheSet('meta', 'openfreemap-tile-template', tpl);
        return tpl;
      })().catch((error) => {
        this.tileTemplatePromise = null;
        throw error;
      });
    }
    return this.tileTemplatePromise;
  }

  private parseMvtBuffer(buf: ArrayBuffer, x: number, y: number): VectorTileParsedData {
    const z = 14;
    const key = tileKey(z, x, y);
    const vt = new VectorTile(new Pbf(buf));

    const roadLabels: VectorTileParsedData['roadLabels'] = [];
    const nameLayer = vt.layers['transportation_name'];
    if (nameLayer) {
      const extent = nameLayer.extent;
      for (let i = 0; i < nameLayer.length; i++) {
        const feat = nameLayer.feature(i);
        const props = feat.properties as Record<string, unknown>;
        const name = pickJapaneseName(props);
        const ref = typeof props.ref === 'string' ? props.ref : undefined;
        if (!name && !ref) continue;
        const geom = feat.loadGeometry();
        if (!geom.length || !geom[0].length) continue;
        const ring = geom[0];
        const mid = ring[Math.floor(ring.length / 2)];
        const coord = mvtPointToGeo(mid.x, mid.y, extent, x, y, z);
        roadLabels.push({
          name: name || (ref ? `国道${ref}号` : ''),
          ref,
          coord,
          roadClass: typeof props.class === 'string' ? props.class : undefined,
        });
      }
    }

    const roads: RoadSegment[] = [];
    const transLayer = vt.layers['transportation'];
    if (transLayer) {
      const extent = transLayer.extent;
      for (let i = 0; i < transLayer.length; i++) {
        const feat = transLayer.feature(i);
        if (feat.type !== 2) continue; // LineString only
        const props = feat.properties as Record<string, unknown>;
        const cls = props.class as RoadClass;
        if (!VALID_ROAD_CLASSES.has(cls)) continue;
        // Skip underground railways/service tunnels inside malls
        if (cls === 'service' && props.brunnel === 'tunnel') continue;

        const defaults = JAPAN_ROAD_DEFAULTS[cls];
        const isRamp = props.ramp === 1;
        const oneway = Math.abs(Number(props.oneway)) === 1 || cls === 'motorway' || isRamp;
        const layerVal = typeof props.layer === 'number' ? props.layer : 0;
        const isBridge = props.brunnel === 'bridge' || layerVal > 0;
        const isTunnel = props.brunnel === 'tunnel' || layerVal < 0;

        let totalLanes = defaults.lanes;
        if (isRamp) totalLanes = 1;
        else if (oneway && cls === 'motorway') totalLanes = 2;
        else if (oneway && totalLanes > 2) totalLanes = 2;

        const forwardLanes = oneway ? totalLanes : Math.max(1, Math.floor(totalLanes / 2));
        const backwardLanes = oneway ? 0 : Math.max(1, totalLanes - forwardLanes);
        const widthMeters = totalLanes * defaults.laneWidth + defaults.shoulder * 2;

        const lines = feat.loadGeometry();
        for (let li = 0; li < lines.length; li++) {
          const line = lines[li];
          if (line.length < 2) continue;
          const pts: GeoCoord[] = [];
          for (let pi = 0; pi < line.length; pi++) {
            pts.push(mvtPointToGeo(line[pi].x, line[pi].y, extent, x, y, z));
          }
          if (Number(props.oneway) === -1) pts.reverse();
          // Find nearest road label if close
          const midPt = pts[Math.floor(pts.length / 2)];
          let bestName: string | undefined;
          let bestRef: string | undefined;
          let bestDistSq = 0.00045 * 0.00045; // ~50m
          for (let ni = 0; ni < roadLabels.length; ni++) {
            const lbl = roadLabels[ni];
            if (lbl.roadClass && lbl.roadClass !== cls) continue;
            const dLat = lbl.coord.lat - midPt.lat;
            const dLng = lbl.coord.lng - midPt.lng;
            const dSq = dLat * dLat + dLng * dLng;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestName = lbl.name;
              bestRef = lbl.ref;
            }
          }

          roads.push({
            id: `${key}:r:${i}:${li}`,
            name: bestName,
            ref: bestRef,
            roadClass: cls,
            points: pts,
            oneway,
            isRamp,
            totalLanes,
            forwardLanes,
            backwardLanes,
            widthMeters,
            maxSpeedKmh: isRamp ? Math.min(40, defaults.speedLimitKmh) : defaults.speedLimitKmh,
            layer: layerVal || (isTunnel ? -1 : isBridge ? 1 : 0),
            isBridge,
            isTunnel,
          });
        }
      }
    }

    const buildings: BuildingFootprint[] = [];
    const bldgLayer = vt.layers['building'];
    if (bldgLayer) {
      const extent = bldgLayer.extent;
      for (let i = 0; i < bldgLayer.length; i++) {
        const feat = bldgLayer.feature(i);
        if (feat.type !== 3) continue; // Polygon
        const props = feat.properties as Record<string, unknown>;
        if (props.hide_3d === true) continue;
        const rawH = typeof props.render_height === 'number' ? props.render_height : 8;
        const minH = typeof props.render_min_height === 'number' ? props.render_min_height : 0;
        const height = Math.max(3.5, Math.min(260, rawH));

        const geom = feat.loadGeometry();
        if (!geom.length || geom[0].length < 4) continue;

        const rings: GeoCoord[][] = [];
        let sumLat = 0;
        let sumLng = 0;
        let count = 0;

        for (let ri = 0; ri < geom.length; ri++) {
          const ring = geom[ri];
          if (ring.length < 3) continue;
          const coords: GeoCoord[] = [];
          for (let pi = 0; pi < ring.length; pi++) {
            const c = mvtPointToGeo(ring[pi].x, ring[pi].y, extent, x, y, z);
            coords.push(c);
            if (ri === 0) {
              sumLat += c.lat;
              sumLng += c.lng;
              count++;
            }
          }
          rings.push(coords);
        }

        if (!rings.length || count === 0) continue;
        buildings.push({
          id: `${key}:b:${i}`,
          rings,
          height,
          minHeight: Math.max(0, minH),
          centroid: { lat: sumLat / count, lng: sumLng / count },
        });
      }
    }

    const pois: LandmarkPoi[] = [];
    const poiLayer = vt.layers['poi'];
    if (poiLayer) {
      const extent = poiLayer.extent;
      const seenGrid = new Set<string>();
      const seenNamedArea = new Set<string>();
      for (let i = 0; i < poiLayer.length; i++) {
        const feat = poiLayer.feature(i);
        if (feat.type !== 1) continue;
        const props = feat.properties as Record<string, unknown>;
        const cls = typeof props.class === 'string' ? props.class : '';
        const sub = typeof props.subclass === 'string' ? props.subclass : '';
        // Skip small private clinics to keep driving landmarks clear
        if (sub === 'clinic' || sub === 'dentist' || sub === 'doctors') continue;
        const cat = mapPoiCategory(cls, sub);
        if (!cat) continue;
        // Filter lower-priority underground mall shops
        if (typeof props.level === 'number' && props.level < 0 && cat !== 'station') continue;

        const name = pickJapaneseName(props);
        if (!name) continue;
        const geom = feat.loadGeometry();
        if (!geom.length || !geom[0].length) continue;
        const pt = geom[0][0];
        const coord = mvtPointToGeo(pt.x, pt.y, extent, x, y, z);

        // Deduplicate identical landmark names within ~220m (e.g. multiple Shibuya station entrances)
        const nameAreaKey = `${name}:${Math.floor(coord.lat / 0.002)}:${Math.floor(coord.lng / 0.0024)}`;
        if (seenNamedArea.has(nameAreaKey)) continue;
        seenNamedArea.add(nameAreaKey);

        // Spatial decluttering (~75m cell) so landmark signs remain readable
        const cellKey = `${Math.floor(coord.lat / 0.0007)}:${Math.floor(coord.lng / 0.0008)}`;
        if (seenGrid.has(cellKey) && cat !== 'station' && cat !== 'fuel') continue;
        seenGrid.add(cellKey);

        pois.push({
          id: `${key}:p:${i}`,
          name,
          category: cat,
          coord,
        });
      }
    }

    return { tileKey: key, roads, buildings, pois, roadLabels };
  }

  async loadTileBuffer(z: number, x: number, y: number): Promise<ArrayBuffer> {
    const key = tileKey(z, x, y);
    let buf = await cacheGet<ArrayBuffer>('mvt', key);
    if (!buf) {
      const tpl = await this.resolveTileTemplate();
      const url = tpl.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
      buf = await vectorRequestQueue.run(async () => {
        const res = await fetchTile(url);
        if (!res.ok) throw new Error(`Vector tile fetch failed (${res.status})`);
        return res.arrayBuffer();
      });
      cacheSet('mvt', key, buf.slice(0));
    }

    return buf;
  }

  async loadZ14Tile(x14: number, y14: number): Promise<VectorTileParsedData> {
    const key = tileKey(14, x14, y14);
    const cached = this.parsedZ14Cache.get(key);
    if (cached) return cached;

    const pending = this.inFlightZ14.get(key);
    if (pending) return pending;

    const task = (async () => {
      const buf = await this.loadTileBuffer(14, x14, y14);
      const parsed = this.parseMvtBuffer(buf, x14, y14);
      // Keep memory bounded to ~24 Z14 tiles (~96 sq km)
      if (this.parsedZ14Cache.size > 24) {
        const oldestKey = this.parsedZ14Cache.keys().next().value;
        if (oldestKey) this.parsedZ14Cache.delete(oldestKey);
      }
      this.parsedZ14Cache.set(key, parsed);
      return parsed;
    })();

    this.inFlightZ14.set(key, task);
    try {
      return await task;
    } finally {
      this.inFlightZ14.delete(key);
    }
  }

  /**
   * Slice parent Z14 vector tile into one Z15 chunk cleanly (no duplicate ownership).
   */
  async loadChunkDataZ15(x15: number, y15: number): Promise<VectorTileParsedData> {
    const parent = await this.loadZ14Tile(x15 >> 1, y15 >> 1);
    const bounds = tileToBounds(x15, y15, 15);
    const inBounds = (c: GeoCoord) =>
      c.lat <= bounds.north && c.lat > bounds.south && c.lng >= bounds.west && c.lng < bounds.east;

    const roads = clipRoads(parent.roads, bounds);

    const buildings = parent.buildings.filter((b) => inBounds(b.centroid));
    const pois = parent.pois.filter((p) => inBounds(p.coord));

    return {
      tileKey: tileKey(15, x15, y15),
      roads,
      buildings,
      pois,
      roadLabels: parent.roadLabels.filter((l) => inBounds(l.coord)),
    };
  }
}

export const vectorMapService = new OpenFreeMapVectorService();
