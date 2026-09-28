import './ui/base.css';
import { Game } from './core/Game';
import { registerSystems } from './systems';

async function boot(): Promise<void> {
  const app = document.getElementById('app')!;
  const ui = document.getElementById('ui')!;

  const loader = document.createElement('div');
  loader.className = 'boot-loader';
  loader.innerHTML = `
    <div class="boot-title">TIDEBOUND</div>
    <div class="boot-bar"><div class="boot-fill"></div></div>
    <div class="boot-label">Charting the island…</div>`;
  ui.appendChild(loader);
  const fill = loader.querySelector<HTMLElement>('.boot-fill')!;
  const label = loader.querySelector<HTMLElement>('.boot-label')!;

  const game = new Game(app, ui);
  registerSystems(game);
  try {
    await game.init((text, f) => {
      label.textContent = text;
      fill.style.width = `${Math.round(f * 100)}%`;
    });
  } catch (err) {
    console.error(err);
    label.textContent = `Failed to start: ${(err as Error).message}`;
    return;
  }
  game.start();
  loader.classList.add('done');
  setTimeout(() => loader.remove(), 800);

  // If no title-screen system claimed the start flow, click-to-play.
  if (!game.ctx.get('menus')) {
    const start = () => {
      game.ctx.state.paused = false;
      game.ctx.state.started = true;
      game.input.lock();
      game.events.emit('game:start', {});
    };
    game.engine.canvas.addEventListener('click', () => {
      if (!game.ctx.state.started) start();
      else game.input.lock();
    });
  }
}

boot();
