import { create } from 'zustand';
import { DRIVING_PRESETS } from '../config/constants';
import type {
  CameraMode,
  GroundMapStyle,
  NamedLocation,
  NavProgress,
  RoutePlan,
  RoutePreference,
  TimeOfDay,
  VehicleTelemetry,
} from '../types';

interface SimStoreState {
  isSetupOpen: boolean;
  hasStartedDrive: boolean;
  isStartingDrive: boolean;

  origin: NamedLocation;
  destination: NamedLocation | null;
  routePreference: RoutePreference;
  activeRoute: RoutePlan | null;

  telemetry: VehicleTelemetry;
  navProgress: NavProgress;

  cameraMode: CameraMode;
  timeOfDay: TimeOfDay;
  groundStyle: GroundMapStyle;
  landmarksVisible: boolean;
  plateauEnabled: boolean;
  plateauAreas: string[];
  arGuideVisible: boolean;
  voiceEnabled: boolean;
  autoDriveEnabled: boolean;
  autoDriveSpeed: number;
  stepsDrawerOpen: boolean;
  mapillaryOpen: boolean;
  controlsHelpOpen: boolean;
  loadingChunks: number;
  toastMessage: string | null;

  setSetupOpen: (open: boolean) => void;
  setHasStartedDrive: (started: boolean) => void;
  setStartingDrive: (loading: boolean) => void;
  setOrigin: (loc: NamedLocation) => void;
  setDestination: (loc: NamedLocation | null) => void;
  setRoutePreference: (pref: RoutePreference) => void;
  setActiveRoute: (route: RoutePlan | null) => void;
  setTelemetry: (t: VehicleTelemetry) => void;
  setNavProgress: (p: NavProgress) => void;
  setCameraMode: (mode: CameraMode) => void;
  setTimeOfDay: (time: TimeOfDay) => void;
  setGroundStyle: (style: GroundMapStyle) => void;
  setLandmarksVisible: (v: boolean) => void;
  setPlateauEnabled: (v: boolean) => void;
  setPlateauAreas: (areas: string[]) => void;
  setArGuideVisible: (v: boolean) => void;
  setVoiceEnabled: (v: boolean) => void;
  setAutoDriveEnabled: (v: boolean) => void;
  setAutoDriveSpeed: (mult: number) => void;
  setStepsDrawerOpen: (v: boolean) => void;
  setMapillaryOpen: (v: boolean) => void;
  setControlsHelpOpen: (v: boolean) => void;
  setLoadingChunks: (count: number) => void;
  showToast: (msg: string) => void;
}

const defaultPreset = DRIVING_PRESETS[0];

let toastTimer: number | null = null;

export const useSimStore = create<SimStoreState>((set) => ({
  isSetupOpen: true,
  hasStartedDrive: false,
  isStartingDrive: false,

  origin: defaultPreset.origin,
  destination: defaultPreset.destination ?? null,
  routePreference: defaultPreset.preference ?? 'recommended',
  activeRoute: null,

  telemetry: {
    geoCoord: defaultPreset.origin.coord,
    headingDeg: 0,
    speedKmh: 0,
    steerDeg: 0,
    gear: 'D',
    turnSignal: 'off',
    slopePercent: 0,
    elevationMeters: 0,
    currentRoadName: '待機中',
    speedLimitKmh: 50,
    isOnBridge: false,
    isInTunnel: false,
    brakeActive: false,
  },

  navProgress: {
    active: false,
    currentStepIndex: 0,
    nextStep: null,
    followingStep: null,
    distanceToNextStepM: 0,
    remainingDistanceM: 0,
    remainingDurationS: 0,
    offRoute: false,
    rerouting: false,
    arrived: false,
    progressRatio: 0,
    closestRouteIndex: 0,
  },

  cameraMode: 'driver',
  timeOfDay: 'day',
  groundStyle: 'photo',
  landmarksVisible: true,
  plateauEnabled: true,
  plateauAreas: [],
  arGuideVisible: true,
  voiceEnabled: true,
  autoDriveEnabled: false,
  autoDriveSpeed: 1.0,
  stepsDrawerOpen: false,
  mapillaryOpen: false,
  controlsHelpOpen: false,
  loadingChunks: 0,
  toastMessage: null,

  setSetupOpen: (isSetupOpen) => set({ isSetupOpen }),
  setHasStartedDrive: (hasStartedDrive) => set({ hasStartedDrive }),
  setStartingDrive: (isStartingDrive) => set({ isStartingDrive }),
  setOrigin: (origin) => set({ origin }),
  setDestination: (destination) => set({ destination }),
  setRoutePreference: (routePreference) => set({ routePreference }),
  setActiveRoute: (activeRoute) => set({ activeRoute }),
  setTelemetry: (telemetry) => set({ telemetry }),
  setNavProgress: (navProgress) => set({ navProgress }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setTimeOfDay: (timeOfDay) => set({ timeOfDay }),
  setGroundStyle: (groundStyle) => set({ groundStyle }),
  setLandmarksVisible: (landmarksVisible) => set({ landmarksVisible }),
  setPlateauEnabled: (plateauEnabled) => set({ plateauEnabled }),
  setPlateauAreas: (plateauAreas) => set({ plateauAreas }),
  setArGuideVisible: (arGuideVisible) => set({ arGuideVisible }),
  setVoiceEnabled: (voiceEnabled) => set({ voiceEnabled }),
  setAutoDriveEnabled: (autoDriveEnabled) => set({ autoDriveEnabled }),
  setAutoDriveSpeed: (autoDriveSpeed) => set({ autoDriveSpeed }),
  setStepsDrawerOpen: (stepsDrawerOpen) => set({ stepsDrawerOpen }),
  setMapillaryOpen: (mapillaryOpen) => set({ mapillaryOpen }),
  setControlsHelpOpen: (controlsHelpOpen) => set({ controlsHelpOpen }),
  setLoadingChunks: (loadingChunks) => set({ loadingChunks }),
  showToast: (msg) => {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = window.setTimeout(() => {
      set({ toastMessage: null });
    }, 3200);
  },
}));
