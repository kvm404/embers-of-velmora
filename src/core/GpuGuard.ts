import type { GameContext } from './Game';
import type { System } from './System';
import { gpuInfo, lowerLevel, saveQuality } from './Quality';

const RELOAD_FLAG = 'tidebound.gpuReset';
const HINT_FLAG = 'tidebound.igpuHint';

/**
 * Survives GPU driver resets. When the browser drops the WebGL context (an
 * overloaded or integrated GPU hitting its timeout), save the run, step the
 * quality preset down and reload instead of leaving a frozen black screen.
 * Also tells players on integrated graphics how to switch to their dedicated GPU.
 */
export class GpuGuard implements System {
  readonly name = 'gpuGuard';
  private ctx!: GameContext;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    ctx.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.onContextLost();
    });
    ctx.events.on('game:start', () => setTimeout(() => this.maybeHint(), 4000));
  }

  private onContextLost(): void {
    const { ctx } = this;
    try { (ctx.get('save') as { saveNow?: () => void } | undefined)?.saveNow?.(); } catch { /* best effort */ }
    const next = lowerLevel(ctx.quality.level);
    let alreadyRetried = false;
    try { alreadyRetried = sessionStorage.getItem(RELOAD_FLAG) === ctx.quality.level; } catch { /* ignore */ }

    const box = document.createElement('div');
    box.className = 'gpu-reset';
    box.style.cssText = 'position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#051216;color:#f2e6c9;font:500 16px/1.5 var(--font-ui, sans-serif);text-align:center;padding:24px';
    if (next && !alreadyRetried) {
      saveQuality(next);
      try { sessionStorage.setItem(RELOAD_FLAG, next); } catch { /* ignore */ }
      box.innerHTML = `<div style="font:700 28px var(--font-display, serif);letter-spacing:.1em">The graphics driver reset</div>
        <div>Your progress is saved. Reloading at <b>${next}</b> quality…</div>`;
      setTimeout(() => location.reload(), 2500);
    } else {
      box.innerHTML = `<div style="font:700 28px var(--font-display, serif);letter-spacing:.1em">The graphics driver reset</div>
        <div>Your progress is saved. Your GPU is struggling even at <b>${ctx.quality.level}</b> quality.</div>
        <div style="opacity:.75;max-width:40em">If your computer has a dedicated graphics card, set your browser to use it
        (Windows: Settings → System → Display → Graphics → your browser → High performance), then reload.</div>
        <button style="margin-top:8px;padding:10px 22px;font:600 14px var(--font-ui, sans-serif);background:#e8b64c;border:0;border-radius:6px;cursor:pointer">Reload</button>`;
      box.querySelector('button')!.addEventListener('click', () => location.reload());
    }
    document.body.appendChild(box);
  }

  private maybeHint(): void {
    const { name, integrated } = gpuInfo();
    if (!integrated || /apple/.test(name)) return;
    try {
      if (localStorage.getItem(HINT_FLAG)) return;
      localStorage.setItem(HINT_FLAG, '1');
    } catch { return; }
    this.ctx.events.emit('toast', {
      kind: 'info',
      text: 'Running on integrated graphics. If your PC has a dedicated GPU, set your browser to "High performance" in Windows graphics settings for smoother play.',
    });
  }
}
