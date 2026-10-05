import './ui/base.css';
import { Game } from './core/Game';
import { registerSystems } from './systems';
import { migrateLegacyStorage } from './core/legacyStorage';
import { AUTHOR, AUTHOR_URL, AUTHOR_X, CREDIT_NOTICE, GAME } from './credits';

/** Greeting for anyone who opens DevTools. */
function signConsole(): void {
  console.log(
    `%c${GAME}%c\nby ${AUTHOR} · @${AUTHOR_X} · ${AUTHOR_URL}`,
    'font: 600 20px Georgia, serif; color: #e8a04a',
    'font: 13px system-ui, sans-serif; color: inherit',
  );
  console.log(CREDIT_NOTICE.join('\n'));
}

async function boot(): Promise<void> {
  signConsole();
  migrateLegacyStorage();
  const app = document.getElementById('app')!;
  const ui = document.getElementById('ui')!;

  const loader = document.createElement('div');
  loader.className = 'boot-loader';
  loader.innerHTML = `
    <div class="boot-glow"></div>
    <img class="boot-emblem" src="${import.meta.env.BASE_URL}emblem.png" alt="" width="384" height="384">
    <div class="boot-title"><small>Embers of</small>VELMORA</div>
    <div class="boot-bar"><div class="boot-fill"></div></div>
    <div class="boot-label">Charting the island…</div>
    <div class="boot-tip"></div>`;
  ui.appendChild(loader);
  const tips = [
    'Coconuts carry both food and water.',
    'Night stalkers fear fire. Keep a torch close after dusk.',
    'Cook your catch. Raw meat does more harm than good.',
    'The volcano is visible from nearly everywhere. Use it to find your way.',
  ];
  loader.querySelector<HTMLElement>('.boot-tip')!.textContent = tips[Math.floor(Math.random() * tips.length)];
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
