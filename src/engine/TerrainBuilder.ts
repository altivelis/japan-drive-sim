import * as THREE from 'three';
import { GSI_TILE_URLS } from '../config/constants';
import { elevationService } from '../data/elevation/gsiElevation';
import { tileRequestQueue } from '../data/requestQueue';
import type { GroundMapStyle } from '../types';
import { tileToLatLng } from '../utils/geo';
import type { GeoOrigin } from './GeoOrigin';

const GRID_SEGMENTS = 64; // 65x65 vertices per ~1km Z15 tile (~15.5m mesh resolution!)

export interface TerrainHeightSampler {
  /**
   * Returns the EXACT height of the rendered terrain triangle at chunk-local (x, z),
   * or null if outside this chunk's bounds.
   */
  sampleTriangleHeight(localX: number, localZ: number): number | null;
}

export interface BuiltTerrainChunk {
  mesh: THREE.Mesh;
  sampler: TerrainHeightSampler;
  grid: TerrainGrid;
}

async function loadImage(url: string): Promise<ImageBitmap | null> {
  return tileRequestQueue.run(async () => {
    try {
      const res = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const blob = await res.blob();
      return await createImageBitmap(blob);
    } catch {
      return null;
    }
  });
}

/**
 * Composite the 2x2 Z16 GSI ground imagery tiles for a single Z15 terrain chunk.
 */
export async function fetchGroundTileTexture(
  x15: number,
  y15: number,
  style: GroundMapStyle,
  maxAnisotropy: number,
): Promise<THREE.CanvasTexture | null> {
  const tpl = GSI_TILE_URLS[style];
  const x16Base = x15 * 2;
  const y16Base = y15 * 2;

  const jobs = [
    { dx: 0, dy: 0, x: x16Base, y: y16Base },
    { dx: 1, dy: 0, x: x16Base + 1, y: y16Base },
    { dx: 0, dy: 1, x: x16Base, y: y16Base + 1 },
    { dx: 1, dy: 1, x: x16Base + 1, y: y16Base + 1 },
  ];

  const bitmaps = await Promise.all(
    jobs.map((j) =>
      loadImage(tpl.replace('{z}', '16').replace('{x}', String(j.x)).replace('{y}', String(j.y))),
    ),
  );

  if (bitmaps.every((b) => b === null)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = style === 'photo' ? '#3d4f3d' : '#d6dbe0';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < jobs.length; i++) {
    const bmp = bitmaps[i];
    if (bmp) {
      ctx.drawImage(bmp, jobs[i].dx * 256, jobs[i].dy * 256, 256, 256);
      bmp.close();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Build a high-resolution (64x64) seamless Z15 terrain mesh positioned in chunk-local space,
 * using exact Web Mercator coordinates so aerial imagery aligns to the centimeter with roads/buildings.
 * Also returns an exact barycentric triangle height sampler so roads NEVER get buried by slopes!
 */
export function buildTerrainMesh(
  x15: number,
  y15: number,
  origin: GeoOrigin,
  chunkAnchorX: number,
  chunkAnchorZ: number,
): BuiltTerrainChunk {
  const cols = GRID_SEGMENTS + 1;
  const rows = GRID_SEGMENTS + 1;
  const vertCount = cols * rows;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const heights = new Float32Array(vertCount);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  let vi = 0;
  let ui = 0;
  let hi = 0;
  for (let r = 0; r < rows; r++) {
    const ty = r / GRID_SEGMENTS; // 0 = north, 1 = south
    for (let c = 0; c < cols; c++) {
      const tx = c / GRID_SEGMENTS; // 0 = west, 1 = east
      const geo = tileToLatLng(x15 + tx, y15 + ty, 15);
      const elev = elevationService.sampleTileNormalized(x15, y15, tx, ty);
      const [lx, , lz] = origin.geoToLocal(geo, elev);

      const rx = lx - chunkAnchorX;
      const rz = lz - chunkAnchorZ;

      positions[vi++] = rx;
      positions[vi++] = elev;
      positions[vi++] = rz;
      heights[hi++] = elev;

      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (rz < minZ) minZ = rz;
      if (rz > maxZ) maxZ = rz;

      uvs[ui++] = tx;
      uvs[ui++] = 1 - ty;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < GRID_SEGMENTS; r++) {
    for (let c = 0; c < GRID_SEGMENTS; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      // Split along diagonal (d -> b): triangle 1 = (a, d, b), triangle 2 = (b, d, e)
      indices.push(a, d, b);
      indices.push(b, d, e);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  // Push terrain depth slightly back so roads & crosswalks sit crisply on top with zero Z-fighting
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: 3,
    polygonOffsetUnits: 3,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.receiveShadow = true;
  mesh.name = `terrain-${x15}-${y15}`;

  const grid = { minX, maxX, minZ, maxZ, heights };
  const sampler = terrainSampler(grid);
  return { mesh, sampler, grid };
}

export interface TerrainGrid {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  heights: Float32Array;
}
export function terrainSampler({ minX, maxX, minZ, maxZ, heights }: TerrainGrid): TerrainHeightSampler {
  const cols = GRID_SEGMENTS + 1;
  const spanX = Math.max(1e-3, maxX - minX);
  const spanZ = Math.max(1e-3, maxZ - minZ);

  const sampler: TerrainHeightSampler = {
    sampleTriangleHeight(localX: number, localZ: number): number | null {
      const fx = ((localX - minX) / spanX) * GRID_SEGMENTS;
      const fz = ((localZ - minZ) / spanZ) * GRID_SEGMENTS;
      if (fx < -0.5 || fx > GRID_SEGMENTS + 0.5 || fz < -0.5 || fz > GRID_SEGMENTS + 0.5) {
        return null;
      }
      const c = Math.max(0, Math.min(GRID_SEGMENTS - 1, Math.floor(fx)));
      const r = Math.max(0, Math.min(GRID_SEGMENTS - 1, Math.floor(fz)));
      const u = Math.max(0, Math.min(1, fx - c));
      const v = Math.max(0, Math.min(1, fz - r));

      const hA = heights[r * cols + c]; // (0, 0)
      const hB = heights[r * cols + c + 1]; // (1, 0)
      const hD = heights[(r + 1) * cols + c]; // (0, 1)
      const hE = heights[(r + 1) * cols + c + 1]; // (1, 1)

      // Exact match to our triangle diagonal split (d -> b): u + v <= 1 is triangle (A, D, B)
      if (u + v <= 1) {
        return hA + (hB - hA) * u + (hD - hA) * v;
      }
      // Triangle (B, D, E)
      return hE + (hD - hE) * (1 - u) + (hB - hE) * (1 - v);
    },
  };

  return sampler;
}
