# Embers of Velmora

*The sea took everything. The island will decide what's left.*

**▶ Play: https://velmora.krvaibhav.dev** (desktop browser with WebGL2)

**Embers of Velmora** is a first-person survival adventure that runs in your browser. After a shipwreck you wash
up on the volcanic island of **Velmora**. Gather, craft, and make it through the nights. Explore the ruins
of the people who lived here before you, recover the three Sun Shards, and light the ancient Beacon
on the volcano so a ship can find you.

## Play locally

```bash
npm install
npm run dev
```

Then open http://localhost:5173. A desktop browser with WebGL2 is required, and a dedicated GPU is
recommended for the High and Ultra presets.

## Controls
| Key | Action |
|---|---|
| WASD | Move |
| Mouse | Look |
| Shift | Sprint |
| Space | Jump / swim up |
| C / Ctrl | Crouch / swim down |
| E | Interact / pick up |
| LMB | Use tool / attack / eat |
| RMB | Block (hold) / rotate a structure while building |
| 1–6 | Hotbar |
| Tab | Inventory & crafting |
| J | Journal |
| M | Map |
| F | Torch |
| H | Hide HUD (photo mode) |
| Esc | Pause / close panel |

## Tech
Three.js · Rapier3D physics · pmndrs postprocessing · WebAudio (all sound and music is synthesized) ·
Vite + TypeScript. The island, vegetation, creatures, and props are procedural.

See [docs/DESIGN.md](docs/DESIGN.md) for the design and architecture.

## Author
Made by **Kumar Vaibhav** ([@krvaibhavm](https://x.com/krvaibhavm) on X).

## License
[MIT](LICENSE)
