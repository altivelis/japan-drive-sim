import type { GeoBounds, GeoCoord, TileCoord } from '../types';

export const EARTH_RADIUS_M = 6378137;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function latLngToTileFloat(lat: number, lng: number, z: number): { fx: number; fy: number } {
  const n = 2 ** z;
  const fx = ((lng + 180) / 360) * n;
  const latRad = lat * DEG2RAD;
  const fy =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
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
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * RAD2DEG + 360) % 360;
}

export function metersPerDegreeLat(): number {
  return 111320;
}

export function metersPerDegreeLng(lat: number): number {
  return 111320 * Math.cos(lat * DEG2RAD);
}

/**
 * Decode an encoded polyline (Valhalla uses precision 6, OSRM/Google use 5).
 */
export function decodePolyline(encoded: string, precision = 6): GeoCoord[] {
  const coords: GeoCoord[] = [];
  const factor = 10 ** precision;
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    coords.push({ lat: lat / factor, lng: lng / factor });
  }
  return coords;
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
