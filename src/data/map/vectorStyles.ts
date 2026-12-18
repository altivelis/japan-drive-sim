import type maplibregl from 'maplibre-gl';
import { GSI_TILE_URLS } from '../../config/constants';

export type MapStyleId = 'liberty' | 'bright' | 'std' | 'pale' | 'photo';

const OPENFREEMAP_STYLE_URLS: Record<'liberty' | 'bright', string> = {
  liberty: 'https://tiles.openfreemap.org/styles/liberty',
  bright: 'https://tiles.openfreemap.org/styles/bright',
};

const styleCache = new Map<string, maplibregl.StyleSpecification>();

const JA_LABEL_EXPR = [
  'coalesce',
  ['get', 'name:ja'],
  ['get', 'name:nonlatin'],
  ['get', 'name'],
];

/**
 * Patch OpenFreeMap style JSON so Japanese place/road/POI labels display in clean native Japanese
 * instead of noisy "Shibuya 渋谷" bilingual strings, while preserving road shield numbers.
 */
function localizeStyleToJapanese(
  raw: maplibregl.StyleSpecification,
): maplibregl.StyleSpecification {
  const clone = structuredClone(raw);
  if (!Array.isArray(clone.layers)) return clone;

  for (const layer of clone.layers) {
    if (layer.type !== 'symbol' || !layer.layout) continue;
    const layout = layer.layout as Record<string, unknown>;
    const tf = layout['text-field'];
    if (!tf) continue;
    const serialized = JSON.stringify(tf);
    if (serialized.includes('name:nonlatin') || serialized.includes('name:latin')) {
      layout['text-field'] = JA_LABEL_EXPR;
    }
  }
  return clone;
}

export function buildGsiRasterStyle(kind: 'std' | 'pale' | 'photo'): maplibregl.StyleSpecification {
  return {
    version: 8,
    sources: {
      gsi: {
        type: 'raster',
        tiles: [GSI_TILE_URLS[kind]],
        tileSize: 256,
        attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル（国土地理院）</a>',
      },
    },
    layers: [
      {
        id: 'gsi-base',
        type: 'raster',
        source: 'gsi',
        minzoom: 2,
        maxzoom: 18,
      },
    ],
  };
}

/**
 * Load a clean Japanese MapLibre style (OpenFreeMap vector Liberty/Bright or GSI raster fallback).
 */
export async function resolveJapaneseMapStyle(
  styleId: MapStyleId,
): Promise<maplibregl.StyleSpecification> {
  if (styleId === 'std' || styleId === 'pale' || styleId === 'photo') {
    return buildGsiRasterStyle(styleId);
  }

  const cached = styleCache.get(styleId);
  if (cached) return structuredClone(cached);

  try {
    const res = await fetch(OPENFREEMAP_STYLE_URLS[styleId], {
      mode: 'cors',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Style fetch failed: ${res.status}`);
    const json = (await res.json()) as maplibregl.StyleSpecification;
    const localized = localizeStyleToJapanese(json);
    styleCache.set(styleId, localized);
    return structuredClone(localized);
  } catch (err) {
    console.warn('OpenFreeMap vector style failed, falling back to GSI raster:', err);
    return buildGsiRasterStyle('pale');
  }
}
