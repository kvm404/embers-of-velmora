import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../../core/Game';
import { Groups, interactionGroups } from '../../core/Physics';
import type { HitMaterial, Target } from '../../core/Targets';
import type { ItemId } from '../../gameplay/Items';
import { InstanceLayer } from '../vegetation/InstanceLayer';
import type { VegMaterials } from '../vegetation/Materials';

export interface PickupDef {
  /** Target.kind, e.g. 'stick'. */
  kind: string;
  label: string;
  item: ItemId;
  count: number;
  material: HitMaterial;
  /** Sensor radius and its height above the instance origin. */
  radius: number;
  lift: number;
}

/**
 * Loose items lying on the ground (sticks, stones, coconuts, flint, driftwood).
 * Drawn as one instanced mesh; each has a sensor collider registered as a
 * Target with "[E] Pick up". Collecting emits 'inventory:add' and removes the
 * collider and the instance.
 */
export class PickupLayer {
  readonly layer: InstanceLayer;
  readonly colliders: Array<RAPIER.Collider | null> = [];
  readonly targets: Target[] = [];
  /** Indices already collected (for saves). */
  readonly collected = new Set<number>();
  /** Collider descriptions, kept so reset() can put collected pickups back. */
  private readonly descs: RAPIER.ColliderDesc[] = [];
  private readonly mtx = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly e = new THREE.Euler();
  private readonly c = new THREE.Color();

  constructor(
    private ctx: GameContext,
    readonly def: PickupDef,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
  ) {
    this.layer = new InstanceLayer(`pickup-${def.kind}`, capacity, [{ near: geometry, material, castShadow: true }]);
    this.layer.drawDistance = 110;
    this.layer.fade = 0.2;
  }

  add(x: number, y: number, z: number, yaw: number, scale: number, color?: THREE.Color, tilt = 0): number {
    this.e.set(tilt, yaw, tilt * 0.5);
    this.q.setFromEuler(this.e);
    this.s.setScalar(scale);
    this.p.set(x, y, z);
    this.mtx.compose(this.p, this.q, this.s);
    return this.layer.add(this.mtx, color ?? this.c.setRGB(1, 1, 1), 0.5 * scale);
  }

  build(mats: VegMaterials): void {
    const { physics, targets, scene } = this.ctx;
    const R = physics.R;
    this.layer.build(scene, mats);
    const d = this.def;
    for (let i = 0; i < this.layer.count; i++) {
      const pos = { x: this.layer.px[i], y: this.layer.py[i] + d.lift, z: this.layer.pz[i] };
      const desc = R.ColliderDesc.ball(d.radius)
        .setTranslation(pos.x, pos.y, pos.z)
        .setSensor(true)
        .setCollisionGroups(interactionGroups(Groups.TRIGGER, Groups.PLAYER));
      const col = physics.world.createCollider(desc);
      this.descs.push(desc);
      const target: Target = {
        kind: d.kind, label: d.label, material: d.material, position: pos,
        interactLabel: 'Pick up', reach: 3,
        interact: () => this.collect(i),
      };
      targets.register(col, target);
      this.colliders.push(col);
      this.targets.push(target);
    }
  }

  collect(i: number, silent = false): void {
    const col = this.colliders[i];
    if (!col) return;
    this.ctx.targets.unregister(col);
    this.ctx.physics.world.removeCollider(col, false);
    this.colliders[i] = null;
    this.layer.alive[i] = 0;
    this.layer.markDirty();
    this.collected.add(i);
    if (!silent) this.ctx.events.emit('inventory:add', { item: this.def.item, count: this.def.count });
  }

  /** Put every collected pickup back (new game / before loading a save). */
  reset(): void {
    const { physics, targets } = this.ctx;
    for (const i of this.collected) {
      if (this.colliders[i]) continue;
      const col = physics.world.createCollider(this.descs[i]);
      targets.register(col, this.targets[i]);
      this.colliders[i] = col;
      this.layer.alive[i] = 1;
    }
    this.collected.clear();
    this.layer.markDirty();
  }
}
