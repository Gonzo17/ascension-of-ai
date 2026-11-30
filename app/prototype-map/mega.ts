// PROTOTYPE — throwaway. Megastructures: Dyson sphere, Matrioshka brain, stellar shipyard, fortress.
import * as THREE from 'three'
import { hexSphere } from './hexsphere'
import { glow, materials, mergeByMaterial } from './buildings'
import { makeShip, shipMaterials } from './ships'
import { NOISE } from './shaders'

const V = THREE.Vector3
export const R_DYSON = 54
export interface Mega {
  group: THREE.Group
  radius: number
  setBuild: (k: number) => void
  /** cam: camera position relative to the structure's centre, in its own units. */
  tick: (t: number, dt: number, cam: THREE.Vector3) => void
}
const hash1 = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

/** Hex plates on a sphere; every vertex knows its plate centre, build order and hex-edge distance. */
function plates(freq: number, thick: number, gap: number, order: (c: THREE.Vector3, i: number) => number) {
  const h = hexSphere(freq)
  const raw = h.centers.map((c, i) => ({ i, o: order(c, i) })).sort((a, b) => a.o - b.o)
  const rank = new Float32Array(h.n)
  raw.forEach((r, k) => {
    rank[r.i] = (k + 0.5) / h.n
  })
  const pos: number[] = [], nor: number[] = [], cen: number[] = [], inf: number[] = [], loc: number[] = []
  const push = (p: THREE.Vector3, n: THREE.Vector3, i: number, face: number, edge: number) => {
    const c = h.centers[i]!
    pos.push(p.x, p.y, p.z)
    nor.push(n.x, n.y, n.z)
    cen.push(c.x, c.y, c.z)
    inf.push(rank[i]!, hash1(i), face, edge)
    const d = p.clone().sub(c)
    loc.push(d.dot(h.xAxis[i]!) / h.hexR, d.dot(h.zAxis[i]!) / h.hexR)
  }
  for (let i = 0; i < h.n; i++) {
    const c = h.centers[i]!
    const cs = h.corners[i]!.map(q => q.clone().lerp(c, gap))
    const top = cs.map(q => q.clone().multiplyScalar(1 + thick / 2)), bot = cs.map(q => q.clone().multiplyScalar(1 - thick / 2))
    const ct = c.clone().multiplyScalar(1 + thick / 2), cb = c.clone().multiplyScalar(1 - thick / 2)
    const neg = c.clone().negate()
    for (let k = 0; k < cs.length; k++) {
      const m = (k + 1) % cs.length
      // Corner order may run either way round; keep faces outward.
      const flip = new V().subVectors(top[k]!, ct).cross(new V().subVectors(top[m]!, ct)).dot(c) < 0
      const [a, b] = flip ? [m, k] : [k, m]
      push(ct, c, i, 0, 0)
      push(top[a]!, c, i, 0, 1)
      push(top[b]!, c, i, 0, 1)
      push(cb, neg, i, 1, 0)
      push(bot[b]!, neg, i, 1, 1)
      push(bot[a]!, neg, i, 1, 1)
      const sn = new V().addVectors(cs[a]!, cs[b]!).multiplyScalar(0.5).sub(c).normalize()
      for (const q of [top[a]!, bot[a]!, top[b]!, top[b]!, bot[a]!, bot[b]!]) push(q, sn, i, 2, 1)
    }
  }
  const g = new THREE.BufferGeometry()
  const attr = (n: string, d: number[], k: number) => g.setAttribute(n, new THREE.Float32BufferAttribute(d, k))
  attr('position', pos, 3)
  attr('normal', nor, 3)
  attr('aC', cen, 3)
  attr('aI', inf, 4)
  attr('aL', loc, 2)
  g.boundingSphere = new THREE.Sphere(new V(), 1.6)
  return { geo: g, h, rank }
}

const PLATE_VERT = /* glsl */`
attribute vec3 aC; attribute vec4 aI; attribute vec2 aL; uniform float uBuild,uTime,uPix,uFly; varying vec3 vN,vP,vC; varying vec4 vI; varying vec2 vL; varying float vB;
void main(){ float w=.045*uFly+.0001; float b=clamp((uBuild*(1.+w)-aI.x)/w,0.,1.); vB=b; float e=b*b*(3.-2.*b);
  vec3 p=position; if(b<=0.) { gl_Position=vec4(2.,2.,2.,1.); return; }
  vec3 from=aC*(1.22+.2*aI.y)+cross(aC,vec3(.2,1.,.1))*(.25*(aI.y-.5));
  p=mix(from+(position-aC)*.55,position,e); vN=normal; vP=p; vC=aC; vI=aI; vL=aL;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.); }`

const FILL = new V(0.35, 0.75, 0.55).normalize()

export function buildDyson(tint: THREE.Vector3, beams: () => THREE.Vector3[]): Mega {
  const group = new THREE.Group()
  const swirl = (c: THREE.Vector3) => {
    const a = Math.atan2(c.z, c.x)
    // Polar caps first, then bands spiral towards the ecliptic; the planets keep their sun longest.
    return 1 - Math.abs(c.y) + 0.13 * Math.sin(a * 3 + c.y * 7) + 0.06 * Math.sin(a * 7 - c.y * 3)
  }
  const { geo, h, rank } = plates(17, 0.012, 0.07, (c, i) => swirl(c) + (hash1(i) - 0.5) * 0.1)
  const u = { uBuild: { value: 0.6 }, uTime: { value: 0 }, uCam: { value: new V() }, uTint: { value: tint }, uFill: { value: FILL }, uPix: { value: 1 }, uFly: { value: 1 } }
  const mat = new THREE.ShaderMaterial({
    uniforms: u, vertexShader: PLATE_VERT,
    fragmentShader: /* glsl */`varying vec3 vN,vP,vC; varying vec4 vI; varying vec2 vL; varying float vB; uniform vec3 uCam,uTint,uFill; uniform float uTime;
      ${NOISE}
      void main(){ vec3 N=normalize(vN), V=normalize(uCam-vP); float edge=vI.w; float rnd=vI.y; vec3 c;
        float hx=max(abs(vL.x),abs(vL.x)*.5+abs(vL.y)*.866);
        if(vI.z>1.5){ c=uTint*mix(.5,.3,1.-vB); }
        else if(vI.z>.5){ // sunward face: gold-hot collector cells
          vec2 g=abs(fract(vL*7.)-.5); float cell=smoothstep(.46,.4,max(g.x,g.y)); float mu=max(dot(N,V),0.);
          c=mix(uTint,vec3(1.,.5,.16),.5)*(.05+.3*cell*(.5+.5*rnd))*(.4+.8*mu); c+=uTint*smoothstep(.9,.97,edge)*.16; }
        else {
          vec2 g=abs(fract(vL*5.+rnd*3.)-.5); float seam=smoothstep(.47,.5,max(g.x,g.y)); float sub=smoothstep(.02,.0,abs(hx-.52))+smoothstep(.02,.0,abs(hx-.3));
          float grain=.75+.5*gnoise(vP*140.); vec3 base=mix(vec3(.05,.056,.066),vec3(.12,.125,.135),step(.62,rnd))*grain; base=mix(base,vec3(.16,.11,.05),step(.93,rnd));
          base*=1.-.5*seam-.35*sub; float rim=smoothstep(.88,.94,edge); base=mix(base,vec3(.2,.21,.225),rim);
          float nl=max(dot(N,uFill),0.); vec3 H=normalize(uFill+V); float sp=pow(max(dot(N,H),0.),40.);
          c=base*(.12+.75*nl)+sp*base*1.6*vec3(.8,.9,1.); float fr=pow(clamp(1.-dot(N,V),0.,1.),4.); c+=vec3(.22,.34,.5)*fr*.22;
          float rad=step(.8,fract(rnd*7.3)); float fin=smoothstep(.5,.35,abs(fract(vL.x*6.)-.5)*1.4)*smoothstep(.62,.5,hx); c+=vec3(.95,.2,.04)*fin*rad*.3*(.7+.3*sin(uTime*.7+rnd*40.));
          vec2 wp=floor(vL*26.); float w=step(.93,hash33(vec3(wp,rnd*99.)).x*.5+.5)*smoothstep(.3,.1,length(fract(vL*26.)-.5))*smoothstep(.75,.7,hx); c+=vec3(1.,.78,.45)*w*.9;
          float nav=step(.965,fract(rnd*31.7))*smoothstep(.07,.0,length(vL)); c+=vec3(1.,.15,.1)*nav*3.*step(.5,fract(uTime*.5+rnd*9.)); }
        c+=vec3(.3,.7,1.)*(1.-smoothstep(.2,1.,vB))*(.12+.9*smoothstep(.9,.97,edge)); gl_FragColor=vec4(c,1.); }`
  })
  const shell = new THREE.Mesh(geo, mat)
  group.add(shell)

  // Scaffold lattice just ahead of the building front.
  const lp: number[] = [], lo: number[] = []
  h.corners.forEach((cs, i) => cs.forEach((q, k) => {
    const p = cs[(k + 1) % cs.length]!
    lp.push(q.x, q.y, q.z, p.x, p.y, p.z)
    lo.push(rank[i]!, rank[i]!)
  }))
  const lg = new THREE.BufferGeometry()
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3))
  lg.setAttribute('aO', new THREE.Float32BufferAttribute(lo, 1))
  const lattice = new THREE.LineSegments(lg, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...u },
    vertexShader: 'attribute float aO; uniform float uBuild; varying float vA; void main(){ float d=aO-uBuild; vA=smoothstep(-.05,.0,d)*smoothstep(.16,.02,d)*step(.02,uBuild); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'varying float vA; uniform vec3 uTint; void main(){ if(vA<.01) discard; gl_FragColor=vec4(mix(uTint,vec3(.5,.8,1.),.35)*vA*.55,1.); }'
  }))
  lattice.frustumCulled = false
  group.add(lattice)

  // Builder swarm: thousands of drones around the front.
  const sn = 5200
  const sp = new Float32Array(sn * 3), so = new Float32Array(sn * 2)
  for (let k = 0; k < sn; k++) {
    const i = Math.floor(Math.random() * h.n)
    h.centers[i]!.clone().add(new V().randomDirection().multiplyScalar(0.03)).toArray(sp, k * 3)
    so.set([rank[i]!, Math.random()], k * 2)
  }
  const sg = new THREE.BufferGeometry()
  sg.setAttribute('position', new THREE.BufferAttribute(sp, 3))
  sg.setAttribute('aO', new THREE.BufferAttribute(so, 2))
  const swarm = new THREE.Points(sg, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...u },
    vertexShader: `attribute vec2 aO; uniform float uBuild,uTime,uPix; varying float vA; varying float vR; void main(){ float d=aO.x-uBuild; vR=aO.y; float act=smoothstep(-.06,-.01,d)*smoothstep(.1,.02,d)*step(.01,uBuild)*step(uBuild,.995); float s=uTime*(.3+vR*.8)+vR*60.; vec3 j=vec3(sin(s),cos(s*1.3),sin(s*.7+2.))*.02; vec3 p=normalize(position)*(1.01+.05*abs(sin(s*.5)))+j;
      vA=act; vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv; gl_PointSize=clamp(uPix*.14/-mv.z,1.2,7.); if(act<.02) gl_Position=vec4(2.,2.,2.,1.); }`,
    fragmentShader: 'varying float vA; varying float vR; void main(){ float r=length(gl_PointCoord*2.-1.); if(r>1.) discard; gl_FragColor=vec4(mix(vec3(.5,.85,1.),vec3(1.,.75,.4),step(.6,vR))*vA*exp(-r*r*3.)*1.6,1.); }'
  }))
  swarm.frustumCulled = false
  swarm.renderOrder = 6
  group.add(swarm)

  // Two open carrier rings, so it reads as engineering rather than as a ball.
  const ringMat = materials().hull
  for (const [r, y] of [[1.045, 0.0], [0.62, 0.86], [0.62, -0.86]] as const) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.006, 6, 220).rotateX(Math.PI / 2), ringMat)
    const lamp = new THREE.Mesh(new THREE.TorusGeometry(r * 1.006, 0.0016, 4, 220).rotateX(Math.PI / 2), glow(0xffc27a, 2))
    ring.position.y = lamp.position.y = y
    group.add(ring, lamp)
  }

  // Power beams to your worlds.
  const beamMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { ...u },
    vertexShader: 'varying vec2 vUv; varying float vF; void main(){ vUv=uv; vec4 mv=modelViewMatrix*vec4(position,1.); vF=abs(dot(normalize(normalMatrix*normal),normalize(mv.xyz))); gl_Position=projectionMatrix*mv; }',
    fragmentShader: 'varying vec2 vUv; varying float vF; uniform float uTime,uBuild; uniform vec3 uTint; void main(){ float f=.55+.45*sin(vUv.y*90.-uTime*9.); float a=vF*vF*f*smoothstep(0.,.1,vUv.y)*smoothstep(1.,.93,vUv.y); gl_FragColor=vec4(mix(uTint,vec3(1.,.95,.8),.4)*a*.42*smoothstep(.1,.3,uBuild),1.); }'
  })
  const beamMeshes: THREE.Mesh[] = []
  for (const to of beams()) {
    const d = to.clone().normalize()
    const len = to.length() - 1.06 - 9.6 / R_DYSON
    const me = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, len, 10, 1, true), beamMat)
    me.position.copy(d).multiplyScalar(1.06 + len / 2)
    me.quaternion.setFromUnitVectors(new V(0, 1, 0), d)
    me.renderOrder = 4
    const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.022, 0.05, 20, 1, true), shipMaterials().amber)
    dish.position.copy(d).multiplyScalar(1.05)
    dish.quaternion.copy(me.quaternion)
    group.add(me, dish)
    beamMeshes.push(me)
  }
  group.scale.setScalar(R_DYSON)
  return {
    group, radius: R_DYSON * 1.05,
    setBuild(k) {
      u.uBuild.value = k
    },
    tick(t, _dt, cam) {
      u.uTime.value = t
      u.uCam.value.copy(cam)
      void beamMeshes
    }
  }
}

/** Nested computing shells: each layer lives on the waste heat of the one inside. */
export function buildMatrioshka(): Mega {
  const group = new THREE.Group()
  const RS = [0.6, 0.7, 0.8, 0.9, 1.02]
  const FREQ = [9, 11, 13, 15, 17]
  const COVER = [0.72, 0.66, 0.58, 0.5, 0.4]
  const HEAT: Array<[number, number, number]> = [[1.0, 0.8, 0.5], [1.0, 0.5, 0.18], [0.95, 0.28, 0.08], [0.6, 0.12, 0.05], [0.3, 0.06, 0.06]]
  const shells = RS.map((r, k) => {
    const { geo } = plates(FREQ[k]!, 0.014, 0.1, (c, i) => {
      const n = Math.sin(c.x * (4 + k) + k * 2) + Math.sin(c.y * (5 + k) + k) + Math.sin(c.z * (4.5 + k) - k * 3)
      return n * 0.5 + hash1(i + k * 999) * 0.55
    })
    const u = { uBuild: { value: COVER[k]! }, uTime: { value: 0 }, uCam: { value: new V() }, uHeat: { value: new V(...HEAT[k]!) }, uK: { value: k }, uPix: { value: 1 }, uFly: { value: 0 }, uFill: { value: FILL } }
    const mat = new THREE.ShaderMaterial({
      uniforms: u, vertexShader: PLATE_VERT,
      fragmentShader: /* glsl */`varying vec3 vN,vP,vC; varying vec4 vI; varying vec2 vL; varying float vB; uniform vec3 uCam,uHeat,uFill; uniform float uTime,uK;
        ${NOISE}
        float line(float v,float w){ return smoothstep(w,w*.3,abs(v)); }
        void main(){ vec3 N=normalize(vN), V=normalize(uCam-vP); float rnd=vI.y; float hx=max(abs(vL.x),abs(vL.x)*.5+abs(vL.y)*.866);
          vec3 wave=normalize(vec3(sin(uK*2.1),cos(uK*1.3),sin(uK*.7+1.))); float pulse=pow(.5+.5*sin(dot(vC,wave)*9.-uTime*(1.4+uK*.25)),14.); float pulse2=pow(.5+.5*sin(dot(vC,wave.zxy)*14.+uTime*(1.9-uK*.2)),24.);
          vec3 c;
          if(vI.z>1.5) c=uHeat*(.95-.12*uK);
          else if(vI.z>.5) c=uHeat*(.6+.6*rnd)*(.45+.75*max(dot(N,V),0.))+uHeat*.5*line(fract(vL.x*6.)-.5,.1);
          else {
            float an=floor(mod(atan(vL.y,vL.x)/1.0472+6.,6.)); float tr=0.; 
            for(int i=0;i<3;i++){ float f=float(i); vec2 q=vL; float a=(an+f)*1.0472; q=mat2(cos(a),sin(a),-sin(a),cos(a))*q; float o=(fract(rnd*(7.+f*5.))-.5)*.8; tr=max(tr,line(q.y-o*.5,.014)*step(q.x,.75)*step(-.15+o,q.x)); tr=max(tr,smoothstep(.04,.02,length(q-vec2(o*.6,o*.5)))); }
            tr*=smoothstep(.8,.76,hx); float ring=line(hx-.46,.02)+line(hx-.62,.012)*step(.5,rnd); float core=smoothstep(.16,.1,length(vL))*step(.35,rnd);
            float grain=.8+.5*gnoise(vP*90.); vec3 base=vec3(.03,.032,.04)*grain; base=mix(base,vec3(.09,.095,.11),smoothstep(.88,.94,vI.w)); float nl=max(dot(N,uFill),0.); c=base*(.35+1.1*nl);
            float act=.25+.75*step(.4,fract(rnd*13.+floor(uTime*(.3+rnd)) *.37)); c+=uHeat*(tr*.9+ring*.35+core*.8)*act*(.8+.4*sin(uTime*2.+rnd*50.));
            vec3 data=mix(vec3(.2,.75,1.),vec3(.75,.45,1.),fract(rnd*3.)); c+=data*(tr*1.6+core*1.4+.07)*(pulse*1.6+pulse2);
            float fr=pow(clamp(1.-dot(N,V),0.,1.),4.); c+=uHeat*fr*.16; }
          gl_FragColor=vec4(c,1.); }`
    })
    const mesh = new THREE.Mesh(geo, mat)
    mesh.scale.setScalar(r)
    const g = new THREE.Group()
    g.add(mesh)
    const axis = new V(Math.sin(k * 2.3), 1.4, Math.cos(k * 1.7)).normalize()
    group.add(g)
    return { g, u, axis, r, speed: (k % 2 ? -1 : 1) * (0.035 - k * 0.004), full: COVER[k]! }
  })
  // Data columns between the layers.
  const N = 90
  const col = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0028, 0.0028, 1, 6, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uTime: { value: 0 } },
    vertexShader: 'varying vec2 vUv; varying float vI; void main(){ vUv=uv; vI=float(gl_InstanceID); gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }',
    fragmentShader: 'varying vec2 vUv; varying float vI; uniform float uTime; void main(){ float p=fract(vUv.y*2.-uTime*.6+vI*.37); float a=.12+pow(p,8.)*2.2; gl_FragColor=vec4(mix(vec3(.25,.7,1.),vec3(1.,.5,.25),fract(vI*.31))*a,1.); }'
  }), N)
  const m = new THREE.Matrix4()
  for (let i = 0; i < N; i++) {
    const d = new V().setFromSphericalCoords(1, Math.acos(1 - 2 * (i + 0.5) / N), i * 2.39996)
    const k = i % 4
    m.compose(d.clone().multiplyScalar(RS[k]!), new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), d), new V(1, RS[k + 1]! - RS[k]!, 1))
    col.setMatrixAt(i, m)
  }
  col.frustumCulled = false
  group.add(col)
  // Maintenance halo.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.16, 0.005, 6, 240).rotateX(Math.PI / 2), materials().dark)
  const lamp = new THREE.Mesh(new THREE.TorusGeometry(1.166, 0.0016, 4, 240).rotateX(Math.PI / 2), glow(0x58c8ff, 2.2))
  const halo = new THREE.Group()
  halo.add(ring, lamp)
  halo.rotation.set(0.35, 0, 0.2)
  group.add(halo)
  group.scale.setScalar(64)
  return {
    group, radius: 72,
    setBuild(k) {
      shells.forEach((s, i) => {
        s.u.uBuild.value = s.full * Math.min(1, Math.max(0, k * 5 - i))
      })
      col.visible = k > 0.35
    },
    tick(t, _dt, cam) {
      for (const s of shells) {
        s.g.quaternion.setFromAxisAngle(s.axis, t * s.speed)
        s.u.uTime.value = t
        s.u.uCam.value.copy(cam).applyQuaternion(s.g.quaternion.clone().invert()).divideScalar(s.r)
      }
      ;(col.material as THREE.ShaderMaterial).uniforms.uTime!.value = t
      halo.rotation.y = t * 0.02
    }
  }
}

function solid(build: (g: THREE.Group) => void) {
  const g = new THREE.Group()
  build(g)
  const out = new THREE.Group()
  for (const p of mergeByMaterial(g)) {
    const me = new THREE.Mesh(p.geo, p.mat)
    me.castShadow = me.receiveShadow = true
    out.add(me)
  }
  return out
}
const put = (g: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
  if (m === materials().tower) {
    const uv = geo.attributes.uv!
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 5, uv.getY(i) * 2)
  }
  const me = new THREE.Mesh(geo, m)
  me.position.set(x, y, z)
  me.rotation.set(rx, ry, rz)
  g.add(me)
}

export function buildShipyard(color: string): Mega {
  const group = new THREE.Group()
  const m = materials()
  const sm = shipMaterials()
  group.add(solid((g) => {
    for (let i = 0; i < 7; i++) {
      const z = -6 + i * 2
      put(g, new THREE.TorusGeometry(2.3, 0.13, 6, 6), i % 3 ? sm.plate : sm.amber, 0, 0, z)
      put(g, new THREE.TorusGeometry(2.46, 0.03, 4, 6), glow(0xffc27a, i % 2 ? 0.6 : 1.8), 0, 0, z)
      for (let k = 0; k < 3; k++) {
        const a = k * 2.094 + i * 0.6
        put(g, new THREE.BoxGeometry(0.12, 1.1, 0.12), sm.amber, Math.cos(a) * 1.7, Math.sin(a) * 1.7, z, 0, 0, a + Math.PI / 2)
        put(g, new THREE.SphereGeometry(0.07, 8, 6), glow(0x9fe8ff, 4), Math.cos(a) * 1.15, Math.sin(a) * 1.15, z)
      }
    }
    for (let k = 0; k < 6; k++) {
      const a = k * Math.PI / 3
      put(g, new THREE.BoxGeometry(0.16, 0.16, 12.4), sm.plate, Math.cos(a) * 2.3, Math.sin(a) * 2.3, 0, 0, 0, a)
    }
    put(g, new THREE.CylinderGeometry(1.1, 1.3, 2.2, 8).rotateZ(Math.PI / 2), m.tower, 4.4, 0, -2)
    put(g, new THREE.CylinderGeometry(0.9, 0.9, 5, 8).rotateX(Math.PI / 2), m.tower, 4.4, 0, 1)
    put(g, new THREE.BoxGeometry(2.4, 0.3, 0.6), sm.plate, 3, 0, -2)
    put(g, new THREE.BoxGeometry(2.4, 0.3, 0.6), sm.plate, 3, 0, 2)
    for (const s of [-1, 1]) {
      put(g, new THREE.BoxGeometry(0.06, 4.4, 2.4), m.panel, -4.2, s * 3.4, -2)
      put(g, new THREE.BoxGeometry(0.06, 4.4, 2.4), m.panel, -4.2, s * 3.4, 2)
      put(g, new THREE.BoxGeometry(0.2, 9, 0.2), sm.plate, -4.2, 0, s * 2)
    }
    put(g, new THREE.BoxGeometry(2.2, 0.2, 0.2), sm.plate, -3.3, 0, 0)
    for (let i = 0; i < 12; i++) put(g, new THREE.BoxGeometry(0.5, 0.5, 0.7), [sm.rust, sm.teal, sm.amber][i % 3]!, 4.4 + (i % 2) * 0.55, -1.6 - Math.floor(i / 6) * 0.55, -1.6 + (i % 6) * 0.75)
  }))
  // The ship on the slip: finished up to the welding front, skeleton beyond it.
  const hull = makeShip('unit:dreadnought', color)
  hull.scale.setScalar(10)
  const plane = new THREE.Plane()
  hull.traverse((o) => {
    const me = o as THREE.Mesh
    if (!me.isMesh) return
    if (me.name === 'trail') {
      me.visible = false
      return
    }
    me.material = (me.material as THREE.Material).clone()
    ;(me.material as THREE.Material).clippingPlanes = [plane]
  })
  group.add(hull)
  const wire = makeShip('unit:dreadnought', color)
  wire.scale.setScalar(10)
  const wm = new THREE.MeshBasicMaterial({ color: 0x3fa8d8, wireframe: true, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending })
  wire.traverse((o) => {
    const me = o as THREE.Mesh
    if (!me.isMesh) return
    if (me.name === 'trail') me.visible = false
    else me.material = wm
  })
  group.add(wire)
  const sg = new THREE.BufferGeometry()
  const n = 160
  sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  const sparks = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xbfe8ff, size: 3, sizeAttenuation: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))
  sparks.frustumCulled = false
  group.add(sparks)
  let front = 0.5
  return {
    group, radius: 7.2,
    setBuild(k) {
      front = k
    },
    tick(t, _dt, cam) {
      sparks.visible = cam.length() < 130
      const z = -5 + front * 10
      group.updateWorldMatrix(true, false)
      const nrm = new V(0, 0, -1).transformDirection(group.matrixWorld)
      plane.setFromNormalAndCoplanarPoint(nrm, new V(0, 0, z).applyMatrix4(group.matrixWorld))
      const p = sg.attributes.position as THREE.BufferAttribute
      for (let k = 0; k < n; k++) {
        const s = Math.floor(t * 6 + k * 0.37)
        const a = hash1(k + s * 13) * 6.28
        const r = 0.3 + hash1(k * 3 + s) * 0.9
        const f = (t * 6 + k * 0.37) % 1
        p.setXYZ(k, Math.cos(a) * r * (1 + f * 0.5), Math.sin(a) * r * (0.6 + f * 0.5), z + (hash1(k + s) - 0.5) * 0.5)
      }
      p.needsUpdate = true
    }
  }
}

export function buildFortress(color: string): Mega {
  const group = new THREE.Group()
  const m = materials()
  const sm = shipMaterials()
  group.add(solid((g) => {
    put(g, new THREE.IcosahedronGeometry(1.25, 1), sm.plate)
    put(g, new THREE.CylinderGeometry(0.6, 0.9, 3.4, 10), m.tower)
    put(g, new THREE.CylinderGeometry(0.9, 0.5, 0.6, 10), sm.hull, 0, 1.9, 0)
    put(g, new THREE.CylinderGeometry(0.5, 0.9, 0.6, 10), sm.hull, 0, -1.9, 0)
    put(g, new THREE.CylinderGeometry(0.02, 0.06, 2, 6), sm.dark, 0, 3.1, 0)
    put(g, new THREE.SphereGeometry(0.09, 8, 6), glow(0xff5540, 5), 0, 4.1, 0)
    put(g, new THREE.TorusGeometry(2.7, 0.2, 8, 12).rotateX(Math.PI / 2), sm.hull)
    put(g, new THREE.TorusGeometry(2.92, 0.03, 6, 48).rotateX(Math.PI / 2), glow(new THREE.Color(color).getHex(), 2.4))
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2
      const c = Math.cos(a), s = Math.sin(a)
      if (i % 2 === 0) put(g, new THREE.BoxGeometry(1.8, 0.18, 0.22), sm.plate, c * 1.8, 0, s * 1.8, 0, -a, 0)
      put(g, new THREE.CylinderGeometry(0.2, 0.28, 0.4, 10), sm.hull, c * 2.7, 0.3, s * 2.7)
      put(g, new THREE.BoxGeometry(0.9, 0.06, 0.06), sm.dark, c * 3.1, 0.42, s * 3.1, 0, -a, 0.12)
      put(g, new THREE.BoxGeometry(0.9, 0.06, 0.06), sm.dark, c * 3.1, 0.3, s * 3.1, 0, -a, 0.12)
    }
    for (let i = 0; i < 4; i++) {
      const a = i / 4 * Math.PI * 2 + 0.4
      put(g, new THREE.ConeGeometry(0.2, 2.6, 6).rotateZ(-Math.PI / 2), sm.plate, Math.cos(a) * 4, 0, Math.sin(a) * 4, 0, -a, 0)
    }
  }))
  const u = { uTime: { value: 0 }, uC: { value: new THREE.Color(color) } }
  const shield = new THREE.Mesh(new THREE.IcosahedronGeometry(5.6, 12), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: u,
    vertexShader: 'varying vec3 vN,vP,vO; void main(){ vO=normalize(position); vec4 mv=modelViewMatrix*vec4(position,1.); vN=normalMatrix*normal; vP=mv.xyz; gl_Position=projectionMatrix*mv; }',
    fragmentShader: `varying vec3 vN,vP,vO; uniform float uTime; uniform vec3 uC; ${NOISE} void main(){ float f=pow(clamp(1.-abs(dot(normalize(vN),normalize(vP))),0.,1.),3.); vec2 w=worley(vO*9.); float cell=smoothstep(.5,.75,w.x); float p=pow(.5+.5*sin(vO.y*6.-uTime*1.2),20.); gl_FragColor=vec4(mix(uC,vec3(.4,.75,1.),.6)*(f*.22+cell*.02+p*.05*(.3+cell)+f*cell*.2),1.); }`
  }))
  shield.renderOrder = 5
  group.add(shield)
  return {
    group, radius: 4.6,
    setBuild() {},
    tick(t, dt) {
      u.uTime.value = t
      group.children[0]!.rotation.y += dt * 0.08
    }
  }
}
