import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { GameContext } from '../core/Game';
import type { System } from '../core/System';
import { Groups, interactionGroups } from '../core/Physics';
import { clamp, lerp } from '../utils/noise';

const EYE_HEIGHT = 1.62;
const RADIUS = 0.35;
const HALF_HEIGHT = 0.55; // capsule total height = 2*half + 2*radius = 1.8 m
const WALK = 4.2;
const SPRINT = 7.4;
const CROUCH = 2.2;
const SWIM = 3.0;
const SWIM_SPRINT = 4.6;
const JUMP_V = 5.6;
const GRAVITY = -19;
const STEP_DIST = { walk: 2.1, sprint: 2.9 };

/**
 * First-person character on Rapier's kinematic character controller.
 * Writes ctx.state.player; emits footstep/jump/land/water events.
 * Stamina/health live in gameplay/Survival — it can veto sprinting through `canSprint`.
 */
export class PlayerController implements System {
  readonly name = 'player';
  body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  controller!: RAPIER.KinematicCharacterController;
  private ctx!: GameContext;
  private vy = 0;
  private stepAccum = 0;
  private wasGrounded = true;
  private airTime = 0;
  private coyote = 0;
  private groundGrace = 0;
  private jumpBuffer = 0;
  private crouchT = 0;
  /** Externally controlled multipliers (Survival sets these). */
  canSprint = true;
  speedMultiplier = 1;
  /** When set (e.g. sitting on raft), controller is driven by someone else. */
  frozen = false;
  noclip = false;
  private readonly tmp = new THREE.Vector3();
  private readonly move = new THREE.Vector3();
  private readonly hvel = new THREE.Vector3();
  /** External shove (m/s) from 'player:knockback', decays quickly. */
  private readonly knock = new THREE.Vector3();
  /** Scratch vectors handed to Rapier each step (it copies them). */
  private readonly desired = { x: 0, y: 0, z: 0 };
  private readonly next = { x: 0, y: 0, z: 0 };

  init(ctx: GameContext): void {
    this.ctx = ctx;
    const { physics } = ctx;
    const R = physics.R;
    const spawn = ctx.world.landmarks.spawn;
    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y + 2, spawn.z),
    );
    this.collider = physics.world.createCollider(
      R.ColliderDesc.capsule(HALF_HEIGHT, RADIUS)
        .setCollisionGroups(interactionGroups(Groups.PLAYER, Groups.TERRAIN | Groups.STATIC | Groups.DYNAMIC | Groups.CREATURE)),
      this.body,
    );
    this.controller = physics.world.createCharacterController(0.02);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setMaxSlopeClimbAngle((52 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((58 * Math.PI) / 180);
    this.controller.enableAutostep(0.45, 0.2, true);
    this.controller.enableSnapToGround(0.4);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setSlideEnabled(true);

    // Face inland (north) at spawn.
    const p = ctx.state.player;
    p.yaw = 0; // camera looks toward -z (inland from the south beach)
    this.syncState();

    ctx.events.on('player:respawn', ({ position }) => this.teleport(position.x, position.y, position.z));
    ctx.events.on('player:knockback', ({ x, y, z }) => {
      // Braced: the shove mostly doesn't move you (Survival already consumed the stamina).
      if (this.ctx.state.player.blocking) { x *= 0.35; z *= 0.35; y *= 0.3; }
      this.knock.x += x;
      this.knock.z += z;
      if (y > 0 && !this.ctx.state.player.inWater) this.vy = Math.max(this.vy, y);
    });
  }

  teleport(x: number, y: number, z: number): void {
    this.body.setTranslation({ x, y: y + HALF_HEIGHT + RADIUS + 0.1, z }, true);
    this.body.setNextKinematicTranslation({ x, y: y + HALF_HEIGHT + RADIUS + 0.1, z });
    this.vy = 0;
    this.hvel.set(0, 0, 0);
    // A shove from the hit that killed the player must not carry over into the respawn.
    this.knock.set(0, 0, 0);
    this.jumpBuffer = 0;
    this.airTime = 0;
    this.syncState();
  }

  update(): void {
    const { input, state } = this.ctx;
    const p = state.player;
    if (state.paused || !p.alive || !input.enabled) return;
    // Mouse look (per-frame for responsiveness).
    p.yaw -= input.mouseDX * input.sensitivity;
    p.pitch -= input.mouseDY * input.sensitivity;
    p.pitch = clamp(p.pitch, -1.52, 1.52);
    if (input.wasPressed('jump')) this.jumpBuffer = 0.15;
  }

  fixedUpdate(dt: number): void {
    const { input, state, world, events } = this.ctx;
    const p = state.player;
    if (!p.alive || this.frozen) return;

    const pos = this.body.translation();
    const feetY = pos.y - HALF_HEIGHT - RADIUS;
    const waterY = world.waterHeightAt(pos.x, pos.z);
    const lagoon = world.landmarks.lagoon;
    const inLagoon = Math.hypot(pos.x - lagoon.x, pos.z - lagoon.z) < 25 && feetY < lagoon.y;
    const surfaceY = inLagoon ? lagoon.y : waterY;
    const depth = surfaceY - feetY;
    const swimming = depth > 1.25;
    const eyeY = pos.y - HALF_HEIGHT - RADIUS + EYE_HEIGHT - this.crouchT * 0.6;

    if (swimming !== p.inWater) {
      events.emit(swimming ? 'player:enterWater' : 'player:exitWater', { position: { x: pos.x, y: surfaceY, z: pos.z } });
      p.inWater = swimming;
    }
    const under = eyeY < surfaceY - 0.05 && depth > 0.3;
    if (under !== p.underwater) {
      p.underwater = under;
      events.emit('player:underwater', { value: under });
    }

    // Desired horizontal velocity.
    const axis = input.moveAxis();
    const crouching = input.enabled && input.isDown('crouch') && !swimming;
    this.crouchT = lerp(this.crouchT, crouching ? 1 : 0, 1 - Math.exp(-dt * 12));
    const wantsSprint = input.enabled && input.isDown('sprint') && axis.y > 0.1 && this.canSprint && !crouching && !p.blocking;
    let speed = swimming ? (wantsSprint ? SWIM_SPRINT : SWIM) : crouching ? CROUCH : wantsSprint ? SPRINT : WALK;
    speed *= this.speedMultiplier * (p.blocking ? 0.55 : 1);
    p.sprinting = wantsSprint && (axis.x !== 0 || axis.y !== 0);

    const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
    // forward = (-sin, 0, -cos), right = (cos, 0, -sin)
    this.move.set(
      -sin * axis.y + cos * axis.x,
      0,
      -cos * axis.y - sin * axis.x,
    ).multiplyScalar(speed);

    // Rapier's grounded flag flickers on rocks, props and bumpy slopes; a frame of "airborne"
    // used to switch to air friction and let the player glide on after releasing the keys.
    const grounded = this.controller.computedGrounded();
    this.groundGrace = grounded ? 0.15 : this.groundGrace - dt;
    const onGround = grounded || (this.groundGrace > 0 && this.vy <= 0);
    const accel = swimming ? 4 : onGround ? 14 : 3;
    this.hvel.lerp(this.move, 1 - Math.exp(-accel * dt));

    // Vertical.
    this.jumpBuffer -= dt;
    this.coyote = grounded ? 0.12 : this.coyote - dt;
    if (swimming) {
      const bob = (surfaceY - 0.35) - (pos.y);
      let target = clamp(bob * 3, -2, 2);
      if (input.enabled && input.isDown('jump')) target = 2.6;
      if (input.enabled && input.isDown('crouch')) target = -2.6;
      // Look-to-dive: swimming forward while looking down descends.
      target += Math.sin(p.pitch) * axis.y * speed * 0.8;
      this.vy = lerp(this.vy, target, 1 - Math.exp(-dt * 4));
    } else {
      if (grounded && this.vy < 0) this.vy = -1;
      if (this.jumpBuffer > 0 && this.coyote > 0) {
        this.vy = JUMP_V;
        this.jumpBuffer = 0;
        this.coyote = 0;
        events.emit('player:jump', { position: { x: pos.x, y: feetY, z: pos.z } });
      }
      this.vy += GRAVITY * dt;
      this.vy = Math.max(this.vy, -45);
    }

    const desired = this.desired;
    desired.x = (this.hvel.x + this.knock.x) * dt;
    desired.y = this.vy * dt;
    desired.z = (this.hvel.z + this.knock.z) * dt;
    const next = this.next;
    this.knock.multiplyScalar(Math.exp(-dt * 5));
    if (this.noclip) {
      const fly = this.tmp.set(-sin * Math.cos(p.pitch) * axis.y + cos * axis.x, Math.sin(p.pitch) * axis.y, -cos * Math.cos(p.pitch) * axis.y - sin * axis.x).multiplyScalar(speed * 4 * dt);
      next.x = pos.x + fly.x; next.y = pos.y + fly.y; next.z = pos.z + fly.z;
      this.body.setNextKinematicTranslation(next);
    } else {
      this.controller.computeColliderMovement(this.collider, desired, this.ctx.physics.R.QueryFilterFlags.EXCLUDE_SENSORS, interactionGroups(Groups.PLAYER, Groups.TERRAIN | Groups.STATIC | Groups.DYNAMIC | Groups.CREATURE));
      const m = this.controller.computedMovement();
      // Standing still on a slope: the ground-snapping push (vy = -1) gets redirected along
      // the surface by the slide solver and creeps the player sideways. Pin horizontal
      // position when grounded with no input and no shove.
      const idle = onGround && !swimming && axis.x === 0 && axis.y === 0
        && this.knock.x * this.knock.x + this.knock.z * this.knock.z < 0.01;
      if (idle) {
        this.hvel.multiplyScalar(Math.exp(-dt * 20));
        if (this.hvel.x * this.hvel.x + this.hvel.z * this.hvel.z < 0.04) {
          this.hvel.set(0, 0, 0);
          m.x = 0;
          m.z = 0;
        }
      }
      // Hit a ceiling / landed.
      if (this.vy > 0 && m.y < desired.y * 0.5) this.vy = 0;
      next.x = pos.x + m.x; next.y = pos.y + m.y; next.z = pos.z + m.z;
      this.body.setNextKinematicTranslation(next);
      // World bounds.
      const lim = world.size - 4;
      const t = this.body.nextTranslation();
      if (Math.abs(t.x) > lim || Math.abs(t.z) > lim) {
        next.x = clamp(t.x, -lim, lim); next.y = t.y; next.z = clamp(t.z, -lim, lim);
        this.body.setNextKinematicTranslation(next);
      }
    }

    const nowGrounded = this.controller.computedGrounded();
    // Landing.
    if (nowGrounded && !this.wasGrounded && this.airTime > 0.25) {
      events.emit('player:land', { surface: world.surfaceAt(pos.x, pos.z), velocity: -this.vy, position: { x: pos.x, y: feetY, z: pos.z } });
    }
    this.airTime = nowGrounded || swimming ? 0 : this.airTime + dt;
    this.wasGrounded = nowGrounded;

    // Footsteps.
    const hs = Math.hypot(this.hvel.x, this.hvel.z);
    if ((nowGrounded || swimming) && hs > 0.5) {
      this.stepAccum += hs * dt;
      const stride = p.sprinting ? STEP_DIST.sprint : STEP_DIST.walk;
      if (this.stepAccum > stride) {
        this.stepAccum = 0;
        const surface = swimming || depth > 0.15 ? 'water' : world.surfaceAt(pos.x, pos.z);
        events.emit('player:footstep', { surface, sprint: p.sprinting, position: { x: pos.x, y: feetY, z: pos.z } });
      }
    }

    p.grounded = nowGrounded;
  }

  lateUpdate(): void {
    this.syncState();
  }

  private syncState(): void {
    const p = this.ctx.state.player;
    const t = this.body.translation();
    const feet = t.y - HALF_HEIGHT - RADIUS;
    p.feet.set(t.x, feet, t.z);
    p.position.set(t.x, feet + EYE_HEIGHT - this.crouchT * 0.6, t.z);
    p.velocity.set(this.hvel.x, this.vy, this.hvel.z);
  }
}
