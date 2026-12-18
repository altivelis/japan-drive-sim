import { GSI_ADDRESS_SEARCH_URL, PHOTON_SEARCH_URL } from '../../config/constants';
import type { SearchResultItem } from '../../types';

interface GsiAddressFeature {
  geometry: { coordinates: [number, number] };
  properties: { title: string };
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    city?: string;
    state?: string;
    street?: string;
    district?: string;
    countrycode?: string;
    osm_id?: number;
  };
}

function isInsideJapan(lat: number, lng: number): boolean {
  return lat >= 24.0 && lat <= 46.5 && lng >= 122.0 && lng <= 146.5;
}

export async function searchJapanLocations(
  query: string,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const q = query.trim();
  if (!q) return [];

  // Direct coordinate input: "35.658, 139.701"
  const coordMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*[,、\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number.parseFloat(coordMatch[1]);
    const lng = Number.parseFloat(coordMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && isInsideJapan(lat, lng)) {
      return [
        {
          id: `coord:${lat}:${lng}`,
          label: `指定座標 (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
          sublabel: '緯度・経度から直接指定',
          coord: { lat, lng },
          source: 'gsi',
        },
      ];
    }
  }

  const options: RequestInit = {
    mode: 'cors',
    signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
  };
  const results: SearchResultItem[] = [];

  const [gsiRes, photonRes] = await Promise.allSettled([
    fetch(`${GSI_ADDRESS_SEARCH_URL}?q=${encodeURIComponent(q)}`, options).then((r) =>
      r.ok ? (r.json() as Promise<GsiAddressFeature[]>) : [],
    ),
    PHOTON_SEARCH_URL
      ? fetch(
          `${PHOTON_SEARCH_URL}?q=${encodeURIComponent(q)}&lat=35.68&lon=139.76&limit=8&bbox=122.5,24.0,146.0,46.0`,
          options,
        ).then((r) => (r.ok ? (r.json() as Promise<{ features?: PhotonFeature[] }>) : { features: [] }))
      : Promise.resolve({ features: [] }),
  ]);

  if (photonRes.status === 'fulfilled' && photonRes.value.features) {
    for (const f of photonRes.value.features) {
      const [lng, lat] = f.geometry.coordinates;
      if (!isInsideJapan(lat, lng)) continue;
      const p = f.properties;
      const label = p.name || p.street || p.district || p.city;
      if (!label) continue;
      const subParts = [p.state, p.city, p.district, p.street].filter((s): s is string =>
        Boolean(s && s !== label),
      );
      results.push({
        id: `photon:${p.osm_id ?? ''}:${lat.toFixed(4)}:${lng.toFixed(4)}`,
        label,
        sublabel: subParts.join(' ') || '日本',
        coord: { lat, lng },
        source: 'photon',
      });
    }
  }

  if (gsiRes.status === 'fulfilled' && Array.isArray(gsiRes.value)) {
    for (let i = 0; i < Math.min(8, gsiRes.value.length); i++) {
      const f = gsiRes.value[i];
      const [lng, lat] = f.geometry.coordinates;
      if (!isInsideJapan(lat, lng)) continue;
      results.push({
        id: `gsi:${i}:${lat.toFixed(4)}:${lng.toFixed(4)}`,
        label: f.properties.title,
        sublabel: '国土地理院 住所・地名検索',
        coord: { lat, lng },
        source: 'gsi',
      });
    }
  }

  // Deduplicate nearby identical results (~120m)
  const deduped: SearchResultItem[] = [];
  for (const item of results) {
    const dup = deduped.some(
      (d) =>
        Math.abs(d.coord.lat - item.coord.lat) < 0.001 &&
        Math.abs(d.coord.lng - item.coord.lng) < 0.001 &&
        d.label === item.label,
    );
    if (!dup) deduped.push(item);
    if (deduped.length >= 10) break;
  }

  return deduped;
}
