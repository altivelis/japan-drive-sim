import * as THREE from 'three';
import { DEFAULT_JAPAN_CENTER } from '../config/constants';
import { calculateJapanRoute } from '../data/routing/router';
import { NavTracker } from '../navigation/NavTracker';
import type {
  CameraMode,
  GeoCoord,
  GroundMapStyle,
  NavProgress,
  RoutePlan,
  TimeOfDay,
  VehicleTelemetry,
} from '../types';
import { bearingDeg, routePoint } from '../utils/geo';
import { CameraRig } from './CameraRig';
import { ChunkManager } from './ChunkManager';
import { EnvironmentRig } from './EnvironmentRig';
import { GeoOrigin } from './GeoOrigin';
import { InputManager } from './InputManager';
import { NavOverlay3D } from './NavOverlay3D';
import { PlateauManager } from './PlateauManager';
import { VehicleController } from './VehicleController';

export interface SimEngineCallbacks {
  onTelemetry: (t: VehicleTelemetry) => void;
  onNavProgress: (p: NavProgress) => void;
  onRouteUpdated: (route: RoutePlan | null) => void;
  onCameraModeChanged: (mode: CameraMode) => void;
  onAutoDriveChanged: (enabled: boolean) => void;
  onToggleMapRequest: () => void;
  onLoadingChunksChanged: (count: number) => void;
  onPlateauStatusChanged: (activeAreas: string[]) => void;
  onToast: (msg: string) => void;
}

export class SimEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly origin: GeoOrigin;
  private readonly chunks: ChunkManager;
  private readonly plateau: PlateauManager;
  private readonly vehicle: VehicleController;
  private readonly cameraRig: CameraRig;
  private readonly envRig: EnvironmentRig;
  private readonly navOverlay: NavOverlay3D;
  private readonly input: InputManager;
  private readonly navTracker = new NavTracker();

  private rafId = 0;
  private lastTimeMs = 0;
  private elapsedSec = 0;
  private uiSyncAccum = 0;
  private paused = false;
  private disposed = false;
  private lowQuality = false;
  private moving = false;
  private waitingForRoad = false;
  private reroute?: AbortController;

  private cancelReroute() {
    this.reroute?.abort();
    this.reroute = undefined;
    this.navTracker.setRerouting(false);
  }

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: SimEngineCallbacks,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      64,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.2,
      2600,
    );

    this.origin = new GeoOrigin(DEFAULT_JAPAN_CENTER.lat, DEFAULT_JAPAN_CENTER.lng);
    this.chunks = new ChunkManager(
      this.origin,
      this.renderer.capabilities.getMaxAnisotropy(),
      callbacks.onLoadingChunksChanged,
      () => this.navOverlay.forceRebuild(),
    );
    this.scene.add(this.chunks.worldGroup);

    // Project PLATEAU LOD2 3D Buildings streamer (auto-hides fallback procedural buildings where PLATEAU is loaded)
    this.plateau = new PlateauManager(
      this.origin,
      this.camera,
      this.renderer,
      (areas) => this.callbacks.onPlateauStatusChanged(areas),
      () => this.chunks.refreshBuildingVisibility(),
    );
    this.chunks.setProceduralBuildingMask((center) => this.plateau.hasCoverageAt(center));
    this.scene.add(this.plateau.rootGroup);

    this.vehicle = new VehicleController(this.origin, this.chunks);
    this.scene.add(this.vehicle.carMesh.root);

    this.cameraRig = new CameraRig(this.camera);
    this.envRig = new EnvironmentRig(this.scene);
    this.envRig.applyTimeOfDay('day', this.vehicle.carMesh);

    this.navOverlay = new NavOverlay3D(this.origin, this.chunks);
    this.scene.add(this.navOverlay.group);

    this.input = new InputManager(this.renderer.domElement, {
      onToggleCamera: () => {
        const next = this.cameraRig.cycleMode(this.vehicle);
        this.callbacks.onCameraModeChanged(next);
      },
      onRespawn: () => {
        if (!this.paused && !this.moving) this.respawnOnNearestRoad();
      },
      onToggleAutoDrive: () => {
        if (!this.paused) this.setAutoDrive(!this.vehicle.autoDriveEnabled);
      },
      onToggleMap: () => this.callbacks.onToggleMapRequest(),
      onTurnSignal: (dir) => this.vehicle.toggleTurnSignal(dir),
      onStepJump: (delta) => this.jumpRelativeStep(delta),
    });

    window.addEventListener('resize', this.handleResize);
    this.lastTimeMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private handleResize = () => {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.plateau.handleResize();
  };

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.reroute) this.cancelReroute();
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode, this.vehicle);
    this.callbacks.onCameraModeChanged(mode);
  }

  setTimeOfDay(time: TimeOfDay): void {
    this.envRig.applyTimeOfDay(time, this.vehicle.carMesh);
    this.chunks.setNightMode(time !== 'day');
  }

  setLowQuality(low: boolean) {
    this.lowQuality = low;
    this.renderer.setPixelRatio(
      low ? Math.min(1, window.devicePixelRatio) : Math.min(2, window.devicePixelRatio),
    );
    this.camera.far = low ? 1200 : 2600;
    this.camera.updateProjectionMatrix();
    this.plateau.setLowQuality(low);
    this.handleResize();
  }

  setGroundStyle(style: GroundMapStyle): void {
    this.chunks.setGroundStyle(style);
  }

  setLandmarksVisible(visible: boolean): void {
    this.chunks.setLandmarksVisible(visible);
  }

  setPlateauEnabled(enabled: boolean, silent = false): void {
    this.plateau.setEnabled(enabled);
    if (enabled) {
      const geo = this.vehicle.getTelemetry().geoCoord;
      if (!silent) this.plateau.updateLocation(geo, true);
    }
    if (!silent) {
      this.callbacks.onToast(
        enabled
          ? 'Project PLATEAU 3D建物 ON（対応都市を自動読込）'
          : 'PLATEAU OFF（全国共通・国土地理院3D建物表示）',
      );
    }
  }

  setArGuideVisible(visible: boolean): void {
    this.navOverlay.setEnabled(visible);
  }

  setVoiceEnabled(enabled: boolean): void {
    this.navTracker.voice.enabled = enabled;
  }

  setAutoDrive(enabled: boolean): void {
    if (enabled && !this.navTracker.getRoute()) {
      this.callbacks.onToast('オートドライブには目的地ルートの設定が必要です');
      return;
    }
    this.vehicle.autoDriveEnabled = enabled;
    this.callbacks.onAutoDriveChanged(enabled);
    this.callbacks.onToast(enabled ? 'オートドライブ ON（自動巡航）' : 'マニュアル運転に切替');
  }

  setAutoDriveSpeed(multiplier: number): void {
    this.vehicle.autoDriveSpeedMultiplier = multiplier;
  }

  async startDrive(startCoord: GeoCoord, route: RoutePlan | null): Promise<void> {
    const spawnCoord = route && route.geometry.length >= 2 ? route.geometry[0] : startCoord;
    let initialHeading = 0;
    if (route && route.geometry.length >= 2) {
      initialHeading = bearingDeg(route.geometry[0], route.geometry[1]);
    }

    if (this.moving) throw new Error('移動中です。少し待ってから再試行してください。');
    this.cancelReroute();
    await this.chunks.prepareStart(spawnCoord);
    if (this.disposed) return;
    this.vehicle.autoDriveEnabled = false;
    this.callbacks.onAutoDriveChanged(false);
    this.chunks.clearAll();
    this.plateau.clearAll();
    this.navOverlay.clear();
    this.origin.setOrigin(spawnCoord.lat, spawnCoord.lng);

    // Wait for immediate center chunk (DEM + roads + dense GSI Z16 buildings)
    await this.chunks.ensureImmediateArea(spawnCoord, initialHeading);

    const snapped = this.chunks.findNearestRoadSpawn(
      spawnCoord,
      route ? initialHeading : undefined,
      route?.provider === 'import' ? 12 : undefined,
    );
    this.vehicle.placeAt(
      snapped.geoCoord,
      route ? initialHeading : snapped.headingDeg,
      snapped.elevation,
      snapped.layer,
    );

    // Trigger PLATEAU 3D Tiles streaming for the current municipality in background
    this.plateau.syncOriginTransform();
    this.plateau.updateLocation(snapped.geoCoord, true);

    this.navTracker.setRoute(route, true);
    this.navOverlay.forceRebuild();
    this.cameraRig.setMode(this.cameraRig.mode, this.vehicle);

    this.callbacks.onTelemetry(this.vehicle.getTelemetry());
    this.callbacks.onNavProgress(this.navTracker.update(snapped.geoCoord, 0));
  }

  respawnOnNearestRoad(): void {
    const route = this.navTracker.getRoute();
    if (this.paused || this.moving) return;
    if (route?.provider === 'import') {
      if (this.vehicle.autoDriveEnabled) this.setAutoDrive(false);
      void this.moveToRoute(
        route,
        this.navTracker.getLastTraveledMeters(),
        '読み込んだルートに復帰しました',
      );
      return;
    }
    const t = this.vehicle.getTelemetry();
    const snapped = this.chunks.findNearestRoadSpawn(t.geoCoord, t.headingDeg);
    this.vehicle.placeAt(snapped.geoCoord, snapped.headingDeg, snapped.elevation, snapped.layer);
    this.callbacks.onToast('最寄り道路の左車線へ復帰しました');
  }

  async warpToStep(stepIndex: number): Promise<void> {
    const route = this.navTracker.getRoute();
    if (!route || this.paused) return;
    const step = route.steps[stepIndex];
    if (!step) return;

    const stepDist = route.cumulativeDistances[step.shapeStartIndex] ?? 0;
    await this.moveToRoute(
      route,
      stepDist - 110,
      `「${step.instructionJa}」の約${Math.round(Math.min(110, stepDist))}m手前へ移動しました`,
    );
  }

  private async moveToRoute(route: RoutePlan, distance: number, message: string): Promise<void> {
    const { coord, heading, index } = routePoint(route, distance);
    if (this.moving) return;
    this.moving = true;
    this.cancelReroute();
    try {
      await this.chunks.prepareStart(coord);
      if (this.disposed || this.navTracker.getRoute() !== route) return;
      const [lx, , lz] = this.origin.geoToLocal(coord, 0);
      if (Math.hypot(lx, lz) > 1200) {
        this.chunks.clearAll();
        this.origin.setOrigin(coord.lat, coord.lng);
        this.plateau.syncOriginTransform();
      }
      await this.chunks.ensureImmediateArea(coord, heading);
      if (this.disposed) return;
      const snapped = this.chunks.findNearestRoadSpawn(
        coord,
        heading,
        route.provider === 'import' ? 12 : undefined,
      );
      this.vehicle.placeAt(snapped.geoCoord, heading, snapped.elevation, snapped.layer);
      this.plateau.updateLocation(snapped.geoCoord, true);
      this.cameraRig.setMode(this.cameraRig.mode, this.vehicle);
      this.navTracker.jumpToGeometryIndex(index);
      this.navOverlay.forceRebuild();
      this.callbacks.onToast(message);
    } catch {
      this.callbacks.onToast('移動先の地図を読み込めませんでした。再試行してください。');
    } finally {
      this.moving = false;
    }
  }

  private jumpRelativeStep(delta: -1 | 1): void {
    const route = this.navTracker.getRoute();
    if (!route) return;
    const cur = this.navTracker.update(this.vehicle.getTelemetry().geoCoord, 0);
    const nextIdx = Math.max(1, Math.min(route.steps.length - 1, cur.currentStepIndex + delta));
    this.warpToStep(nextIdx);
  }

  private async triggerReroute(): Promise<void> {
    const curRoute = this.navTracker.getRoute();
    if (!curRoute || curRoute.provider === 'import') return;
    this.cancelReroute();
    const controller = new AbortController();
    this.reroute = controller;
    this.navTracker.setRerouting(true);
    const t = this.vehicle.getTelemetry();
    try {
      const updated = await calculateJapanRoute(
        { coord: t.geoCoord, label: '現在地' },
        curRoute.destination,
        curRoute.preference,
        t.headingDeg,
        controller.signal,
      );
      if (controller.signal.aborted || this.navTracker.getRoute() !== curRoute) return;
      this.navTracker.setRoute(updated, false);
      this.navOverlay.forceRebuild();
      this.callbacks.onRouteUpdated(updated);
      this.callbacks.onToast('新しいルートを再検索しました');
    } catch {
      if (!controller.signal.aborted) {
        this.navTracker.setRerouting(false);
        this.callbacks.onToast('再検索に失敗しました。元のルートを保持します。');
      }
    } finally {
      if (this.reroute === controller) this.reroute = undefined;
    }
  }

  private loop = (nowMs: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastTimeMs) / 1000));
    this.lastTimeMs = nowMs;
    if (this.paused || this.moving) return;
    const inputState = this.input.poll(dt);
    if (
      this.vehicle.autoDriveEnabled &&
      (inputState.brake > 0.02 || inputState.handbrake || Math.abs(inputState.steer) > 0.1)
    ) {
      this.setAutoDrive(false);
    }
    const simDt = dt * (this.vehicle.autoDriveEnabled ? this.vehicle.autoDriveSpeedMultiplier : 1);
    this.elapsedSec += simDt;
    const substeps = Math.ceil(simDt / 0.025);
    let navProg!: NavProgress;
    let traveledMeters = 0;
    for (let i = 0; i < substeps; i++) {
      const preGeo = this.origin.localToGeo(this.vehicle.pos.x, this.vehicle.pos.y, this.vehicle.pos.z);
      navProg = this.navTracker.update(
        preGeo,
        dt / substeps,
        () => {
          this.triggerReroute();
        },
        (this.vehicle.headingRad * 180) / Math.PI,
      );
      traveledMeters = this.navTracker.getLastTraveledMeters();

      this.vehicle.update(
        simDt / substeps,
        inputState,
        this.elapsedSec,
        this.navTracker.getRoute(),
        traveledMeters,
      );
      if (this.vehicle.waitingForRoad) {
        if (this.vehicle.autoDriveEnabled) this.setAutoDrive(false);
        if (!this.waitingForRoad)
          this.callbacks.onToast('走行先の道路を読み込み中です。再試行は自動です。');
        this.waitingForRoad = true;
        break;
      }
      this.waitingForRoad = false;
    }

    // Floating Origin recentering at 450m radius for jitter-free 100km+ drives
    if (Math.hypot(this.vehicle.pos.x, this.vehicle.pos.z) > 450) {
      const dx = this.vehicle.pos.x;
      const dz = this.vehicle.pos.z;
      this.origin.shiftByLocalDelta(dx, dz);
      this.chunks.shiftOrigin(dx, dz);
      this.vehicle.shiftOrigin(dx, dz);
      this.cameraRig.shiftOrigin(dx, dz);
      this.plateau.syncOriginTransform();
      this.navOverlay.forceRebuild();
    }

    const geoAfter = this.origin.localToGeo(this.vehicle.pos.x, this.vehicle.pos.y, this.vehicle.pos.z);
    this.chunks.updateAround(geoAfter, false, this.vehicle.headingRad);
    this.plateau.updateLocation(geoAfter);
    this.chunks.updateTrafficSignals(this.elapsedSec);
    this.navOverlay.update(
      dt,
      this.elapsedSec,
      this.navTracker.getRoute(),
      traveledMeters,
      navProg.nextStep,
      this.vehicle.pos.y,
      this.vehicle.currentLayer,
      this.vehicle.currentRoadId,
    );
    this.cameraRig.update(dt, this.vehicle, inputState.lookYawDelta);
    this.plateau.update();

    this.uiSyncAccum += dt;
    if (this.uiSyncAccum >= 0.066) {
      this.uiSyncAccum = 0;
      this.chunks.updateBuildingDetail(this.vehicle.pos.x, this.vehicle.pos.z, this.lowQuality);
      this.callbacks.onTelemetry(this.vehicle.getTelemetry());
      this.callbacks.onNavProgress(navProg);
    }

    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    this.disposed = true;
    this.cancelReroute();
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.input.dispose();
    this.chunks.dispose();
    this.plateau.dispose();
    this.navOverlay.clear();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
