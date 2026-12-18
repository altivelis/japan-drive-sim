import { BoundedCache } from '../requestQueue';
import { cacheGet, cacheSet } from '../cache/db';
import type { GeoCoord } from '../../types';

const PLATEAU_CATALOG_URL =
  'https://api.plateauview.mlit.go.jp/datacatalog/plateau-datasets';
const GSI_REVERSE_GEO_URL =
  'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';

export interface PlateauBuildingDataset {
  muniCode: string;
  name: string;
  city: string;
  pref: string;
  url: string;
  lod: string;
  texture: boolean;
}

interface RawPlateauEntry {
  type_en?: string;
  city_code?: string | null;
  ward_code?: string | null;
  name?: string;
  city?: string;
  ward?: string | null;
  pref?: string;
  url?: string;
  lod?: string;
  texture?: boolean;
}

class PlateauCatalogService {
  private indexPromise: Promise<Record<string, PlateauBuildingDataset>> | null = null;
  private muniGridCache = new BoundedCache<string, string | null>(256);
  private muniInFlight = new Map<string, Promise<string | null>>();

  /**
   * Fetch and index all MLIT Project PLATEAU 3D Tiles building datasets (~1,050 municipalities),
   * preferring LOD2 textured models for maximum street-level realism.
   */
  async getCatalogIndex(): Promise<Record<string, PlateauBuildingDataset>> {
    if (!this.indexPromise) {
      this.indexPromise = (async () => {
        const cached = await cacheGet<Record<string, PlateauBuildingDataset>>(
          'meta',
          'plateau-bldg-index-v1',
          1000 * 60 * 60 * 24,
        );
        if (cached && Object.keys(cached).length > 100) return cached;

        const res = await fetch(PLATEAU_CATALOG_URL, {
          mode: 'cors',
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) throw new Error(`PLATEAU catalog error: ${res.status}`);
        const json = (await res.json()) as {
          latest_datasets?: RawPlateauEntry[];
          datasets?: RawPlateauEntry[];
        };
        const entries = json.latest_datasets ?? json.datasets ?? [];

        const score = (e: RawPlateauEntry): number => {
          let s = 0;
          if (e.lod === '2') s += 10;
          else if (e.lod === '1') s += 5;
          if (e.texture) s += 4;
          return s;
        };

        const index: Record<string, PlateauBuildingDataset> = {};
        const scores: Record<string, number> = {};

        for (const e of entries) {
          if (e.type_en !== 'bldg' || !e.url) continue;
          const code = (e.ward_code || e.city_code || '').trim();
          if (!code) continue;

          const sc = score(e);
          if (scores[code] === undefined || sc > scores[code]) {
            scores[code] = sc;
            index[code] = {
              muniCode: code,
              name: e.ward ? `${e.city ?? ''}${e.ward}` : e.city || e.name || code,
              city: e.city || '',
              pref: e.pref || '',
              url: e.url,
              lod: e.lod || '1',
              texture: Boolean(e.texture),
            };
          }
        }

        cacheSet('meta', 'plateau-bldg-index-v1', index);
        return index;
      })().catch((err) => {
        this.indexPromise = null;
        throw err;
      });
    }
    return this.indexPromise;
  }

  /**
   * Resolve the 5-digit Japanese municipality code (`muniCd`) for any coordinate via GSI Reverse Geocoder.
   */
  async lookupMuniCode(coord: GeoCoord): Promise<string | null> {
    // Cache on ~500m grid to minimize requests while driving
    const gridKey = `${Math.round(coord.lat / 0.0045)}:${Math.round(coord.lng / 0.0055)}`;
    if (this.muniGridCache.has(gridKey)) {
      return this.muniGridCache.get(gridKey) ?? null;
    }
    const pending = this.muniInFlight.get(gridKey);
    if (pending) return pending;

    const task = (async () => {
      try {
        const url = `${GSI_REVERSE_GEO_URL}?lat=${coord.lat.toFixed(5)}&lon=${coord.lng.toFixed(5)}`;
        const res = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(5000) });
        if (!res.ok) return null;
        const data = (await res.json()) as { results?: { muniCd?: string } };
        const code = data.results?.muniCd?.trim() || null;
        this.muniGridCache.set(gridKey, code);
        return code;
      } catch {
        return null;
      }
    })();

    this.muniInFlight.set(gridKey, task);
    try {
      return await task;
    } finally {
      this.muniInFlight.delete(gridKey);
    }
  }

  /**
   * Find PLATEAU building datasets around `center` (including neighboring wards within ~900m).
   */
  async findDatasetsAround(center: GeoCoord): Promise<PlateauBuildingDataset[]> {
    let index: Record<string, PlateauBuildingDataset>;
    try {
      index = await this.getCatalogIndex();
    } catch {
      return [];
    }

    // Probe center + 4 cardinal neighbors (~900m away) so crossing ward boundaries (e.g. Shibuya -> Minato) is seamless
    const probes: GeoCoord[] = [
      center,
      { lat: center.lat + 0.008, lng: center.lng },
      { lat: center.lat - 0.008, lng: center.lng },
      { lat: center.lat, lng: center.lng + 0.01 },
      { lat: center.lat, lng: center.lng - 0.01 },
    ];

    const codes = await Promise.all(probes.map((p) => this.lookupMuniCode(p)));
    const unique = new Map<string, PlateauBuildingDataset>();
    for (const code of codes) {
      if (!code) continue;
      const ds = index[code];
      if (ds && !unique.has(code)) {
        unique.set(code, ds);
      }
    }
    return Array.from(unique.values());
  }
}

export const plateauCatalog = new PlateauCatalogService();
