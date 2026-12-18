import type { NamedLocation, RoutePlan, RoutePreference } from '../../types';
import type { Journey } from './graph';

export type RouteRequest = Journey & { base: string };
export type RouteResponse = { plan: RoutePlan } | { error: string };

export async function calculateJapanRoute(
  origin: NamedLocation,
  destination: NamedLocation,
  preference: RoutePreference = 'recommended',
  headingDeg?: number,
  signal?: AbortSignal,
): Promise<RoutePlan> {
  signal?.throwIfAborted();
  const base = new URL((import.meta.env?.BASE_URL ?? './') + 'routing/', document.baseURI).href;
  const worker = new Worker(new URL('./routing.worker.ts', import.meta.url), { type: 'module' });
  // Terminate even during synchronous A* when a marker is moved or a reroute is abandoned.
  const request = { origin, destination, preference, headingDeg, base } satisfies RouteRequest;
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await new Promise<RoutePlan>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(
        () => reject(new Error('経路計算がタイムアウトしました。範囲を狭めてください。')),
        45000,
      );
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error('経路計算を開始できませんでした。ページを再読み込みしてください。'));
      worker.onmessage = ({ data }: MessageEvent<RouteResponse>) => {
        if ('plan' in data) resolve(data.plan);
        else reject(new Error(data.error));
      };
      worker.postMessage(request);
    });
  } finally {
    clearTimeout(timer!);
    signal?.removeEventListener('abort', abort!);
    worker.terminate();
  }
}
