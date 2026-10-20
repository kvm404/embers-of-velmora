import type { ItemId } from '../gameplay/Items';
import type { SurfaceType } from '../world/types';
import type { HitMaterial } from './Targets';
import type { ItemStack } from './Game';

/**
 * Every cross-system event lives here. Systems communicate through this bus
 * instead of importing each other, so features can be developed independently.
 */
export interface GameEvents {
  // player
  'player:footstep': { surface: SurfaceType; sprint: boolean; position: THREEVec };
  'player:jump': { position: THREEVec };
  'player:land': { surface: SurfaceType; velocity: number; position: THREEVec };
  'player:enterWater': { position: THREEVec };
  'player:exitWater': { position: THREEVec };
  'player:underwater': { value: boolean };
  'player:damaged': { amount: number; source: string };
  'player:died': { cause: string };
  'player:respawn': { position: THREEVec };
  'player:swing': { item: ItemId | null };
  /** A swing was attempted with no stamina left: nothing lands, the arm just sags and shakes (ViewModel). */
  'player:tired': { item: ItemId | null };
  /** Stamina hit zero: no sprinting and no recovery for `seconds`, then it refills. */
  'player:winded': { seconds: number };
  'player:eat': { item: ItemId };
  'player:drink': { amount: number };

  // gameplay
  'item:pickup': { item: ItemId; count: number };
  'item:crafted': { item: ItemId };
  'item:equipped': { item: ItemId | null };
  'harvest:hit': { kind: string; position: THREEVec; material: 'wood' | 'stone' | 'plant' | 'flesh' };
  'harvest:done': { kind: string; position: THREEVec };
  'build:placed': { item: ItemId; position: THREEVec };
  'quest:updated': { id: string; title: string; objective: string };
  'quest:completed': { id: string; title: string };
  'lore:found': { id: string; title: string; text: string };
  /** A private line in the player's own log (Journal > Log). Quiet: no card, no stinger. */
  'log:entry': { id: string; title: string; text: string };
  'toast': { text: string; kind?: 'info' | 'good' | 'warn' | 'bad' };

  // world
  'time:phase': { phase: DayPhase; day: number };
  'weather:changed': { raining: boolean; intensity: number };
  /** A lightning strike (flash starts now). `distance` in metres; thunder should lag ~distance/343 s. */
  'weather:lightning': { distance: number; intensity: number };
  'creature:alert': { kind: string; position: THREEVec };
  'creature:attack': { kind: string; position: THREEVec };
  'creature:died': { kind: string; position: THREEVec };
  /** Creature vocalisation hint for audio (snort, squeal, growl, caw, chirp, screech, dig...). Throttled. */
  'creature:vocal': { kind: string; sound: string; position: THREEVec };

  // requests handled by gameplay (anyone may emit)
  /** Give the player items (Inventory adds them, then emits 'item:pickup'). */
  'inventory:add': { item: ItemId; count: number };
  /** Damage the player (Survival applies it, then emits 'player:damaged'). */
  'player:hurt': { amount: number; source: string };
  /** An animal attack was blocked (damage already reduced). */
  'player:block': { source: string };
  /** Photo mode: HUD and first-person arms hidden. */
  'ui:hud': { visible: boolean };
  /** The player stayed on the island when the ship came: leave the rescue presentation (music, view model). */
  'game:explore': Record<string, never>;
  /** The rescue ship has come in: ask the player to board or stay (Menus shows the choice). */
  'rescue:offer': Record<string, never>;
  /** The player's answer. Board ends the run ('game:win'); staying sends the ship away for good. Quests handles it. */
  'rescue:choose': { board: boolean };
  /** Shove the player horizontally (m/s, decays quickly), e.g. a boar's tusk hit. PlayerController applies it. */
  'player:knockback': { x: number; y: number; z: number };

  // ui → gameplay requests (UI never mutates inventory directly)
  'ui:craft': { result: ItemId };
  'ui:selectSlot': { index: number };
  'ui:moveSlot': { from: number; to: number };
  'ui:useSlot': { index: number };
  'ui:dropSlot': { index: number };
  'inventory:changed': Record<string, never>;
  'settings:changed': Record<string, never>;
  'player:sleep': { hours: number };

  // game flow
  'game:start': Record<string, never>;
  'game:pause': { paused: boolean };
  'game:win': Record<string, never>;
  'game:saved': Record<string, never>;
  'ui:modal': { open: boolean };

  // survival loop (gameplay/*, player/ViewModel)
  /** A swing connected with a Target (after the hit was dispatched). ViewModel uses it for hit-pause. */
  'player:hit': { kind: string; material: HitMaterial; damage: number; position: THREEVec };
  /** Respawn point moved (campfire placed/rested at, shelter slept in). */
  'respawn:set': { position: THREEVec; source: 'campfire' | 'shelter' | 'spawn' };
  'player:oxygen': { low: boolean };
  'torch:toggled': { lit: boolean };
  'raft:board': { position: THREEVec };
  'raft:disembark': { position: THREEVec };
  'item:dropped': { item: ItemId; count: number; position: THREEVec };
  /**
   * A tool swing landed on something. `hardness` scales wear (see HARDNESS in gameplay/Items). Inventory applies it
   * to `stack`, the inventory stack the swing started with, so swapping tools mid-swing doesn't wear the wrong one.
   */
  'tool:strike': { item: ItemId; hardness: number; stack?: ItemStack | null };
  /** A tool's durability ran out and it was removed from the inventory. */
  'tool:broken': { item: ItemId };
  'shard:collected': { id: string; total: number; position: THREEVec };
  'beacon:lit': { position: THREEVec };
  'rescue:ship': { position: THREEVec };
  /** Fade the screen to black (to = 1) or back (to = 0). Rendered by ViewModel. */
  'screen:fade': { to: number; seconds: number };
  /** A save was loaded into the running game (or a new game was reset). */
  'game:loaded': { fresh: boolean };
}

export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';
/** Structural vector so events don't force a THREE import on listeners. */
export interface THREEVec { x: number; y: number; z: number }

type Handler<T> = (payload: T) => void;

export class EventBus {
  private handlers = new Map<keyof GameEvents, Set<Handler<unknown>>>();

  on<K extends keyof GameEvents>(type: K, fn: Handler<GameEvents[K]>): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(fn as Handler<unknown>);
    return () => set!.delete(fn as Handler<unknown>);
  }

  emit<K extends keyof GameEvents>(type: K, payload: GameEvents[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const fn of set) {
      try {
        (fn as Handler<GameEvents[K]>)(payload);
      } catch (err) {
        console.error(`[events] handler for ${String(type)} threw`, err);
      }
    }
  }
}
