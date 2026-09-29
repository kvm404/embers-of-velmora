import * as THREE from 'three';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { lerp } from '../utils/noise';

/**
 * Places the main camera at the player's eyes with head-bob, landing dip,
 * sprint FOV kick and a gentle sway while swimming.
 */
export class CameraRig implements System {
  readonly name = 'cameraRig';
  private ctx!: GameContext;
  private bobPhase = 0;
  private bobAmp = 0;
  private landDip = 0;
  private fovKick = 0;
  private shake = 0;
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly right = new THREE.Vector3();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.events.on('player:land', ({ velocity }) => {
      this.landDip = Math.min(0.35, velocity * 0.03);
    });
    ctx.events.on('player:damaged', ({ amount }) => this.addShake(Math.min(1, amount / 25)));
  }

  addShake(v: number): void {
    this.shake = Math.min(1.2, this.shake + v);
  }

  lateUpdate(dt: number): void {
    const { camera, state, engine } = this.ctx;
    const p = state.player;
    const hs = Math.hypot(p.velocity.x, p.velocity.z);
    const moving = (p.grounded || p.inWater) && hs > 0.5 && !state.paused;
    const freq = p.inWater ? 3 : p.sprinting ? 13 : 9.5;
    this.bobPhase += dt * freq * (moving ? 1 : 0.3);
    this.bobAmp = lerp(this.bobAmp, moving ? Math.min(1, hs / 6) : 0, 1 - Math.exp(-dt * 8));
    this.landDip = lerp(this.landDip, 0, 1 - Math.exp(-dt * 9));
    this.shake = Math.max(0, this.shake - dt * 2.2);

    const bobY = Math.sin(this.bobPhase) * 0.045 * this.bobAmp;
    const bobX = Math.cos(this.bobPhase * 0.5) * 0.03 * this.bobAmp;
    const t = performance.now() * 0.001;
    const shakeX = (Math.sin(t * 47) + Math.sin(t * 31)) * 0.02 * this.shake;
    const shakeY = (Math.sin(t * 53) + Math.cos(t * 29)) * 0.02 * this.shake;
    const swim = p.inWater ? Math.sin(t * 1.3) * 0.05 : 0;

    camera.position.copy(p.position);
    camera.position.y += bobY - this.landDip + swim;
    const right = this.right.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    camera.position.addScaledVector(right, bobX);

    this.euler.set(p.pitch + shakeY, p.yaw + shakeX, Math.cos(this.bobPhase * 0.5) * 0.004 * this.bobAmp + swim * 0.1);
    camera.quaternion.setFromEuler(this.euler);

    this.fovKick = lerp(this.fovKick, p.sprinting ? 6 : 0, 1 - Math.exp(-dt * 5));
    const fov = engine.baseFov + this.fovKick;
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}
