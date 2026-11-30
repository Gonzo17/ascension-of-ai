// PROTOTYPE — throwaway. Procedural ships, length ≈ 1, nose towards +Z. One merged mesh per material.
import * as THREE from 'three'
import { glow, materials, mergeByMaterial } from './buildings'

const V = THREE.Vector3
/** Length in system units (a medium planet has radius 9.6) — readable, not realistic. */
export const SHIP_LEN: Record<string, number> = {
  'unit:probe': 0.55, 'unit:colony-ship': 2.4, 'unit:star-constructor': 2.6, 'unit:frigate': 1.25, 'unit:dreadnought': 3.8, 'unit:planet-cracker': 5.6, 'unit:freighter': 1.4, 'unit:shuttle': 0.3
}
let mats: ReturnType<typeof make> | null = null
function make() {
  const std = (color: number, metalness: number, roughness: number, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, metalness, roughness, flatShading: true, ...extra })
  return { hull: std(0x8f979f, 0.4, 0.55), plate: std(0x565f6b, 0.6, 0.5), dark: std(0x1c2028, 0.6, 0.55), rust: std(0x8a5a38, 0.4, 0.6), teal: std(0x2f6b70, 0.4, 0.55), amber: std(0xb48a3c, 0.4, 0.5) }
}
export const shipMaterials = () => (mats ??= make())

/** Octagonal hull swept along z through [z, halfWidth, top, bottom] stations. */
function loft(st: Array<[number, number, number, number]>) {
  const ring = ([z, w, t, b]: [number, number, number, number]) => {
    const c = 0.55
    return [[w, t * (1 - c)], [w * c, t], [-w * c, t], [-w, t * (1 - c)], [-w, -b * (1 - c)], [-w * c, -b], [w * c, -b], [w, -b * (1 - c)]].map(([x, y]) => [x!, y!, z] as [number, number, number])
  }
  const pos: number[] = []
  const rings = st.map(ring)
  for (let i = 0; i < rings.length - 1; i++) {
    for (let k = 0; k < 8; k++) {
      const a = rings[i]![k]!, b = rings[i]![(k + 1) % 8]!, c = rings[i + 1]![k]!, d = rings[i + 1]![(k + 1) % 8]!
      pos.push(...a, ...c, ...b, ...b, ...c, ...d)
    }
  }
  for (const [r, flip] of [[rings[0]!, false], [rings[rings.length - 1]!, true]] as const) {
    for (let k = 1; k < 7; k++) pos.push(...(flip ? [r[0]!, r[k + 1]!, r[k]!] : [r[0]!, r[k]!, r[k + 1]!]).flat())
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2))
  g.computeVertexNormals()
  return g
}
const add = (g: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
  const mesh = new THREE.Mesh(geo, m)
  mesh.position.set(x, y, z)
  mesh.rotation.set(rx, ry, rz)
  g.add(mesh)
  return mesh
}
const B = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d)
const CZ = (a: number, b: number, h: number, s = 16) => new THREE.CylinderGeometry(a, b, h, s).rotateX(Math.PI / 2)
function greeble(g: THREE.Object3D, n: number, seed: number, at: (r: () => number) => [number, number, number], size = 0.02) {
  let s = seed
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647
  const m = shipMaterials()
  for (let i = 0; i < n; i++) {
    const [x, y, z] = at(r)
    add(g, B(size * (0.4 + r()), size * (0.3 + r() * 0.8), size * (0.6 + r() * 2.2)), r() > 0.5 ? m.plate : m.hull, x, y, z)
  }
}
const trailMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: { uC: { value: new THREE.Color(0x5fb8ff) } },
  vertexShader: 'varying float vK; varying float vF; void main(){ vK=uv.y; vec4 lp=vec4(position,1.); vec3 ln=normal;\n#ifdef USE_INSTANCING\n lp=instanceMatrix*lp; ln=mat3(instanceMatrix)*ln;\n#endif\n vec4 mv=modelViewMatrix*lp; vec3 n=normalize(normalMatrix*ln); vF=abs(dot(n,normalize(mv.xyz))); gl_Position=projectionMatrix*mv; }',
  fragmentShader: 'varying float vK; varying float vF; uniform vec3 uC; void main(){ float a=pow(clamp(vK,0.,1.),2.2)*pow(clamp(vF,0.,1.),1.5); gl_FragColor=vec4((uC*1.6+vec3(1.)*pow(clamp(vK,0.,1.),6.))*a,1.); }'
})
function engine(g: THREE.Object3D, x: number, y: number, z: number, r: number, len = 0.45, color = 0x8fd0ff) {
  const m = shipMaterials()
  add(g, CZ(r * 1.25, r * 1.05, r * 1.6, 14), m.dark, x, y, z + r * 0.6)
  add(g, CZ(r * 0.95, r * 0.95, 0.004, 14), glow(color, 5), x, y, z - r * 0.22)
  const t = add(g, new THREE.CylinderGeometry(r * 0.95, r * 0.15, len, 12, 1, true).rotateX(Math.PI / 2), trailMat, x, y, z - len / 2 - r * 0.2)
  t.renderOrder = 6
}

type Builder = (g: THREE.Group, accent: THREE.Material) => ((t: number) => void) | undefined
const BUILD: Record<string, Builder> = {
  'unit:frigate'(g, ac) {
    const m = shipMaterials()
    add(g, loft([[0.52, 0.006, 0.006, 0.006], [0.34, 0.05, 0.03, 0.02], [0.05, 0.085, 0.05, 0.04], [-0.3, 0.1, 0.062, 0.05], [-0.42, 0.07, 0.05, 0.045]]), m.hull)
    for (const s of [-1, 1]) {
      add(g, loft([[0.12, 0.012, 0.012, 0.012], [-0.1, 0.03, 0.026, 0.026], [-0.4, 0.032, 0.03, 0.03]]), m.plate, s * 0.24, -0.02, 0)
      add(g, B(0.2, 0.014, 0.16), m.plate, s * 0.15, -0.01, -0.2, 0, s * 0.35, 0)
      add(g, B(0.01, 0.012, 0.22), ac, s * 0.272, -0.02, -0.18)
      engine(g, s * 0.24, -0.02, -0.4, 0.024, 0.3)
      add(g, CZ(0.005, 0.005, 0.24, 6), m.dark, s * 0.24, -0.02, 0.2)
    }
    add(g, B(0.05, 0.045, 0.1), m.plate, 0, 0.075, -0.16)
    add(g, B(0.052, 0.01, 0.06), materials().tower, 0, 0.088, -0.12)
    add(g, B(0.03, 0.006, 0.3), ac, 0, 0.052, 0.08, 0.1)
    engine(g, 0, 0, -0.42, 0.042, 0.45)
    greeble(g, 26, 77, r => [(r() - 0.5) * 0.12, 0.048 + r() * 0.012, -0.36 + r() * 0.5], 0.018)
    return undefined
  },
  'unit:dreadnought'(g, ac) {
    const m = shipMaterials()
    const win = materials().tower
    // Split prow around a spinal cannon.
    for (const s of [-1, 1]) {
      add(g, loft([[0.5, 0.01, 0.018, 0.014], [0.36, 0.028, 0.034, 0.026], [0.08, 0.05, 0.052, 0.04], [-0.06, 0.055, 0.056, 0.045]]), m.hull, s * 0.062, 0, 0)
      add(g, B(0.006, 0.012, 0.34), ac, s * 0.112, 0.016, 0.18, 0, s * -0.06, 0)
      add(g, loft([[0.02, 0.012, 0.02, 0.02], [-0.16, 0.035, 0.03, 0.04], [-0.42, 0.04, 0.034, 0.045]]), m.plate, s * 0.17, -0.02, 0)
      add(g, B(0.1, 0.02, 0.2), m.plate, s * 0.12, -0.01, -0.26)
      add(g, B(0.012, 0.018, 0.26), win, s * 0.208, -0.018, -0.28)
      engine(g, s * 0.17, -0.025, -0.43, 0.03, 0.3)
      engine(g, s * 0.06, 0.03, -0.47, 0.036, 0.42)
      for (let i = 0; i < 4; i++) {
        const z = 0.2 - i * 0.12
        add(g, new THREE.CylinderGeometry(0.02, 0.024, 0.016, 10), m.plate, s * 0.07, 0.06, z)
        add(g, B(0.026, 0.014, 0.03), m.dark, s * 0.07, 0.073, z)
        for (const k of [-1, 1]) add(g, CZ(0.003, 0.003, 0.06, 5), m.dark, s * 0.07 + k * 0.006, 0.074, z + 0.04)
      }
      for (let i = 0; i < 5; i++) add(g, B(0.02, 0.05, 0.05), m.dark, s * 0.128, -0.02, -0.1 - i * 0.06)
    }
    add(g, CZ(0.012, 0.016, 0.5, 10), m.dark, 0, 0, 0.2)
    for (let i = 0; i < 6; i++) add(g, new THREE.TorusGeometry(0.022, 0.004, 6, 16), glow(0xff5f3a, 2), 0, 0, 0.06 + i * 0.07)
    add(g, new THREE.SphereGeometry(0.014, 10, 8), glow(0xff7a4a, 5), 0, 0, 0.46)
    add(g, loft([[0.0, 0.07, 0.05, 0.05], [-0.14, 0.115, 0.075, 0.07], [-0.4, 0.12, 0.08, 0.075], [-0.48, 0.09, 0.06, 0.055]]), m.hull)
    add(g, loft([[-0.14, 0.03, 0.03, 0.02], [-0.24, 0.05, 0.06, 0.02], [-0.38, 0.045, 0.06, 0.02]]), m.plate, 0, 0.09, 0)
    add(g, B(0.05, 0.1, 0.05), m.hull, 0, 0.17, -0.31)
    add(g, B(0.12, 0.022, 0.03), win, 0, 0.21, -0.3)
    add(g, B(0.004, 0.12, 0.004), m.dark, 0.012, 0.27, -0.31)
    add(g, B(0.1, 0.012, 0.16), glow(0x4fb8ff, 1.6), 0, -0.072, -0.22)
    add(g, B(0.1, 0.01, 0.05), ac, 0, 0.152, -0.22)
    engine(g, 0, -0.03, -0.48, 0.045, 0.55)
    greeble(g, 120, 4711, r => [(r() - 0.5) * 0.21, 0.066 + r() * 0.02, -0.44 + r() * 0.4], 0.016)
    greeble(g, 70, 991, r => [(r() - 0.5) * 0.2, -0.068 - r() * 0.012, -0.44 + r() * 0.4], 0.016)
    return undefined
  },
  'unit:planet-cracker'(g, ac) {
    const m = shipMaterials()
    add(g, new THREE.TorusGeometry(0.26, 0.032, 10, 48), m.hull, 0, 0, 0.18)
    add(g, new THREE.TorusGeometry(0.26, 0.009, 8, 64), glow(0xff3a20, 2.4), 0, 0, 0.215)
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2
      const c = Math.cos(a), s = Math.sin(a)
      const claw = new THREE.Group()
      claw.rotation.z = a
      add(claw, loft([[0.5, 0.008, 0.008, 0.008], [0.34, 0.022, 0.03, 0.022], [0.14, 0.03, 0.04, 0.03], [0.04, 0.02, 0.02, 0.02]]), m.plate, 0.26, 0, 0, 0, -0.34, 0)
      add(claw, B(0.22, 0.02, 0.03), m.dark, 0.15, 0, 0.16)
      add(claw, B(0.006, 0.05, 0.12), ac, 0.3, 0, 0.18)
      g.add(claw)
      add(g, CZ(0.014, 0.014, 0.4, 8), m.dark, c * 0.1, s * 0.1, -0.1)
    }
    add(g, loft([[0.24, 0.05, 0.05, 0.05], [0.0, 0.085, 0.085, 0.085], [-0.3, 0.11, 0.1, 0.1], [-0.46, 0.08, 0.08, 0.08]]), m.hull)
    for (let i = 0; i < 5; i++) add(g, new THREE.TorusGeometry(0.1 + (i % 2) * 0.012, 0.014, 6, 32), m.plate, 0, 0, 0.1 - i * 0.1)
    const core = add(g, new THREE.SphereGeometry(0.05, 24, 16), glow(0xff4020, 5), 0, 0, 0.36)
    add(g, new THREE.ConeGeometry(0.03, 0.14, 12).rotateX(Math.PI / 2), glow(0xff6a3a, 3), 0, 0, 0.28)
    for (let i = 0; i < 4; i++) engine(g, Math.cos(i * 1.571 + 0.78) * 0.055, Math.sin(i * 1.571 + 0.78) * 0.055, -0.46, 0.034, 0.4, 0xff9a6a)
    greeble(g, 90, 313, (r) => {
      const a = r() * 6.28
      return [Math.cos(a) * 0.1, Math.sin(a) * 0.1, -0.4 + r() * 0.5]
    }, 0.022)
    return t => core.scale.setScalar(0.9 + 0.25 * Math.sin(t * 3))
  },
  'unit:colony-ship'(g, ac) {
    const m = shipMaterials()
    add(g, CZ(0.022, 0.022, 0.86, 10), m.plate, 0, 0, 0)
    add(g, loft([[0.5, 0.02, 0.02, 0.02], [0.42, 0.06, 0.05, 0.05], [0.32, 0.06, 0.05, 0.05]]), m.hull)
    add(g, B(0.08, 0.014, 0.02), materials().tower, 0, 0.04, 0.43)
    const ring = new THREE.Group()
    ring.position.z = 0.1
    add(ring, new THREE.TorusGeometry(0.22, 0.04, 10, 48), m.hull)
    add(ring, new THREE.TorusGeometry(0.262, 0.004, 4, 48), materials().tower)
    for (const s of [-1, 1]) add(ring, new THREE.TorusGeometry(0.22, 0.012, 6, 48), glow(0x9fe0b0, 0.9), 0, 0, s * 0.036)
    for (let i = 0; i < 4; i++) add(ring, B(0.4, 0.02, 0.02), m.plate, 0, 0, 0, 0, 0, i * Math.PI / 4)
    g.add(ring)
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + 0.78
      add(g, new THREE.SphereGeometry(0.075, 16, 12), m.hull, Math.cos(a) * 0.1, Math.sin(a) * 0.1, -0.2)
      add(g, B(0.02, 0.02, 0.12), ac, Math.cos(a) * 0.178, Math.sin(a) * 0.178, -0.2, 0, 0, a)
    }
    add(g, CZ(0.09, 0.07, 0.12, 12), m.plate, 0, 0, -0.38)
    for (const s of [-1, 1]) engine(g, s * 0.05, 0, -0.45, 0.04, 0.4)
    return (t) => {
      ring.rotation.z = t * 0.5
    }
  },
  'unit:star-constructor'(g, ac) {
    const m = shipMaterials()
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) add(g, B(0.02, 0.02, 0.8), m.amber, x * 0.12, y * 0.09, 0)
    for (let i = 0; i < 6; i++) {
      add(g, B(0.26, 0.014, 0.014), m.plate, 0, 0.09, -0.36 + i * 0.15)
      add(g, B(0.26, 0.014, 0.014), m.plate, 0, -0.09, -0.36 + i * 0.15)
      add(g, B(0.014, 0.18, 0.014), m.plate, -0.12, 0, -0.36 + i * 0.15)
      add(g, B(0.014, 0.18, 0.014), m.plate, 0.12, 0, -0.36 + i * 0.15)
    }
    for (let i = 0; i < 7; i++) add(g, new THREE.CylinderGeometry(0.085, 0.085, 0.02, 6).rotateX(Math.PI / 2), i % 2 ? materials().panel : m.dark, 0, 0, -0.22 + i * 0.06)
    add(g, loft([[-0.3, 0.09, 0.08, 0.08], [-0.5, 0.08, 0.07, 0.07]]), m.hull)
    add(g, B(0.1, 0.05, 0.1), m.hull, 0, 0.13, 0.3)
    add(g, B(0.102, 0.016, 0.06), materials().tower, 0, 0.14, 0.33)
    add(g, B(0.06, 0.008, 0.16), ac, 0, 0.16, 0.28)
    const arms: THREE.Group[] = []
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Group()
      const a = i * Math.PI / 2 + 0.78
      arm.position.set(Math.cos(a) * 0.15, Math.sin(a) * 0.12, 0.4)
      add(arm, B(0.016, 0.016, 0.26), m.amber, 0, 0, 0.12)
      add(arm, new THREE.SphereGeometry(0.014, 8, 6), glow(0x9fe8ff, 6), 0, 0, 0.26)
      g.add(arm)
      arms.push(arm)
    }
    for (const s of [-1, 1]) engine(g, s * 0.05, 0, -0.5, 0.034, 0.3, 0xffd08a)
    return t => arms.forEach((x, i) => x.rotation.set(Math.sin(t * 1.3 + i * 2) * 0.4, Math.cos(t * 1.1 + i) * 0.4, 0))
  },
  'unit:probe'(g) {
    const m = shipMaterials()
    add(g, new THREE.OctahedronGeometry(0.13), m.hull)
    add(g, new THREE.SphereGeometry(0.24, 24, 8, 0, 6.283, 0, 0.9).rotateX(-Math.PI / 2).translate(0, 0, -0.1), m.hull, 0, 0, 0.42, Math.PI)
    for (const s of [-1, 1]) add(g, B(0.44, 0.008, 0.16), materials().panel, s * 0.36, 0, 0)
    add(g, CZ(0.004, 0.004, 0.6, 6), m.dark, 0, 0, -0.3)
    engine(g, 0, 0, -0.14, 0.04, 0.3)
    return undefined
  },
  'unit:freighter'(g) {
    const m = shipMaterials()
    add(g, B(0.04, 0.04, 0.8), m.plate)
    add(g, loft([[0.5, 0.04, 0.03, 0.03], [0.4, 0.08, 0.06, 0.05], [0.3, 0.08, 0.06, 0.05]]), m.hull)
    add(g, B(0.1, 0.016, 0.02), materials().tower, 0, 0.045, 0.4)
    const cs = [m.rust, m.teal, m.amber, m.plate]
    for (let i = 0; i < 5; i++) for (const [k, [x, y]] of ([[-0.07, 0.06], [0.07, 0.06], [-0.07, -0.06], [0.07, -0.06]] as const).entries()) add(g, B(0.11, 0.1, 0.105), cs[(i * 3 + k * 5) % 4]!, x, y, 0.2 - i * 0.115)
    add(g, loft([[-0.34, 0.1, 0.08, 0.08], [-0.48, 0.08, 0.07, 0.07]]), m.hull)
    for (const s of [-1, 1]) engine(g, s * 0.045, 0, -0.48, 0.034, 0.5, 0xffc98a)
    return undefined
  },
  'unit:shuttle'(g) {
    const m = shipMaterials()
    add(g, loft([[0.5, 0.04, 0.02, 0.04], [0.2, 0.18, 0.12, 0.1], [-0.4, 0.2, 0.16, 0.1]]), m.hull)
    for (const s of [-1, 1]) add(g, B(0.3, 0.03, 0.26), m.plate, s * 0.26, -0.02, -0.22, 0, s * 0.4, 0)
    engine(g, 0, 0.02, -0.42, 0.12, 0.9, 0xffc080)
    return undefined
  }
}

const protos = new Map<string, Array<{ geo: THREE.BufferGeometry, mat: THREE.Material }>>()
const accents = new Map<string, THREE.MeshStandardMaterial>()
export type Ship = THREE.Group & { userData: { tick?: (t: number) => void } }
export function makeShip(def: string, color = '#9fb4cc'): Ship {
  let ac = accents.get(color)
  if (!ac) accents.set(color, ac = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.5 }))
  const src = new THREE.Group() as Ship
  const tick = (BUILD[def] ?? BUILD['unit:frigate']!)(src, ac)
  const out = new THREE.Group() as Ship
  if (tick) {
    // Moving ships keep their moving parts: merge everything else per pose group.
    out.add(src)
    out.userData.tick = tick
    const top = new THREE.Group()
    const solid = src.children.filter(c => (c as THREE.Mesh).isMesh && (c as THREE.Mesh).material !== trailMat && !(c as THREE.Mesh).userData.keep)
    const anim = new Set<THREE.Object3D>()
    const pose = solid.map(c => c.scale.x + c.rotation.x)
    tick(0.7)
    solid.forEach((c, i) => (Math.abs(c.scale.x + c.rotation.x - pose[i]!) > 1e-5) && anim.add(c))
    solid.filter(c => !anim.has(c)).forEach(c => top.add(c))
    for (const p of mergeByMaterial(top)) {
      const me = new THREE.Mesh(p.geo, p.mat)
      out.add(me)
    }
  } else {
    const key = `${def}|${color}`
    let parts = protos.get(key)
    if (!parts) protos.set(key, parts = mergeByMaterial(src))
    for (const p of parts) out.add(new THREE.Mesh(p.geo, p.mat))
  }
  out.traverse((o) => {
    const me = o as THREE.Mesh
    if (!me.isMesh) return
    if (me.material === trailMat) {
      me.renderOrder = 6
      me.name = 'trail'
    } else me.castShadow = me.receiveShadow = true
  })
  return out
}
export function shipParts(def: string) {
  makeShip(def)
  return protos.get(`${def}|#9fb4cc`)!
}

/** Formation offsets (x, y, z in system units): capital ships in the middle, escorts in a wedge. */
export function formation(defs: string[]) {
  const order = ['unit:dreadnought', 'unit:planet-cracker', 'unit:star-constructor', 'unit:colony-ship', 'unit:frigate', 'unit:probe']
  const sorted = defs.map((d, i) => ({ d, i })).sort((a, b) => order.indexOf(a.d) - order.indexOf(b.d))
  const out: THREE.Vector3[] = []
  let big = 0, small = 0
  for (const { d, i } of sorted) {
    const len = SHIP_LEN[d] ?? 1.2
    if (len > 2) {
      const row = Math.ceil(big / 2)
      out[i] = new V((big % 2 ? 1 : -1) * row * 3.1, [0, 0.7, -0.5, 1.6][big % 4]!, -row * 1.5 - (d === 'unit:planet-cracker' ? 3.5 : 0))
      big++
    } else {
      const row = Math.floor(small / 2) + 1
      out[i] = new V((small % 2 ? 1 : -1) * (0.9 + row * 1.35), 0.9 - (small % 4) * 0.6, 3.4 - row * 1.5)
      small++
    }
  }
  const r = Math.max(1.6, ...out.map((p, i) => p.length() + (SHIP_LEN[defs[i]!] ?? 1) * 0.4))
  return { offsets: out, radius: r }
}
