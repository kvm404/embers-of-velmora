# Embers of Velmora: working agreement

Browser 3D survival game. Vite + TypeScript + Three.js (WebGL2) + Rapier3D + pmndrs postprocessing.
Read `docs/DESIGN.md` for the game design and architecture.

## Commands
- `npm run dev` starts the dev server
- `npx tsc` typechecks (must pass before every commit)
- `npm run build` builds for production
- `npm run deploy` builds and deploys to Cloudflare (https://velmora.krvaibhav.dev, config in `wrangler.jsonc`)
- `node scripts/smoke.mjs --out <dir> [--shot name:x,y,z,yaw,pitch[,hours]]` launches headless Chrome,
  loads the game, and fails on any page/console error. It saves `spawn.png` plus one PNG per `--shot`.
  If `y` is more than 3 m above the ground, the player is put into noclip so it can take aerial shots.
  Look at the screenshots with the Read tool to check visuals.
  `window.__game` exposes the Game in the browser for debugging.

## Architecture rules
- Each feature is a `System` (`src/core/System.ts`) registered in `src/systems.ts`, one line per system.
- Systems communicate through the typed event bus (`src/core/Events.ts`) and `ctx.state` (`SharedState` in
  `src/core/Game.ts`). Add new events to `GameEvents` rather than importing other systems. When direct
  access is unavoidable, use `ctx.get<T>('name')` and handle `undefined`.
- Terrain queries go through `ctx.world` (`WorldQuery` in `src/world/types.ts`): `heightAt`, `surfaceAt`,
  `waterHeightAt`, `landmarks`.
- No external asset downloads at runtime. Geometry, textures (canvas/shader), and audio (WebAudio synthesis)
  are procedural. Generated images committed to `public/` are fine.
- Respect `ctx.quality` (`src/core/Quality.ts`) for anything expensive.
- Performance: instanced meshes for repeated objects, no per-frame allocations in hot loops (reuse vectors),
  and no `new THREE.Vector3()` inside `update`.
- The HTML UI overlay lives under `#ui` (`ctx.uiRoot`). Don't draw UI in WebGL.

## Git workflow
- Never commit directly to `main`. Use `feat/<area>-<thing>` or `fix/...` branches and open a PR with `gh pr create`.
- Conventional commits (`feat(world): ocean shader with gerstner waves`), with small, focused commits.
- Before opening a PR: `npx tsc` and `node scripts/smoke.mjs` must both pass.
- Do not add AI attribution (no Co-Authored-By trailers or "Generated with" lines) to commits or PRs.
