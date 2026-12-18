export interface GeoCoord {
  lat: number;
  lng: number;
  alt?: number;
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface GeoBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'minor'
  | 'service';

export type TurnDirection =
  | 'left'
  | 'slight_left'
  | 'through'
  | 'slight_right'
  | 'right'
  | 'uturn'
  | 'none';

export interface RoadSegment {
  id: string;
  name?: string;
  ref?: string;
  roadClass: RoadClass;
  points: GeoCoord[];
  oneway: boolean;
  isRamp: boolean;
  startOffset?: number;
  endOffset?: number;
  fromLayer?: number;
  toLayer?: number;
  totalLanes: number;
  forwardLanes: number;
  backwardLanes: number;
  widthMeters: number;
  maxSpeedKmh: number;
  layer: number;
  isBridge: boolean;
  isTunnel: boolean;
}

export interface BuildingFootprint {
  id: string;
  rings: GeoCoord[][]; // outer ring + optional holes
  height: number;
  minHeight: number;
  centroid: GeoCoord;
}

export type PoiCategory =
  | 'convenience'
  | 'fuel'
  | 'station'
  | 'supermarket'
  | 'department'
  | 'fast_food'
  | 'hospital'
  | 'park'
  | 'landmark';

export interface LandmarkPoi {
  id: string;
  name: string;
  category: PoiCategory;
  coord: GeoCoord;
}

export interface JunctionMarker {
  id: string;
  coord: GeoCoord;
  degree: number;
  maxRoadWidth: number;
  hasTrafficSignal: boolean;
  name?: string;
  layer: number;
}

export interface VectorTileParsedData {
  tileKey: string;
  roads: RoadSegment[];
  buildings: BuildingFootprint[];
  pois: LandmarkPoi[];
  roadLabels: Array<{ name: string; ref?: string; coord: GeoCoord; roadClass?: string }>;
}

export type RoutePreference = 'recommended' | 'highway' | 'local';

export type ManeuverType =
  | 'depart'
  | 'turn'
  | 'continue'
  | 'merge'
  | 'fork'
  | 'ramp'
  | 'roundabout'
  | 'arrive';

export type ManeuverModifier =
  | 'left'
  | 'sharp_left'
  | 'slight_left'
  | 'straight'
  | 'slight_right'
  | 'right'
  | 'sharp_right'
  | 'uturn';

export interface LaneHint {
  directions: TurnDirection[];
  recommended: boolean;
}

export interface NavStep {
  index: number;
  maneuverType: ManeuverType;
  modifier: ManeuverModifier;
  location: GeoCoord;
  shapeStartIndex: number;
  shapeEndIndex: number;
  distanceMeters: number;
  durationSeconds: number;
  roadName: string;
  instructionJa: string;
  voiceTextJa: string;
  lanes?: LaneHint[];
}

export interface NamedLocation {
  coord: GeoCoord;
  label: string;
  sublabel?: string;
}

export interface RoutePlan {
  id: string;
  origin: NamedLocation;
  destination: NamedLocation;
  preference: RoutePreference;
  provider: 'osm' | 'vector' | 'import';
  alignToRoad?: boolean;
  geometry: GeoCoord[];
  cumulativeDistances: number[]; // meters from start for each geometry vertex
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  steps: NavStep[];
  hasToll: boolean;
  hasHighway: boolean;
}

export type CameraMode = 'driver' | 'hood' | 'chase' | 'overhead';
export type TimeOfDay = 'day' | 'evening' | 'night';
export type GroundMapStyle = 'photo' | 'pale' | 'std';

export interface VehicleTelemetry {
  geoCoord: GeoCoord;
  headingDeg: number; // 0 = North, 90 = East
  speedKmh: number;
  steerDeg: number;
  gear: 'P' | 'D' | 'R';
  turnSignal: 'off' | 'left' | 'right';
  slopePercent: number;
  elevationMeters: number;
  currentRoadName: string;
  speedLimitKmh: number;
  isOnBridge: boolean;
  isInTunnel: boolean;
  brakeActive: boolean;
}

export interface NavProgress {
  active: boolean;
  currentStepIndex: number;
  nextStep: NavStep | null;
  followingStep: NavStep | null;
  distanceToNextStepM: number;
  remainingDistanceM: number;
  remainingDurationS: number;
  offRoute: boolean;
  rerouting: boolean;
  arrived: boolean;
  progressRatio: number; // 0..1
  closestRouteIndex: number;
}

export interface SearchResultItem {
  id: string;
  label: string;
  sublabel: string;
  coord: GeoCoord;
  source: 'gsi' | 'photon' | 'preset';
}

export interface DrivingPreset {
  id: string;
  title: string;
  subtitle: string;
  tag: string;
  origin: NamedLocation;
  destination?: NamedLocation;
  preference?: RoutePreference;
}
