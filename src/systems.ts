import type { Game } from './core/Game';
import { GpuGuard } from './core/GpuGuard';
import { Terrain } from './world/Terrain';
import { Props } from './world/Props';
import { Vegetation } from './world/Vegetation';
import { Murals } from './world/Murals';
import { Sky } from './world/Sky';
import { Water } from './world/Water';
import { Weather } from './world/Weather';
import { PlayerController } from './player/PlayerController';
import { CameraRig } from './player/CameraRig';
import { ViewModel } from './player/ViewModel';
import { Inventory } from './gameplay/Inventory';
import { Survival } from './gameplay/Survival';
import { Interaction } from './gameplay/Interaction';
import { Crafting } from './gameplay/Crafting';
import { Building } from './gameplay/Building';
import { Quests } from './gameplay/Quests';
import { Save } from './gameplay/Save';
import { DevTools } from './gameplay/DevTools';
import { Particles } from './fx/Particles';
import { PostFX } from './fx/PostFX';
import { AdaptiveResolution } from './fx/AdaptiveResolution';
import { Creatures } from './creatures/Creatures';
import { Hud } from './ui/Hud';
import { InventoryUi } from './ui/InventoryUi';
import { Journal } from './ui/Journal';
import { MapUi } from './ui/MapUi';
import { Menus } from './ui/Menus';
import { UiDemo } from './ui/UiDemo';
import { AudioEngine } from './audio/AudioEngine';
import { Sfx } from './audio/Sfx';
import { Ambience } from './audio/Ambience';
import { Music } from './audio/Music';

/**
 * System registration order matters: init() runs top-to-bottom and
 * update() is called in the same order every frame.
 *
 * Keep one line per system so parallel feature branches merge cleanly.
 */
export function registerSystems(game: Game): void {
  // ── world ──────────────────────────────────────────
  game.add(new GpuGuard()); // first, so a GPU reset during loading is caught
  game.add(new Terrain());
  game.add(new Props());
  game.add(new Vegetation());
  game.add(new Murals());
  game.add(new Sky());
  game.add(new Water());
  game.add(new Weather());
  // ── player ─────────────────────────────────────────
  game.add(new PlayerController());
  game.add(new CameraRig());
  game.add(new ViewModel());
  // ── gameplay ───────────────────────────────────────
  game.add(new Inventory());
  game.add(new Survival());
  game.add(new Interaction());
  game.add(new Crafting());
  game.add(new Building());
  game.add(new Quests());
  game.add(new Save(game));
  game.add(new DevTools());
  // ── creatures ──────────────────────────────────────
  game.add(new Creatures());
  // ── audio ──────────────────────────────────────────
  game.add(new AudioEngine());
  game.add(new Sfx());
  game.add(new Ambience());
  game.add(new Music());
  // ── ui ─────────────────────────────────────────────
  game.add(new UiDemo()); // ?uidemo only; before Hud so its pinned sample values win each frame
  game.add(new Hud());
  game.add(new InventoryUi());
  game.add(new Journal());
  game.add(new MapUi());
  game.add(new Menus());
  // ── fx ─────────────────────────────────────────────
  game.add(new Particles());
  game.add(new PostFX());
  game.add(new AdaptiveResolution());
}
