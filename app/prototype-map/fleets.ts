// PROTOTYPE — throwaway. Fleets and traffic: formations inside a system, convoys on the star lanes.
import * as THREE from 'three'
import { formation, makeShip, shipParts, SHIP_LEN } from './ships'
import type { Ship } from './ships'
import { findLanePath, getSystemIdForLocation } from '~~/shared/utils/starlanes'
import type { GameSnapshot, SolarSystemId, Unit } from '~~/shared/types/game'

const V = THREE.Vector3
export interface FleetGroup { key: string, owner: string, location: string, system: string, destination?: string, units: Unit[] }

export function groupFleets(s: GameSnapshot): FleetGroup[] {
  const by = new Map<string, FleetGroup>()
  for (const u of s.fleets) {
    const sys = getSystemIdForLocation(s, u.location)
    if (!sys) continue
    const key = `fleet:${u.ownerId}@${u.location}>${u.destination ?? ''}`
    const g = by.get(key) ?? { key, owner: u.ownerId, location: u.location, system: sys, destination: u.destination, units: [] }
    g.units.push(u)
    by.set(key, g)
  }
  return [...by.values()]
}

export class FleetModel {
  group = new THREE.Group()
  inner = new THREE.Group()
  radius: number
  private ships: Ship[] = []
  private base: THREE.Vector3[]
  constructor(public fleet: FleetGroup, color: string) {
    const defs = fleet.units.map(u => u.defId ?? 'unit:frigate')
    const f = formation(defs)
    this.base = f.offsets
    this.radius = f.radius
    defs.forEach((d, i) => {
      const ship = makeShip(d, color)
      ship.scale.setScalar(SHIP_LEN[d] ?? 1.2)
      ship.position.copy(f.offsets[i]!)
      this.ships.push(ship)
      this.inner.add(ship)
    })
    this.group.add(this.inner)
  }

  tick(t: number, scale: number, thrust: number) {
    this.inner.scale.setScalar(scale)
    this.ships.forEach((s, i) => {
      s.userData.tick?.(t + i)
      const b = this.base[i]!
      s.position.set(b.x + Math.sin(t * 0.4 + i) * 0.06, b.y + Math.sin(t * 0.55 + i * 2.1) * 0.07, b.z + Math.sin(t * 0.3 + i * 1.3) * 0.08)
      s.rotation.z = Math.sin(t * 0.35 + i * 1.7) * 0.05
      for (const c of s.children) if (c.name === 'trail') c.visible = thrust > 0.05
    })
  }
}

/** Freighters running between the worlds of one owner. */
export class Freighters {
  group = new THREE.Group()
  private inst: THREE.InstancedMesh[] = []
  private runs: Array<{ a: () => THREE.Vector3, b: () => THREE.Vector3, ra: number, rb: number, off: number, sp: number, side: number }> = []
  constructor(ports: Array<{ pos: () => THREE.Vector3, R: number }>, count: number) {
    for (let i = 0; i < count; i++) {
      const a = ports[i % ports.length]!
      const b = ports[(i + 1 + (i * 7) % (ports.length - 1)) % ports.length]!
      if (a === b) continue
      this.runs.push({ a: a.pos, b: b.pos, ra: a.R, rb: b.R, off: (i * 0.381) % 1, sp: 0.02 + (i % 5) * 0.004, side: i % 2 ? 1 : -1 })
    }
    for (const p of shipParts('unit:freighter')) {
      const im = new THREE.InstancedMesh(p.geo, p.mat, this.runs.length)
      im.frustumCulled = false
      if ((p.mat as THREE.ShaderMaterial).isShaderMaterial) im.renderOrder = 6
      this.inst.push(im)
      this.group.add(im)
    }
  }

  tick(t: number, scale: number) {
    const m = new THREE.Matrix4(), p = new V(), n = new V(), mid = new V(), up = new V(0, 1, 0)
    this.runs.forEach((r, i) => {
      const f = (t * r.sp + r.off) % 1
      const A = r.a(), B = r.b()
      const dir = B.clone().sub(A)
      const L = dir.length()
      dir.divideScalar(L)
      const a = A.clone().addScaledVector(dir, r.ra * 1.3), b = B.clone().addScaledVector(dir, -r.rb * 1.3)
      mid.copy(a).add(b).multiplyScalar(0.5).addScaledVector(up, L * 0.1 * r.side).addScaledVector(new V().crossVectors(dir, up), L * 0.12 * r.side)
      const at = (k: number, o: THREE.Vector3) => o.copy(a).multiplyScalar((1 - k) ** 2).addScaledVector(mid, 2 * k * (1 - k)).addScaledVector(b, k * k)
      const e = f * f * (3 - 2 * f)
      at(e, p)
      at(Math.min(1, e + 0.01), n)
      if (n.distanceToSquared(p) < 1e-8) n.copy(b).add(dir)
      const s = scale * 1.4 * Math.min(1, Math.min(f, 1 - f) * 14)
      m.lookAt(n, p, up)
      m.setPosition(p)
      m.scale(new V(s, s, s))
      for (const im of this.inst) im.setMatrixAt(i, m)
    })
    for (const im of this.inst) im.instanceMatrix.needsUpdate = true
  }
}

export type Lane = [THREE.Vector3, THREE.Vector3]
export function lanePoint(a: THREE.Vector3, b: THREE.Vector3, t: number, o = new V()) {
  const my = a.distanceTo(b) * 0.07
  const k = 2 * t * (1 - t)
  return o.copy(a).multiplyScalar((1 - t) ** 2 + k / 2).addScaledVector(b, t * t + k / 2).setY(a.y * ((1 - t) ** 2 + k / 2) + b.y * (t * t + k / 2) + my * k)
}

/** Convoys on the lanes: one comet per en-route fleet, plus ambient freight on your own lanes. */
export class LaneTraffic {
  points: THREE.Points
  markers: Array<{ key: string, unit: string, owner: string, a: string, b: string, f: number, to: number, count: number, dest: string, eta: number, pos: THREE.Vector3, gone?: boolean }> = []
  private tail = 26
  private max = 24
  private ambient: Array<{ a: THREE.Vector3, b: THREE.Vector3, off: number }> = []
  constructor(private sysPos: Map<string, THREE.Vector3>, private colorOf: (o: string) => string | null, vert: string, frag: string, uPix: THREE.IUniform) {
    const n = this.max * this.tail + 160
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1))
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uPix, uGain: { value: 1 }, uSoft: { value: 0.1 }, uNear: { value: 1 }, uMin: { value: 1.6 }, uMax: { value: 16 } } }))
    this.points.frustumCulled = false
    this.points.renderOrder = 4
  }

  sync(s: GameSnapshot, me: string, animate: boolean) {
    const next: LaneTraffic['markers'] = []
    const lane = new Map<string, number>()
    for (const g of groupFleets(s)) {
      const unit = g.units[0]!.id
      const old = this.markers.find(m => m.unit === unit)
      if (g.destination) {
        const hop = findLanePath(s.systems, g.system as SolarSystemId, g.destination as SolarSystemId)?.[0]
        if (!hop) continue
        const nth = lane.get(`${g.system}>${hop}`) ?? 0
        lane.set(`${g.system}>${hop}`, nth + 1)
        const at = 0.3 + nth * 0.28
        const m = { key: g.key, unit, owner: g.owner, a: g.system, b: hop as string, f: at, to: at, count: g.units.length, dest: g.destination, eta: g.units[0]!.eta ?? 1, pos: new V() }
        next.push(m)
        if (old && animate && old.a !== g.system) Object.assign(m, { f: -0.66 })
        if (old && m.f < 0) (m as typeof m & { prev?: [string, string] }).prev = [old.a, old.b]
      } else if (old && animate) next.push({ ...old, to: 1, gone: true })
    }
    this.markers = next.slice(0, this.max)
    const mine = new Set(s.planets.filter(p => p.owner === me).map(p => p.systemId as string))
    this.ambient = []
    for (const sys of s.systems) {
      for (const c of sys.connections) if (sys.id < c && mine.has(sys.id) && mine.has(c)) for (let i = 0; i < 26; i++) this.ambient.push({ a: this.sysPos.get(i % 2 ? c : sys.id)!, b: this.sysPos.get(i % 2 ? sys.id : c)!, off: i / 26 })
    }
  }

  tick(t: number, dt: number, gain: number) {
    const g = this.points.geometry
    const pos = g.attributes.position as THREE.BufferAttribute, col = g.attributes.aColor as THREE.BufferAttribute, siz = g.attributes.aSize as THREE.BufferAttribute
    ;(this.points.material as THREE.ShaderMaterial).uniforms.uGain!.value = gain
    this.points.visible = gain > 0.01
    let k = 0
    const q = new V()
    this.markers = this.markers.filter(m => !(m.gone && m.f >= 0.999))
    for (const m of this.markers) {
      m.f += Math.max(-dt, Math.min(dt * 0.4, m.to - m.f))
      const c = new THREE.Color(this.colorOf(m.owner) ?? '#ffffff')
      const prev = (m as typeof m & { prev?: [string, string] }).prev
      const at = (f: number, o: THREE.Vector3) => f < 0 && prev ? lanePoint(this.sysPos.get(prev[0])!, this.sysPos.get(prev[1])!, 1 + f, o) : lanePoint(this.sysPos.get(m.a)!, this.sysPos.get(m.b)!, Math.max(0, f), o)
      const L = this.sysPos.get(m.a)!.distanceTo(this.sysPos.get(m.b)!)
      at(m.f, m.pos)
      for (let i = 0; i < this.tail; i++) {
        at(m.f - (i + (t * 1.4 % 1)) * Math.min(0.012, 120 / L), q)
        pos.setXYZ(k, q.x, q.y, q.z)
        const fade = (1 - i / this.tail) ** 2
        col.setXYZ(k, c.r * fade * 1.6, c.g * fade * 1.6, c.b * fade * 1.6)
        siz.setX(k, i ? 190 * fade + 40 : 420)
        k++
      }
    }
    for (const a of this.ambient) {
      lanePoint(a.a, a.b, (t * 0.018 + a.off) % 1, q)
      pos.setXYZ(k, q.x, q.y, q.z)
      col.setXYZ(k, 0.75, 0.6, 0.35)
      siz.setX(k, 70)
      k++
    }
    g.setDrawRange(0, k)
    pos.needsUpdate = col.needsUpdate = siz.needsUpdate = true
  }
}
