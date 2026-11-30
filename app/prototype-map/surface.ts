// PROTOTYPE — throwaway. The whole buildable planet: baked relief around the globe, a hex grid
// over every tile, districts that stand on it, an orbital ring. Everything in planet radii.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { HOLO_FRAG, HOLO_VERT, NOISE } from './shaders'
import { ACCENT, buildNode, cityBlocks, glow, materials, splitNode } from './buildings'
import type { Animated } from './buildings'
import { hexSphere, nearestTile } from './hexsphere'
import type { HexSphere } from './hexsphere'
import { PlanetBake, spherePatches } from './bake'
import { orbitalDirs, tileFreq } from './layout'
import { makeShip, shipMaterials } from './ships'
import { findDistrictNode } from '~~/shared/defs/districts'
import type { FieldSlot } from './growth'
import type { BuildingId, Planet } from '~~/shared/types/game'

const V = THREE.Vector3
export const ORBIT_R = 1.4
export const isWater = (p: Planet, i: number) => Boolean((p.slots[i] as { water?: boolean } | undefined)?.water)
const PAD: Record<string, number> = { plains: 0.04, mountains: 0.2, volcanic: 0.07, tundra: 0.04 }

export interface SurfaceContext {
  planet: Planet
  type: number
  capDir: THREE.Vector3
  camTangent: THREE.Vector3
  sunDir: THREE.Vector3
  renderer: THREE.WebGLRenderer
  bakeUniforms: Record<string, THREE.IUniform>
  sharedUniforms: Record<string, THREE.IUniform>
}
/** What the player is about to place: legal fields, the suggested ones and those already picked. */
export interface Placement { node: string | null, type: string | null, valid: Set<number>, best: Set<number>, picked: Set<number>, selected: number | null }

interface Built {
  root: THREE.Group
  models: Animated[]
  construct?: { plane: THREE.Plane, ring: THREE.Object3D, drones: THREE.Points, height: number, base: THREE.Object3D, progress: number, shown: number }
}

let patchCache: ReturnType<typeof spherePatches> | null = null

export class Surface {
  group = new THREE.Group()
  hex: HexSphere
  hexR: number
  tiles: number
  orbitAxis: THREE.Vector3
  private floating: boolean
  private bake: PlanetBake | null = null
  private bakeSig = ''
  private patches: Array<{ mesh: THREE.Mesh, dir: THREE.Vector3 }> = []
  private terrainMat: THREE.MeshStandardMaterial | null = null
  private depthMat: THREE.MeshDepthMaterial | null = null
  private built = new Map<number, Built>()
  private sig = new Map<number, string>()
  private marks: Float32Array
  private marksTex: THREE.DataTexture
  private markSig = ''
  private gridMats: THREE.ShaderMaterial[] = []
  private orbit: Array<{ ring: THREE.Mesh, pos: THREE.Vector3, quat: THREE.Quaternion }> = []
  private ghost: THREE.Group | null = null
  private ghostKey = ''
  private holo: THREE.ShaderMaterial
  private fx: Array<{ obj: THREE.Object3D, t: number, dur: number, step: (k: number) => void }> = []
  private statics = new THREE.Group()
  private traffic: THREE.Points
  private routes: Array<[THREE.Vector3, THREE.Vector3]> = []
  private shuttles: Array<{ obj: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, t: number, dur: number, arc: number }> = []
  private elevators: Array<{ car: THREE.Object3D, dir: THREE.Vector3 }> = []
  private decor = new THREE.Group()
  private t = 0
  private anyValid = false
  private borders: THREE.Mesh | null = null
  private borderMat: THREE.ShaderMaterial
  opacity = { value: 0 }
  detail = { value: 0 }
  grid = { value: 0 }

  constructor(public ctx: SurfaceContext) {
    const { planet } = ctx
    this.floating = ctx.type >= 4
    this.hex = hexSphere(tileFreq(planet))
    this.hexR = this.hex.hexR
    this.tiles = this.hex.n
    this.marks = new Float32Array(this.tiles * 2 * 4)
    this.marksTex = new THREE.DataTexture(this.marks, this.tiles, 2, THREE.RGBAFormat, THREE.FloatType)
    this.holo = new THREE.ShaderMaterial({
      vertexShader: HOLO_VERT, fragmentShader: HOLO_FRAG, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: new THREE.Color(0x4fd8ff) }, uTime: { value: 0 }, uK: { value: 1 } }
    })
    this.group.add(this.statics, this.decor)
    if (!this.floating) this.buildTerrain()
    this.buildHexes()
    this.borderMat = this.makeBorderMaterial()
    this.orbitAxis = this.buildOrbit()
    this.traffic = this.buildTraffic()
  }

  // ── terrain ──
  private buildTerrain() {
    this.bake = new PlanetBake(this.ctx.renderer, this.hex, this.ctx.type, this.ctx.bakeUniforms)
    const u = { uH: { value: this.bake.data.texture }, uC: { value: this.bake.color.texture } }
    const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, transparent: true, envMapIntensity: 0.1 })
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.ctx.sharedUniforms, u, { uOpacity: this.opacity, uDetail: this.detail })
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vDirC; varying vec3 vObj; uniform samplerCube uH;')
        .replace('#include <begin_vertex>', 'vDirC=position; vec3 transformed=position*(1.+textureLod(uH,position,0.).r); vObj=transformed;')
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vDirC; varying vec3 vObj; uniform samplerCube uH,uC; uniform vec3 uCam,uSun,uAtmo; uniform float uAtmoK,uOpacity,uDetail,uTime;
          ${NOISE}
          float micro(vec3 p){ return fbm3(p*46.)*.7+fbm3(p*130.)*.3; }`)
        .replace('#include <color_fragment>', `
          vec3 dC=normalize(vDirC); vec4 sd=textureCube(uH,dC); vec3 sc=textureCube(uC,dC).rgb; sc*=sc;
          float nearK=uDetail; float dt=nearK>.01?fbm3(dC*60.):0., dt2=nearK>.01?fbm3(dC*170.):0.;
          diffuseColor.rgb=sc*(1.+nearK*(1.-sd.a)*(.6*dt+.4*dt2)); diffuseColor.a=uOpacity;`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=mix(.93,.3,sd.a);')
        .replace('#include <normal_fragment_maps>', `
          { vec3 T=normalize(cross(abs(dC.y)<.9?vec3(0.,1.,0.):vec3(1.,0.,0.),dC)), B=cross(dC,T); float e=.0016;
            float hx=textureCube(uH,dC+T*e).r-textureCube(uH,dC-T*e).r, hy=textureCube(uH,dC+B*e).r-textureCube(uH,dC-B*e).r;
            vec3 nO=normalize(dC-(T*hx+B*hy)/(2.*e));
            if(nearK>.01){ float s=.003; vec3 q=dC; if(sd.a>.5){ vec3 w=vec3(fbm3(q*70.+uTime*.5),fbm3(q*70.+9.-uTime*.4),fbm3(q*70.+4.)); nO=normalize(nO+w*.05*nearK); }
              else { float m0=micro(q); nO=normalize(nO-vec3(micro(q+vec3(s,0.,0.))-m0,micro(q+vec3(0.,s,0.))-m0,micro(q+vec3(0.,0.,s))-m0)/s*.0035*nearK); } }
            normal=normalize((viewMatrix*vec4(nO,0.)).xyz); }`)
        .replace('#include <emissivemap_fragment>', `
          float lp=.55+.45*gnoise(vec3(dC*30.+uTime*.25)); totalEmissiveRadiance+=sd.g*sd.g*vec3(5.5,1.15,.12)*lp;
          float gS=dot(dC,uSun); float nightK=1.-smoothstep(-.15,.25,gS); totalEmissiveRadiance+=vec3(1.,.62,.28)*sd.b*(.12+2.2*nightK);`)
        .replace('#include <opaque_fragment>', `
          { vec3 Vd=normalize(uCam-vObj); float day=smoothstep(-.12,.22,gS); float fr2=pow(clamp(1.-dot(dC,Vd),0.,1.),3.);
            outgoingLight=mix(outgoingLight,uAtmo*day*1.1,clamp(fr2*uAtmoK,0.,.85)*(1.-.6*smoothstep(.004,.03,length(vObj)-1.))); outgoingLight+=uAtmo*day*.04*uAtmoK; outgoingLight+=sc*vec3(.05,.075,.12)*(1.-day); }
          #include <opaque_fragment>`)
    }
    const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    dm.onBeforeCompile = (s) => {
      s.uniforms.uH = u.uH
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform samplerCube uH;')
        .replace('#include <begin_vertex>', 'vec3 transformed=position*(1.+textureLod(uH,position,0.).r);')
    }
    this.terrainMat = m
    this.depthMat = dm
    patchCache ??= spherePatches()
    for (const p of patchCache) {
      const mesh = new THREE.Mesh(p.geo, m)
      mesh.customDepthMaterial = dm
      mesh.castShadow = mesh.receiveShadow = true
      mesh.renderOrder = 0.5
      this.group.add(mesh)
      this.patches.push({ mesh, dir: p.dir })
    }
  }

  private occupied(i: number) {
    const s = this.ctx.planet.slots[i]!
    return Boolean(s.districtType || s.buildingId || this.sig.get(i)?.startsWith('#'))
  }

  private rebake() {
    if (!this.bake) return
    const sig = this.ctx.planet.slots.slice(0, this.tiles).map((s, i) => (this.occupied(i) ? 1 + (s.nodes?.length ?? 0) : 0)).join('')
    if (sig === this.bakeSig) return
    this.bakeSig = sig
    this.bake.update(this.ctx.planet, i => PAD[this.ctx.planet.slots[i]!.terrain ?? 'plains']!, (i) => {
      const s = this.ctx.planet.slots[i]!
      return this.occupied(i) ? ((s.nodes?.length || (s.buildingId && !s.isConstructing)) ? 1 : 0.6) : 0
    })
  }

  padRadius(i: number) {
    if (this.floating) return 1.03
    const s = this.ctx.planet.slots[i]!
    return 1 + ((isWater(this.ctx.planet, i) ? 0.07 : PAD[s.terrain ?? 'plains']! + (this.ctx.type <= 1 ? 0.012 : 0)) * this.hexR)
  }

  // ── grid ──
  private buildHexes() {
    const rim: number[] = [], rimT: number[] = [], rimI: number[] = []
    const fill: number[] = [], fillT: number[] = [], fillI: number[] = []
    const q = new V()
    for (let i = 0; i < this.tiles; i++) {
      const c = this.hex.centers[i]!
      const cs = this.hex.corners[i]!
      const E = 6
      const ring = (k: number, shrink: number) => {
        const e = Math.floor(k / E), f = (k % E) / E
        return q.copy(cs[e % cs.length]!).lerp(cs[(e + 1) % cs.length]!, f).lerp(c, 1 - shrink).normalize()
      }
      const n = cs.length * E
      for (let k = 0; k <= n; k++) {
        const b = rim.length / 3
        for (const s of [0.99, 0.968]) {
          rim.push(...ring(k % n, s).toArray())
          rimT.push(i)
        }
        if (k < n) rimI.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
      }
      const R = 6, base = fill.length / 3
      for (let r = 0; r <= R; r++) {
        for (let k = 0; k <= n; k++) {
          fill.push(...ring(k % n, 0.945 * r / R + 1e-4).toArray())
          fillT.push(i)
          if (r < R && k < n) {
            const a = base + r * (n + 1) + k
            fillI.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2)
          }
        }
      }
    }
    const mk = (p: number[], t: number[], ix: number[], row: number) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
      g.setAttribute('aTile', new THREE.Float32BufferAttribute(t, 1))
      g.setIndex(ix)
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
        defines: { FLAT: this.floating ? 1 : 0 },
        uniforms: { uH: { value: this.bake?.data.texture ?? null }, uM: { value: this.marksTex }, uCam: this.ctx.sharedUniforms.uCam!, uK: this.grid },
        vertexShader: `attribute float aTile; uniform highp sampler2D uM; uniform samplerCube uH; varying vec4 vC; varying vec3 vD; varying vec3 vO;
          void main(){ vC=texelFetch(uM,ivec2(int(aTile+.5),${row}),0); vD=position;
          #if FLAT==1
            vO=position*1.032;
          #else
            vO=position*(1.0035+textureLod(uH,position,0.).r);
          #endif
          gl_Position=projectionMatrix*modelViewMatrix*vec4(vO,1.); }`,
        fragmentShader: 'varying vec4 vC; varying vec3 vD; varying vec3 vO; uniform vec3 uCam; uniform float uK; void main(){ float f=dot(normalize(vD),normalize(uCam-vO)); float a=vC.a*smoothstep(.02,.4,f)*uK; gl_FragColor=vec4(vC.rgb*a,1.); }'
      })
      const mesh = new THREE.Mesh(g, mat)
      mesh.frustumCulled = false
      mesh.renderOrder = 3
      this.group.add(mesh)
      this.gridMats.push(mat)
    }
    mk(rim, rimT, rimI, 0)
    mk(fill, fillT, fillI, 1)
  }

  // ── district borders ──
  private makeBorderMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      defines: { FLAT: this.floating ? 1 : 0 },
      uniforms: { uH: { value: this.bake?.data.texture ?? null }, uCam: this.ctx.sharedUniforms.uCam!, uK: this.grid, uSel: { value: -1 }, uDim: { value: 1 } },
      vertexShader: `attribute vec3 aColor; attribute float aDist; attribute float aLift; uniform samplerCube uH; uniform float uSel; varying vec3 vC; varying vec3 vD; varying vec3 vO;
        void main(){ vC=aColor*(abs(aDist-uSel)<.5?1.15:.5); vD=position;
        #if FLAT==1
          vO=position*1.034;
        #else
          vO=position*(1.004+max(aLift,textureLod(uH,position,0.).r));
        #endif
        gl_Position=projectionMatrix*modelViewMatrix*vec4(vO,1.); }`,
      fragmentShader: 'varying vec3 vC; varying vec3 vD; varying vec3 vO; uniform vec3 uCam; uniform float uK,uDim; void main(){ float f=dot(normalize(vD),normalize(uCam-vO)); gl_FragColor=vec4(vC*smoothstep(.02,.4,f)*uK*uDim,1.); }'
    })
  }

  private distOf(i: number) {
    const s = this.ctx.planet.slots[i] as FieldSlot | undefined
    return i < this.tiles && s?.districtType && s.dist !== undefined ? s.dist : -1
  }

  /** One ribbon along every edge where a district ends. */
  private rebuildBorders() {
    if (this.borders) {
      this.group.remove(this.borders)
      this.borders.geometry.dispose()
      this.borders = null
    }
    const pos: number[] = [], col: number[] = [], dist: number[] = [], lift: number[] = [], ix: number[] = []
    const c = new THREE.Color()
    const q = new V(), mid = new V()
    for (let i = 0; i < this.tiles; i++) {
      const d = this.distOf(i)
      if (d < 0) continue
      c.set(ACCENT[this.ctx.planet.slots[i]!.districtType!] ?? 0xffffff)
      const cs = this.hex.corners[i]!
      cs.forEach((a, k) => {
        const b = cs[(k + 1) % cs.length]!
        mid.copy(a).add(b)
        const other = this.hex.neighbors[i]!.reduce((x, y) => this.hex.centers[y]!.dot(mid) > this.hex.centers[x]!.dot(mid) ? y : x)
        if (this.distOf(other) === d) return
        const base = pos.length / 3, E = 5
        for (let e = 0; e <= E; e++) {
          for (const s of [0.015, 0.075]) {
            q.copy(a).lerp(b, e / E).lerp(this.hex.centers[i]!, s).normalize()
            pos.push(q.x, q.y, q.z)
            col.push(c.r, c.g, c.b)
            dist.push(d)
            lift.push(isWater(this.ctx.planet, i) ? this.padRadius(i) - 1 : 0)
          }
          if (e < E) {
            const n = base + e * 2
            ix.push(n, n + 1, n + 2, n + 1, n + 3, n + 2)
          }
        }
      })
    }
    if (!ix.length) return
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3))
    g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1))
    g.setAttribute('aLift', new THREE.Float32BufferAttribute(lift, 1))
    g.setIndex(ix)
    this.borders = new THREE.Mesh(g, this.borderMat)
    this.borders.frustumCulled = false
    this.borders.renderOrder = 4
    this.group.add(this.borders)
  }

  private buildOrbit() {
    const count = this.ctx.planet.slots.length - this.tiles
    const { axis, dirs } = orbitalDirs(this.ctx.capDir, this.ctx.camTangent, Math.max(1, count))
    dirs.slice(0, count).forEach((dir) => {
      const pos = dir.clone().multiplyScalar(ORBIT_R)
      const ring = new THREE.Mesh(
        mergeGeometries([new THREE.TorusGeometry(0.075, 0.0022, 6, 6), new THREE.TorusGeometry(0.009, 0.002, 6, 24)])!,
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }))
      ring.position.copy(pos)
      const z = axis.clone().addScaledVector(dir, -axis.dot(dir)).normalize()
      const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new V().crossVectors(dir, z), dir, z))
      ring.quaternion.copy(quat)
      this.group.add(ring)
      this.orbit.push({ ring, pos, quat })
    })
    return axis
  }

  /** Orbital ring + elevators: appears once a planet is really industrialised. */
  private buildDecor() {
    this.decor.clear()
    this.elevators = []
    const p = this.ctx.planet
    const stations = p.slots.slice(this.tiles).filter(s => s.districtType || s.buildingId).length
    const m = materials()
    if (p.isHomeworld && stations >= 3) {
      const q = new THREE.Quaternion().setFromUnitVectors(new V(0, 0, 1), this.orbitAxis)
      const ring = new THREE.Group()
      ring.quaternion.copy(q)
      const tube = new THREE.Mesh(new THREE.TorusGeometry(ORBIT_R, 0.0085, 6, 300), m.hull)
      const rail = new THREE.Mesh(new THREE.TorusGeometry(ORBIT_R, 0.0022, 4, 300), glow(0x9fd4ff, 1.5))
      rail.scale.setScalar(1.0085)
      const N = 180
      const seg = new THREE.InstancedMesh(new THREE.BoxGeometry(0.03, 0.018, 0.034), m.tower, N)
      const mm = new THREE.Matrix4()
      for (let i = 0; i < N; i++) {
        const a = i / N * Math.PI * 2
        mm.compose(new V(Math.cos(a) * ORBIT_R, Math.sin(a) * ORBIT_R, 0), new THREE.Quaternion().setFromAxisAngle(new V(0, 0, 1), a), new V(i % 5 ? 0.7 : 1.5, 1, i % 5 ? 0.8 : 1.7))
        seg.setMatrixAt(i, mm)
      }
      seg.frustumCulled = false
      ring.add(tube, rail, seg)
      this.decor.add(ring)
      // Space elevators on the pentagons closest to the ring plane.
      p.slots.slice(0, this.tiles).forEach((s, i) => {
        if (s.buildingId !== 'bld:landing-pad' || this.hex.corners[i]!.length !== 5) return
        const d = this.hex.centers[i]!
        const r0 = this.padRadius(i), r1 = ORBIT_R + 0.12
        const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.0009, 0.0016, r1 - r0, 6), glow(0xbfe4ff, 0.8))
        cable.position.copy(d).multiplyScalar((r0 + r1) / 2)
        cable.quaternion.setFromUnitVectors(new V(0, 1, 0), d)
        const top = new THREE.Mesh(new THREE.OctahedronGeometry(0.02), m.hull)
        top.position.copy(d).multiplyScalar(r1)
        this.decor.add(cable, top)
        for (let k = 0; k < 3; k++) {
          const car = new THREE.Mesh(new THREE.CylinderGeometry(0.0034, 0.0034, 0.012, 8), glow(0xffe2b0, 2.4))
          car.quaternion.copy(cable.quaternion)
          this.decor.add(car)
          this.elevators.push({ car, dir: d })
        }
      })
    }
  }

  private buildTraffic() {
    const n = 260
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3))
    const c = document.createElement('canvas')
    c.width = c.height = 32
    const x = c.getContext('2d')!
    const gr = x.createRadialGradient(16, 16, 0, 16, 16, 16)
    gr.addColorStop(0, '#fff')
    gr.addColorStop(0.3, 'rgba(255,255,255,.6)')
    gr.addColorStop(1, 'rgba(255,255,255,0)')
    x.fillStyle = gr
    x.fillRect(0, 0, 32, 32)
    const p = new THREE.Points(g, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(c), color: 0xffd9a0, size: 4, sizeAttenuation: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    p.frustumCulled = false
    p.renderOrder = 5
    this.group.add(p)
    return p
  }

  isOrbital(i: number) {
    return i >= this.tiles
  }

  /** Slot anchor in planet-radius space (labels, picking). */
  anchor(i: number, lift = 0.1) {
    if (this.isOrbital(i)) return this.orbit[i - this.tiles]!.pos.clone()
    return this.hex.centers[i]!.clone().multiplyScalar(this.padRadius(i) + lift * this.hexR * 4)
  }

  /** Ray in planet-radius space → surface slot or null. */
  pick(o: THREE.Vector3, d: THREE.Vector3): number | null {
    const hitAt = (R: number) => {
      const b = o.dot(d), q = b * b - (o.dot(o) - R * R)
      return q < 0 ? null : o.clone().addScaledVector(d, -b - Math.sqrt(q)).normalize()
    }
    let p = hitAt(1.02) ?? hitAt(1)
    if (!p) return null
    let i = nearestTile(this.hex, p)
    // Second look at that tile's own height, so mountains stay clickable.
    p = hitAt(this.padRadius(i)) ?? p
    i = nearestTile(this.hex, p)
    return i
  }

  private mount(root: THREE.Object3D, i: number) {
    if (this.isOrbital(i)) {
      const o = this.orbit[i - this.tiles]!
      root.position.copy(o.pos)
      root.quaternion.copy(o.quat)
      root.scale.setScalar(0.19)
    } else {
      const n = this.hex.centers[i]!
      root.position.copy(n).multiplyScalar(this.padRadius(i))
      root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(this.hex.xAxis[i]!, n, new V().crossVectors(this.hex.xAxis[i]!, n)))
      root.scale.setScalar(this.hexR * 0.98)
    }
    root.updateMatrix()
  }

  private nodeOffset(i: number, k: number, total: number): [number, number] {
    if (this.isOrbital(i) || total === 1) return [0, 0]
    return ([[-0.27, 0.12], [0.3, -0.1], [0.0, -0.42]] as Array<[number, number]>)[k] ?? [0, 0.4]
  }

  /** What stands on a slot: completed district nodes, or one completed stand-alone building. */
  private standing(planet: Planet, i: number) {
    const s = planet.slots[i]!
    if (s.districtType) return { type: s.districtType as string, nodes: s.nodes ?? [] }
    if (s.buildingId && !s.isConstructing) return { type: 'civic', nodes: [s.buildingId] }
    return { type: null, nodes: [] as BuildingId[] }
  }

  /** Extensions look like a smaller copy of the district's first building. */
  private scaleOf(i: number) {
    return (this.ctx.planet.slots[i] as FieldSlot).ext ? 0.62 : 1
  }

  /** Sync 3D state with the slots (planned orders are already in them, see growth.mirror). */
  sync(planet: Planet, animate: boolean) {
    this.ctx.planet = planet
    this.markSig = ''
    let dirty = false
    planet.slots.forEach((slot, i) => {
      const st = this.standing(planet, i)
      const wip = slot.isConstructing && slot.buildingId ? slot.buildingId : null
      const progress = (slot as FieldSlot).progress ?? 0
      const type = st.type ?? (wip ? findDistrictNode(wip)?.district.type ?? 'civic' : null) ?? null
      const sig = type ? `#${type}|${st.nodes.join()}|${wip}|${this.distOf(i)}` : ''
      const prev = this.sig.get(i)
      if (prev !== sig) {
        dirty = true
        const had = this.built.get(i)
        const finished = animate && Boolean(had?.construct) && st.nodes.length > 0 && !prev?.startsWith(`#${type}|${st.nodes.join()}|`)
        const started = animate && Boolean(wip) && !had?.construct
        if (had) {
          this.group.remove(had.root)
          this.built.delete(i)
        }
        this.sig.set(i, sig)
        if (type) this.built.set(i, this.buildSlot(i, type, st.nodes, wip, progress))
        if (finished) this.burst(i, ACCENT[type!] ?? 0xffffff, 1.6)
        if (started) this.drop(i, ACCENT[type!] ?? 0xffffff)
      }
      const con = this.built.get(i)?.construct
      if (con) con.progress = progress
      if (this.isOrbital(i)) this.orbit[i - this.tiles]!.ring.visible = !type
    })
    if (!dirty) {
      this.rebake()
      return
    }
    this.rebake()
    this.rebuildStatics()
    this.rebuildBorders()
    this.buildDecor()
    const active = planet.slots.map((s, i) => i).filter(i => !this.isOrbital(i) && this.standing(planet, i).nodes.length > 0)
    const set = new Set(active)
    this.routes = []
    for (const a of active) {
      for (const b of this.hex.neighbors[a]!) if (a < b && set.has(b)) this.routes.push([this.anchor(a, 0.02), this.anchor(b, 0.02)])
    }
    this.shuttles.forEach(s => this.group.remove(s.obj))
    this.shuttles = []
    if (active.length > 2) {
      const ports = planet.slots.map((s, i) => i).filter(i => this.isOrbital(i) && this.standing(planet, i).nodes.length > 0)
      for (let k = 0; k < Math.min(14, active.length); k++) {
        const obj = makeShip('unit:shuttle')
        obj.scale.setScalar(this.hexR * 0.11)
        this.group.add(obj)
        this.shuttles.push({ obj, a: this.anchor(active[(k * 7) % active.length]!, 0.01), b: k % 2 && ports.length ? this.anchor(ports[k % ports.length]!) : this.anchor(active[(k * 5 + 3) % active.length]!, 0.01), t: k * 0.31 % 1, dur: 16 + (k % 5) * 4, arc: k % 2 ? 0 : 0.1 })
      }
    }
  }

  /** All finished, non-moving geometry on the planet in a handful of instanced draws. */
  private rebuildStatics() {
    this.statics.traverse(o => (o as THREE.InstancedMesh).isInstancedMesh && (o as THREE.InstancedMesh).dispose())
    this.statics.clear()
    const buckets = new Map<string, THREE.Matrix4[]>()
    const cities: THREE.Matrix4[] = []
    const tones: THREE.Color[] = []
    const decks: THREE.Matrix4[] = []
    const q = new THREE.Quaternion()
    const root = new THREE.Object3D()
    this.ctx.planet.slots.forEach((_, i) => {
      const b = this.built.get(i)
      if (!b) return
      const { type, nodes } = this.standing(this.ctx.planet, i)
      this.mount(root, i)
      if ((this.floating || isWater(this.ctx.planet, i)) && !this.isOrbital(i)) decks.push(root.matrix.clone())
      const total = nodes.length + (b.construct ? 1 : 0)
      const spots: THREE.Vector2[] = []
      nodes.forEach((id, k) => {
        const [x, z] = this.nodeOffset(i, k, total)
        spots.push(new THREE.Vector2(x, z))
        const key = `${id}|${type}`
        const list = buckets.get(key) ?? []
        list.push(root.matrix.clone().multiply(new THREE.Matrix4().makeTranslation(x, 0, z)).scale(new V().setScalar(this.scaleOf(i))))
        buckets.set(key, list)
      })
      if (b.construct) spots.push(new THREE.Vector2(...this.nodeOffset(i, nodes.length, total)))
      if (nodes.length && !this.isOrbital(i)) {
        for (const c of cityBlocks((this.scaleOf(i) < 1 ? 70 : 120) + nodes.length * 45, i * 991 + 17, spots)) {
          cities.push(root.matrix.clone().multiply(new THREE.Matrix4().compose(new V(c.x, -0.01, c.z), q, new V(c.w, c.h, c.d))))
          tones.push(c.tone)
        }
      }
    })
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, ms: THREE.Matrix4[]) => {
      if (!ms.length) return
      const im = new THREE.InstancedMesh(geo, mat, ms.length)
      ms.forEach((x, k) => im.setMatrixAt(k, x))
      im.castShadow = im.receiveShadow = true
      im.frustumCulled = false
      this.statics.add(im)
    }
    for (const [key, ms] of buckets) {
      const [id, type] = key.split('|')
      for (const part of splitNode(id!, type!).statics) inst(part.geo, part.mat, ms)
    }
    inst(CITY_GEO, materials().city, cities)
    const city = this.statics.children[this.statics.children.length - 1] as THREE.InstancedMesh | undefined
    if (cities.length && city) tones.forEach((c, k) => city.setColorAt(k, c))
    if (decks.length) for (const part of deckParts()) inst(part.geo, part.mat, decks)
  }

  private buildSlot(i: number, type: string, nodes: BuildingId[], wip: BuildingId | null, progress: number): Built {
    const root = new THREE.Group()
    this.mount(root, i)
    const out: Built = { root, models: [] }
    const total = nodes.length + (wip ? 1 : 0)
    nodes.forEach((id, k) => {
      const m = splitNode(id, type).makeMoving()
      if (!m) return
      const [x, z] = this.nodeOffset(i, k, total)
      m.position.set(x, 0, z)
      m.scale.setScalar(this.scaleOf(i))
      root.add(m)
      out.models.push(m)
    })
    if (wip) {
      const [x, z] = this.nodeOffset(i, nodes.length, total)
      const site = new THREE.Group()
      site.position.set(x, 0, z)
      site.scale.setScalar(this.scaleOf(i))
      root.add(site)
      const solid = buildNode(wip, type)
      const plane = new THREE.Plane()
      const cache = new Map<THREE.Material, THREE.Material>()
      solid.traverse((o) => {
        const me = o as THREE.Mesh
        if (!me.isMesh) return
        const src = me.material as THREE.Material
        let c = cache.get(src)
        if (!c) {
          c = src.clone()
          c.clippingPlanes = [plane]
          c.clipShadows = true
          cache.set(src, c)
        }
        me.material = c
      })
      const holo = buildNode(wip, type)
      const hm = this.holo.clone()
      hm.depthTest = true
      hm.uniforms.uColor!.value = new THREE.Color(ACCENT[type] ?? 0xffffff)
      hm.uniforms.uTime = this.holo.uniforms.uTime!
      holo.traverse((o) => {
        const me = o as THREE.Mesh
        if (me.isMesh) {
          me.material = hm
          me.castShadow = false
          me.renderOrder = 5
        }
      })
      site.add(solid, holo)
      out.models.push(solid, holo)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.006, 6, 64).rotateX(Math.PI / 2), glow(ACCENT[type] ?? 0xffffff, 3))
      site.add(ring)
      const dn = 26
      const dg = new THREE.BufferGeometry()
      dg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(dn * 3), 3))
      const drones = new THREE.Points(dg, (this.traffic.material as THREE.PointsMaterial).clone())
      ;(drones.material as THREE.PointsMaterial).color.set(ACCENT[type] ?? 0xffffff)
      drones.frustumCulled = false
      drones.renderOrder = 5
      site.add(drones)
      out.construct = { plane, ring, drones, height: Math.max(0.12, solid.userData.height), base: site, progress, shown: progress }
    }
    this.group.add(root)
    return out
  }

  // ── placement ──
  setPlacement({ node: nodeId, type, valid, best, picked, selected }: Placement, hover: number | null) {
    const hoverDist = !nodeId && hover !== null ? this.distOf(hover) : -1
    const sig = `${nodeId}|${valid.size}|${[...valid].slice(0, 3).join()}|${[...best].join()}|${[...picked].join()}|${selected}|${hover}`
    if (sig !== this.markSig) {
      this.markSig = sig
      this.anyValid = Boolean(nodeId)
      this.borderMat.uniforms.uSel!.value = hoverDist >= 0 ? hoverDist : selected ?? -1
      this.borderMat.uniforms.uDim!.value = nodeId ? 0.55 : 1
      const c = new THREE.Color()
      for (let i = 0; i < this.tiles; i++) {
        const hot = hover === i
        const water = isWater(this.ctx.planet, i)
        const d = this.distOf(i)
        let rim: number[], fill: number[]
        if (picked.has(i)) {
          rim = [1, 0.55, 0.05, 1.3]
          fill = [1, 0.5, 0.03, 0.5]
        } else if (nodeId && valid.has(i)) {
          const gold = best.has(i)
          rim = gold ? [1, 0.55, 0.05, hot ? 1.4 : 1] : [0.24, 1, 0.66, hot ? 1.2 : 0.55]
          fill = gold ? [1, 0.5, 0.03, hot ? 0.42 : 0.28] : [0.12, 0.85, 0.54, hot ? 0.16 : 0.05]
        } else if (d >= 0) {
          c.set(ACCENT[this.ctx.planet.slots[i]!.districtType!] ?? 0xffffff)
          const on = d === hoverDist || (d === selected && !nodeId)
          rim = [c.r, c.g, c.b, nodeId ? 0.05 : on ? 0.3 : 0.1]
          fill = [c.r, c.g, c.b, nodeId ? 0.02 : on ? 0.1 : 0.035]
        } else {
          rim = nodeId ? [1, 0.35, 0.28, 0.05] : [0.8, 0.9, 1, hot ? 0.9 : water ? 0.045 : 0.12]
          fill = [0.8, 0.9, 1, hot && !nodeId ? 0.06 : 0]
        }
        this.marks.set(rim, i * 4)
        this.marks.set(fill, (this.tiles + i) * 4)
      }
      this.marksTex.needsUpdate = true
    }
    this.orbit.forEach((o, k) => {
      const i = this.tiles + k
      const m = o.ring.material as THREE.MeshBasicMaterial
      const ok = nodeId && valid.has(i)
      m.color.set(ok ? 0x3dffa8 : 0xcfe6ff)
      m.opacity = this.grid.value * (nodeId ? (ok ? (hover === i ? 1 : 0.8) : 0.08) : hover === i ? 0.8 : 0.3)
    })
    const key = nodeId && hover !== null && valid.has(hover) ? `${nodeId}@${hover}` : ''
    if (key === this.ghostKey) return
    this.ghostKey = key
    if (this.ghost) this.group.remove(this.ghost)
    this.ghost = null
    if (!key) return
    const g = buildNode(nodeId!, type!)
    const hm = this.holo.clone()
    hm.uniforms.uTime = this.holo.uniforms.uTime!
    hm.uniforms.uColor!.value = new THREE.Color(ACCENT[type!] ?? 0xffffff)
    hm.uniforms.uK!.value = 1.5
    g.traverse((o) => {
      const me = o as THREE.Mesh
      if (me.isMesh) {
        me.material = hm
        me.castShadow = false
        me.renderOrder = 5
      }
    })
    const root = new THREE.Group()
    root.add(g)
    this.mount(root, hover!)
    this.ghost = root
    this.group.add(root)
  }

  // ── effects ──
  private up(i: number) {
    return this.isOrbital(i) ? this.orbit[i - this.tiles]!.pos.clone().normalize() : this.hex.centers[i]!.clone()
  }

  private burst(i: number, color: number, size = 1) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }))
    const bg = new THREE.CylinderGeometry(0.1, 0.16, 2.2, 24, 8, true).translate(0, 1.1, 0)
    const bp = bg.attributes.position!
    const bc = new Float32Array(bp.count * 3)
    for (let k = 0; k < bp.count; k++) bc.fill(Math.pow(Math.max(0, 1 - bp.getY(k) / 2.2), 2), k * 3, k * 3 + 3)
    bg.setAttribute('color', new THREE.BufferAttribute(bc, 3))
    const beam = new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ color, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }))
    const g = new THREE.Group()
    g.add(ring, beam)
    ring.renderOrder = beam.renderOrder = 5
    this.mount(g, i)
    this.group.add(g)
    this.fx.push({ obj: g, t: 0, dur: 1.4, step: (k) => {
      ring.scale.setScalar(0.2 + k * 1.3 * size)
      ;(ring.material as THREE.MeshBasicMaterial).opacity = (1 - k) ** 2
      beam.scale.set(1 - k * 0.8, 1, 1 - k * 0.8)
      ;(beam.material as THREE.MeshBasicMaterial).opacity = (1 - k) ** 3 * 0.35
    } })
  }

  private drop(i: number, color: number) {
    const up = this.up(i)
    const end = this.anchor(i, 0.01)
    const from = end.clone().addScaledVector(up, 0.9).addScaledVector(new V().crossVectors(up, this.orbitAxis).normalize(), 0.35)
    const pod = new THREE.Group()
    pod.add(new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 8), glow(0xfff0d8, 6)))
    const dir = end.clone().sub(from).normalize()
    const trail = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.0005, 0.3, 8, 1, true).translate(0, -0.15, 0), new THREE.MeshBasicMaterial({ color: 0xffa860, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
    trail.quaternion.setFromUnitVectors(new V(0, 1, 0), dir)
    pod.add(trail)
    trail.renderOrder = 5
    this.group.add(pod)
    let landed = false
    this.fx.push({ obj: pod, t: 0, dur: 0.75, step: (k) => {
      pod.position.lerpVectors(from, end, k * k)
      if (k > 0.97 && !landed) {
        landed = true
        this.burst(i, color, 0.8)
      }
    } })
  }

  /** `cam` in planet-radius space: cull everything behind the horizon. */
  update(dt: number, cam: THREE.Vector3) {
    this.t += dt
    this.holo.uniforms.uTime!.value = this.t
    const dist = cam.length()
    const horizon = Math.acos(Math.min(1, 1 / dist))
    const cd = cam.clone().divideScalar(dist)
    for (const p of this.patches) p.mesh.visible = this.opacity.value > 0 && Math.acos(Math.min(1, Math.max(-1, p.dir.dot(cd)))) < horizon + 0.62
    if (this.anyValid) this.grid.value = Math.max(this.grid.value, 0.9 + 0.2 * Math.sin(this.t * 4))
    const cosV = Math.cos(Math.min(3.1, horizon + 0.25))
    for (const [i, b] of this.built) {
      b.root.visible = this.isOrbital(i) || this.hex.centers[i]!.dot(cd) > cosV
      if (!b.root.visible) continue
      b.models.forEach(m => m.userData.tick?.(this.t))
      const c = b.construct
      if (!c) continue
      c.shown += (c.progress - c.shown) * Math.min(1, dt * 1.6)
      const lvl = Math.max(0.03, c.shown) * c.height
      c.ring.position.y = lvl
      c.base.updateWorldMatrix(true, false)
      const upW = new V(0, 1, 0).transformDirection(c.base.matrixWorld)
      c.plane.setFromNormalAndCoplanarPoint(upW.clone().negate(), new V(0, lvl, 0).applyMatrix4(c.base.matrixWorld))
      const p = c.drones.geometry.attributes.position as THREE.BufferAttribute
      for (let k = 0; k < p.count; k++) {
        const sp = 0.5 + (k % 5) * 0.16
        const a = this.t * sp * (k % 2 ? 1 : -1) + k * 2.4
        const dive = Math.max(0, Math.sin(this.t * 1.7 * sp + k))
        const r = 0.16 + (1 - dive) * 0.26
        p.setXYZ(k, Math.cos(a) * r, lvl + (1 - dive) * 0.16 + 0.02, Math.sin(a) * r)
      }
      p.needsUpdate = true
    }
    for (const [k, e] of this.elevators.entries()) e.car.position.copy(e.dir).multiplyScalar(1.02 + 0.5 * Math.abs(((this.t * 0.05 + k * 0.37) % 2) - 1))
    const q = new V(), q2 = new V()
    const along = (a: THREE.Vector3, b: THREE.Vector3, f: number, arc: number, o: THREE.Vector3) => {
      const la = a.length(), lb = b.length()
      const ang = a.angleTo(b)
      const s = Math.sin(ang) || 1
      o.copy(a).multiplyScalar(Math.sin((1 - f) * ang) / s / la).addScaledVector(b, Math.sin(f * ang) / s / lb).normalize()
      return o.multiplyScalar(la + (lb - la) * f * f * (3 - 2 * f) + Math.sin(f * Math.PI) * arc)
    }
    const tp = this.traffic.geometry.attributes.position as THREE.BufferAttribute
    this.traffic.visible = this.routes.length > 0 && this.detail.value > 0.02
    if (this.traffic.visible) {
      for (let k = 0; k < tp.count; k++) {
        const [a, b] = this.routes[k % this.routes.length]!
        let f = (this.t * (0.06 + (k % 7) * 0.008) + k * 0.137) % 1
        if (k % 2) f = 1 - f
        along(a, b, f, this.hexR * (0.1 + (k % 4) * 0.05), q)
        tp.setXYZ(k, q.x, q.y, q.z)
      }
      tp.needsUpdate = true
      ;(this.traffic.material as THREE.PointsMaterial).opacity = Math.min(1, this.detail.value * 2)
    }
    for (const s of this.shuttles) {
      s.t += dt / s.dur
      const ph = s.t % 2
      const f = ph < 1 ? ph : 2 - ph
      along(s.a, s.b, f, s.arc, q)
      along(s.a, s.b, Math.min(1, Math.max(0, f + (ph < 1 ? 0.01 : -0.01))), s.arc, q2)
      s.obj.position.copy(q)
      s.obj.up.copy(q).normalize()
      if (q.distanceToSquared(q2) > 1e-9) {
        // lookAt works in world space: the group is only scaled and moved, so directions hold.
        const m = new THREE.Matrix4().lookAt(q2, q, s.obj.up)
        s.obj.quaternion.setFromRotationMatrix(m)
      }
    }
    void shipMaterials
    const running = this.fx
    this.fx = []
    const alive = running.filter((f) => {
      f.t += dt
      f.step(Math.min(1, f.t / f.dur))
      if (f.t >= f.dur) {
        this.group.remove(f.obj)
        return false
      }
      return true
    })
    this.fx.push(...alive) // effects may spawn effects
  }

  dispose() {
    this.gridMats.forEach(m => m.dispose())
    this.borderMat.dispose()
    this.borders?.geometry.dispose()
    this.bake?.dispose()
    this.marksTex.dispose()
    this.terrainMat?.dispose()
    this.depthMat?.dispose()
  }
}

const CITY_GEO = (() => {
  const g = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
  const uv = g.attributes.uv!, n = g.attributes.normal!
  // Windows belong on walls: roofs sample one dark texel.
  for (let i = 0; i < uv.count; i++) uv.setXY(i, Math.abs(n.getY(i)) > 0.5 ? 0.004 : uv.getX(i) * 0.25, Math.abs(n.getY(i)) > 0.5 ? 0.004 : uv.getY(i) * 0.4)
  return g
})()
let decksCache: Array<{ geo: THREE.BufferGeometry, mat: THREE.Material }> | null = null
/** Gas/ice giants have no ground: every built tile gets a platform hanging in the cloud tops. */
function deckParts() {
  if (decksCache) return decksCache
  const m = materials()
  const turn = Math.PI / 6
  const grooves = [0.34, 0.62].map(r => new THREE.RingGeometry(r, r + 0.012, 6).rotateX(-Math.PI / 2).translate(0, 0.004, 0))
  const piers = Array.from({ length: 6 }, (_, k) => {
    const a = k / 6 * Math.PI * 2 + turn
    return new THREE.BoxGeometry(0.11, 0.035, 0.26).rotateY(-a).translate(Math.cos(a) * 0.78, 0.006, Math.sin(a) * 0.78)
  })
  decksCache = [
    { geo: mergeGeometries([new THREE.CylinderGeometry(0.9, 0.74, 0.12, 6).rotateY(turn * 3).translate(0, -0.06, 0), new THREE.CylinderGeometry(0.5, 0.06, 0.34, 6).rotateY(turn * 3).translate(0, -0.26, 0)])!, mat: m.dark },
    { geo: mergeGeometries(piers)!, mat: m.tower },
    { geo: mergeGeometries([...grooves, new THREE.TorusGeometry(0.92, 0.012, 6, 6).rotateX(Math.PI / 2).translate(0, -0.05, 0)].map(g => g.toNonIndexed()))!, mat: glow(0x6fb8ff, 1) }
  ]
  return decksCache
}
