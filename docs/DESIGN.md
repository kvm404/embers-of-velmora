# EMBERS OF VELMORA — Game Design & Technical Plan

> *The sea took everything. The island will decide what's left.*

**Embers of Velmora** is a first-person survival adventure for the browser. You wash up on the
volcanic island of **Velmora** after a shipwreck. To get home you need to survive the days and
nights, gather and craft, dig into the ruins of the civilization that lived here before you,
and light the ancient **Beacon of Velmora** on the summit so a ship will see it.

Inspirations: *The Forest*, *Subnautica* (tone, discovery), *Raft*, *Stranded Deep*,
*Zelda: Breath of the Wild* (exploration, readable landmarks), *Far Cry* (lush tropical
lighting).

---

## 1. Core pillars

1. **A beautiful island.** Real-time sky with sun and moon, dynamic day/night, Gerstner-wave ocean
   with foam and reflections, wind-blown grass and palms, volumetric-looking fog, bloom and
   color grading.
2. **Survival that stays readable.** Health, Hunger, Thirst, Stamina. Every system is shown in
   the HUD and explained the first time you run into it.
3. **Discovery.** A handful of landmarks you can see from anywhere (volcano summit, shipwreck,
   waterfall lagoon, stone ruins, lighthouse rock) that pull the player across the map.
4. **Craft to progress.** Each crafted tool opens up something new (axe → logs → raft, torch → caves, etc.).

## 2. Game loop

```
Explore ─► Gather (wood, stone, fiber, food, water) ─► Craft tools / structures
   ▲                                                         │
   └──── Survive the night (fire, shelter, creatures) ◄──────┘
                         │
                         ▼
          Recover the 3 Sun Shards from the ruins ─► Light the Beacon ─► Rescue (win)
```

### Survival stats
| Stat | Drains when | Restored by | At 0 |
|---|---|---|---|
| Health | damage, starving, dehydration | eating cooked food, resting by fire | death → respawn at camp, drop nothing (forgiving) |
| Hunger | over time (faster when sprinting) | coconuts, berries, cooked fish/crab | health drain |
| Thirst | over time (faster in the heat of the day) | coconuts, fresh water at the waterfall/stream, rain collector | health drain |
| Stamina | sprint, swim, jump, swing | regenerates | cannot sprint; slow swim |

### Resources
Wood (trees, driftwood), Stone (rocks), Fiber (tall grass/bushes), Coconut, Berries, Raw Fish,
Raw Crab, Flint, Palm Leaves, Sun Shard (story).

### Crafting (hand-craft menu `Tab`/`C`)
| Item | Cost | Unlocks |
|---|---|---|
| Stone Axe | 2 Wood, 2 Stone, 2 Fiber | chop trees (logs) |
| Spear | 3 Wood, 1 Flint, 2 Fiber | fishing, defense |
| Torch | 1 Wood, 2 Fiber | light at night, scares creatures |
| Campfire | 5 Wood, 4 Stone | cook, heal, save/respawn point |
| Water Flask | 2 Palm Leaves, 1 Fiber | carry water |
| Lean-to Shelter | 8 Wood, 6 Palm Leaves, 4 Fiber | sleep (skip night), respawn |
| Rain Catcher | 4 Wood, 4 Palm Leaves, 3 Fiber | fills in the rain: drink or fill a flask |
| Raft | 12 Wood, 8 Fiber, 4 Palm Leaves | reach the lighthouse rock |

### Story beats (quest log `J`)
1. *Washed Ashore* — find the shipwreck wreckage and a crate on the beach.
2. *First Night* — craft an axe and build a campfire before dark.
3. *The Old Stones* — find the ruins; read the carved tablet (lore).
4. *Three Sun Shards* — Jungle Temple, Waterfall Cave, Lighthouse Rock (needs raft).
5. *Light the Beacon* — climb the volcano and place the shards → rescue ship cinematic → end.

### Creatures
- **Crabs** on beaches: passive, harvest for food.
- **Fish** in shallow water: spear to catch them.
- **Birds/seagulls**: ambient flocks.
- **Wild Boars** in the jungle: aggressive if you get close, can be fought with the spear.
- **Night Stalkers** (glowing-eyed jackal-like shapes): only at night, scared off by fire and torches.

## 3. Controls
| Key | Action |
|---|---|
| WASD | move |
| Mouse | look |
| Shift | sprint |
| Space | jump / swim up |
| Ctrl / C | crouch / swim down |
| E | interact / pick up |
| LMB | use tool / attack |
| RMB | block (hold) / rotate structure (build mode) |
| 1–6 | hotbar |
| Tab | inventory & crafting |
| J | journal / quests |
| F | toggle torch (if owned) |
| H | hide HUD (photo mode) |
| Esc | pause |

## 4. Technical architecture

**Stack:** Vite + TypeScript, Three.js (WebGL2), Rapier3D (WASM physics), pmndrs `postprocessing`,
WebAudio (procedural sound synthesis plus generative music, so no licensed audio assets).

```
src/
  main.ts                 boot: loading screen → Game
  core/
    Game.ts               owns renderer, scene, loop, systems registry
    Engine.ts             renderer, camera, resize, post-processing composer
    Loop.ts               fixed-step physics + variable render
    Input.ts              keyboard/mouse/pointer-lock, action mapping
    Events.ts             typed event bus (the only coupling between systems)
    Physics.ts            Rapier world wrapper, helpers for colliders
    System.ts             System interface {init, update, fixedUpdate, dispose}
    Save.ts               localStorage save/load
  world/
    Terrain.ts            heightfield generation (noise + island mask + landmarks), splat shader
    Water.ts              ocean shader (Gerstner waves, foam, depth color, reflections)
    Sky.ts                atmospheric sky, sun/moon, stars, DayNight cycle, lighting
    Vegetation.ts         instanced palms, jungle trees, bushes, grass (GPU wind)
    Props.ts              rocks, driftwood, shipwreck, ruins, temple, beacon (procedural meshes)
    Weather.ts            rain, clouds, wind
  player/
    PlayerController.ts   Rapier kinematic character controller, swim, sprint, jump
    CameraRig.ts          FP camera, head bob, fov kick
    ViewModel.ts          first-person hands + held tool with swing animations
  gameplay/
    Items.ts              item defs
    Inventory.ts
    Crafting.ts           recipes
    Survival.ts           stats
    Interaction.ts        raycast interact, harvest nodes
    Building.ts           placement ghost for campfire/shelter/raft
    Quests.ts             story state machine
    Creatures.ts          crabs, fish, birds, boars, stalkers (simple steering + FSM)
  audio/
    AudioEngine.ts        master bus, reverb, spatial helpers
    Sfx.ts                procedural sfx: footsteps (sand/grass/rock), chop, swing, splash, pickup, craft, fire
    Ambience.ts           ocean waves, wind, jungle birds/insects (day/night aware), rain
    Music.ts              generative adaptive score (explore / night / danger / discovery stingers)
  ui/
    Hud.ts / Menus.ts / styles.css   HTML overlay (not canvas) for crisp UI
  fx/
    PostFX.ts             bloom, SMAA, AO, tone mapping, vignette, color grading
    Particles.ts          fire, sparks, splash, leaves, dust
```

### Contracts (keep coupling low)
- Every subsystem implements `System` and is registered in `Game`.
- Systems talk through the typed `Events` bus plus a shared `GameContext`
  (`{ engine, physics, input, events, world queries }`).
- `world.heightAt(x,z)` / `world.surfaceAt(x,z)` (sand/grass/rock/water) is the terrain query API used
  by vegetation, player footsteps, and AI.

### Performance budget
- 60 fps on a mid-range laptop GPU at 1080p. Quality presets (Low/Medium/High/Ultra) scale shadow map
  size, grass density, post FX, and pixel ratio.
- Instancing for all vegetation; chunked grass around the player; frustum culling; LOD-by-distance for trees.

## 5. Workflow
- `main` is protected by convention: every feature lands through a PR from a `feat/*` branch.
- Conventional commits (`feat:`, `fix:`, `perf:`, `chore:`, `docs:`).
- Each feature PR is checked with `npm run build` (typecheck) and a headless browser smoke test.
