import * as THREE from 'three';
import type { GeoCoord } from '../types';
import { estimateJapanGeoidHeight } from '../utils/geoidJapan';

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const DEG2RAD = Math.PI / 180;

/**
 * Local Tangent Plane (ENU) coordinate system on WGS84 ellipsoid with Floating Origin support.
 * Three.js axes:
 *   +X = East (meters)
 *   +Y = Up / Orthometric Elevation T.P. (meters)
 *   -Z = North (meters)   (+Z = South)
 */
export class GeoOrigin {
  public originLat: number;
  public originLng: number;
  public geoidHeightM: number;
  private mPerDegLat = 110952;
  private mPerDegLng = 90636;

  constructor(lat: number, lng: number) {
    this.originLat = lat;
    this.originLng = lng;
    this.geoidHeightM = estimateJapanGeoidHeight(lat, lng);
    this.recomputeScales();
  }

  private recomputeScales(): void {
    const latRad = this.originLat * DEG2RAD;
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const denom = 1 - WGS84_E2 * sinLat * sinLat;
    const N = WGS84_A / Math.sqrt(denom);
    const M = (WGS84_A * (1 - WGS84_E2)) / Math.pow(denom, 1.5);
    this.mPerDegLat = M * DEG2RAD;
    this.mPerDegLng = N * cosLat * DEG2RAD;
    this.geoidHeightM = estimateJapanGeoidHeight(this.originLat, this.originLng);
  }

  setOrigin(lat: number, lng: number): void {
    this.originLat = lat;
    this.originLng = lng;
    this.recomputeScales();
  }

  geoToLocal(coord: GeoCoord, altOverride?: number): [number, number, number] {
    const x = (coord.lng - this.originLng) * this.mPerDegLng;
    const z = -(coord.lat - this.originLat) * this.mPerDegLat;
    const y = altOverride ?? coord.alt ?? 0;
    return [x, y, z];
  }

  localToGeo(x: number, y: number, z: number): GeoCoord {
    return {
      lat: this.originLat - z / this.mPerDegLat,
      lng: this.originLng + x / this.mPerDegLng,
      alt: y,
    };
  }

  /**
   * Rigid 4x4 matrix converting WGS84 ECEF coordinates (Project PLATEAU 3D Tiles)
   * directly into our local Three.js ENU frame (where Y=0 equals orthometric elevation 0m).
   */
  getEcefToLocalMatrix(out = new THREE.Matrix4()): THREE.Matrix4 {
    const latRad = this.originLat * DEG2RAD;
    const lngRad = this.originLng * DEG2RAD;
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const sinLng = Math.sin(lngRad);
    const cosLng = Math.cos(lngRad);

    const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    const h0 = this.geoidHeightM;

    const x0 = (N + h0) * cosLat * cosLng;
    const y0 = (N + h0) * cosLat * sinLng;
    const z0 = (N * (1 - WGS84_E2) + h0) * sinLat;

    // +X = East, +Y = Up, +Z = South (-North)
    const ex = -sinLng;
    const ey = cosLng;
    const ez = 0;

    const ux = cosLat * cosLng;
    const uy = cosLat * sinLng;
    const uz = sinLat;

    const sx = sinLat * cosLng;
    const sy = sinLat * sinLng;
    const sz = -cosLat;

    const tx = -(ex * x0 + ey * y0 + ez * z0);
    const ty = -(ux * x0 + uy * y0 + uz * z0);
    const tz = -(sx * x0 + sy * y0 + sz * z0);

    out.set(
      ex, ey, ez, tx,
      ux, uy, uz, ty,
      sx, sy, sz, tz,
      0,  0,  0,  1,
    );
    return out;
  }

  /**
   * Shift origin to absorb vehicle offset (dx, dz).
   * After calling this, all scene objects should be translated by (-dx, 0, -dz).
   */
  shiftByLocalDelta(dx: number, dz: number): void {
    const newOrigin = this.localToGeo(dx, 0, dz);
    this.setOrigin(newOrigin.lat, newOrigin.lng);
  }
}
