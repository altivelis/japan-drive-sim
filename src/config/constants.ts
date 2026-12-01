import type { DrivingPreset, RoadClass } from '../types';

export const JAPAN_ROAD_DEFAULTS: Record<
  RoadClass,
  {
    lanes: number;
    laneWidth: number;
    shoulder: number;
    speedLimitKmh: number;
    priority: number;
    hasCenterLine: boolean;
    yellowCenterLine: boolean;
  }
> = {
  motorway: {
    lanes: 2,
    laneWidth: 3.5,
    shoulder: 1.0,
    speedLimitKmh: 80,
    priority: 7,
    hasCenterLine: false,
    yellowCenterLine: false,
  },
  trunk: {
    lanes: 4,
    laneWidth: 3.35,
    shoulder: 0.75,
    speedLimitKmh: 60,
    priority: 6,
    hasCenterLine: true,
    yellowCenterLine: true,
  },
  primary: {
    lanes: 2,
    laneWidth: 3.25,
    shoulder: 0.65,
    speedLimitKmh: 50,
    priority: 5,
    hasCenterLine: true,
    yellowCenterLine: true,
  },
  secondary: {
    lanes: 2,
    laneWidth: 3.1,
    shoulder: 0.5,
    speedLimitKmh: 50,
    priority: 4,
    hasCenterLine: true,
    yellowCenterLine: false,
  },
  tertiary: {
    lanes: 2,
    laneWidth: 2.95,
    shoulder: 0.4,
    speedLimitKmh: 40,
    priority: 3,
    hasCenterLine: true,
    yellowCenterLine: false,
  },
  minor: {
    lanes: 2,
    laneWidth: 2.55,
    shoulder: 0.25,
    speedLimitKmh: 30,
    priority: 2,
    hasCenterLine: false,
    yellowCenterLine: false,
  },
  service: {
    lanes: 1,
    laneWidth: 3.5,
    shoulder: 0.2,
    speedLimitKmh: 20,
    priority: 1,
    hasCenterLine: false,
    yellowCenterLine: false,
  },
};

export const GSI_TILE_URLS = {
  photo: 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg',
  pale: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
  std: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
  dem5a: 'https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png',
  dem5b: 'https://cyberjapandata.gsi.go.jp/xyz/dem5b_png/{z}/{x}/{y}.png',
  dem10b: 'https://cyberjapandata.gsi.go.jp/xyz/dem10b_png/{z}/{x}/{y}.png',
} as const;

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
export const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
export const GSI_ADDRESS_SEARCH_URL =
  'https://msearch.gsi.go.jp/address-search/AddressSearch';
export const PHOTON_SEARCH_URL = 'https://photon.komoot.io/api/';

export const DEFAULT_JAPAN_CENTER = { lat: 35.6595, lng: 139.7005 };

export const DRIVING_PRESETS: DrivingPreset[] = [
  {
    id: 'shibuya-tokyo',
    title: '渋谷 → 表参道 → 東京駅',
    subtitle: '都心幹線（国道246号・内堀通り）の車線と交差点を予習',
    tag: '都心市街',
    origin: {
      coord: { lat: 35.6586, lng: 139.7014 },
      label: '渋谷駅周辺（国道246号）',
    },
    destination: {
      coord: { lat: 35.6812, lng: 139.7651 },
      label: '東京駅 丸の内口',
    },
    preference: 'local',
  },
  {
    id: 'enoshima-kamakura',
    title: '江ノ島 → 鎌倉（国道134号）',
    subtitle: '相模湾沿いの海辺ルートと鎌倉市街への分岐を体験',
    tag: '海沿い',
    origin: {
      coord: { lat: 35.3088, lng: 139.4832 },
      label: '片瀬江ノ島（国道134号）',
    },
    destination: {
      coord: { lat: 35.3192, lng: 139.5504 },
      label: '鎌倉駅・若宮大路',
    },
    preference: 'local',
  },
  {
    id: 'hakone-touge',
    title: '箱根湯本 → 芦ノ湖（国道1号）',
    subtitle: '高低差のある箱根の坂道・ヘアピンカーブを標高地形で予習',
    tag: '峠・坂道',
    origin: {
      coord: { lat: 35.2334, lng: 139.1038 },
      label: '箱根湯本駅前',
    },
    destination: {
      coord: { lat: 35.1904, lng: 139.0268 },
      label: '元箱根・芦ノ湖畔',
    },
    preference: 'local',
  },
  {
    id: 'kyoto-arashiyama',
    title: '京都駅 → 渡月橋（嵐山）',
    subtitle: '碁盤の目の京都市街から観光地・嵐山へのアクセスを確認',
    tag: '観光地',
    origin: {
      coord: { lat: 34.9858, lng: 135.7588 },
      label: '京都駅 烏丸口',
    },
    destination: {
      coord: { lat: 35.0128, lng: 135.6778 },
      label: '嵐山・渡月橋',
    },
    preference: 'local',
  },
  {
    id: 'sapporo-odori',
    title: '札幌駅 → 大通公園 → すすきの',
    subtitle: '北海道の広幅員道路と直線交差点をドライブ',
    tag: '北海道',
    origin: {
      coord: { lat: 43.0686, lng: 141.3508 },
      label: 'JR札幌駅 南口',
    },
    destination: {
      coord: { lat: 43.0554, lng: 141.3534 },
      label: 'すすきの交差点',
    },
    preference: 'local',
  },
];
