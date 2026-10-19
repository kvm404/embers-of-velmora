# Embers of Velmora: Storyboard

Builds on the lore already in `Quests.ts` (Keepers, Sun-Stone broken in three, the fleet that sailed the
Sunward Way, the wave, "a road runs both ways"). Nothing there is thrown away; this answers the five
questions the player is left with and reframes the existing text as clues.

## The five questions

| Question | Answer (revealed gradually) |
|---|---|
| **Why was I on the island?** | You were navigator of the survey brig *Marrow Lark*. Your mother's page and the compass you carry led you here. Ships have vanished around this reef for 200 years, always on nights when a faint light flickers on the horizon. |
| **Why did I come?** | Your mother Marit was navigator of the *Sable Heron* before you; you serve on the *Marrow Lark*. She sailed to find where "the fleet of sunrise-red sails" went, and never returned. Her brass compass points at nothing north: it points at the Beacon. You asked to chart the Silent Reach so you could follow it. |
| **Where do I go?** | Beach → Reef Stone → Old Stones → three Shards (Temple of Roots, Waterfall Cave, Lighthouse Rock) → Volcano Beacon → the choice → *Another Route* (under the mountain / over the water). |
| **What are the ancient writings?** | The Keepers' own testimony, written in three voices: priests (devotion), sailors (grief), and a last Keeper (confession). Read in order they flip from "a gift" to "a trap" to "a promise". |
| **Why are the animals strange?** | The Keepers bred them. Shard-light changed the beasts around the temple into *Sunbound* guardians. With the Beacon cold and the Keepers gone, they have run wild, still obeying old rules: they fear fire (the Keepers' torch), and they remember wrongs. |

## The secret under all of it

The Sun-Stone did not fall from the sky for the Velmorans. They **called it**. The Beacon is not a rescue
fire, it is a **door-knocker**: it lights a road across the dark sea, and what answers *chooses who it takes*.
The fleet sailed that road west to follow the sun to its source. The great wave was the price of taking
the stone. The last Keeper broke the stone in three so nothing could answer the call again, then waited
for someone worthy to decide whether it should.

So the ship that comes when you light the Beacon is **real**, and **kind**, and **not from your world's
shipping lanes**. Its lanterns are the Velmoran red. Whether that is rescue or a one-way ticket is the
final choice. Your mother's compass is the proof she took it.

## Acts

### Act 1: Washed Ashore (tutorial, the hook)
- **Open (existing):** "The storm is gone. / So is the ship." Add a third beat: the compass needle,
  spinning in the wreckage, settles pointing at the mountain.
- **Shipwreck beach.** The *Marrow Lark*'s stern, a supply crate. Inside, with the tools, your **mother's
  logbook page** (journal entry 1, see below). First reason to move: the needle.
- **The Reef Stone** (existing text) is the first writing. Tone: welcoming, almost a lullaby.
  The player should *like* it. That is the point.
- **Night 1:** Stalkers at the edge of firelight. They do not rush the fire; they watch, and retreat in
  a pattern like a patrol. Journal: "They are not hunting. They are *guarding*."

### Act 2: The Old Stones
- Ruins (existing tablet). Add **two extra fragments** nearby (see Writings) so the player starts
  noticing the voices differ.
- First hint the animals are made: carved boar and hound reliefs wearing priest collars.
- Mid-act beat: a **boar with a faintly glowing collar scar**. Killing it drops "Warm Tusk" (flavour item,
  hums near shards, doubles as a shard compass).

### Act 3: Three Shards (the middle, one beat each)
Each location answers one question and breaks one assumption:

| Shard | Place | Reveals | Assumption broken |
|---|---|---|---|
| Temple of Roots | jungle | the Keepers raised animals as guardians; the humming is the stone *calling* | the island is just abandoned |
| Waterfall Cave | behind the falls | the fleet's departure, and a **sailor's carved name list**; one name is your mother's family name | the fleet was lost at sea |
| Lighthouse Rock | sea-rock (raft) | the wave was the price; the Keepers broke the stone in three on purpose | the wave was a disaster, not a consequence |

On collecting the third shard the player hears the **humming stop** and every Stalker in earshot
**kneels** while the player holds a torch. Tone shift: the island is no longer hunting you, it is
*waiting for a decision*.

### Act 4: The Beacon
- Climb the volcano. The **Keepers' Watch** inscription (existing) is read at the rim.
- New last tablet at the basin: the **Last Keeper's Confession** (below).
- Ignition cinematic (existing). The ship arrives with **red lanterns**. The player realises these are
  Velmoran sails: the fleet, or what it became.

### Act 5: The Choice (existing mechanics, new weight)
- **Board:** the ship's deck holds figures the player cannot quite see. Fade to the existing win screen,
  with a new epilogue line: the compass needle finally points *at the ship*, then stops moving. A
  hint that your mother is aboard, and that the world you leave will not be the one you remember.
- **Stay:** the ship turns away (existing "The Ship Turns Away" text). Stalkers do not retreat from you
  any more; they **follow at a distance as an honour guard**. Opens *Another Route*.

### Act 6 (post-"stay", open-ended): Another Route
Two roads, as the Keepers wrote. Each is a hook for a future chapter; for now one line in the journal each.
- **Under the mountain:** the Forge of Ember where the stone was first called. Heat, lava tubes, the
  Sunbound's birthplace. Answer: *what the ship really is*.
- **Over the water:** the Sunward Way, the fleet's course west. Needs a sea-worthy boat. Answer:
  *where your mother went*.

## The Writings (full new text, matching the existing voice)

Existing: Reef Stone, Old Stones, Temple of Roots, three shard memories, Keepers' Watch, Ship Turns Away.
New items below are short, one per place, so reading stays a reward and not a chore.

| ID | Where | Voice | Text |
|---|---|---|---|
| `reef_2` | wreck debris, 2nd stone | Priest | "Three hundred sunrises we fed the light, and it fed us. Whoever you are, you walked out of the sea alone. That means the island has already chosen you. It is not a kindness." |
| `ruins_2` | ruins, collapsed arch | Sailor | "My sister wears the Keeper's red. She says the stone is a gift. I say a gift you cannot put down is a leash. I sail with the fleet at dawn. If the Beacon is lit and I am not home, do not answer it." |
| `ruins_3` | ruins, relief wall | Priest | "The beasts at the temple do not hunt for hunger. We taught them one law: *the fire is the Keeper's. Obey the fire. Remember the wrong.* They forget nothing, which was the point." |
| `cave_2` | waterfall cave, name wall | Sailor | 31 names carved in a spiral, the last one half-finished. One reads like the player's family name. "Come back. Light the fire. We will find you." |
| `lighthouse_2` | lighthouse floor | Last Keeper | "I broke the stone and I am ashamed, and I would break it again. Not all roads that open should stay open. But I cannot judge a road I will never walk. Let it be judged by whoever comes to light it." |
| `beacon_2` | beacon basin | Last Keeper | **The Confession.** "To whoever stands here with the three in their hands: the fleet is not dead and it is not lost. It is *kept*. Each ship that sails the light is taken whole, with its people, to the place the stone came from. They are alive. They cannot come back. The ship you see tonight is theirs, sent to ask the same question we were asked: *will you come?* I cannot tell you whether it is mercy. I only know that no one has ever been made to go." |

## Journal (`J`): entries that unlock in order

1. **Day 1.** "The compass doesn't point north. It points at the mountain, and it's warm." (after crate)
2. **First night.** "They're not hunting me. They're guarding something." (first Stalker retreat)
3. **Old Stones.** "Mother, you were right about the fleet. You were wrong about it being lost." (ruins tablet)
4. **First shard.** "The stone remembers. It is not cruel. It is *patient*, and I am not sure which is worse."
5. **Third shard.** "The humming has stopped. It has stopped because it is listening."
6. **At the Beacon.** "If I light this, I am asking the door to open. I should be sure I want it open."
7. **Stay.** "I did not go. Not yet. Mother, I will find you the long way."
8. **Board.** (becomes the epilogue line on the win screen)

## Tie-ins for the survival rules you listed (design hooks only, not built yet)

- **Pack revenge for bullying animals.** The Keepers' law is *remember the wrong*. Track a per-species grudge
  counter; past a threshold the "mega boar" spawns and a wolf pack hunts the player. Death line:
  *"The island remembers."*
- **Alcohol.** Keepers' **Ember Wine**: fermented sun-fruit used in rites for visions. A little: calm and
  glimpses of the past (flash text of an old inscription). Too much: poisoning and death. Death lines:
  *"All that lives, and yet you chose to die unsober."* / *"At least you died happy. Alone."*
- **Wild berries (9/10 poison)** and **undercooked meat (no nutrition)** work as the island testing
  whether you have "earned" it, in the Keepers' terms. Journal hint after first poisoning:
  "The old ones boiled and cooked everything. Perhaps that was not only habit."

## Delivery plan (smallest to largest)

1. **Journal + new text strings** (data only; reuse `LORE` plus `seen` flags in `Quests.ts`).
2. **New tablets** at the places in the table: reuse `tabletModel`, positions from `anchors`.
3. **Compass item** in the HUD pointing at the next objective (needle-warm effect near shards).
4. **Stalker honour-guard** after "stay"; kneel when torch held after shard 3.
5. **Ship cinematic**: red lanterns, extra epilogue line.
6. **Chapter 2 gates** (`another_route`): two locked paths, journal hook only.

## Open questions for you

- Is the player a fixed character ("navigator, mother's daughter/son") or should the text stay neutral?
  The doc above is neutral on gender; the mother/family hook is the personal stake.
- Tone: this is **melancholy and uncanny**. If you want it darker (the ship is a trap) or lighter
  (it really is just rescue), only the Confession and the epilogue lines change.
