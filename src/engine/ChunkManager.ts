import * as THREE from 'three';
import { elevationService } from '../data/elevation/gsiElevation';
import { gsiBuildingService } from '../data/vector/gsiBuildingLoader';
import { vectorMapService } from '../data/vector/openFreeMapLoader';
import type { GeoCoord, GroundMapStyle } from '../types';
import { latLngToTile, tileKey, tileToBounds } from '../utils/geo';
import type { GeoOrigin } from './GeoOrigin';
import { createRoadMaterialSet, type RoadMaterialSet } from './ProceduralTextures';
import {
  buildCityChunk,
  type BuildingCollider2D,
  type LocalRoadPolyline,
  type TrafficSignalHandle,
} from './RoadAndCityBuilder';
import { buildTerrainMesh, fetchGroundTileTexture, type TerrainHeightSampler } from './TerrainBuilder';

interface LoadedChunk {
  key: string;
  x15: number;
  y15: number;
  centerGeo: GeoCoord;
  root: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainSampler: TerrainHeightSampler;
  buildingsMesh: THREE.Mesh | null;
  groundTexture: THREE.CanvasTexture | null;
  landmarksGroup: THREE.Group;
  signalHandles: TrafficSignalHandle[];
  localRoads: LocalRoadPolyline[];
  buildingColliders: BuildingCollider2D[];
  disposed: boolean;
}

export interface SurfaceQueryResult {
  elevation: number;
  onRoad: boolean;
  roadName: string;
  speedLimitKmh: number;
  layer: number;
  isBridge: boolean;
  isTunnel: boolean;
}

export interface RoadSpawnResult {
  geoCoord: GeoCoord;
  headingDeg: number;
  elevation: number;
  roadName: string;
}

export class ChunkManager {
  public readonly worldGroup = new THREE.Group();
  private readonly materials: RoadMaterialSet;
  private chunks = new Map<string, LoadedChunk>();
  private loadingKeys = new Set<string>();
  private groundStyle: GroundMapStyle = 'photo';
  private landmarksVisible = true;
  private shouldHideProceduralBuildings: ((center: GeoCoord) => boolean) | null = null;
  private lastCenterKey = '';
  private generationToken = 0;

  constructor(
    private readonly origin: GeoOrigin,
    private readonly maxAnisotropy: number,
    private readonly onLoadingChange?: (loadingCount: number) => void,
    private readonly onChunkLoaded?: () => void,
  ) {
    this.materials = createRoadMaterialSet(maxAnisotropy);
  }

  setGroundStyle(style: GroundMapStyle): void {
    if (this.groundStyle === style) return;
    this.groundStyle = style;
    for (const chunk of this.chunks.values()) {
      this.applyGroundTexture(chunk, style);
    }
  }

  setLandmarksVisible(visible: boolean): void {
    this.landmarksVisible = visible;
    for (const chunk of this.chunks.values()) {
      chunk.landmarksGroup.visible = visible;
    }
  }

  setNightMode(isNightOrEvening: boolean): void {
    this.materials.streetLampBulb.color.setHex(isNightOrEvening ? 0xfef08a : 0x94a3b8);
  }

  setProceduralBuildingMask(predicate: (center: GeoCoord) => boolean): void {
    this.shouldHideProceduralBuildings = predicate;
    this.refreshBuildingVisibility();
  }

  refreshBuildingVisibility(): void {
    for (const chunk of this.chunks.values()) {
      if (chunk.buildingsMesh) {
        const hide = this.shouldHideProceduralBuildings
          ? this.shouldHideProceduralBuildings(chunk.centerGeo)
          : false;
        chunk.buildingsMesh.visible = !hide;
      }
    }
  }

  private async applyGroundTexture(chunk: LoadedChunk, style: GroundMapStyle): Promise<void> {
    const tex = await fetchGroundTileTexture(chunk.x15, chunk.y15, style, this.maxAnisotropy);
    if (!tex) return;
    if (chunk.disposed || this.groundStyle !== style) {
      tex.dispose();
      return;
    }
    const mat = chunk.terrainMesh.material as THREE.MeshStandardMaterial;
    chunk.groundTexture?.dispose();
    chunk.groundTexture = tex;
    mat.map = tex;
    mat.needsUpdate = true;
  }

  async ensureImmediateArea(coord: GeoCoord): Promise<void> {
    const center = latLngToTile(coord.lat, coord.lng, 15);
    await this.loadChunk(center.x, center.y, this.generationToken);
    this.updateAround(coord, true);
  }

  updateAround(coord: GeoCoord, force = false): void {
    const center = latLngToTile(coord.lat, coord.lng, 15);
    const cKey = tileKey(15, center.x, center.y);
    if (!force && cKey === this.lastCenterKey) return;
    this.lastCenterKey = cKey;

    const loadOrder: Array<{ x: number; y: number; dist: number }> = [];

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = center.x + dx;
        const ty = center.y + dy;
        const k = tileKey(15, tx, ty);
        if (!this.chunks.has(k) && !this.loadingKeys.has(k)) {
          loadOrder.push({ x: tx, y: ty, dist: dx * dx + dy * dy });
        }
      }
    }

    for (const [k, chunk] of this.chunks.entries()) {
      const dx = Math.abs(chunk.x15 - center.x);
      const dy = Math.abs(chunk.y15 - center.y);
      if (dx > 2 || dy > 2) {
        this.disposeChunk(chunk);
        this.chunks.delete(k);
      }
    }

    loadOrder.sort((a, b) => a.dist - b.dist);
    const token = this.generationToken;
    for (const item of loadOrder) {
      this.loadChunk(item.x, item.y, token).catch((err) => {
        console.warn('Chunk load failed:', item, err);
      });
    }
  }

  private async loadChunk(x15: number, y15: number, token: number): Promise<void> {
    const key = tileKey(15, x15, y15);
    if (this.chunks.has(key) || this.loadingKeys.has(key)) return;
    this.loadingKeys.add(key);
    this.onLoadingChange?.(this.loadingKeys.size);

    try {
      // Load DEM + OpenFreeMap roads/POIs first in parallel
      const [, vectorData] = await Promise.all([
        elevationService.loadZ15Tile(x15, y15),
        vectorMapService.loadChunkDataZ15(x15, y15).catch(() => ({
          tileKey: key,
          roads: [],
          buildings: [],
          pois: [],
          roadLabels: [],
        })),
      ]);

      // Fetch dense GSI Z16 buildings + Japanese district/intersection labels
      const gsiCity = await gsiBuildingService
        .loadChunkCityDataZ15(x15, y15, vectorData.buildings)
        .catch(() => ({
          buildings: vectorData.buildings.map((b) => ({ ...b, ftCode: 3102 })),
          labels: [],
        }));

      if (token !== this.generationToken) return;

      const bounds = tileToBounds(x15, y15, 15);
      const centerGeo: GeoCoord = {
        lat: (bounds.north + bounds.south) * 0.5,
        lng: (bounds.east + bounds.west) * 0.5,
      };
      const [anchorX, , anchorZ] = this.origin.geoToLocal(centerGeo, 0);

      const root = new THREE.Group();
      root.position.set(anchorX, 0, anchorZ);
      root.name = `chunk-${key}`;

      const builtTerrain = buildTerrainMesh(x15, y15, this.origin, anchorX, anchorZ);
      root.add(builtTerrain.mesh);

      const city = buildCityChunk(
        vectorData.roads,
        gsiCity.buildings,
        vectorData.pois,
        gsiCity.labels,
        this.origin,
        anchorX,
        anchorZ,
        builtTerrain.sampler,
        this.materials,
      );
      root.add(city.roadsGroup);
      if (city.buildingsMesh) {
        const hide = this.shouldHideProceduralBuildings
          ? this.shouldHideProceduralBuildings(centerGeo)
          : false;
        city.buildingsMesh.visible = !hide;
        root.add(city.buildingsMesh);
      }
      city.landmarksGroup.visible = this.landmarksVisible;
      root.add(city.landmarksGroup);
      root.add(city.furnitureGroup);

      const loaded: LoadedChunk = {
        key,
        x15,
        y15,
        centerGeo,
        root,
        terrainMesh: builtTerrain.mesh,
        terrainSampler: builtTerrain.sampler,
        buildingsMesh: city.buildingsMesh,
        groundTexture: null,
        landmarksGroup: city.landmarksGroup,
        signalHandles: city.signalHandles,
        localRoads: city.localRoads,
        buildingColliders: city.buildingColliders,
        disposed: false,
      };

      this.chunks.set(key, loaded);
      this.worldGroup.add(root);
      this.onChunkLoaded?.();

      // Stream aerial photo / GSI map texture onto terrain without blocking driving start
      this.applyGroundTexture(loaded, this.groundStyle);
    } finally {
      this.loadingKeys.delete(key);
      this.onLoadingChange?.(this.loadingKeys.size);
    }
  }

  shiftOrigin(dx: number, dz: number): void {
    for (const chunk of this.chunks.values()) {
      chunk.root.position.x -= dx;
      chunk.root.position.z -= dz;
    }
  }

  clearAll(): void {
    this.generationToken++;
    this.lastCenterKey = '';
    for (const chunk of this.chunks.values()) {
      this.disposeChunk(chunk);
    }
    this.chunks.clear();
    this.loadingKeys.clear();
    this.onLoadingChange?.(0);
  }

  private disposeChunk(chunk: LoadedChunk): void {
    chunk.disposed = true;
    this.worldGroup.remove(chunk.root);
    chunk.groundTexture?.dispose();
    chunk.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (obj === chunk.terrainMesh && obj.material instanceof THREE.Material) {
          obj.material.dispose();
        }
      } else if (obj instanceof THREE.Sprite) {
        obj.material.dispose();
      }
    });
  }

  updateTrafficSignals(elapsedSec: number): void {
    const cycle = 34;
    for (const chunk of this.chunks.values()) {
      for (const sig of chunk.signalHandles) {
        const t = (elapsedSec + sig.phaseOffset) % cycle;
        if (t < 18) {
          sig.greenMat.color.setHex(0x10b981);
          sig.yellowMat.color.setHex(0x3a1d04);
          sig.redMat.color.setHex(0x3a0909);
        } else if (t < 21) {
          sig.greenMat.color.setHex(0x063829);
          sig.yellowMat.color.setHex(0xfbbf24);
          sig.redMat.color.setHex(0x3a0909);
        } else {
          sig.greenMat.color.setHex(0x063829);
          sig.yellowMat.color.setHex(0x3a1d04);
          sig.redMat.color.setHex(0xef4444);
        }
      }
    }
  }

  sampleDrivingSurface(
    localX: number,
    localZ: number,
    currentY: number,
    currentLayer: number,
  ): SurfaceQueryResult {
    const geo = this.origin.localToGeo(localX, 0, localZ);
    let terrainElev = elevationService.sampleElevation(geo.lat, geo.lng);

    let bestRoad: LocalRoadPolyline | null = null;
    let bestElev = terrainElev;
    let bestScore = Infinity;

    for (const chunk of this.chunks.values()) {
      const cx = localX - chunk.root.position.x;
      const cz = localZ - chunk.root.position.z;
      if (Math.abs(cx) > 750 || Math.abs(cz) > 750) continue;

      const triH = chunk.terrainSampler.sampleTriangleHeight(cx, cz);
      if (triH !== null) terrainElev = triH;

      for (const road of chunk.localRoads) {
        const pad = road.width * 0.75 + 2.5;
        if (
          cx < road.minX - pad ||
          cx > road.maxX + pad ||
          cz < road.minZ - pad ||
          cz > road.maxZ + pad
        ) {
          continue;
        }

        for (let i = 0; i < road.points.length - 1; i++) {
          const a = road.points[i];
          const b = road.points[i + 1];
          const abx = b[0] - a[0];
          const abz = b[2] - a[2];
          const abLenSq = abx * abx + abz * abz;
          if (abLenSq < 0.001) continue;
          const t = Math.max(0, Math.min(1, ((cx - a[0]) * abx + (cz - a[2]) * abz) / abLenSq));
          const px = a[0] + abx * t;
          const pz = a[2] + abz * t;
          const py = a[1] + (b[1] - a[1]) * t;
          const dHoriz = Math.hypot(cx - px, cz - pz);

          if (dHoriz <= road.width * 0.65 + 1.2) {
            const verticalGap = Math.abs(py - currentY);
            const layerPenalty =
              road.layer !== currentLayer && verticalGap > 2.2 ? verticalGap * 6 : 0;
            const score = dHoriz + layerPenalty;
            if (score < bestScore) {
              bestScore = score;
              bestRoad = road;
              bestElev = py;
            }
          }
        }
      }
    }

    if (bestRoad) {
      return {
        elevation: bestElev,
        onRoad: true,
        roadName: bestRoad.name || '一般道',
        speedLimitKmh: bestRoad.speedLimitKmh,
        layer: bestRoad.layer,
        isBridge: bestRoad.isBridge,
        isTunnel: bestRoad.isTunnel,
      };
    }

    return {
      elevation: terrainElev,
      onRoad: false,
      roadName: '路外',
      speedLimitKmh: 40,
      layer: 0,
      isBridge: false,
      isTunnel: false,
    };
  }

  findNearestRoadSpawn(
    geoCoord: GeoCoord,
    preferredHeadingDeg?: number,
  ): RoadSpawnResult {
    const [lx, , lz] = this.origin.geoToLocal(geoCoord, 0);
    let bestDist = Infinity;
    let bestPt: [number, number, number] | null = null;
    let bestDirX = 0;
    let bestDirZ = -1;
    let bestWidth = 6.5;
    let bestOneway = false;
    let bestName = '';

    for (const chunk of this.chunks.values()) {
      const cx = lx - chunk.root.position.x;
      const cz = lz - chunk.root.position.z;
      if (Math.abs(cx) > 700 || Math.abs(cz) > 700) continue;

      for (const road of chunk.localRoads) {
        if (road.layer < 0) continue;
        for (let i = 0; i < road.points.length - 1; i++) {
          const a = road.points[i];
          const b = road.points[i + 1];
          const abx = b[0] - a[0];
          const abz = b[2] - a[2];
          const lenSq = abx * abx + abz * abz;
          if (lenSq < 0.1) continue;
          const t = Math.max(0, Math.min(1, ((cx - a[0]) * abx + (cz - a[2]) * abz) / lenSq));
          const px = a[0] + abx * t;
          const py = a[1] + (b[1] - a[1]) * t;
          const pz = a[2] + abz * t;
          const d = Math.hypot(cx - px, cz - pz);
          if (d < bestDist) {
            bestDist = d;
            const len = Math.sqrt(lenSq);
            bestPt = [px + chunk.root.position.x, py, pz + chunk.root.position.z];
            bestDirX = abx / len;
            bestDirZ = abz / len;
            bestWidth = road.width;
            bestOneway = road.oneway;
            bestName = road.name;
          }
        }
      }
    }

    if (!bestPt || bestDist > 120) {
      const elev = elevationService.sampleElevation(geoCoord.lat, geoCoord.lng);
      return {
        geoCoord,
        headingDeg: preferredHeadingDeg ?? 0,
        elevation: elev,
        roadName: '',
      };
    }

    if (typeof preferredHeadingDeg === 'number' && !bestOneway) {
      const prefRad = (preferredHeadingDeg * Math.PI) / 180;
      const pvx = Math.sin(prefRad);
      const pvz = -Math.cos(prefRad);
      if (bestDirX * pvx + bestDirZ * pvz < 0) {
        bestDirX = -bestDirX;
        bestDirZ = -bestDirZ;
      }
    }

    const laneOffset = bestOneway ? 0 : Math.min(2.1, bestWidth * 0.24);
    const spawnX = bestPt[0] + bestDirZ * laneOffset;
    const spawnZ = bestPt[2] - bestDirX * laneOffset;
    const headingDeg = ((Math.atan2(bestDirX, -bestDirZ) * 180) / Math.PI + 360) % 360;
    const snappedGeo = this.origin.localToGeo(spawnX, bestPt[1], spawnZ);

    return {
      geoCoord: snappedGeo,
      headingDeg,
      elevation: bestPt[1],
      roadName: bestName,
    };
  }

  /**
   * Exact 2D polygon building collision (broad-phase AABB + exact polygon edge/interior test).
   * Roads (including station underpasses, viaducts, and narrow Japanese alleys) are never blocked.
   */
  resolveBuildingCollision(
    localX: number,
    localZ: number,
    carY: number,
    radius = 0.85,
  ): { dx: number; dz: number; collided: boolean } {
    let totalDx = 0;
    let totalDz = 0;
    let collided = false;

    for (const chunk of this.chunks.values()) {
      const cx = localX - chunk.root.position.x;
      const cz = localZ - chunk.root.position.z;
      if (Math.abs(cx) > 650 || Math.abs(cz) > 650) continue;

      for (const b of chunk.buildingColliders) {
        if (carY > b.topY + 1.5) continue;
        // Fast AABB broad-phase filter
        if (
          cx < b.minX - radius ||
          cx > b.maxX + radius ||
          cz < b.minZ - radius ||
          cz > b.maxZ + radius
        ) {
          continue;
        }

        const poly = b.polygon;
        const n = poly.length;
        if (n < 3) continue;

        // Exact point-in-polygon (ray cast) + closest edge distance
        let inside = false;
        let minEdgeDistSq = Infinity;
        let closestPx = cx;
        let closestPz = cz;

        for (let i = 0, j = n - 1; i < n; j = i++) {
          const ax = poly[j][0];
          const az = poly[j][1];
          const bx = poly[i][0];
          const bz = poly[i][1];

          // Ray-casting parity check
          if (az > cz !== bz > cz && cx < ((bx - ax) * (cz - az)) / (bz - az) + ax) {
            inside = !inside;
          }

          // Closest point on edge A -> B
          const abx = bx - ax;
          const abz = bz - az;
          const abLenSq = abx * abx + abz * abz;
          const t =
            abLenSq > 1e-6
              ? Math.max(0, Math.min(1, ((cx - ax) * abx + (cz - az) * abz) / abLenSq))
              : 0;
          const px = ax + abx * t;
          const pz = az + abz * t;
          const dx = cx - px;
          const dz = cz - pz;
          const dSq = dx * dx + dz * dz;
          if (dSq < minEdgeDistSq) {
            minEdgeDistSq = dSq;
            closestPx = px;
            closestPz = pz;
          }
        }

        const edgeDist = Math.sqrt(minEdgeDistSq);
        if (inside) {
          collided = true;
          // Push out toward the nearest polygon edge
          const push = Math.min(3.0, edgeDist + radius);
          if (edgeDist > 0.001) {
            totalDx += ((closestPx - cx) / edgeDist) * push;
            totalDz += ((closestPz - cz) / edgeDist) * push;
          } else {
            totalDx += radius;
          }
        } else if (edgeDist < radius) {
          collided = true;
          const push = radius - edgeDist;
          if (edgeDist > 0.001) {
            totalDx += ((cx - closestPx) / edgeDist) * push;
            totalDz += ((cz - closestPz) / edgeDist) * push;
          }
        }
      }
    }

    return { dx: totalDx, dz: totalDz, collided };
  }
}
