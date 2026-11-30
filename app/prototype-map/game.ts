// PROTOTYPE — throwaway. The REAL engine (server/game) in the browser resolves fleets, colonies, stars
// and combat. Building on planets follows the new growing-district rule (growth.ts) next to it: the
// engine's own surface slots stay empty, the rule's districts live in `planet.growth`.
// Two starts: a staged mid-game empire, or an empty homeworld in round 1.
import { InMemoryGameRepository } from '~~/server/game/inMemoryRepository'
import { initialState } from '~~/server/game/initialState'
import { submitTurn } from '~~/server/game/turn'
import { updateResourceDeltas } from '~~/server/game/resolve/resources'
import { updatePlanetsControlled } from '~~/server/game/resolve/queues'
import { TECH_DEFS } from '~~/shared/defs/research-tree'
import { DISTRICT_DEFS } from '~~/shared/defs/districts'
import { techBuffs, lockedDoctrineGroups } from '~~/shared/utils/techBuffs'
import { classifyTiles, frameOf, hash, tileFreq } from './layout'
import { hexSphere } from './hexsphere'
import { RULE, advance, bestField, buildFields, buildReason, canExtendType, emptyGrowth, extendReason, fieldModifier, fieldsOf, foundFields, foundReason, growthOf, legal, makeOrder, mirror, planetYield, planned, suggestExtension, surfaceTypes, taken } from './growth'
import type { FieldSlot, Growth, Order, Site } from './growth'
import type { BuildingId, GameSnapshot, Planet, PlayerId, PlayerSnapshot, ResourceNodeType, SolarSystemId, Unit, UnitId } from '~~/shared/types/game'
import type { DistrictType } from '~~/shared/types/districts'

export const ME = 'you'
const USERS = [ME, 'rival-a', 'rival-b', 'rival-c']
const TURN = 164
const NO_RESEARCH = new Set(['tech:galactic-network', 'tech:temporal-ascension-i', 'tech:temporal-ascension-ii'])

type Grown = Planet & { growth?: Growth }
const rng = (seed: number) => () => (seed = (seed * 16807 + 11) % 2147483647) / 2147483647

/** The rule's view of one planet. Pass another `growth` to look at a local draft. */
export function siteOf(s: GameSnapshot, p: Planet, growth = growthOf(p)): Site {
  const h = hexSphere(tileFreq(p))
  const owner = s.players.find(x => x.id === p.owner)
  const core = s.planets.some(x => x.owner === p.owner && growthOf(x).districts.some(d => d.type === 'research'))
  return { planet: p, tiles: h.n, nb: h.neighbors, tech: new Set(owner?.research.completedTechIds ?? []), core, growth }
}

/** Replace the 4/7/14 slots of a planet by one slot per hex of its globe (plus orbit). */
function openWholePlanet(p: Planet, k: number) {
  const f = frameOf(p, k)
  const tiles = classifyTiles(p, f.capDir)
  const r = rng(hash(p.id) + 5)
  const orbit = { small: 4, medium: 8, large: 10, huge: 10 }[p.size]
  const mk = (index: number, zone: 'surface' | 'orbital', extra: Partial<FieldSlot> = {}): FieldSlot => ({ index, zone, buildingId: null, buildingLevel: 0, isConstructing: false, constructionTimeLeft: 0, resourceNode: null, ...extra })
  const slots: FieldSlot[] = tiles.map((t, i) => mk(i, 'surface', { terrain: t.terrain, water: t.water, resourceNode: !t.water && r() < 0.08 ? 'ore' : null }))
  // Strategic deposits: few and fixed (1 / 2 / 3 by size).
  const strategic: ResourceNodeType | null = p.type === 'barren' ? 'exotic-matter' : p.type === 'gas-giant' ? 'antimatter' : null
  if (strategic) {
    const land = slots.filter(x => !x.water)
    for (let i = 0; i < { small: 1, medium: 2, large: 3, huge: 3 }[p.size]; i++) land[Math.floor(r() * land.length)]!.resourceNode = strategic
  }
  for (let i = 0; i < orbit; i++) slots.push(mk(tiles.length + i, 'orbital'))
  p.slots = slots
}

/** Let a planet grow by the rule until about `count` fields are developed (costs ignored). */
function develop(s: GameSnapshot, p: Planet, k: number, count: number, orbital: string[] = [], clusters = 1) {
  const f = frameOf(p, k)
  const h = hexSphere(tileFreq(p))
  const g = emptyGrowth()
  ;(p as Grown).growth = g
  const site = siteOf(s, p, g)
  site.core = true
  const r = rng(hash(p.id) + 91)
  const put = (o: Order) => {
    if (!legal(site, o)) return false
    g.orders.push({ ...o, left: 0, min: 0 })
    advance(site, 1)
    return true
  }
  // Deposits first: an extractor is the one thing that cannot stand elsewhere.
  for (const [node, id] of [['exotic-matter', 'bld:exotic-extractor'], ['antimatter', 'bld:antimatter-collector']] as const) {
    p.slots.slice(0, h.n).forEach((x) => {
      if (x.resourceNode === node) Object.assign(x, { buildingId: id, buildingLevel: 1 })
    })
  }
  const types = surfaceTypes(p).map(d => d.type)
  const cycle = (['research', 'energy', 'production', 'energy', 'matter', 'energy', 'matter', 'production'] as DistrictType[]).filter(x => types.includes(x))
  const centres = [f.capDir]
  for (let c = 1; c < clusters; c++) {
    const far = h.centers.map((d, i) => ({ d, i })).filter(x => !(p.slots[x.i] as FieldSlot).water && x.d.dot(f.capDir) < 0.2 - c * 0.3).sort((a, b) => b.d.dot(f.capDir) - a.d.dot(f.capDir))[0]
    if (far) centres.push(far.d)
  }
  let turn = 0, stuck = 0
  while (taken(site).size < count && stuck < 8) {
    const type = cycle[turn % cycle.length]!
    const hub = centres[turn % 5 === 4 ? centres.length - 1 : 0]!
    turn++
    const def = DISTRICT_DEFS[type]
    if (foundReason(site, def) !== '') {
      stuck++
      continue
    }
    const near = foundFields(site, type).filter(i => fieldModifier(site, i, type) >= 0.85 && (p.type === 'oceanic' || !(p.slots[i] as FieldSlot).water)).sort((a, b) => h.centers[b]!.dot(hub) - h.centers[a]!.dot(hub)).slice(0, 5)
    const at = near.length ? bestField(site, 'found', def.tree[0]!.id, near) : null
    if (at === null || !put(makeOrder(site, 'found', def.tree[0]!.id, [at]))) {
      stuck++
      continue
    }
    stuck = 0
    for (const n of def.tree.slice(1)) {
      const d = planned(site).find(x => x.id === at)!
      if (n.branchGroup && n === def.tree[1] && def.tree.length > 2 && r() < 0.45) continue
      if (buildReason(site, d, n) !== '') continue
      const field = bestField(site, 'build', n.id, buildFields(site, d), d.id)
      if (field !== null) put(makeOrder(site, 'build', n.id, [field], d.id))
    }
    if (canExtendType(type)) {
      for (let e = 0; e < (r() < 0.5 ? 3 : 2) && taken(site).size < count; e++) {
        const d = planned(site).find(x => x.id === at)!
        if (extendReason(site, d) === '') put(makeOrder(site, 'extend', def.tree[0]!.id, suggestExtension(site, d), d.id))
      }
    }
  }
  // The first free pentagon on land carries the space elevator of the homeworld.
  const full = taken(site)
  const pent = h.centers.map((d, i) => ({ i, d: d.dot(f.capDir) })).filter(x => h.corners[x.i]!.length === 5 && !(p.slots[x.i] as FieldSlot).water && !full.has(x.i)).sort((a, b) => b.d - a.d)[0]
  if (pent && p.isHomeworld) Object.assign(p.slots[pent.i]!, { buildingId: 'bld:landing-pad', buildingLevel: 1 })
  orbital.forEach((id, o) => {
    const x = p.slots[h.n + o]
    if (!x) return
    if (id === 'bld:orbital-dock') Object.assign(x, { districtType: 'shipyard', nodes: [id] })
    else if (id) Object.assign(x, { buildingId: id, buildingLevel: 1 })
  })
}

function showcase(s: GameSnapshot) {
  const [me, ra, rb, rc] = s.players as [typeof s.players[0], typeof s.players[0], typeof s.players[0], typeof s.players[0]]
  const order = (sys: string) => s.planets.filter(p => p.systemId === sys && p.kind !== 'star')
  for (const p of s.players) p.research.completedTechIds = TECH_DEFS.map(t => t.id).filter(id => !NO_RESEARCH.has(id)) as typeof me.research.completedTechIds
  me.research.ascensionTierReached = 'k2.0' as typeof me.research.ascensionTierReached
  for (const r of me.resources) {
    r.max = 60000
    r.current = ({ 'res:energy': 8420, 'res:material': 6130, 'res:rare': 940, 'res:exotic-matter': 260, 'res:antimatter': 145 } as Record<string, number>)[r.key] ?? r.current
  }
  const at = (sys: string, type: Planet['type']) => {
    const list = order(sys)
    const k = list.findIndex(p => p.type === type)
    return { p: list[k]!, k }
  }
  const settle = (who: typeof me, sys: string, type: Planet['type'], name: string | null, count: number, orbital: string[] = [], clusters = 1) => {
    const { p, k } = at(sys, type)
    p.owner = who.id
    if (name) p.name = name
    if (!who.planets.includes(p.id)) who.planets.push(p.id)
    develop(s, p, k, count, orbital, clusters)
    return p
  }
  const dock = 'bld:orbital-dock', post = 'bld:listening-post'
  const home = settle(me, 'sys:lyra', 'terrestrial', null, 50, [dock, '', post, '', post, '', post], 2)
  settle(me, 'sys:lyra', 'desert', 'Helion', 24, [dock, post])
  settle(me, 'sys:lyra', 'oceanic', 'Nerea', 24, ['', dock])
  settle(me, 'sys:lyra', 'gas-giant', 'Thalassor', 40, [post, '', dock])
  settle(me, 'sys:lyra', 'barren', 'Cinder', 18, [''])
  at('sys:lyra', 'ice-giant').p.name = 'Boreas'
  settle(me, 'sys:lyra-reach', 'terrestrial', 'Elara', 28, [dock])
  settle(me, 'sys:lyra-reach', 'ice-giant', 'Kryos', 18)
  settle(me, 'sys:lyra-reach', 'barren', 'Slag', 12)
  settle(me, 'sys:lyra-gate', 'desert', 'Vantage', 14, [dock, post])
  const NAMES: Record<string, Partial<Record<Planet['type'], string>>> = {
    'sys:lyra-reach': { 'oceanic': 'Maris', 'desert': 'Ochre', 'gas-giant': 'Colossus' },
    'sys:lyra-gate': { 'terrestrial': 'Threshold', 'oceanic': 'Pelagia', 'ice-giant': 'Rime', 'gas-giant': 'Warden', 'barren': 'Ash' }
  }
  for (const [sys, m] of Object.entries(NAMES)) for (const [type, name] of Object.entries(m)) at(sys, type as Planet['type']).p.name = name
  for (const [i, r] of [ra, rb, rc].entries()) {
    const hw = s.planets.find(p => p.isHomeworld && p.owner === r.id)!
    settle(r, hw.systemId, 'terrestrial', null, 40, [dock, post, '', post], 2)
    settle(r, hw.systemId, 'desert', ['Korr', 'Saba', 'Tarn'][i]!, 10, [dock])
    settle(r, hw.systemId, 'gas-giant', ['Goliath', 'Titan', 'Behemoth'][i]!, 12)
  }
  settle(rb, 'sys:frontier', 'desert', null, 8, [dock])

  // Stars: Dyson sphere at home (stage 3 of 5), Matrioshka brain next door.
  const star = (sys: string) => s.planets.find(p => p.systemId === sys && p.kind === 'star')!
  const mega = (p: Planet, i: number, id: string, level: number) => Object.assign(p.slots[i]!, { buildingId: id, buildingLevel: level, isConstructing: false })
  for (const [sys, name] of [['sys:lyra', 'Lyra'], ['sys:lyra-reach', 'Reach']] as const) {
    const st = star(sys)
    st.owner = me.id
    st.name = name
    me.planets.push(st.id)
  }
  mega(star('sys:lyra'), 0, 'bld:dyson-sphere', 3)
  mega(star('sys:lyra'), 1, 'bld:orbital-shipyard-mega', 1)
  mega(star('sys:lyra'), 2, 'bld:star-fortress', 1)
  mega(star('sys:lyra-reach'), 0, 'bld:matrioshka-brain', 3)
  const rs = star('sys:vega')
  rs.owner = ra.id
  mega(rs, 0, 'bld:dyson-sphere', 1)

  // Fleets (real units, real lanes).
  let n = 0
  const unit = (owner: PlayerId, def: string, location: string, to?: string) => {
    const type: Unit['type'] = def === 'unit:colony-ship' ? 'colonizer' : def === 'unit:star-constructor' ? 'star-constructor' : def === 'unit:probe' ? 'probe' : 'battleship'
    const strength = ({ 'unit:frigate': 4, 'unit:dreadnought': 12, 'unit:planet-cracker': 20 } as Record<string, number>)[def] ?? 1
    s.fleets.push({ id: `unit:show-${n++}` as UnitId, defId: def as UnitId, type, name: def, status: to ? 'en-route' : 'idle', location: location as SolarSystemId, destination: to as SolarSystemId | undefined, eta: to ? 2 : undefined, strength, ownerId: owner })
  }
  const many = (owner: PlayerId, list: Array<[string, number]>, loc: string, to?: string) => list.forEach(([d, c]) => {
    for (let i = 0; i < c; i++) unit(owner, d, loc, to)
  })
  many(me.id, [['unit:dreadnought', 3], ['unit:frigate', 8], ['unit:planet-cracker', 1]], home.id)
  many(me.id, [['unit:star-constructor', 3]], star('sys:lyra').id)
  many(me.id, [['unit:colony-ship', 1], ['unit:frigate', 2]], at('sys:lyra', 'ice-giant').p.id)
  many(me.id, [['unit:dreadnought', 1], ['unit:frigate', 4]], 'sys:lyra-reach', 'sys:frontier')
  many(me.id, [['unit:star-constructor', 1], ['unit:probe', 2]], 'sys:lyra-reach', 'sys:lyra-gate')
  many(me.id, [['unit:frigate', 3]], at('sys:lyra-gate', 'desert').p.id)
  many(ra.id, [['unit:dreadnought', 2], ['unit:frigate', 5]], s.planets.find(p => p.isHomeworld && p.owner === ra.id)!.id)
  many(ra.id, [['unit:frigate', 4]], 'sys:vega-gate', 'sys:frontier')
  many(rb.id, [['unit:frigate', 6], ['unit:dreadnought', 1]], at('sys:frontier', 'desert').p.id)
  many(rc.id, [['unit:frigate', 3], ['unit:colony-ship', 1]], 'sys:orion-reach', 'sys:orion-gate')
  for (const f of s.fleets) s.players.find(p => p.id === f.ownerId)!.fleets.push(f.id)

  // Work in progress at home: one extension and one new district.
  const site = siteOf(s, home)
  const g = site.growth
  const open = g.districts.filter(d => canExtendType(d.type) && extendReason(site, d) === '')
  if (open[0]) {
    const o = makeOrder(site, 'extend', DISTRICT_DEFS[open[0].type].tree[0]!.id, suggestExtension(site, open[0]), open[0].id)
    g.orders.push({ ...o, paid: true, left: Math.round(o.total * 0.45), min: 2 })
  }
  const spot = bestField(site, 'found', 'bld:solar-array' as BuildingId, foundFields(site, 'energy'))
  if (spot !== null) g.orders.push({ ...makeOrder(site, 'found', 'bld:solar-array' as BuildingId, [spot]), paid: true })
}

export interface LocalGame {
  snapshot: GameSnapshot
  /** Local drafts: the whole order list of every planet that was touched. */
  endTurn: (drafts: Record<string, Order[]>) => Promise<GameSnapshot>
  fresh: boolean
}

const own = (s: GameSnapshot, me: PlayerSnapshot) => s.planets.filter(p => p.owner === me.id && p.kind !== 'star') as Grown[]
/** What a player's planets yield per round under the rule, tech buffs included. */
export function income(s: GameSnapshot, me: PlayerSnapshot) {
  const t = { energy: 0, minerals: 0, research: 0 }
  for (const p of own(s, me)) {
    const site = siteOf(s, p)
    const y = planetYield(site, site.growth.districts)
    t.energy += y.energy
    t.minerals += y.minerals
    t.research += y.research
  }
  const m = techBuffs(me.research.completedTechIds).resourceMult
  return { energy: Math.round(t.energy * m.energy), minerals: Math.round(t.minerals * m.minerals), research: Math.round(t.research * m.research) }
}
const KEY = { energy: 'res:energy', minerals: 'res:material' } as const
function addDeltas(s: GameSnapshot) {
  for (const p of s.players) {
    const inc = income(s, p)
    for (const k of ['energy', 'minerals'] as const) {
      const r = p.resources.find(x => x.key === KEY[k])
      if (r) r.delta += inc[k]
    }
  }
}

/** The next tech in tree order that is open (the prototype has no research screen). */
export function nextTech(me: PlayerSnapshot) {
  const done = new Set<string>(me.research.completedTechIds)
  const locked = lockedDoctrineGroups(TECH_DEFS, done)
  return TECH_DEFS.find(t => !done.has(t.id) && !NO_RESEARCH.has(t.id) && !(t.doctrineGroup && locked.has(t.doctrineGroup)) && t.prerequisites.every(x => done.has(x))) ?? null
}

export async function createLocalGame(fresh = false): Promise<LocalGame> {
  const repo = new InMemoryGameRepository()
  const gameId = await repo.createGame(ME)
  const first = fresh ? 1 : TURN
  await repo.addGamePlayers(gameId, USERS.map((userId, i) => ({ userId, color: String(i) })))
  const start = initialState(USERS, first)
  for (const sys of start.systems) start.planets.filter(p => p.systemId === sys.id && p.kind !== 'star').forEach((p, k) => openWholePlanet(p, k))
  if (!fresh) showcase(start)
  updatePlanetsControlled(start)
  updateResourceDeltas(start)
  addDeltas(start)
  await repo.insertGameState(gameId, first, start)
  await repo.updateGameTurn(gameId, first)
  let turn = first
  // Reference into the repository: the rule works on it before and after the engine resolves.
  const state = async () => (await repo.getGameState(gameId, turn))!
  const game: LocalGame = {
    fresh,
    snapshot: structuredClone(start),
    async endTurn(drafts) {
      const now = await state()
      const me = now.players[0]!
      const work = structuredClone(now)
      const payer = work.players[0]!
      // 1. Take over the drafts: paid orders keep their progress, new ones must be legal and affordable.
      for (const [id, orders] of Object.entries(drafts)) {
        const p = work.planets.find(x => x.id === id) as Grown | undefined
        if (!p || p.owner !== me.id) continue
        const old = growthOf(p)
        const g: Growth = { ...old, orders: [] }
        p.growth = g
        const site = siteOf(work, p, g)
        for (const o of orders) {
          const known = old.orders.find(x => x.uid === o.uid)
          if (known) {
            g.orders.push(known)
            continue
          }
          if (!legal(site, o)) throw new Error('Ein Auftrag ist dort nicht erlaubt')
          const paid = { ...makeOrder(site, o.kind, o.node, o.fields, o.district), uid: o.uid, paid: true }
          for (const [key, amount] of [['res:energy', paid.cost.energy], ['res:material', paid.cost.matter], ['res:rare', paid.cost.rare]] as const) {
            const r = payer.resources.find(x => x.key === key)!
            if (r.current < amount) throw new Error('Nicht genug Rohstoffe')
            r.current -= amount
          }
          g.orders.push(paid)
        }
      }
      Object.assign(now, work)
      // 2. The real engine: fleets, colonies, stars, combat, star income.
      for (const user of USERS.slice(1)) await submitTurn(repo, user, gameId, turn, { commands: [] })
      await submitTurn(repo, ME, gameId, turn, { commands: [] })
      turn += 1
      // 3. The rule: income, then every planet works on its front order.
      const next = await state()
      for (const player of next.players) {
        const inc = income(next, player)
        for (const k of ['energy', 'minerals'] as const) {
          const r = player.resources.find(x => x.key === KEY[k])
          if (r) r.current = Math.min(r.max, r.current + inc[k])
        }
        const mult = techBuffs(player.research.completedTechIds).resourceMult.production
        for (const p of own(next, player)) {
          p.growth ??= emptyGrowth()
          advance(siteOf(next, p, p.growth), mult)
        }
        if (fresh && player.id === me.id) study(player, inc.research)
      }
      updateResourceDeltas(next)
      addDeltas(next)
      game.snapshot = structuredClone(next)
      return game.snapshot
    }
  }
  function study(player: PlayerSnapshot, points: number) {
    let pool = (player.research.progressMemory['prototype'] ?? 0) + points
    for (let t = nextTech(player); t && pool >= (t.researchPoints ?? 0); t = nextTech(player)) {
      pool -= t.researchPoints ?? 0
      player.research.completedTechIds.push(t.id as typeof player.research.completedTechIds[0])
    }
    player.research.progressMemory['prototype'] = pool
  }
  return game
}

/** What the map should show: real state plus local drafts, every field filled in. */
export function display(s: GameSnapshot, drafts: Record<string, Order[]>): GameSnapshot {
  return { ...s, planets: s.planets.map(p => p.kind === 'star' ? p : mirror(p, { ...growthOf(p), orders: drafts[p.id] ?? growthOf(p).orders })) }
}

export { RULE, fieldsOf }
export type { GameSnapshot, Planet }
