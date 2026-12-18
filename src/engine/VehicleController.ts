import * as THREE from 'three';
import type { GeoCoord, RoutePlan, VehicleTelemetry } from '../types';
import { angleDiffRad, clamp, routePoint } from '../utils/geo';
import type { ChunkManager } from './ChunkManager';
import type { GeoOrigin } from './GeoOrigin';
import type { DrivingInputState } from './InputManager';
import { PlayerCarMesh } from './PlayerCarMesh';

const WHEELBASE = 2.7;
const MAX_FORWARD_SPEED = 55.6; // ~200 km/h (supports Japanese expressways & high-speed cruising!)
const MAX_REVERSE_SPEED = -8.5; // ~30 km/h

export class VehicleController {
  public readonly carMesh = new PlayerCarMesh();

  public pos = new THREE.Vector3(0, 0, 0);
  public headingRad = 0; // 0 = North (-Z), +PI/2 = East (+X)
  public speedMs = 0;
  public steerAngleRad = 0;
  public pitchRad = 0;
  public rollRad = 0;
  public gear: 'P' | 'D' | 'R' = 'D';
  public turnSignal: 'off' | 'left' | 'right' = 'off';
  public waitingForRoad = false;
  public currentLayer = 0;
  public currentRoadId?: string;
  private laneOffset = 0;

  public autoDriveEnabled = false;
  public autoDriveSpeedMultiplier = 1.0;

  private smoothSteerInput = 0;
  private currentRoadName = '一般道';
  private speedLimitKmh = 50;
  private slopePercent = 0;
  private isOnBridge = false;
  private isInTunnel = false;
  private brakeActive = false;
  private turnSignalAutoCancelAccum = 0;

  constructor(
    private readonly origin: GeoOrigin,
    private readonly chunks: ChunkManager,
  ) {}

  placeAt(geoCoord: GeoCoord, headingDeg: number, elevation?: number, layer = 0): void {
    const [lx, , lz] = this.origin.geoToLocal(geoCoord, 0);
    const surface = this.chunks.sampleDrivingSurface(lx, lz, elevation ?? 0, layer);
    this.pos.set(lx, elevation ?? surface.elevation, lz);
    this.headingRad = ((headingDeg % 360) * Math.PI) / 180;
    this.speedMs = 0;
    this.steerAngleRad = 0;
    this.smoothSteerInput = 0;
    this.pitchRad = 0;
    this.rollRad = 0;
    this.gear = 'D';
    this.currentLayer = surface.layer;
    this.currentRoadId = surface.roadId;
    this.laneOffset = surface.laneOffset;
    this.currentRoadName = surface.roadName;
    this.speedLimitKmh = surface.speedLimitKmh;
    this.syncMeshTransform();
  }

  toggleTurnSignal(dir: 'left' | 'right'): void {
    this.turnSignal = this.turnSignal === dir ? 'off' : dir;
    this.turnSignalAutoCancelAccum = 0;
  }

  shiftOrigin(dx: number, dz: number): void {
    this.pos.x -= dx;
    this.pos.z -= dz;
    this.syncMeshTransform();
  }

  private sampleRoutePointAtDist(route: RoutePlan, distM: number): [number, number] | null {
    const {coord,heading}=routePoint(route,distM);
    const [lx, , lz] = this.origin.geoToLocal(coord, 0);
    if(route.alignToRoad)return this.chunks.alignTrackPoint(lx,lz,heading,this.currentLayer);
    return [lx, lz];
  }

  private computeAutoDriveInput(route: RoutePlan, traveledMeters: number): DrivingInputState {
    const totalM = route.cumulativeDistances[route.cumulativeDistances.length - 1] ?? 0;
    const remainingM = Math.max(0, totalM - traveledMeters);
    if (remainingM < 12) {
      return { throttle: 0, brake: 1, steer: 0, handbrake: true, lookYawDelta: 0 };
    }

    const lookaheadM = clamp(12 + Math.abs(this.speedMs) * 0.95, 12, 42);
    const targetDist = Math.min(totalM, traveledMeters + lookaheadM);
    const prevPt = this.sampleRoutePointAtDist(route, Math.max(0, targetDist - 6));
    const targetPt = this.sampleRoutePointAtDist(route, targetDist);
    const nextPt = this.sampleRoutePointAtDist(route, Math.min(totalM, targetDist + 6));
    const farPt = this.sampleRoutePointAtDist(route, Math.min(totalM, targetDist + 32));

    if (!prevPt || !targetPt || !nextPt || !farPt) {
      return { throttle: 0, brake: 0.5, steer: 0, handbrake: false, lookYawDelta: 0 };
    }

    const dtx = nextPt[0] - prevPt[0];
    const dtz = nextPt[1] - prevPt[1];
    const tLen = Math.hypot(dtx, dtz) || 1;
    // Left normal in (+X East, +Z South) = (dtz, -dtx)
    const leftOffset = this.laneOffset;
    const tx = targetPt[0] + (dtz / tLen) * leftOffset;
    const tz = targetPt[1] - (dtx / tLen) * leftOffset;

    const desiredHeading = Math.atan2(tx - this.pos.x, -(tz - this.pos.z));
    const errRad = angleDiffRad(this.headingRad, desiredHeading);

    const farHeading = Math.atan2(farPt[0] - targetPt[0], -(farPt[1] - targetPt[1]));
    const curveAngle = Math.abs(angleDiffRad(desiredHeading, farHeading));

    const baseCruiseKmh = Math.min(this.speedLimitKmh, 95);
    const maxSpeedKmh = baseCruiseKmh;
    const cornerFactor = clamp(1 - (Math.abs(errRad) * 1.1 + curveAngle * 0.78), 0.28, 1.0);
    const approachFactor = remainingM < 65 ? clamp(remainingM / 65, 0.22, 1) : 1;
    const targetSpeedMs = (maxSpeedKmh * cornerFactor * approachFactor) / 3.6;

    const steer = clamp(errRad * 1.75, -1, 1);
    const speedErr = targetSpeedMs - this.speedMs;

    return {
      throttle: speedErr > 0.4 ? clamp(speedErr / 5, 0.15, 0.9) : 0,
      brake: speedErr < -1.2 ? clamp(-speedErr / 7, 0.15, 0.85) : 0,
      steer,
      handbrake: false,
      lookYawDelta: 0,
    };
  }

  update(
    dt: number,
    manualInput: DrivingInputState,
    elapsedSec: number,
    activeRoute: RoutePlan | null,
    traveledMeters: number,
  ): void {
    if (manualInput.handbrake || manualInput.brake > 0.02 || Math.abs(manualInput.steer) > 0.1) {
      this.autoDriveEnabled = false;
    }
    const usingAuto = this.autoDriveEnabled && activeRoute !== null;
    const input = usingAuto ? this.computeAutoDriveInput(activeRoute!, traveledMeters) : manualInput;

    // 1. Speed-sensitive steering tuned from 0 to 200 km/h (nimble in city, rock-solid on highways)
    const steerRate = Math.abs(input.steer) > 0.05 ? 4.8 : 7.8;
    this.smoothSteerInput += (input.steer - this.smoothSteerInput) * Math.min(1, steerRate * dt);

    const speedRatio = clamp(Math.abs(this.speedMs) / MAX_FORWARD_SPEED, 0, 1);
    // Exponential curve: 36 deg at 0 km/h, ~13 deg at 80 km/h, ~4.2 deg at 200 km/h
    const maxSteerRad = THREE.MathUtils.lerp(0.63, 0.072, Math.pow(speedRatio, 0.58));
    this.steerAngleRad = this.smoothSteerInput * maxSteerRad;

    // 2. Progressive longitudinal physics (comfortably reaches 200 km/h on expressways!)
    let accel = 0;
    this.brakeActive = false;

    if (input.handbrake) {
      this.brakeActive = true;
      const decel = 17 * dt;
      if (Math.abs(this.speedMs) <= decel) this.speedMs = 0;
      else this.speedMs -= Math.sign(this.speedMs) * decel;
    } else if (input.throttle > 0.02) {
      if (this.speedMs < -0.25) {
        this.brakeActive = true;
        accel = 13.0 * input.throttle;
      } else {
        this.gear = 'D';
        // Smooth sporty touring acceleration: ~7.8 m/s^2 off the line, tapering gently near 200 km/h
        const vNorm = clamp(this.speedMs / MAX_FORWARD_SPEED, 0, 1);
        const engineAccel = THREE.MathUtils.lerp(7.8, 3.6, Math.pow(vNorm, 0.85));
        accel = engineAccel * input.throttle;
      }
    } else if (input.brake > 0.02) {
      if (this.speedMs > 0.25) {
        this.brakeActive = true;
        accel = -15.5 * input.brake;
      } else {
        this.gear = 'R';
        accel = -3.8 * input.brake;
      }
    }

    // Slope gravity effect (feels genuinely uphill/downhill on Hakone & Tokyo slopes)
    const gravitySlopeAccel = -9.81 * Math.sin(this.pitchRad) * 0.52;
    // Calibrated rolling + aero drag: at 55.6 m/s (200 km/h), drag = ~2.6 m/s^2 < 3.6 m/s^2 engineAccel!
    const dragAccel =
      -this.speedMs * 0.024 - Math.sign(this.speedMs) * this.speedMs * this.speedMs * 0.00042;

    this.speedMs += (accel + gravitySlopeAccel + dragAccel) * dt;

    // Dead-stop creep elimination
    if (
      input.throttle < 0.02 &&
      input.brake < 0.02 &&
      Math.abs(this.speedMs) < 0.15 &&
      Math.abs(gravitySlopeAccel) < 0.4
    ) {
      this.speedMs = 0;
    }

    const maxAllowedSpeed = usingAuto
      ? Math.min(MAX_FORWARD_SPEED, this.speedLimitKmh / 3.6)
      : MAX_FORWARD_SPEED;
    this.speedMs = clamp(this.speedMs, MAX_REVERSE_SPEED, maxAllowedSpeed);

    if (Math.abs(this.speedMs) < 0.05 && input.throttle < 0.02 && input.brake < 0.02) {
      this.gear = input.handbrake ? 'P' : this.gear;
    }

    // 3. Ackermann kinematic integration
    const angularVel = (this.speedMs / WHEELBASE) * Math.tan(this.steerAngleRad);
    this.headingRad += angularVel * dt;

    // Auto-cancel turn signal after completing a turn
    if (this.turnSignal !== 'off') {
      this.turnSignalAutoCancelAccum += angularVel * dt;
      if (
        (this.turnSignal === 'right' && this.turnSignalAutoCancelAccum > 0.65) ||
        (this.turnSignal === 'left' && this.turnSignalAutoCancelAccum < -0.65)
      ) {
        if (Math.abs(this.steerAngleRad) < 0.08) {
          this.turnSignal = 'off';
          this.turnSignalAutoCancelAccum = 0;
        }
      }
    }

    const fwdX = Math.sin(this.headingRad);
    const fwdZ = -Math.cos(this.headingRad);
    const nextX = this.pos.x + fwdX * this.speedMs * dt;
    const nextZ = this.pos.z + fwdZ * this.speedMs * dt;
    this.waitingForRoad = !this.chunks.isReady(this.origin.localToGeo(nextX, 0, nextZ));
    if (this.waitingForRoad) {
      this.speedMs = 0;
      return;
    }
    this.pos.x = nextX;
    this.pos.z = nextZ;

    // 4. Road / Terrain Surface Grounding first so roads (including viaducts/station underpasses)
    // are NEVER blocked by overlapping building footprints!
    let centerSurf = this.chunks.sampleDrivingSurface(
      this.pos.x,
      this.pos.z,
      this.pos.y,
      this.currentLayer,
      this.currentRoadId,
    );

    // Only enforce solid building polygon walls when off-road
    if (!centerSurf.onRoad && !centerSurf.isBridge && !centerSurf.isTunnel) {
      const col = this.chunks.resolveBuildingCollision(this.pos.x, this.pos.z, this.pos.y, 0.85);
      if (col.collided) {
        this.pos.x += col.dx;
        this.pos.z += col.dz;
        this.speedMs *= 0.65;
        centerSurf = this.chunks.sampleDrivingSurface(
          this.pos.x,
          this.pos.z,
          this.pos.y,
          this.currentLayer,
          this.currentRoadId,
        );
      }
    }

    // 5. Slope Estimation & Suspension Pitch/Roll
    const frontSurf = this.chunks.sampleDrivingSurface(
      this.pos.x + fwdX * 1.4,
      this.pos.z + fwdZ * 1.4,
      this.pos.y,
      centerSurf.layer,
      centerSurf.roadId,
    );
    const rearSurf = this.chunks.sampleDrivingSurface(
      this.pos.x - fwdX * 1.4,
      this.pos.z - fwdZ * 1.4,
      this.pos.y,
      centerSurf.layer,
      centerSurf.roadId,
    );

    const elevDiff = centerSurf.elevation - this.pos.y;
    if (Math.abs(elevDiff) > 8) {
      this.pos.y = centerSurf.elevation;
    } else {
      this.pos.y += elevDiff * Math.min(1, 16 * dt);
    }

    const rawPitch = Math.atan2(frontSurf.elevation - rearSurf.elevation, 2.8);
    const clampedPitch = clamp(rawPitch, -0.32, 0.32);
    this.pitchRad += (clampedPitch - this.pitchRad) * Math.min(1, 10 * dt);
    this.slopePercent = Math.tan(this.pitchRad) * 100;

    // Subtle body roll into corners
    const targetRoll = clamp(-angularVel * this.speedMs * 0.006, -0.055, 0.055);
    this.rollRad += (targetRoll - this.rollRad) * Math.min(1, 8 * dt);

    this.currentLayer = centerSurf.layer;
    this.currentRoadId = centerSurf.roadId;
    this.laneOffset = centerSurf.laneOffset;
    this.currentRoadName = centerSurf.roadName;
    this.speedLimitKmh = centerSurf.speedLimitKmh;
    this.isOnBridge = centerSurf.isBridge;
    this.isInTunnel = centerSurf.isTunnel;

    this.syncMeshTransform();
    this.carMesh.updateVisuals(
      this.steerAngleRad,
      this.speedMs,
      dt,
      this.brakeActive,
      this.turnSignal,
      elapsedSec,
    );
  }

  private syncMeshTransform(): void {
    this.carMesh.root.position.copy(this.pos);
    this.carMesh.root.rotation.order = 'YXZ';
    this.carMesh.root.rotation.y = -this.headingRad;
    this.carMesh.root.rotation.x = this.pitchRad;
    this.carMesh.root.rotation.z = this.rollRad;
  }

  getTelemetry(): VehicleTelemetry {
    const geo = this.origin.localToGeo(this.pos.x, this.pos.y, this.pos.z);
    const headingDeg = ((((this.headingRad * 180) / Math.PI) % 360) + 360) % 360;
    return {
      geoCoord: geo,
      headingDeg,
      speedKmh: Math.round(Math.abs(this.speedMs) * 3.6),
      steerDeg: Math.round((this.steerAngleRad * 180) / Math.PI),
      gear: this.gear,
      turnSignal: this.turnSignal,
      slopePercent: Math.round(this.slopePercent * 10) / 10,
      elevationMeters: Math.round(this.pos.y * 10) / 10,
      currentRoadName: this.currentRoadName,
      speedLimitKmh: this.speedLimitKmh,
      isOnBridge: this.isOnBridge,
      isInTunnel: this.isInTunnel,
      brakeActive: this.brakeActive,
    };
  }
}
