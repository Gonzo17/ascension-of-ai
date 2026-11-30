// PROTOTYPE — throwaway. Where a planet sits, how big it is, how many tiles it has, and what
// each tile is. Shared by the local game (slots) and the renderer (same noise as the shader).
import * as THREE from 'three'
import { hexSphere } from './hexsphere'
import type { Planet, TerrainType } from '~~/shared/types/game'

const V = THREE.Vector3
export const hash = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
export const TYPE_INDEX: Record<Planet['type'], number> = { 'terrestrial': 0, 'oceanic': 1, 'desert': 2, 'barren': 3, 'gas-giant': 4, 'ice-giant': 5 }
export const ORBIT_OF: Record<Planet['type'], number> = { 'barren': 92, 'desert': 126, 'terrestrial': 170, 'oceanic': 218, 'gas-giant': 316, 'ice-giant': 384 }

/** Tiles around the globe: small 42, medium 92, large 162, giants one step more. */
export function tileFreq(p: Planet) {
  const base = { small: 2, medium: 3, large: 4, huge: 4 }[p.size]
  return p.type === 'gas-giant' || p.type === 'ice-giant' ? Math.max(4, base + 1) : base
}
/** Radius follows the tile count, so a tile is the same size on every world. */
export const radiusOf = (p: Planet) => Math.sqrt(hexSphere(tileFreq(p)).n) * (p.type === 'gas-giant' ? 1.12 : 1)

export function frameOf(p: Planet, k: number) {
  const h = hash(p.systemId)
  const orbit = ORBIT_OF[p.type]
  const an = (h % 628) / 100 + k * 2.39996 + [0, 0.4, -0.3, 0.2, 0.1, -0.2][k % 6]!
  const local = new V(Math.cos(an) * orbit, 0, Math.sin(an) * orbit)
  const sun = local.clone().negate().normalize()
  const capDir = sun.clone().multiplyScalar(0.7).add(new V(0, 0.24, 0)).addScaledVector(new V(-sun.z, 0, sun.x), 0.5).normalize()
  const st = sun.clone().addScaledVector(capDir, -sun.dot(capDir)).normalize()
  // Look from the equator side, so the polar ice stays behind the horizon.
  const ta = st.clone().applyAxisAngle(capDir, 1.95), tb = st.clone().applyAxisAngle(capDir, -1.95)
  return { orbit, an, local, sun, capDir, camTangent: ta.y < tb.y ? ta : tb, seed: seedOf(p) }
}
export const seedOf = (p: Planet) => new V((hash(p.id) % 100) / 9, (hash(`${p.id}y`) % 100) / 9, (hash(`${p.id}z`) % 100) / 9)

// ── The shader's noise, ported, so tiles match the continents you see from orbit. ──
const fr = (x: number) => x - Math.floor(x)
function corner(ix: number, iy: number, iz: number, fx: number, fy: number, fz: number) {
  let x = fr(ix * 0.1031), y = fr(iy * 0.103), z = fr(iz * 0.0973)
  // dot(p, p.yxz + 33.33)
  const dd = x * (y + 33.33) + y * (x + 33.33) + z * (z + 33.33)
  x += dd
  y += dd
  z += dd
  return (-1 + 2 * fr((x + y) * z)) * fx + (-1 + 2 * fr((x + x) * y)) * fy + (-1 + 2 * fr((y + x) * x)) * fz
}
function gnoise(x: number, y: number, z: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  const a = x - ix, b = y - iy, c = z - iz
  const q = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  const u = q(a), v = q(b), w = q(c)
  const L = (m: number, n: number, t: number) => m + (n - m) * t
  const C = (i: number, j: number, k: number) => corner(ix + i, iy + j, iz + k, a - i, b - j, c - k)
  return L(L(L(C(0, 0, 0), C(1, 0, 0), u), L(C(0, 1, 0), C(1, 1, 0), u), v), L(L(C(0, 0, 1), C(1, 0, 1), u), L(C(0, 1, 1), C(1, 1, 1), u), v), w)
}
function fbm(x: number, y: number, z: number, o: number, g = 0.5) {
  let s = 0, a = 0.5
  for (let i = 0; i < o; i++) {
    s += a * gnoise(x, y, z)
    x = x * 2.03 + 7.1
    y = y * 2.03 + 7.1
    z = z * 2.03 + 7.1
    a *= g
  }
  return s
}
function ridged(x: number, y: number, z: number) {
  let s = 0, a = 0.5
  for (let i = 0; i < 5; i++) {
    const n = 1 - Math.abs(gnoise(x, y, z)) * 2
    s += a * n * n
    x = x * 2.1 + 3.7
    y = y * 2.1 + 3.7
    z = z * 2.1 + 3.7
    a *= 0.5
  }
  return s
}
const ss = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
function elevation(type: number, d: THREE.Vector3, seed: THREE.Vector3, cap: THREE.Vector3) {
  const x = d.x + seed.x, y = d.y + seed.y, z = d.z + seed.z
  if (type <= 1) {
    const c = ss(0.72 - 0.25, 0.72 + 0.1, d.dot(cap))
    const w = [0, 5.2, 9.1].map(o => fbm(x * 1.7 + o, y * 1.7 + o, z * 1.7 + o, 3)) as [number, number, number]
    return type === 0
      ? fbm(x * 1.45 + w[0] * 0.9, y * 1.45 + w[1] * 0.9, z * 1.45 + w[2] * 0.9, 7, 0.52) * 1.5 + 0.03 + c * 0.22
      : fbm(x * 2.1 + w[0] * 0.8, y * 2.1 + w[1] * 0.8, z * 2.1 + w[2] * 0.8, 7, 0.52) * 1.35 - 0.2 + c * 0.3
  }
  return ridged(x * 1.3, y * 1.3, z * 1.3) + fbm(x * 2, y * 2, z * 2, 4)
}

export interface Tile { terrain: TerrainType, water: boolean }
export function classifyTiles(p: Planet, capDir: THREE.Vector3): Tile[] {
  const h = hexSphere(tileFreq(p))
  const type = TYPE_INDEX[p.type]
  const seed = seedOf(p)
  if (type >= 4) return h.centers.map(() => ({ terrain: 'plains', water: false }))
  const info = h.centers.map((c, i) => {
    const pts = [c, ...h.corners[i]!.map(k => c.clone().lerp(k, 0.6).normalize())]
    const e = pts.map(q => elevation(type, q, seed, capDir))
    return { e: e.reduce((a, b) => a + b, 0) / e.length, land: type > 1 || e.filter(v => v > 0).length / e.length >= 0.5, lat: Math.abs(c.y), hot: fbm(c.x * 2.4 + 40, c.y * 2.4, c.z * 2.4, 3) }
  })
  const land = info.filter(t => t.land)
  const quant = (f: (t: typeof info[0]) => number, k: number) => [...land].map(f).sort((a, b) => b - a)[Math.floor(land.length * k)] ?? 9
  const hi = quant(t => t.e, 0.17)
  const hot = quant(t => t.hot, 0.08)
  return info.map((t): Tile => {
    if (!t.land) return { terrain: 'plains', water: true }
    if (t.lat > 0.8) return { terrain: 'tundra', water: false }
    if (t.hot >= hot) return { terrain: 'volcanic', water: false }
    if (t.e >= hi) return { terrain: 'mountains', water: false }
    return { terrain: t.lat > 0.68 && type !== 2 ? 'tundra' : 'plains', water: false }
  })
}
/** Orbital slots hang on one ring around the planet. */
export function orbitalDirs(capDir: THREE.Vector3, camTangent: THREE.Vector3, count: number) {
  const axis = capDir.clone().multiplyScalar(0.55).addScaledVector(camTangent, -0.83).normalize()
  const a = new V().crossVectors(axis, capDir).normalize()
  const b = new V().crossVectors(axis, a).normalize()
  return { axis, dirs: Array.from({ length: count }, (_, k) => {
    const t = (k + 0.5) / count * Math.PI * 2
    return a.clone().multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t))
  }) }
}
