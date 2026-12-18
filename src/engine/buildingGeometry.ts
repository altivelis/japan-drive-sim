import type { GsiBuildingFootprint } from '../data/vector/gsiBuildingLoader';
import type { LandmarkPoi } from '../types';
import { matchJapanBrand } from '../config/japanBrands';
import { GeoOrigin } from './GeoOrigin';
import { terrainSampler, type TerrainGrid } from './TerrainBuilder';
import type { RoadSegment } from '../types';
import { buildMergedBuildings, prepareRoads } from './RoadAndCityBuilder';

export interface BuildingJob {
  buildings: GsiBuildingFootprint[];
  heights: number[];
  roads: RoadSegment[];
  grid: TerrainGrid;
  pois: LandmarkPoi[];
  lat: number;
  lng: number;
  anchorX: number;
  anchorZ: number;
}
export function generate(job: BuildingJob) {
  const { buildings, heights, pois, lat, lng, anchorX, anchorZ } = job;
  const origin = new GeoOrigin(lat, lng);
  const brands = pois.flatMap((p) => {
    const brand = matchJapanBrand(p.name);
    const [x, , z] = origin.geoToLocal(p.coord);
    return brand ? [{ x: x - anchorX, z: z - anchorZ, brand }] : [];
  });
  const sampler = terrainSampler(job.grid);
  const profiles = prepareRoads(job.roads, origin, anchorX, anchorZ, sampler);
  return { ...buildMergedBuildings(buildings, brands, origin, anchorX, anchorZ, heights), profiles };
}
