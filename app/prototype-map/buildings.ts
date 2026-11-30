// PROTOTYPE — throwaway. Procedural 3D models per district node, in units of one hex radius, +Y up.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { DistrictType } from '~~/shared/types/districts'

export const ACCENT: Record<string, number> = {
  energy: 0xffb84a, matter: 0xff7440, research: 0x4fd8ff, production: 0xb892ff, shipyard: 0x66f0c0, civic: 0xd8e8ff
}

function windowTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const x = c.getContext('2d')!
  x.fillStyle = '#000'
  x.fillRect(0, 0, 128, 128)
  for (let i = 0; i < 16; i++) {
    for (let j = 0; j < 16; j++) {
      const r = Math.random()
      if (r < 0.42) continue
      x.fillStyle = r > 0.9 ? '#bfe8ff' : `rgba(255,${190 + Math.random() * 40 | 0},${110 + Math.random() * 50 | 0},${0.35 + Math.random() * 0.65})`
      x.fillRect(i * 8 + 1, j * 8 + 2, 5, 3)
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

let mats: ReturnType<typeof makeMats> | null = null
function makeMats() {
  const win = windowTexture()
  const std = (color: number, metalness: number, roughness: number, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness, ...extra })
  return {
    hull: std(0xa4abb3, 0.35, 0.55),
    dark: std(0x2a2f38, 0.6, 0.5),
    concrete: std(0x6f7378, 0.1, 0.85),
    panel: std(0x0b1e58, 0.75, 0.18, { emissive: 0x06103a, emissiveIntensity: 0.5 }),
    city: std(0xffffff, 0.25, 0.6, { emissive: 0xffffff, emissiveMap: win, emissiveIntensity: 0.6 }),
    tower: std(0x3b4552, 0.6, 0.35, { emissive: 0xffffff, emissiveMap: win, emissiveIntensity: 1.1 }),
    rock: std(0x3c332c, 0.05, 0.95)
  }
}
export const materials = () => (mats ??= makeMats())
const glowCache = new Map<string, THREE.MeshStandardMaterial>()
export function glow(color: number, k = 2.2) {
  const key = `${color}:${k}`
  let m = glowCache.get(key)
  if (!m) glowCache.set(key, m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: k }))
  return m
}

type Mat = THREE.Material
const add = (g: THREE.Object3D, geo: THREE.BufferGeometry, m: Mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
  const mesh = new THREE.Mesh(geo, m)
  mesh.position.set(x, y, z)
  mesh.rotation.set(rx, ry, rz)
  mesh.castShadow = mesh.receiveShadow = true
  g.add(mesh)
  return mesh
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0)
const cyl = (a: number, b: number, h: number, s = 24) => new THREE.CylinderGeometry(a, b, h, s).translate(0, h / 2, 0)

let glassM: THREE.MeshStandardMaterial | null = null
const glass = () => (glassM ??= new THREE.MeshStandardMaterial({ color: 0xbfe8d8, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.3, depthWrite: false }))
let dishM: THREE.MeshStandardMaterial | null = null
const dishMat = () => (dishM ??= new THREE.MeshStandardMaterial({ color: 0xc8d0d8, metalness: 0.4, roughness: 0.4, side: THREE.DoubleSide }))

export type Animated = THREE.Group & { userData: { tick?: (t: number) => void, height: number } }

const BUILDERS: Record<string, (g: THREE.Group, accent: number) => ((t: number) => void) | undefined> = {
  'bld:data-center'(g, a) {
    const m = materials()
    add(g, cyl(0.3, 0.33, 0.05, 6), m.dark)
    for (let i = 0; i < 6; i++) {
      const an = i / 6 * Math.PI * 2
      const h = 0.22 + (i % 2) * 0.12
      add(g, box(0.09, h, 0.09), m.tower, Math.cos(an) * 0.22, 0.04, Math.sin(an) * 0.22, 0, -an, 0)
      add(g, box(0.095, 0.008, 0.095), glow(a), Math.cos(an) * 0.22, 0.04 + h, Math.sin(an) * 0.22, 0, -an, 0)
    }
    add(g, cyl(0.03, 0.07, 0.42, 12), m.hull, 0, 0.04)
    const core = add(g, new THREE.IcosahedronGeometry(0.075, 1), glow(a, 3.2), 0, 0.56)
    const r1 = add(g, new THREE.TorusGeometry(0.13, 0.006, 8, 48), glow(a, 2), 0, 0.56)
    const r2 = add(g, new THREE.TorusGeometry(0.165, 0.004, 8, 48), glow(a, 1.6), 0, 0.56)
    return (t) => {
      core.rotation.y = t
      core.position.y = 0.56 + Math.sin(t * 1.6) * 0.012
      r1.rotation.set(t * 0.9, t * 0.5, 0)
      r2.rotation.set(-t * 0.6, 0, t * 0.7)
    }
  },
  'bld:solar-array'(g) {
    const m = materials()
    for (let i = -2; i <= 2; i++) {
      for (let j = -1; j <= 1; j++) {
        add(g, box(0.012, 0.07, 0.012), m.hull, i * 0.145, 0, j * 0.2)
        add(g, new THREE.BoxGeometry(0.128, 0.006, 0.15), m.panel, i * 0.145, 0.085, j * 0.2, 0.5)
      }
    }
    return undefined
  },
  'bld:fusion-core'(g, a) {
    const m = materials()
    add(g, cyl(0.24, 0.28, 0.08, 32), m.concrete)
    const torus = add(g, new THREE.TorusGeometry(0.17, 0.062, 18, 64), m.hull, 0, 0.16, 0, Math.PI / 2)
    const plasma = add(g, new THREE.TorusGeometry(0.17, 0.03, 12, 64), glow(a, 4), 0, 0.2, 0, Math.PI / 2)
    for (let i = 0; i < 10; i++) {
      const an = i / 10 * Math.PI * 2
      add(g, box(0.03, 0.17, 0.13), m.dark, Math.cos(an) * 0.17, 0.07, Math.sin(an) * 0.17, 0, -an, 0)
    }
    add(g, new THREE.SphereGeometry(0.07, 24, 16), glow(a, 3), 0, 0.19)
    for (const s of [-1, 1]) add(g, cyl(0.05, 0.075, 0.26, 20), m.concrete, s * 0.33, 0, 0.05)
    void torus
    return t => plasma.scale.setScalar(1 + Math.sin(t * 5) * 0.015)
  },
  'bld:power-relay'(g, a) {
    const m = materials()
    for (let i = 0; i < 3; i++) {
      const an = i / 3 * Math.PI * 2
      add(g, cyl(0.012, 0.035, 0.48, 8), m.hull, Math.cos(an) * 0.17, 0, Math.sin(an) * 0.17)
      add(g, new THREE.SphereGeometry(0.03, 16, 12), glow(a, 3), Math.cos(an) * 0.17, 0.5, Math.sin(an) * 0.17)
    }
    const ring = add(g, new THREE.TorusGeometry(0.17, 0.01, 8, 48), glow(a, 2.4), 0, 0.42, 0, Math.PI / 2)
    return (t) => {
      ring.position.y = 0.2 + (t * 0.25 % 1) * 0.3
    }
  },
  'bld:mining-facility'(g, a) {
    const m = materials()
    add(g, new THREE.TorusGeometry(0.2, 0.06, 8, 24), m.rock, 0, 0, 0, Math.PI / 2)
    for (let i = 0; i < 4; i++) {
      const an = i / 4 * Math.PI * 2 + 0.78
      add(g, box(0.02, 0.46, 0.02), m.dark, Math.cos(an) * 0.1, 0, Math.sin(an) * 0.1, Math.sin(an) * -0.16, 0, Math.cos(an) * 0.16)
    }
    add(g, box(0.1, 0.06, 0.1), m.hull, 0, 0.42)
    const drill = add(g, new THREE.ConeGeometry(0.05, 0.3, 10).rotateX(Math.PI).translate(0, 0.15, 0), m.hull, 0, 0)
    add(g, new THREE.SphereGeometry(0.035, 12, 8), glow(a, 3.4), 0, 0.02)
    const belt = add(g, box(0.34, 0.015, 0.05), m.dark, 0.27, 0.1, 0.06, 0, 0, 0.22)
    add(g, cyl(0.075, 0.09, 0.16, 16), m.concrete, 0.42, 0, 0.06)
    add(g, box(0.16, 0.1, 0.12), m.concrete, -0.3, 0, -0.14)
    void belt
    return (t) => {
      drill.rotation.y = t * 6
      drill.position.y = 0.02 + Math.sin(t * 2) * 0.03
    }
  },
  'bld:refinery-node'(g, a) {
    const m = materials()
    for (const [x, z, r, h] of [[-0.14, -0.1, 0.1, 0.16], [0.1, -0.13, 0.08, 0.2], [-0.02, 0.13, 0.09, 0.12]] as const) {
      add(g, cyl(r, r, h, 24), m.hull, x, 0, z)
      add(g, new THREE.SphereGeometry(r, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.35, 1), m.hull, x, h, z)
      add(g, new THREE.TorusGeometry(r * 1.02, 0.006, 6, 32), glow(a, 1.6), x, h * 0.7, z, Math.PI / 2)
    }
    add(g, cyl(0.016, 0.026, 0.46, 10), m.dark, 0.24, 0, 0.1)
    const flame = add(g, new THREE.ConeGeometry(0.026, 0.11, 10), glow(0xff8a3a, 4.5), 0.24, 0.51, 0.1)
    add(g, new THREE.CylinderGeometry(0.014, 0.014, 0.36, 8), m.dark, 0.02, 0.07, 0, 0, 0.4, Math.PI / 2)
    return t => flame.scale.set(1, 0.8 + 0.35 * Math.abs(Math.sin(t * 9)), 1)
  },
  'bld:assembler'(g, a) {
    const m = materials()
    for (let i = -1; i <= 1; i++) {
      add(g, new THREE.CylinderGeometry(0.075, 0.075, 0.46, 20, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2), m.hull, 0, 0.02, i * 0.16)
      add(g, new THREE.BoxGeometry(0.47, 0.012, 0.018), glow(a, 2.2), 0, 0.1, i * 0.16)
    }
    add(g, box(0.1, 0.26, 0.12), m.tower, -0.31, 0, 0)
    const arms: THREE.Group[] = []
    for (const s of [-1, 1]) {
      const arm = new THREE.Group()
      arm.position.set(0.3, 0, s * 0.1)
      add(arm, cyl(0.02, 0.03, 0.1, 10), m.dark)
      add(arm, box(0.018, 0.19, 0.018), m.hull, 0, 0.09, 0, 0, 0, -0.7)
      add(arm, new THREE.SphereGeometry(0.018, 10, 8), glow(a, 4), 0.12, 0.24)
      g.add(arm)
      arms.push(arm)
    }
    return t => arms.forEach((x, i) => {
      x.rotation.y = Math.sin(t * 1.2 + i * 2) * 1.2
    })
  },
  'bld:robotics-bay'(g, a) {
    const m = materials()
    add(g, new THREE.SphereGeometry(0.2, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1), m.hull)
    add(g, new THREE.TorusGeometry(0.2, 0.012, 8, 48), glow(a, 2.4), 0, 0.02, 0, Math.PI / 2)
    const bots: THREE.Mesh[] = []
    for (let i = 0; i < 5; i++) bots.push(add(g, new THREE.OctahedronGeometry(0.022), glow(a, 3.4)))
    return t => bots.forEach((b, i) => {
      const k = t * (0.5 + i * 0.07) + i * 1.3
      b.position.set(Math.cos(k) * 0.3, 0.2 + Math.sin(k * 2.1) * 0.06, Math.sin(k) * 0.3)
    })
  },
  // ── stand-alone buildings ──
  'bld:hab-complex'(g, a) {
    const m = materials()
    // Arcology: a stepped, glazed mountain of a tower.
    add(g, cyl(0.36, 0.4, 0.07, 6), m.concrete)
    const steps = [[0.3, 0.2], [0.235, 0.18], [0.175, 0.17], [0.12, 0.15], [0.07, 0.14]] as const
    let y = 0.07
    for (const [r, h] of steps) {
      add(g, cyl(r * 0.86, r, h, 6), m.tower, 0, y)
      add(g, cyl(r * 0.9, r * 0.9, 0.012, 6), glow(a, 0.8), 0, y + h)
      y += h
    }
    add(g, cyl(0.004, 0.014, 0.24, 6), m.hull, 0, y)
    for (let i = 0; i < 6; i++) {
      const an = i / 6 * Math.PI * 2 + 0.5
      const h = 0.2 + (i % 3) * 0.1
      add(g, box(0.07, h, 0.07), m.tower, Math.cos(an) * 0.4, 0, Math.sin(an) * 0.4, 0, -an, 0)
      add(g, box(0.16, 0.012, 0.02), m.hull, Math.cos(an) * 0.32, 0.14, Math.sin(an) * 0.32, 0, -an, 0)
    }
    const tip = add(g, new THREE.SphereGeometry(0.014, 8, 6), glow(0xff5544, 5), 0, y + 0.25)
    return (t) => {
      tip.visible = true
      tip.scale.setScalar(0.4 + 0.6 * Math.abs(Math.sin(t * 2)))
    }
  },
  'bld:hydroponics'(g) {
    const m = materials()
    for (const [x, z, r] of [[0, 0, 0.2], [0.29, 0.1, 0.12], [-0.22, 0.24, 0.13], [-0.1, -0.31, 0.12], [0.24, -0.22, 0.1]] as const) {
      add(g, cyl(r * 1.04, r * 1.1, 0.03, 32), m.concrete, x, 0, z)
      add(g, new THREE.SphereGeometry(r * 0.93, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.75, 1), glow(0x2c9a4a, 0.9), x, 0.02, z)
      add(g, new THREE.SphereGeometry(r, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1), glass(), x, 0.02, z)
    }
    return undefined
  },
  'bld:landing-pad'(g, a) {
    const m = materials()
    for (const [x, z, r] of [[0, 0, 0.23], [0.36, 0.14, 0.12], [-0.32, 0.22, 0.12]] as const) {
      add(g, cyl(r, r * 1.08, 0.05, 32), m.dark, x, 0, z)
      add(g, new THREE.TorusGeometry(r * 0.88, 0.007, 6, 40), glow(a, 2), x, 0.054, z, Math.PI / 2)
      add(g, new THREE.TorusGeometry(r * 0.35, 0.005, 6, 6), glow(0xffb84a, 1.6), x, 0.054, z, Math.PI / 2)
    }
    add(g, box(0.1, 0.34, 0.1), m.tower, -0.06, 0, -0.36)
    add(g, cyl(0.09, 0.05, 0.06, 16), m.tower, -0.06, 0.34, -0.36)
    for (const s of [-1, 1]) add(g, box(0.02, 0.3, 0.02), m.hull, s * 0.2, 0.03, -0.14)
    const ship = new THREE.Group()
    add(ship, new THREE.ConeGeometry(0.05, 0.22, 8).translate(0, 0.14, 0), m.hull)
    add(ship, new THREE.CylinderGeometry(0.05, 0.06, 0.06, 8), m.dark, 0, 0.02)
    const fire = add(ship, new THREE.ConeGeometry(0.03, 0.12, 8).rotateX(Math.PI).translate(0, -0.06, 0), glow(0x9fd8ff, 6))
    g.add(ship)
    return (t) => {
      const k = (t * 0.11) % 1
      const up = k < 0.5 ? Math.max(0, k - 0.15) / 0.35 : Math.max(0, 0.85 - k) / 0.35
      ship.position.y = 0.06 + up * up * 2.6
      fire.scale.setScalar(up > 0.001 ? 1 : 0.001)
    }
  },
  'bld:exotic-extractor'(g) {
    const m = materials()
    for (let i = 0; i < 9; i++) {
      const an = i * 2.4
      const r = 0.06 + (i % 4) * 0.07
      add(g, new THREE.ConeGeometry(0.035 + (i % 3) * 0.012, 0.24 + (i % 4) * 0.09, 5).translate(0, 0.1, 0), glow(0x8a4dff, 1.5), Math.cos(an) * r, 0, Math.sin(an) * r, Math.sin(an) * 0.4, an, -Math.cos(an) * 0.4)
    }
    for (let i = 0; i < 3; i++) {
      const an = i / 3 * Math.PI * 2
      add(g, box(0.03, 0.5, 0.03), m.dark, Math.cos(an) * 0.36, 0, Math.sin(an) * 0.36, Math.sin(an) * -0.35, 0, Math.cos(an) * 0.35)
    }
    const ring = add(g, new THREE.TorusGeometry(0.22, 0.018, 8, 40), m.hull, 0, 0.46, 0, Math.PI / 2)
    const r2 = add(g, new THREE.TorusGeometry(0.16, 0.006, 8, 40), glow(0xc9a0ff, 3), 0, 0.46, 0, Math.PI / 2)
    void ring
    return (t) => {
      r2.position.y = 0.3 + Math.sin(t) * 0.14
    }
  },
  'bld:antimatter-collector'(g) {
    const m = materials()
    for (let i = 0; i < 3; i++) add(g, new THREE.TorusGeometry(0.3 - i * 0.06, 0.02, 8, 48), m.hull, 0, 0.1 + i * 0.16, 0, Math.PI / 2)
    for (let i = 0; i < 4; i++) {
      const an = i / 4 * Math.PI * 2
      add(g, box(0.03, 0.5, 0.03), m.dark, Math.cos(an) * 0.28, 0, Math.sin(an) * 0.28, -Math.sin(an) * 0.28, 0, Math.cos(an) * -0.28)
    }
    const core = add(g, new THREE.SphereGeometry(0.07, 20, 14), glow(0xff4d9d, 4), 0, 0.3)
    return t => core.scale.setScalar(0.85 + 0.2 * Math.sin(t * 3))
  },
  'bld:listening-post'(g, a) {
    const m = materials()
    add(g, new THREE.CylinderGeometry(0.06, 0.08, 0.3, 12), m.hull)
    const head = new THREE.Group()
    head.position.y = 0.24
    add(head, new THREE.SphereGeometry(0.34, 32, 10, 0, Math.PI * 2, 0, 0.9).rotateX(Math.PI).translate(0, 0.34, 0), dishMat())
    add(head, cyl(0.006, 0.012, 0.24, 8), m.dark, 0, 0)
    add(head, new THREE.SphereGeometry(0.024, 10, 8), glow(a, 4), 0, 0.25)
    head.rotation.x = 0.5
    g.add(head)
    for (const s of [-1, 1]) add(g, new THREE.BoxGeometry(0.46, 0.008, 0.14), m.panel, s * 0.36, -0.04, 0)
    return (t) => {
      head.rotation.y = t * 0.3
    }
  },
  'bld:orbital-dock'(g, a) {
    const m = materials()
    add(g, new THREE.CylinderGeometry(0.07, 0.07, 0.6, 16), m.hull)
    const ring = new THREE.Group()
    add(ring, new THREE.TorusGeometry(0.36, 0.04, 12, 64), m.hull, 0, 0, 0, Math.PI / 2)
    add(ring, new THREE.TorusGeometry(0.36, 0.012, 8, 64), glow(a, 1.3), 0, 0.045, 0, Math.PI / 2)
    for (let i = 0; i < 4; i++) add(ring, new THREE.BoxGeometry(0.34, 0.03, 0.04), m.dark, Math.cos(i * Math.PI / 2) * 0.2, 0, Math.sin(i * Math.PI / 2) * 0.2, 0, -i * Math.PI / 2)
    g.add(ring)
    for (const s of [-1, 1]) add(g, new THREE.BoxGeometry(0.5, 0.008, 0.16), m.panel, 0, s * 0.27, 0)
    add(g, new THREE.SphereGeometry(0.05, 16, 12), glow(a, 2.8), 0, 0.34)
    const ship = new THREE.Group()
    add(ship, new THREE.ConeGeometry(0.035, 0.2, 8).rotateX(Math.PI / 2), m.hull)
    add(ship, new THREE.SphereGeometry(0.02, 10, 8), glow(0x7fd0ff, 5), 0, 0, -0.11)
    g.add(ship)
    return (t) => {
      ring.rotation.y = t * 0.3
      const k = t * 0.35
      ship.position.set(Math.cos(k) * 0.75, Math.sin(k * 2) * 0.12, Math.sin(k) * 0.5)
      ship.rotation.y = Math.atan2(-Math.sin(k) * 0.75, Math.cos(k) * 0.5)
    }
  }
}

export function buildNode(nodeId: string, district: DistrictType | string): Animated {
  const g = new THREE.Group() as Animated
  const accent = ACCENT[district] ?? 0xffffff
  const tick = (BUILDERS[nodeId] ?? BUILDERS['bld:assembler']!)(g, accent)
  const size = new THREE.Box3().setFromObject(g)
  g.userData = { tick, height: size.max.y }
  return g
}

/** A node split into merged static parts (instanced planet-wide) and the few meshes that move. */
export interface Split { statics: Array<{ geo: THREE.BufferGeometry, mat: THREE.Material }>, makeMoving: () => Animated | null }
const splits = new Map<string, Split>()
export function plain(geo: THREE.BufferGeometry) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone()
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k)
  return g
}
export function mergeByMaterial(root: THREE.Object3D, keep: (o: THREE.Mesh, i: number) => boolean = () => true) {
  root.updateMatrixWorld(true)
  const by = new Map<THREE.Material, THREE.BufferGeometry[]>()
  let i = -1
  root.traverse((o) => {
    const me = o as THREE.Mesh
    if (!me.isMesh || !keep(me, ++i)) return
    const list = by.get(me.material as THREE.Material) ?? []
    list.push(plain(me.geometry).applyMatrix4(me.matrixWorld))
    by.set(me.material as THREE.Material, list)
  })
  return [...by].map(([mat, geos]) => ({ mat, geo: mergeGeometries(geos)! }))
}
export function splitNode(id: string, type: string): Split {
  const key = `${id}|${type}`
  const hit = splits.get(key)
  if (hit) return hit
  const pose = (t: number) => {
    const g = buildNode(id, type)
    g.userData.tick?.(t)
    g.updateMatrixWorld(true)
    const ms: string[] = []
    g.traverse(o => (o as THREE.Mesh).isMesh && ms.push(o.matrixWorld.elements.map(v => v.toFixed(5)).join()))
    return { g, ms }
  }
  const a = pose(0.2), b = pose(1.7)
  const moves = a.ms.map((m, i) => m !== b.ms[i])
  const out: Split = {
    statics: mergeByMaterial(a.g, (_, i) => !moves[i]),
    makeMoving() {
      if (!moves.some(Boolean)) return null
      const g = buildNode(id, type)
      const drop: THREE.Object3D[] = []
      let i = -1
      g.traverse((o) => {
        const me = o as THREE.Mesh
        if (!me.isMesh) return
        if (!moves[++i]) drop.push(me)
        me.castShadow = false
      })
      drop.forEach(o => o.removeFromParent())
      return g
    }
  }
  splits.set(key, out)
  return out
}

/** Small city blocks that fill in around a district as it grows. */
const TONES = [0x6d7680, 0x565f6a, 0x868c93, 0x39444f, 0x665e54, 0x9aa0a6, 0x46525e].map(c => new THREE.Color(c))
export interface Block { x: number, z: number, w: number, d: number, h: number, tone: THREE.Color }
export function cityBlocks(count: number, seed: number, avoid: THREE.Vector2[]): Block[] {
  let s = seed
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const out: Block[] = []
  const taken = new Set<string>()
  const G = 0.052
  const hub = new THREE.Vector2((rnd() - 0.5) * 0.5, (rnd() - 0.5) * 0.5)
  for (let i = 0; i < count * 6 && out.length < count; i++) {
    const a = rnd() * Math.PI * 2
    const d = 0.1 + Math.sqrt(rnd()) * 0.62
    const gx = Math.round(Math.cos(a) * d / G), gz = Math.round(Math.sin(a) * d / G)
    // Avenues stay free; everything else snaps to a street grid so it reads as a city.
    if (gx % 7 === 0 || gz % 7 === 0 || taken.has(`${gx},${gz}`)) continue
    const x = gx * G, z = gz * G
    if (avoid.some(p => Math.hypot(p.x - x, p.y - z) < 0.25)) continue
    taken.add(`${gx},${gz}`)
    const core = Math.max(0, 1 - Math.hypot(x - hub.x, z - hub.y) / 0.42)
    const tall = rnd() ** 3
    out.push({ x, z, w: G * (0.66 + rnd() * 0.26), d: G * (0.66 + rnd() * 0.26), h: 0.016 + 0.035 * rnd() + tall * (0.06 + 0.5 * core * core) + 0.05 * core, tone: TONES[Math.floor(rnd() * TONES.length)]! })
  }
  return out
}

export function disposeBuildingAssets() {
  if (mats) Object.values(mats).forEach(m => m.dispose())
  mats = null
  glowCache.forEach(m => m.dispose())
  glowCache.clear()
}
