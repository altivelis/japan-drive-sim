import { OSRM_URL, VALHALLA_URL } from '../../config/constants';
import type {
  GeoCoord,
  LaneHint,
  ManeuverModifier,
  ManeuverType,
  NamedLocation,
  NavStep,
  RoutePlan,
  RoutePreference,
  TurnDirection,
} from '../../types';
import { decodePolyline, distanceMeters, formatDistanceJa } from '../../utils/geo';

function hasJapaneseChars(s: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(s);
}

/**
 * Clean bilingual OSM road names like "246/玉川通り/Tamagawa Street/一般国道246号/National Highway Route 246"
 * into concise Japanese car-navi labels: "国道246号（玉川通り）".
 */
function cleanJapaneseRoadNames(names?: string[]): string {
  if (!names || names.length === 0) return '';
  const jaNames = names.filter((n) => hasJapaneseChars(n));
  const refs = names.filter((n) => /^[0-9A-Za-z-]+$/.test(n) && n.length <= 5);
  const picked: string[] = [];
  for (const n of jaNames) {
    const clean = n.replace(/^一般国道/, '国道').trim();
    if (!picked.some((p) => p.includes(clean) || clean.includes(p))) {
      picked.push(clean);
    }
    if (picked.length >= 2) break;
  }
  if (picked.length > 0) return picked.join('・');
  if (refs.length > 0) return `${refs[0]}号線`;
  return names[0];
}

function mapValhallaManeuver(vType: number): {
  type: ManeuverType;
  modifier: ManeuverModifier;
  actionJa: string;
} {
  // Valhalla maneuver type codes: https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/#trip-legs-and-maneuvers
  switch (vType) {
    case 1:
    case 2:
    case 3:
      return { type: 'depart', modifier: 'straight', actionJa: '出発します' };
    case 4:
    case 5:
    case 6:
      return { type: 'arrive', modifier: 'straight', actionJa: '目的地に到着します' };
    case 7:
    case 8:
      return { type: 'continue', modifier: 'straight', actionJa: '道なり直進です' };
    case 9:
      return { type: 'turn', modifier: 'slight_right', actionJa: '斜め右方向です' };
    case 10:
      return { type: 'turn', modifier: 'right', actionJa: '右折です' };
    case 11:
      return { type: 'turn', modifier: 'sharp_right', actionJa: '大きく右折です' };
    case 12:
    case 13:
      return { type: 'turn', modifier: 'uturn', actionJa: 'Uターンです' };
    case 14:
      return { type: 'turn', modifier: 'sharp_left', actionJa: '大きく左折です' };
    case 15:
      return { type: 'turn', modifier: 'left', actionJa: '左折です' };
    case 16:
      return { type: 'turn', modifier: 'slight_left', actionJa: '斜め左方向です' };
    case 17:
      return { type: 'ramp', modifier: 'straight', actionJa: 'ランプへ進入します' };
    case 18:
      return { type: 'ramp', modifier: 'slight_right', actionJa: '右側のランプへ進みます' };
    case 19:
      return { type: 'ramp', modifier: 'slight_left', actionJa: '左側のランプへ進みます' };
    case 20:
      return { type: 'ramp', modifier: 'slight_right', actionJa: '右側の出口へ出ます' };
    case 21:
      return { type: 'ramp', modifier: 'slight_left', actionJa: '左側の出口へ出ます' };
    case 22:
      return { type: 'fork', modifier: 'straight', actionJa: '分岐を直進です' };
    case 23:
      return { type: 'fork', modifier: 'slight_right', actionJa: '分岐を右方向です' };
    case 24:
      return { type: 'fork', modifier: 'slight_left', actionJa: '分岐を左方向です' };
    case 25:
      return { type: 'merge', modifier: 'straight', actionJa: '合流します' };
    case 26:
    case 27:
      return { type: 'roundabout', modifier: 'left', actionJa: '環状交差点を通過します' };
    case 38:
      return { type: 'merge', modifier: 'slight_right', actionJa: '右車線へ合流します' };
    case 39:
      return { type: 'merge', modifier: 'slight_left', actionJa: '左車線へ合流します' };
    default:
      return { type: 'continue', modifier: 'straight', actionJa: '道なりです' };
  }
}

function buildCumulativeDistances(geometry: GeoCoord[]): number[] {
  const cum: number[] = new Array(geometry.length);
  cum[0] = 0;
  for (let i = 1; i < geometry.length; i++) {
    cum[i] = cum[i - 1] + distanceMeters(geometry[i - 1], geometry[i]);
  }
  return cum;
}

function buildSyntheticLaneHints(modifier: ManeuverModifier, isMajorRoad: boolean): LaneHint[] | undefined {
  if (!isMajorRoad) return undefined;
  if (modifier === 'right' || modifier === 'sharp_right') {
    return [
      { directions: ['left', 'through'], recommended: false },
      { directions: ['through'], recommended: false },
      { directions: ['right'], recommended: true },
    ];
  }
  if (modifier === 'left' || modifier === 'sharp_left') {
    return [
      { directions: ['left'], recommended: true },
      { directions: ['through'], recommended: false },
      { directions: ['through', 'right'], recommended: false },
    ];
  }
  if (modifier === 'slight_right') {
    return [
      { directions: ['through'], recommended: false },
      { directions: ['slight_right'], recommended: true },
    ];
  }
  if (modifier === 'slight_left') {
    return [
      { directions: ['slight_left'], recommended: true },
      { directions: ['through'], recommended: false },
    ];
  }
  return undefined;
}

interface ValhallaManeuver {
  type: number;
  instruction: string;
  street_names?: string[];
  begin_street_names?: string[];
  time: number;
  length: number;
  begin_shape_index: number;
  end_shape_index: number;
  sign?: {
    exit_branch_elements?: Array<{ text: string }>;
    exit_toward_elements?: Array<{ text: string }>;
  };
}

interface ValhallaResponse {
  trip: {
    summary: {
      length: number;
      time: number;
      has_toll?: boolean;
      has_highway?: boolean;
    };
    legs: Array<{
      shape: string;
      maneuvers: ValhallaManeuver[];
    }>;
  };
}

async function fetchValhallaRoute(
  origin: NamedLocation,
  destination: NamedLocation,
  preference: RoutePreference,
  headingDeg?: number,
): Promise<RoutePlan> {
  const autoOptions =
    preference === 'local'
      ? { use_highways: 0.05, use_tolls: 0.0 }
      : preference === 'highway'
        ? { use_highways: 1.0, use_tolls: 1.0 }
        : { use_highways: 0.65, use_tolls: 0.45 };

  const startLoc: Record<string, unknown> = {
    lat: origin.coord.lat,
    lon: origin.coord.lng,
  };
  if (typeof headingDeg === 'number' && Number.isFinite(headingDeg)) {
    startLoc.heading = Math.round(((headingDeg % 360) + 360) % 360);
    startLoc.heading_tolerance = 65;
  }

  const res = await fetch(VALHALLA_URL, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      locations: [
        startLoc,
        { lat: destination.coord.lat, lon: destination.coord.lng },
      ],
      costing: 'auto',
      costing_options: { auto: autoOptions },
      language: 'ja-JP',
      units: 'kilometers',
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`Valhalla routing failed (${res.status})`);
  }

  const data = (await res.json()) as ValhallaResponse;
  const leg = data.trip?.legs?.[0];
  if (!leg || !leg.shape) {
    throw new Error('Valhalla returned empty route');
  }

  const geometry = decodePolyline(leg.shape, 6);
  const cumulativeDistances = buildCumulativeDistances(geometry);

  const steps: NavStep[] = leg.maneuvers.map((m, idx) => {
    const mapped = mapValhallaManeuver(m.type);
    const roadName =
      cleanJapaneseRoadNames(m.street_names) ||
      cleanJapaneseRoadNames(m.begin_street_names) ||
      '一般道';
    const toward = m.sign?.exit_toward_elements?.[0]?.text;
    const towardClean = toward ? cleanJapaneseRoadNames([toward]) : '';
    const distM = Math.round(m.length * 1000);

    let instructionJa: string;
    let voiceTextJa: string;
    if (mapped.type === 'depart') {
      instructionJa = `${roadName} を出発（${formatDistanceJa(distM)}）`;
      voiceTextJa = `${roadName}から案内を開始します。`;
    } else if (mapped.type === 'arrive') {
      instructionJa = `${destination.label} 周辺に到着`;
      voiceTextJa = `目的地、${destination.label}周辺に到着しました。お疲れさまでした。`;
    } else {
      const targetStr = towardClean
        ? `${towardClean}方面へ `
        : roadName !== '一般道'
          ? `${roadName}へ `
          : '';
      instructionJa = `${targetStr}${mapped.actionJa}`;
      voiceTextJa = `${targetStr}${mapped.actionJa}`;
    }

    const startIdx = Math.max(0, Math.min(geometry.length - 1, m.begin_shape_index));
    const endIdx = Math.max(startIdx, Math.min(geometry.length - 1, m.end_shape_index));
    const isMajor = roadName.includes('国道') || roadName.includes('通り') || roadName.includes('号');

    return {
      index: idx,
      maneuverType: mapped.type,
      modifier: mapped.modifier,
      location: geometry[startIdx],
      shapeStartIndex: startIdx,
      shapeEndIndex: endIdx,
      distanceMeters: distM,
      durationSeconds: Math.round(m.time),
      roadName,
      instructionJa,
      voiceTextJa,
      lanes: buildSyntheticLaneHints(mapped.modifier, isMajor),
    };
  });

  const totalDistanceMeters =
    cumulativeDistances[cumulativeDistances.length - 1] ||
    Math.round(data.trip.summary.length * 1000);

  return {
    id: `valhalla:${Date.now()}`,
    origin,
    destination,
    preference,
    provider: 'valhalla',
    geometry,
    cumulativeDistances,
    totalDistanceMeters,
    totalDurationSeconds: Math.round(data.trip.summary.time),
    steps,
    hasToll: Boolean(data.trip.summary.has_toll),
    hasHighway: Boolean(data.trip.summary.has_highway),
  };
}

function mapOsrmModifier(mod?: string): { modifier: ManeuverModifier; actionJa: string } {
  switch (mod) {
    case 'left':
      return { modifier: 'left', actionJa: '左折です' };
    case 'sharp left':
      return { modifier: 'sharp_left', actionJa: '大きく左折です' };
    case 'slight left':
      return { modifier: 'slight_left', actionJa: '斜め左方向です' };
    case 'right':
      return { modifier: 'right', actionJa: '右折です' };
    case 'sharp right':
      return { modifier: 'sharp_right', actionJa: '大きく右折です' };
    case 'slight right':
      return { modifier: 'slight_right', actionJa: '斜め右方向です' };
    case 'uturn':
      return { modifier: 'uturn', actionJa: 'Uターンです' };
    default:
      return { modifier: 'straight', actionJa: '直進です' };
  }
}

function mapOsrmTurnIndication(ind: string): TurnDirection {
  switch (ind) {
    case 'left':
    case 'sharp left':
      return 'left';
    case 'slight left':
      return 'slight_left';
    case 'right':
    case 'sharp right':
      return 'right';
    case 'slight right':
      return 'slight_right';
    case 'uturn':
      return 'uturn';
    case 'straight':
      return 'through';
    default:
      return 'none';
  }
}

async function fetchOsrmRoute(
  origin: NamedLocation,
  destination: NamedLocation,
  preference: RoutePreference,
): Promise<RoutePlan> {
  const coords = `${origin.coord.lng},${origin.coord.lat};${destination.coord.lng},${destination.coord.lat}`;
  const url = `${OSRM_URL}/${coords}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`OSRM routing failed (${res.status})`);
  const data = (await res.json()) as {
    routes?: Array<{
      distance: number;
      duration: number;
      geometry: { coordinates: Array<[number, number]> };
      legs: Array<{
        steps: Array<{
          name: string;
          ref?: string;
          distance: number;
          duration: number;
          maneuver: { type: string; modifier?: string; location: [number, number] };
          intersections?: Array<{
            lanes?: Array<{ indications: string[]; valid: boolean }>;
          }>;
        }>;
      }>;
    }>;
  };
  const route = data.routes?.[0];
  if (!route) throw new Error('OSRM returned no routes');

  const geometry: GeoCoord[] = route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
  const cumulativeDistances = buildCumulativeDistances(geometry);

  const osrmSteps = route.legs[0]?.steps ?? [];
  let searchIdx = 0;

  const steps: NavStep[] = osrmSteps.map((s, idx) => {
    const loc: GeoCoord = { lat: s.maneuver.location[1], lng: s.maneuver.location[0] };
    // Match closest geometry vertex monotonically
    let bestIdx = searchIdx;
    let bestD = Infinity;
    for (let gi = searchIdx; gi < geometry.length; gi++) {
      const d = distanceMeters(geometry[gi], loc);
      if (d < bestD) {
        bestD = d;
        bestIdx = gi;
      }
      if (d > bestD + 120 && bestD < 30) break;
    }
    searchIdx = bestIdx;

    const roadName = s.name || (s.ref ? `国道${s.ref}号` : '一般道');
    const mod = mapOsrmModifier(s.maneuver.modifier);
    const mType: ManeuverType =
      s.maneuver.type === 'depart'
        ? 'depart'
        : s.maneuver.type === 'arrive'
          ? 'arrive'
          : s.maneuver.type === 'merge'
            ? 'merge'
            : s.maneuver.type === 'fork'
              ? 'fork'
              : s.maneuver.type === 'roundabout'
                ? 'roundabout'
                : s.maneuver.type.includes('ramp')
                  ? 'ramp'
                  : s.maneuver.type === 'turn'
                    ? 'turn'
                    : 'continue';

    const rawLanes = s.intersections?.[0]?.lanes;
    const lanes: LaneHint[] | undefined = rawLanes?.map((l) => ({
      directions: l.indications.map(mapOsrmTurnIndication),
      recommended: l.valid,
    }));

    const instructionJa =
      mType === 'depart'
        ? `${roadName} を出発`
        : mType === 'arrive'
          ? `${destination.label} 周辺に到着`
          : `${roadName !== '一般道' ? `${roadName}へ ` : ''}${mod.actionJa}`;

    return {
      index: idx,
      maneuverType: mType,
      modifier: mod.modifier,
      location: loc,
      shapeStartIndex: bestIdx,
      shapeEndIndex: Math.min(geometry.length - 1, bestIdx + 1),
      distanceMeters: Math.round(s.distance),
      durationSeconds: Math.round(s.duration),
      roadName,
      instructionJa,
      voiceTextJa: instructionJa,
      lanes,
    };
  });

  return {
    id: `osrm:${Date.now()}`,
    origin,
    destination,
    preference,
    provider: 'osrm',
    geometry,
    cumulativeDistances,
    totalDistanceMeters: Math.round(route.distance),
    totalDurationSeconds: Math.round(route.duration),
    steps,
    hasToll: false,
    hasHighway: false,
  };
}

export async function calculateJapanRoute(
  origin: NamedLocation,
  destination: NamedLocation,
  preference: RoutePreference = 'recommended',
  headingDeg?: number,
): Promise<RoutePlan> {
  try {
    return await fetchValhallaRoute(origin, destination, preference, headingDeg);
  } catch (err) {
    console.warn('Valhalla failed, falling back to OSRM:', err);
    return fetchOsrmRoute(origin, destination, preference);
  }
}
