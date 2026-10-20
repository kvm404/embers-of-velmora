export type ItemId =
  | 'wood' | 'stone' | 'fiber' | 'flint' | 'palm_leaf'
  | 'coconut' | 'berries' | 'raw_fish' | 'cooked_fish' | 'raw_crab' | 'cooked_crab' | 'raw_meat' | 'cooked_meat'
  | 'water_flask' | 'water_flask_full'
  | 'stone_axe' | 'spear' | 'torch'
  | 'campfire' | 'shelter' | 'raft' | 'rain_catcher'
  | 'sun_shard';

export type ItemCategory = 'resource' | 'food' | 'tool' | 'placeable' | 'quest';

export interface ItemDef {
  id: ItemId;
  name: string;
  description: string;
  category: ItemCategory;
  stack: number;
  /** Emoji-free glyph key used by the UI icon atlas (ui/icons). */
  icon: string;
  food?: { hunger: number; thirst: number; health: number };
  tool?: { damage: number; chop: number; mine: number; reach: number; cooldown: number };
  /** Wear budget for tools that blunt with use (see `TOOL_WEAR`). Absent = never wears out. */
  durability?: number;
}

export const ITEMS: Record<ItemId, ItemDef> = {
  wood: { id: 'wood', name: 'Wood', description: 'Sturdy branches and logs.', category: 'resource', stack: 50, icon: 'wood' },
  stone: { id: 'stone', name: 'Stone', description: 'A fist-sized rock.', category: 'resource', stack: 50, icon: 'stone' },
  fiber: { id: 'fiber', name: 'Plant Fiber', description: 'Tough grass strands for binding.', category: 'resource', stack: 50, icon: 'fiber' },
  flint: { id: 'flint', name: 'Flint', description: 'Sharp, sparks when struck.', category: 'resource', stack: 30, icon: 'flint' },
  palm_leaf: { id: 'palm_leaf', name: 'Palm Leaf', description: 'Broad, waterproof leaves.', category: 'resource', stack: 30, icon: 'palm_leaf' },
  coconut: { id: 'coconut', name: 'Coconut', description: 'Food and water in one shell.', category: 'food', stack: 10, icon: 'coconut', food: { hunger: 12, thirst: 22, health: 0 } },
  berries: { id: 'berries', name: 'Wild Berries', description: 'Sweet and slightly tart.', category: 'food', stack: 20, icon: 'berries', food: { hunger: 8, thirst: 4, health: 2 } },
  raw_fish: { id: 'raw_fish', name: 'Raw Fish', description: 'Better cooked.', category: 'food', stack: 10, icon: 'fish', food: { hunger: 8, thirst: -4, health: -5 } },
  cooked_fish: { id: 'cooked_fish', name: 'Grilled Fish', description: 'Smoky and filling.', category: 'food', stack: 10, icon: 'fish_cooked', food: { hunger: 35, thirst: -2, health: 10 } },
  raw_crab: { id: 'raw_crab', name: 'Raw Crab', description: 'Better cooked.', category: 'food', stack: 10, icon: 'crab', food: { hunger: 6, thirst: -2, health: -5 } },
  cooked_crab: { id: 'cooked_crab', name: 'Roasted Crab', description: 'Sweet shellfish meat.', category: 'food', stack: 10, icon: 'crab_cooked', food: { hunger: 28, thirst: 0, health: 8 } },
  raw_meat: { id: 'raw_meat', name: 'Raw Boar Meat', description: 'Needs a fire.', category: 'food', stack: 10, icon: 'meat', food: { hunger: 10, thirst: -4, health: -8 } },
  cooked_meat: { id: 'cooked_meat', name: 'Roast Boar', description: 'A feast.', category: 'food', stack: 10, icon: 'meat_cooked', food: { hunger: 50, thirst: -5, health: 20 } },
  water_flask: { id: 'water_flask', name: 'Empty Flask', description: 'Fill it at fresh water.', category: 'tool', stack: 1, icon: 'flask' },
  water_flask_full: { id: 'water_flask_full', name: 'Water Flask', description: 'Fresh water. Drink with LMB.', category: 'food', stack: 1, icon: 'flask_full', food: { hunger: 0, thirst: 45, health: 0 } },
  stone_axe: { id: 'stone_axe', name: 'Stone Axe', description: 'Chops trees and splits rocks.', category: 'tool', stack: 1, icon: 'axe', tool: { damage: 18, chop: 3, mine: 1, reach: 2.6, cooldown: 0.65 }, durability: 100 },
  spear: { id: 'spear', name: 'Spear', description: 'For fish, crabs and boars.', category: 'tool', stack: 1, icon: 'spear', tool: { damage: 34, chop: 0.5, mine: 0.5, reach: 3.2, cooldown: 0.8 }, durability: 80 },
  torch: { id: 'torch', name: 'Torch', description: 'Light in the dark. Keeps stalkers away.', category: 'tool', stack: 1, icon: 'torch', tool: { damage: 8, chop: 0, mine: 0, reach: 2.2, cooldown: 0.6 } },
  campfire: { id: 'campfire', name: 'Campfire', description: 'Cook food, rest, and set your respawn point.', category: 'placeable', stack: 3, icon: 'campfire' },
  shelter: { id: 'shelter', name: 'Lean-to Shelter', description: 'Sleep through the night.', category: 'placeable', stack: 1, icon: 'shelter' },
  rain_catcher: { id: 'rain_catcher', name: 'Rain Catcher', description: 'A leaf funnel over a bowl. Fills when it rains; drink or fill your flask.', category: 'placeable', stack: 1, icon: 'rain_catcher' },
  raft: { id: 'raft', name: 'Raft', description: 'Carries you across open water.', category: 'placeable', stack: 1, icon: 'raft' },
  sun_shard: { id: 'sun_shard', name: 'Sun Shard', description: 'Warm to the touch. It hums.', category: 'quest', stack: 3, icon: 'sun_shard' },
};

/**
 * Tool wear. A fresh tool shrugs off its first `graceStrikes` blows; after that
 * every strike costs `perStrike × hardness` durability, so splitting rock blunts
 * an axe several times faster than cutting grass.
 */
export const TOOL_WEAR = {
  graceStrikes: 16,
  perStrike: 1.25,
  /** Warn once when a tool drops below this fraction of its durability. */
  warnAt: 0.25,
} as const;

/** Wear multiplier per thing struck: soft stuff barely dulls an edge, rock chips it. */
export const HARDNESS = {
  plant: 0.35, flesh: 0.5, sand: 0.3, wetsand: 0.3, water: 0.2,
  grass: 0.5, dirt: 0.6, wood: 1, stone: 2.8, rock: 2.8, metal: 3,
} as const;

/** Durability left as 0..1 for a tool that wears, or null (no wear yet / never wears). */
export function wearLeft(s: { item: ItemId; durability?: number }): number | null {
  const max = ITEMS[s.item]?.durability;
  if (!max || s.durability === undefined) return null;
  return Math.max(0, Math.min(1, s.durability / max));
}

export interface Recipe {
  result: ItemId;
  count: number;
  cost: Partial<Record<ItemId, number>>;
  /** Needs to be near a campfire. */
  needsFire?: boolean;
}

export const RECIPES: Recipe[] = [
  { result: 'stone_axe', count: 1, cost: { wood: 2, stone: 2, fiber: 2 } },
  { result: 'torch', count: 1, cost: { wood: 1, fiber: 2 } },
  { result: 'campfire', count: 1, cost: { wood: 5, stone: 4 } },
  { result: 'spear', count: 1, cost: { wood: 3, flint: 1, fiber: 2 } },
  { result: 'water_flask', count: 1, cost: { palm_leaf: 2, fiber: 1 } },
  { result: 'shelter', count: 1, cost: { wood: 8, palm_leaf: 6, fiber: 4 } },
  { result: 'rain_catcher', count: 1, cost: { wood: 4, palm_leaf: 4, fiber: 3 } },
  { result: 'raft', count: 1, cost: { wood: 12, fiber: 8, palm_leaf: 4 } },
  { result: 'cooked_fish', count: 1, cost: { raw_fish: 1 }, needsFire: true },
  { result: 'cooked_crab', count: 1, cost: { raw_crab: 1 }, needsFire: true },
  { result: 'cooked_meat', count: 1, cost: { raw_meat: 1 }, needsFire: true },
];
