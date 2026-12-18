import TinyQueue from 'tinyqueue';
import type { GeoCoord, RoadClass, RoutePlan } from '../../types';
import { bearingDeg, clamp, distanceMeters, metersPerDegreeLng } from '../../utils/geo';
import { buildPlan, turnAngle } from './guidance';

export type Journey = Pick<RoutePlan, 'origin' | 'destination' | 'preference'> & { headingDeg?: number };
export type Way = {
  id: number;
  road: RoadClass;
  name: string;
  oneway: boolean;
  ramp: boolean;
  toll: boolean;
  speed: number;
  line: number[];
};
type Rule = { via: number; from: number; to: number; only: boolean; uturn: boolean };
// Pairs of E7 latitude/longitude. Indices identify OSM nodes, even at grade-separated crossings.
export type Graph = { points: number[]; ways: Way[]; rules: Rule[] };
export interface Edge {
  from: number;
  to: number;
  way: Way;
  seconds: number;
  cost: number;
}
export class RouteError extends Error {}
const speeds: Record<RoadClass, number> = {
  motorway: 90,
  trunk: 52,
  primary: 44,
  secondary: 36,
  tertiary: 30,
  minor: 22,
  service: 12,
};

function snap(points: GeoCoord[], ways: Way[], p: GeoCoord, limit: number, heading?: number) {
  const scale = metersPerDegreeLng(p.lat);
  const candidates: { score: number; from: number; to: number; fraction: number }[] = [];
  for (const way of ways) {
    for (let i = 1; i < way.line.length; i++) {
      const a = points[way.line[i - 1]],
        b = points[way.line[i]];
      const dx = (b.lng - a.lng) * scale,
        dy = (b.lat - a.lat) * 111320;
      const length2 = dx * dx + dy * dy;
      if (!length2) continue;
      const x = (p.lng - a.lng) * scale,
        y = (p.lat - a.lat) * 111320;
      const t = clamp((x * dx + y * dy) / length2, 0, 1);
      const d = Math.hypot(x - dx * t, y - dy * t);
      if (d > 250 || d >= (candidates[limit - 1]?.score ?? Infinity)) continue;
      // Avoid starting on a viaduct when the pin is on the street below.
      let penalty = way.road === 'service' ? 40 : way.road === 'motorway' && heading == null ? 35 : 0;
      if (heading != null) {
        const cos = Math.cos(((bearingDeg(a, b) - heading) * Math.PI) / 180);
        penalty += 15 * (1 - (way.oneway ? cos : Math.abs(cos)));
      }
      const score = d + penalty;
      if (score >= (candidates[limit - 1]?.score ?? Infinity)) continue;
      candidates.push({ score, from: way.line[i - 1], to: way.line[i], fraction: t });
      candidates.sort((a, b) => a.score - b.score);
      if (candidates.length > limit) candidates.pop();
    }
  }
  if (!candidates.length)
    throw new RouteError('周辺250m以内に走行できる道路がありません。道路上にピンを置いてください。');
  return candidates.filter((c) => c.score - candidates[0].score <= 70);
}

// Insert both projections into the same segment in order, preserving one-way access.
function network(graph: Graph, journey: Journey, approximate: boolean) {
  const points: GeoCoord[] = [];
  for (let i = 0; i < graph.points.length; i += 2)
    points.push({ lat: graph.points[i] / 1e7, lng: graph.points[i + 1] / 1e7 });
  // Map tiles can contain disconnected fragments. Keep nearby alternatives with a
  // strong distance penalty, but never use a different street to bypass an OSM rule.
  const limit =
    approximate && distanceMeters(journey.origin.coord, journey.destination.coord) > 500 ? 6 : 1;
  const cuts = new Map<number, { t: number; id: number }[]>();
  const key = (a: number, b: number) => Math.min(a, b) * pointsCount + Math.max(a, b);
  const pointsCount = points.length;
  function project(p: GeoCoord, heading?: number) {
    const options = new Map<number, number>();
    for (const { from, to, fraction: t, score } of snap(points, graph.ways, p, limit, heading)) {
      const a = points[from],
        b = points[to],
        length = distanceMeters(a, b);
      let id = t * length < 0.1 ? from : (1 - t) * length < 0.1 ? to : -1;
      if (id === -1) {
        const k = key(from, to),
          parts = cuts.get(k) ?? [];
        const fraction = from < to ? t : 1 - t;
        id = parts.find((part) => Math.abs(part.t - fraction) * length < 0.1)?.id ?? -1;
        if (id === -1) {
          id = points.push({ lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) }) - 1;
          parts.push({ t: fraction, id });
          parts.sort((a, b) => a.t - b.t);
          cuts.set(k, parts);
        }
      }
      if (!options.has(id)) options.set(id, score * 5);
    }
    return options;
  }
  const starts = project(journey.origin.coord, journey.headingDeg),
    goals = project(journey.destination.coord);
  const start = starts.keys().next().value!,
    goal = goals.keys().next().value!;
  if (distanceMeters(points[start], points[goal]) < 1)
    throw new RouteError('出発地と目的地が近すぎます。ピンを離してください。');
  const adjacency: Edge[][] = Array.from({ length: points.length }, () => []);
  for (const way of graph.ways) {
    const kmh = Math.min(110, way.speed || Infinity, way.ramp ? 35 : speeds[way.road]);
    const fast = way.road === 'motorway' || way.toll;
    const weight =
      journey.preference === 'local' && fast
        ? 8
        : journey.preference === 'highway' && !fast
          ? 1.65
          : way.road === 'service'
            ? 2
            : 1;
    function connect(from: number, to: number) {
      if (from === to) return;
      const seconds = (distanceMeters(points[from], points[to]) * 3.6) / kmh;
      const cost = seconds * weight;
      adjacency[from].push({ from, to, way, seconds, cost });
      if (!way.oneway) adjacency[to].push({ from: to, to: from, way, seconds, cost });
    }
    for (let i = 1; i < way.line.length; i++) {
      const a = way.line[i - 1],
        b = way.line[i];
      let prev = a;
      const middle = cuts.get(key(a, b));
      if (middle)
        for (const c of a < b ? middle : [...middle].reverse()) {
          connect(prev, c.id);
          prev = c.id;
        }
      connect(prev, b);
    }
  }
  return { points, starts, goals, adjacency };
}

function prohibited(rules: Rule[] | undefined, previous: Edge, next: Edge) {
  if (!rules) return false;
  let restricted = false;
  for (const rule of rules) {
    if (rule.from !== previous.way.id) continue;
    const match =
      rule.to === next.way.id && (rule.from !== rule.to || rule.uturn === (previous.from === next.to));
    if (!rule.only && match) return true;
    if (rule.only) {
      if (match) return false;
      restricted = true;
    }
  }
  return restricted;
}

interface State {
  edge: Edge;
  cost: number;
  estimate: number;
  previous?: State;
}
export function findRoute(
  graph: Graph,
  journey: Journey,
  provider: RoutePlan['provider'] = 'osm',
): RoutePlan {
  const { points, starts, goals, adjacency } = network(graph, journey, provider === 'vector');
  const target = points[goals.keys().next().value!];
  const radius = Math.max(...Array.from(goals.keys(), (node) => distanceMeters(points[node], target)));
  const rules = new Map<number, Rule[]>();
  for (const rule of graph.rules) {
    if (!rules.has(rule.via)) rules.set(rule.via, []);
    rules.get(rule.via)!.push(rule);
  }
  // Incoming edges are separate A* states because turn restrictions depend on the approach.
  const best = new Map<Edge, number>(),
    open = new TinyQueue<State>([], (a, b) => a.estimate - b.estimate);
  function visit(edge: Edge, previous?: State) {
    const { from, to, way } = edge;
    let cost = (previous?.cost ?? starts.get(from)!) + edge.cost;
    if (previous) {
      const incoming = previous.edge;
      if (prohibited(rules.get(from), incoming, edge)) return;
      if (incoming.from === to) return;
      if (incoming.way.id !== way.id) {
        const angle = Math.abs(turnAngle(points[incoming.from], points[from], points[to]));
        if (angle > 35) cost += angle > 135 ? 25 : 6;
        if (way.road === 'motorway' && incoming.way.road !== 'motorway')
          cost += journey.preference === 'highway' ? 8 : 55;
      }
    } else if (journey.headingDeg != null) {
      cost +=
        45 *
        (1 - Math.cos(((bearingDeg(points[from], points[to]) - journey.headingDeg) * Math.PI) / 180));
    }
    if (cost >= (best.get(edge) ?? Infinity)) return;
    best.set(edge, cost);
    const estimate = cost + (Math.max(0, distanceMeters(points[to], target) - radius) * 3.6) / 110;
    open.push({ edge, cost, estimate, previous });
  }
  for (const start of starts.keys()) for (const edge of adjacency[start]) visit(edge);
  let finish: State | undefined,
    total = Infinity;
  while (open.length) {
    const state = open.pop()!;
    if (best.get(state.edge) !== state.cost) continue;
    if (state.estimate >= total) break;
    const penalty = goals.get(state.edge.to);
    if (penalty != null && state.cost + penalty < total) {
      finish = state;
      total = state.cost + penalty;
    }
    for (const edge of adjacency[state.edge.to]) visit(edge, state);
  }
  if (finish) {
    const path: Edge[] = [];
    for (let current: State | undefined = finish; current; current = current.previous)
      path.push(current.edge);
    return buildPlan(journey, provider, points, path.reverse(), adjacency);
  }
  throw new RouteError('道路がつながりません。近くの幹線道路にピンを移して再試行してください。');
}
