import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  ArrowUpDown,
  Car,
  Compass,
  Loader2,
  MapPin,
  Navigation,
  Route,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { DRIVING_PRESETS } from '../config/constants';
import { searchJapanLocations } from '../data/geocoding/geocoder';
import { buildGsiRasterStyle, resolveJapaneseMapStyle, type MapStyleId } from '../data/map/vectorStyles';
import { calculateJapanRoute } from '../data/routing/router';
import { useSimStore } from '../store/simStore';
import type {
  DrivingPreset,
  NamedLocation,
  RoutePlan,
  RoutePreference,
  SearchResultItem,
} from '../types';
import { formatDistanceJa, formatDurationJa } from '../utils/geo';

interface MapSelectorModalProps {
  onStartDrive: (startCoord: NamedLocation['coord'], route: RoutePlan | null) => Promise<void>;
}

type MapPickMode = 'origin' | 'destination';
type SetupBaseMap = Exclude<MapStyleId, 'pale'>;

export const MapSelectorModal: React.FC<MapSelectorModalProps> = ({ onStartDrive }) => {
  const {
    isSetupOpen,
    setSetupOpen,
    hasStartedDrive,
    isStartingDrive,
    origin,
    destination,
    routePreference,
    activeRoute,
    setOrigin,
    setDestination,
    setRoutePreference,
    setActiveRoute,
  } = useSimStore();

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const originMarkerRef = useRef<maplibregl.Marker | null>(null);
  const destMarkerRef = useRef<maplibregl.Marker | null>(null);

  const [pickMode, setPickMode] = useState<MapPickMode>('destination');
  const pickModeRef = useRef<MapPickMode>('destination');
  pickModeRef.current = pickMode;

  const [baseMap, setBaseMap] = useState<SetupBaseMap>('liberty');
  const mountedBaseMapRef = useRef<SetupBaseMap | null>(null);
  const [originQuery, setOriginQuery] = useState(origin.label);
  const [destQuery, setDestQuery] = useState(destination?.label ?? '');
  const [searchTarget, setSearchTarget] = useState<MapPickMode | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);

  const [previewRoute, setPreviewRoute] = useState<RoutePlan | null>(activeRoute);
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Sync inputs when store origin/destination updates
  useEffect(() => {
    setOriginQuery(origin.label);
  }, [origin]);

  useEffect(() => {
    setDestQuery(destination?.label ?? '');
  }, [destination]);

  // Initialize MapLibre map when modal opens
  useEffect(() => {
    if (!isSetupOpen || !mapContainerRef.current) return;
    let disposed = false;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: buildGsiRasterStyle('pale'),
      center: [origin.coord.lng, origin.coord.lat],
      zoom: 13.2,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    map.on('click', (e) => {
      const clicked: NamedLocation = {
        coord: { lat: e.lngLat.lat, lng: e.lngLat.lng },
        label: `地図上の地点 (${e.lngLat.lat.toFixed(4)}, ${e.lngLat.lng.toFixed(4)})`,
      };
      if (pickModeRef.current === 'origin') {
        useSimStore.getState().setOrigin(clicked);
      } else {
        useSimStore.getState().setDestination(clicked);
      }
    });

    mapRef.current = map;
    mountedBaseMapRef.current = baseMap;

    // Load localized Japanese OpenFreeMap vector style immediately
    resolveJapaneseMapStyle(baseMap).then((styleSpec) => {
      if (disposed || mapRef.current !== map) return;
      map.setStyle(styleSpec);
    });

    return () => {
      disposed = true;
      originMarkerRef.current?.remove();
      destMarkerRef.current?.remove();
      originMarkerRef.current = null;
      destMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
      mountedBaseMapRef.current = null;
    };
  }, [isSetupOpen]);

  // Switch base map style cleanly after mount
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mountedBaseMapRef.current === baseMap) return;
    mountedBaseMapRef.current = baseMap;
    let cancelled = false;
    resolveJapaneseMapStyle(baseMap).then((styleSpec) => {
      if (cancelled || mapRef.current !== map) return;
      map.setStyle(styleSpec);
    });
    return () => {
      cancelled = true;
    };
  }, [baseMap]);

  // Recalculate preview route whenever origin / destination / preference changes
  useEffect(() => {
    if (!isSetupOpen) return;
    if (!destination) {
      setPreviewRoute(null);
      setRouteError(null);
      return;
    }

    let cancelled = false;
    setRouting(true);
    setRouteError(null);

    calculateJapanRoute(origin, destination, routePreference)
      .then((route) => {
        if (cancelled) return;
        setPreviewRoute(route);
        setRouting(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('Route calculation failed:', err);
        setPreviewRoute(null);
        setRouteError('経路を取得できませんでした。別の地点を指定してください。');
        setRouting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isSetupOpen, origin, destination, routePreference]);

  // Render markers and route polyline on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const createBadgeEl = (text: string, colorClass: string) => {
      const el = document.createElement('div');
      el.className = `flex items-center justify-center w-8 h-8 rounded-full font-bold text-xs text-white shadow-lg border-2 border-white ${colorClass}`;
      el.textContent = text;
      return el;
    };

    originMarkerRef.current?.remove();
    originMarkerRef.current = new maplibregl.Marker({
      element: createBadgeEl('S', 'bg-emerald-500'),
    })
      .setLngLat([origin.coord.lng, origin.coord.lat])
      .addTo(map);

    destMarkerRef.current?.remove();
    if (destination) {
      destMarkerRef.current = new maplibregl.Marker({
        element: createBadgeEl('G', 'bg-rose-500'),
      })
        .setLngLat([destination.coord.lng, destination.coord.lat])
        .addTo(map);
    } else {
      destMarkerRef.current = null;
    }

    const drawRouteLayer = () => {
      if (!map.isStyleLoaded()) return;
      const geojson: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: previewRoute
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: {
                  type: 'LineString',
                  coordinates: previewRoute.geometry.map((c) => [c.lng, c.lat]),
                },
              },
            ]
          : [],
      };

      const existing = map.getSource('preview-route') as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(geojson);
      } else {
        map.addSource('preview-route', { type: 'geojson', data: geojson });
        map.addLayer({
          id: 'preview-route-outline',
          type: 'line',
          source: 'preview-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#0284c7', 'line-width': 9, 'line-opacity': 0.5 },
        });
        map.addLayer({
          id: 'preview-route-line',
          type: 'line',
          source: 'preview-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#38bdf8', 'line-width': 4.5, 'line-opacity': 0.95 },
        });
      }
    };

    if (map.isStyleLoaded()) {
      drawRouteLayer();
    }
    map.on('style.load', drawRouteLayer);

    // Fit map view to origin + destination
    if (previewRoute && previewRoute.geometry.length >= 2) {
      const bounds = new maplibregl.LngLatBounds();
      for (const c of previewRoute.geometry) bounds.extend([c.lng, c.lat]);
      map.fitBounds(bounds, { padding: { top: 80, bottom: 80, left: 450, right: 70 }, maxZoom: 15, duration: 550 });
    } else if (destination) {
      const bounds = new maplibregl.LngLatBounds();
      bounds.extend([origin.coord.lng, origin.coord.lat]);
      bounds.extend([destination.coord.lng, destination.coord.lat]);
      map.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 450, right: 70 }, maxZoom: 15, duration: 500 });
    } else {
      map.flyTo({ center: [origin.coord.lng, origin.coord.lat], zoom: 14.5, duration: 450 });
    }

    return () => {
      map.off('style.load', drawRouteLayer);
    };
  }, [origin, destination, previewRoute, baseMap]);

  if (!isSetupOpen) return null;

  const runSearch = async (target: MapPickMode, query: string) => {
    setSearchTarget(target);
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const items = await searchJapanLocations(query);
      setSearchResults(items);
    } finally {
      setSearching(false);
    }
  };

  const applySearchResult = (item: SearchResultItem) => {
    const loc: NamedLocation = {
      coord: item.coord,
      label: item.label,
      sublabel: item.sublabel,
    };
    if (searchTarget === 'origin') {
      setOrigin(loc);
    } else {
      setDestination(loc);
    }
    setSearchResults([]);
    setSearchTarget(null);
  };

  const applyPreset = (p: DrivingPreset) => {
    setOrigin(p.origin);
    setDestination(p.destination ?? null);
    if (p.preference) setRoutePreference(p.preference);
    setSearchResults([]);
  };

  const swapLocations = () => {
    if (!destination) return;
    const prevOrigin = origin;
    setOrigin(destination);
    setDestination(prevOrigin);
  };

  const handleLaunchDrive = async () => {
    setActiveRoute(previewRoute);
    await onStartDrive(origin.coord, previewRoute);
  };

  return (
    <div className="fixed inset-0 z-40 flex bg-slate-950">
      {/* Full Interactive MapLibre Background */}
      <div ref={mapContainerRef} className="absolute inset-0 w-full h-full" />

      {/* Top-right Map Style Switcher & Close Button */}
      <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
        <div className="flex rounded-xl bg-slate-900/90 backdrop-blur-md border border-slate-700/80 p-1 shadow-xl">
          {(
            [
              ['liberty', 'ベクター地図'],
              ['bright', 'ブライト'],
              ['std', '国土地理院'],
              ['photo', '航空写真'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setBaseMap(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                baseMap === id
                  ? 'bg-sky-500 text-white shadow'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {hasStartedDrive && (
          <button
            onClick={() => setSetupOpen(false)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700/80 text-xs font-medium shadow-xl backdrop-blur-md"
          >
            <X className="w-4 h-4" />
            走行へ戻る
          </button>
        )}
      </div>

      {/* Map Click Hint Pill */}
      <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-10 pointer-events-none hidden md:flex items-center gap-2 px-4 py-2 rounded-full bg-slate-900/85 backdrop-blur-md border border-slate-700/80 text-xs text-slate-200 shadow-lg">
        <MapPin className={`w-3.5 h-3.5 ${pickMode === 'origin' ? 'text-emerald-400' : 'text-rose-400'}`} />
        <span>
          地図をクリックすると
          <strong className={pickMode === 'origin' ? 'text-emerald-300 mx-1' : 'text-rose-300 mx-1'}>
            {pickMode === 'origin' ? '出発地 (S)' : '目的地 (G)'}
          </strong>
          を配置できます
        </span>
      </div>

      {/* Left Floating Navigation Planner Panel */}
      <div className="relative z-10 m-4 w-[395px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-slate-950/92 backdrop-blur-xl border border-slate-700/80 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b border-slate-800/90 bg-gradient-to-r from-sky-950/60 to-slate-950">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-400/40 text-sky-400">
              <Car className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-white tracking-tight">
                日本 3Dドライブシミュレーター
              </h1>
              <p className="text-[11px] text-slate-400">
                日本の地図・標高から3D再現 — 旅行＆道覚えナビ
              </p>
            </div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Origin & Destination Inputs */}
          <div className="space-y-2.5">
            {/* Origin */}
            <div
              className={`rounded-xl border p-2.5 transition ${
                pickMode === 'origin'
                  ? 'border-emerald-500/70 bg-emerald-950/20'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400">
                  <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-bold">
                    S
                  </span>
                  出発地（スタート地点）
                </span>
                <button
                  onClick={() => setPickMode('origin')}
                  className={`text-[10px] px-2 py-0.5 rounded-md font-medium transition ${
                    pickMode === 'origin'
                      ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  地図で指定中{pickMode === 'origin' ? ' ✓' : ''}
                </button>
              </div>
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch('origin', originQuery);
                }}
              >
                <input
                  type="text"
                  value={originQuery}
                  onChange={(e) => setOriginQuery(e.target.value)}
                  onFocus={() => setPickMode('origin')}
                  placeholder="駅名・住所・施設名（例: 渋谷駅）"
                  className="flex-1 min-w-0 bg-slate-950/90 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                  title="検索"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>

            {/* Swap Row */}
            <div className="flex justify-center -my-1.5 relative z-10">
              <button
                onClick={swapLocations}
                disabled={!destination}
                className="p-1.5 rounded-full bg-slate-900 border border-slate-700 text-slate-400 hover:text-white hover:border-slate-500 disabled:opacity-30 transition"
                title="出発地と目的地を入れ替え"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Destination */}
            <div
              className={`rounded-xl border p-2.5 transition ${
                pickMode === 'destination'
                  ? 'border-rose-500/70 bg-rose-950/15'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-400">
                  <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                    G
                  </span>
                  目的地（空欄でフリードライブ）
                </span>
                <div className="flex items-center gap-1.5">
                  {destination && (
                    <button
                      onClick={() => {
                        setDestination(null);
                        setDestQuery('');
                      }}
                      className="text-[10px] text-slate-400 hover:text-rose-300"
                    >
                      クリア
                    </button>
                  )}
                  <button
                    onClick={() => setPickMode('destination')}
                    className={`text-[10px] px-2 py-0.5 rounded-md font-medium transition ${
                      pickMode === 'destination'
                        ? 'bg-rose-500/25 text-rose-300 border border-rose-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    地図で指定{pickMode === 'destination' ? ' ✓' : ''}
                  </button>
                </div>
              </div>
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch('destination', destQuery);
                }}
              >
                <input
                  type="text"
                  value={destQuery}
                  onChange={(e) => setDestQuery(e.target.value)}
                  onFocus={() => setPickMode('destination')}
                  placeholder="目的地を検索、または地図をクリック"
                  className="flex-1 min-w-0 bg-slate-950/90 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-rose-400"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                  title="検索"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>

            {/* Search Results Dropdown */}
            {(searching || searchResults.length > 0) && (
              <div className="rounded-xl border border-slate-700 bg-slate-900 shadow-xl overflow-hidden">
                <div className="flex items-center justify-between px-3 py-1.5 bg-slate-800/80 text-[11px] text-slate-300">
                  <span>
                    {searching
                      ? '日本の地名を検索中...'
                      : `${searchTarget === 'origin' ? '出発地' : '目的地'}の候補 (${searchResults.length}件)`}
                  </span>
                  <button
                    onClick={() => {
                      setSearchResults([]);
                      setSearchTarget(null);
                    }}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {searchResults.length > 0 && (
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-800">
                    {searchResults.map((item) => (
                      <button
                        key={item.id}
                        onClick={() => applySearchResult(item)}
                        className="w-full text-left px-3 py-2 hover:bg-sky-500/15 transition"
                      >
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {item.label}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {item.sublabel}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Route Preference Selector */}
          {destination && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-slate-400">ルート条件</span>
                <div className="flex gap-1">
                  {(
                    [
                      ['recommended', 'おすすめ'],
                      ['local', '一般道優先'],
                      ['highway', '高速優先'],
                    ] as Array<[RoutePreference, string]>
                  ).map(([pref, label]) => (
                    <button
                      key={pref}
                      onClick={() => setRoutePreference(pref)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                        routePreference === pref
                          ? 'bg-sky-500 text-white'
                          : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Route Preview Summary */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
                {routing ? (
                  <div className="flex items-center gap-2 text-xs text-sky-300">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    日本の道路ルートを検索中...
                  </div>
                ) : routeError ? (
                  <div className="text-xs text-amber-400">{routeError}</div>
                ) : previewRoute ? (
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                      <div className="flex items-baseline gap-2">
                        <span className="text-lg font-bold text-white">
                          {formatDurationJa(previewRoute.totalDurationSeconds)}
                        </span>
                        <span className="text-xs font-medium text-sky-300">
                          {formatDistanceJa(previewRoute.totalDistanceMeters)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {previewRoute.hasHighway && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-medium">
                            高速利用
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400">
                          案内 {Math.max(1, previewRoute.steps.length - 1)}地点
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-1.5 truncate">
                      <Route className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span className="truncate">
                        {previewRoute.steps
                          .filter((s) => s.roadName && s.roadName !== '一般道')
                          .slice(0, 3)
                          .map((s) => s.roadName)
                          .filter((v, i, arr) => arr.indexOf(v) === i)
                          .join(' → ') || '一般道ルート'}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {/* Recommended Japan Driving Presets */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              おすすめ予習コース（ワンクリック設定）
            </div>
            <div className="space-y-1.5">
              {DRIVING_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => applyPreset(preset)}
                  className="w-full text-left px-3 py-2 rounded-xl border border-slate-800/90 bg-slate-900/60 hover:bg-slate-800/90 hover:border-sky-500/40 transition group"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100 group-hover:text-sky-300 transition">
                      {preset.title}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300 shrink-0">
                      {preset.tag}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400 mt-0.5 line-clamp-1">
                    {preset.subtitle}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Primary Launch CTA */}
        <div className="p-4 border-t border-slate-800 bg-slate-950/95 space-y-2">
          <button
            onClick={handleLaunchDrive}
            disabled={isStartingDrive || (Boolean(destination) && routing)}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-sm shadow-lg shadow-sky-500/20 transition cursor-pointer"
          >
            {isStartingDrive ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                日本の道路・標高データを生成中...
              </>
            ) : destination && previewRoute ? (
              <>
                <Navigation className="w-4 h-4" />
                ナビ付きでここからドライブ開始
              </>
            ) : (
              <>
                <Compass className="w-4 h-4" />
                この場所からフリードライブ開始
              </>
            )}
          </button>
          <p className="text-[10px] text-center text-slate-500">
            操作: WASD / 矢印キーで運転・Cで視点切替・Pでオートドライブ
          </p>
        </div>
      </div>
    </div>
  );
};
