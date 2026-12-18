/**
 * Polite concurrency limiter so we never hammer public tile / API servers.
 */
export class RequestQueue {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export const tileRequestQueue = new RequestQueue(6);
export const vectorRequestQueue = new RequestQueue(3);

export async function fetchTile(url: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(8000) });
      if (response.status < 500 || attempt) return response;
    } catch (error) {
      if (attempt) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 450));
  }
}

export class BoundedCache<K, V> extends Map<K, V> {
  constructor(private limit: number) {
    super();
  }
  override get(key: K) {
    const value = super.get(key);
    if (value !== undefined) this.set(key, value);
    return value;
  }
  override set(key: K, value: V) {
    this.delete(key);
    if (this.size >= this.limit) this.delete(this.keys().next().value!);
    return super.set(key, value);
  }
}
