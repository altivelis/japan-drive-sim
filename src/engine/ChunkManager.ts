import { BuildingWorker } from './BuildingWorker';
import type { BuildingData } from './RoadAndCityBuilder';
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
  buildingMask: Pick<BuildingData, 'ranges' | 'index'>;
  roadGrid: Map<string, LocalRoadPolyline[]>;
  groundTexture: THREE.CanvasTexture | null;
  landmarksGroup: THREE.Group;
  signalHandles: TrafficSignalHandle[];
  localRoads: LocalRoadPolyline[];
  buildingColliders: BuildingCollider2D[];
  disposed: boolean;
  distant: boolean;
  hiddenBuildings: Uint8Array;
}

export interface SurfaceQueryResult {
  elevation: number;
  onRoad: boolean;
  roadId?: string;
  laneOffset: number;
  roadName: string;
  speedLimitKmh: number;
  layer: number;
  isBridge: boolean;
  isTunnel: boolean;
}

export interface RoadSpawnResult {
  layer: number;
  geoCoord: GeoCoord;
  headingDeg: number;
  elevation: number;
  roadName: string;
}

export class ChunkManager {
  public readonly worldGroup = new THREE.Group();
  private readonly materials: RoadMaterialSet;
  private chunks = new Map<string, LoadedChunk>();
  private loadingKeys = new Map<string, Promise<void>>();
  private readonly worker = new BuildingWorker();
  private retryAfter = 0;
  private readonly failures = new Map<string, number>();
  private roads = new Map<string, Set<LocalRoadPolyline>>();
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

  updateBuildingDetail(x: number, z: number, low: boolean) {
    for (const chunk of this.chunks.values()) {
      const center = chunk.root.position;
      const d = Math.hypot(x - center.x, z - center.z);
      const distant = d > (low ? 1050 : 1450) + (chunk.distant ? -75 : 75);
      if (distant === chunk.distant) continue;
      chunk.distant = distant;
      this.applyBuildingMask(chunk);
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
      this.applyBuildingMask(chunk);
    }
  }

  private applyBuildingMask(chunk: LoadedChunk) {
    const mesh = chunk.buildingsMesh;
    if (!mesh) return;
    const { index, ranges } = chunk.buildingMask;
    const target = mesh.geometry.index!;
    let changed = false;
    for (let i = 0; i < ranges.length; i++) {
      const { coord, collider, height } = ranges[i];
      const hidden =
        (chunk.distant && height < 12) || (this.shouldHideProceduralBuildings?.(coord) ?? false);
      if (collider != null) chunk.buildingColliders[collider].hidden = hidden;
      if (chunk.hiddenBuildings[i] !== Number(hidden)) {
        changed = true;
        chunk.hiddenBuildings[i] = Number(hidden);
      }
    }
    if (!changed) return;
    let count = 0;
    for (let i = 0; i < ranges.length; i++) {
      if (chunk.hiddenBuildings[i]) continue;
      const { start, end } = ranges[i];
      target.array.set(index.subarray(start, end), count);
      count += end - start;
    }
    target.needsUpdate = true;
    mesh.geometry.setDrawRange(0, count);
    mesh.visible = count > 0;
  }

  async prepareStart(coord: GeoCoord) {
    const { x, y } = latLngToTile(coord.lat, coord.lng, 15);
    try {
      const [, data] = await Promise.all([
        elevationService.loadZ15Tile(x, y),
        vectorMapService.loadChunkDataZ15(x, y),
      ]);
      if (!data.roads.length) throw new Error('no roads');
    } catch {
      throw new Error(
        '道路または標高を取得できません。通信状態と出発地点を確認して再試行してください。',
      );
    }
  }

  isReady(coord: GeoCoord) {
    const { x, y } = latLngToTile(coord.lat, coord.lng, 15);
    return this.chunks.has(tileKey(15, x, y));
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

  async ensureImmediateArea(coord: GeoCoord, headingDeg = 0): Promise<void> {
    const center = latLngToTile(coord.lat, coord.lng, 15);
    await this.loadChunk(center.x, center.y, this.generationToken);
    this.updateAround(coord, true, (headingDeg * Math.PI) / 180);
  }

  updateAround(coord: GeoCoord, force = false, heading = 0): void {
    const center = latLngToTile(coord.lat, coord.lng, 15);
    const cKey = tileKey(15, center.x, center.y);
    if (!force && cKey === this.lastCenterKey && (!this.retryAfter || Date.now() < this.retryAfter))
      return;
    this.retryAfter = 0;
    for (const [key, until] of this.failures) if (until <= Date.now()) this.failures.delete(key);
    this.lastCenterKey = cKey;

    const loadOrder: Array<{ x: number; y: number; dist: number }> = [];

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = center.x + dx;
        const ty = center.y + dy;
        const k = tileKey(15, tx, ty);
        const retryAt = this.failures.get(k);
        if (retryAt && retryAt > Date.now()) {
          this.retryAfter = Math.min(this.retryAfter || Infinity, retryAt);
          continue;
        }
        if (!this.chunks.has(k) && !this.loadingKeys.has(k)) {
          loadOrder.push({
            x: tx,
            y: ty,
            dist: dx * dx + dy * dy - 0.6 * (dx * Math.sin(heading) - dy * Math.cos(heading)),
          });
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
        if (token === this.generationToken) {
          const retry = Date.now() + 30000;
          this.failures.set(tileKey(15, item.x, item.y), retry);
          this.retryAfter = Math.min(this.retryAfter || Infinity, retry);
        }
        console.warn('Chunk load failed:', item, err);
      });
    }
  }

  private async loadChunk(x15: number, y15: number, token: number): Promise<void> {
    const key = tileKey(15, x15, y15);
    if (this.chunks.has(key)) return;
    const pending = this.loadingKeys.get(key);
    if (pending) return pending;
    const task = this.buildChunk(x15, y15, key, token);
    this.loadingKeys.set(key, task);
    this.onLoadingChange?.(this.loadingKeys.size);
    try {
      await task;
    } finally {
      if (this.loadingKeys.get(key) === task) this.loadingKeys.delete(key);
      this.onLoadingChange?.(this.loadingKeys.size);
    }
  }

  private async buildChunk(x15: number, y15: number, key: string, token: number) {
    const [, vectorData] = await Promise.all([
      elevationService.loadZ15Tile(x15, y15),
      vectorMapService.loadChunkDataZ15(x15, y15),
    ]);
    if (token !== this.generationToken) return;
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

    const heights = gsiCity.buildings.map(({ centroid }) => {
      const [x, , z] = this.origin.geoToLocal(centroid);
      return (
        builtTerrain.sampler.sampleTriangleHeight(x - anchorX, z - anchorZ) ??
        elevationService.sampleElevation(centroid.lat, centroid.lng)
      );
    });
    const buildings = await this.worker.run({
      buildings: gsiCity.buildings,
      heights,
      pois: vectorData.pois,
      grid: builtTerrain.grid,
      roads: vectorData.roads,
      lat: this.origin.originLat,
      lng: this.origin.originLng,
      anchorX,
      anchorZ,
    });
    if (token !== this.generationToken) {
      builtTerrain.mesh.geometry.dispose();
      (builtTerrain.mesh.material as THREE.Material).dispose();
      return;
    }
    // The floating origin can move while geometry is prepared.
    const [x, , z] = this.origin.geoToLocal(centerGeo);
    root.position.set(x, 0, z);
    const city = buildCityChunk(
      vectorData.roads,
      buildings,
      vectorData.pois,
      gsiCity.labels,
      this.origin,
      x,
      z,
      builtTerrain.sampler,
      this.materials,
      buildings.profiles,
    );
    root.add(city.roadsGroup);
    if (city.buildingsMesh) root.add(city.buildingsMesh);
    const roadGrid = new Map<string, LocalRoadPolyline[]>();
    for (const road of city.localRoads) {
      if (!this.roads.has(road.id)) this.roads.set(road.id, new Set());
      this.roads.get(road.id)!.add(road);
      const pad = road.width + 3;
      for (let i = Math.floor((road.minX - pad) / 64); i <= Math.floor((road.maxX + pad) / 64); i++) {
        for (let j = Math.floor((road.minZ - pad) / 64); j <= Math.floor((road.maxZ + pad) / 64); j++) {
          const cell = i + ':' + j;
          if (!roadGrid.has(cell)) roadGrid.set(cell, []);
          roadGrid.get(cell)!.push(road);
        }
      }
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
      buildingMask: { ranges: buildings.ranges, index: buildings.index },
      roadGrid,
      groundTexture: null,
      landmarksGroup: city.landmarksGroup,
      signalHandles: city.signalHandles,
      localRoads: city.localRoads,
      buildingColliders: city.buildingColliders,
      disposed: false,
      distant: false,
      hiddenBuildings: new Uint8Array(buildings.ranges.length),
    };

    this.applyBuildingMask(loaded);
    this.chunks.set(key, loaded);
    this.worldGroup.add(root);
    this.onChunkLoaded?.();

    // Stream aerial photo / GSI map texture onto terrain without blocking driving start
    this.applyGroundTexture(loaded, this.groundStyle);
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
    this.failures.clear();
    this.retryAfter = 0;
    this.onLoadingChange?.(0);
  }

  private disposeChunk(chunk: LoadedChunk): void {
    chunk.disposed = true;
    for (const road of chunk.localRoads) {
      const set = this.roads.get(road.id);
      set?.delete(road);
      if (!set?.size) this.roads.delete(road.id);
    }
    const shared = new Set<THREE.Material>(Object.values(this.materials));
    this.worldGroup.remove(chunk.root);
    chunk.groundTexture?.dispose();
    chunk.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (obj instanceof THREE.InstancedMesh) obj.dispose();
        for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          if (!shared.has(mat) && !mat.userData.shared) mat.dispose();
        }
      } else if (obj instanceof THREE.Sprite) {
        obj.material.dispose();
      }
    });
  }

  dispose() {
    this.clearAll();
    this.worker.dispose();
    for (const material of Object.values(this.materials)) {
      material.map?.dispose();
      material.dispose();
    }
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

  // Correct small lateral errors in imported tracks using only already loaded roads.
  // Keep the original sample on ambiguous parallel roads or at a change of level.
  alignTrackPoint(x: number, z: number, heading: number, layer: number): [number, number] {
    let best = Infinity,
      runnerUp = Infinity;
    let center: [number, number] = [x, z];
    let bestId: string | undefined;
    const rad = (heading * Math.PI) / 180,
      dx = Math.sin(rad),
      dz = -Math.cos(rad);
    for (const chunk of this.chunks.values()) {
      const cx = x - chunk.root.position.x,
        cz = z - chunk.root.position.z;
      const cell = Math.floor(cx / 64) + ':' + Math.floor(cz / 64);
      for (const road of chunk.roadGrid.get(cell) ?? []) {
        if (road.layer !== layer) continue;
        for (let i = 1; i < road.points.length; i++) {
          const a = road.points[i - 1],
            b = road.points[i];
          const vx = b[0] - a[0],
            vz = b[2] - a[2],
            len = Math.hypot(vx, vz);
          if (len < 0.1) continue;
          const dot = (dx * vx + dz * vz) / len;
          const similarity = road.oneway ? dot : Math.abs(dot);
          if (similarity < 0.91) continue;
          const t = ((cx - a[0]) * vx + (cz - a[2]) * vz) / (len * len);
          if (t < 0 || t > 1) continue;
          const ox = a[0] + t * vx - cx,
            oz = a[2] + t * vz - cz;
          const d = Math.hypot(ox, oz);
          if (d > Math.min(5, road.width * 0.6)) continue;
          const score = d + 10 * (1 - similarity);
          if (score < best) {
            if (road.id !== bestId) runnerUp = best;
            bestId = road.id;
            best = score;
            center = [x + ox, z + oz];
          } else if (road.id !== bestId) runnerUp = Math.min(runnerUp, score);
        }
      }
    }
    return runnerUp - best < 1 ? [x, z] : center;
  }

  sampleDrivingSurface(
    localX: number,
    localZ: number,
    currentY: number,
    currentLayer: number,
    roadId?: string,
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

      const cell = Math.floor(cx / 64) + ':' + Math.floor(cz / 64);
      for (const road of chunk.roadGrid.get(cell) ?? []) {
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
            const previous = roadId ? this.roads.get(roadId) : undefined;
            if (previous && road.layer !== currentLayer) {
              // A planar intersection alone cannot connect a tunnel and a surface street.
              const linked = Array.from(previous).some((prev) =>
                prev.nodes.some((node) => road.nodes.includes(node)),
              );
              const atEnd =
                Math.min(
                  Math.hypot(cx - road.points[0][0], cz - road.points[0][2]),
                  Math.hypot(cx - road.points.at(-1)![0], cz - road.points.at(-1)![2]),
                ) < 12;
              if (!linked || !atEnd || verticalGap > 3) continue;
            }
            const score =
              dHoriz +
              (road.layer !== currentLayer ? 0.7 : 0) +
              Math.min(verticalGap, 12) * 0.8 -
              (road.id === roadId ? 0.45 : 0);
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
        roadId: bestRoad.id,
        laneOffset: bestRoad.oneway ? 0 : Math.min(2.1, bestRoad.width * 0.24),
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
      laneOffset: 0,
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
    maxDistance = 120,
  ): RoadSpawnResult {
    const [lx, , lz] = this.origin.geoToLocal(geoCoord, 0);
    let bestDist = Infinity;
    let bestPt: [number, number, number] | null = null;
    let bestDirX = 0;
    let bestDirZ = -1;
    let bestWidth = 6.5;
    let bestOneway = false;
    let layer = 0;
    let bestName = '';

    for (const chunk of this.chunks.values()) {
      const cx = lx - chunk.root.position.x;
      const cz = lz - chunk.root.position.z;
      if (Math.abs(cx) > 700 || Math.abs(cz) > 700) continue;

      for (const road of chunk.localRoads) {
        if (road.layer < 0 && preferredHeadingDeg == null) continue;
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
          const heading = ((preferredHeadingDeg ?? 0) * Math.PI) / 180;
          const dot = (Math.sin(heading) * abx - Math.cos(heading) * abz) / Math.sqrt(lenSq);
          const d =
            Math.hypot(cx - px, cz - pz) +
            (preferredHeadingDeg == null ? 0 : (1 - (road.oneway ? dot : Math.abs(dot))) * 8);
          if (d < bestDist) {
            bestDist = d;
            const len = Math.sqrt(lenSq);
            bestPt = [px + chunk.root.position.x, py, pz + chunk.root.position.z];
            bestDirX = abx / len;
            bestDirZ = abz / len;
            layer = road.layer;
            bestWidth = road.width;
            bestOneway = road.oneway;
            bestName = road.name;
          }
        }
      }
    }

    if (!bestPt || bestDist > maxDistance) {
      const elev = elevationService.sampleElevation(geoCoord.lat, geoCoord.lng);
      return {
        geoCoord,
        layer: 0,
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
      layer,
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
        if (b.hidden || carY > b.topY + 1.5) continue;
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
            abLenSq > 1e-6 ? Math.max(0, Math.min(1, ((cx - ax) * abx + (cz - az) * abz) / abLenSq)) : 0;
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
