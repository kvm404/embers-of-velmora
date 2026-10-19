import * as THREE from 'three';
import { Engine } from './Engine';
import { EventBus, type DayPhase } from './Events';
import { Input } from './Input';
import { Physics } from './Physics';
import { loadQuality, type QualitySettings } from './Quality';
import type { System } from './System';
import type { WorldQuery } from '../world/types';
import type { ItemId } from '../gameplay/Items';
import { Targets } from './Targets';

export interface ItemStack {
  item: ItemId;
  count: number;
  /** Tools only (stack 1): blows landed so far and durability left. Absent = brand new. */
  strikes?: number;
  durability?: number;
}

export interface Settings {
  master: number; // 0..1
  music: number;
  sfx: number;
  /** Environmental beds and ambient calls (surf, wind, birds...). */
  ambience: number;
  sensitivity: number; // multiplier, 1 = default
  /** Vertical field of view in degrees. */
  fov: number;
  invertY: boolean;
  showFps: boolean;
}

/** Mutable state many systems read. Owned by the system named in each comment. */
export interface SharedState {
  time: {
    /** 0..24 (Sky/DayNight writes) */
    hours: number;
    day: number;
    phase: DayPhase;
    /** 0 at night, 1 at noon, smooth. */
    daylight: number;
    sunDirection: THREE.Vector3;
    moonDirection: THREE.Vector3;
    /** Game-minutes per real second. */
    timeScale: number;
  };
  /** world/Weather writes. rain/cloudiness/wetness 0..1; wind in m/s-ish (length = strength). */
  weather: {
    rain: number; wind: THREE.Vector2; cloudiness: number;
    /** 0..1 how wet surfaces are (rises in rain, dries in sun). */
    wetness: number;
    /** 0..1 current lightning flash brightness (Sky/PostFX brighten the scene). */
    lightning: number;
  };
  player: {
    /** Eye/camera position (PlayerController writes). */
    position: THREE.Vector3;
    feet: THREE.Vector3;
    velocity: THREE.Vector3;
    yaw: number;
    pitch: number;
    grounded: boolean;
    inWater: boolean;
    underwater: boolean;
    sprinting: boolean;
    alive: boolean;
    equipped: ItemId | null;
    torchLit: boolean;
    /** Holding RMB to brace against animal attacks (gameplay/Interaction writes). */
    blocking: boolean;
  };
  /** gameplay/Survival writes; 0..max. */
  survival: {
    health: number; maxHealth: number; hunger: number; thirst: number; stamina: number; maxStamina: number;
    /** Breath while underwater, 0..maxOxygen. */
    oxygen: number; maxOxygen: number;
  };
  /** gameplay/Inventory writes. Slots 0..5 are the hotbar. Emit 'inventory:changed' after edits. */
  inventory: { slots: Array<ItemStack | null>; selected: number };
  /** gameplay/Interaction writes: what the crosshair is on. */
  interaction: {
    label: string | null;      // "Palm Tree"
    action: string | null;     // "[E] Pick up" / "[LMB] Chop"
    hint: string | null;       // "Needs Stone Axe"
    health: number | null;     // 0..1 for harvest progress bars
  };
  /** gameplay/Quests writes. */
  quest: { id: string; title: string; objective: string; shards: number; waypoint: { x: number; y: number; z: number } | null };
  settings: Settings;
  /** gameplay/Building writes: lit campfire positions (creatures avoid them, player heals near them). */
  campfires: Array<{ x: number; y: number; z: number }>;
  /** ui/Hud writes: a lore card is on screen. E closes it instead of interacting. */
  loreOpen: boolean;
  /** True while menus/pause are open. Gameplay systems should idle. */
  paused: boolean;
  /** True once the player clicks "Play" on the title screen. */
  started: boolean;
}

export interface GameContext {
  engine: Engine;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  physics: Physics;
  input: Input;
  events: EventBus;
  quality: QualitySettings;
  state: SharedState;
  /** Set by the Terrain system during init; systems registered after it can rely on it. */
  world: WorldQuery;
  /** Colliders the player can aim at (see core/Targets.ts). */
  targets: Targets;
  /** Look up another system by name (prefer events for loose coupling). */
  get<T extends System>(name: string): T | undefined;
  /** HTML overlay root for UI. */
  uiRoot: HTMLElement;
}

export type LoadProgress = (label: string, fraction: number) => void;

export class Game {
  readonly events = new EventBus();
  readonly physics = new Physics();
  readonly quality = loadQuality();
  readonly engine: Engine;
  readonly input: Input;
  readonly ctx: GameContext;
  private systems: System[] = [];
  private timer = new THREE.Timer();
  private accumulator = 0;
  private elapsed = 0;
  private running = false;

  constructor(container: HTMLElement, uiRoot: HTMLElement) {
    this.engine = new Engine(container, this.quality);
    this.input = new Input(this.engine.canvas);
    const state: SharedState = {
      time: {
        hours: 7.5, day: 1, phase: 'day', daylight: 1,
        sunDirection: new THREE.Vector3(0.3, 0.8, 0.2).normalize(),
        moonDirection: new THREE.Vector3(-0.3, -0.8, -0.2).normalize(),
        timeScale: 2, // 24 game-hours = 12 real minutes
      },
      weather: { rain: 0, wind: new THREE.Vector2(1, 0.3), cloudiness: 0.3, wetness: 0, lightning: 0 },
      player: {
        position: new THREE.Vector3(), feet: new THREE.Vector3(), velocity: new THREE.Vector3(),
        yaw: 0, pitch: 0, grounded: false, inWater: false, underwater: false,
        sprinting: false, alive: true, equipped: null, torchLit: false, blocking: false,
      },
      survival: { health: 100, maxHealth: 100, hunger: 100, thirst: 100, stamina: 100, maxStamina: 100, oxygen: 100, maxOxygen: 100 },
      inventory: { slots: new Array(24).fill(null), selected: 0 },
      interaction: { label: null, action: null, hint: null, health: null },
      quest: { id: 'washed_ashore', title: 'Washed Ashore', objective: 'Look around the beach.', shards: 0, waypoint: null },
      settings: { master: 0.8, music: 0.6, sfx: 0.9, ambience: 0.8, sensitivity: 1, fov: 70, invertY: false, showFps: false },
      campfires: [],
      loreOpen: false,
      paused: true,
      started: false,
    };
    const systems = this.systems;
    this.ctx = {
      engine: this.engine,
      scene: this.engine.scene,
      camera: this.engine.camera,
      renderer: this.engine.renderer,
      physics: this.physics,
      input: this.input,
      events: this.events,
      quality: this.quality,
      state,
      world: undefined as unknown as WorldQuery,
      targets: new Targets(),
      get: <T extends System>(name: string) => systems.find((s) => s.name === name) as T | undefined,
      uiRoot,
    };
    // Expose for debugging and automated smoke tests.
    (window as unknown as { __game: Game }).__game = this;
  }

  add(system: System): this {
    this.systems.push(system);
    return this;
  }

  async init(progress: LoadProgress): Promise<void> {
    progress('Waking the physics engine', 0);
    await this.physics.init();
    const n = this.systems.length;
    for (let i = 0; i < n; i++) {
      const s = this.systems[i];
      progress(`Loading ${s.name}`, (i + 1) / (n + 1));
      await s.init?.(this.ctx);
      // yield so the loading screen can repaint
      await new Promise((r) => setTimeout(r, 0));
    }
    progress('Compiling shaders', 1);
    this.engine.renderer.compile(this.engine.scene, this.engine.camera);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer.connect(document);
    this.engine.renderer.setAnimationLoop((t) => this.frame(t));
  }

  private frame(timestamp: number): void {
    this.timer.update(timestamp);
    const dt = Math.min(this.timer.getDelta(), 0.1);
    const paused = this.ctx.state.paused;
    if (!paused) {
      this.elapsed += dt;
      this.accumulator += dt;
      let steps = 0;
      while (this.accumulator >= Physics.STEP && steps < 5) {
        for (const s of this.systems) s.fixedUpdate?.(Physics.STEP);
        this.physics.step();
        this.accumulator -= Physics.STEP;
        steps++;
      }
      if (steps === 5) this.accumulator = 0;
    }
    // update runs while paused too (menus, water animation in title screen);
    // systems check ctx.state.paused to decide what to do.
    for (const s of this.systems) s.update?.(dt, this.elapsed);
    for (const s of this.systems) s.lateUpdate?.(dt);
    this.engine.render(dt);
    this.input.endFrame();
  }

  saveAll(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const s of this.systems) if (s.save) out[s.name] = s.save();
    return out;
  }

  loadAll(data: Record<string, unknown>): void {
    for (const s of this.systems) if (s.load && data[s.name] !== undefined) s.load(data[s.name]);
  }
}
