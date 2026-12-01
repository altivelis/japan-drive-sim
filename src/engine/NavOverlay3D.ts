import * as THREE from 'three';
import { elevationService } from '../data/elevation/gsiElevation';
import type { NavStep, RoutePlan } from '../types';
import type { ChunkManager } from './ChunkManager';
import type { GeoOrigin } from './GeoOrigin';
import { createArGuideTexture } from './ProceduralTextures';

/**
 * 3D AR Navigation Overlay:
 * - Animated glowing chevron ribbon flowing along the upcoming route road surface
 * - Uses continuous traveled distance so even 1km+ straight highway segments render smoothly ahead
 * - Floating 3D beacon at the next turn junction + pulsing emerald destination goal beacon
 */
export class NavOverlay3D {
  public readonly group = new THREE.Group();
  private readonly guideTex: THREE.CanvasTexture;
  private readonly ribbonMat: THREE.MeshBasicMaterial;
  private ribbonMesh: THREE.Mesh | null = null;
  private readonly nextTurnBeacon: THREE.Group;
  private readonly goalBeacon: THREE.Group;

  private lastBuildDistM = -999;
  private lastRouteId = '';
  private enabled = true;

  constructor(
    private readonly origin: GeoOrigin,
    private readonly chunks: ChunkManager,
  ) {
    this.guideTex = createArGuideTexture();
    this.ribbonMat = new THREE.MeshBasicMaterial({
      map: this.guideTex,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -14,
      polygonOffsetUnits: -14,
    });

    // Next-turn AR beacon (cyan ring + vertical light beam)
    this.nextTurnBeacon = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(2.6, 3.6, 24),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.55;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 0.9, 18, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    beam.position.y = 9.5;
    this.nextTurnBeacon.add(ring, beam);
    this.nextTurnBeacon.visible = false;

    // Destination goal beacon (emerald vertical beam + floating diamond)
    this.goalBeacon = new THREE.Group();
    const goalBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 2.2, 46, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x10b981,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    goalBeam.position.y = 23;
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(2.3, 0),
      new THREE.MeshBasicMaterial({ color: 0x34d399 }),
    );
    diamond.position.y = 15;
    this.goalBeacon.add(goalBeam, diamond);
    this.goalBeacon.visible = false;

    this.group.add(this.nextTurnBeacon, this.goalBeacon);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.group.visible = enabled;
  }

  forceRebuild(): void {
    this.lastBuildDistM = -999;
  }

  clear(): void {
    if (this.ribbonMesh) {
      this.group.remove(this.ribbonMesh);
      this.ribbonMesh.geometry.dispose();
      this.ribbonMesh = null;
    }
    this.nextTurnBeacon.visible = false;
    this.goalBeacon.visible = false;
    this.lastRouteId = '';
    this.lastBuildDistM = -999;
  }

  update(
    dt: number,
    elapsedSec: number,
    route: RoutePlan | null,
    traveledMeters: number,
    nextStep: NavStep | null,
  ): void {
    if (!this.enabled || !route || route.geometry.length < 2) {
      if (this.ribbonMesh) this.ribbonMesh.visible = false;
      this.nextTurnBeacon.visible = false;
      this.goalBeacon.visible = false;
      return;
    }

    // Animate chevron arrows flowing forward
    this.guideTex.offset.y -= dt * 1.6;

    // Rebuild whenever car progresses >= 24m along route or route changes
    if (route.id !== this.lastRouteId || Math.abs(traveledMeters - this.lastBuildDistM) >= 24) {
      this.rebuildRibbon(route, traveledMeters);
      this.lastRouteId = route.id;
      this.lastBuildDistM = traveledMeters;
    }
    if (this.ribbonMesh) this.ribbonMesh.visible = true;

    // Update next-turn floating beacon
    if (nextStep && nextStep.maneuverType !== 'arrive') {
      const [bx, , bz] = this.origin.geoToLocal(nextStep.location, 0);
      const surf = this.chunks.sampleDrivingSurface(bx, bz, 0, 0);
      this.nextTurnBeacon.position.set(bx, surf.elevation, bz);
      this.nextTurnBeacon.rotation.y = elapsedSec * 1.2;
      const pulse = 1 + Math.sin(elapsedSec * 4) * 0.12;
      this.nextTurnBeacon.scale.set(pulse, 1, pulse);
      this.nextTurnBeacon.visible = true;
    } else {
      this.nextTurnBeacon.visible = false;
    }

    // Update destination goal beacon
    const destCoord = route.geometry[route.geometry.length - 1];
    const [gx, , gz] = this.origin.geoToLocal(destCoord, 0);
    const surfGoal = this.chunks.sampleDrivingSurface(gx, gz, 0, 0);
    this.goalBeacon.position.set(gx, surfGoal.elevation, gz);
    this.goalBeacon.rotation.y = elapsedSec * 1.5;
    this.goalBeacon.visible = true;
  }

  private sampleRoutePointAtDistance(route: RoutePlan, distM: number): [number, number] | null {
    const geom = route.geometry;
    const cum = route.cumulativeDistances;
    if (geom.length < 2) return null;
    const clamped = Math.max(0, Math.min(cum[cum.length - 1] ?? 0, distM));

    // Binary search for segment containing `clamped`
    let lo = 0;
    let hi = cum.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= clamped) lo = mid;
      else hi = mid - 1;
    }

    const d0 = cum[lo];
    const d1 = cum[lo + 1];
    const t = d1 > d0 ? (clamped - d0) / (d1 - d0) : 0;
    const a = geom[lo];
    const b = geom[lo + 1];
    const lat = a.lat + (b.lat - a.lat) * t;
    const lng = a.lng + (b.lng - a.lng) * t;
    const [lx, , lz] = this.origin.geoToLocal({ lat, lng }, 0);
    return [lx, lz];
  }

  private rebuildRibbon(route: RoutePlan, traveledMeters: number): void {
    if (this.ribbonMesh) {
      this.group.remove(this.ribbonMesh);
      this.ribbonMesh.geometry.dispose();
      this.ribbonMesh = null;
    }

    const totalDist = route.cumulativeDistances[route.cumulativeDistances.length - 1] ?? 0;
    const startD = Math.max(0, traveledMeters - 6);
    const endD = Math.min(totalDist, traveledMeters + 320);
    if (endD - startD < 3) return;

    // Sample every 6m continuously along the route (works seamlessly on 2km straight highways!)
    const pts: Array<[number, number, number]> = [];
    for (let d = startD; d <= endD; d += 6) {
      const xz = this.sampleRoutePointAtDistance(route, d);
      if (!xz) continue;
      const surf = this.chunks.sampleDrivingSurface(xz[0], xz[1], 0, 0);
      const geo = this.origin.localToGeo(xz[0], 0, xz[1]);
      const elev = surf.onRoad
        ? surf.elevation
        : Math.max(surf.elevation, elevationService.sampleElevation(geo.lat, geo.lng));
      pts.push([xz[0], elev + 0.45, xz[1]]);
    }
    const endXz = this.sampleRoutePointAtDistance(route, endD);
    if (endXz) {
      const surf = this.chunks.sampleDrivingSurface(endXz[0], endXz[1], 0, 0);
      pts.push([endXz[0], surf.elevation + 0.45, endXz[1]]);
    }

    if (pts.length < 2) return;

    const halfW = 1.35;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    let accum = 0;

    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      if (i > 0) accum += Math.hypot(curr[0] - pts[i - 1][0], curr[2] - pts[i - 1][2]);
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[2] - prev[2];
      const len = Math.hypot(dx, dz) || 1;
      const rx = -dz / len;
      const rz = dx / len;
      // Gently offset toward Japan's left lane
      const cx = curr[0] - rx * 1.1;
      const cz = curr[2] - rz * 1.1;

      positions.push(
        cx - rx * halfW,
        curr[1],
        cz - rz * halfW,
        cx + rx * halfW,
        curr[1],
        cz + rz * halfW,
      );
      uvs.push(0, accum / 7, 1, accum / 7);
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const i0 = i * 2;
      indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }

    const bufferGeom = new THREE.BufferGeometry();
    bufferGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    bufferGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    bufferGeom.setIndex(indices);

    this.ribbonMesh = new THREE.Mesh(bufferGeom, this.ribbonMat);
    this.group.add(this.ribbonMesh);
  }
}
