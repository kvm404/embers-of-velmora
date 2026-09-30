export type Action =
  | 'forward' | 'back' | 'left' | 'right'
  | 'sprint' | 'jump' | 'crouch'
  | 'interact' | 'primary' | 'secondary'
  | 'inventory' | 'journal' | 'torch' | 'pause' | 'map' | 'hud'
  | 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5' | 'slot6';

const DEFAULT_BINDINGS: Record<Action, string[]> = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
  crouch: ['ControlLeft', 'KeyC'],
  interact: ['KeyE'],
  primary: ['Mouse0'],
  secondary: ['Mouse2'],
  inventory: ['Tab', 'KeyI'],
  journal: ['KeyJ'],
  torch: ['KeyF'],
  pause: ['Escape', 'KeyP'],
  map: ['KeyM'],
  hud: ['KeyH'],
  slot1: ['Digit1'], slot2: ['Digit2'], slot3: ['Digit3'],
  slot4: ['Digit4'], slot5: ['Digit5'], slot6: ['Digit6'],
};

/**
 * Keyboard + mouse state with per-frame "pressed" edges.
 * Call `endFrame()` once per rendered frame (Game does this).
 */
export class Input {
  readonly bindings = DEFAULT_BINDINGS;
  private down = new Set<string>();
  private pressed = new Set<string>();
  private released = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  sensitivity = 0.0022;
  invertY = false;
  /** When false (menus open), gameplay should ignore movement/look. */
  enabled = true;

  constructor(private readonly target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab') e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      this.pressed.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.down.delete(e.code);
      this.released.add(e.code);
    });
    window.addEventListener('blur', () => this.down.clear());
    target.addEventListener('mousedown', (e) => {
      const code = `Mouse${e.button}`;
      this.down.add(code);
      this.pressed.add(code);
    });
    window.addEventListener('mouseup', (e) => {
      const code = `Mouse${e.button}`;
      this.down.delete(code);
      this.released.add(code);
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY * (this.invertY ? -1 : 1);
    });
    window.addEventListener('wheel', (e) => {
      this.wheel += Math.sign(e.deltaY);
    }, { passive: true });
  }

  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  lock(): void {
    if (this.locked) return;
    const p = this.target.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => { /* user gesture required; ignore */ });
  }

  unlock(): void {
    if (this.locked) document.exitPointerLock();
  }

  isDown(a: Action): boolean {
    // Plain loop: called several times per frame, so no closure per call.
    for (const k of this.bindings[a]) if (this.down.has(k)) return true;
    return false;
  }

  wasPressed(a: Action): boolean {
    return this.bindings[a].some((k) => this.pressed.has(k));
  }

  wasReleased(a: Action): boolean {
    return this.bindings[a].some((k) => this.released.has(k));
  }

  /**
   * Movement axis in [-1,1] (x = strafe, y = forward). Returns a shared object
   * that is overwritten on the next call; read it, don't keep it.
   */
  moveAxis(): Readonly<{ x: number; y: number }> {
    const a = this.axis;
    if (!this.enabled) { a.x = 0; a.y = 0; return a; }
    const x = (this.isDown('right') ? 1 : 0) - (this.isDown('left') ? 1 : 0);
    const y = (this.isDown('forward') ? 1 : 0) - (this.isDown('back') ? 1 : 0);
    const len = Math.hypot(x, y) || 1;
    a.x = x / len;
    a.y = y / len;
    return a;
  }
  private readonly axis = { x: 0, y: 0 };

  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.wheel = 0;
  }
}
