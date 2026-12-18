// Build-time only. No Overpass requests are made by the application or CI.
import { writeFile, readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { setTimeout as wait } from 'node:timers/promises';

const regions = {
  tokyo: [35.645, 139.689, 35.696, 139.782],
  shonan: [35.296, 139.472, 35.339, 139.566],
  hakone: [35.174, 139.008, 35.256, 139.12],
  kyoto: [34.978, 135.67, 35.023, 135.767],
  sapporo: [43.049, 141.34, 43.075, 141.365],
};
const directory = new URL('../public/routing/', import.meta.url);
const endpoint = process.env.OVERPASS_URL || 'https://overpass.private.coffee/api/interpreter';
async function download(bounds) {
  const query =
    '[out:json][timeout:40];way["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(unclassified|residential|living_street|service)$"](' +
    bounds +
    ');out body geom;rel["type"="restriction"](' +
    bounds +
    ');out body;';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Connection: 'close',
      'User-Agent':
        'JapanDriveSim/0.1 (https://github.com/altivelis/japan-drive-sim; offline road graph builder)',
    },
    body: new URLSearchParams({ data: query }),
    signal: AbortSignal.timeout(100000),
  });
  if (!res.ok) throw Error('Overpass HTTP ' + res.status);
  const raw = await res.text();
  if (!raw.trim().startsWith('{')) throw Error(raw.slice(0, 800));
  const data = JSON.parse(raw);
  if (data.remark || !data.elements?.length) throw Error(data.remark || 'No OSM data');
  return data;
}

function build(data) {
  const ids = new Map(),
    points = [],
    ways = [],
    rules = [];
  for (const way of data.elements) {
    if (way.type !== 'way') continue;
    const t = way.tags;
    const access = t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access;
    if (
      (access && !['yes', 'permissive', 'designated', 'destination', 'customers'].includes(access)) ||
      t.area === 'yes' ||
      ['parking_aisle', 'driveway', 'emergency_access'].includes(t.service)
    )
      continue;
    const cls = t.highway.split('_')[0];
    const direction =
      t['oneway:motorcar'] ??
      t['oneway:motor_vehicle'] ??
      t.oneway ??
      (cls === 'motorway' || t.junction === 'roundabout' ? 'yes' : 'no');
    if (!['yes', 'true', '1', '-1', 'no', 'false', '0'].includes(direction)) continue;
    const line = way.nodes.map((id, i) => {
      if (!ids.has(id)) {
        const p = way.geometry[i];
        ids.set(id, points.length / 2);
        points.push(Math.round(p.lat * 1e7), Math.round(p.lon * 1e7));
      }
      return ids.get(id);
    });
    if (direction === '-1') line.reverse();
    const road = ['residential', 'living', 'unclassified'].includes(cls) ? 'minor' : cls;
    ways.push({
      id: way.id,
      road,
      name: t['name:ja'] || t.name || t.ref || '',
      oneway: !['no', 'false', '0'].includes(direction),
      ramp: t.highway.endsWith('_link'),
      toll: t.toll === 'yes',
      speed: Number(t.maxspeed) || 0,
      line,
    });
  }
  for (const rel of data.elements) {
    if (
      rel.type !== 'relation' ||
      rel.tags.except?.split(';').some((v) => ['motorcar', 'motor_vehicle', 'vehicle'].includes(v))
    )
      continue;
    const kind =
      rel.tags['restriction:motorcar'] ?? rel.tags['restriction:motor_vehicle'] ?? rel.tags.restriction;
    if (!kind?.match(/^(only|no)_/)) continue;
    const via = rel.members.find((m) => m.role === 'via' && m.type === 'node');
    if (!via || !ids.has(via.ref)) continue;
    for (const from of rel.members.filter((m) => m.role === 'from'))
      for (const to of rel.members.filter((m) => m.role === 'to'))
        rules.push({
          via: ids.get(via.ref),
          from: from.ref,
          to: to.ref,
          only: kind.startsWith('only_'),
          uturn: kind.endsWith('_u_turn'),
        });
  }
  if (!ways.length) throw Error('Empty graph');
  return { points, ways, rules };
}
const selected = process.argv.slice(2);
for (const id of selected) if (!Object.hasOwn(regions, id)) throw Error('Unknown region: ' + id);
const index = new URL('regions.json', directory);
const manifest = selected.length ? JSON.parse(await readFile(index, 'utf8')) : [];
const updates = [];
for (const [id, bounds] of Object.entries(regions)) {
  if (selected.length && !selected.includes(id)) continue;
  await wait(4000);
  console.log('Downloading', id);
  let data;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      data = await download(bounds);
      break;
    } catch (e) {
      console.error(e.message.slice(-150));
      if (attempt < 2) await wait(10000 * 2 ** attempt);
    }
  }
  if (!data) {
    process.exitCode = 1;
    continue;
  }
  const graph = build(data);
  const bytes = gzipSync(JSON.stringify(graph), { level: 9 });
  updates.push({ id, bytes });
  const existing = manifest.find((r) => r.id === id);
  if (existing) existing.bounds = bounds;
  else manifest.push({ id, bounds });
  console.log(data.osm3s.timestamp_osm_base);
  console.log(id, graph.points.length / 2, graph.ways.length, graph.rules.length, bytes.length);
}
// Leave the previous dataset intact on network or parsing errors.
if (!process.exitCode) {
  for (const { id, bytes } of updates) await writeFile(new URL(id + '.json.gz', directory), bytes);
  await writeFile(index, JSON.stringify(manifest, null, 2) + '\n');
}
