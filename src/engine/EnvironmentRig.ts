import * as THREE from 'three';
import type { TimeOfDay } from '../types';
import type { PlayerCarMesh } from './PlayerCarMesh';

export class EnvironmentRig {
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.fog = new THREE.FogExp2(0xc7dff5, 0.00115);
    scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.95);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.55);
    this.sunLight.position.set(160, 260, 120);
    scene.add(this.sunLight);
  }

  applyTimeOfDay(timeOfDay: TimeOfDay, carMesh: PlayerCarMesh): void {
    if (timeOfDay === 'day') {
      this.scene.background = new THREE.Color(0x9bc7f0);
      this.fog.color.setHex(0xbcdaf5);
      this.fog.density = 0.00095;
      this.hemiLight.color.setHex(0xe0f2fe);
      this.hemiLight.groundColor.setHex(0x64748b);
      this.hemiLight.intensity = 1.05;
      this.sunLight.color.setHex(0xfffbeb);
      this.sunLight.intensity = 1.6;
      this.sunLight.position.set(160, 280, 110);
      carMesh.setHeadlightIntensity(0);
    } else if (timeOfDay === 'evening') {
      this.scene.background = new THREE.Color(0xd97757);
      this.fog.color.setHex(0xc87d63);
      this.fog.density = 0.00125;
      this.hemiLight.color.setHex(0xfed7aa);
      this.hemiLight.groundColor.setHex(0x334155);
      this.hemiLight.intensity = 0.72;
      this.sunLight.color.setHex(0xff9a56);
      this.sunLight.intensity = 1.45;
      this.sunLight.position.set(-220, 75, 160);
      carMesh.setHeadlightIntensity(45);
    } else {
      // Night driving practice mode
      this.scene.background = new THREE.Color(0x070d19);
      this.fog.color.setHex(0x0b1324);
      this.fog.density = 0.00175;
      this.hemiLight.color.setHex(0x334155);
      this.hemiLight.groundColor.setHex(0x0f172a);
      this.hemiLight.intensity = 0.42;
      this.sunLight.color.setHex(0x93c5fd);
      this.sunLight.intensity = 0.32;
      this.sunLight.position.set(-100, 180, -120);
      carMesh.setHeadlightIntensity(160);
    }
  }
}
