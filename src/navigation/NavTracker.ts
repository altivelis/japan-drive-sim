import type { GeoCoord, NavProgress, RoutePlan } from '../types';
import { distanceMeters, metersPerDegreeLat, metersPerDegreeLng } from '../utils/geo';
import { VoiceGuide } from './VoiceGuide';

interface SegmentProjection {
  segIndex: number;
  t: number; // 0..1 along geom[segIndex] -> geom[segIndex+1]
  distMeters: number;
  traveledMeters: number;
  projectedCoord: GeoCoord;
}

/**
 * Exact point-to-segment projection in local tangent meters around `carGeo`.
 * Solves false off-route bugs on long straight roads where polyline vertices are 200m+ apart.
 */
function projectOntoSegment(
  carGeo: GeoCoord,
  a: GeoCoord,
  b: GeoCoord,
  segIndex: number,
  cumA: number,
  cumB: number,
  mLat: number,
  mLng: number,
): SegmentProjection {
  const ax = (a.lng - carGeo.lng) * mLng;
  const ay = (a.lat - carGeo.lat) * mLat;
  const bx = (b.lng - carGeo.lng) * mLng;
  const by = (b.lat - carGeo.lat) * mLat;

  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;

  let t = 0;
  if (abLenSq > 1e-6) {
    // Car is at (0, 0), so vector A->Car is (-ax, -ay)
    t = Math.max(0, Math.min(1, (-ax * abx - ay * aby) / abLenSq));
  }

  const px = ax + abx * t;
  const py = ay + aby * t;
  const distMeters = Math.hypot(px, py);

  const segLen = cumB - cumA;
  const traveledMeters = cumA + segLen * t;
  const projectedCoord: GeoCoord = {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
  };

  return { segIndex, t, distMeters, traveledMeters, projectedCoord };
}

export class NavTracker {
  public readonly voice = new VoiceGuide();
  private route: RoutePlan | null = null;
  private closestSegIndex = 0;
  private lastTraveledMeters = 0;
  private offRouteSec = 0;
  private segments: Array<{
    first: number;
    end: number;
    south: number;
    north: number;
    west: number;
    east: number;
  }> = [];
  private rerouting = false;
  private arrived = false;
  private retrySeconds = 0;

  setRoute(route: RoutePlan | null, announce = true): void {
    this.route = route;
    // Long GPX tracks can contain tens of thousands of points. Index short runs
    // of segments so driving off the line doesn't require projecting every point.
    this.segments = [];
    const points = route?.geometry ?? [];
    for (let first = 0; first < points.length - 1; first += 128) {
      const end = Math.min(first + 128, points.length - 1);
      let south = Infinity,
        north = -Infinity,
        west = Infinity,
        east = -Infinity;
      for (let i = first; i <= end; i++) {
        south = Math.min(south, points[i].lat);
        north = Math.max(north, points[i].lat);
        west = Math.min(west, points[i].lng);
        east = Math.max(east, points[i].lng);
      }
      this.segments.push({ first, end, south, north, west, east });
    }
    this.retrySeconds = 0;
    this.closestSegIndex = 0;
    this.lastTraveledMeters = 0;
    this.offRouteSec = 0;
    this.rerouting = false;
    this.arrived = false;
    this.voice.reset();
    if (route && announce) {
      const firstAction = route.steps[1] ?? route.steps[0];
      if (firstAction) {
        this.voice.speakOnce(`${route.id}:start`, `${route.destination.label}までの案内を開始します。`);
      }
    }
  }

  setRerouting(flag: boolean): void {
    if (this.rerouting && !flag) this.retrySeconds = 25;
    this.rerouting = flag;
    if (flag) {
      this.voice.speak('ルートから外れました。再検索します。');
    }
  }

  jumpToGeometryIndex(idx: number): void {
    if (!this.route) return;
    const clamped = Math.max(0, Math.min(this.route.geometry.length - 2, idx));
    this.closestSegIndex = clamped;
    this.lastTraveledMeters = this.route.cumulativeDistances[clamped] ?? 0;
    this.retrySeconds = 0;
    this.offRouteSec = 0;
    this.arrived = false;
    this.voice.reset();
  }

  getRoute(): RoutePlan | null {
    return this.route;
  }

  getLastTraveledMeters(): number {
    return this.lastTraveledMeters;
  }

  update(carGeo: GeoCoord, dt: number, onRequestReroute?: () => void, headingDeg?: number): NavProgress {
    if (!this.route || this.route.geometry.length < 2) {
      return {
        active: false,
        currentStepIndex: 0,
        nextStep: null,
        followingStep: null,
        distanceToNextStepM: 0,
        remainingDistanceM: 0,
        remainingDurationS: 0,
        offRoute: false,
        rerouting: false,
        arrived: false,
        progressRatio: 0,
        closestRouteIndex: 0,
      };
    }

    const geom = this.route.geometry;
    const cum = this.route.cumulativeDistances;
    const maxSeg = geom.length - 2;
    const mLat = metersPerDegreeLat();
    const mLng = metersPerDegreeLng(carGeo.lat);

    // Local window scan first (forward-biased for loops/overpasses)
    const winStart = Math.max(0, this.closestSegIndex - 8);
    const winEnd = Math.min(maxSeg, this.closestSegIndex + 70);
    let best: SegmentProjection | null = null;

    let bestScore = Infinity;
    const score = (p: SegmentProjection) => {
      const a = geom[p.segIndex],
        b = geom[p.segIndex + 1];
      const angle = Math.atan2((b.lng - a.lng) * mLng, (b.lat - a.lat) * mLat);
      const direction =
        headingDeg == null ? 0 : 4 * (1 - Math.cos(angle - (headingDeg * Math.PI) / 180));
      const jump = Math.abs(p.traveledMeters - this.lastTraveledMeters);
      return p.distMeters + direction + Math.min(15, jump * 0.05);
    };
    for (let i = winStart; i <= winEnd; i++) {
      const proj = projectOntoSegment(
        carGeo,
        geom[i],
        geom[i + 1],
        i,
        cum[i] ?? 0,
        cum[i + 1] ?? 0,
        mLat,
        mLng,
      );
      const cost = score(proj);
      if (cost < bestScore) {
        bestScore = cost;
        best = proj;
      }
    }

    // If outside close corridor, scan full route so we never lose track
    if (!best || best.distMeters > 28) {
      for (const block of this.segments) {
        if (
          Math.max(block.south - carGeo.lat, carGeo.lat - block.north) * mLat > bestScore ||
          Math.max(block.west - carGeo.lng, carGeo.lng - block.east) * mLng > bestScore
        )
          continue;
        for (let i = block.first; i < block.end; i++) {
          if (i >= winStart && i <= winEnd) continue;
          const proj = projectOntoSegment(
            carGeo,
            geom[i],
            geom[i + 1],
            i,
            cum[i],
            cum[i + 1],
            mLat,
            mLng,
          );
          const cost = score(proj);
          if (cost < bestScore) {
            bestScore = cost;
            best = proj;
          }
        }
      }
    }

    const activeProj = best!;
    this.closestSegIndex = activeProj.segIndex;
    this.lastTraveledMeters = activeProj.traveledMeters;

    // True perpendicular off-route check (65m corridor accounts for wide Japanese avenues & highway ramps)
    this.retrySeconds = Math.max(0, this.retrySeconds - dt);
    const offRoute = activeProj.distMeters > 65;
    if (offRoute && !this.arrived && this.route.provider !== 'import') {
      this.offRouteSec += dt;
      if (this.offRouteSec > 4.0 && !this.rerouting && !this.retrySeconds) {
        this.offRouteSec = 0;
        onRequestReroute?.();
      }
    } else {
      this.offRouteSec = 0;
    }

    const traveledM = activeProj.traveledMeters;
    const totalM = Math.max(1, this.route.totalDistanceMeters);
    const remainingDistanceM = Math.max(0, totalM - traveledM);
    const progressRatio = Math.max(0, Math.min(1, traveledM / totalM));
    const remainingDurationS = Math.round(this.route.totalDurationSeconds * (1 - progressRatio));

    // Determine next upcoming maneuver step smoothly using continuous traveledM
    let nextStepIdx = 1,
      lastStep = this.route.steps.length - 1;
    while (nextStepIdx < lastStep) {
      const mid = Math.floor((nextStepIdx + lastStep) / 2);
      if (cum[this.route.steps[mid].shapeStartIndex] > traveledM + 1) lastStep = mid;
      else nextStepIdx = mid + 1;
    }

    const nextStep =
      this.route.steps[nextStepIdx] ?? this.route.steps[this.route.steps.length - 1] ?? null;
    const followingStep = this.route.steps[nextStepIdx + 1] ?? null;
    const nextStepDistAlong = nextStep ? (cum[nextStep.shapeStartIndex] ?? totalM) : totalM;
    const distanceToNextStepM = Math.max(0, nextStepDistAlong - traveledM);

    // Arrival check
    const distToGoal = distanceMeters(carGeo, geom[geom.length - 1]);
    if (distToGoal < 30 && progressRatio > 0.7) {
      if (!this.arrived) {
        this.arrived = true;
        this.voice.speakOnce(
          `${this.route.id}:arrive`,
          `目的地、${this.route.destination.label}周辺に到着しました。お疲れさまでした。`,
        );
      }
    }

    // Trigger Japanese voice cues at 450m, 150m, 40m
    if (nextStep && !this.arrived && !offRoute) {
      if (nextStep.maneuverType !== 'arrive' && nextStep.maneuverType !== 'depart') {
        if (distanceToNextStepM <= 480 && distanceToNextStepM > 280) {
          this.voice.speakOnce(
            `${this.route.id}:step:${nextStep.index}:500`,
            `およそ500メートル先、${nextStep.voiceTextJa}`,
          );
        } else if (distanceToNextStepM <= 170 && distanceToNextStepM > 70) {
          this.voice.speakOnce(
            `${this.route.id}:step:${nextStep.index}:150`,
            `およそ150メートル先、${nextStep.voiceTextJa}`,
          );
        } else if (distanceToNextStepM <= 45) {
          this.voice.speakOnce(
            `${this.route.id}:step:${nextStep.index}:now`,
            `まもなく、${nextStep.voiceTextJa}`,
          );
        }
      }
    }

    return {
      active: true,
      currentStepIndex: nextStepIdx,
      nextStep,
      followingStep,
      distanceToNextStepM,
      remainingDistanceM,
      remainingDurationS,
      offRoute,
      rerouting: this.rerouting,
      arrived: this.arrived,
      progressRatio,
      closestRouteIndex: activeProj.segIndex,
    };
  }
}
