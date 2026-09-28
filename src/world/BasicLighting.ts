import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';

/**
 * Placeholder sun + hemisphere light + flat ocean so the scaffold is viewable.
 * Replaced by world/Sky + world/Water.
 */
export class BasicLighting implements System {
  readonly name = 'basicLighting';

  init(ctx: GameContext): void {
    const { scene } = ctx;
    scene.background = new THREE.Color('#9cc9e6');
    scene.fog = new THREE.Fog('#9cc9e6', 150, 900);
    scene.add(new THREE.HemisphereLight('#cfe8ff', '#4a3b28', 0.9));
    const sun = new THREE.DirectionalLight('#fff1d6', 2.4);
    sun.position.set(120, 200, 80);
    scene.add(sun);
    const ocean = new THREE.Mesh(
      new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#1b6f8a', roughness: 0.2, transparent: true, opacity: 0.85 }),
    );
    scene.add(ocean);
  }
}
