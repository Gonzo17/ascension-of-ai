// PROTOTYPE — throwaway. One continuous world: universe → galaxy → system → planet → surface.
// A single "zoom" value z (0..4) drives camera distance (log scale) and focus; levels never cut.
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { ATMO_FRAG, CLOUD_FRAG, CORONA_FRAG, NOISE, PLANET_FRAG, PLANET_VERT, POINTS_FRAG, POINTS_VERT, QUAD_VERT, SKY_FRAG, SKY_VERT, SUN_FRAG } from './shaders'
import { makeGalaxy } from './galaxy'
import { Surface } from './surface'
import type { Placement } from './surface'
import { TYPE_INDEX, frameOf, hash, radiusOf, tileFreq } from './layout'
import { hexSphere } from './hexsphere'
import { buildDyson, buildFortress, buildMatrioshka, buildShipyard, R_DYSON } from './mega'
import type { Mega } from './mega'
import { FleetModel, Freighters, LaneTraffic, groupFleets, lanePoint } from './fleets'
import type { GameSnapshot, Planet } from '~~/shared/types/game'

const V = THREE.Vector3
export type Path = { galaxy?: string, system?: string, planet?: string }
export interface View { z: number, level: number, path: Path }
export interface Callbacks {
  onView: (v: View) => void
  onHoverSlot: (i: number | null) => void
  onClickSlot: (i: number) => boolean
}

const R_GALAXY = 21000
const R_SUN = 30
const DIST = { universe: 152000, galaxy: 34000, system: 690 }
const ATMO_OF: Record<Planet['type'], [number, number, number, number, number]> = {
  'terrestrial': [0.28, 0.56, 1, 1, 0.02], 'oceanic': [0.2, 0.66, 1, 1.15, 0.026], 'desert': [0.95, 0.56, 0.32, 0.55, 0.016],
  'barren': [0.5, 0.5, 0.55, 0.06, 0.008], 'gas-giant': [0.95, 0.78, 0.55, 0.55, 0.014], 'ice-giant': [0.4, 0.75, 1, 0.8, 0.018]
}
const SUN_TINTS = [[1, 0.72, 0.36], [1, 0.5, 0.25], [0.75, 0.86, 1], [1, 0.85, 0.6]]
const SKIES: Array<[number[], number[]]> = [
  [[0.015, 0.03, 0.085], [0.11, 0.035, 0.075]], [[0.05, 0.015, 0.02], [0.11, 0.05, 0.02]], [[0.01, 0.045, 0.06], [0.025, 0.04, 0.11]], [[0.035, 0.015, 0.075], [0.02, 0.07, 0.085]]
]
export const OWNER_COLORS = ['#4ade80', '#f87171', '#fbbf24', '#c084fc']

const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
const sstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export type NodeKind = 'planet' | 'star' | 'fleet' | 'station'
interface PlanetNode {
  id: string
  kind: NodeKind
  name: string
  planet: Planet
  local: THREE.Vector3
  R: number
  group: THREE.Group
  uniforms: Record<string, THREE.IUniform>
  /** Live view anchor on the globe (moves when you drag it). */
  capDir: THREE.Vector3
  camTangent: THREE.Vector3
  base: { a: THREE.Vector3, t: THREE.Vector3 }
  q: THREE.Quaternion
  qT: THREE.Quaternion
  sun: THREE.Vector3
  type: number
  body: THREE.Object3D | null
  move?: (t: number) => void
  tick?: (t: number, dt: number) => void
}
interface Label { el: HTMLElement, level: number, path: Path, pos: () => THREE.Vector3 | null, radius: () => number, fleet: boolean }

export async function createMap(host: HTMLElement, labelHost: HTMLElement, snapshot: GameSnapshot, cb: Callbacks) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75))
  renderer.localClippingEnabled = true
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  host.appendChild(renderer.domElement)

  const bg = new THREE.Scene()
  bg.background = new THREE.Color(0x010207)
  const fg = new THREE.Scene()
  const camBg = new THREE.PerspectiveCamera(42, 1, 1, 4e5)
  const cam = new THREE.PerspectiveCamera(42, 1, 1, 4e3)
  const world = new THREE.Group()
  bg.add(world)
  const sysRoot = new THREE.Group()
  fg.add(sysRoot)
  const pmrem = new THREE.PMREMGenerator(renderer)
  fg.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  fg.environmentIntensity = 0.16
  const sunLight = new THREE.DirectionalLight(0xfff0dc, 1.75 * Math.PI)
  sunLight.castShadow = true
  sunLight.shadow.mapSize.set(4096, 4096)
  fg.add(sunLight, sunLight.target)
  // Seen from afar every object is lit from its own side of the sun; close up the shadowed light takes over.
  const sunPoint = new THREE.PointLight(0xfff0dc, 0, 0, 0)
  fg.add(sunPoint)

  const time = { value: 0 }
  const uPix = { value: 1 }

  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 })
  const composer = new EffectComposer(renderer, target)
  const p1 = new RenderPass(bg, camBg)
  const p2 = new RenderPass(fg, cam)
  p2.clear = false
  p2.clearDepth = true
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.55, 0.65, 0.9)
  composer.addPass(p1)
  composer.addPass(p2)
  // A single NaN pixel would be smeared across the screen by the bloom blur.
  composer.addPass(new ShaderPass({ uniforms: { tDiffuse: { value: null } }, vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }', fragmentShader: 'varying vec2 vUv; uniform sampler2D tDiffuse; void main(){ vec4 c=texture2D(tDiffuse,vUv); bool bad=any(isnan(c))||any(isinf(c)); gl_FragColor=bad?vec4(0.,0.,0.,1.):vec4(clamp(c.rgb,0.,40.),1.); }' }))
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

  // ── Positions (real snapshot topology, spread out for the 3D world) ──
  const galaxies = snapshot.galaxies
  const galaxyPos = new Map<string, THREE.Vector3>()
  const galaxyQuat = new Map<string, THREE.Quaternion>()
  galaxies.forEach((g, i) => {
    const s = 1300
    galaxyPos.set(g.id, new V((g.location.x - 50) * s, [2000, -7000, 5000, -3000, 0][i % 5]!, (g.location.y - 50) * s))
    const tilts = [[0.12, 0, 0.1], [0.5, 1, -0.35], [-0.45, 2, 0.4], [0.3, 0.4, 0.55], [-0.2, 1.7, -0.25]][i % 5]!
    galaxyQuat.set(g.id, new THREE.Quaternion().setFromEuler(new THREE.Euler(tilts[0], tilts[1], tilts[2])))
  })
  const SPOTS = [[-0.4, 0.3], [0.08, -0.46], [0.52, 0.2], [0, 0]]
  const sysPos = new Map<string, THREE.Vector3>()
  galaxies.forEach(g => g.solarSystems.forEach((id, k) => {
    const s = g.solarSystems.length === 1 ? [0.3, 0.12] : SPOTS[k]!
    sysPos.set(id, new V(s[0]! * R_GALAXY, 0, s[1]! * R_GALAXY).applyQuaternion(galaxyQuat.get(g.id)!).add(galaxyPos.get(g.id)!))
  }))
  const galaxyOf = (sys: string) => galaxies.find(g => g.solarSystems.includes(sys as never))!.id
  const ownerColor = (owner: string) => {
    const i = snapshot.players.findIndex(p => p.id === owner)
    return i < 0 ? null : OWNER_COLORS[i]!
  }

  // ── Universe + galaxies ──
  const photoIndex = [0, 1, 2, 3, 4]
  const built = await Promise.all(galaxies.map((g, i) => makeGalaxy(R_GALAXY * (g.id.includes('frontier') ? 0.8 : 1), g.id.includes('frontier') ? 4 : photoIndex[i]!, i === 0 ? 110000 : 52000, { uPix })))
  built.forEach((b, i) => {
    b.group.position.copy(galaxyPos.get(galaxies[i]!.id)!)
    b.group.quaternion.copy(galaxyQuat.get(galaxies[i]!.id)!)
    world.add(b.group)
  })

  // Deep field: thousands of distant galaxies as tiny smudges.
  {
    const n = 9000
    const p = new Float32Array(n * 3), c = new Float32Array(n * 3), s = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const d = new V().randomDirection().multiplyScalar(220000 + Math.random() * 60000)
      d.toArray(p, i * 3)
      const w = Math.random()
      c.set(w < 0.35 ? [1, 0.7, 0.45] : w < 0.8 ? [0.8, 0.85, 1] : [0.5, 0.65, 1], i * 3)
      s[i] = 120 + Math.pow(Math.random(), 10) * 1500
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(p, 3))
    g.setAttribute('aColor', new THREE.BufferAttribute(c, 3))
    g.setAttribute('aSize', new THREE.BufferAttribute(s, 1))
    const deep = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uPix, uGain: { value: 0.6 }, uSoft: { value: 0.3 }, uNear: { value: 1 }, uMin: { value: 1.2 }, uMax: { value: 7 } } }))
    deep.frustumCulled = false
    deep.renderOrder = -5
    bg.add(deep)
  }

  // Real nebula photos hang around the systems in the galaxy view.
  const loader = new THREE.TextureLoader()
  const nebTex = [0, 1, 5].map((i) => {
    const t = loader.load(`/systems/${i}.webp`)
    t.colorSpace = THREE.SRGBColorSpace
    return t
  })
  const nebulae: Array<{ mesh: THREE.Mesh, id: string }> = []
  const glares: Array<{ mesh: THREE.Mesh, id: string }> = []
  const billboard = (frag: string, uniforms: Record<string, THREE.IUniform>) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: frag, uniforms, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending }))
    m.frustumCulled = false
    return m
  }
  const sunTint = (id: string) => id === 'sys:lyra-reach' ? [1, 0.42, 0.18] : SUN_TINTS[id === 'sys:lyra' ? 0 : hash(id) % SUN_TINTS.length]!
  snapshot.systems.forEach((s) => {
    const neb = billboard(`varying vec2 vUv; uniform sampler2D uMap; uniform float uK; void main(){ vec2 p=vUv*2.-1.; float m=smoothstep(1.,.15,length(p)); vec3 c=texture2D(uMap,vUv).rgb; c=max(c-.07,0.); gl_FragColor=vec4(c*m*uK,1.); }`, { uMap: { value: nebTex[hash(s.id) % 3] }, uK: { value: 0 } })
    neb.scale.setScalar(2700)
    neb.position.copy(sysPos.get(s.id)!)
    world.add(neb)
    nebulae.push({ mesh: neb, id: s.id })
    const t = sunTint(s.id)
    const gl = billboard('varying vec2 vUv; uniform vec3 uTint; uniform float uK; void main(){ vec2 p=vUv*2.-1.; float r=length(p); float a=exp(-r*r*60.)*3.+exp(-r*7.)*.5; float cr=exp(-abs(p.x)*70.)*exp(-abs(p.y)*5.)+exp(-abs(p.y)*70.)*exp(-abs(p.x)*5.); a+=cr*.5; a*=smoothstep(1.,.5,r); gl_FragColor=vec4((uTint*a+exp(-r*r*300.)*2.)*uK,1.); }', { uTint: { value: new V(...t as [number, number, number]) }, uK: { value: 1 } })
    gl.position.copy(sysPos.get(s.id)!)
    world.add(gl)
    glares.push({ mesh: gl, id: s.id })
  })

  // Star lanes (inside galaxies) + gateways (between galaxies), from the real connections.
  const laneMats: LineMaterial[] = []
  const lanes = (pairs: Array<[THREE.Vector3, THREE.Vector3]>, color: number, width: number, dash: number) => {
    const pts: number[] = []
    const origin = pairs[0]?.[0].clone() ?? new V()
    for (const [a, b] of pairs) {
      const mid = a.clone().add(b).multiplyScalar(0.5)
      mid.y += a.distanceTo(b) * 0.07
      let prev = a
      for (let i = 1; i <= 24; i++) {
        const t = i / 24
        const q = a.clone().multiplyScalar((1 - t) ** 2).addScaledVector(mid, 2 * t * (1 - t)).addScaledVector(b, t * t)
        pts.push(prev.x - origin.x, prev.y - origin.y, prev.z - origin.z, q.x - origin.x, q.y - origin.y, q.z - origin.z)
        prev = q
      }
    }
    const geo = new LineSegmentsGeometry()
    geo.setPositions(pts)
    const mat = new LineMaterial({ color, linewidth: width, transparent: true, dashed: true, dashSize: dash, gapSize: dash * 0.7, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending })
    laneMats.push(mat)
    const l = new LineSegments2(geo, mat)
    l.computeLineDistances()
    l.position.copy(origin)
    l.frustumCulled = false
    world.add(l)
    return mat
  }
  const inPairs: Array<[THREE.Vector3, THREE.Vector3]> = []
  const gatePairs: Array<[THREE.Vector3, THREE.Vector3]> = []
  for (const s of snapshot.systems) for (const c of s.connections) {
    if (s.id >= c) continue
    const pair: [THREE.Vector3, THREE.Vector3] = [sysPos.get(s.id)!, sysPos.get(c)!]
    ;(galaxyOf(s.id) === galaxyOf(c) ? inPairs : gatePairs).push(pair)
  }
  const laneIn = lanes(inPairs, 0x7fc8ff, 2, 420)
  const laneGate = lanes(gatePairs, 0xffc27a, 1.6, 1100)

  const traffic = new LaneTraffic(sysPos, ownerColor, POINTS_VERT, POINTS_FRAG, uPix)
  world.add(traffic.points)
  traffic.sync(snapshot, snapshot.players[0]!.id, false)
  void lanePoint

  // ── Nebula sky, baked per system ──
  const cubeRT = new THREE.WebGLCubeRenderTarget(2048, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter })
  const skySrc = new THREE.Scene()
  const skyBakeMat = new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthTest: false, depthWrite: false, uniforms: { uA: { value: new V() }, uB: { value: new V() }, uAxis: { value: new V(0.25, 0.95, 0.15).normalize() }, uSeedF: { value: 1 } } })
  skySrc.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), skyBakeMat))
  const cubeCam = new THREE.CubeCamera(0.1, 50, cubeRT)
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 32), new THREE.ShaderMaterial({ side: THREE.BackSide, depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending, uniforms: { uMap: { value: cubeRT.texture }, uK: { value: 0 } }, vertexShader: SKY_VERT, fragmentShader: 'varying vec3 vDir; uniform samplerCube uMap; uniform float uK; void main(){ gl_FragColor=vec4(textureCube(uMap,vec3(-vDir.x,vDir.yz)).rgb*uK,1.); }' }))
  sky.renderOrder = -10
  sky.frustumCulled = false
  bg.add(sky)

  // ── Active solar system ──
  let sysId = ''
  let nodes: PlanetNode[] = []
  let surface: Surface | null = null
  let surfaceNode: PlanetNode | null = null
  let sunMats: THREE.ShaderMaterial[] = []
  let mega: { m: Mega, kind: 'dyson' | 'brain', build: number } | null = null
  let megaOverride: number | null = null
  let freight: Freighters | null = null
  let fleetNodes: PlanetNode[] = []
  let sunU: Record<string, THREE.IUniform> = {}
  const orbitLines: THREE.Mesh[] = []

  function clearSystem() {
    dropSurface()
    sysRoot.traverse((o) => {
      // Ships, buildings and standard materials are shared across systems; only drop what is ours.
      const m = o as THREE.Mesh
      if (m.material && (m.material as THREE.ShaderMaterial).isShaderMaterial && m.name !== 'trail') {
        ;(m.material as THREE.Material).dispose()
        if (!(m as THREE.InstancedMesh).isInstancedMesh) m.geometry?.dispose()
      }
    })
    sysRoot.clear()
    nodes = []
    fleetNodes = []
    mega = null
    megaOverride = null
    freight = null
    sunMats = []
    orbitLines.length = 0
  }

  function buildSystem(id: string) {
    if (id === sysId) return
    clearSystem()
    sysId = id
    const h = hash(id)
    const tint = new V(...sunTint(id) as [number, number, number])
    const [a, b] = SKIES[id === 'sys:lyra' ? 0 : h % SKIES.length]!
    skyBakeMat.uniforms.uA!.value.set(...a as [number, number, number])
    skyBakeMat.uniforms.uB!.value.set(...b as [number, number, number])
    skyBakeMat.uniforms.uSeedF!.value = (h % 97) / 7
    const tm = renderer.toneMapping
    renderer.toneMapping = THREE.NoToneMapping
    cubeCam.update(renderer, skySrc)
    renderer.toneMapping = tm

    sunU = { uTime: time, uTint: { value: tint }, uCam: { value: new V() }, uR: { value: 0.16 }, uGain: { value: 1 } }
    const sunMat = new THREE.ShaderMaterial({ vertexShader: PLANET_VERT, fragmentShader: SUN_FRAG, uniforms: sunU })
    const sun = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), sunMat)
    sun.scale.setScalar(R_SUN)
    const corona = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: CORONA_FRAG, uniforms: sunU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    corona.scale.setScalar(R_SUN / 0.16)
    corona.name = 'corona'
    sysRoot.add(sun, corona)
    sunMats = [sunMat]

    const sys = snapshot.systems.find(s => s.id === id)!
    const planets = snapshot.planets.filter(p => p.systemId === id && p.kind !== 'star')
    planets.forEach((p, k) => {
      const { orbit, an, local, sun: sunDir, capDir, camTangent, seed } = frameOf(p, k)
      const R = radiusOf(p)
      const type = TYPE_INDEX[p.type]
      const at = ATMO_OF[p.type]
      const owned = ownerColor(p.owner) !== null
      const u: Record<string, THREE.IUniform> = {
        uTime: time, uSeed: { value: seed }, uView: { value: capDir.clone() },
        uCapDir: { value: capDir.clone() }, uCapCos: { value: 0.72 }, uSun: { value: sunDir }, uCam: { value: new V(0, 0, 5) },
        uAtmo: { value: new V(at[0], at[1], at[2]) }, uAtmoK: { value: at[3] }, uThick: { value: at[4] }, uCity: { value: owned ? 1 : 0 },
        uBump: { value: type === 3 ? 0.09 : type >= 4 ? 0.02 : 0.055 }, uSurf: { value: 0 }
      }
      const g = new THREE.Group()
      g.position.copy(local)
      g.scale.setScalar(R)
      const sphere = new THREE.SphereGeometry(1, 160, 110)
      const body = new THREE.Mesh(sphere, new THREE.ShaderMaterial({ defines: { TYPE: type }, vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG, uniforms: u }))
      g.add(body)
      if (type <= 2) {
        const cl = new THREE.Mesh(sphere, new THREE.ShaderMaterial({ defines: { TYPE: type }, vertexShader: PLANET_VERT.replace('vView=uCam-position;', 'vView=uCam-position*1.022;').replace('vec4(position,1.)', 'vec4(position*1.022,1.)'), fragmentShader: CLOUD_FRAG, uniforms: u, transparent: true, depthWrite: false }))
        cl.renderOrder = 4
        g.add(cl)
      }
      const at2 = new THREE.Mesh(sphere, new THREE.ShaderMaterial({ vertexShader: PLANET_VERT.replace('vView=uCam-position;', 'vView=uCam-position*1.16;').replace('vec4(position,1.)', 'vec4(position*1.16,1.)'), fragmentShader: ATMO_FRAG, uniforms: u, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
      at2.renderOrder = 1
      g.add(at2)
      if (type >= 4) {
        const inner = type === 4 ? 1.62 : 1.75, outer = type === 4 ? 2.5 : 2.1
        const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 220, 1), new THREE.ShaderMaterial({
          side: THREE.DoubleSide, transparent: true, depthWrite: false,
          uniforms: { uIn: { value: inner }, uOut: { value: outer }, uS: u.uSeed!, uSun: u.uSun!, uC: { value: type === 4 ? new V(0.78, 0.66, 0.5) : new V(0.55, 0.7, 0.8) }, uK: { value: type === 4 ? 0.85 : 0.4 }, uQ: { value: new THREE.Matrix3() } },
          vertexShader: 'varying vec3 vP; varying vec3 vO; uniform mat3 uQ; void main(){ vO=position; vP=uQ*position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
          fragmentShader: `varying vec3 vP; varying vec3 vO; uniform float uIn,uOut,uK; uniform vec3 uS,uC,uSun; ${NOISE}
            void main(){ float r=length(vO); float k=(r-uIn)/(uOut-uIn); float n=.5+.9*fbm5(vec3(r*16.,uS.x,0.))+.5*gnoise(vec3(r*70.,uS.y,1.)); float gap=smoothstep(.0,.02,abs(k-.62)-.02); float a=clamp(n,0.,1.)*smoothstep(0.,.06,k)*smoothstep(1.,.9,k)*gap*uK;
            float b=dot(vP,uSun); float d=length(vP-uSun*b); float sh=b<0.?smoothstep(.93,1.04,d):1.; gl_FragColor=vec4(uC*(.75+.5*n)*sh+.004,a); }`
        }))
        ring.rotation.set(Math.PI / 2 - 0.36, 0.22, 0)
        ring.updateMatrix()
        ;(ring.material as THREE.ShaderMaterial).uniforms.uQ!.value.setFromMatrix4(ring.matrix)
        ring.renderOrder = 4
        g.add(ring)
      }
      sysRoot.add(g)
      nodes.push({ id: p.id, kind: 'planet', name: p.name, planet: p, local, R, group: g, uniforms: u, capDir: capDir.clone(), camTangent: camTangent.clone(), base: { a: capDir, t: camTangent }, q: new THREE.Quaternion(), qT: new THREE.Quaternion(), sun: sunDir, type, body })

      const col = new THREE.Color(ownerColor(p.owner) ?? '#8fb0d0')
      const line = new THREE.Mesh(new THREE.RingGeometry(orbit - 0.5, orbit + 0.5, 360, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uA: { value: an }, uC: { value: new V(col.r, col.g, col.b) }, uK: { value: 1 } },
        vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: 'varying vec3 vP; uniform float uA,uK; uniform vec3 uC; void main(){ float a=mod(uA-atan(vP.z,vP.x),6.28318)/6.28318; gl_FragColor=vec4(uC*(.05+.5*pow(1.-a,3.))*uK,1.); }'
      }))
      sysRoot.add(line)
      orbitLines.push(line)
    })
    // Asteroid belt
    const N = 5200
    const belt = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: 0x8a7f74, roughness: 1, flatShading: true }), N)
    const m = new THREE.Matrix4(), q = new THREE.Quaternion()
    for (let i = 0; i < N; i++) {
      const r = 262 + (Math.random() + Math.random() - 1) * 14, t = Math.random() * 6.283, s = 0.12 + Math.pow(Math.random(), 6) * 0.9
      belt.setMatrixAt(i, m.compose(new V(Math.cos(t) * r, (Math.random() - 0.5) * 6, Math.sin(t) * r), q.random(), new V(s, s * 0.8, s * 1.2)))
      const sh = 0.35 + Math.random() * 0.5
      belt.setColorAt(i, new THREE.Color(sh, sh * 0.93, sh * 0.85))
    }
    belt.name = 'belt'
    sysRoot.add(belt)
    buildStar(sys.starId ?? '', tint)
    buildFleets()
    rebuildLabels()
  }

  const addNode = (id: string, kind: NodeKind, name: string, local: THREE.Vector3, R: number, group: THREE.Group, tangent: THREE.Vector3, extra: Partial<PlanetNode> = {}): PlanetNode => {
    const n: PlanetNode = { id, kind, name, planet: undefined as unknown as Planet, local, R, group, uniforms: {}, capDir: new V(0, 1, 0), camTangent: tangent, base: { a: new V(0, 1, 0), t: tangent }, q: new THREE.Quaternion(), qT: new THREE.Quaternion(), sun: local.lengthSq() ? local.clone().negate().normalize() : new V(0.4, 0.6, 0.6).normalize(), type: -1, body: null, ...extra }
    nodes.push(n)
    return n
  }

  /** The star with whatever megastructures really stand in its slots. */
  function buildStar(starId: string, tint: THREE.Vector3) {
    const star = snapshot.planets.find(p => p.id === starId)
    if (!star) return
    const has = (id: string) => star.slots.find(x => x.buildingId === id && !x.isConstructing)
    const dyson = has('bld:dyson-sphere'), brain = has('bld:matrioshka-brain')
    const color = ownerColor(star.owner) ?? '#8fb0d0'
    const g = new THREE.Group()
    if (dyson) {
      const m = buildDyson(tint, () => nodes.filter(n => n.kind === 'planet' && n.planet.owner === star.owner).map(n => n.local.clone().divideScalar(R_DYSON)))
      mega = { m, kind: 'dyson', build: dyson.buildingLevel / 5 }
    } else if (brain) {
      mega = { m: buildMatrioshka(), kind: 'brain', build: brain.buildingLevel / 3 }
    }
    if (mega) {
      mega.m.setBuild(mega.build)
      g.add(mega.m.group)
    }
    sysRoot.add(g)
    addNode(star.id, 'star', star.name, new V(), mega ? mega.m.radius : R_SUN * 1.5, g, new V(0.288, 0, 0.957), { planet: star, tick: (t, dt) => {
      if (!mega) return
      const k = megaOverride ?? mega.build
      mega.m.setBuild(k)
      mega.m.tick(t, dt, cam.position.clone().sub(sysRoot.position).divideScalar(mega.kind === 'dyson' ? R_DYSON : 64))
    } })
    const station = (id: string, name: string, m: Mega, orbit: number, ang: number, scale: number, y: number) => {
      const local = new V(Math.cos(ang) * orbit, y, Math.sin(ang) * orbit)
      const grp = new THREE.Group()
      grp.position.copy(local)
      grp.add(m.group)
      m.group.scale.setScalar(scale)
      grp.rotation.y = ang * 1.3
      sysRoot.add(grp)
      const s = local.clone().negate().setY(0).normalize()
      addNode(id, 'station', name, local, m.radius * scale, grp, s.applyAxisAngle(new V(0, 1, 0), 1.1), { tick: (t, dt) => m.tick(t, dt, cam.position.clone().sub(sysRoot.position).sub(local)) })
    }
    if (has('bld:orbital-shipyard-mega')) {
      const m = buildShipyard(color)
      m.setBuild(0.56)
      station(`station:yard@${star.systemId}`, 'Stellare Werft', m, 148, (hash(star.id) % 628) / 100 + 2.2, 0.9, 6)
    }
    if (has('bld:star-fortress')) station(`station:fort@${star.systemId}`, 'Sternenfestung', buildFortress(color), 244, (hash(star.id) % 628) / 100 + 0.9, 0.9, -5)
  }

  function buildFleets() {
    for (const n of fleetNodes) n.group.removeFromParent()
    nodes = nodes.filter(n => n.kind !== 'fleet')
    fleetNodes = []
    freight?.group.removeFromParent()
    freight = null
    const here = groupFleets(snapshot).filter(f => f.system === sysId)
    here.forEach((f, i) => {
      const model = new FleetModel(f, ownerColor(f.owner) ?? '#9fb4cc')
      const at = nodes.find(n => n.id === f.location)
      const local = new V()
      const ph = (hash(f.key) % 628) / 100
      const orbitR = at ? (at.kind === 'star' ? at.R + 16 + i * 4 : at.R * 1.75 + model.radius + i * 2) : f.destination ? 430 : 262
      const center = at?.kind === 'planet' ? at.local : new V()
      const sp = f.destination ? 0 : at?.kind === 'planet' ? 0.02 : 0.006
      const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.22 * Math.sin(ph), 0, 0.28 * Math.cos(ph)))
      // Start on the sunlit, camera-friendly side of the planet.
      const a0 = at?.kind === 'planet' ? Math.atan2(at.sun.z, at.sun.x) + 1.15 : ph
      const pos = (t: number, o: THREE.Vector3) => o.set(Math.cos(a0 - t * sp) * orbitR, 0, Math.sin(a0 - t * sp) * orbitR).applyQuaternion(tilt).add(center)
      const next = new V()
      const g = model.group
      sysRoot.add(g)
      const out = new V()
      const n = addNode(f.key, 'fleet', `${f.units.length} ${f.units.length === 1 ? 'Schiff' : 'Schiffe'}`, local, model.radius * 1.15, g, new V(0, 0, 1), {
        move: (t) => {
          pos(t, local)
          if (f.destination) next.copy(local).multiplyScalar(1.1)
          else pos(t + 2, next)
          g.position.copy(local)
          g.up.set(0, 1, 0)
          const m = new THREE.Matrix4().lookAt(next, local, g.up)
          g.quaternion.setFromRotationMatrix(m)
          out.copy(local).sub(center).setY(0).normalize()
        },
        tick: t => model.tick(t, 1 + 2.6 * sstep(90, 560, D), 1)
      })
      n.move!(time.value)
      // Look back past the ships at whatever they guard.
      n.base.t = n.camTangent = at?.kind === 'planet' ? out.clone().applyAxisAngle(new V(0, 1, 0), 0.62).normalize() : local.clone().setY(0).normalize().applyAxisAngle(new V(0, 1, 0), f.destination ? 2.4 : 0.6)
      n.sun = local.clone().negate().normalize()
      fleetNodes.push(n)
    })
    const owner = nodes.find(n => n.kind === 'planet' && ownerColor(n.planet.owner))?.planet.owner
    const ports = nodes.filter(n => (n.kind === 'planet' && n.planet.owner === owner) || n.kind === 'station').map(n => ({ pos: () => n.local, R: n.R }))
    if (owner && ports.length > 1) {
      freight = new Freighters(ports, Math.min(46, ports.length * 7))
      sysRoot.add(freight.group)
    }
  }

  function dropSurface() {
    if (!surface) return
    surface.group.removeFromParent()
    if (surfaceNode?.body) {
      surfaceNode.body.visible = true
      surfaceNode.body.scale.setScalar(1)
    }
    surface.dispose()
    surface = null
    surfaceNode = null
  }
  function ensureSurface(id: string | undefined) {
    if (surfaceNode?.id === id) return
    dropSurface()
    const n = nodes.find(x => x.id === id)
    if (!n || n.kind !== 'planet') return
    const u = n.uniforms
    surface = new Surface({
      planet: n.planet, type: n.type, capDir: n.base.a, camTangent: n.base.t, sunDir: n.sun, renderer,
      bakeUniforms: { uTime: { value: 0 }, uSeed: u.uSeed!, uCapDir: u.uCapDir!, uCapCos: u.uCapCos! },
      sharedUniforms: { uTime: time, uCam: u.uCam!, uSun: u.uSun!, uAtmo: u.uAtmo!, uAtmoK: u.uAtmoK! }
    })
    n.group.add(surface.group)
    surfaceNode = n
    surface.sync(n.planet, false)
    surface.setPlacement(placing, null)
  }

  // ── Camera path ──
  const homePlanet = snapshot.planets.find(p => p.isHomeworld)!
  const home: Path = { galaxy: galaxyOf(homePlanet.systemId), system: homePlanet.systemId, planet: homePlanet.id }
  let cur: Path = { ...home }
  let goal: Path = { ...home }
  let z = 0, zv = 0, zGoal = 0
  let yaw = 0, pitch = 0, yawT = 0, pitchT = 0

  const planetNode = (id?: string) => nodes.find(n => n.id === id)
  const focusAt = (p: Path, level: number): THREE.Vector3 => {
    if (level <= 0) return new V(0, 0, 7000)
    const g = galaxyPos.get(p.galaxy ?? home.galaxy!)!
    if (level === 1) return g.clone()
    const s = sysPos.get(p.system ?? '') ?? g
    if (level === 2) return s.clone()
    const n = planetNode(p.planet)
    if (!n) return s.clone()
    const c = s.clone().add(n.local)
    return level === 3 ? c : c.addScaledVector(n.capDir, n.R * 0.96)
  }
  const distAt = (p: Path, level: number) => {
    if (level === 0) return DIST.universe
    if (level === 1) return DIST.galaxy
    if (level === 2) return DIST.system
    const n = planetNode(p.planet)
    const R = n?.R ?? 9
    if (n && n.kind !== 'planet') return R * (n.kind === 'star' ? 3.1 : n.kind === 'fleet' ? 1.4 : 3.1)
    if (level === 3) return R * (n && n.type === 4 ? 4.6 : 3.75)
    return R * (n ? 0.42 + hexSphere(tileFreq(n.planet)).hexR * 4.1 : 1.6)
  }
  const frameAt = (p: Path, level: number): { dir: THREE.Vector3, up: THREE.Vector3 } => {
    if (level === 0) return { dir: new V(0.08, 0.86, 0.52).normalize(), up: new V(0, 1, 0) }
    if (level === 1) {
      const q = galaxyQuat.get(p.galaxy ?? home.galaxy!)!
      return { dir: new V(-0.1, 0.8, 0.6).normalize().applyQuaternion(q), up: new V(0, 1, 0).applyQuaternion(q) }
    }
    if (level === 2) return { dir: new V(0.25, 0.5, 0.83).normalize(), up: new V(0, 1, 0) }
    const n = planetNode(p.planet)
    if (!n) return { dir: new V(0, 0.5, 0.86), up: new V(0, 1, 0) }
    const tilt = n.kind !== 'planet' ? (n.kind === 'star' ? 1.08 : n.kind === 'fleet' ? 1.36 : 1.2) : level === 3 ? 0.3 : 0.72
    return { dir: n.capDir.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(n.camTangent, Math.sin(tilt)).normalize(), up: n.capDir.clone() }
  }

  const focus = new V(), camDir = new V(), camUp = new V()
  let D = 1
  function evalCamera() {
    const L = Math.min(3, Math.max(0, Math.floor(z)))
    const t = Math.min(1, Math.max(0, z - L))
    const k = smooth(t)
    const dA = distAt(cur, L), dB = distAt(cur, L + 1)
    D = Math.exp(Math.log(dA) + (Math.log(dB) - Math.log(dA)) * t)
    const fA = focusAt(cur, L), fB = focusAt(cur, L + 1)
    focus.copy(fA).sub(fB).multiplyScalar((D / dA) * (1 - sstep(0, 0.85, t))).add(fB)
    const a = frameAt(cur, L), b = frameAt(cur, L + 1)
    camDir.copy(a.dir).lerp(b.dir, k).normalize()
    camUp.copy(a.up).lerp(b.up, k).normalize()
    camDir.applyAxisAngle(camUp, yaw)
    const side = new V().crossVectors(camUp, camDir).normalize()
    camDir.applyAxisAngle(side, pitch)
    D *= 1
  }

  const common = (a: Path, b: Path) => a.galaxy !== b.galaxy ? 0 : a.system !== b.system ? 1 : a.planet !== b.planet ? 2 : 4
  function stepZoom(dt: number) {
    const c = common(cur, goal)
    let tgt = zGoal
    if (c < 4) {
      tgt = Math.min(zGoal, c)
      if (z <= c + 0.004) {
        cur = { ...goal }
        if (cur.system && z < 2.2) buildSystem(cur.system)
        tgt = zGoal
      }
    }
    // Critically damped spring, speed limited so long flights stay readable.
    const w = 3.4
    const aim = c < 4 && tgt === c ? c - 0.05 : tgt
    const acc = w * w * (aim - z) - 2 * w * zv
    zv += acc * dt
    zv = Math.max(-1.5, Math.min(1.5, zv))
    z += zv * dt
    if (z < 0) {
      z = 0
      zv = Math.max(0, zv)
    }
    if (z > 4) {
      z = 4
      zv = Math.min(0, zv)
    }
    if (Math.abs(zGoal - z) < 0.0005 && Math.abs(zv) < 0.002) z = zGoal
    for (const n of nodes) {
      if (n.kind !== 'planet') continue
      n.q.slerp(n.qT, Math.min(1, dt * 9))
      n.capDir.copy(n.base.a).applyQuaternion(n.q)
      n.camTangent.copy(n.base.t).applyQuaternion(n.q)
    }
    yaw += (yawT - yaw) * Math.min(1, dt * 7)
    pitch += (pitchT - pitch) * Math.min(1, dt * 7)
  }

  /** A fleet in orbit shows its planet in full detail too. */
  const guarded = (id?: string) => id?.startsWith('fleet:') ? groupFleets(snapshot).find(f => f.key === id)?.location as string | undefined : id
  const maxLevel = (p: Path) => p.planet ? (p.planet.startsWith('fleet:') || p.planet.startsWith('station:') || p.planet.endsWith('-star') ? 3 : 4) : p.system ? 2 : p.galaxy ? 1 : 0
  function goTo(p: Path, level: number) {
    goal = { ...p }
    if (level >= 3 && p.planet !== cur.planet) planetNode(p.planet)?.qT.identity()
    // Build the terrain before the flight starts, so the dive itself never stutters.
    if (level >= 3 && z < 2.3 && p.system === sysId) ensureSurface(guarded(p.planet))
    zGoal = Math.max(0, Math.min(level, maxLevel(p)))
    yawT = 0
    pitchT = 0
  }

  // ── Labels + picking (screen space) ──
  const labels: Label[] = []
  const mkLabel = (level: number, path: Path, title: string, sub: string, color: string | null, pos: Label['pos'], radius: Label['radius'], cls = '') => {
    const el = document.createElement('button')
    el.className = `pm-label ${cls}`
    el.type = 'button'
    el.innerHTML = `<i></i><b></b><span></span>`
    el.querySelector('b')!.textContent = title
    el.querySelector('span')!.textContent = sub
    if (color) el.style.setProperty('--c', color)
    el.addEventListener('click', () => goTo({ ...path }, path.planet ? 3 : level + 1))
    labelHost.appendChild(el)
    labels.push({ el, level, path, pos, radius, fleet: cls === 'fleet' })
  }
  function rebuildLabels() {
    labels.splice(0).forEach(l => l.el.remove())
    galaxies.forEach((g) => {
      const owner = snapshot.planets.find(p => p.isHomeworld && g.solarSystems.includes(p.systemId))?.owner
      mkLabel(0, { galaxy: g.id }, g.name, owner ? (owner === snapshot.players[0]!.id ? 'Heimatgalaxie' : 'Rivale') : 'Umkämpft', owner ? ownerColor(owner) : null, () => galaxyPos.get(g.id)!, () => R_GALAXY * 0.6)
    })
    snapshot.systems.forEach((s) => {
      const ps = snapshot.planets.filter(p => p.systemId === s.id && p.kind !== 'star')
      const mine = ps.filter(p => p.owner === snapshot.players[0]!.id).length
      const own = ps.find(p => ownerColor(p.owner))
      mkLabel(1, { galaxy: galaxyOf(s.id), system: s.id }, s.name, mine ? `${mine} von ${ps.length} Welten` : `${ps.length} Welten`, own ? ownerColor(own.owner) : null, () => sysPos.get(s.id)!, () => 500)
    })
    for (const n of nodes) {
      const path = { galaxy: galaxyOf(sysId), system: sysId, planet: n.id }
      const at = () => sysPos.get(path.system)!.clone().add(n.local)
      if (n.kind === 'planet') mkLabel(2, path, n.name, `${TYPE_DE[n.planet.type]} · ${hexSphere(tileFreq(n.planet)).n} Felder`, ownerColor(n.planet.owner), at, () => n.R)
      else if (n.kind === 'star') mkLabel(2, path, n.name, mega ? (mega.kind === 'dyson' ? 'Dyson-Sphäre' : 'Matrjoschka-Gehirn') : 'Stern', ownerColor(n.planet.owner), at, () => n.R)
      else if (n.kind === 'station') mkLabel(2, path, n.name, 'Raumstation', ownerColor(nodes.find(x => x.kind === 'star')?.planet.owner ?? ''), at, () => n.R)
      else mkLabel(2, path, n.name, 'Flotte', ownerColor(n.id.slice(6).split('@')[0]!), at, () => n.R, 'fleet')
    }
    for (const m of traffic.markers) {
      if (m.gone) continue
      const inter = galaxyOf(m.a) !== galaxyOf(m.b)
      const name = snapshot.systems.find(x => x.id === m.dest)?.name ?? m.dest
      for (const lvl of inter ? [0, 1] : [1]) mkLabel(lvl, { galaxy: galaxyOf(m.a), system: m.a, planet: m.key }, `${m.count} Schiffe`, `nach ${name}, ${m.eta} R.`, ownerColor(m.owner), () => m.pos, () => 300, 'fleet')
    }
  }
  const TYPE_DE: Record<Planet['type'], string> = { 'terrestrial': 'Terrestrisch', 'oceanic': 'Ozeanwelt', 'desert': 'Wüstenwelt', 'barren': 'Karg', 'gas-giant': 'Gasriese', 'ice-giant': 'Eisriese' }

  const size = { w: 1, h: 1 }
  const tmp = new V()
  const project = (p: THREE.Vector3) => {
    tmp.copy(p).sub(focus).sub(cam.position)
    const depth = -tmp.clone().applyQuaternion(cam.quaternion.clone().invert()).z
    tmp.add(cam.position).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix)
    return { x: (tmp.x * 0.5 + 0.5) * size.w, y: (-tmp.y * 0.5 + 0.5) * size.h, depth }
  }
  const pxPerUnit = (depth: number) => size.h / (2 * Math.tan(cam.fov * Math.PI / 360) * Math.max(depth, 1e-3))
  function visibleAt(l: Label) {
    if (l.level === 1) return l.path.galaxy === cur.galaxy
    if (l.level === 0 && l.fleet) return true
    if (l.level === 2) return l.path.system === cur.system
    return true
  }
  function updateLabels() {
    for (const l of labels) {
      const near = 1 - Math.min(1, Math.abs(z - l.level) / 0.45)
      const p = near > 0.02 && visibleAt(l) ? l.pos() : null
      if (!p) {
        if (l.el.style.display !== 'none') l.el.style.display = 'none'
        continue
      }
      const s = project(p)
      const r = l.radius() * pxPerUnit(s.depth)
      if (s.depth < 0) {
        l.el.style.display = 'none'
        continue
      }
      l.el.style.display = ''
      l.el.style.opacity = String(near)
      l.el.style.pointerEvents = near > 0.6 ? 'auto' : 'none'
      l.el.style.transform = `translate(${s.x.toFixed(1)}px,${(l.fleet ? s.y - Math.min(r, 60) - 34 : s.y + Math.min(r, 140) + 10).toFixed(1)}px) translateX(-50%)`
    }
  }
  function pickObject(x: number, y: number, slack = 1) {
    const level = Math.round(z)
    let best: Label | null = null, bd = 1e9
    for (const l of labels) {
      if (l.level !== level || !visibleAt(l) || (slack > 1 && l.fleet)) continue
      const p = l.pos()
      if (!p) continue
      const s = project(p)
      if (s.depth < 0) continue
      const r = Math.max(26, l.radius() * pxPerUnit(s.depth)) * slack
      const d = Math.hypot(s.x - x, s.y - y)
      if (d < r && d / r < bd) {
        bd = d / r
        best = l
      }
    }
    return best
  }
  const camLocal = new V(0, 0, 4)
  function surfaceRay(x: number, y: number) {
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(x / size.w * 2 - 1, 1 - y / size.h * 2), cam)
    const c = focusAt(cur, 3)
    return { o: ray.ray.origin.clone().add(focus).sub(c).divideScalar(surfaceNode?.R ?? 1), d: ray.ray.direction }
  }
  /** Point on the globe under the cursor, as a direction. */
  function surfaceDir(x: number, y: number) {
    if (!surfaceNode || surfaceNode.id !== cur.planet) return null
    const { o, d } = surfaceRay(x, y)
    const b = o.dot(d), q = b * b - (o.dot(o) - 1.02)
    return q < 0 ? null : o.addScaledVector(d, -b - Math.sqrt(q)).normalize()
  }
  function turnTo(dir: THREE.Vector3, k = 1) {
    const n = surfaceNode
    if (!n) return
    const now = n.base.a.clone().applyQuaternion(n.qT)
    const r = new THREE.Quaternion().setFromUnitVectors(now, dir)
    n.qT.premultiply(new THREE.Quaternion().slerp(r, k)).normalize()
  }
  function pickSlot(x: number, y: number): number | null {
    if (!surface || !surfaceNode || z < 2.75 || surfaceNode.id !== cur.planet) return null
    const n = surfaceNode
    const c = focusAt(cur, 3)
    for (let i = surface.tiles; i < n.planet.slots.length; i++) {
      const a = surface.anchor(i)
      // Skip orbital slots hidden behind the planet.
      const b = a.dot(camLocal) / camLocal.length()
      if (b < 0 && a.lengthSq() - b * b < 1) continue
      const s = project(a.multiplyScalar(n.R).add(c))
      if (s.depth > 0 && Math.hypot(s.x - x, s.y - y) < Math.max(16, 0.08 * n.R * pxPerUnit(s.depth))) return i
    }
    const { o, d } = surfaceRay(x, y)
    return surface.pick(o, d)
  }

  // ── Input ──
  const mouse = { x: 0, y: 0, down: false, moved: 0, inside: false, dirty: false, button: 0 }
  let hoverSlot: number | null = null
  let hoverKey: string | null = null
  const placing: Placement = { node: null, type: null, valid: new Set(), best: new Set(), picked: new Set(), selected: null }
  const el = renderer.domElement
  let wheelIdle = 0, wheelDir = 0
  const on = <K extends keyof HTMLElementEventMap>(k: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => el.addEventListener(k, f, o)
  on('wheel', (e) => {
    e.preventDefault()
    const d = -Math.sign(e.deltaY) * Math.min(0.24, Math.abs(e.deltaY) * 0.0022)
    const base = Math.round(zGoal)
    if (d > 0 && zGoal - Math.floor(zGoal + 1e-3) < 0.06 && Math.abs(z - base) < 0.2) {
      // About to dive: head for whatever is under (or nearest to) the pointer.
      const hit = pickObject(mouse.x, mouse.y, 60)
      if (hit) goal = { ...hit.path }
      else if (base === 0 && !goal.galaxy) goal = { galaxy: home.galaxy }
    }
    if (d > 0 && z > 2.7 && z < 3.9) {
      const dir = surfaceDir(mouse.x, mouse.y)
      if (dir) turnTo(dir, 0.16)
    }
    if (d > 0 && common(cur, goal) < 4 && z <= common(cur, goal) + 0.05) cur = { ...goal }
    if (d > 0 && cur.system) if (z < 2.2) buildSystem(cur.system)
    zGoal = Math.max(0, Math.min(maxLevel(goal), zGoal + d))
    wheelDir = Math.sign(d)
    wheelIdle = 0.16
    yawT = pitchT = 0
  }, { passive: false })
  on('pointerdown', (e) => {
    mouse.down = true
    mouse.button = e.button
    mouse.moved = 0
    el.setPointerCapture(e.pointerId)
  })
  on('pointermove', (e) => {
    const r = el.getBoundingClientRect()
    mouse.inside = true
    mouse.dirty = true
    if (mouse.down) {
      mouse.moved += Math.abs(e.movementX) + Math.abs(e.movementY)
      if (mouse.moved > 5) {
        if (z > 2.6 && surfaceNode && surfaceNode.id === cur.planet && mouse.button === 0) {
          // Grab the globe: the ground follows the pointer.
          const n = surfaceNode
          const dist = z > 3.4 ? D * 0.95 : Math.max(D - n.R, n.R * 0.4)
          const per = Math.min(0.02, 1 / (pxPerUnit(dist) * n.R))
          const right = new V().crossVectors(camUp, camDir).normalize()
          const axis = z > 3.4 ? new V().crossVectors(right, n.capDir).normalize().negate() : new V().crossVectors(camDir, right).normalize()
          n.qT.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, -e.movementX * per * (z > 3.4 ? -1 : 1)))
          n.qT.premultiply(new THREE.Quaternion().setFromAxisAngle(right, -e.movementY * per)).normalize()
        } else {
          yawT -= e.movementX * 0.0042
          pitchT = Math.max(-0.5, Math.min(z > 3.5 ? 0.4 : 0.75, pitchT - e.movementY * 0.0032))
        }
      }
    }
    mouse.x = e.clientX - r.left
    mouse.y = e.clientY - r.top
  })
  on('pointerleave', () => {
    mouse.inside = false
  })
  on('pointerup', (e) => {
    mouse.down = false
    mouse.dirty = true
    if (mouse.moved > 5 || e.button !== 0) return
    if (Math.abs(z - Math.round(z)) > 0.25) return
    const level = Math.round(z)
    if (level >= 3) {
      const slot = pickSlot(mouse.x, mouse.y)
      if (slot === null) return
      if (cb.onClickSlot(slot)) return
      if (surface && !surface.isOrbital(slot)) turnTo(surface.hex.centers[slot]!)
      if (level === 3) goTo(cur, 4)
      return
    }
    const hit = pickObject(mouse.x, mouse.y)
    if (hit) goTo({ ...hit.path }, hit.path.planet ? 3 : level + 1)
  })
  on('contextmenu', (e) => {
    e.preventDefault()
    if (mouse.moved < 6) up()
  })
  function up() {
    const p = { ...goal }
    goTo(p, Math.max(0, Math.round(zGoal) - 1))
  }

  // ── Frame ──
  const resize = () => {
    size.w = host.clientWidth
    size.h = host.clientHeight
    renderer.setSize(size.w, size.h)
    composer.setPixelRatio(renderer.getPixelRatio())
    composer.setSize(size.w, size.h)
    cam.aspect = camBg.aspect = size.w / size.h
    uPix.value = size.h * renderer.getPixelRatio() / (2 * Math.tan(cam.fov * Math.PI / 360))
    laneMats.forEach(m => m.resolution.set(size.w, size.h))
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)
  resize()

  let fleetSig = ''
  let raf = 0, last = performance.now(), dead = false, fps = 60
  let lastView = ''
  const inv = new THREE.Quaternion()
  function frame(now: number) {
    if (dead) return
    raf = requestAnimationFrame(frame)
    tick(Math.min(0.05, (now - last) / 1000))
    fps += (1000 / Math.max(1, now - last) - fps) * 0.05
    last = now
  }
  function tick(dt: number) {
    time.value += dt
    if (wheelIdle > 0) {
      wheelIdle -= dt
      if (wheelIdle <= 0) {
        const f = zGoal - Math.floor(zGoal)
        if (f > 0.001) zGoal = wheelDir > 0 ? (f > 0.12 ? Math.ceil(zGoal) : Math.floor(zGoal)) : (f < 0.88 ? Math.floor(zGoal) : Math.ceil(zGoal))
      }
    }
    stepZoom(dt)
    if (cur.system) {
      if (z > 1.05) buildSystem(cur.system)
      if (z > 2.35) ensureSurface(guarded(cur.planet))
      else if (z < 2.1 && surfaceNode?.id !== guarded(goal.planet)) dropSurface()
    }
    evalCamera()

    cam.position.copy(camDir).multiplyScalar(D)
    cam.up.copy(camUp)
    // On the surface, aim a little past the focus so the horizon shows.
    const lookUp = sstep(3.35, 4, z)
    const n = planetNode(cur.planet)
    const aim = new V()
    if (n?.kind === 'planet' && lookUp > 0) aim.addScaledVector(n.camTangent, -n.R * 0.16 * lookUp)
    cam.lookAt(aim)
    // Keep the scene clear of the catalogue panel on the left.
    const shift = n?.kind === 'planet' && surfaceNode ? sstep(2.6, 3.1, z) * Math.min(0.11, 170 / size.w) : 0
    if (shift > 0) cam.setViewOffset(size.w, size.h, -shift * size.w, 0, size.w, size.h)
    else cam.clearViewOffset()
    const c = n?.kind === 'planet' ? Math.max(D - (z > 3 ? n.R * 0.4 : 0), D * 0.3) : n ? D * 0.4 : D
    cam.near = Math.max(0.05, c * 0.02)
    cam.far = D * 3 + 1600
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    camBg.position.copy(cam.position)
    camBg.quaternion.copy(cam.quaternion)
    if (cam.view?.enabled) camBg.setViewOffset(size.w, size.h, cam.view.offsetX, 0, size.w, size.h)
    else camBg.clearViewOffset()
    camBg.near = Math.max(1, D * 0.01)
    camBg.far = 6e5
    camBg.updateProjectionMatrix()
    camBg.updateMatrixWorld()

    world.position.copy(focus).negate()
    sky.position.copy(cam.position)
    sky.scale.setScalar(Math.max(1, D * 0.05))
    ;(sky.material as THREE.ShaderMaterial).uniforms.uK!.value = 0.2 + 0.8 * sstep(1.25, 1.9, z)

    const active = Boolean(sysId) && sysId === cur.system && z > 1.3
    sysRoot.visible = active
    if (active) {
      sysRoot.position.copy(sysPos.get(sysId)!).sub(focus)
      const fade = sstep(1.3, 1.75, z)
      for (const o of orbitLines) (o.material as THREE.ShaderMaterial).uniforms.uK!.value = fade * (1 - sstep(2.12, 2.5, z))
      const corona = sysRoot.getObjectByName('corona')!
      corona.quaternion.copy(cam.quaternion)
      for (const p of nodes) {
        p.move?.(time.value)
        p.tick?.(time.value, dt)
      }
      const fs = 0.55 + 3 * sstep(60, 560, D)
      freight?.tick(time.value, fs)
      sunU.uGain!.value = mega ? (mega.kind === 'dyson' ? 1 - 0.55 * (megaOverride ?? mega.build) : 1 - 0.5 * Math.min(1, (megaOverride ?? mega.build) * 2)) : 1
      sunPoint.position.copy(sysRoot.position)
      sunMats[0]!.uniforms.uCam!.value.copy(cam.position).sub(sysRoot.position).divideScalar(R_SUN)
      sysRoot.getObjectByName('belt')!.rotation.y = time.value * 0.004
      for (const p of nodes) {
        if (p.kind !== 'planet') continue
        p.uniforms.uCam!.value.copy(cam.position).sub(sysRoot.position).sub(p.local).divideScalar(p.R)
        p.uniforms.uSurf!.value = p === surfaceNode ? 0.92 * sstep(2.35, 2.9, z) + 0.08 * sstep(3.2, 3.8, z) : 0
        p.uniforms.uView!.value.copy(p.capDir)
      }
      const fn = n ?? surfaceNode
      const close = sstep(2.45, 2.85, z)
      sunPoint.intensity = 1.75 * Math.PI * (1 - close)
      sunLight.intensity = 1.75 * Math.PI * close * (fn && fn.kind !== 'planet' ? 0.75 : 1)
      if (fn) {
        const planetary = fn.kind === 'planet'
        const ctr = sysRoot.position.clone().add(fn.local)
        const near = planetary ? sstep(3.1, 4, z) : 0
        ctr.addScaledVector(fn.capDir, planetary ? fn.R * 0.95 * near : 0)
        const e = fn.R * (planetary ? 1.5 - 0.72 * near : 1.25)
        const sun = fn.kind === 'star' ? new V(0.4, 0.6, 0.6).normalize() : fn.sun
        sunLight.target.position.copy(ctr)
        sunLight.position.copy(ctr).addScaledVector(sun, e * 2.6)
        sunLight.target.updateMatrixWorld()
        const c = sunLight.shadow.camera
        c.left = c.bottom = -e
        c.right = c.top = e
        c.near = e * 0.4
        c.far = e * 5
        c.updateProjectionMatrix()
        sunLight.shadow.normalBias = e * 0.0016
        sunLight.shadow.bias = -0.0004
      }
      if (surface && surfaceNode) {
        surface.group.visible = z > 2.3
        surface.opacity.value = sstep(2.35, 2.65, z)
        surface.detail.value = surfaceNode.id === cur.planet ? sstep(3.15, 3.85, z) : 0
        surface.grid.value = (surfaceNode.id === cur.planet ? 1 : 0) * sstep(2.75, 3, z) * (0.75 + 0.25 * sstep(3.2, 3.8, z))
        if (surfaceNode.body && surfaceNode.type < 4) {
          surfaceNode.body.scale.setScalar(z > 2.35 ? 0.985 : 1)
          surfaceNode.body.visible = surface.opacity.value < 0.999
        }
        camLocal.copy(surfaceNode.uniforms.uCam!.value as THREE.Vector3)
        if (surface.group.visible) surface.update(dt, camLocal)
      }
    }
    traffic.tick(time.value, dt, (0.35 + 0.65 * sstep(0.3, 0.9, z)) * (1 - sstep(1.35, 1.75, z)))
    sunLight.castShadow = z > 2.8
    for (const g of glares) {
      const d = g.mesh.position.distanceTo(tmp.copy(focus).add(cam.position))
      const here = g.id === sysId
      g.mesh.quaternion.copy(cam.quaternion)
      g.mesh.scale.setScalar(d * 0.028)
      const inGalaxy = galaxyOf(g.id) === cur.galaxy
      ;(g.mesh.material as THREE.ShaderMaterial).uniforms.uK!.value = (inGalaxy ? sstep(0.25, 0.9, z) : 0.25 * sstep(0.4, 0.9, z)) * (here ? 1 - sstep(1.45, 1.85, z) : 1 - sstep(1.5, 2, z) * 0.6)
    }
    for (const nb of nebulae) {
      nb.mesh.quaternion.copy(cam.quaternion)
      nb.mesh.rotateZ(hash(nb.id) % 6)
      const here = nb.id === cur.system
      ;(nb.mesh.material as THREE.ShaderMaterial).uniforms.uK!.value = 0.5 * sstep(0.45, 1, z) * (1 - sstep(here ? 1.5 : 1.3, here ? 1.95 : 1.9, z))
    }
    built.forEach((b, i) => {
      const hereG = galaxies[i]!.id === cur.galaxy
      const inS = sstep(1.35, 1.9, z)
      const inG = sstep(0.35, 1, z)
      ;(b.disc.material as THREE.ShaderMaterial).uniforms.uK!.value = b.discGain * (hereG ? (1 - 0.55 * inG) * (1 - sstep(1.1, 1.6, z)) : 1 - 0.5 * inS)
      ;(b.gas.material as THREE.ShaderMaterial).uniforms.uGain!.value = 0.006 * (hereG ? 1 - 0.35 * inG - 0.65 * inS : 1 - inS * 0.4)
      ;(b.core.material as THREE.ShaderMaterial).uniforms.uGain!.value = 0.16 * (1 - (hereG ? 0.6 * inG + 0.36 * inS : inS * 0.4))
      ;(b.stars.material as THREE.ShaderMaterial).uniforms.uGain!.value = hereG ? 0.35 + 0.5 * inG - inS * 0.7 : 0.35 - inS * 0.15
    })
    laneIn.opacity = 0.75 * sstep(0.45, 0.95, z) * (1 - sstep(1.2, 1.7, z))
    laneGate.opacity = 0.55 * (1 - sstep(0.75, 1.4, z) * 0.75) * (1 - sstep(1.4, 1.8, z))
    laneIn.dashOffset = -time.value * 190
    laneGate.dashOffset = -time.value * 520
    laneIn.visible = laneIn.opacity > 0.01
    laneGate.visible = laneGate.opacity > 0.01
    bloom.strength = 0.5 + 0.12 * sstep(0.5, 2, z) - 0.3 * sstep(2.6, 3.6, z)

    updateLabels()
    const hs = mouse.inside && !mouse.down ? (mouse.dirty || zv !== 0 ? pickSlot(mouse.x, mouse.y) : hoverSlot) : null
    mouse.dirty = false
    if (hs !== hoverSlot) {
      hoverSlot = hs
      cb.onHoverSlot(hs)
    }
    surface?.setPlacement(placing, hoverSlot)
    const ho = z < 2.6 && mouse.inside ? pickObject(mouse.x, mouse.y) : null
    const key = ho ? JSON.stringify(ho.path) + ho.level : null
    if (key !== hoverKey) {
      hoverKey = key
      labels.forEach(l => l.el.classList.toggle('hot', l === ho))
    }
    el.style.cursor = mouse.down && mouse.moved > 5 ? 'grabbing' : ho || hs !== null ? 'pointer' : 'grab'

    const v = `${Math.round(z)}|${cur.galaxy}|${cur.system}|${cur.planet}|${Math.round(z * 20)}`
    if (v !== lastView) {
      lastView = v
      cb.onView({ z, level: Math.round(z), path: { ...cur } })
    }
    composer.render(dt)
    inv.identity()
  }

  buildSystem(home.system!)
  ensureSurface(home.planet)
  evalCamera()
  // Compile everything up front instead of mid-flight.
  await renderer.compileAsync(fg, cam)
  await renderer.compileAsync(bg, camBg)
  raf = requestAnimationFrame(frame)

  return {
    goTo,
    up,
    get home() {
      return home
    },
    get surface() {
      return surface
    },
    get debug() {
      return { z, zGoal, D, fps: Math.round(fps), cur, goal, calls: renderer.info.render.calls, tris: renderer.info.render.triangles }
    },
    /** Test hook: jump without flying. */
    jump(p: Path, level: number) {
      cur = { ...p }
      goal = { ...p }
      z = zGoal = level
      zv = 0
      if (cur.system) buildSystem(cur.system)
    },
    tick,
    setSelected(id: number | null) {
      placing.selected = id
    },
    setPlacing(node: string | null, type: string | null, valid: number[], best: number[] = [], picked: number[] = []) {
      placing.node = node
      placing.type = type
      placing.valid = new Set(valid)
      placing.best = new Set(best)
      placing.picked = new Set(picked)
      // Nothing buildable on the visible side: turn the globe to the nearest free hex.
      const s = surface, n = surfaceNode
      if (!node || !s || !n || !valid.length) return
      const now = n.base.a.clone().applyQuaternion(n.qT)
      const at = (i: number) => s.anchor(i).normalize()
      // Prefer close by, but rather on the day side.
      const score = (i: number) => at(i).dot(now) + 0.8 * Math.min(0.4, at(i).dot(n.sun))
      const target = best[0] ?? valid.reduce((a, b) => score(b) > score(a) ? b : a)
      if (at(target).dot(now) < (z > 3.5 ? 0.93 : 0.6)) turnTo(at(target))
    },
    setState(next: GameSnapshot, animate = true) {
      snapshot = next
      const ownerChange = nodes.some(n => n.planet && n.planet.owner !== next.planets.find(p => p.id === n.id)!.owner)
      for (const n of nodes) {
        if (n.planet) n.planet = next.planets.find(p => p.id === n.id)!
        if (n.kind === 'planet') n.uniforms.uCity!.value = ownerColor(n.planet.owner) ? 1 : 0
      }
      const sig = JSON.stringify(next.fleets.map(f => [f.id, f.location, f.destination]))
      if (sig !== fleetSig || ownerChange) {
        const first = fleetSig === ''
        fleetSig = sig
        traffic.sync(next, next.players[0]!.id, animate && !first)
        if (!first) buildFleets()
        rebuildLabels()
      }
      if (surface && surfaceNode) surface.sync(surfaceNode.planet, animate)
    },
    /** What the camera is looking at (for the side panel). */
    info(id: string | undefined) {
      const n = planetNode(id)
      if (!n) return null
      const f = n.kind === 'fleet' ? groupFleets(snapshot).find(x => x.key === n.id) : undefined
      return { kind: n.kind, name: n.name, owner: f?.owner ?? n.planet?.owner ?? '', units: f?.units ?? [], destination: f?.destination, mega: n.kind === 'star' && mega ? { kind: mega.kind, build: megaOverride ?? mega.build } : null }
    },
    setMegaBuild(k: number | null) {
      megaOverride = k
    },
    turnTo(dir: [number, number, number]) {
      turnTo(new V(...dir).normalize())
    },
    get nodes() {
      return nodes
    },
    /** Screen position of a slot on the planet in view (for the DOM tooltip). */
    slotScreen(i: number) {
      if (!surface || !surfaceNode) return null
      return project(surface.anchor(i, 0.1).multiplyScalar(surfaceNode.R).add(focusAt(cur, 3)))
    },
    dispose() {
      dead = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      clearSystem()
      labels.forEach(l => l.el.remove())
      composer.dispose()
      renderer.dispose()
      el.remove()
    }
  }
}
export type MapHandle = Awaited<ReturnType<typeof createMap>>
