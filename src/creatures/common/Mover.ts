import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Groups, interactionGroups, type Physics } from '../../core/Physics';

const MOVE_FILTER = interactionGroups(Groups.CREATURE, Groups.TERRAIN | Groups.STATIC | Groups.PLAYER | Groups.CREATURE | Groups.DYNAMIC);

/**
 * A pooled kinematic Rapier body for a walking creature: a solid capsule for
 * movement (driven by a shared character controller, so it slides along rocks,
 * props and the player instead of passing through them) plus a sensor box
 * that matches the visible body for the camera's hit raycast.
 */
export class Mover {
  readonly body: RAPIER.RigidBody;
  readonly capsule: RAPIER.Collider;
  readonly hitbox: RAPIER.Collider;
  /** Body origin = feet level (ground contact point). */
  readonly position = new THREE.Vector3();
  grounded = true;
  private vy = 0;
  private readonly lift: number;
  private readonly rot = new THREE.Quaternion();
  private static readonly Y = new THREE.Vector3(0, 1, 0);

  constructor(
    private readonly physics: Physics,
    private readonly controller: RAPIER.KinematicCharacterController,
    radius: number, halfHeight: number,
    hitHalf: { x: number; y: number; z: number }, hitOffset: { y: number; z: number },
  ) {
    const R = physics.R;
    const w = physics.world;
    this.lift = radius + halfHeight + 0.02;
    this.body = w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -500, 0));
    this.capsule = w.createCollider(
      R.ColliderDesc.capsule(halfHeight, radius)
        .setTranslation(0, this.lift, 0)
        .setCollisionGroups(interactionGroups(Groups.CREATURE, 0xffff)),
      this.body,
    );
    this.hitbox = w.createCollider(
      R.ColliderDesc.cuboid(hitHalf.x, hitHalf.y, hitHalf.z)
        .setTranslation(0, hitOffset.y, hitOffset.z)
        .setSensor(true)
        .setCollisionGroups(interactionGroups(Groups.CREATURE, 0xffff)),
      this.body,
    );
    this.setEnabled(false);
  }

  static createController(physics: Physics, maxSlopeDeg = 38): RAPIER.KinematicCharacterController {
    const c = physics.world.createCharacterController(0.03);
    c.setUp({ x: 0, y: 1, z: 0 });
    c.setMaxSlopeClimbAngle((maxSlopeDeg * Math.PI) / 180);
    c.setMinSlopeSlideAngle(((maxSlopeDeg + 6) * Math.PI) / 180);
    c.enableAutostep(0.3, 0.15, false);
    c.enableSnapToGround(0.6);
    c.setSlideEnabled(true);
    c.setApplyImpulsesToDynamicBodies(false);
    return c;
  }

  setEnabled(on: boolean): void {
    this.body.setEnabled(on);
  }

  place(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.body.setTranslation({ x, y, z }, true);
    this.body.setNextKinematicTranslation({ x, y, z });
    this.vy = 0;
  }

  /** Move by a horizontal displacement with gravity; call from fixedUpdate. */
  move(dx: number, dz: number, dt: number, yaw: number, groundY: number): void {
    const p = this.body.translation();
    this.vy = this.grounded ? -1.5 : Math.max(this.vy - 20 * dt, -30);
    this.controller.computeColliderMovement(
      this.capsule, { x: dx, y: this.vy * dt, z: dz },
      this.physics.R.QueryFilterFlags.EXCLUDE_SENSORS, MOVE_FILTER,
    );
    const m = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    let ny = p.y + m.y;
    // Never sink under the terrain (heightfield edge cases), never float far above it.
    if (ny < groundY - 0.05) { ny = groundY; this.vy = 0; }
    this.body.setNextKinematicTranslation({ x: p.x + m.x, y: ny, z: p.z + m.z });
    this.rot.setFromAxisAngle(Mover.Y, yaw);
    this.body.setNextKinematicRotation(this.rot);
  }

  /** Read back the body position after the physics step. */
  sync(): void {
    const t = this.body.translation();
    this.position.set(t.x, t.y, t.z);
  }

  dispose(): void {
    this.physics.world.removeRigidBody(this.body);
  }
}
