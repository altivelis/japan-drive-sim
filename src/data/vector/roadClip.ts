import type { GeoBounds, GeoCoord, RoadSegment } from '../../types';
import { distanceMeters } from '../../utils/geo';

export const nodeKey = (p: GeoCoord) => Math.round(p.lat * 1e6) + ':' + Math.round(p.lng * 1e6);

// Keep original distances so a tile boundary never creates a fictitious portal.
export function clipRoads(roads: RoadSegment[], bounds: GeoBounds): RoadSegment[] {
  const ends = new Map<string, RoadSegment[]>();
  for (const r of roads) {
    for (const p of [r.points[0], r.points.at(-1)!]) {
      const key = nodeKey(p);
      if (!ends.has(key)) ends.set(key, []);
      ends.get(key)!.push(r);
    }
  }
  const result: RoadSegment[] = [];
  for (const road of roads) {
    const { points } = road;
    const neighborLayer = (p: GeoCoord) => {
      const neighbors = ends.get(nodeKey(p))!.filter((r) => r !== road);
      if (neighbors.some((r) => r.layer === road.layer)) return road.layer;
      // For a ramp, use the heights of its connecting roads. For a deck or
      // tunnel, only taper at a known surface connection.
      if (road.isRamp) return neighbors[0]?.layer ?? road.layer;
      if (road.layer && neighbors.some((r) => r.layer === 0 && !r.isRamp)) return 0;
      return road.layer;
    };
    const fromLayer = neighborLayer(points[0]),
      toLayer = neighborLayer(points.at(-1)!);
    const length = points.reduce((d, p, i) => (i ? d + distanceMeters(points[i - 1], p) : 0), 0);
    let part: RoadSegment | undefined;
    let along = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i],
        dx = b.lng - a.lng,
        dy = b.lat - a.lat;
      const len = distanceMeters(a, b),
        base = along;
      along += len;
      let lo = 0,
        hi = 1;
      const slab = (x: number, d: number, min: number, max: number) => {
        if (d === 0) return x >= min && x <= max;
        const t1 = (min - x) / d,
          t2 = (max - x) / d;
        lo = Math.max(lo, Math.min(t1, t2));
        hi = Math.min(hi, Math.max(t1, t2));
        return hi > lo;
      };
      if (
        !len ||
        !slab(a.lng, dx, bounds.west, bounds.east) ||
        !slab(a.lat, dy, bounds.south, bounds.north)
      )
        continue;
      if ((!dx && a.lng === bounds.east) || (!dy && a.lat === bounds.south)) continue;
      const at = (t: number) => ({ lat: a.lat + dy * t, lng: a.lng + dx * t });
      if (!part || lo > 0) {
        part = { ...road, points: [at(lo)], startOffset: base + lo * len, fromLayer, toLayer };
        result.push(part);
      }
      part.points.push(at(hi));
      part.endOffset = Math.max(0, length - base - hi * len);
      if (hi < 1) part = undefined;
    }
  }
  return result;
}
