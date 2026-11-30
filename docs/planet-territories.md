# Whole-planet building — growing districts (design spec)

Status: **draft 2** (2026-11-24), after David's review of draft 1. Playable
in the prototype (`app/prototype-map/growth.ts`), not in the real game; the numbers come
from a simplified simulation (§8).

Draft 1 gave every district a fixed ring of 7 fields. David's changes: districts **grow**
field by field, you **place buildings yourself**, giants stay big, the sea opens through a
tech, no reach limit, **more neighbour bonuses**.

## 1. The rule in one paragraph

A planet's surface is a globe of hex fields. Founding a **district** puts its first building
on one free field. Every further building goes on a free field next to the district, which
**you pick**. Once the first building stands you can also build **extensions**: 3 fields you
pick, worth a share of the first building. Districts never overlap, so they compete for
space and their shape decides which neighbours they touch.

## 2. Fields and sizes

| World | Fields | Centres 3 apart (typical – best) | Surface slots today |
|---|---|---|---|
| Small | 42 | 4 – 6 | 4 |
| Medium | 92 | 9 – 12 | 7 |
| Medium terrestrial, land only (51–76) | 92 | 7 – 11 | 7 |
| Large / ice giant | 162 | 16 – 19 | 7 (ice giant) |
| Gas giant | 252 | 24 – 29 | 14 |

- Ice giants keep 162 and gas giants 252 fields. A gas giant is never filled in a normal
  game (44 of 252 in the simulation); size is visible, not a chore.
- Size is independent of type: terrestrial small to large, oceanic medium or large, desert
  and barren small or medium. Homeworlds are always medium.
- **Sea:** buildable on oceanic worlds from the start (fifth terrain `ocean`: energy ×1.1,
  matter ×0.7, production ×0.85). `tech:planetwide-infrastructure` (k1.0) opens the sea on
  **all** worlds. Until then water on other worlds is closed.
- Every hex globe has exactly 12 pentagons. First version: no special rule. Later: the only
  sites for planetary wonders.
- Orbital slots stay (3 / 5 / 5). One shipyard per planet.

## 3. Founding, buildings, extensions

**Found** on any free, allowed field, anywhere on the planet, if
1. it is at least 3 steps from every other district's first field (room to grow), and
2. at least 2 neighbouring fields are free and usable (no dead ends).

**Types.** Several districts of one type are fine, with one exception: **one Rechenzentrum
per planet** (and one shipyard). It cannot be extended. Its output grows
through the energy districts it touches and through the research buildings planned in
`tech-tree-phase2.md` §8 (today it has only the base building).

**Buildings** are the existing district nodes. You choose the field; the globe shows which
free neighbours give what. If there is no free neighbour, a building may replace one of the
district's extension fields.

**Extensions** (repeatable, from the first building on; not Rechenzentrum, shipyard):
- 3 fields you pick, connected to the district (the game suggests the best three; you can
  change each one). Each field yields **25 % of the first building**, × its own terrain.

**Costs**
- Founding: the first building's cost and production cost, as today. Extension: **75 %** of
  that cost, 3 rounds of production.
- Both × **(1 + 0.06 × fields already developed on this planet)**.
- Buildings cost what they cost today.
- **Minimum time:** founding and buildings at least 2 rounds, extensions at least 3, however
  high the production. The mandatory first Rechenzentrum keeps its 1 round.

**Yield** = sum over fields (building × terrain, or 25 % × terrain) × planet-type weight ×
(1 + neighbour bonuses). Ore under a matter field doubles that field.

## 4. Neighbour bonuses

Two districts touch when any of their fields are adjacent.

| Bonus | Per | Max |
|---|---|---|
| Same type touching | +10 % | +30 % |
| Rechenzentrum touching energy | +25 % | +100 % |
| Production touching matter | +15 % | +45 % |
| Matter touching energy | +10 % | +30 % |
| Matter bordering mountains (per border) | +4 % | +20 % |
| Energy bordering volcanoes (per border) | +4 % | +20 % |
| Rechenzentrum or production bordering the sea (per border) | +4 % | +20 % |

The sea bonus does not apply on oceanic worlds; built-over water still counts as sea. The Rechenzentrum is the hub: ring
it with energy districts to double its research.

## 5. Why these two brakes

| Variant | Builds per game | Builds per round (peak) | Tech tree finished |
|---|---|---|---|
| Today (one district per type) | 37 | 0.5 | round 102 |
| Every field free | 340–369 | 4.0 | round 29 |
| Growing, 1-field extensions, several Rechenzentren | 266–369 | 4.3 | round 41–61 |
| Growing, 3-field extensions, spacing, size cost, several Rechenzentren | 118–234 | 3.1 | round 42–91 |
| **This spec** | **165** | **1.9** | **round 105** |

Planets only, six of them, no ships or orbital builds; ranges cover all tuning steps and the
three bot preferences. In the chosen variant the three preferences play identically.

- **One Rechenzentrum per planet** holds the tempo. Without it the tree is done in round
  42–91, and 42–58 once a player favours research, because research is paid once and needs
  nothing to run.
- **Minimum build times + 3 fields per extension** hold the clicks. 1-field extensions need
  about as many builds (174) but leave the homeworld 41 of 92 fields full instead of 89.

## 6. Keeping clicks low

- Queue limit stays 6, only the front item advances; with 2–3 round items one visit covers
  about 12–18 rounds.
- Suggestions everywhere: best founding field, best building field, best three extension
  fields, each with its real yield. One click accepts.
- Governor (later, `tech:ai-governor-systems`, k1.5): set a focus per planet.

## 7. Deposits, fairness, conquest

- **Deposits** (exotic, antimatter, rare): 1 / 2 / 3 per small / medium / large world, seen
  after the survey tech. An extractor is a single-field structure on the deposit. A field
  inside a district then counts 0 for it.
- **Fairness:** with free noise the four homeworlds get 54, 58, 62 and 64 land fields. The
  generator must pick seeds with equal budgets: land ±2, terrain mix ±2, possible districts
  ±1. Planet sizes are rolled once and mirrored across home galaxies.
- A captured planet keeps its districts, as today.

## 8. How the numbers were made, and what they miss

Own model on the prototype's real worlds, field by field with terrain, adjacency and the real
district and tech defs; 120 rounds, one planet from round 1 and five more at rounds 25–65
(assumed); real starting stock and storage cap; greedy bot. The map used is one home system.

Not modelled: ships, orbital builds, deposits, ascension gates, opponents, the two-free-
neighbours rule, replacing extension fields. A bot takes every affordable build at once, so a
person will likely place fewer.

Two balance issues to expect: late energy reaches ~3,500 per round (today ~630) against a
storage cap of 2,000, so **energy needs sinks or a larger cap**; and the extension values
(25 %, 75 %, 6 %) are one tuned point, not a final balance.

The same 120 rounds played with the prototype's real rule module: 166–167 builds, 2.0 per
round at the peak, tree done in round 105–108, no rule violation in any round.

Settled while making it playable:
- Fewer than 3 free fields: an extension may cover 1 or 2, cost and work in proportion.
- Neighbour bonuses scale a district's main resource only (the Rechenzentrum's +20
  production is untouched).
- Extractors only on free fields; a deposit inside a district is not supported yet.
- Nothing limits how far one district extends (a 32-field Fabrikkomplex came up in a
  random test). Open: cap the extensions per district, or let the yield per field fall.

## 9. Engine changes

**Terrain becomes server truth.** `classifyTiles` (prototype, uses three.js) moves to
`shared/` without three.js; the server generates and stores the result.

**Store districts, not fields.** One slot object per field would grow a snapshot from 168 KB
to about 1.45 MB, and one is written every turn. Terrain as one character per field plus a
district list gives 98 KB at the start, 146 KB with 24 owned worlds of 9 districts, 226 KB
with 48 worlds of 12 (measured).

```ts
interface District {
  type: DistrictType
  buildings: Array<{ id: BuildingId, field: number }>
  extensions: number[][]        // three fields each
  construction?: { fields: number[], id: BuildingId, left: number, roundsLeft: number }
}
interface Planet {
  fieldFreq: 2 | 3 | 4 | 5      // 42 / 92 / 162 / 252 fields
  terrainCode: string           // one char per field
  deposits: Array<{ field: number, type: ResourceNodeType }>
  districts: District[]
  // orbital and star slots unchanged
}
```

A queue item now names its district and its field(s), not one slot index, so
`reconcileProductionQueue` has to match builds by district + fields.

| Area | Files |
|---|---|
| Globe geometry, contacts, legality (new, pure) | `shared/utils/hexGlobe.ts`, `shared/utils/districtMap.ts` |
| Types, slot creation | `shared/types/game.ts`, `shared/types/planetSlots.ts`, `shared/types/districts.ts`, `shared/types/turn.ts` |
| Yield, neighbours | `shared/utils/synergies.ts`, `shared/utils/economy.ts` |
| Catalog, costs, minimum time | `shared/utils/districts.ts`, `shared/utils/productionQueue.ts` |
| Validation | `shared/validation/turnPlan.ts` |
| Apply, complete | `server/game/resolve/applyPlan.ts`, `server/game/resolve/queues.ts` |
| Generation, fairness | `server/game/initialState.ts` |
| Fog of war (hide `districts`) | `server/game/redactSnapshot.ts` |
| UI | planet view; the 3D globe replaces `PlanetSlotView` |

Running games are not migrated.

## 10. Existing problems this touches

1. **Rare, exotic matter and antimatter cannot be produced in the real UI.** The planet
   view offers districts only and the three resource districts are empty stubs, while every
   star megastructure and the dreadnought need them. (Checked: with every tech done the
   catalog offers energy, matter, research, production, shipyard. Not played.)
2. The resource tooltip ignores terrain and the uplink (volcanic solar array: pays 28,
   shows 20).
3. The power-grid bonus only works for old-style buildings, not districts; §4 replaces it.
4. "One district per type" exists only in the client; the server accepts more.

## 11. Order of work

1. Play it in the prototype: found, place, extend, bonus preview. Tune §3–§4 there.
2. Pure shared code + unit tests (geometry, legality, yield, contacts).
3. Engine: types, fair generation, validation, resolve; integration tests.
4. Extractors and deposits (closes 10.1).
5. Client: the 3D planet view in the real game.
6. Governor, planetary wonders on pentagons.
