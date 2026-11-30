<script setup lang="ts">
// PROTOTYPE — throwaway. Questions: can one continuous WebGL world (universe → galaxy → system →
// planet → surface) carry the map, and does the growing-district rule feel good to play?
// Run: pnpm prototype:map → http://localhost:3000/prototype-map (?start=neu for an empty homeworld)
// Real: map topology, fleets, colonies, stars (server engine). The surface follows docs/planet-territories.md
// (growth.ts). Staged: the mid-game start in round 164; research runs by itself in a fresh start.
import type { MapHandle, Path, View } from '~/prototype-map/scene'
import type { LocalGame } from '~/prototype-map/game'
import type { Amounts, Bonus, District, FieldSlot, Kind, Order, Reason, Site } from '~/prototype-map/growth'
import * as G from '~/prototype-map/growth'
import { display, income, nextTech, siteOf } from '~/prototype-map/game'
import type { BuildingId, GameSnapshot, Planet, TerrainType } from '~~/shared/types/game'
import type { DistrictType } from '~~/shared/types/districts'
import { DISTRICT_ICONS } from '~~/shared/utils/districts'
import { DISTRICT_DEFS } from '~~/shared/defs/districts'
import { TERRAIN_ICONS } from '~~/shared/defs/terrain'
import { getBuildingDef } from '~~/shared/defs/production'
import { techBuffs } from '~~/shared/utils/techBuffs'

definePageMeta({ layout: false })
useHead({ title: 'Prototyp: Karte', htmlAttrs: { class: 'dark' } })
const { t, loadLocaleMessages } = useI18n()
const fresh = useRoute().query.start === 'neu'

interface Placing { kind: Kind, node: BuildingId, type: DistrictType | null, district: number | null, valid: number[], best: number[], picked: number[] }
const host = ref<HTMLElement>()
const labels = ref<HTMLElement>()
const ready = ref(false)
const failed = ref('')
const view = ref<View>({ z: 0, level: 0, path: {} })
const snapshot = shallowRef<GameSnapshot | null>(null)
const drafts = shallowRef<Record<string, Order[]>>({})
const placing = shallowRef<Placing | null>(null)
const selected = ref<number | null>(null)
const hover = ref<number | null>(null)
const tip = ref<{ x: number, y: number } | null>(null)
const busy = ref(false)
const log = ref<string[]>([])
let map: MapHandle | null = null
let game: LocalGame | null = null
let tipRaf = 0

const LEVELS = computed(() => ['Universum', 'Galaxie', 'Sonnensystem', focus.value ? { planet: 'Planet', star: 'Stern', fleet: 'Flotte', station: 'Station' }[focus.value.kind] : 'Planet', 'Oberfläche'])
const tr = (key: string, fallback: string) => {
  const v = t(key, {}, { locale: 'de' })
  return v === key ? fallback : v
}
const buildingName = (id: string) => tr(`game.buildings.${id.replace('bld:', '')}.name`, id.replace('bld:', ''))
const districtName = (id: string) => tr(`game.districts.${id}`, id)
const terrainName = (id: string) => tr(`game.terrain.${id}`, id)
const unitName = (id: string) => tr(`game.units.${id.replace('unit:', '')}.name`, id)

const me = computed(() => snapshot.value?.players[0] ?? null)
const planet = computed<Planet | null>(() => snapshot.value?.planets.find(p => p.id === view.value.path.planet) ?? null)
const mine = computed(() => Boolean(planet.value && me.value && planet.value.owner === me.value.id))
const onSurface = computed(() => view.value.level >= 3 && Boolean(planet.value) && planet.value!.kind !== 'star')
const focus = computed(() => (view.value.level >= 3 && ready.value && snapshot.value ? map?.info(view.value.path.planet) ?? null : null))
const build = ref<number | null>(null)
watch(build, k => map?.setMegaBuild(k))

const queue = computed<Order[]>(() => (planet.value ? drafts.value[planet.value.id] ?? G.growthOf(planet.value).orders : []))
/** The rule's view of the planet, local drafts included. */
const site = computed<Site | null>(() => planet.value && planet.value.kind !== 'star' && snapshot.value ? siteOf(snapshot.value, planet.value, { ...G.growthOf(planet.value), orders: queue.value }) : null)
const list = computed<District[]>(() => (site.value ? G.planned(site.value) : []))
const yields = computed(() => (site.value ? G.districtYields(site.value, list.value) : new Map<number, G.Yield>()))
const prodMult = computed(() => techBuffs(me.value?.research.completedTechIds ?? []).resourceMult.production)
const production = computed(() => (site.value ? G.production(site.value, prodMult.value) : 0))
const inc = computed(() => (snapshot.value && me.value ? income(snapshot.value, me.value) : { energy: 0, minerals: 0, research: 0 }))
const study = computed(() => {
  if (!fresh || !me.value) return null
  const tech = nextTech(me.value)
  if (!tech) return null
  return { name: tr(`game.research.techs.${tech.id.replace('tech:', '')}.name`, tech.name), have: Math.round(me.value.research.progressMemory['prototype'] ?? 0), need: tech.researchPoints }
})

const stock = computed(() => {
  const of = (k: string) => me.value?.resources.find(x => x.key === k)?.current ?? 0
  const r = { energy: of('res:energy'), matter: of('res:material'), rare: of('res:rare') }
  for (const items of Object.values(drafts.value)) {
    for (const o of items) {
      if (o.paid) continue
      r.energy -= o.cost.energy
      r.matter -= o.cost.matter
      r.rare -= o.cost.rare
    }
  }
  return r
})
const perTurn = (key: string) => me.value?.resources.find(x => x.key === key)?.delta ?? 0
const usage = computed(() => {
  const s = site.value
  if (!s) return null
  const all = [...Array(s.tiles).keys()]
  const open = all.filter(i => G.usable(s, i))
  return { used: G.taken(s, list.value).size, open: open.length, closed: all.length - open.length }
})

const REASON: Record<Exclude<Reason, ''>, string> = { tech: 'Forschung fehlt', core: 'Zuerst ein Rechenzentrum', unique: 'Nur einmal pro Planet', nofield: 'Kein passendes Feld frei', done: 'Steht', branch: 'Anderer Zweig gewählt', prereq: 'Vorstufe fehlt' }
interface Offer { key: string, name: string, kind: Kind, node: BuildingId, type: DistrictType | null, district: number | null, cost: G.Cost, rounds: number, reason: string, done?: boolean }
function offer(kind: Kind, node: BuildingId, type: DistrictType | null, district: number | null, name: string, reason: Reason, fields = 1): Offer {
  const p = G.price(site.value!, kind, node, fields)
  const poor = p.cost.energy > stock.value.energy || p.cost.matter > stock.value.matter || p.cost.rare > stock.value.rare
  const text = reason ? REASON[reason] : queue.value.length >= G.RULE.queue ? 'Bauschlange voll' : poor ? 'Zu teuer' : ''
  return { key: `${kind}|${node}|${district}`, name, kind, node, type, district, cost: p.cost, rounds: Math.max(p.min, Math.ceil(p.total / Math.max(1, production.value))), reason: text, done: reason === 'done' }
}
const founding = computed<Offer[]>(() => {
  const s = site.value
  if (!s || !mine.value) return []
  const out = G.surfaceTypes(s.planet).map(d => offer('found', d.tree[0]!.id, d.type, null, districtName(d.type), G.foundReason(s, d)))
  const yard = DISTRICT_DEFS.shipyard
  if (yard.availableOn.includes(s.planet.type)) out.push(offer('orbit', yard.tree[0]!.id, 'shipyard', null, districtName('shipyard'), G.shipyardReason(s)))
  for (const e of G.EXTRACTORS) {
    if (!s.planet.slots.some(x => x.resourceNode === e.node)) continue
    const need = getBuildingDef(e.id)?.requirements.research ?? []
    out.push(offer('single', e.id, null, null, buildingName(e.id), need.every(x => s.tech.has(x)) ? G.extractorFields(s, e.node).length ? '' : 'nofield' : 'tech'))
  }
  return out
})
const card = computed(() => {
  const s = site.value
  const d = list.value.find(x => x.id === selected.value)
  if (!s || !d) return null
  const y = yields.value.get(d.id)!
  const standing = s.growth.districts.find(x => x.id === d.id)
  const offers = mine.value
    ? [
        ...DISTRICT_DEFS[d.type].tree.slice(1).map(n => offer('build', n.id, d.type, d.id, buildingName(n.id), G.buildReason(s, d, n))),
        ...(G.canExtendType(d.type) ? [offer('extend', DISTRICT_DEFS[d.type].tree[0]!.id, d.type, d.id, 'Erweiterung', G.extendReason(s, d), G.RULE.extensionFields)] : [])
      ]
    : []
  return { d, y, offers, pending: !standing, fields: G.fieldsOf(d).length, ext: d.parts.filter(p => p.node === null).reduce((n, p) => n + p.fields.length, 0), nodes: d.parts.filter(p => p.node).map(p => buildingName(p.node!)) }
})

const pushState = (animate = true) => map?.setState(display(snapshot.value!, drafts.value), animate)
function setQueue(orders: Order[]) {
  drafts.value = { ...drafts.value, [planet.value!.id]: orders }
  pushState()
}
function enqueue(kind: Kind, node: BuildingId, fields: number[], district: number | null) {
  const o = G.makeOrder(site.value!, kind, node, fields, district ?? fields[0]!)
  placing.value = null
  if (!G.legal(site.value!, o)) return
  setQueue([...queue.value, o])
  if (kind === 'found') selected.value = o.district
}
function dequeue(i: number) {
  placing.value = null
  let rest = G.cancel(queue.value, i)
  // Prices depend on what stands before them: drop whatever is no longer legal, re-price the rest.
  const kept: Order[] = []
  for (const o of rest) {
    if (o.paid) {
      kept.push(o)
      continue
    }
    const s = { ...site.value!, growth: { ...site.value!.growth, orders: kept } }
    if (G.legal(s, o)) kept.push({ ...G.makeOrder(s, o.kind, o.node, o.fields, o.district), uid: o.uid })
  }
  rest = kept
  setQueue(rest)
  if (!list.value.some(d => d.id === selected.value)) selected.value = null
}
function pick(o: Offer) {
  const s = site.value
  if (!s || o.reason) return
  if (placing.value && `${placing.value.kind}|${placing.value.node}|${placing.value.district}` === o.key) {
    placing.value = null
    return
  }
  const d = list.value.find(x => x.id === o.district)
  const base = { kind: o.kind, node: o.node, type: o.type, district: o.district, picked: [] as number[] }
  if (o.kind === 'extend') {
    placing.value = { ...base, valid: G.extendFields(s, d!, []), best: G.suggestExtension(s, d!) }
    return
  }
  const valid = o.kind === 'found' ? G.foundFields(s, o.type!) : o.kind === 'build' ? G.buildFields(s, d!) : o.kind === 'orbit' ? G.orbitFields(s) : G.extractorFields(s, G.EXTRACTORS.find(e => e.id === o.node)!.node)
  const best = o.kind === 'found' || o.kind === 'build' ? G.bestField(s, o.kind, o.node, valid, o.district ?? undefined) : valid[0] ?? null
  placing.value = { ...base, valid, best: best === null ? [] : [best] }
}
/** Accept the golden suggestion as it is. */
function accept() {
  const p = placing.value
  if (!p) return
  const fields = p.picked.length ? p.picked : p.best
  if (fields.length) enqueue(p.kind, p.node, fields, p.district)
}
function clickField(i: number): boolean {
  const p = placing.value
  if (!p) {
    const d = G.districtAt(list.value, i)
    const orbital = Boolean(site.value && i >= site.value.tiles)
    // First click selects a district, a second one flies in.
    const fresh = Boolean(d) && selected.value !== d!.id
    selected.value = d?.id ?? null
    return orbital || fresh
  }
  if (p.kind !== 'extend') {
    if (p.valid.includes(i)) enqueue(p.kind, p.node, [i], p.district)
    return true
  }
  const s = site.value!
  const d = list.value.find(x => x.id === p.district)!
  if (p.picked.includes(i)) {
    const picked = p.picked.slice(0, p.picked.indexOf(i))
    placing.value = { ...p, picked, valid: G.extendFields(s, d, picked), best: picked.length ? [] : G.suggestExtension(s, d) }
    return true
  }
  if (!p.valid.includes(i)) return true
  const picked = [...p.picked, i]
  if (picked.length === G.RULE.extensionFields) {
    enqueue(p.kind, p.node, picked, p.district)
    return true
  }
  placing.value = { ...p, picked, valid: G.extendFields(s, d, picked), best: [] }
  return true
}
watch(placing, p => map?.setPlacing(p?.node ?? null, p?.type ?? null, p?.valid ?? [], p?.best ?? [], p?.picked ?? []))
watch(selected, id => map?.setSelected(id))
watch(() => view.value.path.planet, () => {
  placing.value = null
  selected.value = null
  build.value = null
})
watch(() => view.value.level, (l) => {
  if (l < 3) placing.value = null
})

async function endTurn() {
  if (!game || busy.value) return
  busy.value = true
  placing.value = null
  try {
    const before = snapshot.value!
    const next = await game.endTurn(structuredClone(toRaw(drafts.value)))
    drafts.value = {}
    snapshot.value = next
    pushState()
    const done: string[] = []
    for (const p of next.planets) {
      const old = before.planets.find(x => x.id === p.id)!
      if (p.owner === next.players[0]!.id) {
        const left = new Set(G.growthOf(p).orders.map(o => o.uid))
        for (const o of G.growthOf(old).orders) if (!left.has(o.uid)) done.push(`${orderName(o)} auf ${p.name} fertig`)
      }
      if (old.owner !== p.owner && p.owner === next.players[0]!.id) done.push(`${p.name} gehört jetzt dir`)
    }
    const known = new Set<string>(before.players[0]!.research.completedTechIds)
    for (const id of next.players[0]!.research.completedTechIds) if (!known.has(id)) done.push(`Erforscht: ${tr(`game.research.techs.${id.replace('tech:', '')}.name`, id)}`)
    log.value = done
  } catch (e) {
    log.value = [`Zug abgelehnt: ${(e as Error).message}`]
    drafts.value = {}
    pushState(false)
  }
  busy.value = false
}

const YIELD: Record<keyof Amounts, string> = { energy: 'i-lucide-zap', minerals: 'i-lucide-pickaxe', research: 'i-lucide-flask-conical', production: 'i-lucide-hammer' }
const rows = (o: Amounts) => (Object.keys(YIELD) as Array<keyof Amounts>).filter(k => o[k]).map(k => ({ icon: YIELD[k], amount: o[k] }))
const pct = (x: number) => `${x < 0 ? '−' : '+'}${Math.round(Math.abs(x) * 100)} %`
function bonusText(b: Bonus, type: DistrictType) {
  switch (b.key) {
    case 'same': return `${b.count}× ${districtName(type)} nebenan`
    case 'uplink': return `${b.count}× Energie nebenan`
    case 'feed': return `${b.count}× Materie nebenan`
    case 'smelter': return `${b.count}× Energie nebenan`
    case 'ridge': return 'Am Gebirge'
    case 'geo': return 'Am Vulkan'
    default: return 'Am Meer'
  }
}
function orderName(o: Order) {
  if (o.kind === 'found') return `${districtName(o.type!)} gründen`
  if (o.kind === 'extend') return `${districtName(o.type!)} erweitern`
  return buildingName(o.node)
}
const fleetRows = computed(() => {
  const by = new Map<string, number>()
  for (const u of focus.value?.units ?? []) by.set(u.defId ?? u.id, (by.get(u.defId ?? u.id) ?? 0) + 1)
  return [...by].map(([id, n]) => ({ id, n }))
})
const NODE_NAME: Record<string, string> = { 'ore': 'Erz: Materie auf diesem Feld verdoppelt', 'exotic-matter': 'Vorkommen: Exotische Materie', 'antimatter': 'Vorkommen: Antimaterie' }
interface Tip { terrain: string, icon: string, node: string, title: string, rows: Array<{ icon: string, amount: number }>, mod: string, good: boolean, notes: string[] }
const tipData = computed<Tip | null>(() => {
  const s = site.value
  const i = hover.value
  if (i === null || !s || !onSurface.value) return null
  const slot = s.planet.slots[i] as FieldSlot | undefined
  if (!slot) return null
  const surface = i < s.tiles
  const sea = surface && G.isSea(s, i)
  const ground = surface && slot.terrain ? slot.terrain as TerrainType : null
  const base: Tip = { terrain: sea ? 'Meer' : ground ? terrainName(ground) : 'Orbit', icon: sea ? 'i-lucide-waves' : ground ? TERRAIN_ICONS[ground] : 'i-lucide-orbit', node: slot.resourceNode ? NODE_NAME[slot.resourceNode] ?? '' : '', title: '', rows: [], mod: '', good: true, notes: [] }
  const p = placing.value
  if (p) {
    const inPick = p.picked.includes(i)
    if (!p.valid.includes(i) && !inPick) return { ...base, title: 'Hier nicht baubar' }
    if (p.kind === 'orbit' || p.kind === 'single') return { ...base, title: buildingName(p.node) }
    const fields = p.kind === 'extend' ? (inPick ? p.picked : [...p.picked, i]) : [i]
    const g = G.gain(s, { kind: p.kind, type: p.type, node: p.node, district: p.district ?? i, fields })
    const m = G.fieldModifier(s, i, p.type!)
    return {
      ...base,
      title: p.kind === 'found' ? districtName(p.type!) : p.kind === 'extend' ? `Erweiterung, Feld ${fields.length} von ${G.RULE.extensionFields}` : buildingName(p.node),
      rows: rows(g.amounts), mod: m === 1 ? '' : pct(m - 1), good: m > 1,
      notes: g.bonuses.map(b => `${pct(b.delta)} ${districtName(b.district.type)}: ${bonusText(b.bonus, b.district.type)}`)
    }
  }
  const d = surface ? G.districtAt(list.value, i) : undefined
  if (d) {
    const part = d.parts.find(x => x.fields.includes(i))!
    const y = yields.value.get(d.id)!
    const order = queue.value.find(o => o.kind !== 'orbit' && o.fields.includes(i))
    return { ...base, title: part.node ? buildingName(part.node) : `Erweiterung, ${districtName(d.type)}`, rows: rows(y.amounts), mod: order ? (order.paid ? 'Im Bau' : 'Eingeplant') : '' }
  }
  if (slot.buildingId) return { ...base, title: buildingName(slot.buildingId) }
  if (!surface && slot.districtType) return { ...base, title: districtName(slot.districtType) }
  return { ...base, title: sea && !G.seaOpen(s) ? 'Meer, noch nicht baubar' : surface ? 'Freies Feld' : 'Freier Orbit' }
})

const crumbs = computed(() => {
  const s = snapshot.value
  const p = view.value.path
  if (!s) return []
  const out = [{ level: 0, name: 'Universum' }]
  if (p.galaxy && view.value.level >= 1) out.push({ level: 1, name: s.galaxies.find(g => g.id === p.galaxy)!.name })
  if (p.system && view.value.level >= 2) out.push({ level: 2, name: s.systems.find(x => x.id === p.system)!.name })
  if (p.planet && view.value.level >= 3) out.push({ level: 3, name: focus.value?.name ?? planet.value?.name ?? '' })
  if (view.value.level >= 4) out.push({ level: 4, name: 'Oberfläche' })
  return out
})
const go = (level: number) => {
  const p = view.value.path
  const path: Path = level >= 3 && !p.planet ? map!.home : level >= 2 && !p.system ? map!.home : level >= 1 && !p.galaxy ? map!.home : p
  map?.goTo(path, level)
}
const restart = (neu: boolean) => window.location.assign(neu ? '/prototype-map?start=neu' : '/prototype-map')

const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    if (placing.value) placing.value = null
    else if (selected.value !== null) selected.value = null
    else map?.up()
  }
  if (e.key === 'Enter' && placing.value) {
    e.preventDefault()
    accept()
  }
}
onMounted(async () => {
  window.addEventListener('keydown', onKey)
  try {
    await loadLocaleMessages('de')
    const [{ createLocalGame }, { createMap }] = await Promise.all([import('~/prototype-map/game'), import('~/prototype-map/scene')])
    game = await createLocalGame(fresh)
    snapshot.value = game.snapshot
    map = await createMap(host.value!, labels.value!, display(game.snapshot, {}), {
      onView: (v) => {
        view.value = v
      },
      onHoverSlot: (i) => {
        hover.value = i
      },
      onClickSlot: clickField
    })
    pushState(false)
    ;(window as unknown as Record<string, unknown>).__map = map
    ready.value = true
    if (fresh) map.jump(map.home, 3)
    const follow = () => {
      tipRaf = requestAnimationFrame(follow)
      tip.value = hover.value !== null && map ? map.slotScreen(hover.value) : null
    }
    follow()
  } catch (e) {
    failed.value = (e as Error).message
    console.error(e)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  cancelAnimationFrame(tipRaf)
  map?.dispose()
})
</script>

<template>
  <div class="pm">
    <ClientOnly>
      <div
        ref="host"
        class="pm-host"
      />
      <div
        ref="labels"
        class="pm-labels"
      />
    </ClientOnly>

    <div
      v-if="!ready"
      class="pm-load"
    >
      {{ failed ? `Konnte nicht starten: ${failed}` : 'Universum wird aufgebaut …' }}
    </div>

    <template v-if="ready">
      <nav
        class="pm-crumbs"
        aria-label="Ort"
      >
        <template
          v-for="(c, i) in crumbs"
          :key="c.level"
        >
          <UIcon
            v-if="i"
            name="i-lucide-chevron-right"
            class="sep"
          />
          <button
            type="button"
            :class="{ on: i === crumbs.length - 1 }"
            @click="go(c.level)"
          >
            {{ c.name }}
          </button>
        </template>
      </nav>

      <div class="pm-res">
        <span><UIcon name="i-lucide-zap" />{{ stock.energy }}<em>+{{ perTurn('res:energy') }}</em></span>
        <span><UIcon name="i-lucide-pickaxe" />{{ stock.matter }}<em>+{{ perTurn('res:material') }}</em></span>
        <span data-testid="pm-research"><UIcon name="i-lucide-flask-conical" /><em>+{{ inc.research }}</em><small v-if="study">{{ study.name }} {{ study.have }}/{{ study.need }}</small></span>
      </div>

      <ol
        class="pm-ladder"
        aria-label="Zoomstufe"
      >
        <li
          v-for="(name, i) in LEVELS"
          :key="name"
        >
          <button
            type="button"
            :class="{ on: view.level === i }"
            :disabled="i === 4 && !!focus && focus.kind !== 'planet'"
            @click="go(i)"
          >
            <span>{{ name }}</span><i />
          </button>
        </li>
        <b :style="{ top: `${view.z * 25}%` }" />
      </ol>

      <aside
        v-if="onSurface"
        class="pm-panel"
        :class="{ small: !mine }"
      >
        <header>
          <h1>{{ planet!.name }}</h1>
          <p v-if="usage">
            <UIcon name="i-lucide-hexagon" /> {{ usage.used }} von {{ usage.open }} Feldern bebaut
          </p>
          <p v-if="usage?.closed">
            <UIcon name="i-lucide-waves" /> {{ usage.closed }} Felder Meer, noch gesperrt
          </p>
          <p v-if="mine">
            <UIcon name="i-lucide-hammer" /> {{ production }} Produktion pro Runde
          </p>
          <p v-else>
            Nicht in deinem Besitz
          </p>
        </header>

        <section
          v-if="card"
          class="card"
          data-testid="pm-card"
          :style="{ '--c': `var(--d-${card.d.type})` }"
        >
          <h2>
            <UIcon :name="DISTRICT_ICONS[card.d.type]" /> {{ districtName(card.d.type) }}
            <button
              type="button"
              aria-label="Auswahl schließen"
              @click="selected = null"
            >
              <UIcon name="i-lucide-x" />
            </button>
          </h2>
          <p class="sum">
            <span
              v-for="r in rows(card.y.amounts)"
              :key="r.icon"
            ><UIcon :name="r.icon" />{{ r.amount }}</span>
            <small>{{ card.fields }} {{ card.fields === 1 ? 'Feld' : 'Felder' }}<template v-if="card.ext">, {{ card.ext }} davon Erweiterung</template></small>
          </p>
          <p
            v-for="b in card.y.bonuses"
            :key="b.key"
            class="bonus"
          >
            <span>{{ bonusText(b, card.d.type) }}</span><b>{{ pct(b.amount) }}</b>
          </p>
          <button
            v-for="o in card.offers"
            :key="o.key"
            type="button"
            class="node"
            :class="{ active: placing && `${placing.kind}|${placing.node}|${placing.district}` === o.key, done: o.done }"
            :disabled="!!o.reason"
            :data-testid="`pm-${o.kind}-${o.node}`"
            @click="pick(o)"
          >
            <strong>{{ o.name }}</strong>
            <span v-if="o.reason">{{ o.reason }}</span>
            <span
              class="cost"
              :class="{ dim: o.done }"
            >
              <template v-if="!o.done">
                <template v-if="o.cost.energy"><UIcon name="i-lucide-zap" />{{ o.cost.energy }}</template>
                <template v-if="o.cost.matter"><UIcon name="i-lucide-pickaxe" />{{ o.cost.matter }}</template>
                <UIcon name="i-lucide-hourglass" />{{ o.rounds }}
              </template>
            </span>
          </button>
        </section>

        <section v-if="mine">
          <h2>Neu gründen</h2>
          <button
            v-for="o in founding"
            :key="o.key"
            type="button"
            class="node found"
            :style="{ '--c': o.type ? `var(--d-${o.type})` : '#93a7bd' }"
            :class="{ active: placing && `${placing.kind}|${placing.node}|${placing.district}` === o.key }"
            :disabled="!!o.reason"
            :data-testid="`pm-${o.kind}-${o.type ?? o.node}`"
            @click="pick(o)"
          >
            <strong><UIcon :name="o.type ? DISTRICT_ICONS[o.type] : 'i-lucide-gem'" />{{ o.name }}</strong>
            <span v-if="o.reason">{{ o.reason }}</span>
            <span
              v-if="o.reason !== REASON.unique"
              class="cost"
            >
              <template v-if="o.cost.energy"><UIcon name="i-lucide-zap" />{{ o.cost.energy }}</template>
              <template v-if="o.cost.matter"><UIcon name="i-lucide-pickaxe" />{{ o.cost.matter }}</template>
              <template v-if="o.cost.rare"><UIcon name="i-lucide-atom" />{{ o.cost.rare }}</template>
              <UIcon name="i-lucide-hourglass" />{{ o.rounds }}
            </span>
          </button>
        </section>

        <section
          v-if="mine && queue.length"
          class="queue"
        >
          <h2>Bauschlange <small>{{ queue.length }} von {{ G.RULE.queue }}</small></h2>
          <div
            v-for="(q, i) in queue"
            :key="q.uid"
            class="q"
          >
            <span>{{ orderName(q) }}<small>{{ i ? (q.paid ? 'bezahlt' : 'geplant') : `noch ${G.roundsLeft(q, production)} ${G.roundsLeft(q, production) === 1 ? 'Runde' : 'Runden'}` }}</small></span>
            <button
              type="button"
              :aria-label="q.paid ? 'Abbrechen, Kosten verfallen' : 'Entfernen'"
              :title="q.paid ? 'Abbrechen, Kosten verfallen' : 'Entfernen'"
              @click="dequeue(i)"
            >
              <UIcon name="i-lucide-x" />
            </button>
          </div>
        </section>
      </aside>

      <aside
        v-if="focus && focus.kind !== 'planet'"
        class="pm-panel small"
      >
        <header>
          <h1>{{ focus.mega ? (focus.mega.kind === 'dyson' ? buildingName('bld:dyson-sphere') : buildingName('bld:matrioshka-brain')) : focus.name }}</h1>
          <p v-if="focus.mega">
            um {{ focus.name }}
          </p>
          <p v-if="focus.destination">
            unterwegs nach {{ snapshot?.systems.find(x => x.id === focus!.destination)?.name }}
          </p>
        </header>
        <label v-if="focus.mega">
          Ausbau {{ Math.round((build ?? focus.mega.build) * 100) }} %
          <input
            type="range"
            min="0"
            max="1"
            step="0.005"
            :value="build ?? focus.mega.build"
            data-testid="pm-mega"
            @input="build = Number(($event.target as HTMLInputElement).value)"
          >
        </label>
        <ul v-if="fleetRows.length">
          <li
            v-for="r in fleetRows"
            :key="r.id"
          >
            <span>{{ unitName(r.id) }}</span><b>{{ r.n }}</b>
          </li>
        </ul>
      </aside>

      <div
        v-if="tipData && tip"
        class="pm-tip"
        :style="{ transform: `translate(${tip.x}px, ${tip.y}px) translate(-50%, -100%)` }"
      >
        <strong>{{ tipData.title }}</strong>
        <p>
          <UIcon :name="tipData.icon" /> {{ tipData.terrain }}<em
            v-if="tipData.mod"
            :class="{ bad: !tipData.good }"
          >{{ tipData.mod }}</em>
        </p>
        <p
          v-if="tipData.node"
          class="ore"
        >
          {{ tipData.node }}
        </p>
        <p
          v-if="tipData.rows.length"
          class="yield"
        >
          <span
            v-for="r in tipData.rows"
            :key="r.icon"
          ><UIcon :name="r.icon" />{{ r.amount > 0 && placing ? '+' : '' }}{{ r.amount }}</span>
        </p>
        <p
          v-for="n in tipData.notes"
          :key="n"
          class="note"
        >
          {{ n }}
        </p>
      </div>

      <div class="pm-hint">
        <template v-if="placing">
          <span>{{ placing.kind === 'extend' ? (placing.picked.length ? `Noch ${G.RULE.extensionFields - placing.picked.length} wählen` : `${G.RULE.extensionFields} Felder wählen, Vorschlag in Gold`) : 'Feld wählen, Vorschlag in Gold' }}</span>
          <button
            v-if="placing.best.length || placing.picked.length"
            type="button"
            data-testid="pm-accept"
            @click="accept"
          >
            {{ placing.picked.length ? `Mit ${placing.picked.length} ${placing.picked.length === 1 ? 'Feld' : 'Feldern'} bauen` : 'Vorschlag bauen' }}
          </button>
          <button
            type="button"
            class="quiet"
            @click="placing = null"
          >
            Abbrechen
          </button>
        </template>
        <template v-else-if="view.level >= 3 && onSurface">
          Klick wählt einen Distrikt, zweiter Klick fliegt hin, Ziehen dreht.
        </template>
        <template v-else>
          Scrollen zoomt, Ziehen dreht, Rechtsklick geht eine Stufe zurück.
        </template>
      </div>

      <div class="pm-turn">
        <p
          v-for="l in log"
          :key="l"
        >
          {{ l }}
        </p>
        <button
          type="button"
          class="start"
          data-testid="pm-start"
          @click="restart(!fresh)"
        >
          {{ fresh ? 'Zur Spielmitte' : 'Neu ab Runde 1' }}
        </button>
        <button
          type="button"
          data-testid="pm-end"
          :disabled="busy"
          @click="endTurn"
        >
          Runde {{ snapshot?.turn }} beenden
        </button>
      </div>
    </template>
  </div>
</template>

<style>
.pm { position: fixed; inset: 0; background: #010207; color: #dfe8f2; overflow: hidden; font-size: 13px; line-height: 1.4; user-select: none;
  --d-energy: #ffb84a; --d-matter: #ff7440; --d-research: #4fd8ff; --d-production: #b892ff; --d-shipyard: #66f0c0; --line: rgb(160 190 225 / .16); --glass: rgb(6 10 18 / .74); }
.pm-host, .pm-labels { position: absolute; inset: 0; }
.pm-host canvas { display: block; touch-action: none; }
.pm-labels { pointer-events: none; overflow: hidden; }
.pm-load { position: absolute; inset: 0; display: grid; place-items: center; color: #8fa3ba; }
.pm-label { position: absolute; left: 0; top: 0; display: flex; flex-direction: column; align-items: center; white-space: nowrap; cursor: pointer; text-shadow: 0 0 8px #000, 0 1px 2px #000; padding: 2px 8px; }
.pm-label i { width: 6px; height: 6px; transform: rotate(45deg); background: var(--c, #8fb0d0); margin-bottom: 5px; opacity: .9; }
.pm-label b { font-weight: 600; color: #f2f7fc; }
.pm-label span { font-size: 11px; color: var(--c, #93a7bd); }
.pm-label.fleet { padding: 1px 6px; }
.pm-label.fleet i { order: 3; width: 0; height: 0; transform: none; background: none; border: 5px solid transparent; border-bottom: 0; border-top: 7px solid var(--c, #8fb0d0); margin: 3px 0 0; }
.pm-label.fleet b { font-size: 11px; font-weight: 500; }
.pm-label.fleet span { font-size: 10px; }
.pm-label.hot b, .pm-label:hover b { color: #fff; text-decoration: underline; text-underline-offset: 4px; text-decoration-color: var(--c, #8fb0d0); }
.pm-crumbs { position: absolute; top: 14px; left: 20px; background: var(--glass); padding: 2px 6px; display: flex; align-items: center; gap: 4px; }
.pm-crumbs button { padding: 4px 6px; color: #93a7bd; cursor: pointer; text-shadow: 0 0 8px #000; }
.pm-crumbs button:hover, .pm-crumbs .on { color: #fff; }
.pm-crumbs .sep { color: #54667c; }
.pm-res { position: absolute; top: 14px; right: 24px; background: var(--glass); padding: 6px 12px; display: flex; gap: 22px; text-shadow: 0 0 8px #000; font-variant-numeric: tabular-nums; }
.pm-res span { display: flex; align-items: center; gap: 6px; }
.pm-res em { font-style: normal; color: #6fd8a4; font-size: 11px; }
.pm-ladder { position: absolute; right: 24px; top: 50%; height: 260px; transform: translateY(-50%); display: flex; flex-direction: column; justify-content: space-between; border-right: 1px solid var(--line); }
.pm-ladder li { height: 0; display: flex; align-items: center; justify-content: flex-end; }
.pm-ladder button { display: flex; align-items: center; gap: 10px; cursor: pointer; color: #7d90a6; padding: 6px 0; text-shadow: 0 0 8px #000; }
.pm-ladder button span { opacity: 0; transition: opacity .15s; }
.pm-ladder:hover button span, .pm-ladder .on span { opacity: 1; }
.pm-ladder button i { width: 8px; height: 1px; background: currentColor; }
.pm-ladder .on, .pm-ladder button:hover { color: #fff; }
.pm-ladder > b { position: absolute; right: -4px; width: 7px; height: 7px; margin-top: -3px; background: #fff; transform: rotate(45deg); }
.pm-panel { position: absolute; left: 20px; top: 60px; bottom: 24px; width: 292px; overflow-y: auto; background: var(--glass); border: 1px solid var(--line); backdrop-filter: blur(10px); padding: 16px; display: flex; flex-direction: column; gap: 16px; }
.pm-panel h1 { font-size: 18px; font-weight: 600; color: #fff; }
.pm-panel header p { color: #93a7bd; display: flex; align-items: center; gap: 6px; }
.pm-panel h2 { display: flex; align-items: center; gap: 8px; color: var(--c, #93a7bd); font-weight: 600; margin-bottom: 6px; }
.pm-panel h2 small { margin-left: auto; color: #7d90a6; font-weight: 400; }
.pm-panel .node { display: flex; flex-direction: column; align-items: flex-start; width: 100%; text-align: left; padding: 8px 10px; margin-top: 4px; border: 1px solid var(--line); background: rgb(255 255 255 / .02); cursor: pointer; }
.pm-panel .node strong { font-weight: 500; color: #eef4fa; }
.pm-panel .node span { font-size: 11px; color: #93a7bd; }
.pm-panel .node .cost { display: flex; align-items: center; gap: 5px; }
.pm-panel .node .cost > *:not(:first-child):is(svg, [class*=i-]) { margin-left: 6px; }
.pm-panel .node:hover:not(:disabled), .pm-panel .node.active { border-color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); }
.pm-panel .node:disabled { cursor: default; opacity: .5; }
.pm-panel .node.done { opacity: .75; border-style: dashed; }
.pm-panel .node.found strong { justify-content: flex-start; align-items: center; gap: 8px; }
.pm-panel .node.found strong [class*=i-], .pm-panel .node.found strong svg { color: var(--c); }
.pm-panel .card { border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); background: color-mix(in srgb, var(--c) 7%, transparent); padding: 12px; }
.pm-panel .card h2 button { margin-left: auto; color: #93a7bd; cursor: pointer; padding: 4px; display: flex; }
.pm-panel .sum { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; color: #fff; font-size: 15px; font-variant-numeric: tabular-nums; margin-bottom: 6px; }
.pm-panel .sum span { display: flex; align-items: center; gap: 4px; }
.pm-panel .sum small { color: #93a7bd; font-size: 11px; }
.pm-panel .bonus { display: flex; justify-content: space-between; color: #c3d2e2; font-size: 12px; padding: 1px 0; }
.pm-panel .bonus b { color: #6fd8a4; font-weight: 600; font-variant-numeric: tabular-nums; }
.pm-panel .q span { display: flex; flex-direction: column; }
.pm-panel .q small { color: #93a7bd; font-size: 11px; }
.pm-panel .node strong { display: flex; width: 100%; justify-content: space-between; }
.pm-panel .node strong small { color: #93a7bd; font-weight: 400; }
.pm-panel.small { bottom: auto; gap: 14px; }
.pm-panel label { display: flex; flex-direction: column; gap: 8px; color: #c3d2e2; }
.pm-panel input[type=range] { width: 100%; accent-color: #ffc27a; cursor: pointer; }
.pm-panel li { display: flex; justify-content: space-between; padding: 3px 0; color: #c3d2e2; }
.pm-panel li b { color: #fff; font-weight: 600; font-variant-numeric: tabular-nums; }
.pm-panel .queue { margin: auto -16px -16px; padding: 12px 16px; border-top: 1px solid var(--line); position: sticky; bottom: -16px; background: rgb(6 10 18 / .95); }
.pm-panel .q { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; }
.pm-panel .q button { cursor: pointer; color: #7d90a6; padding: 4px; }
.pm-panel .q button:hover { color: #fff; }
.pm-tip { position: absolute; left: 0; top: 0; pointer-events: none; background: var(--glass); border: 1px solid var(--line); backdrop-filter: blur(8px); padding: 8px 12px; min-width: 150px; margin-top: -10px; }
.pm-tip strong { color: #fff; font-weight: 600; }
.pm-tip p { display: flex; align-items: center; gap: 6px; color: #a9bbce; font-size: 12px; }
.pm-tip em { font-style: normal; color: #6fd8a4; margin-left: auto; padding-left: 12px; }
.pm-tip em.bad { color: #ff8a76; }
.pm-tip .ore { color: #ffb48a; }
.pm-tip .yield { gap: 12px; margin-top: 4px; color: #fff; font-size: 13px; }
.pm-tip .note { color: #6fd8a4; }
.pm-tip .yield span { display: flex; align-items: center; gap: 4px; }
.pm-hint { position: absolute; bottom: 24px; left: 50%; transform: translateX(-50%); color: #c3d2e2; background: var(--glass); padding: 6px 12px; white-space: nowrap; display: flex; align-items: center; gap: 12px; }
.pm-hint button { background: #ffcf6b; color: #1c1403; font-weight: 600; padding: 5px 12px; cursor: pointer; }
.pm-hint button.quiet { background: none; color: #c3d2e2; font-weight: 400; padding: 5px 4px; }
.pm-res small { color: #93a7bd; font-size: 11px; }
.pm-turn { position: absolute; right: 24px; bottom: 24px; text-align: right; display: flex; flex-direction: column; gap: 6px; }
.pm-turn p { color: #bfe9d3; text-shadow: 0 0 8px #000; }
.pm-turn button { align-self: flex-end; padding: 10px 18px; background: #e9f1f8; color: #07101a; font-weight: 600; cursor: pointer; }
.pm-turn button:hover { background: #fff; }
.pm-turn button.start { align-self: flex-end; background: none; color: #93a7bd; font-weight: 400; padding: 2px 0; text-shadow: 0 0 8px #000; }
.pm-turn button.start:hover { background: none; color: #fff; }
.pm-turn button:disabled { opacity: .5; }
.pm button:focus-visible { outline: 2px solid #8fd0ff; outline-offset: 2px; }
</style>
