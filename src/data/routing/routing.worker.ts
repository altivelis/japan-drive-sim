import { findRoute, RouteError, type Graph } from './graph';
import { vectorGraph } from './vectorGraph';
import type { RouteRequest, RouteResponse } from './router';

interface Region {
  id: string;
  bounds: [number, number, number, number];
}

async function read(url: string, compressed = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('HTTP ' + response.status);
  if (!compressed) return response.json();
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Some static hosts already decode gzip via Content-Encoding.
  if (bytes[0] !== 31 || bytes[1] !== 139) return JSON.parse(new TextDecoder().decode(bytes));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
}
async function route({ base, ...journey }: RouteRequest) {
  const regions: Region[] = await read(base + 'regions.json');
  const { origin, destination } = journey;
  const region = regions.find(({ bounds: [s, w, n, e] }) =>
    [origin.coord, destination.coord].every((p) => p.lat >= s && p.lat <= n && p.lng >= w && p.lng <= e),
  );
  if (region) {
    const graph: Graph = await read(base + region.id + '.json.gz', true);
    return findRoute(graph, journey);
  }
  return findRoute(await vectorGraph(origin.coord, destination.coord), journey, 'vector');
}
self.onmessage = async ({ data }: MessageEvent<RouteRequest>) => {
  let response: RouteResponse;
  try {
    response = { plan: await route(data) };
  } catch (error) {
    response = {
      error:
        error instanceof RouteError
          ? error.message
          : '道路データを読み込めませんでした。通信環境を確認して再試行してください。',
    };
  }
  self.postMessage(response);
};
