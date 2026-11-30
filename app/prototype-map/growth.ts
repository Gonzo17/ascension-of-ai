// PROTOTYPE — throwaway. The growing-district rule (docs/planet-territories.md, draft 2) as pure
// functions: where you may found, build and extend, what it costs, what it yields, how it advances.
// Nothing here knows about Three.js, Vue or the server, so it can be played by a script too.
import { BASE_PLANET_PRODUCTION, getBuildingDef } from '~~/shared/defs/production'
import { DISTRICT_DEFS, districtsForPlanetType, findDistrictNode } from '~~/shared/defs/districts'
import { terrainModifier } from '~~/shared/defs/terrain'
import type { BuildingId, Planet, PlanetSlotData } from '~~/shared/types/game'
import type { DistrictDef, DistrictNodeDef, DistrictType } from '~~/shared/types/districts'

// ── The tunable numbers of the rule ──
export const RULE = {
  spacing: 3,
  freeAround: 2,
  extensionFields: 3,
  extensionYield: 0.25,
  extensionCost: 0.75,
  extensionRounds: 3,
  perField: 0.06,
  minRounds: { found: 2, build: 2, extend: 3, single: 2, orbit: 2 } as Record<Kind, number>,
  queue: 6,
  seaTech: 'tech:planetwide-infrastructure'
}
const OCEAN: Partial<Record<DistrictType, number>> = { energy: 1.1, matter: 0.7, production: 0.85 }
/** Types that may stand only once per planet and never get extensions. */
const SINGLE_TYPES = new Set<DistrictType>(['research', 'shipyard'])
export const EXTRACTORS = [
  { id: 'bld:exotic-extractor' as BuildingId, node: 'exotic-matter' },
  { id: 'bld:antimatter-collector' as BuildingId, node: 'antimatter' }
]

export type Kind = 'found' | 'build' | 'extend' | 'single' | 'orbit'
export interface Amounts { energy: number, minerals: number, research: number, production: number }
export interface Cost { energy: number, matter: number, rare: number }
/** A building (one field) or an extension (`node` null, up to three fields). */
export interface Part { node: BuildingId | null, fields: number[] }
/** `id` is the field it was founded on. */
export interface District { id: number, type: DistrictType, parts: Part[] }
export interface Order { uid: number, kind: Kind, type: DistrictType | null, node: BuildingId, district: number, fields: number[], cost: Cost, total: number, left: number, min: number, paid: boolean }
export interface Growth { districts: District[], orders: Order[], carry: number }
export type FieldSlot = PlanetSlotData & { water?: boolean, ext?: boolean, dist?: number, progress?: number }
export interface Site {
  planet: Planet
  tiles: number
  nb: number[][]
  tech: Set<string>
  /** Some planet of this player already has a Rechenzentrum. */
  core: boolean
  growth: Growth
}
export interface Bonus { key: 'same' | 'uplink' | 'feed' | 'smelter' | 'ridge' | 'geo' | 'coast', count: number, amount: number }
export interface Yield { amounts: Amounts, bonuses: Bonus[], bonus: number }

const zero = (): Amounts => ({ energy: 0, minerals: 0, research: 0, production: 0 })
const slotOf = (s: Site, i: number) => s.planet.slots[i] as FieldSlot
export const emptyGrowth = (): Growth => ({ districts: [], orders: [], carry: 0 })
export const growthOf = (p: Planet): Growth => (p as Planet & { growth?: Growth }).growth ?? emptyGrowth()

// ── Fields ──
export const isSea = (s: Site, i: number) => Boolean(slotOf(s, i).water)
export const seaOpen = (s: Site) => s.planet.type === 'oceanic' || s.tech.has(RULE.seaTech)
export const usable = (s: Site, i: number) => !isSea(s, i) || seaOpen(s)
export function fieldModifier(s: Site, i: number, type: DistrictType) {
  return isSea(s, i) ? OCEAN[type] ?? 1 : terrainModifier(slotOf(s, i).terrain, type)
}

/** The planet's districts once every order is done. */
export function planned(s: Site): District[] {
  const out = s.growth.districts.map(d => ({ ...d, parts: d.parts.map(p => ({ ...p, fields: [...p.fields] })) }))
  for (const o of s.growth.orders) applyOrder(out, o)
  return out
}
function applyOrder(list: District[], o: Order) {
  if (o.kind === 'found') list.push({ id: o.district, type: o.type!, parts: [{ node: o.node, fields: [...o.fields] }] })
  if (o.kind !== 'build' && o.kind !== 'extend') return
  const d = list.find(x => x.id === o.district)
  if (!d) return
  // A building may take over one of the district's own extension fields.
  for (const p of d.parts) if (p.node === null) p.fields = p.fields.filter(f => !o.fields.includes(f))
  d.parts = d.parts.filter(p => p.fields.length)
  d.parts.push({ node: o.kind === 'extend' ? null : o.node, fields: [...o.fields] })
}
export const fieldsOf = (d: District) => d.parts.flatMap(p => p.fields)
export const districtAt = (list: District[], field: number) => list.find(d => d.parts.some(p => p.fields.includes(field)))

/** Surface fields taken by districts, orders or stand-alone structures. */
export function taken(s: Site, list = planned(s)): Set<number> {
  const out = new Set(list.flatMap(fieldsOf))
  for (const o of s.growth.orders) if (o.kind === 'single') out.add(o.fields[0]!)
  for (let i = 0; i < s.tiles; i++) if (slotOf(s, i).buildingId && !slotOf(s, i).districtType) out.add(i)
  return out
}

// ── Where ──
export function foundFields(s: Site, type: DistrictType): number[] {
  const list = planned(s)
  const full = taken(s, list)
  const near = new Set<number>()
  for (const d of list) {
    let ring = [d.id]
    near.add(d.id)
    for (let k = 1; k < RULE.spacing; k++) {
      ring = ring.flatMap(f => s.nb[f]!)
      ring.forEach(f => near.add(f))
    }
  }
  const out: number[] = []
  for (let i = 0; i < s.tiles; i++) {
    if (full.has(i) || near.has(i) || !usable(s, i) || fieldModifier(s, i, type) <= 0) continue
    if (!SINGLE_TYPES.has(type) && s.nb[i]!.filter(f => !full.has(f) && usable(s, f)).length < RULE.freeAround) continue
    out.push(i)
  }
  return out
}
/** Free fields around a district (plus `extra` picks) that its type can use. */
function around(s: Site, d: District, extra: number[] = []) {
  const full = taken(s)
  const own = [...fieldsOf(d), ...extra]
  const out = new Set<number>()
  for (const f of own) for (const g of s.nb[f]!) if (!full.has(g) && !extra.includes(g) && usable(s, g) && fieldModifier(s, g, d.type) > 0) out.add(g)
  return [...out]
}
export function buildFields(s: Site, d: District): number[] {
  const free = around(s, d)
  if (free.length) return free
  const built = s.growth.districts.find(x => x.id === d.id)
  return built ? built.parts.filter(p => p.node === null).flatMap(p => p.fields) : []
}
export const extendFields = (s: Site, d: District, picked: number[]) => around(s, d, picked)
export function extractorFields(s: Site, node: string): number[] {
  const full = taken(s)
  return [...Array(s.tiles).keys()].filter(i => slotOf(s, i).resourceNode === node && !full.has(i) && usable(s, i))
}
export function orbitFields(s: Site): number[] {
  return s.planet.slots.map((_, i) => i).filter(i => i >= s.tiles && !slotOf(s, i).districtType && !slotOf(s, i).buildingId && !s.growth.orders.some(o => o.kind === 'orbit' && o.fields[0] === i))
}

// ── What is on offer ──
export type Reason = '' | 'tech' | 'core' | 'unique' | 'nofield' | 'done' | 'branch' | 'prereq'
const has = (s: Site, ...ids: Array<string | undefined>) => ids.every(id => !id || s.tech.has(id))
export const surfaceTypes = (p: Planet): DistrictDef[] => districtsForPlanetType(p.type).filter(d => d.tree.length && d.zone !== 'orbital')
export function foundReason(s: Site, def: DistrictDef): Reason {
  if (SINGLE_TYPES.has(def.type) && planned(s).some(d => d.type === def.type)) return 'unique'
  if (def.type !== 'research' && !s.core) return 'core'
  if (!has(s, def.research, def.tree[0]!.research)) return 'tech'
  return foundFields(s, def.type).length ? '' : 'nofield'
}
export function shipyardReason(s: Site): Reason {
  const def = DISTRICT_DEFS.shipyard
  if (s.planet.slots.some(x => x.districtType === 'shipyard') || s.growth.orders.some(o => o.kind === 'orbit')) return 'unique'
  if (!s.core) return 'core'
  if (!has(s, def.research, def.tree[0]!.research)) return 'tech'
  return orbitFields(s).length ? '' : 'nofield'
}
export function buildReason(s: Site, d: District, node: DistrictNodeDef): Reason {
  const nodes = d.parts.map(p => p.node)
  if (nodes.includes(node.id)) return 'done'
  const tree = DISTRICT_DEFS[d.type].tree
  if (node.branchGroup && tree.some(n => n.branchGroup === node.branchGroup && nodes.includes(n.id))) return 'branch'
  if (!node.prereqIds.every(p => nodes.includes(p))) return 'prereq'
  if (!has(s, node.research)) return 'tech'
  return buildFields(s, d).length ? '' : 'nofield'
}
export const canExtendType = (type: DistrictType) => !SINGLE_TYPES.has(type)
export const extendReason = (s: Site, d: District): Reason => (extendFields(s, d, []).length ? '' : 'nofield')

// ── Cost ──
/** Founding and extending get dearer with every developed field of the planet. */
export const sizeFactor = (s: Site) => 1 + RULE.perField * taken(s).size
export function price(s: Site, kind: Kind, node: BuildingId, fields: number): { cost: Cost, total: number, min: number } {
  const n = findDistrictNode(node)?.node
  const c: Cost = n ? { energy: n.cost.energy ?? 0, matter: n.cost.matter ?? 0, rare: 0 } : { energy: 0, matter: 0, rare: 0 }
  let total = (n?.buildTime ?? 0) * BASE_PLANET_PRODUCTION
  if (kind === 'single') {
    const def = getBuildingDef(node)!
    Object.assign(c, { energy: def.resourceCosts.energy, matter: def.resourceCosts.minerals, rare: def.resourceCosts.rare })
    total = def.productionCost
  }
  let k = 1
  if (kind === 'found') k = sizeFactor(s)
  if (kind === 'extend') {
    k = sizeFactor(s) * RULE.extensionCost * fields / RULE.extensionFields
    total = RULE.extensionRounds * BASE_PLANET_PRODUCTION / RULE.extensionCost
  }
  const r = (x: number) => Math.round(x * k)
  const first = kind === 'found' && findDistrictNode(node)?.district.type === 'research'
  return { cost: { energy: r(c.energy), matter: r(c.matter), rare: c.rare }, total: r(total), min: first ? 1 : RULE.minRounds[kind] }
}
let uid = Date.now() % 1e9
export function makeOrder(s: Site, kind: Kind, node: BuildingId, fields: number[], district = fields[0]!): Order {
  const p = price(s, kind, node, fields.length)
  const type = findDistrictNode(node)?.district.type ?? null
  return { uid: uid++, kind, type, node, district, fields, cost: p.cost, total: p.total, left: p.total, min: p.min, paid: false }
}

/** Is this order legal on the planet as it stands (with the orders before it)? */
export function legal(s: Site, o: Order): boolean {
  if (s.growth.orders.length >= RULE.queue) return false
  if (o.kind === 'found') {
    const def = DISTRICT_DEFS[o.type!]
    return def.availableOn.includes(s.planet.type) && def.zone !== 'orbital' && foundReason(s, def) === '' && foundFields(s, def.type).includes(o.fields[0]!)
  }
  if (o.kind === 'orbit') return shipyardReason(s) === '' && orbitFields(s).includes(o.fields[0]!)
  if (o.kind === 'single') {
    const e = EXTRACTORS.find(x => x.id === o.node)
    return Boolean(e) && has(s, ...(getBuildingDef(o.node)!.requirements.research ?? [])) && extractorFields(s, e!.node).includes(o.fields[0]!)
  }
  const d = planned(s).find(x => x.id === o.district)
  if (!d) return false
  if (o.kind === 'build') {
    const n = DISTRICT_DEFS[d.type].tree.find(x => x.id === o.node)
    return Boolean(n) && buildReason(s, d, n!) === '' && buildFields(s, d).includes(o.fields[0]!)
  }
  if (!canExtendType(d.type) || !o.fields.length || o.fields.length > RULE.extensionFields) return false
  return o.fields.every((f, k) => extendFields(s, d, o.fields.slice(0, k)).includes(f))
}

// ── Yield ──
/** Which districts touch (share a border). */
export function contacts(s: Site, list: District[]): Map<number, Set<number>> {
  const own = new Map<number, number>()
  for (const d of list) for (const f of fieldsOf(d)) own.set(f, d.id)
  const out = new Map(list.map(d => [d.id, new Set<number>()]))
  for (const [f, id] of own) for (const g of s.nb[f]!) if (own.has(g) && own.get(g) !== id) out.get(id)!.add(own.get(g)!)
  return out
}
const MAIN: Partial<Record<DistrictType, keyof Amounts>> = { energy: 'energy', matter: 'minerals', research: 'research', production: 'production' }
export function districtYields(s: Site, list: District[]): Map<number, Yield> {
  const touch = contacts(s, list)
  const type = new Map(list.map(d => [d.id, d.type]))
  const out = new Map<number, Yield>()
  for (const d of list) {
    const def = DISTRICT_DEFS[d.type]
    const weight = def.weights?.[s.planet.type] ?? 1
    const a = zero()
    for (const p of d.parts) {
      const o = (p.node ? def.tree.find(n => n.id === p.node) : def.tree[0])?.output ?? {}
      for (const f of p.fields) {
        const k = fieldModifier(s, f, d.type) * (p.node ? 1 : RULE.extensionYield) * (d.type === 'matter' && slotOf(s, f).resourceNode === 'ore' ? 2 : 1)
        a.energy += (o.energy ?? 0) * k * weight
        a.minerals += (o.matter ?? 0) * k * weight
        a.research += (o.research ?? 0) * k * weight
        a.production += (o.production ?? 0) * k
      }
    }
    const bonuses: Bonus[] = []
    const add = (key: Bonus['key'], count: number, per: number, max: number) => {
      if (count) bonuses.push({ key, count, amount: Math.min(max, count * per) })
    }
    const nbTypes = [...touch.get(d.id)!].map(id => type.get(id))
    const n = (t: DistrictType) => nbTypes.filter(x => x === t).length
    add('same', n(d.type), 0.1, 0.3)
    if (d.type === 'research') add('uplink', n('energy'), 0.25, 1)
    if (d.type === 'production') add('feed', n('matter'), 0.15, 0.45)
    if (d.type === 'matter') add('smelter', n('energy'), 0.1, 0.3)
    const mine = new Set(fieldsOf(d))
    let ridge = 0, geo = 0, coast = 0
    for (const f of mine) {
      for (const g of s.nb[f]!) {
        if (mine.has(g)) continue
        if (isSea(s, g)) coast++
        else if (slotOf(s, g).terrain === 'mountains') ridge++
        else if (slotOf(s, g).terrain === 'volcanic') geo++
      }
    }
    if (d.type === 'matter') add('ridge', ridge, 0.04, 0.2)
    if (d.type === 'energy') add('geo', geo, 0.04, 0.2)
    if ((d.type === 'research' || d.type === 'production') && s.planet.type !== 'oceanic') add('coast', coast, 0.04, 0.2)
    const bonus = bonuses.reduce((x, b) => x + b.amount, 0)
    const main = MAIN[d.type]
    if (main) a[main] *= 1 + bonus
    out.set(d.id, { amounts: { energy: Math.round(a.energy), minerals: Math.round(a.minerals), research: Math.round(a.research), production: Math.round(a.production) }, bonuses, bonus })
  }
  return out
}
export function planetYield(s: Site, list: District[]): Amounts {
  const t = zero()
  for (const y of districtYields(s, list).values()) for (const k of Object.keys(t) as Array<keyof Amounts>) t[k] += y.amounts[k]
  return t
}
/** What one more order changes on the planet, neighbours included. */
export function gain(s: Site, o: Pick<Order, 'kind' | 'type' | 'node' | 'district' | 'fields'>): { amounts: Amounts, bonuses: Array<{ district: District, bonus: Bonus, delta: number }> } {
  const before = planned(s)
  const after = planned(s)
  applyOrder(after, o as Order)
  const yb = districtYields(s, before), ya = districtYields(s, after)
  const amounts = zero()
  const bonuses: Array<{ district: District, bonus: Bonus, delta: number }> = []
  for (const d of after) {
    const b = yb.get(d.id), a = ya.get(d.id)!
    for (const k of Object.keys(amounts) as Array<keyof Amounts>) amounts[k] += a.amounts[k] - (b?.amounts[k] ?? 0)
    for (const x of a.bonuses) {
      const delta = x.amount - (b?.bonuses.find(q => q.key === x.key)?.amount ?? 0)
      if (delta > 1e-6) bonuses.push({ district: d, bonus: x, delta })
    }
  }
  return { amounts, bonuses }
}
const worth = (a: Amounts) => a.energy + a.minerals * 1.2 + a.research * 1.6 + a.production * 1.4
/** Best of some candidate fields (ties go to the one with more room). */
export function bestField(s: Site, kind: Kind, node: BuildingId, fields: number[], district?: number): number | null {
  const full = taken(s)
  let best: number | null = null, bs = -Infinity
  for (const f of fields) {
    const type = findDistrictNode(node)?.district.type ?? null
    const v = worth(gain(s, { kind, type, node, district: district ?? f, fields: [f] }).amounts) + 0.15 * s.nb[f]!.filter(g => !full.has(g) && usable(s, g)).length
    if (v > bs) {
      bs = v
      best = f
    }
  }
  return best
}
export function suggestExtension(s: Site, d: District): number[] {
  const picked: number[] = []
  const node = DISTRICT_DEFS[d.type].tree[0]!.id
  while (picked.length < RULE.extensionFields) {
    const cand = extendFields(s, d, picked)
    let best = -1, bs = -Infinity
    for (const f of cand) {
      const v = worth(gain(s, { kind: 'extend', type: d.type, node, district: d.id, fields: [...picked, f] }).amounts)
      if (v > bs) {
        bs = v
        best = f
      }
    }
    if (best < 0) break
    picked.push(best)
  }
  return picked
}

// ── Time ──
export const production = (s: Site, mult: number) => Math.max(BASE_PLANET_PRODUCTION, Math.round(planetYield(s, s.growth.districts).production * mult))
export function roundsLeft(o: Order, perRound: number) {
  return Math.max(o.min, Math.ceil(o.left / Math.max(1, perRound)), 1)
}
/** One round: the front order takes the planet's production; returns it when it completes. */
export function advance(s: Site, mult: number): Order | null {
  const g = s.growth
  const o = g.orders[0]
  if (!o) {
    g.carry = 0
    return null
  }
  const per = production(s, mult)
  const avail = per + g.carry
  const used = Math.min(o.left, avail)
  o.left -= used
  o.min -= 1
  if (o.left > 0 || o.min > 0) {
    g.carry = 0
    return null
  }
  g.carry = Math.min(per, avail - used)
  g.orders.shift()
  applyOrder(g.districts, o)
  if (o.kind === 'single') Object.assign(slotOf(s, o.fields[0]!), { buildingId: o.node, buildingLevel: 1, isConstructing: false })
  if (o.kind === 'orbit') Object.assign(slotOf(s, o.fields[0]!), { districtType: o.type, nodes: [o.node] })
  return o
}
/** Orders that depend on a district that is being cancelled go with it. */
export function cancel(orders: Order[], index: number): Order[] {
  const o = orders[index]!
  const rest = orders.filter((_, i) => i !== index)
  return o.kind === 'found' ? rest.filter(x => x.district !== o.district || x.kind === 'single' || x.kind === 'orbit') : rest
}

/** The planet as the renderer wants it: every field carries what stands or rises on it. */
export function mirror(p: Planet, g: Growth): Planet {
  const slots = p.slots.map(x => ({ ...x })) as FieldSlot[]
  for (const d of g.districts) {
    for (const part of d.parts) {
      for (const f of part.fields) Object.assign(slots[f]!, { districtType: d.type, dist: d.id, ext: part.node === null, nodes: [part.node ?? DISTRICT_DEFS[d.type].tree[0]!.id] })
    }
  }
  for (const o of g.orders) {
    for (const f of o.fields) {
      const replace = slots[f]!.ext
      Object.assign(slots[f]!, { buildingId: o.node, buildingLevel: 1, isConstructing: true, constructionTimeLeft: o.left, progress: o.total ? 1 - o.left / o.total : 0 })
      if (o.kind !== 'single') Object.assign(slots[f]!, { districtType: o.type, dist: o.kind === 'orbit' ? undefined : o.district, ext: o.kind === 'extend', nodes: replace ? [] : slots[f]!.nodes ?? [] })
    }
  }
  return { ...p, slots }
}
