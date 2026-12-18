import { nodeKey } from '../data/vector/roadClip';
import * as THREE from 'three';
import { JAPAN_ROAD_DEFAULTS } from '../config/constants';
import { matchJapanBrand, type JapanBrandVisual } from '../config/japanBrands';
import { elevationService } from '../data/elevation/gsiElevation';
import type { GsiBuildingFootprint, GsiPlaceLabel } from '../data/vector/gsiBuildingLoader';
import type { LandmarkPoi, RoadClass, RoadSegment } from '../types';
import type { GeoOrigin } from './GeoOrigin';
import {
  createAokanSignTexture,
  createBrandSignTexture,
  createIntersectionPlateTexture,
  createPoiSignTexture,
  type RoadMaterialSet,
} from './ProceduralTextures';
import type { TerrainHeightSampler } from './TerrainBuilder';

export interface LocalRoadPolyline {
  id: string;
  nodes: [string, string];
  isRamp: boolean;
  name: string;
  roadClass: RoadClass;
  oneway: boolean;
  width: number;
  speedLimitKmh: number;
  layer: number;
  isBridge: boolean;
  isTunnel: boolean;
  points: Array<[number, number, number]>;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface BuildingCollider2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  topY: number;
  hidden?: boolean;
  polygon: Array<[number, number]>;
}

export interface TrafficSignalHandle {
  group: THREE.Group;
  redMat: THREE.MeshBasicMaterial;
  yellowMat: THREE.MeshBasicMaterial;
  greenMat: THREE.MeshBasicMaterial;
  phaseOffset: number;
}

export interface BuiltCityChunk {
  roadsGroup: THREE.Group;
  buildingsMesh: THREE.Mesh | null;
  landmarksGroup: THREE.Group;
  furnitureGroup: THREE.Group;
  signalHandles: TrafficSignalHandle[];
  localRoads: LocalRoadPolyline[];
  buildingColliders: BuildingCollider2D[];
}

interface RawMeshBuilder {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

function createRawMesh(): RawMeshBuilder {
  return { positions: [], normals: [], uvs: [], indices: [] };
}

function buildBufferGeometry(raw: RawMeshBuilder): THREE.BufferGeometry | null {
  if (raw.positions.length === 0 || raw.indices.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(raw.positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(raw.normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(raw.uvs, 2));
  geom.setIndex(raw.indices);
  return geom;
}

function resampleLocalPoints(
  rawPts: Array<[number, number, number]>,
  maxStep = 5,
): Array<[number, number, number]> {
  if (rawPts.length < 2) return rawPts;
  const out: Array<[number, number, number]> = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const a = rawPts[i - 1];
    const b = rawPts[i];
    const dist = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (dist < 0.3) continue;
    const steps = Math.max(1, Math.ceil(dist / maxStep));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

function smoothElevationsAboveFloor(
  pts: Array<[number, number, number]>,
  floorYs: Float32Array,
  passes = 2,
): void {
  if (pts.length < 3) return;
  const ys = pts.map((p) => p[1]);
  const tmp = new Float32Array(ys.length);
  for (let pass = 0; pass < passes; pass++) {
    tmp[0] = Math.max(ys[0], floorYs[0]);
    tmp[ys.length - 1] = Math.max(ys[ys.length - 1], floorYs[ys.length - 1]);
    for (let i = 1; i < ys.length - 1; i++) {
      const avg = ys[i - 1] * 0.25 + ys[i] * 0.5 + ys[i + 1] * 0.25;
      tmp[i] = Math.max(avg, floorYs[i]);
    }
    for (let i = 0; i < ys.length; i++) ys[i] = tmp[i];
  }
  for (let i = 0; i < pts.length; i++) pts[i][1] = ys[i];
}

function computePointTangent(pts: Array<[number, number, number]>, i: number): [number, number] {
  const curr = pts[i];
  let tx = 0;
  let tz = 0;
  if (i > 0) {
    const dx = curr[0] - pts[i - 1][0];
    const dz = curr[2] - pts[i - 1][2];
    const len = Math.hypot(dx, dz) || 1;
    tx += dx / len;
    tz += dz / len;
  }
  if (i < pts.length - 1) {
    const dx = pts[i + 1][0] - curr[0];
    const dz = pts[i + 1][2] - curr[2];
    const len = Math.hypot(dx, dz) || 1;
    tx += dx / len;
    tz += dz / len;
  }
  let tLen = Math.hypot(tx, tz);
  if (tLen < 0.05) {
    const refIdx = i < pts.length - 1 ? i + 1 : i - 1;
    const dx = i < pts.length - 1 ? pts[refIdx][0] - curr[0] : curr[0] - pts[refIdx][0];
    const dz = i < pts.length - 1 ? pts[refIdx][2] - curr[2] : curr[2] - pts[refIdx][2];
    tLen = Math.hypot(dx, dz) || 1;
    tx = dx;
    tz = dz;
  }
  return [tx / tLen, tz / tLen];
}

function addRoadRibbonWithSkirts(
  topTarget: RawMeshBuilder,
  skirtTarget: RawMeshBuilder,
  pts: Array<[number, number, number]>,
  width: number,
  yOffset: number,
): void {
  if (pts.length < 2) return;
  const halfW = width * 0.5;
  const baseIdx = topTarget.positions.length / 3;
  const leftSkirtBase = skirtTarget.positions.length / 3;
  let accumDist = 0;

  const leftEdgePts: Array<[number, number, number]> = [];
  const rightEdgePts: Array<[number, number, number]> = [];
  const rightNormals: Array<[number, number]> = [];

  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    if (i > 0) {
      accumDist += Math.hypot(curr[0] - pts[i - 1][0], curr[2] - pts[i - 1][2]);
    }
    const [tx, tz] = computePointTangent(pts, i);
    const rx = -tz;
    const rz = tx;

    const y = curr[1] + yOffset;
    const lx = curr[0] - rx * halfW;
    const lz = curr[2] - rz * halfW;
    const rrx = curr[0] + rx * halfW;
    const rrz = curr[2] + rz * halfW;
    const vCoord = accumDist / 14;

    topTarget.positions.push(lx, y, lz, rrx, y, rrz);
    topTarget.normals.push(0, 1, 0, 0, 1, 0);
    topTarget.uvs.push(0, vCoord, 1, vCoord);

    leftEdgePts.push([lx, y, lz]);
    rightEdgePts.push([rrx, y, rrz]);
    rightNormals.push([rx, rz]);
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const i0 = baseIdx + i * 2;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const i3 = i0 + 3;
    topTarget.indices.push(i0, i1, i2);
    topTarget.indices.push(i1, i3, i2);
  }

  const skirtDepth = 1.8;
  for (let i = 0; i < leftEdgePts.length; i++) {
    const [x, y, z] = leftEdgePts[i];
    const [rx, rz] = rightNormals[i];
    skirtTarget.positions.push(x, y, z, x - rx * 0.35, y - skirtDepth, z - rz * 0.35);
    skirtTarget.normals.push(-rx, 0.3, -rz, -rx, 0.3, -rz);
    skirtTarget.uvs.push(0, 1, 0, 0);
  }
  for (let i = 0; i < leftEdgePts.length - 1; i++) {
    const a = leftSkirtBase + i * 2;
    skirtTarget.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }

  const rightSkirtBase = skirtTarget.positions.length / 3;
  for (let i = 0; i < rightEdgePts.length; i++) {
    const [x, y, z] = rightEdgePts[i];
    const [rx, rz] = rightNormals[i];
    skirtTarget.positions.push(x, y, z, x + rx * 0.35, y - skirtDepth, z + rz * 0.35);
    skirtTarget.normals.push(rx, 0.3, rz, rx, 0.3, rz);
    skirtTarget.uvs.push(0, 1, 0, 0);
  }
  for (let i = 0; i < rightEdgePts.length - 1; i++) {
    const a = rightSkirtBase + i * 2;
    skirtTarget.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

/**
 * Add iconic Japanese white W-beam guardrails along road edges (leaving gaps near intersections).
 */
function addJapaneseGuardrails(
  railTarget: RawMeshBuilder,
  postPositions: Array<[number, number, number]>,
  pts: Array<[number, number, number]>,
  width: number,
  yOffset: number,
): void {
  if (pts.length < 5) return;
  const halfW = width * 0.5 + 0.32;
  // Trim 2 vertices (~10m) from both ends so guardrails stay clear of intersections
  const startIdx = 2;
  const endIdx = pts.length - 3;
  if (endIdx <= startIdx) return;

  for (const side of [-1, 1]) {
    const baseIdx = railTarget.positions.length / 3;
    let postAccum = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      const curr = pts[i];
      const [tx, tz] = computePointTangent(pts, i);
      const rx = -tz * side;
      const rz = tx * side;
      const x = curr[0] + rx * halfW;
      const z = curr[2] + rz * halfW;
      const yTop = curr[1] + yOffset + 0.78;
      const yBot = curr[1] + yOffset + 0.44;

      railTarget.positions.push(x, yTop, z, x, yBot, z);
      railTarget.normals.push(rx, 0.15, rz, rx, 0.15, rz);
      railTarget.uvs.push(0, 1, 0, 0);

      if (i > startIdx) {
        postAccum += Math.hypot(curr[0] - pts[i - 1][0], curr[2] - pts[i - 1][2]);
      }
      if ((i === startIdx || postAccum >= 4.5) && postPositions.length < 420) {
        postPositions.push([x, curr[1] + yOffset + 0.38, z]);
        postAccum = 0;
      }
    }

    const segCount = endIdx - startIdx;
    for (let i = 0; i < segCount; i++) {
      const a = baseIdx + i * 2;
      if (side > 0) railTarget.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      else railTarget.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
}

function addBridgeStructures(
  deckTarget: RawMeshBuilder,
  pts: Array<[number, number, number]>,
  width: number,
  yOffset: number,
): void {
  if (pts.length < 2) return;
  const halfW = width * 0.5 + 0.35;
  const deckThickness = 0.85;
  const railHeight = 0.9;

  for (const side of [-1, 1]) {
    const baseIdx = deckTarget.positions.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const [tx, tz] = computePointTangent(pts, i);
      const rx = -tz * side;
      const rz = tx * side;

      const x = curr[0] + rx * halfW;
      const z = curr[2] + rz * halfW;
      const yTop = curr[1] + yOffset + railHeight;
      const yBot = curr[1] + yOffset - deckThickness;

      deckTarget.positions.push(x, yTop, z, x, yBot, z);
      deckTarget.normals.push(rx, 0, rz, rx, 0, rz);
      deckTarget.uvs.push(0, 1, 0, 0);
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const a = baseIdx + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      if (side > 0) deckTarget.indices.push(a, b, c, b, d, c);
      else deckTarget.indices.push(a, c, b, b, c, d);
    }
  }
}

function addJunctionDisk(
  target: RawMeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): void {
  const segs = 12;
  const centerIdx = target.positions.length / 3;
  target.positions.push(cx, cy, cz);
  target.normals.push(0, 1, 0);
  target.uvs.push(0.5, 0.5);

  for (let s = 0; s <= segs; s++) {
    const ang = (s / segs) * Math.PI * 2;
    const x = cx + Math.cos(ang) * radius;
    const z = cz + Math.sin(ang) * radius;
    target.positions.push(x, cy, z);
    target.normals.push(0, 1, 0);
    target.uvs.push(0.5 + Math.cos(ang) * 0.5, 0.5 + Math.sin(ang) * 0.5);
  }
  for (let s = 1; s <= segs; s++) {
    target.indices.push(centerIdx, centerIdx + s + 1, centerIdx + s);
  }
}

function addCrosswalkQuad(
  target: RawMeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  width: number,
): void {
  const rx = -dirZ;
  const rz = dirX;
  const hw = width * 0.48;
  const hl = 2.4;
  const base = target.positions.length / 3;

  const flX = cx + dirX * hl - rx * hw;
  const flZ = cz + dirZ * hl - rz * hw;
  const frX = cx + dirX * hl + rx * hw;
  const frZ = cz + dirZ * hl + rz * hw;
  const blX = cx - dirX * hl - rx * hw;
  const blZ = cz - dirZ * hl - rz * hw;
  const brX = cx - dirX * hl + rx * hw;
  const brZ = cz - dirZ * hl + rz * hw;

  target.positions.push(blX, cy, blZ, brX, cy, brZ, flX, cy, flZ, frX, cy, frZ);
  target.normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
  target.uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
  target.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
}

const SHARED_POLE_MAT = new THREE.MeshStandardMaterial({
  color: 0x64748b,
  roughness: 0.55,
  metalness: 0.45,
});
const SHARED_CONCRETE_POLE_MAT = new THREE.MeshStandardMaterial({
  color: 0x9ca3af,
  roughness: 0.88,
  metalness: 0.05,
});
const SHARED_TRANSFORMER_MAT = new THREE.MeshStandardMaterial({
  color: 0x475569,
  roughness: 0.65,
  metalness: 0.3,
});
const SHARED_HOUSING_MAT = new THREE.MeshStandardMaterial({
  color: 0x1e293b,
  roughness: 0.7,
});

for (const mat of [
  SHARED_POLE_MAT,
  SHARED_CONCRETE_POLE_MAT,
  SHARED_TRANSFORMER_MAT,
  SHARED_HOUSING_MAT,
]) {
  mat.userData.shared = true;
}

function createTrafficSignalPost(
  x: number,
  y: number,
  z: number,
  yawRad: number,
  phaseOffset: number,
  intersectionLabel?: string,
): TrafficSignalHandle {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = yawRad;

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 5.4, 6), SHARED_POLE_MAT);
  pole.position.y = 2.7;
  group.add(pole);

  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 3.4, 6), SHARED_POLE_MAT);
  arm.rotation.z = Math.PI / 2;
  arm.position.set(1.6, 5.1, 0);
  group.add(arm);

  const box = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.46, 0.3), SHARED_HOUSING_MAT);
  box.position.set(2.3, 5.1, 0);
  group.add(box);

  // White horizontal Japanese intersection name signboard (交差点名看板)
  if (intersectionLabel) {
    const plateTex = createIntersectionPlateTexture(intersectionLabel);
    const plateMat = new THREE.MeshStandardMaterial({
      map: plateTex,
      roughness: 0.45,
      side: THREE.DoubleSide,
    });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.65, 0.42), plateMat);
    plate.position.set(2.3, 5.62, 0.12);
    group.add(plate);
  }

  const lensGeo = new THREE.CircleGeometry(0.14, 10);
  const greenMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
  const yellowMat = new THREE.MeshBasicMaterial({ color: 0x451a03 });
  const redMat = new THREE.MeshBasicMaterial({ color: 0x450a0a });

  const greenLens = new THREE.Mesh(lensGeo, greenMat);
  greenLens.position.set(1.88, 5.1, 0.16);
  const yellowLens = new THREE.Mesh(lensGeo, yellowMat);
  yellowLens.position.set(2.3, 5.1, 0.16);
  const redLens = new THREE.Mesh(lensGeo, redMat);
  redLens.position.set(2.72, 5.1, 0.16);

  group.add(greenLens, yellowLens, redLens);
  return { group, redMat, yellowMat, greenMat, phaseOffset };
}

function createAokanSignpost(
  x: number,
  y: number,
  z: number,
  yawRad: number,
  roadName: string,
  ref?: string,
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = yawRad;

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 5.8, 6), SHARED_POLE_MAT);
  pole.position.y = 2.9;
  g.add(pole);

  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 2.8, 6), SHARED_POLE_MAT);
  arm.rotation.z = Math.PI / 2;
  arm.position.set(1.3, 5.4, 0);
  g.add(arm);

  const tex = createAokanSignTexture(roadName, ref);
  const boardMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4, metalness: 0.1 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.3, 0.12), [
    SHARED_POLE_MAT,
    SHARED_POLE_MAT,
    SHARED_POLE_MAT,
    SHARED_POLE_MAT,
    boardMat,
    boardMat,
  ]);
  board.position.set(1.9, 5.4, 0);
  g.add(board);
  return g;
}

function createStopSignPost(
  x: number,
  y: number,
  z: number,
  yawRad: number,
  stopMat: THREE.MeshStandardMaterial,
): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = yawRad;

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 2.5, 6), SHARED_POLE_MAT);
  pole.position.y = 1.25;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.75), stopMat);
  plate.position.set(0, 2.25, 0.05);
  g.add(pole, plate);
  return g;
}

/**
 * Create a glowing 3D Japanese roadside brand pole sign (セブン-イレブン / ローソン / ENEOS etc.)
 * that stands visibly as a navigation memory anchor!
 */
function createBrandPoleSign(x: number, y: number, z: number, brand: JapanBrandVisual): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 6.2, 6), SHARED_POLE_MAT);
  pole.position.y = 3.1;
  g.add(pole);

  const tex = createBrandSignTexture(brand);
  const signMat = new THREE.MeshStandardMaterial({
    map: tex,
    emissive: new THREE.Color(brand.stripeHex),
    emissiveIntensity: 0.28,
    roughness: 0.35,
  });
  const sideMat = new THREE.MeshStandardMaterial({ color: brand.stripeHex, roughness: 0.5 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.15, 0.34), [
    sideMat,
    sideMat,
    sideMat,
    sideMat,
    signMat,
    signMat,
  ]);
  box.position.y = 6.2;
  g.add(box);
  return g;
}

const HOUSE_PALETTE = [
  new THREE.Color('#f1ece3'),
  new THREE.Color('#e8dfd2'),
  new THREE.Color('#e2e6eb'),
  new THREE.Color('#ede4d8'),
  new THREE.Color('#d9dfe6'),
];
const HOUSE_ROOF_PALETTE = [
  new THREE.Color('#3b4252'), // Japanese dark kawara slate
  new THREE.Color('#4c3d38'), // Warm brown roof
  new THREE.Color('#2d3748'),
  new THREE.Color('#5c463c'),
];
const CONCRETE_PALETTE = [
  new THREE.Color('#e5e9ef'),
  new THREE.Color('#dce2ea'),
  new THREE.Color('#e8e2d8'),
  new THREE.Color('#d4dde8'),
  new THREE.Color('#cfd8e3'),
];
const TOWER_PALETTE = [
  new THREE.Color('#c8d9eb'),
  new THREE.Color('#d2e0ee'),
  new THREE.Color('#b8cce0'),
];

/**
 * Push a single flat-shaded triangle ensuring upward normal (+Y) when `ensureUpward` is true.
 */
function pushStyledTriangle(
  positions: number[],
  normals: number[],
  uvs: number[],
  colors: number[],
  indices: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  color: THREE.Color,
  ensureUpward = true,
): void {
  const e1x = b[0] - a[0];
  const e1y = b[1] - a[1];
  const e1z = b[2] - a[2];
  const e2x = c[0] - a[0];
  const e2y = c[1] - a[1];
  const e2z = c[2] - a[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;

  let vB = b;
  let vC = c;
  if (ensureUpward && ny < 0) {
    vB = c;
    vC = b;
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = positions.length / 3;
  positions.push(a[0], a[1], a[2], vB[0], vB[1], vB[2], vC[0], vC[1], vC[2]);
  normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  uvs.push(0.02, 0.02, 0.02, 0.02, 0.02, 0.02);
  for (let k = 0; k < 3; k++) colors.push(color.r, color.g, color.b);
  indices.push(base, base + 1, base + 2);
}

interface BrandPoiLocal {
  x: number;
  z: number;
  brand: JapanBrandVisual;
}

export function buildMergedBuildings(
  buildings: GsiBuildingFootprint[],
  brandPois: BrandPoiLocal[],
  origin: GeoOrigin,
  anchorX: number,
  anchorZ: number,
  heights: number[],
) {
  const ranges: Array<{
    coord: GsiBuildingFootprint['centroid'];
    start: number;
    end: number;
    height: number;
    collider?: number;
  }> = [];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const colliders: BuildingCollider2D[] = [];

  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
    const outer = b.rings[0];
    if (!outer || outer.length < 3) continue;

    const [clx, , clz] = origin.geoToLocal(b.centroid, 0);
    const localCx = clx - anchorX;
    const localCz = clz - anchorZ;
    const groundElev = heights[bi];
    const start = indices.length;

    const baseY = groundElev + b.minHeight - 3.5;
    const topY = groundElev + Math.max(b.height, b.minHeight + 3.5);
    const wallH = topY - baseY;

    const pts: Array<[number, number]> = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < outer.length; i++) {
      const [lx, , lz] = origin.geoToLocal(outer[i], groundElev);
      const x = lx - anchorX;
      const z = lz - anchorZ;
      if (pts.length > 0) {
        const prev = pts[pts.length - 1];
        if (Math.hypot(x - prev[0], z - prev[1]) < 0.25) continue;
      }
      pts.push([x, z]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    if (
      pts.length > 2 &&
      Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.25
    ) {
      pts.pop();
    }
    if (pts.length < 3) continue;

    let area2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % pts.length];
      area2 += a[0] * c[1] - c[0] * a[1];
    }
    if (Math.abs(area2) < 6) continue;
    if (area2 < 0) pts.reverse();

    const isOpenOrElevatedStructure = b.ftCode === 3103 || b.ftCode === 3112 || b.minHeight >= 3.0;
    if (!isOpenOrElevatedStructure) {
      colliders.push({ minX, maxX, minZ, maxZ, topY, polygon: pts });
    }

    // Check if this building houses an iconic Japanese roadside brand (コンビニ・GS・大型店等)
    let matchedBrand: JapanBrandVisual | null = null;
    for (let pi = 0; pi < brandPois.length; pi++) {
      const bp = brandPois[pi];
      if (Math.hypot(bp.x - localCx, bp.z - localCz) < 18) {
        matchedBrand = bp.brand;
        break;
      }
    }

    const isTower = b.ftCode === 3111 || b.height >= 36;
    const isHouse = b.ftCode === 3101 && b.height < 11.2 && !matchedBrand;
    const tint = matchedBrand
      ? new THREE.Color(matchedBrand.wallHex)
      : isTower
        ? TOWER_PALETTE[bi % TOWER_PALETTE.length]
        : isHouse
          ? HOUSE_PALETTE[bi % HOUSE_PALETTE.length]
          : CONCRETE_PALETTE[bi % CONCRETE_PALETTE.length];
    const roofTint = matchedBrand
      ? new THREE.Color(matchedBrand.stripeHex)
      : isHouse
        ? HOUSE_ROOF_PALETTE[bi % HOUSE_ROOF_PALETTE.length]
        : tint.clone().multiplyScalar(0.72);

    // Walls (with bold colored fascia top band for convenience stores & gas stations!)
    const brandBandH = matchedBrand ? Math.min(1.6, wallH * 0.28) : 0;
    const mainWallTopY = topY - brandBandH;
    const brandStripeColor = matchedBrand ? new THREE.Color(matchedBrand.stripeHex) : null;

    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const edgeLen = Math.hypot(dx, dz);
      if (edgeLen < 0.2) continue;

      const nx = dz / edgeLen;
      const nz = -dx / edgeLen;

      const vBase = positions.length / 3;
      const uRepeat = edgeLen / (isHouse ? 8.5 : 11);
      const vRepeat = (mainWallTopY - baseY) / (isHouse ? 10 : 12.5);

      positions.push(
        p0[0],
        baseY,
        p0[1],
        p1[0],
        baseY,
        p1[1],
        p1[0],
        mainWallTopY,
        p1[1],
        p0[0],
        mainWallTopY,
        p0[1],
      );
      normals.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
      uvs.push(0, 0, uRepeat, 0, uRepeat, vRepeat, 0, vRepeat);
      for (let k = 0; k < 4; k++) colors.push(tint.r, tint.g, tint.b);
      indices.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);

      // Brand-colored rooftop fascia band around convenience stores / gas stations!
      if (brandStripeColor && brandBandH > 0.2) {
        const fBase = positions.length / 3;
        positions.push(
          p0[0],
          mainWallTopY,
          p0[1],
          p1[0],
          mainWallTopY,
          p1[1],
          p1[0],
          topY,
          p1[1],
          p0[0],
          topY,
          p0[1],
        );
        normals.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        uvs.push(0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02, 0.02);
        for (let k = 0; k < 4; k++) {
          colors.push(brandStripeColor.r, brandStripeColor.g, brandStripeColor.b);
        }
        indices.push(fBase, fBase + 2, fBase + 1, fBase, fBase + 3, fBase + 2);
      }
    }

    // Authentic Japanese Pitched Gable Roof (切妻屋根) for 4-corner low-rise wooden houses!
    if (isHouse && pts.length === 4) {
      const len01 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
      const len12 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
      const shortSpan = Math.min(len01, len12);
      const ridgeH = Math.min(2.4, Math.max(0.9, shortSpan * 0.26));
      const ridgeY = topY + ridgeH;

      // Orient ridge along the longer side of the house
      const p = len01 >= len12 ? pts : [pts[1], pts[2], pts[3], pts[0]];
      const c0: [number, number, number] = [p[0][0], topY, p[0][1]];
      const c1: [number, number, number] = [p[1][0], topY, p[1][1]];
      const c2: [number, number, number] = [p[2][0], topY, p[2][1]];
      const c3: [number, number, number] = [p[3][0], topY, p[3][1]];
      const rA: [number, number, number] = [
        (p[3][0] + p[0][0]) * 0.5,
        ridgeY,
        (p[3][1] + p[0][1]) * 0.5,
      ];
      const rB: [number, number, number] = [
        (p[1][0] + p[2][0]) * 0.5,
        ridgeY,
        (p[1][1] + p[2][1]) * 0.5,
      ];

      // Slope 1 (p0-p1-rB-rA)
      pushStyledTriangle(positions, normals, uvs, colors, indices, c0, c1, rB, roofTint, true);
      pushStyledTriangle(positions, normals, uvs, colors, indices, c0, rB, rA, roofTint, true);
      // Slope 2 (p2-p3-rA-rB)
      pushStyledTriangle(positions, normals, uvs, colors, indices, c2, c3, rA, roofTint, true);
      pushStyledTriangle(positions, normals, uvs, colors, indices, c2, rA, rB, roofTint, true);
      // Two triangular gable walls in matching wall tint
      pushStyledTriangle(positions, normals, uvs, colors, indices, c1, c2, rB, tint, false);
      pushStyledTriangle(positions, normals, uvs, colors, indices, c3, c0, rA, tint, false);
    } else {
      // Standard flat roof triangulation
      const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const roofBase = positions.length / 3;
      for (let i = 0; i < pts.length; i++) {
        positions.push(pts[i][0], topY, pts[i][1]);
        normals.push(0, 1, 0);
        uvs.push(0.02, 0.02);
        colors.push(roofTint.r, roofTint.g, roofTint.b);
      }
      for (let ti = 0; ti < tris.length; ti++) {
        const [a, bIdx, c] = tris[ti];
        indices.push(roofBase + a, roofBase + c, roofBase + bIdx);
      }
    }
    ranges.push({
      coord: b.centroid,
      height: b.height,
      start,
      end: indices.length,
      collider: isOpenOrElevatedStructure ? undefined : colliders.length - 1,
    });
  }

  return {
    position: new Float32Array(positions),
    normal: new Float32Array(normals),
    uv: new Float32Array(uvs),
    color: new Float32Array(colors),
    index: new Uint32Array(indices),
    colliders,
    ranges,
  };
}

export type BuildingData = ReturnType<typeof buildMergedBuildings>;

export function prepareRoads(
  roads: RoadSegment[],
  origin: GeoOrigin,
  anchorX: number,
  anchorZ: number,
  terrainSampler: TerrainHeightSampler,
) {
  const sampleTerrainAtLocal = (x: number, z: number) => terrainSampler.sampleTriangleHeight(x, z) ?? 0;
  return roads.map((seg) => {
    const rawPts: Array<[number, number, number]> = seg.points.map((pt) => {
      const [lx, , lz] = origin.geoToLocal(pt, 0);
      const cx = lx - anchorX;
      const cz = lz - anchorZ;
      return [cx, sampleTerrainAtLocal(cx, cz), cz];
    });

    const resampled = resampleLocalPoints(rawPts, 5);
    if (resampled.length < 2) return null;

    const halfW = seg.widthMeters * 0.5;
    const floorYs = new Float32Array(resampled.length);
    let maxSlope = 0;
    for (let i = 0; i < resampled.length; i++) {
      const [cx, , cz] = resampled[i];
      const [tx, tz] = computePointTangent(resampled, i);
      const rx = -tz;
      const rz = tx;
      const hCenter = sampleTerrainAtLocal(cx, cz);
      const hLeft = sampleTerrainAtLocal(cx - rx * halfW, cz - rz * halfW);
      const hRight = sampleTerrainAtLocal(cx + rx * halfW, cz + rz * halfW);
      const safeFloor = Math.max(hCenter, hLeft, hRight);
      resampled[i][1] = safeFloor;
      floorYs[i] = safeFloor;
      if (i > 0) {
        const horiz = Math.hypot(cx - resampled[i - 1][0], cz - resampled[i - 1][2]) || 1;
        const slope = Math.abs(safeFloor - resampled[i - 1][1]) / horiz;
        if (slope > maxSlope) maxSlope = slope;
      }
    }

    smoothElevationsAboveFloor(resampled, floorYs, 2);

    if (seg.layer || seg.isRamp) {
      const distances = [0];
      for (let i = 1; i < resampled.length; i++) {
        const a = resampled[i - 1],
          b = resampled[i];
        distances.push(distances[i - 1] + Math.hypot(b[0] - a[0], b[2] - a[2]));
      }
      const span = distances.at(-1)!;
      const total = (seg.startOffset ?? 0) + span + (seg.endOffset ?? 0);
      const from = seg.fromLayer ?? seg.layer,
        to = seg.toLayer ?? seg.layer;
      const height = (layer: number) => layer * (layer < 0 ? 6 : 4.8);
      for (let i = 0; i < resampled.length; i++) {
        const d = distances[i] + (seg.startOffset ?? 0);
        const grade = Math.min(total / 2, Math.max(40, Math.abs(height(seg.layer)) * 12));
        const offset =
          seg.isRamp && from !== to
            ? THREE.MathUtils.lerp(height(from), height(to), d / total)
            : height(seg.layer) +
              (height(from) - height(seg.layer)) * Math.max(0, 1 - d / grade) +
              (height(to) - height(seg.layer)) * Math.max(0, 1 - (total - d) / grade);
        // Approximate a tunnel's grade from its two ends, not every hill above it.
        if (seg.isTunnel)
          resampled[i][1] = THREE.MathUtils.lerp(floorYs[0], floorYs.at(-1)!, distances[i] / span);
        resampled[i][1] += offset;
      }
    }

    return { resampled, maxSlope, halfW };
  });
}

export function buildCityChunk(
  roads: RoadSegment[],
  buildings: BuildingData,
  pois: LandmarkPoi[],
  gsiLabels: GsiPlaceLabel[],
  origin: GeoOrigin,
  anchorX: number,
  anchorZ: number,
  terrainSampler: TerrainHeightSampler,
  materials: RoadMaterialSet,
  profiles = prepareRoads(roads, origin, anchorX, anchorZ, terrainSampler),
): BuiltCityChunk {
  const roadsGroup = new THREE.Group();
  const landmarksGroup = new THREE.Group();
  const furnitureGroup = new THREE.Group();
  const signalHandles: TrafficSignalHandle[] = [];
  const localRoads: LocalRoadPolyline[] = [];

  const buckets: Record<RoadClass, RawMeshBuilder> = {
    motorway: createRawMesh(),
    trunk: createRawMesh(),
    primary: createRawMesh(),
    secondary: createRawMesh(),
    tertiary: createRawMesh(),
    minor: createRawMesh(),
    service: createRawMesh(),
  };
  const junctionRaw = createRawMesh();
  const crosswalkRaw = createRawMesh();
  const roadSkirtRaw = createRawMesh();
  const guardrailRaw = createRawMesh();
  const bridgeRaw = createRawMesh();

  const junctionMap = new Map<
    string,
    {
      x: number;
      y: number;
      z: number;
      count: number;
      maxWidth: number;
      hasMajor: boolean;
      hasMinor: boolean;
      dirX: number;
      dirZ: number;
      roadName: string;
      roadRef?: string;
    }
  >();

  const treePositions: Array<[number, number, number]> = [];
  const lampPositions: Array<[number, number, number, number]> = [];
  const utilityPolePositions: Array<[number, number, number, number]> = [];
  const guardrailPostPositions: Array<[number, number, number]> = [];

  const sampleTerrainAtLocal = (lx: number, lz: number): number => {
    const triH = terrainSampler.sampleTriangleHeight(lx, lz);
    if (triH !== null) return triH;
    const geo = origin.localToGeo(lx + anchorX, 0, lz + anchorZ);
    return elevationService.sampleElevation(geo.lat, geo.lng);
  };

  // Convert GSI Japanese place labels into chunk-local XZ for intersection nameplates
  const localLabels = gsiLabels.map((l) => {
    const [lx, , lz] = origin.geoToLocal(l.coord, 0);
    return { text: l.text, annoCtg: l.annoCtg, x: lx - anchorX, z: lz - anchorZ };
  });

  // Extract roadside Japanese brand POIs
  const brandPoisLocal: BrandPoiLocal[] = [];
  for (const poi of pois) {
    const brand = matchJapanBrand(poi.name);
    if (!brand) continue;
    const [lx, , lz] = origin.geoToLocal(poi.coord, 0);
    brandPoisLocal.push({ x: lx - anchorX, z: lz - anchorZ, brand });
  }

  for (const [ri, seg] of roads.entries()) {
    if (seg.points.length < 2) continue;

    const profile = profiles[ri];
    if (!profile) continue;
    const { resampled, maxSlope, halfW } = profile;
    const defaults = JAPAN_ROAD_DEFAULTS[seg.roadClass];
    const yOffset = 0.26 + defaults.priority * 0.025;

    addRoadRibbonWithSkirts(buckets[seg.roadClass], roadSkirtRaw, resampled, seg.widthMeters, yOffset);
    if (seg.isTunnel) {
      // Three-sided lining, open at both ends.
      const start = roadSkirtRaw.positions.length / 3;
      for (let i = 0; i < resampled.length; i++) {
        const [x, y, z] = resampled[i],
          [tx, tz] = computePointTangent(resampled, i);
        for (const [w, h] of [
          [-halfW, 0],
          [-halfW, 4.8],
          [halfW, 4.8],
          [halfW, 0],
        ]) {
          roadSkirtRaw.positions.push(x - tz * w, y + yOffset + h, z + tx * w);
          roadSkirtRaw.normals.push(tz * Math.sign(w), -h / 5, -tx * Math.sign(w));
          roadSkirtRaw.uvs.push(0, 0);
        }
        if (i)
          for (let j = 0; j < 3; j++) {
            const a = start + (i - 1) * 4 + j;
            roadSkirtRaw.indices.push(a, a + 1, a + 4, a + 1, a + 5, a + 4);
          }
      }
    } else if (seg.layer > 0 || seg.isBridge) {
      addBridgeStructures(bridgeRaw, resampled, seg.widthMeters, yOffset);
    } else if (
      !seg.isTunnel &&
      (seg.roadClass === 'motorway' ||
        seg.roadClass === 'trunk' ||
        seg.roadClass === 'primary' ||
        (maxSlope > 0.045 && (seg.roadClass === 'secondary' || seg.roadClass === 'tertiary')))
    ) {
      // Authentic Japanese white guardrails on highways, national routes, and mountain passes (箱根 etc.)!
      addJapaneseGuardrails(guardrailRaw, guardrailPostPositions, resampled, seg.widthMeters, yOffset);
    }

    // Collect streetlights & street trees on arterial avenues
    if (
      seg.layer === 0 &&
      !seg.isBridge &&
      !seg.isTunnel &&
      (seg.roadClass === 'trunk' || seg.roadClass === 'primary' || seg.roadClass === 'secondary')
    ) {
      let distAccum = 0;
      let nextLampDist = 18;
      let nextTreeDist = 9;
      for (let i = 1; i < resampled.length; i++) {
        const a = resampled[i - 1];
        const b = resampled[i];
        distAccum += Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (distAccum >= nextLampDist && lampPositions.length < 85) {
          const [tx, tz] = computePointTangent(resampled, i);
          const rx = -tz;
          const rz = tx;
          const sideOffset = halfW + 1.3;
          lampPositions.push([
            b[0] - rx * sideOffset,
            b[1] + yOffset - 0.1,
            b[2] - rz * sideOffset,
            Math.atan2(tx, tz),
          ]);
          nextLampDist += 42;
        }
        if (distAccum >= nextTreeDist && treePositions.length < 110) {
          const [tx, tz] = computePointTangent(resampled, i);
          const rx = -tz;
          const rz = tx;
          const sideOffset = halfW + 2.2;
          const side = treePositions.length % 2 === 0 ? -1 : 1;
          const px = b[0] + rx * sideOffset * side;
          const pz = b[2] + rz * sideOffset * side;
          treePositions.push([px, sampleTerrainAtLocal(px, pz), pz]);
          nextTreeDist += 26;
        }
      }
    }

    // Collect iconic Japanese concrete utility poles (電柱) on secondary / tertiary / residential streets
    if (
      seg.layer === 0 &&
      !seg.isBridge &&
      !seg.isTunnel &&
      (seg.roadClass === 'secondary' || seg.roadClass === 'tertiary' || seg.roadClass === 'minor')
    ) {
      let distAccum = 0;
      let nextPoleDist = 16;
      for (let i = 1; i < resampled.length; i++) {
        const a = resampled[i - 1];
        const b = resampled[i];
        distAccum += Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (distAccum >= nextPoleDist && utilityPolePositions.length < 95) {
          const [tx, tz] = computePointTangent(resampled, i);
          const rx = -tz;
          const rz = tx;
          const sideOffset = halfW + 1.15;
          const px = b[0] + rx * sideOffset;
          const pz = b[2] + rz * sideOffset;
          utilityPolePositions.push([px, sampleTerrainAtLocal(px, pz), pz, Math.atan2(tx, tz)]);
          nextPoleDist += 36;
        }
      }
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of resampled) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }

    localRoads.push({
      id: seg.id,
      nodes: [nodeKey(seg.points[0]), nodeKey(seg.points.at(-1)!)],
      isRamp: seg.isRamp,
      name: seg.name || (seg.ref ? `国道${seg.ref}号` : ''),
      roadClass: seg.roadClass,
      oneway: seg.oneway,
      width: seg.widthMeters,
      speedLimitKmh: seg.maxSpeedKmh,
      layer: seg.layer,
      isBridge: seg.isBridge,
      isTunnel: seg.isTunnel,
      points: resampled.map((p) => [p[0], p[1] + yOffset, p[2]]),
      minX,
      maxX,
      minZ,
      maxZ,
    });

    if (seg.layer === 0 && seg.roadClass !== 'service' && seg.roadClass !== 'motorway') {
      const isMajor =
        seg.roadClass === 'trunk' || seg.roadClass === 'primary' || seg.roadClass === 'secondary';
      const isMinor = seg.roadClass === 'minor' || seg.roadClass === 'tertiary';
      const endpoints = [
        { pt: resampled[0], next: resampled[1] },
        { pt: resampled[resampled.length - 1], next: resampled[resampled.length - 2] },
      ];
      for (const ep of endpoints) {
        const gx = Math.round(ep.pt[0] / 5);
        const gz = Math.round(ep.pt[2] / 5);
        const jKey = `${gx}:${gz}`;
        const dx = ep.next[0] - ep.pt[0];
        const dz = ep.next[2] - ep.pt[2];
        const len = Math.hypot(dx, dz) || 1;
        const dirX = dx / len;
        const dirZ = dz / len;
        const entry = junctionMap.get(jKey);
        if (entry) {
          entry.count++;
          entry.y = Math.max(entry.y, ep.pt[1] + yOffset + 0.02);
          entry.maxWidth = Math.max(entry.maxWidth, seg.widthMeters);
          entry.hasMajor = entry.hasMajor || isMajor;
          entry.hasMinor = entry.hasMinor || isMinor;
          if (!entry.roadName && seg.name) entry.roadName = seg.name;
          if (!entry.roadRef && seg.ref) entry.roadRef = seg.ref;
        } else {
          junctionMap.set(jKey, {
            x: ep.pt[0],
            y: ep.pt[1] + yOffset + 0.02,
            z: ep.pt[2],
            count: 1,
            maxWidth: seg.widthMeters,
            hasMajor: isMajor,
            hasMinor: isMinor,
            dirX,
            dirZ,
            roadName: seg.name ?? '',
            roadRef: seg.ref,
          });
        }
      }
    }
  }

  let signalCount = 0;
  let aokanCount = 0;
  let stopSignCount = 0;
  const placedSignalCoords: Array<[number, number]> = [];

  for (const j of junctionMap.values()) {
    if (j.count >= 3) {
      addJunctionDisk(junctionRaw, j.x, j.y, j.z, j.maxWidth * 0.68);

      if (j.hasMajor && signalCount < 16) {
        const tooClose = placedSignalCoords.some(([sx, sz]) => Math.hypot(sx - j.x, sz - j.z) < 68);
        if (!tooClose) {
          placedSignalCoords.push([j.x, j.z]);

          const cwDist = j.maxWidth * 0.65 + 2.4;
          addCrosswalkQuad(
            crosswalkRaw,
            j.x + j.dirX * cwDist,
            j.y + 0.03,
            j.z + j.dirZ * cwDist,
            j.dirX,
            j.dirZ,
            j.maxWidth,
          );

          // Resolve nearest GSI Japanese neighborhood/intersection name for the signal plate
          let bestLabel = j.roadName || (j.roadRef ? `国道${j.roadRef}号` : '');
          let bestLabelDist = 75;
          for (const lbl of localLabels) {
            const d = Math.hypot(lbl.x - j.x, lbl.z - j.z);
            if (d < bestLabelDist) {
              bestLabelDist = d;
              bestLabel = lbl.text;
            }
          }

          const leftOffset = j.maxWidth * 0.5 + 1.8;
          const yaw = Math.atan2(j.dirX, j.dirZ);
          const px = j.x - j.dirZ * leftOffset;
          const pz = j.z + j.dirX * leftOffset;
          const handle = createTrafficSignalPost(
            px,
            j.y - 0.15,
            pz,
            yaw,
            (signalCount * 11) % 34,
            bestLabel || undefined,
          );
          furnitureGroup.add(handle.group);
          signalHandles.push(handle);
          signalCount++;

          if (aokanCount < 6 && (j.roadName || j.roadRef)) {
            const ax = j.x + j.dirX * 32 - j.dirZ * (j.maxWidth * 0.5 + 1.7);
            const az = j.z + j.dirZ * 32 + j.dirX * (j.maxWidth * 0.5 + 1.7);
            const ay = sampleTerrainAtLocal(ax, az);
            furnitureGroup.add(
              createAokanSignpost(
                ax,
                Math.max(ay, j.y - 0.5),
                az,
                yaw,
                j.roadName || `国道${j.roadRef}号`,
                j.roadRef,
              ),
            );
            aokanCount++;
          }
        }
      } else if (j.hasMinor && stopSignCount < 18) {
        const sx = j.x + j.dirX * 4.5 - j.dirZ * (j.maxWidth * 0.5 + 1.1);
        const sz = j.z + j.dirZ * 4.5 + j.dirX * (j.maxWidth * 0.5 + 1.1);
        const yaw = Math.atan2(j.dirX, j.dirZ);
        furnitureGroup.add(createStopSignPost(sx, j.y - 0.2, sz, yaw, materials.stopSign));
        stopSignCount++;
      }
    }
  }

  for (const cls of Object.keys(buckets) as RoadClass[]) {
    const geom = buildBufferGeometry(buckets[cls]);
    if (geom) {
      const mesh = new THREE.Mesh(geom, materials[cls]);
      mesh.receiveShadow = true;
      roadsGroup.add(mesh);
    }
  }

  const skirtGeom = buildBufferGeometry(roadSkirtRaw);
  if (skirtGeom) roadsGroup.add(new THREE.Mesh(skirtGeom, materials.roadSkirt));

  const junctionGeom = buildBufferGeometry(junctionRaw);
  if (junctionGeom) roadsGroup.add(new THREE.Mesh(junctionGeom, materials.junction));

  const crosswalkGeom = buildBufferGeometry(crosswalkRaw);
  if (crosswalkGeom) roadsGroup.add(new THREE.Mesh(crosswalkGeom, materials.crosswalk));

  const guardrailGeom = buildBufferGeometry(guardrailRaw);
  if (guardrailGeom) roadsGroup.add(new THREE.Mesh(guardrailGeom, materials.guardrail));

  const bridgeGeom = buildBufferGeometry(bridgeRaw);
  if (bridgeGeom) roadsGroup.add(new THREE.Mesh(bridgeGeom, materials.bridgeDeck));

  // Instanced guardrail steel posts
  if (guardrailPostPositions.length > 0) {
    const postGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.82, 5);
    const posts = new THREE.InstancedMesh(postGeo, SHARED_POLE_MAT, guardrailPostPositions.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < guardrailPostPositions.length; i++) {
      const [px, py, pz] = guardrailPostPositions[i];
      dummy.position.set(px, py, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);
    }
    posts.instanceMatrix.needsUpdate = true;
    furnitureGroup.add(posts);
  }

  // Instanced Street Trees
  if (treePositions.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.14, 0.2, 2.2, 5);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.95 });
    const crownGeo = new THREE.DodecahedronGeometry(1.55, 0);
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x2f6b3e, roughness: 0.88 });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treePositions.length);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < treePositions.length; i++) {
      const [tx, ty, tz] = treePositions[i];
      const scale = 0.85 + ((i * 37) % 10) * 0.04;
      dummy.position.set(tx, ty + 1.1 * scale, tz);
      dummy.scale.set(scale, scale, scale);
      dummy.rotation.set(0, i * 1.1, 0);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      dummy.position.set(tx, ty + 3.0 * scale, tz);
      dummy.scale.set(scale, scale * 1.15, scale);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
    }
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    furnitureGroup.add(trunks, crowns);
  }

  // Instanced Streetlights
  if (lampPositions.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.11, 6.4, 6);
    const bulbGeo = new THREE.BoxGeometry(0.65, 0.16, 0.28);
    const poles = new THREE.InstancedMesh(poleGeo, SHARED_POLE_MAT, lampPositions.length);
    const bulbs = new THREE.InstancedMesh(bulbGeo, materials.streetLampBulb, lampPositions.length);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < lampPositions.length; i++) {
      const [lx, ly, lz, yaw] = lampPositions[i];
      dummy.position.set(lx, ly + 3.2, lz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);

      const ox = Math.cos(yaw) * 0.85;
      const oz = -Math.sin(yaw) * 0.85;
      dummy.position.set(lx + ox, ly + 6.35, lz + oz);
      dummy.updateMatrix();
      bulbs.setMatrixAt(i, dummy.matrix);
    }
    poles.instanceMatrix.needsUpdate = true;
    bulbs.instanceMatrix.needsUpdate = true;
    furnitureGroup.add(poles, bulbs);
  }

  // Instanced Japanese Concrete Utility Poles (電柱 + crossarms + pole transformers!)
  if (utilityPolePositions.length > 0) {
    const uPoleGeo = new THREE.CylinderGeometry(0.11, 0.17, 8.2, 6);
    const armGeo = new THREE.BoxGeometry(1.75, 0.09, 0.09);
    const transGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.85, 8);

    const uPoles = new THREE.InstancedMesh(
      uPoleGeo,
      SHARED_CONCRETE_POLE_MAT,
      utilityPolePositions.length,
    );
    const uArms = new THREE.InstancedMesh(armGeo, SHARED_POLE_MAT, utilityPolePositions.length * 2);
    const transformerCount = Math.ceil(utilityPolePositions.length / 3);
    const uTrans = new THREE.InstancedMesh(transGeo, SHARED_TRANSFORMER_MAT, transformerCount);

    const dummy = new THREE.Object3D();
    let transIdx = 0;
    for (let i = 0; i < utilityPolePositions.length; i++) {
      const [ux, uy, uz, yaw] = utilityPolePositions[i];
      dummy.position.set(ux, uy + 4.1, uz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      uPoles.setMatrixAt(i, dummy.matrix);

      // Upper & lower steel crossarms
      dummy.position.set(ux, uy + 7.65, uz);
      dummy.updateMatrix();
      uArms.setMatrixAt(i * 2, dummy.matrix);

      dummy.position.set(ux, uy + 6.95, uz);
      dummy.updateMatrix();
      uArms.setMatrixAt(i * 2 + 1, dummy.matrix);

      // Cylindrical pole-mounted transformer on every 3rd pole
      if (i % 3 === 0 && transIdx < transformerCount) {
        dummy.position.set(ux + Math.cos(yaw) * 0.34, uy + 6.1, uz - Math.sin(yaw) * 0.34);
        dummy.updateMatrix();
        uTrans.setMatrixAt(transIdx++, dummy.matrix);
      }
    }
    uPoles.instanceMatrix.needsUpdate = true;
    uArms.instanceMatrix.needsUpdate = true;
    uTrans.instanceMatrix.needsUpdate = true;
    furnitureGroup.add(uPoles, uArms, uTrans);
  }

  // Place 3D Japanese roadside brand pole signs (セブン-イレブン / ローソン / ENEOS etc.)
  const maxBrandSigns = 14;
  for (let bi = 0; bi < Math.min(maxBrandSigns, brandPoisLocal.length); bi++) {
    const bp = brandPoisLocal[bi];
    const groundY = sampleTerrainAtLocal(bp.x, bp.z);
    furnitureGroup.add(createBrandPoleSign(bp.x, groundY, bp.z, bp.brand));
  }

  // Build dense merged buildings (GSI Z16 + OSM heights + brand colors + Japanese gable roofs!)
  const { colliders: buildingColliders, index } = buildings;
  let buildingsMesh: THREE.Mesh | null = null;
  if (index.length) {
    const geom = new THREE.BufferGeometry();
    for (const key of ['position', 'normal', 'uv', 'color'] as const) {
      geom.setAttribute(key, new THREE.BufferAttribute(buildings[key], key === 'uv' ? 2 : 3));
    }
    geom.setIndex(new THREE.BufferAttribute(index.slice(), 1));
    buildingsMesh = new THREE.Mesh(geom, materials.building);
    buildingsMesh.receiveShadow = true;
  }

  // Build Landmark POI sprites
  const maxPois = 28;
  const prioritizedPois = [...pois]
    .sort((a, b) => {
      const rank = (c: LandmarkPoi['category']) =>
        c === 'station' ? 0 : c === 'fuel' ? 1 : c === 'convenience' ? 2 : c === 'department' ? 3 : 4;
      return rank(a.category) - rank(b.category);
    })
    .slice(0, maxPois);

  for (const poi of prioritizedPois) {
    const [lx, , lz] = origin.geoToLocal(poi.coord, 0);
    const px = lx - anchorX;
    const pz = lz - anchorZ;
    const groundElev = sampleTerrainAtLocal(px, pz);
    const tex = createPoiSignTexture(poi.name, poi.category);
    const spriteMat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: true,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    const hOffset = poi.category === 'station' ? 26 : 16;
    sprite.position.set(px, groundElev + hOffset, pz);
    sprite.scale.set(poi.category === 'station' ? 22 : 15, poi.category === 'station' ? 5.5 : 3.8, 1);
    landmarksGroup.add(sprite);
  }

  return {
    roadsGroup,
    buildingsMesh,
    landmarksGroup,
    furnitureGroup,
    signalHandles,
    localRoads,
    buildingColliders,
  };
}
