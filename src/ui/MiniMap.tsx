import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Compass, Layers, Maximize2 } from 'lucide-react';
import { buildGsiRasterStyle, resolveJapaneseMapStyle, type MapStyleId } from '../data/map/vectorStyles';
import { useSimStore } from '../store/simStore';

export const MiniMap: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [headingUp, setHeadingUp] = useState(true);
  const [miniStyle, setMiniStyle] = useState<'bright' | 'pale'>('bright');

  const telemetry = useSimStore((s) => s.telemetry);
  const activeRoute = useSimStore((s) => s.activeRoute);
  const setSetupOpen = useSimStore((s) => s.setSetupOpen);

  useEffect(() => {
    if (!containerRef.current) return;
    let disposed = false;
    const initial = useSimStore.getState().telemetry.geoCoord;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: buildGsiRasterStyle('pale'),
      center: [initial.lng, initial.lat],
      zoom: 15.6,
      interactive: false,
      attributionControl: { compact: true },
    });

    mapRef.current = map;

    // Immediately upgrade to crisp Japanese OpenFreeMap vector map so Heading-Up labels stay upright!
    resolveJapaneseMapStyle('bright').then((vecStyle) => {
      if (disposed || !mapRef.current) return;
      map.setStyle(vecStyle);
    });

    return () => {
      disposed = true;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Switch MiniMap style when toggled
  const toggleStyle = () => {
    const next: 'bright' | 'pale' = miniStyle === 'bright' ? 'pale' : 'bright';
    setMiniStyle(next);
    const map = mapRef.current;
    if (!map) return;
    resolveJapaneseMapStyle(next as MapStyleId).then((st) => {
      if (mapRef.current === map) map.setStyle(st);
    });
  };

  // Draw active route & destination dot on mini-map (and re-apply after style switches)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const syncRoute = () => {
      if (!map.isStyleLoaded()) return;
      const lineGeo: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: activeRoute
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: {
                  type: 'LineString',
                  coordinates: activeRoute.geometry.map((c) => [c.lng, c.lat]),
                },
              },
            ]
          : [],
      };
      const goalGeo: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features:
          activeRoute && activeRoute.geometry.length > 0
            ? [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: {
                    type: 'Point',
                    coordinates: [
                      activeRoute.geometry[activeRoute.geometry.length - 1].lng,
                      activeRoute.geometry[activeRoute.geometry.length - 1].lat,
                    ],
                  },
                },
              ]
            : [],
      };

      const src = map.getSource('mini-route') as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(lineGeo);
      } else {
        map.addSource('mini-route', { type: 'geojson', data: lineGeo });
        map.addLayer({
          id: 'mini-route-outline',
          type: 'line',
          source: 'mini-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.9 },
        });
        map.addLayer({
          id: 'mini-route-line',
          type: 'line',
          source: 'mini-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#0284c7', 'line-width': 4.8, 'line-opacity': 0.95 },
        });
      }

      const goalSrc = map.getSource('mini-goal') as maplibregl.GeoJSONSource | undefined;
      if (goalSrc) {
        goalSrc.setData(goalGeo);
      } else {
        map.addSource('mini-goal', { type: 'geojson', data: goalGeo });
        map.addLayer({
          id: 'mini-goal-dot',
          type: 'circle',
          source: 'mini-goal',
          paint: {
            'circle-radius': 7,
            'circle-color': '#ef4444',
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 2.5,
          },
        });
      }
    };

    if (map.isStyleLoaded()) syncRoute();
    map.on('style.load', syncRoute);
    return () => {
      map.off('style.load', syncRoute);
    };
  }, [activeRoute]);

  // Follow vehicle position & heading smoothly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const dynamicZoom = telemetry.speedKmh > 110 ? 14.3 : telemetry.speedKmh > 65 ? 15.0 : 15.7;
    map.jumpTo({
      center: [telemetry.geoCoord.lng, telemetry.geoCoord.lat],
      bearing: headingUp ? telemetry.headingDeg : 0,
      zoom: dynamicZoom,
    });
  }, [telemetry.geoCoord.lat, telemetry.geoCoord.lng, telemetry.headingDeg, telemetry.speedKmh, headingUp]);

  return (
    <div className="relative w-64 h-48 rounded-2xl overflow-hidden border-2 border-slate-700/80 shadow-2xl bg-slate-900">
      <div ref={containerRef} className="w-full h-full" />

      {/* Dead-center car chevron */}
      <div
        className="pointer-events-none absolute left-1/2 top-1/2"
        style={{
          transform: `translate(-50%, -50%) rotate(${headingUp ? 0 : telemetry.headingDeg}deg)`,
        }}
      >
        <svg width="24" height="24" viewBox="0 0 28 28" className="drop-shadow-[0_2px_4px_rgba(0,0,0,0.85)]">
          <path d="M14 2L24 24L14 19L4 24L14 2Z" fill="#0ea5e9" stroke="#ffffff" strokeWidth="2.2" />
        </svg>
      </div>

      {/* Controls overlay */}
      <div className="absolute top-2 right-2 flex gap-1">
        <button
          onClick={toggleStyle}
          className="p-1.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur"
          title={miniStyle === 'bright' ? 'ベクター地図（クリックで国土地理院淡色）' : '国土地理院淡色（クリックでベクター地図）'}
        >
          <Layers className="w-3.5 h-3.5 text-emerald-400" />
        </button>
        <button
          onClick={() => setHeadingUp((v) => !v)}
          className="p-1.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur"
          title={headingUp ? '進行方向上（クリックで北上）' : '北上固定（クリックで進行方向上）'}
        >
          <Compass className={`w-3.5 h-3.5 ${headingUp ? 'text-sky-400' : 'text-slate-400'}`} />
        </button>
        <button
          onClick={() => setSetupOpen(true)}
          className="p-1.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 text-slate-200 border border-slate-700/80 backdrop-blur"
          title="全体地図・目的地変更 (M)"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="pointer-events-none absolute bottom-1.5 left-2 px-1.5 py-0.5 rounded bg-slate-950/75 text-[9px] text-slate-200">
        {headingUp ? '進行方向上' : '北上'} ・ {miniStyle === 'bright' ? 'ベクター' : '地理院'}
      </div>
    </div>
  );
};
