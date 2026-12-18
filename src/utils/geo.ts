import type { GeoBounds, GeoCoord, TileCoord, RoutePlan } from '../types';

export const EARTH_RADIUS_M = 6378137;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function latLngToTileFloat(lat: number, lng: number, z: number): { fx: number; fy: number } {
  const n = 2 ** z;
  const fx = ((lng + 180) / 360) * n;
  const latRad = lat * DEG2RAD;
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { fx, fy };
}

export function latLngToTile(lat: number, lng: number, z: number): TileCoord {
  const { fx, fy } = latLngToTileFloat(lat, lng, z);
  return { z, x: Math.floor(fx), y: Math.floor(fy) };
}

export function tileToLatLng(x: number, y: number, z: number): GeoCoord {
  const n = 2 ** z;
  const lng = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return { lat: latRad * RAD2DEG, lng };
}

export function tileToBounds(x: number, y: number, z: number): GeoBounds {
  const nw = tileToLatLng(x, y, z);
  const se = tileToLatLng(x + 1, y + 1, z);
  return {
    north: nw.lat,
    south: se.lat,
    west: nw.lng,
    east: se.lng,
  };
}

export function tileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}

export function distanceMeters(a: GeoCoord, b: GeoCoord): number {
  const dLat = (b.lat - a.lat) * DEG2RAD;
  const dLng = (b.lng - a.lng) * DEG2RAD;
  const lat1 = a.lat * DEG2RAD;
  const lat2 = b.lat * DEG2RAD;
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Bearing in degrees clockwise from North [0, 360).
 */
export function bearingDeg(from: GeoCoord, to: GeoCoord): number {
  const lat1 = from.lat * DEG2RAD;
  const lat2 = to.lat * DEG2RAD;
  const dLng = (to.lng - from.lng) * DEG2RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
}

export function metersPerDegreeLat(): number {
  return 111320;
}

export function metersPerDegreeLng(lat: number): number {
  return 111320 * Math.cos(lat * DEG2RAD);
}

/**
 * Offset a coordinate by local ENU meters (dx East, dz South where -dz is North).
 */
export function offsetGeoCoord(origin: GeoCoord, eastM: number, northM: number): GeoCoord {
  return {
    lat: origin.lat + northM / metersPerDegreeLat(),
    lng: origin.lng + eastM / metersPerDegreeLng(origin.lat),
    alt: origin.alt,
  };
}

/**
 * Shortest angular difference in radians in [-PI, PI].
 */
export function angleDiffRad(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function formatDistanceJa(meters: number): string {
  if (meters < 1000) {
    if (meters < 50) return `${Math.max(5, Math.round(meters / 5) * 5)}m`;
    return `${Math.round(meters / 10) * 10}m`;
  }
  if (meters < 10000) {
    return `${(meters / 1000).toFixed(1)}km`;
  }
  return `${Math.round(meters / 1000)}km`;
}

export function formatDurationJa(seconds: number): string {
  const totalMin = Math.max(1, Math.round(seconds / 60));
  if (totalMin < 60) return `${totalMin}分`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

export function routePoint(route: RoutePlan, meters: number) {
  const { cumulativeDistances: cum, geometry } = route;
  const d = clamp(meters, 0, cum.at(-1)!);
  let i = 0,
    end = geometry.length - 2;
  while (i < end) {
    const mid = (i + end + 1) >> 1;
    if (cum[mid] <= d) i = mid;
    else end = mid - 1;
  }
  const a = geometry[i],
    b = geometry[i + 1];
  const t = (d - cum[i]) / Math.max(1e-6, cum[i + 1] - cum[i]);
  const coord = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
  return { coord, index: i, heading: bearingDeg(a, b) };
}
