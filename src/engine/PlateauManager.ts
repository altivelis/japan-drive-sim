import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins';
import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import { plateauCatalog, type PlateauBuildingDataset } from '../data/plateau/plateauCatalog';
import type { GeoBounds, GeoCoord } from '../types';
import type { GeoOrigin } from './GeoOrigin';

const RAD2DEG = 180 / Math.PI;

interface ActivePlateauTileset {
  dataset: PlateauBuildingDataset;
  renderer: TilesRenderer;
  loadedModels: number;
  visible: Map<object, GeoBounds>;
  lastUsedMs: number;
}

/**
 * Streams official MLIT Project PLATEAU 3D Tiles (LOD2 textured buildings) directly into Three.js,
 * aligned to the WGS84 ENU + Japan Geoid coordinate system of GeoOrigin.
 */
export class PlateauManager {
  public readonly rootGroup = new THREE.Group();
  private readonly draco = new DRACOLoader()
    .setWorkerLimit(2)
    .setDecoderPath(
      import.meta.env?.DEV
        ? '/node_modules/three/examples/jsm/libs/draco/gltf/'
        : (import.meta.env?.BASE_URL ?? './') + 'draco/',
    );
  private enabled = true;
  private errorTarget = 14;

  setLowQuality(low: boolean) {
    this.errorTarget = low ? 28 : 14;
    for (const item of this.activeSets.values()) item.renderer.errorTarget = this.errorTarget;
  }
  private activeSets = new Map<string, ActivePlateauTileset>();
  private lastProbeKey = '';
  private coverageDirty = false;
  private probeToken = 0;

  constructor(
    private readonly origin: GeoOrigin,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly webglRenderer: THREE.WebGLRenderer,
    private readonly onStatusChange?: (activeNames: string[], hasCoverage: boolean) => void,
    private readonly onCoverageChanged?: () => void,
  ) {}

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.probeToken++;
    this.rootGroup.visible = enabled;
    this.onCoverageChanged?.();
    this.emitStatus();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Returns true if `coord` lies inside an active, loaded PLATEAU municipality tileset,
   * allowing ChunkManager to smoothly hide procedural fallback buildings with zero overlap.
   */
  hasCoverageAt(coord: GeoCoord): boolean {
    if (!this.enabled) return false;
    for (const entry of this.activeSets.values()) {
      for (const b of entry.visible.values()) {
        if (coord.lat <= b.north && coord.lat >= b.south && coord.lng >= b.west && coord.lng <= b.east)
          return true;
      }
    }
    return false;
  }

  /**
   * Re-align all active PLATEAU ECEF tilesets whenever GeoOrigin moves or Floating Origin shifts.
   */
  syncOriginTransform(): void {
    const mat = this.origin.getEcefToLocalMatrix();
    for (const entry of this.activeSets.values()) {
      entry.renderer.group.matrixAutoUpdate = false;
      entry.renderer.group.matrix.copy(mat);
      entry.renderer.group.matrixWorldNeedsUpdate = true;
      entry.renderer.group.updateMatrixWorld(true);
    }
  }

  handleResize(): void {
    for (const entry of this.activeSets.values()) {
      entry.renderer.setResolutionFromRenderer(this.camera, this.webglRenderer);
    }
  }

  dispose() {
    this.clearAll();
    this.draco.dispose();
  }

  clearAll(): void {
    this.probeToken++;
    this.lastProbeKey = '';
    for (const entry of this.activeSets.values()) {
      this.disposeEntry(entry);
    }
    this.activeSets.clear();
    this.emitStatus();
    this.onCoverageChanged?.();
  }

  private disposeEntry(entry: ActivePlateauTileset): void {
    this.rootGroup.remove(entry.renderer.group);
    try {
      entry.renderer.dispose();
    } catch {
      // Ignore disposal quirks if tileset failed mid-load
    }
  }

  private emitStatus(): void {
    if (!this.enabled) {
      this.onStatusChange?.([], false);
      return;
    }
    const loadedNames: string[] = [];
    for (const entry of this.activeSets.values()) {
      if (entry.visible.size > 0) {
        loadedNames.push(entry.dataset.name);
      }
    }
    this.onStatusChange?.(loadedNames, loadedNames.length > 0);
  }

  /**
   * Check whether new PLATEAU municipality tilesets should be mounted around `carGeo`.
   */
  updateLocation(carGeo: GeoCoord, force = false): void {
    if (!this.enabled) return;
    const probeKey = `${Math.round(carGeo.lat / 0.005)}:${Math.round(carGeo.lng / 0.006)}`;
    if (!force && probeKey === this.lastProbeKey) return;
    this.lastProbeKey = probeKey;

    const token = ++this.probeToken;
    plateauCatalog.findDatasetsAround(carGeo).then((datasets) => {
      if (token !== this.probeToken || !this.enabled) return;

      const now = Date.now();
      const neededCodes = new Set(datasets.map((d) => d.muniCode));

      for (const ds of datasets) {
        const existing = this.activeSets.get(ds.muniCode);
        if (existing) {
          existing.lastUsedMs = now;
        } else {
          this.mountDataset(ds);
        }
      }

      // Evict faraway municipalities if more than 4 are loaded
      if (this.activeSets.size > 4) {
        const sorted = Array.from(this.activeSets.values()).sort((a, b) => a.lastUsedMs - b.lastUsedMs);
        for (const item of sorted) {
          if (this.activeSets.size <= 4) break;
          if (!neededCodes.has(item.dataset.muniCode)) {
            this.disposeEntry(item);
            this.activeSets.delete(item.dataset.muniCode);
            this.coverageDirty = true;
          }
        }
      }

      this.emitStatus();
    });
  }

  private mountDataset(dataset: PlateauBuildingDataset): void {
    const tiles = new TilesRenderer(dataset.url);
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: this.draco, autoDispose: false }));
    tiles.errorTarget = this.errorTarget;
    tiles.maxDepth = 16;
    tiles.setCamera(this.camera);
    tiles.setResolutionFromRenderer(this.camera, this.webglRenderer);

    const mat = this.origin.getEcefToLocalMatrix();
    tiles.group.matrixAutoUpdate = false;
    tiles.group.matrix.copy(mat);
    tiles.group.matrixWorldNeedsUpdate = true;
    tiles.group.updateMatrixWorld(true);

    const entry: ActivePlateauTileset = {
      dataset,
      renderer: tiles,
      loadedModels: 0,
      visible: new Map(),
      lastUsedMs: Date.now(),
    };

    tiles.addEventListener('load-tileset', () => {
      this.coverageDirty = true;
    });
    tiles.addEventListener('tile-visibility-change', ({ tile, visible }) => {
      const content = tile.content as { boundingVolume?: { region?: number[] } } | undefined;
      const reg =
        content?.boundingVolume?.region ?? (tile.boundingVolume as { region?: number[] }).region;
      if (!visible) entry.visible.delete(tile);
      else if (reg && reg.length >= 4) {
        entry.visible.set(tile, {
          west: reg[0] * RAD2DEG,
          south: reg[1] * RAD2DEG,
          east: reg[2] * RAD2DEG,
          north: reg[3] * RAD2DEG,
        });
      }
      this.coverageDirty = true;
    });
    tiles.addEventListener('dispose-model', ({ tile }) => {
      entry.visible.delete(tile);
      entry.loadedModels = Math.max(0, entry.loadedModels - 1);
      this.coverageDirty = true;
    });

    tiles.addEventListener('load-model', (ev: { scene: THREE.Object3D }) => {
      ev.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.receiveShadow = true;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              m.roughness = Math.max(0.65, m.roughness);
              m.metalness = Math.min(0.2, m.metalness);
            }
          }
        }
      });

      entry.loadedModels++;
      if (entry.loadedModels === 1 || entry.loadedModels === 2) {
        this.emitStatus();
        this.coverageDirty = true;
      }
    });

    this.activeSets.set(dataset.muniCode, entry);
    this.rootGroup.add(tiles.group);
  }

  /**
   * Per-frame LOD traversal & streaming update for active PLATEAU tilesets.
   */
  update(): void {
    if (!this.enabled || this.activeSets.size === 0) return;
    this.camera.updateMatrixWorld();
    for (const entry of this.activeSets.values()) {
      entry.renderer.update();
    }
    if (this.coverageDirty) {
      this.coverageDirty = false;
      this.emitStatus();
      this.onCoverageChanged?.();
    }
  }
}
