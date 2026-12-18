import { parseTracks, importedPlan } from '../src/data/routing/importRoute';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { findRoute, RouteError, type Graph, type Way } from '../src/data/routing/graph';
import { corridor } from '../src/data/routing/vectorGraph';
import { distanceMeters } from '../src/utils/geo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, PerspectiveCamera } from 'three';
import { SimEngine } from '../src/engine/SimEngine';
import { VehicleController } from '../src/engine/VehicleController';
import { GeoOrigin } from '../src/engine/GeoOrigin';
import { NavTracker } from '../src/navigation/NavTracker';
import { PlateauManager } from '../src/engine/PlateauManager';
import { ChunkManager } from '../src/engine/ChunkManager';
import { buildCityChunk } from '../src/engine/RoadAndCityBuilder';
import { routePoint } from '../src/utils/geo';
import { DRIVING_PRESETS, GSI_TILE_URLS } from '../src/config/constants';
import { BoundedCache } from '../src/data/requestQueue';
import { clipRoads } from '../src/data/vector/roadClip';
import { vectorMapService } from '../src/data/vector/openFreeMapLoader';
import { elevationService } from '../src/data/elevation/gsiElevation';
import { searchJapanLocations } from '../src/data/geocoding/geocoder';
import { calculateJapanRoute } from '../src/data/routing/router';
import { hydrateMapillaryPhoto, saveMapillaryToken } from '../src/data/mapillary/mapillaryService';
import type { RoutePlan, RoadSegment } from '../src/types';

const origin = new GeoOrigin(35, 139);
const point = (x: number) => origin.localToGeo(x, 0, 0);
const route = {
  ...DRIVING_PRESETS[0],
  geometry: [0, 1000, 1600].map(point),
  cumulativeDistances: [0, 1000, 1600],
  totalDistanceMeters: 1600,
  totalDurationSeconds: 120,
  steps: [0, 1, 2].map((shapeStartIndex) => ({ shapeStartIndex, instructionJa: 'test' })),
} as RoutePlan;
function tracker() {
  const nav = new NavTracker();
  nav.voice.enabled = false;
  nav.setRoute(route, false);
  return nav;
}

test('warp samples the exact point on a long segment without skipping a turn', async () => {
  const navTracker = tracker();
  let x = 0;
  const ctx = {
    origin,
    navTracker,
    moveToRoute: SimEngine.prototype['moveToRoute'],
    cancelReroute() {},
    chunks: {
      async prepareStart() {},
      async ensureImmediateArea() {},
      findNearestRoadSpawn(geoCoord) {
        return { geoCoord };
      },
    },
    plateau: { updateLocation() {} },
    vehicle: {
      placeAt(p) {
        x = origin.geoToLocal(p)[0];
      },
    },
    cameraRig: { setMode() {} },
    navOverlay: { forceRebuild() {} },
    callbacks: { onToast() {} },
  };
  await SimEngine.prototype.warpToStep.call(ctx, 1);
  assert.ok(Math.abs(x - 890) < 0.001);
  const progress = navTracker.update(point(x), 0);
  assert.equal(progress.currentStepIndex, 1);
  assert.ok(Math.abs(progress.distanceToNextStepM - 110) < 0.001);
  assert.equal(routePoint(route, 1000).index, 1);
});

test('return leg uses heading at overlapping segments', () => {
  const nav = tracker();
  nav.setRoute(
    {
      ...route,
      geometry: [0, 1000, 0].map(point),
      cumulativeDistances: [0, 1000, 2000],
      totalDistanceMeters: 2000,
    },
    false,
  );
  nav.update(point(1000), 0, undefined, 90);
  const p = nav.update(point(500), 0, undefined, 270);
  assert.ok(Math.abs(p.progressRatio - 0.75) < 1e-6);
});

test('automatic cruise respects 30 km/h at 3x and yields to brake', () => {
  const car = new VehicleController(origin, {
    isReady: () => true,
    sampleDrivingSurface: () => ({
      onRoad: true,
      layer: 0,
      laneOffset: 0,
      elevation: 0,
      speedLimitKmh: 30,
    }),
  } as any);
  car.placeAt(point(0), 90);
  car.autoDriveEnabled = true;
  car.autoDriveSpeedMultiplier = 3;
  const input = { throttle: 0, brake: 0, handbrake: false, steer: 0, lookYawDelta: 0 };
  for (let i = 0; i < 600; i++) car.update(1 / 60, input, i / 60, route, car.pos.x);
  const speed = car.speedMs;
  assert.ok(speed * 3.6 > 25 && speed * 3.6 <= 30.001);
  car.update(1 / 60, { ...input, brake: 1 }, 10, route, car.pos.x);
  assert.ok(!car.autoDriveEnabled && car.speedMs < speed);
});

test('DEM failures do not poison cache; requests restart after failure', async (t) => {
  assert.match(GSI_TILE_URLS.dem10b, /\/dem_png\//);
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    count++;
    return new Response(null, { status: 403 });
  });
  for (let i = 0; i < 2; i++) await assert.rejects(elevationService.loadZ15Tile(29098, 12904));
  assert.equal(count, 6);
  for (let i = 0; i < 2; i++) await assert.rejects(vectorMapService.loadZ14Tile(14549, 6452));
  assert.equal(count, 8);
});

test('bounded cache evicts least recently used tile', () => {
  const cache = new BoundedCache(2);
  cache.set(1, 1).set(2, 2);
  cache.get(1);
  cache.set(3, 3);
  assert.deepEqual([...cache.keys()], [1, 3]);
});

test('a visible tile only masks its geographic extent, and unload restores it', () => {
  const pm = new PlateauManager(origin, new PerspectiveCamera(), {
    getSize: (v) => v.set(500, 500),
    getPixelRatio: () => 1,
    getDrawingBufferSize: (v) => v.set(500, 500),
  } as any);
  pm['mountDataset']({ url: 'https://example.org/tileset.json', muniCode: 'test' } as any);
  const renderer = pm['activeSets'].get('test').renderer;
  const tile = { boundingVolume: { region: [138, 34, 140, 36, 0, 0].map((v) => (v * Math.PI) / 180) } };
  const ev = { type: 'tile-visibility-change', tile, scene: new Group(), visible: true };
  renderer.dispatchEvent(ev);
  assert.equal(pm.hasCoverageAt(point(0)), true);
  assert.equal(pm.hasCoverageAt({ lat: 31, lng: 139 }), false);
  renderer.dispatchEvent({ ...ev, visible: false });
  assert.equal(pm.hasCoverageAt(point(0)), false);
  pm.clearAll();
});

test('tunnel stays continuous across chunk boundaries and ignores surface crossings', () => {
  const tunnel = {
    id: 'tunnel',
    points: [point(-1500), point(1500)],
    widthMeters: 8,
    layer: -2,
    isTunnel: true,
    roadClass: 'motorway',
    oneway: true,
  } as RoadSegment;
  const bounds = { north: 36, south: 34, west: 138, east: 139 };
  const halves = [
    clipRoads([tunnel], bounds)[0],
    clipRoads([tunnel], { ...bounds, west: 139, east: 140 })[0],
  ];
  assert.deepEqual(halves[0].points.at(-1), halves[1].points[0]);
  const sampler = { sampleTriangleHeight: () => 0 };
  const data = { index: new Uint32Array(), colliders: [] };
  const road = buildCityChunk([halves[1]], data as any, [], [], origin, 0, 0, sampler, {} as any)
    .localRoads[0];
  assert.ok(road.points[0][1] < -10);
  const surface = {
    ...road,
    id: 'surface',
    layer: 0,
    isTunnel: false,
    nodes: ['a', 'b'],
    points: [
      [10, 0, -10],
      [10, 0, 10],
    ],
  };
  const chunk = {
    root: { position: { x: 0, z: 0 } },
    terrainSampler: sampler,
    roadGrid: new Map([['0:0', [surface, road]]]),
  };
  const cm = Object.assign(Object.create(ChunkManager.prototype), {
    origin,
    chunks: new Map([['x', chunk]]),
    roads: new Map([[road.id, new Set([road])]]),
  });
  assert.equal(cm.sampleDrivingSurface(10, 0, 0, -2, road.id).roadId, 'tunnel');
});

test('same-name search results in separate cities are preserved', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      [139, 139, 140].map((x) => ({
        geometry: { coordinates: [x, 35] },
        properties: { title: '中央公園' },
      })),
    ),
  );
  assert.equal((await searchJapanLocations('中央公園')).length, 2);
});

test('canceled routing does not issue fallback requests', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw Error('offline');
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    calculateJapanRoute(route.origin, route.destination, 'local', 0, controller.signal),
  );
  assert.equal(calls, 0);
});

test('old reroute cannot overwrite the current destination', async (t) => {
  const navTracker = tracker();
  let finish: () => void;
  let terminated = false;
  class FakeWorker {
    onmessage!: (event: unknown) => void;
    postMessage() {
      finish = () => this.onmessage({ data: { plan: route } });
    }
    terminate() {
      terminated = true;
    }
  }
  Object.assign(globalThis, {
    Worker: FakeWorker,
    document: { baseURI: 'https://example.org/simulator/' },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'Worker');
  });
  const ctx = {
    navTracker,
    vehicle: { getTelemetry: () => ({ geoCoord: point(0) }) },
    navOverlay: { forceRebuild() {} },
    callbacks: { onRouteUpdated() {}, onToast() {} },
    cancelReroute() {},
  };
  const pending = SimEngine.prototype['triggerReroute'].call(ctx);
  const newRoute = { ...route, destination: DRIVING_PRESETS[1].destination };
  navTracker.setRoute(newRoute, false);
  finish!();
  await pending;
  assert.equal(terminated, true);
  const controller = new AbortController();
  const aborted = calculateJapanRoute(route.origin, route.destination, 'local', 0, controller.signal);
  terminated = false;
  controller.abort();
  await assert.rejects(aborted, { name: 'AbortError' });
  assert.equal(terminated, true);
  assert.equal(navTracker.getRoute(), newRoute);
});

test('reject malformed token, retry temporary failures, respect Retry-After', async (t) => {
  assert.throws(() => saveMapillaryToken('secret'));
  const photo = { id: '42' } as any;
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    if (calls === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
    return Response.json({ thumb_1024_url: 'example' });
  });
  for (let i = 0; i < 3; i++) await assert.rejects(hydrateMapillaryPhoto(photo, 'MLY|test|demo'));
  assert.equal(calls, 2);
  now += 30001;
  assert.equal((await hydrateMapillaryPhoto(photo, 'MLY|test|demo'))?.thumb1024Url, 'example');
});

function way(id: number, line: number[], oneway = false): Way {
  return { id, line, oneway, road: 'primary', speed: 40, name: '試験通り', ramp: false, toll: false };
}
const location = (x: number, y = 0) => ({
  coord: { lat: 35 + y / 1000, lng: 139 + x / 1000 },
  label: '地点',
});
const journey = { origin: location(0), destination: location(2), preference: 'local' as const };

test('one-way segment projections preserve the order of the pins', () => {
  const graph: Graph = {
    points: [350000000, 1390000000, 350000000, 1390030000],
    ways: [way(1, [0, 1], true)],
    rules: [],
  };
  const r = findRoute(graph, journey);
  assert.equal(r.geometry.length, 2);
  assert.ok(distanceMeters(r.geometry[1], journey.destination.coord) < 0.01);
  assert.throws(
    () => findRoute(graph, { ...journey, origin: location(2), destination: location(1) }),
    RouteError,
  );
  assert.throws(() => findRoute(graph, { ...journey, origin: location(100) }), /250m/);
  assert.throws(() => findRoute(graph, { ...journey, origin: journey.destination }), /近すぎ/);
});

test('A* preserves incoming way for no-turn and only-turn restrictions and separates overpasses', () => {
  const graph: Graph = {
    points: [350000000, 1390000000, 350000000, 1390010000, 350000000, 1390020000, 350010000, 1390010000],
    ways: [way(1, [0, 1]), way(2, [1, 2]), way(3, [1, 3, 2])],
    rules: [],
  };
  assert.equal(findRoute(graph, journey).geometry.length, 3);
  for (const only of [true, false]) {
    graph.rules = [{ via: 1, from: 1, to: only ? 3 : 2, only, uturn: false }];
    const r = findRoute(graph, journey);
    assert.equal(r.geometry.length, 4);
    assert.equal(r.steps[1].modifier, 'left');
    assert.equal(r.steps[1].lanes, undefined);
  }
  graph.points.push(350000000, 1390010000);
  graph.ways = [way(1, [0, 1]), way(2, [4, 2])];
  assert.throws(() => findRoute(graph, journey), RouteError);
});

test('tile requests are bounded for distant locations', () => {
  assert.throws(
    () => corridor(DRIVING_PRESETS[0].origin.coord, DRIVING_PRESETS[4].origin.coord),
    /区間/,
  );
});

test('all packaged areas support real navigation, preferences and rerouting without network access', () => {
  const regions = JSON.parse(readFileSync('public/routing/regions.json', 'utf8'));
  for (const preset of DRIVING_PRESETS) {
    const { id } = regions.find(({ bounds: [s, w, n, e] }) =>
      [preset.origin.coord, preset.destination.coord].every(
        (p) => p.lat >= s && p.lat <= n && p.lng >= w && p.lng <= e,
      ),
    );
    const graph = JSON.parse(gunzipSync(readFileSync('public/routing/' + id + '.json.gz')).toString());
    for (const preference of ['recommended', 'local', 'highway'] as const) {
      const plan = findRoute(graph, { ...preset, preference });
      assert.equal(plan.provider, 'osm');
      assert.equal(plan.steps[0].maneuverType, 'depart');
      assert.equal(plan.steps.at(-1)?.maneuverType, 'arrive');
      assert.equal(plan.steps.at(-1)?.shapeStartIndex, plan.geometry.length - 1);
      assert.ok(plan.cumulativeDistances.every((d, i, a) => !i || d > a[i - 1]));
      assert.ok(plan.totalDistanceMeters > 1000 && plan.totalDurationSeconds > 0);
      assert.ok(plan.geometry.every((p, i, a) => i < 2 || distanceMeters(p, a[i - 2]) > 0.01));
      if (id === 'tokyo' && preference !== 'recommended')
        assert.equal(plan.hasHighway, preference === 'highway');
      if (preference === 'local') {
        const coord = plan.geometry[Math.floor(plan.geometry.length / 2)];
        const reroute = findRoute(graph, {
          ...preset,
          origin: { coord, label: '現在地' },
          preference,
          headingDeg: 90,
        });
        assert.ok(distanceMeters(reroute.geometry[0], coord) < 50);
        assert.ok(distanceMeters(reroute.geometry.at(-1)!, plan.geometry.at(-1)!) < 1);
      }
    }
  }
});

test('simplified routing can use a connected parallel street near an isolated pin', () => {
  const graph: Graph = {
    points: [350000000, 1390000000, 350000000, 1390100000, 350001000, 1390090000, 350001000, 1390110000],
    ways: [way(1, [0, 1]), way(2, [2, 3])],
    rules: [],
  };
  const trip = { ...journey, destination: location(10, 0.1) };
  assert.throws(() => findRoute(graph, trip), RouteError);
  const plan = findRoute(graph, trip, 'vector');
  assert.equal(plan.provider, 'vector');
  assert.ok(distanceMeters(plan.geometry.at(-1)!, trip.destination.coord) < 15);
});

test('GeoJSON preserves segments and reversal, computes turn, never reroutes off the imported track', () => {
  const tracks = parseTracks(
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: '練習' },
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [139, 35],
                [139, 35],
                [139.001, 35],
                [139.001, 34.999],
              ],
              [
                [140, 36],
                [140, 36.001],
              ],
            ],
          },
        },
      ],
    }),
    'geojson',
  );
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].points.length, 3);
  const plan = importedPlan(tracks[0], false, true);
  assert.equal(plan.steps[1].modifier, 'right');
  assert.equal(plan.steps[1].shapeStartIndex, 1);
  assert.equal(plan.geometry.length, 3);
  const reverse = importedPlan(tracks[0], true, false);
  assert.deepEqual(reverse.geometry, [...plan.geometry].reverse());
  assert.equal(reverse.steps[1].modifier, 'left');
  assert.deepEqual(plan.origin.coord, { lat: 35, lng: 139 });
  assert.equal(reverse.alignToRoad, false);
  const nav = tracker();
  nav.setRoute(plan, false);
  const progress = nav.update(point(900), 5, () => assert.fail('import must stay on original geometry'));
  assert(progress.offRoute);
  assert(!progress.rerouting);
  assert.equal(nav.getRoute(), plan);
});
test('import rejects broken, empty, implausible, sparse and out-of-range lines', () => {
  assert.throws(() => parseTracks('{', 'json'));
  assert.throws(() => parseTracks('{"type":"Point","coordinates":[139,35]}', 'geojson'));
  assert.throws(() => parseTracks('{"type":"LineString","coordinates":[[35,139],[36,139]]}', 'geojson'));
  assert.throws(() => parseTracks('{"type":"LineString","coordinates":[[139,35],[139,35]]}', 'geojson'));
  assert.throws(
    () => importedPlan({ name: 'bad', points: [point(0), point(3000)] }, false, false),
    /1km/,
  );
  assert.throws(() => importedPlan({ name: 'bad', points: [point(0), point(3)] }, false, false), /10m/);
});
test('road alignment ignores opposing traffic, ambiguous parallel roads and other levels', () => {
  const road = {
    id: '1',
    points: [
      [0, 0, 0],
      [30, 0, 0],
    ],
    layer: 0,
    oneway: true,
    width: 7,
  };
  const roads = [road];
  const ctx = {
    chunks: new Map([
      ['a', { root: { position: { x: 0, z: 0 } }, roadGrid: new Map([['0:0', roads]]) }],
    ]),
  };
  const align = (heading = 90, layer = 0) =>
    ChunkManager.prototype.alignTrackPoint.call(ctx, 10, 2, heading, layer);
  assert.deepEqual(align(), [10, 0]);
  assert.deepEqual(align(270), [10, 2]);
  assert.deepEqual(align(90, 1), [10, 2]);
  roads.push({
    ...road,
    id: '2',
    points: [
      [0, 0, 4],
      [30, 0, 4],
    ],
  });
  assert.deepEqual(align(), [10, 2]);
});

test('long imported tracks reacquire later sections and keep their progress', () => {
  const plan = importedPlan(
    { name: 'long', points: Array.from({ length: 10001 }, (_, i) => point(10 * i)) },
    false,
    false,
  );
  const nav = tracker();
  nav.setRoute(plan, false);
  for (const meters of [38200, 76800, 99532]) {
    const status = nav.update(point(meters), 0);
    assert.equal(status.offRoute, false);
    assert.ok(Math.abs(status.progressRatio - meters / 100000) < 0.0001);
    assert.equal(status.nextStep?.maneuverType, 'arrive');
  }
});
