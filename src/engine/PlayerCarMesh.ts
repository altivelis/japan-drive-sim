import * as THREE from 'three';
import type { CameraMode } from '../types';

/**
 * Procedural Japanese Right-Hand-Drive compact sedan mesh + cockpit interior + working lights.
 * Forward = -Z, Right = +X, Up = +Y.
 */
export class PlayerCarMesh {
  public readonly root = new THREE.Group();
  public readonly exteriorGroup = new THREE.Group();
  public readonly cockpitGroup = new THREE.Group();

  private readonly frontLeftPivot = new THREE.Group();
  private readonly frontRightPivot = new THREE.Group();
  private readonly wheelMeshes: THREE.Mesh[] = [];
  private readonly steeringWheelGroup = new THREE.Group();

  private readonly brakeLightMat: THREE.MeshStandardMaterial;
  private readonly leftSignalMat: THREE.MeshStandardMaterial;
  private readonly rightSignalMat: THREE.MeshStandardMaterial;
  private readonly headlightMat: THREE.MeshStandardMaterial;
  private readonly leftHeadlight: THREE.SpotLight;
  private readonly rightHeadlight: THREE.SpotLight;

  constructor() {
    // --- Materials ---
    const paintMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0, // Pearl White (classic Japan sedan)
      roughness: 0.25,
      metalness: 0.45,
    });
    const darkTrimMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.7,
      metalness: 0.2,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.1,
      metalness: 0.85,
      transparent: true,
      opacity: 0.78,
    });
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.9,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.3,
      metalness: 0.8,
    });

    this.headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0xe0f2fe,
      emissiveIntensity: 0.8,
    });
    this.brakeLightMat = new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      emissive: 0xef4444,
      emissiveIntensity: 0.35,
    });
    this.leftSignalMat = new THREE.MeshStandardMaterial({
      color: 0x78350f,
      emissive: 0xf59e0b,
      emissiveIntensity: 0,
    });
    this.rightSignalMat = new THREE.MeshStandardMaterial({
      color: 0x78350f,
      emissive: 0xf59e0b,
      emissiveIntensity: 0,
    });

    // --- Exterior Body (4.45m long x 1.76m wide) ---
    const lowerBody = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.52, 4.42), paintMat);
    lowerBody.position.set(0, 0.56, 0);
    lowerBody.castShadow = true;
    this.exteriorGroup.add(lowerBody);

    // Subtle front bumper / grille
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.22, 0.08), darkTrimMat);
    grille.position.set(0, 0.45, -2.21);
    this.exteriorGroup.add(grille);

    // Japanese white license plates (front & rear)
    const plateMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });
    const frontPlate = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.02), plateMat);
    frontPlate.position.set(0, 0.38, -2.23);
    const rearPlate = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.02), plateMat);
    rearPlate.position.set(0, 0.52, 2.23);
    this.exteriorGroup.add(frontPlate, rearPlate);

    // Cabin upper greenhouse
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.56, 2.15), glassMat);
    cabin.position.set(0, 1.07, 0.18);
    this.exteriorGroup.add(cabin);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.08, 1.85), paintMat);
    roof.position.set(0, 1.37, 0.22);
    this.exteriorGroup.add(roof);

    // Side mirrors
    const mirrorGeo = new THREE.BoxGeometry(0.22, 0.12, 0.14);
    const leftMirror = new THREE.Mesh(mirrorGeo, paintMat);
    leftMirror.position.set(-0.96, 0.92, -0.58);
    const rightMirror = new THREE.Mesh(mirrorGeo, paintMat);
    rightMirror.position.set(0.96, 0.92, -0.58);
    this.exteriorGroup.add(leftMirror, rightMirror);

    // Headlights
    const headGeo = new THREE.BoxGeometry(0.34, 0.14, 0.08);
    const hlL = new THREE.Mesh(headGeo, this.headlightMat);
    hlL.position.set(-0.62, 0.64, -2.2);
    const hlR = new THREE.Mesh(headGeo, this.headlightMat);
    hlR.position.set(0.62, 0.64, -2.2);
    this.exteriorGroup.add(hlL, hlR);

    // Tail / Brake lights
    const tailGeo = new THREE.BoxGeometry(0.42, 0.14, 0.08);
    const tlL = new THREE.Mesh(tailGeo, this.brakeLightMat);
    tlL.position.set(-0.58, 0.68, 2.2);
    const tlR = new THREE.Mesh(tailGeo, this.brakeLightMat);
    tlR.position.set(0.58, 0.68, 2.2);
    this.exteriorGroup.add(tlL, tlR);

    // Turn signals (front + rear)
    const sigGeo = new THREE.BoxGeometry(0.14, 0.12, 0.09);
    const flSig = new THREE.Mesh(sigGeo, this.leftSignalMat);
    flSig.position.set(-0.82, 0.64, -2.18);
    const rlSig = new THREE.Mesh(sigGeo, this.leftSignalMat);
    rlSig.position.set(-0.82, 0.68, 2.18);
    const frSig = new THREE.Mesh(sigGeo, this.rightSignalMat);
    frSig.position.set(0.82, 0.64, -2.18);
    const rrSig = new THREE.Mesh(sigGeo, this.rightSignalMat);
    rrSig.position.set(0.82, 0.68, 2.18);
    this.exteriorGroup.add(flSig, rlSig, frSig, rrSig);

    // Wheels
    const wheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 16);
    wheelGeo.rotateZ(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.19, 0.19, 0.25, 10);
    hubGeo.rotateZ(Math.PI / 2);

    const makeWheel = () => {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      const hub = new THREE.Mesh(hubGeo, rimMat);
      w.add(hub);
      this.wheelMeshes.push(w);
      return w;
    };

    this.frontLeftPivot.position.set(-0.82, 0.33, -1.35);
    this.frontLeftPivot.add(makeWheel());
    this.frontRightPivot.position.set(0.82, 0.33, -1.35);
    this.frontRightPivot.add(makeWheel());

    const rl = makeWheel();
    rl.position.set(-0.82, 0.33, 1.35);
    const rr = makeWheel();
    rr.position.set(0.82, 0.33, 1.35);
    this.exteriorGroup.add(this.frontLeftPivot, this.frontRightPivot, rl, rr);

    // --- Right-Hand-Drive (RHD) Cockpit Interior (visible in driver mode) ---
    const dashMat = new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.85 });
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.34, 0.68), dashMat);
    dash.position.set(0, 0.82, -0.78);
    this.cockpitGroup.add(dash);

    // Subtle hood visible over the dashboard for realistic spatial reference
    const cockpitHood = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.08, 1.25), paintMat);
    cockpitHood.position.set(0, 0.86, -1.62);
    this.cockpitGroup.add(cockpitHood);

    // Slim A-pillars (semi-transparent dark so visibility stays comfortable)
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.8,
      transparent: true,
      opacity: 0.72,
    });
    const pillarGeo = new THREE.BoxGeometry(0.065, 0.62, 0.09);
    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-0.74, 1.18, -0.68);
    leftPillar.rotation.x = 0.45;
    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(0.74, 1.18, -0.68);
    rightPillar.rotation.x = 0.45;
    this.cockpitGroup.add(leftPillar, rightPillar);

    // Right-hand steering wheel (X = +0.36m!)
    this.steeringWheelGroup.position.set(0.36, 0.94, -0.44);
    this.steeringWheelGroup.rotation.x = -0.32;
    const wheelRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.175, 0.022, 10, 24),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.65 }),
    );
    const spokeH = new THREE.Mesh(
      new THREE.BoxGeometry(0.31, 0.032, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.5, roughness: 0.4 }),
    );
    const spokeV = new THREE.Mesh(
      new THREE.BoxGeometry(0.038, 0.16, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.5, roughness: 0.4 }),
    );
    spokeV.position.y = -0.08;
    const centerBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, 0.03, 12),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 }),
    );
    centerBoss.rotation.x = Math.PI / 2;
    this.steeringWheelGroup.add(wheelRim, spokeH, spokeV, centerBoss);
    this.cockpitGroup.add(this.steeringWheelGroup);

    // --- Real Headlight SpotLights (active at evening / night) ---
    const makeSpot = (xPos: number) => {
      const spot = new THREE.SpotLight(0xfffbeb, 0, 95, Math.PI * 0.24, 0.55, 1.1);
      spot.position.set(xPos, 0.72, -2.15);
      const target = new THREE.Object3D();
      target.position.set(xPos * 0.6, -1.2, -32);
      this.root.add(target);
      spot.target = target;
      return spot;
    };
    this.leftHeadlight = makeSpot(-0.62);
    this.rightHeadlight = makeSpot(0.62);
    this.root.add(this.leftHeadlight, this.rightHeadlight);

    this.root.add(this.exteriorGroup, this.cockpitGroup);
    this.setCameraMode('driver');
  }

  setCameraMode(mode: CameraMode): void {
    this.cockpitGroup.visible = mode === 'driver';
    this.exteriorGroup.visible = mode !== 'driver';
  }

  setHeadlightIntensity(intensity: number): void {
    this.leftHeadlight.intensity = intensity;
    this.rightHeadlight.intensity = intensity;
    this.headlightMat.emissiveIntensity = intensity > 0 ? 2.6 : 0.7;
  }

  updateVisuals(
    steerRad: number,
    speedMs: number,
    dt: number,
    braking: boolean,
    turnSignal: 'off' | 'left' | 'right',
    elapsedSec: number,
  ): void {
    // Steer front wheels (-steerRad because +heading is clockwise)
    this.frontLeftPivot.rotation.y = -steerRad;
    this.frontRightPivot.rotation.y = -steerRad;
    // Rotate steering wheel naturally (approx 3.8x visual steering ratio)
    this.steeringWheelGroup.rotation.z = -steerRad * 3.8;

    // Spin wheels
    const wheelDelta = (speedMs * dt) / 0.33;
    for (const w of this.wheelMeshes) {
      w.rotation.x -= wheelDelta;
    }

    // Brake light glow
    this.brakeLightMat.emissiveIntensity = braking ? 2.8 : 0.35;

    // Blink turn signals at 1.4 Hz
    const blinkOn = Math.floor(elapsedSec * 2.8) % 2 === 0;
    this.leftSignalMat.emissiveIntensity = turnSignal === 'left' && blinkOn ? 3.2 : 0;
    this.rightSignalMat.emissiveIntensity = turnSignal === 'right' && blinkOn ? 3.2 : 0;
  }
}
