import * as THREE from 'three';
import type { JapanBrandVisual } from '../config/japanBrands';
import type { PoiCategory, RoadClass } from '../types';

export interface RoadMaterialSet {
  motorway: THREE.MeshStandardMaterial;
  trunk: THREE.MeshStandardMaterial;
  primary: THREE.MeshStandardMaterial;
  secondary: THREE.MeshStandardMaterial;
  tertiary: THREE.MeshStandardMaterial;
  minor: THREE.MeshStandardMaterial;
  service: THREE.MeshStandardMaterial;
  junction: THREE.MeshStandardMaterial;
  crosswalk: THREE.MeshStandardMaterial;
  roadSkirt: THREE.MeshStandardMaterial;
  guardrail: THREE.MeshStandardMaterial;
  bridgeDeck: THREE.MeshStandardMaterial;
  building: THREE.MeshStandardMaterial;
  stopSign: THREE.MeshStandardMaterial;
  streetLampBulb: THREE.MeshBasicMaterial;
}

function drawAsphaltNoise(ctx: CanvasRenderingContext2D, w: number, h: number, baseHex: string) {
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const shade = Math.random() > 0.5 ? 255 : 0;
    const alpha = Math.random() * 0.045;
    ctx.fillStyle = `rgba(${shade},${shade},${shade},${alpha})`;
    ctx.fillRect(x, y, 2, 2);
  }
}

function createRoadTexture(
  kind: RoadClass | 'junction',
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const baseColor =
    kind === 'motorway'
      ? '#2b3038'
      : kind === 'trunk' || kind === 'primary'
        ? '#2f343c'
        : kind === 'minor' || kind === 'service'
          ? '#3b4048'
          : '#333840';

  drawAsphaltNoise(ctx, w, h, baseColor);

  if (kind !== 'junction') {
    // Tire wear tracks
    ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
    if (kind === 'trunk') {
      for (const cx of [0.18, 0.38, 0.62, 0.82]) {
        ctx.fillRect(w * cx - 10, 0, 20, h);
      }
    } else if (kind !== 'minor' && kind !== 'service') {
      ctx.fillRect(w * 0.28 - 14, 0, 28, h);
      ctx.fillRect(w * 0.72 - 14, 0, 28, h);
    }

    // Outer white edge lines (外側線)
    const edgeOffset = kind === 'motorway' ? 14 : 10;
    const edgeWidth = kind === 'minor' || kind === 'service' ? 4 : 5;
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(edgeOffset, 0, edgeWidth, h);
    ctx.fillRect(w - edgeOffset - edgeWidth, 0, edgeWidth, h);

    // Center & lane divider lines (Japan standard)
    if (kind === 'motorway') {
      ctx.fillStyle = '#f3f4f6';
      for (let y = 0; y < h; y += 128) {
        ctx.fillRect(w * 0.5 - 3, y + 18, 6, 72);
      }
    } else if (kind === 'trunk') {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(w * 0.5 - 6, 0, 4, h);
      ctx.fillRect(w * 0.5 + 2, 0, 4, h);
      ctx.fillStyle = '#e5e7eb';
      for (let y = 0; y < h; y += 128) {
        ctx.fillRect(w * 0.27 - 2, y + 20, 4, 64);
        ctx.fillRect(w * 0.73 - 2, y + 20, 4, 64);
      }
    } else if (kind === 'primary') {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(w * 0.5 - 3, 0, 6, h);
    } else if (kind === 'secondary' || kind === 'tertiary') {
      ctx.fillStyle = '#e5e7eb';
      for (let y = 0; y < h; y += 128) {
        ctx.fillRect(w * 0.5 - 2.5, y + 22, 5, 62);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function createCrosswalkTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 128);

  // White stop line (停止線) at the approach side (bottom of texture)
  ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
  ctx.fillRect(14, 108, 110, 12); // Left-hand traffic stop line

  // Japanese zebra crosswalk stripes (横断歩道)
  const stripeCount = 7;
  const step = 224 / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillRect(18 + i * step, 14, step * 0.54, 72);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function createStopSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Iconic Japanese red inverted triangle 「止まれ」 sign
  ctx.beginPath();
  ctx.moveTo(8, 12);
  ctx.lineTo(120, 12);
  ctx.lineTo(64, 118);
  ctx.closePath();
  ctx.fillStyle = '#dc2626';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 28px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('止まれ', 64, 46);

  ctx.font = 'bold 12px sans-serif';
  ctx.fillText('STOP', 64, 74);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBuildingFacadeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#e5e9ef';
  ctx.fillRect(0, 0, w, h);

  const cols = 4;
  const rows = 4;
  const cw = w / cols;
  const rh = h / rows;

  for (let r = 0; r < rows; r++) {
    // Subtle Japanese balcony / slab shadow band
    ctx.fillStyle = 'rgba(30, 41, 59, 0.16)';
    ctx.fillRect(0, r * rh, w, 5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.fillRect(0, r * rh + 5, w, 3);

    for (let c = 0; c < cols; c++) {
      const wx = c * cw + 9;
      const wy = r * rh + 13;
      const ww = cw - 18;
      const wh = rh - 24;

      ctx.fillStyle = '#334155';
      ctx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);

      const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
      grad.addColorStop(0, '#475569');
      grad.addColorStop(0.5, '#7c93ad');
      grad.addColorStop(1, '#334155');
      ctx.fillStyle = grad;
      ctx.fillRect(wx, wy, ww, wh);

      // Mullion + subtle reflection highlight
      ctx.fillStyle = 'rgba(241, 245, 249, 0.35)';
      ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fillRect(wx + 2, wy + 2, ww * 0.35, wh * 0.45);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

export function createRoadMaterialSet(maxAnisotropy: number): RoadMaterialSet {
  const makeRoadMat = (kind: RoadClass | 'junction', offsetFactor: number) =>
    new THREE.MeshStandardMaterial({
      map: createRoadTexture(kind, maxAnisotropy),
      roughness: 0.88,
      metalness: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: offsetFactor,
      polygonOffsetUnits: offsetFactor,
    });

  return {
    motorway: makeRoadMat('motorway', -10),
    trunk: makeRoadMat('trunk', -9),
    primary: makeRoadMat('primary', -8),
    secondary: makeRoadMat('secondary', -7),
    tertiary: makeRoadMat('tertiary', -6),
    minor: makeRoadMat('minor', -5),
    service: makeRoadMat('service', -4),
    junction: makeRoadMat('junction', -9.5),
    crosswalk: new THREE.MeshStandardMaterial({
      map: createCrosswalkTexture(maxAnisotropy),
      transparent: true,
      roughness: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -11,
      polygonOffsetUnits: -11,
    }),
    roadSkirt: new THREE.MeshStandardMaterial({
      color: 0x6b7280, // Concrete curb & retaining embankment
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }),
    guardrail: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9, // Iconic Japanese white painted W-beam guardrail
      roughness: 0.45,
      metalness: 0.25,
      side: THREE.DoubleSide,
    }),
    bridgeDeck: new THREE.MeshStandardMaterial({
      color: 0x9ca3af,
      roughness: 0.9,
      metalness: 0.05,
      side: THREE.DoubleSide,
    }),
    building: new THREE.MeshStandardMaterial({
      map: createBuildingFacadeTexture(maxAnisotropy),
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.08,
    }),
    stopSign: new THREE.MeshStandardMaterial({
      map: createStopSignTexture(),
      transparent: true,
      alphaTest: 0.2,
      roughness: 0.45,
      side: THREE.DoubleSide,
    }),
    streetLampBulb: new THREE.MeshBasicMaterial({
      color: 0x94a3b8, // switches to warm glowing amber/white at evening/night!
    }),
  };
}

const aokanTextureCache = new Map<string, THREE.CanvasTexture>();

/**
 * Procedural Japanese Blue Direction Signboard ("青看") rendered cleanly with actual route/road name!
 */
export function createAokanSignTexture(roadName: string, ref?: string): THREE.CanvasTexture {
  const key = `${roadName}:${ref ?? ''}`;
  const cached = aokanTextureCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  // Authentic Japanese MLIT blue highway guide sign (#00529b)
  ctx.fillStyle = '#00529b';
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(6, 6, 308, 148, 12);
  ctx.fill();
  ctx.stroke();

  // Route number onigiri badge if available
  if (ref && /^\d+$/.test(ref)) {
    ctx.fillStyle = '#0284c7';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(46, 28);
    ctx.lineTo(74, 28);
    ctx.lineTo(60, 62);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ref, 60, 42);
  }

  // White T-junction / forward guide arrow graphic
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(160, 140);
  ctx.lineTo(160, 74);
  ctx.moveTo(142, 92);
  ctx.lineTo(160, 72);
  ctx.lineTo(178, 92);
  // Left / Right side branch hints
  ctx.moveTo(160, 114);
  ctx.lineTo(100, 114);
  ctx.moveTo(160, 114);
  ctx.lineTo(220, 114);
  ctx.stroke();

  // Road Name Text
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const label = roadName.length > 10 ? `${roadName.slice(0, 9)}…` : roadName;
  ctx.fillText(label || '幹線道路', 170, 44);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (aokanTextureCache.size > 120) {
    const first = aokanTextureCache.keys().next().value;
    if (first) {
      aokanTextureCache.get(first)?.dispose();
      aokanTextureCache.delete(first);
    }
  }
  aokanTextureCache.set(key, tex);
  return tex;
}

const intersectionPlateCache = new Map<string, THREE.CanvasTexture>();

/**
 * Authentic white horizontal Japanese Intersection Name Plate (交差点名看板) mounted next to traffic lights.
 */
export function createIntersectionPlateTexture(label: string): THREE.CanvasTexture {
  const cached = intersectionPlateCache.get(label);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(3, 4, 250, 56, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 26px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const clipped = label.length > 9 ? `${label.slice(0, 8)}…` : label;
  ctx.fillText(clipped, 128, 34);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (intersectionPlateCache.size > 150) {
    const first = intersectionPlateCache.keys().next().value;
    if (first) {
      intersectionPlateCache.get(first)?.dispose();
      intersectionPlateCache.delete(first);
    }
  }
  intersectionPlateCache.set(label, tex);
  return tex;
}

const brandSignCache = new Map<string, THREE.CanvasTexture>();

/**
 * Iconic Japanese convenience store / gas station / chain store fascia signboard texture.
 */
export function createBrandSignTexture(brand: JapanBrandVisual): THREE.CanvasTexture {
  const cached = brandSignCache.get(brand.id);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 80;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = brand.stripeHex;
  ctx.fillRect(0, 0, 256, 80);

  if (brand.stripe2Hex) {
    ctx.fillStyle = brand.stripe2Hex;
    ctx.fillRect(0, 0, 256, 14);
    ctx.fillRect(0, 66, 256, 14);
  }

  ctx.fillStyle = brand.textHex;
  ctx.font = 'bold 30px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(brand.badgeText, 128, 42);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  brandSignCache.set(brand.id, tex);
  return tex;
}

const POI_STYLE: Record<PoiCategory, { bg: string; border: string; badge: string }> = {
  station: { bg: '#0f172a', border: '#38bdf8', badge: '駅' },
  convenience: { bg: '#064e3b', border: '#34d399', badge: 'C' },
  fuel: { bg: '#7c2d12', border: '#fb923c', badge: 'GS' },
  supermarket: { bg: '#1e3a8a', border: '#60a5fa', badge: '店' },
  department: { bg: '#4c1d95', border: '#c084fc', badge: '商' },
  fast_food: { bg: '#7f1d1d', border: '#f87171', badge: '食' },
  hospital: { bg: '#14532d', border: '#4ade80', badge: '+' },
  park: { bg: '#14532d', border: '#86efac', badge: '公' },
  landmark: { bg: '#1e293b', border: '#cbd5e1', badge: '印' },
};

const poiTextureCache = new Map<string, THREE.CanvasTexture>();

export function createPoiSignTexture(name: string, category: PoiCategory): THREE.CanvasTexture {
  const key = `${category}:${name}`;
  const cached = poiTextureCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const style = POI_STYLE[category];

  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = style.bg;
  ctx.strokeStyle = style.border;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(4, 6, 248, 52, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = style.border;
  ctx.beginPath();
  ctx.roundRect(12, 14, 36, 36, 8);
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(style.badge, 30, 33);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 21px "Yu Gothic UI", "Meiryo", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const clipped = name.length > 10 ? `${name.slice(0, 9)}…` : name;
  ctx.fillText(clipped, 58, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (poiTextureCache.size > 250) {
    const firstKey = poiTextureCache.keys().next().value;
    if (firstKey) {
      poiTextureCache.get(firstKey)?.dispose();
      poiTextureCache.delete(firstKey);
    }
  }
  poiTextureCache.set(key, tex);
  return tex;
}

export function createArGuideTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 256);

  const bgGrad = ctx.createLinearGradient(0, 0, 128, 0);
  bgGrad.addColorStop(0, 'rgba(56, 189, 248, 0.0)');
  bgGrad.addColorStop(0.2, 'rgba(56, 189, 248, 0.25)');
  bgGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.45)');
  bgGrad.addColorStop(0.8, 'rgba(56, 189, 248, 0.25)');
  bgGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, 128, 256);

  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(26, 178);
  ctx.lineTo(64, 86);
  ctx.lineTo(102, 178);
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(26, 178);
  ctx.lineTo(64, 86);
  ctx.lineTo(102, 178);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
