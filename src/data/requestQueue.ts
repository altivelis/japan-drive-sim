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
