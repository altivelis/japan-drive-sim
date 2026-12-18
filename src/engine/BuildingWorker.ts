import { generate, type BuildingJob } from './buildingGeometry';
type BuildingData = ReturnType<typeof generate>;

export class BuildingWorker {
  private worker?: Worker;
  private next = 0;
  private pending = new Map<number, (data?: BuildingData) => void>();
  private failed = false;

  async run(job: BuildingJob): Promise<BuildingData> {
    if (typeof Worker === 'undefined' || this.failed) return generate(job);
    try {
      if (!this.worker) {
        const worker = new Worker(new URL('./buildings.worker.ts', import.meta.url), { type: 'module' });
        this.worker = worker;
        worker.onmessage = ({ data: { id, result } }) => {
          this.pending.get(id)?.(result);
          this.pending.delete(id);
        };
        worker.onerror = () => {
          this.failed = true;
          this.dispose();
        };
      }
      const id = this.next++;
      const result = await new Promise<BuildingData | undefined>((resolve) => {
        this.pending.set(id, resolve);
        this.worker!.postMessage({ id, job });
      });
      if (result) return result;
    } catch {
      this.failed = true;
      this.dispose();
    }
    return generate(job);
  }
  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    for (const resolve of this.pending.values()) resolve();
    this.pending.clear();
  }
}
