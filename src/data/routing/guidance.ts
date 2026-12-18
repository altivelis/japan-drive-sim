import { bearingDeg, distanceMeters } from '../../utils/geo';
import type { GeoCoord, ManeuverModifier, NavStep, RoutePlan } from '../../types';
import type { Edge, Journey } from './graph';

export function turnAngle(a: GeoCoord, b: GeoCoord, c: GeoCoord) {
  return ((bearingDeg(b, c) - bearingDeg(a, b) + 540) % 360) - 180;
}

export function turn(angle: number): [ManeuverModifier, string] {
  const right = angle > 0,
    abs = Math.abs(angle);
  if (abs > 158) return ['uturn', 'Uターンします'];
  if (abs < 22) return ['straight', '直進します'];
  if (abs < 55)
    return right ? ['slight_right', '斜め右に進みます'] : ['slight_left', '斜め左に進みます'];
  if (abs > 125) return right ? ['sharp_right', '大きく右折します'] : ['sharp_left', '大きく左折します'];
  return right ? ['right', '右折します'] : ['left', '左折します'];
}

export function buildPlan(
  journey: Journey,
  provider: RoutePlan['provider'],
  points: GeoCoord[],
  path: Edge[],
  adjacency: Edge[][],
): RoutePlan {
  const { origin, destination, preference } = journey;
  const geometry = [points[path[0].from], ...path.map((edge) => points[edge.to])];
  const cumulativeDistances = [0],
    times = [0],
    steps: NavStep[] = [];
  for (const [i, edge] of path.entries()) {
    cumulativeDistances.push(cumulativeDistances[i] + distanceMeters(geometry[i], geometry[i + 1]));
    times.push(times[i] + edge.seconds);
  }
  function add(
    i: number,
    maneuverType: NavStep['maneuverType'],
    modifier: ManeuverModifier,
    action: string,
  ) {
    const previous = steps.at(-1);
    if (previous) {
      previous.shapeEndIndex = i;
      previous.distanceMeters = cumulativeDistances[i] - cumulativeDistances[previous.shapeStartIndex];
      previous.durationSeconds = times[i] - times[previous.shapeStartIndex];
    }
    const roadName = path[i]?.way.name || (path[i]?.way.road === 'motorway' ? '高速道路' : '一般道');
    const instructionJa = !path[i]?.way.name
      ? action
      : maneuverType === 'depart'
        ? roadName + 'を進みます'
        : maneuverType === 'ramp'
          ? roadName + '方面の' + action
          : roadName + 'へ' + action;
    steps.push({
      index: steps.length,
      maneuverType,
      modifier,
      location: geometry[i],
      shapeStartIndex: i,
      shapeEndIndex: i,
      distanceMeters: 0,
      durationSeconds: 0,
      roadName,
      instructionJa,
      voiceTextJa: instructionJa,
    });
  }
  add(0, 'depart', 'straight', '出発します');
  for (let i = 1; i < path.length; i++) {
    const edge = path[i],
      prev = path[i - 1],
      way = edge.way;
    const ramp = way.ramp && !prev.way.ramp;
    const merge = !way.ramp && prev.way.ramp && way.road === 'motorway';
    // Ignore hairpins and bends with no alternative exit.
    const junction = adjacency[edge.from].some(
      (other) => other.to !== edge.to && other.to !== prev.from,
    );
    if (!ramp && !merge && !junction) continue;
    const angle = turnAngle(geometry[i - 1], geometry[i], geometry[i + 1]);
    const [modifier, action] = turn(angle);
    if (ramp)
      add(i, 'ramp', modifier, prev.way.road === 'motorway' ? '出口に進みます' : 'ランプに進みます');
    else if (merge) add(i, 'merge', modifier, '合流します');
    else if (Math.abs(angle) >= 32) add(i, 'turn', modifier, action);
  }
  add(path.length, 'arrive', 'straight', '目的地周辺です');
  return {
    id: provider + '-' + Date.now(),
    provider,
    origin,
    destination,
    preference,
    geometry,
    cumulativeDistances,
    totalDistanceMeters: cumulativeDistances[path.length],
    totalDurationSeconds: times[path.length],
    steps,
    hasToll: path.some((e) => e.way.toll),
    hasHighway: path.some((e) => e.way.road === 'motorway'),
  };
}
