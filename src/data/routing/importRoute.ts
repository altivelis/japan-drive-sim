import { unzipSync } from 'fflate';
import type { GeoCoord, NavStep, RoutePlan } from '../../types';
import { distanceMeters } from '../../utils/geo';
import { turn, turnAngle } from './guidance';

export interface Track {
  name: string;
  points: GeoCoord[];
}
const fileLimit = 12 * 1024 * 1024;
const sizeError = 'ファイルが大きすぎます。12MB以内のファイルを選んでください。';
const invalid = '経路データを読み取れませんでした。ファイルの形式を確認してください。';

function point(lng: unknown, lat: unknown): GeoCoord {
  if (
    typeof lng !== 'number' ||
    typeof lat !== 'number' ||
    !(lat >= 24 && lat <= 46.5 && lng >= 122 && lng <= 146.5)
  )
    throw Error('座標が不正か、日本周辺の対応範囲外です。');
  return { lat, lng };
}

export function parseTracks(text: string, extension: string): Track[] {
  const tracks: Track[] = [];
  let count = 0;
  function add(name: unknown, points: GeoCoord[]) {
    count += points.length;
    if (count > 100000 || tracks.length >= 500)
      throw Error('経路が多すぎます。10万点・500区間以内に分割してください。');
    const clean: GeoCoord[] = [];
    for (const p of points) if (!clean.length || distanceMeters(clean.at(-1)!, p) >= 0.5) clean.push(p);
    if (clean.length < 2) return;
    tracks.push({
      name:
        typeof name === 'string' && name.trim()
          ? name.trim().slice(0, 100)
          : '区間 ' + (tracks.length + 1),
      points: clean,
    });
  }
  if (extension === 'json' || extension === 'geojson') {
    let root;
    try {
      root = JSON.parse(text);
    } catch {
      throw Error(invalid);
    }
    const features = root?.type === 'FeatureCollection' ? root.features : [root];
    if (!Array.isArray(features)) throw Error(invalid);
    for (const feature of features) {
      const geom = feature?.type === 'Feature' ? feature.geometry : feature;
      const lines =
        geom?.type === 'LineString'
          ? [geom.coordinates]
          : geom?.type === 'MultiLineString'
            ? geom.coordinates
            : [];
      if (!Array.isArray(lines)) throw Error(invalid);
      for (const line of lines) {
        if (!Array.isArray(line)) throw Error(invalid);
        add(
          feature?.properties?.name,
          line.map((p: unknown) => {
            if (!Array.isArray(p)) throw Error(invalid);
            return point(p[0], p[1]);
          }),
        );
      }
    }
  } else {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('外部定義を含むXMLは読み込めません。');
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const elements = (tag: string) => Array.from(xml.getElementsByTagNameNS('*', tag));
    const child = (e: Element, tag: string) => Array.from(e.children).find((c) => c.localName === tag);
    if (elements('parsererror').length) throw Error(invalid);
    if (xml.documentElement.localName === 'gpx') {
      for (const line of [...elements('trkseg'), ...elements('rte')]) {
        const segment = line.localName === 'trkseg';
        const parent = segment ? line.parentElement : line;
        const points = Array.from(line.children).filter(
          (p) => p.localName === (segment ? 'trkpt' : 'rtept'),
        );
        add(
          parent && child(parent, 'name')?.textContent,
          points.map((p) => point(Number(p.getAttribute('lon')), Number(p.getAttribute('lat')))),
        );
      }
    } else if (xml.documentElement.localName === 'kml') {
      for (const line of [...elements('LineString'), ...elements('Track')]) {
        let owner: Element | null = line;
        while (owner && owner.localName !== 'Placemark') owner = owner.parentElement;
        const coordinates =
          line.localName === 'Track'
            ? Array.from(line.children)
                .filter((p) => p.localName === 'coord')
                .map((p) => p.textContent?.trim().split(/\s+/) ?? [])
            : (child(line, 'coordinates')
                ?.textContent?.trim()
                .split(/\s+/)
                .map((p) => p.split(',')) ?? []);
        add(
          owner && child(owner, 'name')?.textContent,
          coordinates.map(([lng, lat]) => point(Number(lng), Number(lat))),
        );
      }
    } else throw Error(invalid);
  }
  if (!tracks.length)
    throw Error('走行できる線が見つかりません。2点以上の軌跡を含むファイルを選んでください。');
  return tracks;
}

export async function readTracks(file: File) {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!['gpx', 'kml', 'kmz', 'geojson', 'json'].includes(ext))
    throw Error('GPX・KML・KMZ・GeoJSONファイルを選んでください。');
  if (file.size > fileLimit) throw Error(sizeError);
  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  if (ext === 'kmz') {
    // Extract only the main document. Ignore images, external links and embedded styles.
    let selected = false;
    const members = unzipSync(bytes, {
      filter: (f) => {
        if (selected || !f.name.toLowerCase().endsWith('.kml')) return false;
        if (f.originalSize > fileLimit || !f.originalSize) throw Error(sizeError);
        selected = true;
        return true;
      },
    });
    bytes = Object.values(members)[0];
    if (!bytes) throw Error('KMZ内にKMLがありません。');
  }
  if (bytes.length > fileLimit) throw Error(sizeError);
  return parseTracks(new TextDecoder().decode(bytes), ext);
}

export function importedPlan(track: Track, reverse: boolean, alignToRoad: boolean): RoutePlan {
  const geometry = reverse ? [...track.points].reverse() : track.points;
  const last = geometry.length - 1;
  const cumulativeDistances = [0];
  for (let i = 1; i <= last; i++) {
    const gap = distanceMeters(geometry[i - 1], geometry[i]);
    if (gap > 1000)
      throw Error('1kmを超える点の間隔があります。道路に沿った詳細な軌跡を選んでください。');
    cumulativeDistances.push(cumulativeDistances[i - 1] + gap);
  }
  const totalDistanceMeters = cumulativeDistances[last];
  if (totalDistanceMeters < 10) throw Error('10m以上の経路を選んでください。');
  const steps: NavStep[] = [];
  function add(
    i: number,
    type: NavStep['maneuverType'],
    [modifier, message]: [NavStep['modifier'], string],
  ) {
    const prev = steps.at(-1);
    if (prev) {
      prev.shapeEndIndex = i;
      prev.distanceMeters = cumulativeDistances[i] - cumulativeDistances[prev.shapeStartIndex];
      prev.durationSeconds = (prev.distanceMeters * 3.6) / 40;
    }
    steps.push({
      index: steps.length,
      maneuverType: type,
      modifier,
      instructionJa: message,
      voiceTextJa: message,
      roadName: track.name,
      location: geometry[i],
      shapeStartIndex: i,
      shapeEndIndex: i,
      distanceMeters: 0,
      durationSeconds: 0,
    });
  }
  add(0, 'depart', ['straight', '読み込んだルートを進みます']);
  // Estimate turns over a short baseline, suppressing clusters caused by GPS jitter.
  let before = 0,
    after = 1;
  let candidate = 0,
    angle = 0;
  for (let i = 1; i < last; i++) {
    const d = cumulativeDistances[i];
    while (cumulativeDistances[before + 1] <= d - 12) before++;
    while (after < last && cumulativeDistances[after] < d + 12) after++;
    if (candidate && d - cumulativeDistances[candidate] >= 25) {
      add(candidate, 'turn', turn(angle));
      candidate = 0;
      angle = 0;
    }
    if (d < 10 || totalDistanceMeters - d < 10) continue;
    const delta = turnAngle(geometry[before], geometry[i], geometry[after]);
    if (Math.abs(delta) >= 45 && Math.abs(delta) > Math.abs(angle)) {
      candidate = i;
      angle = delta;
    }
  }
  if (candidate) add(candidate, 'turn', turn(angle));
  add(last, 'arrive', ['straight', 'ルートの終点です']);
  return {
    id: 'import-' + Date.now(),
    provider: 'import',
    preference: 'recommended',
    alignToRoad,
    origin: { coord: geometry[0], label: 'ルートの始点' },
    destination: { coord: geometry[last], label: 'ルートの終点' },
    geometry,
    cumulativeDistances,
    totalDistanceMeters,
    totalDurationSeconds: (totalDistanceMeters * 3.6) / 40,
    steps,
    hasHighway: false,
    hasToll: false,
  };
}
