import type { GameContext } from '../core/Game';
import type { System } from '../core/System';

const TARGET_LOW = 42;  // below this fps, render fewer pixels
const TARGET_HIGH = 56; // above this fps, claw resolution back
const MIN_SCALE = 0.5;
const WINDOW = 1.5;     // seconds per measurement
const COOLDOWN = 2;     // seconds between resolution changes (resizing reallocates targets)

/**
 * Dynamic resolution: scales the renderer pixel ratio between 50% and 100% of
 * the quality preset's value to hold a smooth frame rate on weak GPUs.
 */
export class AdaptiveResolution implements System {
  readonly name = 'adaptiveResolution';
  private ctx!: GameContext;
  private scale = 1;
  private frames = 0;
  private time = 0;
  private cooldown = 0;

  init(ctx: GameContext): void {
    this.ctx = ctx;
  }

  update(dt: number): void {
    const { state, renderer, engine, quality } = this.ctx;
    this.cooldown -= dt;
    // Menus and hidden tabs aren't representative frames.
    if (state.paused || document.visibilityState !== 'visible') {
      this.frames = 0;
      this.time = 0;
      return;
    }
    this.frames++;
    this.time += dt;
    if (this.time < WINDOW) return;
    const fps = this.frames / this.time;
    this.frames = 0;
    this.time = 0;
    if (this.cooldown > 0) return;

    let next = this.scale;
    if (fps < TARGET_LOW) next = Math.max(MIN_SCALE, this.scale * (fps < 25 ? 0.8 : 0.9));
    else if (fps > TARGET_HIGH && this.scale < 1) next = Math.min(1, this.scale * 1.08);
    if (Math.abs(next - this.scale) < 0.01) return;

    this.scale = next;
    this.cooldown = COOLDOWN;
    renderer.setPixelRatio(quality.pixelRatio * this.scale);
    engine.resize();
  }
}
