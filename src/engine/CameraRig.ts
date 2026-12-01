import * as THREE from 'three';
import type { CameraMode } from '../types';
import type { VehicleController } from './VehicleController';

export class CameraRig {
  public mode: CameraMode = 'driver';
  private smoothPos = new THREE.Vector3();
  private smoothLookAt = new THREE.Vector3();
  private initialized = false;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  setMode(mode: CameraMode, vehicle: VehicleController): void {
    this.mode = mode;
    vehicle.carMesh.setCameraMode(mode);
    this.initialized = false;
  }

  cycleMode(vehicle: VehicleController): CameraMode {
    const order: CameraMode[] = ['driver', 'hood', 'chase', 'overhead'];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    this.setMode(next, vehicle);
    return next;
  }

  shiftOrigin(dx: number, dz: number): void {
    this.smoothPos.x -= dx;
    this.smoothPos.z -= dz;
    this.smoothLookAt.x -= dx;
    this.smoothLookAt.z -= dz;
  }

  update(dt: number, vehicle: VehicleController, lookYawOffset: number): void {
    const car = vehicle.carMesh.root;
    car.updateMatrixWorld(true);

    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (this.mode === 'driver') {
      // Japanese Right-Hand-Drive eye position (+0.36m right, 1.24m high)
      desiredPos.set(0.36, 1.24, -0.05).applyMatrix4(car.matrixWorld);
      const lookDist = 28;
      const lx = Math.sin(lookYawOffset) * lookDist;
      const lz = -Math.cos(lookYawOffset) * lookDist;
      desiredLook.set(0.36 + lx, 1.12, -0.05 + lz).applyMatrix4(car.matrixWorld);
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      this.camera.fov = 66;
      this.camera.updateProjectionMatrix();
      return;
    }

    if (this.mode === 'hood') {
      desiredPos.set(0, 1.48, -0.85).applyMatrix4(car.matrixWorld);
      const lookDist = 30;
      desiredLook
        .set(Math.sin(lookYawOffset) * lookDist, 1.25, -0.85 - Math.cos(lookYawOffset) * lookDist)
        .applyMatrix4(car.matrixWorld);
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      this.camera.fov = 64;
      this.camera.updateProjectionMatrix();
      return;
    }

    if (this.mode === 'chase') {
      const orbitYaw = vehicle.headingRad + lookYawOffset;
      const dist = 7.4 + Math.min(2.2, Math.abs(vehicle.speedMs) * 0.08);
      const height = 3.15;
      desiredPos.set(
        vehicle.pos.x - Math.sin(orbitYaw) * dist,
        vehicle.pos.y + height,
        vehicle.pos.z + Math.cos(orbitYaw) * dist,
      );
      desiredLook.set(
        vehicle.pos.x + Math.sin(vehicle.headingRad) * 14,
        vehicle.pos.y + 1.35,
        vehicle.pos.z - Math.cos(vehicle.headingRad) * 14,
      );
      this.camera.fov = 60;
      this.camera.updateProjectionMatrix();
    } else {
      // Overhead / bird's-eye view for complex junctions
      const dist = 28;
      const height = 46;
      desiredPos.set(
        vehicle.pos.x - Math.sin(vehicle.headingRad) * dist,
        vehicle.pos.y + height,
        vehicle.pos.z + Math.cos(vehicle.headingRad) * dist,
      );
      desiredLook.set(
        vehicle.pos.x + Math.sin(vehicle.headingRad) * 18,
        vehicle.pos.y,
        vehicle.pos.z - Math.cos(vehicle.headingRad) * 18,
      );
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
    }

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLookAt.copy(desiredLook);
      this.initialized = true;
    } else {
      const alpha = 1 - Math.exp(-8.5 * dt);
      this.smoothPos.lerp(desiredPos, alpha);
      this.smoothLookAt.lerp(desiredLook, alpha);
    }

    this.camera.position.copy(this.smoothPos);
    this.camera.lookAt(this.smoothLookAt);
  }
}
