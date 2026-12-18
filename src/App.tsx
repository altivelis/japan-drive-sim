import React, { useCallback, useEffect, useRef } from 'react';
import { SimEngine } from './engine/SimEngine';
import { useSimStore } from './store/simStore';
import type { GeoCoord, GroundMapStyle, RoutePlan, TimeOfDay } from './types';
import { DrivingHUD } from './ui/DrivingHUD';
import { MapSelectorModal } from './ui/MapSelectorModal';

export const App: React.FC = () => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SimEngine | null>(null);

  const isSetupOpen = useSimStore((s) => s.isSetupOpen);

  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;

    const store = useSimStore.getState();
    const engine = new SimEngine(container, {
      onTelemetry: (t) => useSimStore.getState().setTelemetry(t),
      onNavProgress: (p) => useSimStore.getState().setNavProgress(p),
      onRouteUpdated: (r) => useSimStore.getState().setActiveRoute(r),
      onCameraModeChanged: (m) => useSimStore.getState().setCameraMode(m),
      onAutoDriveChanged: (v) => useSimStore.getState().setAutoDriveEnabled(v),
      onToggleMapRequest: () => {
        const cur = useSimStore.getState();
        if (cur.hasStartedDrive && !cur.isStartingDrive) {
          cur.setSetupOpen(!cur.isSetupOpen);
        }
      },
      onLoadingChunksChanged: (c) => useSimStore.getState().setLoadingChunks(c),
      onPlateauStatusChanged: (areas) => useSimStore.getState().setPlateauAreas(areas),
      onToast: (msg) => useSimStore.getState().showToast(msg),
    });

    engine.setCameraMode(store.cameraMode);
    engine.setTimeOfDay(store.timeOfDay);
    engine.setGroundStyle(store.groundStyle);
    engine.setLandmarksVisible(store.landmarksVisible);
    engine.setPlateauEnabled(store.plateauEnabled, true);
    engine.setArGuideVisible(store.arGuideVisible);
    engine.setVoiceEnabled(store.voiceEnabled);
    engine.setPaused(true);

    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Pause simulation while setup modal is open
  useEffect(() => {
    engineRef.current?.setPaused(isSetupOpen);
  }, [isSetupOpen]);

  const handleStartDrive = useCallback(async (startCoord: GeoCoord, route: RoutePlan | null) => {
    const engine = engineRef.current;
    if (!engine) return;
    const store = useSimStore.getState();
    store.setStartingDrive(true);
    try {
      await engine.startDrive(startCoord, route);
      store.setHasStartedDrive(true);
      store.setSetupOpen(false);
      engine.setPaused(false);
      store.showToast(
        route
          ? `${route.destination.label} への案内を開始しました`
          : 'フリードライブを開始しました（左側通行）',
      );
    } catch (err) {
      console.error('Failed to start drive:', err);
      throw err;
    } finally {
      store.setStartingDrive(false);
    }
  }, []);

  const handleCycleCamera = useCallback(() => {
    const cur = useSimStore.getState().cameraMode;
    const order = ['driver', 'hood', 'chase', 'overhead'] as const;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    engineRef.current?.setCameraMode(next);
  }, []);

  const handleSetTimeOfDay = useCallback((time: TimeOfDay) => {
    useSimStore.getState().setTimeOfDay(time);
    engineRef.current?.setTimeOfDay(time);
  }, []);

  const handleSetGroundStyle = useCallback((style: GroundMapStyle) => {
    useSimStore.getState().setGroundStyle(style);
    engineRef.current?.setGroundStyle(style);
  }, []);

  const handleToggleLandmarks = useCallback(() => {
    const next = !useSimStore.getState().landmarksVisible;
    useSimStore.getState().setLandmarksVisible(next);
    engineRef.current?.setLandmarksVisible(next);
  }, []);

  const handleTogglePlateau = useCallback(() => {
    const next = !useSimStore.getState().plateauEnabled;
    useSimStore.getState().setPlateauEnabled(next);
    engineRef.current?.setPlateauEnabled(next);
  }, []);

  const handleToggleArGuide = useCallback(() => {
    const next = !useSimStore.getState().arGuideVisible;
    useSimStore.getState().setArGuideVisible(next);
    engineRef.current?.setArGuideVisible(next);
  }, []);

  const handleToggleVoice = useCallback(() => {
    const next = !useSimStore.getState().voiceEnabled;
    useSimStore.getState().setVoiceEnabled(next);
    engineRef.current?.setVoiceEnabled(next);
  }, []);

  const handleToggleAutoDrive = useCallback(() => {
    const next = !useSimStore.getState().autoDriveEnabled;
    engineRef.current?.setAutoDrive(next);
  }, []);

  const handleSetAutoSpeed = useCallback((mult: number) => {
    useSimStore.getState().setAutoDriveSpeed(mult);
    engineRef.current?.setAutoDriveSpeed(mult);
  }, []);

  const handleRespawn = useCallback(() => {
    engineRef.current?.respawnOnNearestRoad();
  }, []);

  const handleWarpToStep = useCallback((stepIndex: number) => {
    engineRef.current?.warpToStep(stepIndex);
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-slate-950">
      {/* Persistent Three.js 3D Viewport */}
      <div ref={viewportRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Driving Cockpit HUD */}
      <DrivingHUD
        onQualityChange={(low)=>engineRef.current?.setLowQuality(low)}
        onCycleCamera={handleCycleCamera}
        onSetTimeOfDay={handleSetTimeOfDay}
        onSetGroundStyle={handleSetGroundStyle}
        onToggleLandmarks={handleToggleLandmarks}
        onTogglePlateau={handleTogglePlateau}
        onToggleArGuide={handleToggleArGuide}
        onToggleVoice={handleToggleVoice}
        onToggleAutoDrive={handleToggleAutoDrive}
        onSetAutoSpeed={handleSetAutoSpeed}
        onRespawn={handleRespawn}
        onWarpToStep={handleWarpToStep}
      />

      {/* Interactive 2D Map & Route Navigation Setup */}
      <MapSelectorModal onStartDrive={handleStartDrive} onToggleVoice={handleToggleVoice} />
    </div>
  );
};

export default App;
