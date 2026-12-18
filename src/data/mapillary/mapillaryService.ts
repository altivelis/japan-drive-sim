import { validToken } from './token';
export { validToken } from './token';
import { BoundedCache } from '../requestQueue';
import Pbf from 'pbf';
import type { GeoCoord } from '../../types';
import { distanceMeters, latLngToTile, tileToLatLng } from '../../utils/geo';

const STORAGE_KEY = 'japan-drive-sim:mapillary-token';
const MAPILLARY_GRAPH_BASE = 'https://graph.mapillary.com';
const MAPILLARY_TILE_BASE = 'https://tiles.mapillary.com/maps/vtp/mly1_public/2';

export interface MapillaryCandidate {
  id: string;
  compassAngle: number;
  coord: GeoCoord;
  capturedAt: number | null;
  isPano: boolean;
  distanceM: number;
  headingDiffDeg: number;
  viewerUrl: string;
}

export interface MapillaryPhoto extends MapillaryCandidate {
  thumb1024Url: string;
  thumb256Url: string;
}

export class MapillaryApiError extends Error {
  constructor(
    public readonly kind: 'no_token' | 'invalid_token' | 'api_error' | 'network' | 'rate_limit',
    public readonly detail: string,
  ) {
    super(detail);
    this.name = 'MapillaryApiError';
  }
}

interface TileImagePoint {
  id: string;
  coord: GeoCoord;
  compassAngle: number;
  capturedAt: number | null;
  isPano: boolean;
}

interface RawGraphImage {
  id?: string | number;
  thumb_1024_url?: string;
  thumb_256_url?: string;
  thumb_original_url?: string;
  compass_angle?: number;
  geometry?: { coordinates: [number, number] };
  captured_at?: number;
  is_pano?: boolean;
  error?: { message?: string; type?: string; code?: number; error_subcode?: number };
}

let retryAt = 0;
export const mapillaryRetryMs = () => Math.max(0, retryAt - Date.now());
let generation = 0;
async function request(url: string, init: RequestInit) {
  const limited = () =>
    new MapillaryApiError('rate_limit', '再試行まで約' + Math.ceil(mapillaryRetryMs() / 1000) + '秒');
  if (mapillaryRetryMs()) throw limited();
  const response = await fetch(url, init);
  if (response.status === 429) {
    const header = response.headers.get('Retry-After');
    const delay =
      header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? '') - Date.now();
    retryAt = Math.max(retryAt, Date.now() + Math.max(1000, delay || 60000));
    throw limited();
  }
  return response;
}

export function getEnvMapillaryToken(): string {
  const token = import.meta.env?.VITE_MAPILLARY_TOKEN?.trim() ?? '';
  return validToken(token) ? token : '';
}

export function getMapillaryToken(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)?.trim();
    if (saved && validToken(saved)) return saved;
    if (saved) localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
  return getEnvMapillaryToken();
}

const tileCache = new Map<string, TileImagePoint[]>();
const tileInFlight = new Map<string, Promise<TileImagePoint[]>>();
const entityCache = new BoundedCache<string, RawGraphImage>(300);

export function clearMapillaryCaches(): void {
  generation++;
  tileCache.clear();
  tileInFlight.clear();
  entityCache.clear();
}

export function saveMapillaryToken(token: string): void {
  const clean = token.trim().replace(/^["']|["']$/g, '');
  if (clean && !validToken(clean))
    throw new MapillaryApiError('invalid_token', 'Access Tokenの形式が違います');
  clearMapillaryCaches();
  try {
    if (clean) localStorage.setItem(STORAGE_KEY, clean);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function buildMapillaryWebUrl(coord: GeoCoord): string {
  return `https://www.mapillary.com/app/?lat=${coord.lat.toFixed(6)}&lng=${coord.lng.toFixed(6)}&z=17`;
}

function headingDiffAbs(aDeg: number, bDeg: number): number {
  const d = ((((bDeg - aDeg) % 360) + 540) % 360) - 180;
  return Math.abs(d);
}

/**
 * Inspect a non-OK Graph API response and throw a clear, structured MapillaryApiError.
 */
async function throwGraphApiError(res: Response): Promise<never> {
  let errMsg = `HTTP ${res.status}`;
  let isAuth = res.status === 401 || res.status === 403;

  try {
    const body = (await res.json()) as {
      error?: { message?: string; type?: string; code?: number; error_subcode?: number };
    };
    if (body?.error) {
      const e = body.error;
      errMsg = `HTTP ${res.status} (${e.code ?? 'Graph API'})`;
      if (
        e.type === 'OAuthException' ||
        e.code === 190 ||
        e.code === 10 ||
        e.code === 200 ||
        (e.message && /token|oauth|decode|permission|auth/i.test(e.message))
      ) {
        isAuth = true;
      }
    }
  } catch {
    // Body wasn't JSON
  }

  throw new MapillaryApiError(isAuth ? 'invalid_token' : 'api_error', errMsg);
}

/**
 * Read a 64-bit unsigned protobuf varint as BigInt so Mapillary image IDs > 2^53 NEVER lose precision.
 */
function readVarintBigInt(pbf: Pbf): bigint {
  let result = 0n;
  let shift = 0n;
  const buf = pbf.buf;
  while (pbf.pos < pbf.length) {
    const byte = buf[pbf.pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7n;
  }
  return result;
}

function readMvtValueBigIntSafe(pbf: Pbf): string | number | boolean | bigint | null {
  let val: string | number | boolean | bigint | null = null;
  const end = pbf.readVarint() + pbf.pos;
  while (pbf.pos < end) {
    const tag = pbf.readVarint();
    if (tag === 10) val = pbf.readString();
    else if (tag === 21) val = pbf.readFloat();
    else if (tag === 25) val = pbf.readDouble();
    else if (tag === 32) {
      let bi = readVarintBigInt(pbf);
      if (bi >= 1n << 63n) bi -= 1n << 64n;
      val = bi;
    } else if (tag === 40) {
      val = readVarintBigInt(pbf);
    } else if (tag === 48) {
      const bi = readVarintBigInt(pbf);
      val = (bi >> 1n) ^ -(bi & 1n);
    } else if (tag === 56) {
      val = pbf.readBoolean();
    } else {
      pbf.skip(tag);
    }
  }
  return val;
}

/**
 * 64-bit-ID-safe decoder for Mapillary `mly1_public` Z14 MVT "image" layer.
 */
export function parseMapillaryImageTile(
  buf: ArrayBuffer,
  tx: number,
  ty: number,
  tz = 14,
): TileImagePoint[] {
  const pbf = new Pbf(new Uint8Array(buf));
  const out: TileImagePoint[] = [];

  while (pbf.pos < pbf.length) {
    const layerTag = pbf.readVarint();
    if (layerTag !== 26) {
      pbf.skip(layerTag);
      continue;
    }

    const layerEnd = pbf.readVarint() + pbf.pos;
    let layerName = '';
    let extent = 4096;
    const keys: string[] = [];
    const values: Array<string | number | boolean | bigint | null> = [];
    const featurePositions: number[] = [];

    while (pbf.pos < layerEnd) {
      const tag = pbf.readVarint();
      if (tag === 10) layerName = pbf.readString();
      else if (tag === 18) {
        featurePositions.push(pbf.pos);
        pbf.skip(tag);
      } else if (tag === 26) keys.push(pbf.readString());
      else if (tag === 34) values.push(readMvtValueBigIntSafe(pbf));
      else if (tag === 40) extent = pbf.readVarint();
      else pbf.skip(tag);
    }

    if (layerName !== 'image') continue;

    for (const fPos of featurePositions) {
      pbf.pos = fPos;
      const fEnd = pbf.readVarint() + pbf.pos;
      let featIdStr = '';
      let featType = 0;
      let geomPos = -1;
      const props: Record<string, string | number | boolean | bigint | null> = {};

      while (pbf.pos < fEnd) {
        const tag = pbf.readVarint();
        if (tag === 8) {
          featIdStr = readVarintBigInt(pbf).toString();
        } else if (tag === 18) {
          const tagsEnd = pbf.readVarint() + pbf.pos;
          while (pbf.pos < tagsEnd) {
            const kIdx = pbf.readVarint();
            const vIdx = pbf.readVarint();
            const k = keys[kIdx];
            if (k !== undefined) props[k] = values[vIdx] ?? null;
          }
        } else if (tag === 24) {
          featType = pbf.readVarint();
        } else if (tag === 34) {
          geomPos = pbf.pos;
          pbf.skip(tag);
        } else {
          pbf.skip(tag);
        }
      }

      if (featType !== 1 || geomPos < 0) continue;

      pbf.pos = geomPos;
      const geomEnd = pbf.readVarint() + pbf.pos;
      let px = 0;
      let py = 0;
      let hasPt = false;
      while (pbf.pos < geomEnd) {
        const cmdLen = pbf.readVarint();
        const cmd = cmdLen & 0x7;
        const count = cmdLen >> 3;
        if (cmd === 1 && count > 0) {
          px += pbf.readSVarint();
          py += pbf.readSVarint();
          hasPt = true;
          break;
        }
        break;
      }
      if (!hasPt) continue;

      const rawPropId = props['id'];
      const idStr = rawPropId !== null && rawPropId !== undefined ? String(rawPropId) : featIdStr;
      if (!idStr || idStr === '0') continue;

      const compassVal = props['compass_angle'];
      const capturedVal = props['captured_at'];
      const isPanoVal = props['is_pano'];

      out.push({
        id: idStr,
        coord: tileToLatLng(tx + px / extent, ty + py / extent, tz),
        compassAngle: compassVal !== null && compassVal !== undefined ? Number(compassVal) : 0,
        capturedAt: capturedVal !== null && capturedVal !== undefined ? Number(capturedVal) : null,
        isPano: Boolean(isPanoVal),
      });
    }

    pbf.pos = layerEnd;
  }

  return out;
}

async function fetchMapillaryZ14Tile(tx: number, ty: number, token: string): Promise<TileImagePoint[]> {
  const version = generation;
  const key = `14/${tx}/${ty}`;
  const cached = tileCache.get(key);
  if (cached) return cached;

  const pending = tileInFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    const url = `${MAPILLARY_TILE_BASE}/14/${tx}/${ty}?access_token=${encodeURIComponent(token)}`;
    const res = await request(url, { mode: 'cors', signal: AbortSignal.timeout(9000) });
    if (res.status === 401 || res.status === 403) {
      throw new MapillaryApiError('invalid_token', `Tile HTTP ${res.status}`);
    }
    if (res.status === 204 || res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw new MapillaryApiError('api_error', `Tile HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return [];
    const pts = parseMapillaryImageTile(buf, tx, ty, 14);
    if (tileCache.size > 24) {
      const oldest = tileCache.keys().next().value;
      if (oldest) tileCache.delete(oldest);
    }
    if (version === generation && pts.length > 0) tileCache.set(key, pts);
    return pts;
  })();

  tileInFlight.set(key, task);
  try {
    return await task;
  } finally {
    if (tileInFlight.get(key) === task) tileInFlight.delete(key);
  }
}

async function fetchGraphImageEntity(id: string, token: string): Promise<RawGraphImage | null> {
  const version = generation;
  if (entityCache.has(id)) return entityCache.get(id) ?? null;
  const params = new URLSearchParams({
    fields: 'id,thumb_1024_url,thumb_256_url,thumb_original_url,compass_angle,captured_at,is_pano',
    access_token: token,
  });
  const res = await request(`${MAPILLARY_GRAPH_BASE}/${encodeURIComponent(id)}?${params.toString()}`, {
    mode: 'cors',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    // Only propagate auth failures; single deleted image IDs return null cleanly
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      try {
        const cloned = res.clone();
        const body = (await cloned.json()) as { error?: { code?: number; type?: string } };
        if (body?.error?.code === 190 || body?.error?.type === 'OAuthException') {
          await throwGraphApiError(res);
        }
      } catch (e) {
        if (e instanceof MapillaryApiError) throw e;
      }
    }
    if (res.status === 404) return null;
    await throwGraphApiError(res);
  }
  const json = (await res.json()) as RawGraphImage;
  if (json.error) throw new MapillaryApiError('api_error', '画像情報の取得に失敗しました');
  if (version === generation && (json.thumb_1024_url || json.thumb_original_url || json.thumb_256_url))
    entityCache.set(id, json);
  return json;
}

/**
 * Graph API /images?bbox=... query (CORS ACAO:* verified!).
 * Uses tight progressive radii (~150m -> ~360m) to avoid Tokyo density timeouts,
 * and surfaces exact Meta Graph API errors (including HTTP 400 OAuthException!).
 */
async function queryGraphImagesBbox(coord: GeoCoord, token: string): Promise<TileImagePoint[]> {
  const radii: Array<[number, number]> = [
    [0.00075, 0.0009], // ~165m x 165m (fast even in Shibuya!)
    [0.0018, 0.0022], // ~400m x 400m (suburban / highway)
  ];

  for (const [dLat, dLng] of radii) {
    const bbox = `${(coord.lng - dLng).toFixed(6)},${(coord.lat - dLat).toFixed(6)},${(coord.lng + dLng).toFixed(6)},${(coord.lat + dLat).toFixed(6)}`;
    const params = new URLSearchParams({
      fields: 'id,geometry,compass_angle,captured_at,is_pano',
      bbox,
      limit: '25',
      access_token: token,
    });

    const res = await request(`${MAPILLARY_GRAPH_BASE}/images?${params.toString()}`, {
      mode: 'cors',
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      await throwGraphApiError(res);
    }

    const json = (await res.json()) as { data?: RawGraphImage[] };
    const rows = Array.isArray(json.data) ? json.data : [];
    const out: TileImagePoint[] = [];
    for (const r of rows) {
      if (!r.id || !r.geometry?.coordinates) continue;
      out.push({
        id: String(r.id),
        coord: { lat: r.geometry.coordinates[1], lng: r.geometry.coordinates[0] },
        compassAngle: r.compass_angle ?? 0,
        capturedAt: r.captured_at ?? null,
        isPano: Boolean(r.is_pano),
      });
    }
    if (out.length > 0) return out;
  }

  return [];
}

/**
 * Step 1 (Zero extra Entity API calls on Z14 tile cache hit):
 * Discover & rank up to 8 diverse nearby Mapillary photo candidates without downloading all 8 thumbnails yet.
 */
export async function findNearbyMapillaryCandidates(
  coord: GeoCoord,
  headingDeg: number,
  token = getMapillaryToken(),
): Promise<MapillaryCandidate[]> {
  const cleanToken = token.trim();
  if (cleanToken && !validToken(cleanToken))
    throw new MapillaryApiError('invalid_token', 'Access Token の形式を確認してください');
  if (!cleanToken) {
    throw new MapillaryApiError('no_token', 'トークンが未設定です');
  }

  let candidates: TileImagePoint[] = [];
  let lastError: MapillaryApiError | null = null;

  const centerTile = latLngToTile(coord.lat, coord.lng, 14);
  try {
    candidates = await fetchMapillaryZ14Tile(centerTile.x, centerTile.y, cleanToken);
  } catch (err) {
    if (err instanceof MapillaryApiError) {
      if (err.kind === 'rate_limit' || err.kind === 'invalid_token') throw err;
      lastError = err;
    } else {
      lastError = new MapillaryApiError(
        'network',
        err instanceof Error ? err.message : 'Tile fetch failed',
      );
    }
  }

  const hasCloseTileMatch = candidates.some((c) => distanceMeters(coord, c.coord) <= 350);
  if (!hasCloseTileMatch) {
    try {
      const graphPts = await queryGraphImagesBbox(coord, cleanToken);
      if (graphPts.length > 0) {
        candidates = graphPts;
        lastError = null;
      } else if (lastError && candidates.length === 0) {
        lastError = null;
      }
    } catch (err) {
      if (err instanceof MapillaryApiError) {
        throw err;
      }
      throw new MapillaryApiError(
        'network',
        err instanceof Error ? err.message : 'Graph API request failed',
      );
    }
  }

  if (candidates.length === 0) {
    if (lastError) throw lastError;
    return [];
  }

  const scoreList = (maxRadiusM: number) => {
    const scored: Array<TileImagePoint & { distM: number; hDiff: number; score: number }> = [];
    for (const c of candidates) {
      const distM = distanceMeters(coord, c.coord);
      if (distM > maxRadiusM) continue;
      const hDiff = c.isPano
        ? Math.min(30, headingDiffAbs(headingDeg, c.compassAngle))
        : headingDiffAbs(headingDeg, c.compassAngle);
      const ageYears = c.capturedAt
        ? Math.max(0, (Date.now() - c.capturedAt) / (1000 * 60 * 60 * 24 * 365))
        : 5;
      const score = distM + hDiff * 1.15 + ageYears * 4 - (c.isPano ? 14 : 0);
      scored.push({ ...c, distM, hDiff, score });
    }
    scored.sort((a, b) => a.score - b.score);
    return scored;
  };

  let ranked = scoreList(400);
  if (ranked.length === 0) ranked = scoreList(850);
  if (ranked.length === 0) return [];

  const picked: typeof ranked = [];
  for (const item of ranked) {
    if (picked.length === 0) {
      picked.push(item);
      continue;
    }
    const tooSimilar = picked.some(
      (p) =>
        distanceMeters(p.coord, item.coord) < 10 && Math.abs(p.compassAngle - item.compassAngle) < 25,
    );
    if (!tooSimilar) picked.push(item);
    if (picked.length >= 8) break;
  }
  if (picked.length < 3) {
    for (const item of ranked) {
      if (!picked.some((p) => p.id === item.id)) picked.push(item);
      if (picked.length >= 5) break;
    }
  }

  return picked.map((item) => ({
    id: item.id,
    compassAngle: Math.round(item.compassAngle),
    coord: item.coord,
    capturedAt: item.capturedAt,
    isPano: item.isPano,
    distanceM: Math.round(item.distM),
    headingDiffDeg: Math.round(item.hDiff),
    viewerUrl: `https://www.mapillary.com/app/?pKey=${item.id}&focus=photo`,
  }));
}

/**
 * Step 2 (Lazy single-photo hydration):
 * Fetch thumbnail URL for ONLY ONE specific Mapillary candidate on demand (cached per image ID).
 */
export async function hydrateMapillaryPhoto(
  candidate: MapillaryCandidate,
  token = getMapillaryToken(),
): Promise<MapillaryPhoto | null> {
  const cleanToken = token.trim();
  if (cleanToken && !validToken(cleanToken))
    throw new MapillaryApiError('invalid_token', 'Access Token の形式を確認してください');
  if (!cleanToken) throw new MapillaryApiError('no_token', 'トークンが未設定です');

  const entity = await fetchGraphImageEntity(candidate.id, cleanToken);
  const url1024 = entity?.thumb_1024_url || entity?.thumb_original_url || entity?.thumb_256_url;
  if (!url1024) return null;

  return {
    ...candidate,
    thumb1024Url: url1024,
    thumb256Url: entity?.thumb_256_url || url1024,
    compassAngle: Math.round(entity?.compass_angle ?? candidate.compassAngle),
    capturedAt: entity?.captured_at ?? candidate.capturedAt,
    isPano: Boolean(entity?.is_pano ?? candidate.isPano),
  };
}

/**
 * Convenience helper: returns candidates + hydrates ONLY the first valid photo (1 Entity API call).
 */
export async function fetchNearbyMapillaryPhotos(
  coord: GeoCoord,
  headingDeg: number,
  token = getMapillaryToken(),
): Promise<MapillaryPhoto[]> {
  const candidates = await findNearbyMapillaryCandidates(coord, headingDeg, token);
  for (const cand of candidates) {
    const hydrated = await hydrateMapillaryPhoto(cand, token);
    if (hydrated) return [hydrated];
  }
  return [];
}
