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
import { DRIVING_PRESETS, PHOTON_SEARCH_URL } from '../config/constants';
import { searchJapanLocations } from '../data/geocoding/geocoder';
import { buildGsiRasterStyle, resolveJapaneseMapStyle, type MapStyleId } from '../data/map/vectorStyles';
import { calculateJapanRoute } from '../data/routing/router';
import { RouteImport, useRouteImport } from './RouteImport';
import { useSimStore } from '../store/simStore';
import type {
  DrivingPreset,
  NamedLocation,
  RoutePlan,
  RoutePreference,
  SearchResultItem,
} from '../types';
import { distanceMeters, formatDistanceJa, formatDurationJa } from '../utils/geo';

interface MapSelectorModalProps {
  onToggleVoice: () => void;
  onStartDrive: (startCoord: NamedLocation['coord'], route: RoutePlan | null) => Promise<void>;
}

const modes = [
  ['free', 'フリードライブ'],
  ['nav', 'かんたんナビ'],
  ['import', 'ルートインポート'],
] as const;
type DriveMode = (typeof modes)[number][0];
type MapPickMode = 'origin' | 'destination';
type SetupBaseMap = Exclude<MapStyleId, 'pale'>;

export const MapSelectorModal: React.FC<MapSelectorModalProps> = ({ onStartDrive, onToggleVoice }) => {
  const {
    isSetupOpen,
    setSetupOpen,
    hasStartedDrive,
    voiceEnabled,
    isStartingDrive,
    origin: selectedOrigin,
    destination: selectedDestination,
    routePreference,
    setOrigin,
    setDestination,
    setRoutePreference,
    setActiveRoute,
  } = useSimStore();

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const originMarkerRef = useRef<maplibregl.Marker | null>(null);
  const destMarkerRef = useRef<maplibregl.Marker | null>(null);

  const [mode, setMode] = useState<DriveMode>('nav');
  const imported = useRouteImport();
  const isImport = mode === 'import';
  const origin = isImport && imported.plan ? imported.plan.origin : selectedOrigin;
  const destination = isImport
    ? (imported.plan?.destination ?? null)
    : mode === 'nav'
      ? selectedDestination
      : null;
  const [pickMode, setPickMode] = useState<MapPickMode>('destination');
  const pickModeRef = useRef<MapPickMode | null>(null);
  pickModeRef.current = isImport ? null : mode === 'free' ? 'origin' : pickMode;

  const [baseMap, setBaseMap] = useState<SetupBaseMap>('liberty');
  const mountedBaseMapRef = useRef<SetupBaseMap | null>(null);
  const [originQuery, setOriginQuery] = useState(origin.label);
  const [destQuery, setDestQuery] = useState(destination?.label ?? '');
  const [searchTarget, setSearchTarget] = useState<MapPickMode | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [emptySearch, setEmptySearch] = useState(false);

  const [computedRoute, setPreviewRoute] = useState<RoutePlan | null>(null);
  const previewRoute = isImport ? imported.plan : mode === 'nav' && destination ? computedRoute : null;
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  const searchRef = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);
  const [launchError, setLaunchError] = useState('');
  useEffect(() => () => searchRef.current?.abort(), [isSetupOpen]);

  function switchMode(next: DriveMode) {
    if (next === mode) return;
    searchRef.current?.abort();
    setSearchResults([]);
    setEmptySearch(false);
    setSearching(false);
    setSearchTarget(null);
    setPickMode(next === 'free' ? 'origin' : 'destination');
    setMode(next);
  }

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
      attributionControl: { compact: false },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    map.on('click', (e) => {
      if (!pickModeRef.current) return;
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
    if (!isSetupOpen) {
      setSearching(false);
      setEmptySearch(false);
      setSearchResults([]);
      return;
    }
    setLaunchError('');
    if (mode !== 'nav' || !destination) {
      setRouting(false);
      setPreviewRoute(null);
      setRouteError(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setPreviewRoute(null);
    setRouting(true);
    setRouteError(null);

    const timer = setTimeout(() => {
      calculateJapanRoute(origin, destination, routePreference, undefined, controller.signal)
        .then((route) => {
          if (cancelled) return;
          setPreviewRoute(route);
          setRouting(false);
        })
        .catch((err) => {
          if (cancelled) return;
          console.warn('Route calculation failed:', err);
          setPreviewRoute(null);
          setRouteError(err instanceof Error ? err.message : '経路を計算できませんでした。');
          setRouting(false);
        });
    }, 400);

    return () => {
      clearTimeout(timer);
      controller.abort();
      cancelled = true;
    };
  }, [isSetupOpen, origin, destination, routePreference, retry, mode]);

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
    originMarkerRef.current =
      isImport && !previewRoute
        ? null
        : new maplibregl.Marker({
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

    if (map.isStyleLoaded()) drawRouteLayer();
    else map.once('idle', drawRouteLayer);
    map.on('style.load', drawRouteLayer);

    // Fit map view to origin + destination
    if (previewRoute && previewRoute.geometry.length >= 2) {
      const bounds = new maplibregl.LngLatBounds();
      for (const c of previewRoute.geometry) bounds.extend([c.lng, c.lat]);
      map.fitBounds(bounds, {
        padding: { top: 80, bottom: 80, left: 450, right: 70 },
        maxZoom: 15,
        duration: 550,
      });
    } else if (destination) {
      const bounds = new maplibregl.LngLatBounds();
      bounds.extend([origin.coord.lng, origin.coord.lat]);
      bounds.extend([destination.coord.lng, destination.coord.lat]);
      map.fitBounds(bounds, {
        padding: { top: 90, bottom: 90, left: 450, right: 70 },
        maxZoom: 15,
        duration: 500,
      });
    } else if (!isImport) {
      map.flyTo({ center: [origin.coord.lng, origin.coord.lat], zoom: 14.5, duration: 450 });
    }

    return () => {
      map.off('style.load', drawRouteLayer);
      map.off('idle', drawRouteLayer);
    };
  }, [isSetupOpen, origin, destination, previewRoute, baseMap, isImport]);

  if (!isSetupOpen) return null;

  const runSearch = async (target: MapPickMode, query: string) => {
    searchRef.current?.abort();
    const controller = new AbortController();
    searchRef.current = controller;
    setSearching(false);
    setSearchResults([]);
    setEmptySearch(false);
    setSearchTarget(target);
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const items = await searchJapanLocations(query, controller.signal);
      if (controller.signal.aborted) return;
      setSearchResults(items);
      setEmptySearch(!items.length);
    } finally {
      if (!controller.signal.aborted) setSearching(false);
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
    searchRef.current?.abort();
    setEmptySearch(false);
    setSearching(false);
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
    setLaunchError('');
    try {
      await onStartDrive(origin.coord, previewRoute);
      setActiveRoute(previewRoute);
    } catch (error) {
      setLaunchError(
        error instanceof Error ? error.message : '読み込みに失敗しました。再試行してください。',
      );
    }
  };

  const startOffset = previewRoute
    ? distanceMeters(previewRoute.origin.coord, previewRoute.geometry[0])
    : 0;
  const endOffset = previewRoute
    ? distanceMeters(previewRoute.destination.coord, previewRoute.geometry.at(-1)!)
    : 0;

  return (
    <div className="fixed inset-0 z-40 flex bg-slate-950" inert={isStartingDrive}>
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
            disabled={isStartingDrive}
            onClick={() => setSetupOpen(false)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700/80 text-xs font-medium shadow-xl backdrop-blur-md"
          >
            <X className="w-4 h-4" />
            走行へ戻る
          </button>
        )}
      </div>

      {!isImport && (
        <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-10 pointer-events-none hidden md:flex items-center gap-2 px-4 py-2 rounded-full bg-slate-900/85 backdrop-blur-md border border-slate-700/80 text-xs text-slate-200 shadow-lg">
          <MapPin
            className={`w-3.5 h-3.5 ${pickMode === 'origin' ? 'text-emerald-400' : 'text-rose-400'}`}
          />
          <span>
            地図をクリックすると
            <strong className={pickMode === 'origin' ? 'text-emerald-300 mx-1' : 'text-rose-300 mx-1'}>
              {pickMode === 'origin' ? '出発地 (S)' : '目的地 (G)'}
            </strong>
            を配置できます
          </span>
        </div>
      )}
      {/* Left Floating Navigation Planner Panel */}
      <div className="relative self-start z-10 m-4 w-[395px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-slate-950/92 backdrop-blur-xl border border-slate-700/80 shadow-2xl overflow-hidden">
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
              <p className="text-[11px] text-slate-400">日本の地図・標高から3D再現 — 旅行＆道覚えナビ</p>
            </div>
          </div>
        </div>

        <div
          role="group"
          aria-label="ドライブモード"
          className="mx-4 mt-3 grid grid-cols-[1fr_0.92fr_1.15fr] gap-1 p-1 bg-slate-900 border border-slate-800 rounded-xl"
        >
          {modes.map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={mode === id}
              onClick={() => switchMode(id)}
              className={`rounded-lg py-2.5 text-[11px] font-semibold transition ${mode === id ? 'bg-sky-500 text-white shadow' : 'text-slate-400 hover:bg-slate-800 hover:text-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {/* Scrollable Body */}
        <div key={mode} className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {isImport ? (
            <RouteImport data={imported} voiceEnabled={voiceEnabled} onToggleVoice={onToggleVoice} />
          ) : (
            <>
              {mode === 'free' && (
                <p className="text-xs leading-relaxed text-slate-300">
                  地図をクリックするか、地名や座標で出発地を選んでください。目的地を決めずに自由に走れます。
                </p>
              )}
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
                      地図で指定{pickMode === 'origin' ? ' ✓' : ''}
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
                      placeholder={
                        PHOTON_SEARCH_URL ? '駅名・住所・施設名（例: 渋谷駅）' : '地名・住所・緯度経度'
                      }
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

                {mode === 'nav' && (
                  <>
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
                          目的地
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
                  </>
                )}
                {/* Search Results Dropdown */}
                {(emptySearch || searching || searchResults.length > 0) && (
                  <div className="rounded-xl border border-slate-700 bg-slate-900 shadow-xl overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-1.5 bg-slate-800/80 text-[11px] text-slate-300">
                      <span>
                        {searching
                          ? '日本の地名を検索中...'
                          : `${searchTarget === 'origin' ? '出発地' : '目的地'}の候補 (${searchResults.length}件)`}
                      </span>
                      <button
                        onClick={() => {
                          searchRef.current?.abort();
                          setSearching(false);
                          setEmptySearch(false);
                          setSearchResults([]);
                          setSearchTarget(null);
                        }}
                        className="text-slate-400 hover:text-white"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {emptySearch && (
                      <p className="p-3 text-xs text-amber-300">
                        候補を取得できませんでした。住所や座標で検索するか、地図上で指定してください。
                      </p>
                    )}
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
                            <div className="text-[10px] text-slate-400 truncate">{item.sublabel}</div>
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
                        道路データを読み込み、端末内で経路を計算中…
                      </div>
                    ) : routeError ? (
                      <div className="text-xs text-amber-400">
                        {routeError}{' '}
                        <button className="underline" onClick={() => setRetry((n) => n + 1)}>
                          再試行
                        </button>
                      </div>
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
                        {(startOffset >= 30 || endOffset >= 30) && (
                          <p className="text-[11px] text-slate-300">
                            ピンから道路までの距離　出発地 {Math.round(startOffset)}m ・ 目的地{' '}
                            {Math.round(endOffset)}m
                          </p>
                        )}
                        <p className="text-[11px] text-slate-400">
                          {previewRoute.provider === 'osm'
                            ? '端末内ナビ · 交通規制や所要時間は目安です'
                            : '簡易ナビ · 地図から推定した経路です。右左折禁止などは反映されません'}
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>
              )}

              {mode === 'nav' && (
                <>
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
                </>
              )}
            </>
          )}
        </div>

        {/* Primary Launch CTA */}
        <div className="p-4 border-t border-slate-800 bg-slate-950/95 space-y-2">
          {!isImport && !PHOTON_SEARCH_URL && (
            <p className="text-[11px] text-slate-400">
              地名・住所は国土地理院で検索。施設が見つからない場合は地図で指定できます。
            </p>
          )}
          {launchError && (
            <div role="alert" className="text-xs text-amber-300">
              {launchError}
            </div>
          )}
          <p className="text-[11px] text-slate-300">
            予習用です。車線・標識・信号・高低差は推定を含みます。
          </p>
          <button
            onClick={handleLaunchDrive}
            disabled={isStartingDrive || (mode !== 'free' && !previewRoute)}
            className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-sm shadow-lg shadow-sky-500/20 transition cursor-pointer"
          >
            {isStartingDrive ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                日本の道路・標高データを生成中...
              </>
            ) : isImport ? (
              previewRoute ? (
                'このルートでドライブ開始'
              ) : (
                'ルートファイルを選択してください'
              )
            ) : mode === 'nav' && !destination ? (
              '目的地を指定してください'
            ) : destination && !previewRoute ? (
              routing ? (
                'ルート検索中…'
              ) : (
                '経路を確認してください'
              )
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
            WASD / 矢印キーで運転・Cで視点切替{mode !== 'free' && '・Pでオートドライブ'}
          </p>
        </div>
      </div>
    </div>
  );
};
