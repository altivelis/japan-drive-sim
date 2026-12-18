import Pbf from 'pbf';
import { VectorTile } from '@mapbox/vector-tile';
import { vectorMapService } from '../vector/openFreeMapLoader';
import { JAPAN_ROAD_DEFAULTS } from '../../config/constants';
import { distanceMeters, latLngToTileFloat, tileToLatLng } from '../../utils/geo';
import type { GeoCoord, RoadClass, TileCoord } from '../../types';
import { type Graph, RouteError } from './graph';

// Bound memory and network use. A wide margin allows routes around obstacles.
export function corridor(origin: GeoCoord, destination: GeoCoord) {
  const distance = distanceMeters(origin, destination);
  const z = distance < 3500 ? 14 : 12;
  const a = latLngToTileFloat(origin.lat, origin.lng, z),
    b = latLngToTileFloat(destination.lat, destination.lng, z);
  const tiles = new Map<string, TileCoord>();
  const count = Math.max(1, Math.ceil(Math.hypot(a.fx - b.fx, a.fy - b.fy) * 5));
  const margin = distance > 15000 ? 0.95 : 0.5;
  for (let i = 0; i <= count; i++) {
    const fx = a.fx + ((b.fx - a.fx) * i) / count,
      fy = a.fy + ((b.fy - a.fy) * i) / count;
    for (let x = Math.floor(fx - margin); x <= fx + margin; x++)
      for (let y = Math.floor(fy - margin); y <= fy + margin; y++) {
        tiles.set(x + '/' + y, { z, x, y });
        if (tiles.size > 36)
          throw new RouteError(
            '道路データの読込範囲を超えます。目的地を近くに変更し、区間を分けてください。',
          );
      }
  }
  return [...tiles.values()];
}

export async function vectorGraph(origin: GeoCoord, destination: GeoCoord): Promise<Graph> {
  const graph: Graph = { points: [], ways: [], rules: [] };
  const nodes = new Map<string, number>();
  const endpoints = new Map<number, number>();
  const tiles = corridor(origin, destination);
  // Process in a deterministic order, with at most three tile buffers held at once.
  for (let i = 0; i < tiles.length; i += 3) {
    const batch = tiles.slice(i, i + 3);
    const buffers = await Promise.all(batch.map((t) => vectorMapService.loadTileBuffer(t.z, t.x, t.y)));
    for (const [index, { z, x, y }] of batch.entries()) {
      const layers = new VectorTile(new Pbf(buffers[index])).layers;
      const roads = layers.transportation;
      if (!roads) continue;
      const labels = new Map<string, string>();
      const names = layers.transportation_name;
      for (let k = 0; k < (names?.length ?? 0); k++) {
        const f = names.feature(k),
          p = f.properties;
        const name = p['name:ja'] || p.name || p.ref;
        if (!name) continue;
        for (const line of f.loadGeometry())
          for (const pt of line) labels.set(p.class + '/' + pt.x + '/' + pt.y, String(name));
      }
      for (let j = 0; j < roads.length; j++) {
        const f = roads.feature(j),
          p = f.properties,
          road = p.class as RoadClass;
        if (
          f.type !== 2 ||
          !Object.hasOwn(JAPAN_ROAD_DEFAULTS, road) ||
          p.access === 'no' ||
          p.access === 'private' ||
          road === 'service'
        )
          continue;
        const layer = p.layer ?? (p.brunnel === 'bridge' ? 1 : p.brunnel === 'tunnel' ? -1 : 0);
        for (const line of f.loadGeometry()) {
          let name = '';
          const ids: number[] = [];
          for (const [k, pt] of line.entries()) {
            const fx = x + pt.x / roads.extent,
              fy = y + pt.y / roads.extent;
            // Match tile buffers on the global grid. Only join levels at shared line ends.
            const pixel = Math.round(fx * 4096) * 2 ** 27 + Math.round(fy * 4096);
            const key = pixel + '/' + layer;
            const end = k === 0 || k === line.length - 1;
            let id = nodes.get(key) ?? (end ? endpoints.get(pixel) : undefined);
            if (id === undefined) {
              const coord = tileToLatLng(fx, fy, z);
              id = graph.points.length / 2;
              if (id >= 450000)
                throw new RouteError('道路が多すぎます。目的地を近くに変更して再試行してください。');
              graph.points.push(Math.round(coord.lat * 1e7), Math.round(coord.lng * 1e7));
            }
            nodes.set(key, id);
            if (end) endpoints.set(pixel, id);
            if (ids.at(-1) !== id) ids.push(id);
            name ||= labels.get(road + '/' + pt.x + '/' + pt.y) ?? '';
          }
          if (ids.length < 2) continue;
          if (Number(p.oneway) === -1) ids.reverse();
          graph.ways.push({
            id: f.id ?? -1 - graph.ways.length,
            name,
            road,
            speed: 0,
            oneway: Math.abs(Number(p.oneway)) === 1 || road === 'motorway',
            ramp: p.ramp === 1,
            toll: p.toll === 1,
            line: ids,
          });
        }
      }
    }
  }
  return graph;
}
