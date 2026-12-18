import { generate, type BuildingJob } from './buildingGeometry';
self.onmessage = ({ data: { id, job } }: MessageEvent<{ id: number; job: BuildingJob }>) => {
  const result = generate(job);
  self.postMessage(
    { id, result },
    {
      transfer: [
        result.position.buffer,
        result.normal.buffer,
        result.uv.buffer,
        result.color.buffer,
        result.index.buffer,
      ],
    },
  );
};
