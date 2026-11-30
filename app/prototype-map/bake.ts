// PROTOTYPE — throwaway. Bakes a whole planet's terrain into two cube maps on the GPU
// (colour + height/lava/city/water), so the mesh, the shadows and the hex grid agree.
import * as THREE from 'three'
import { NOISE, PLANET_SURFACE } from './shaders'
import { cubeDir, tileIdCube } from './hexsphere'
import type { HexSphere } from './hexsphere'
import type { Planet, TerrainType } from '~~/shared/types/game'

export const BAKE_SIZE = 1536
const CODE: Record<TerrainType, number> = { plains: 0, mountains: 1, volcanic: 2, tundra: 3 }

const FRAG = /* glsl */`
precision highp float; precision highp int;
varying vec2 vP; uniform mat3 uFace; uniform highp samplerCube uIds; uniform highp sampler2D uTiles; uniform float uHex; uniform int uPass;
${NOISE}
float gBias=0.;
${PLANET_SURFACE.replace(/float sea=\.0;/g, 'float sea=.0; c+=gBias;').replace('float lat=abs(d.y), moist', 'c=min(c,max(c-gBias,.05)); float lat=abs(d.y), moist')}
vec4 tile(int i,int r){ return texelFetch(uTiles,ivec2(i,r),0); }
float ridge4(vec3 p){ float s=0.,a=.5; for(int i=0;i<5;i++){ float n=1.-abs(gnoise(p))*1.7; s+=a*n*n; p=p*2.07+1.7; a*=.5;} return s; }
void main(){
  vec3 d=normalize(uFace*vec3(vP,1.)); vec3 q=d/uHex;
  vec3 wp=normalize(d+uHex*.26*vec3(fbm3(q*1.6+21.),fbm3(q*1.6+57.),fbm3(q*1.6+83.)));
  ivec4 ids=ivec4(textureLod(uIds,d,0.)*255.+.5);
  float wT[4]; wT[0]=wT[1]=wT[2]=wT[3]=0.; float wWater=0.,wLand=0.,tot=0.,ore=0.,exo=0.;
  float S=26./(uHex*uHex); float pad=0.,padH=0.,padW=0.,urban=0.,cone=0.,lavaC=0.,street=0.,coreLight=0.; float a0=dot(wp,tile(ids.x,0).xyz); 
  for(int k=0;k<4;k++){
    int id=ids[k]; vec4 t=tile(id,0); vec4 m=tile(id,1); vec3 xa=tile(id,2).xyz;
    int code=int(m.x+.5); float w=exp((dot(wp,t.xyz)-a0)*S); tot+=w;
    if(t.w>.5) wWater+=w; else { wLand+=w; wT[code]+=w; if(m.y>.5&&m.y<1.5) ore+=w; if(m.y>1.5) exo+=w; }
    vec3 za=cross(xa,t.xyz); vec2 l=vec2(dot(d,xa),dot(d,za))/uHex; float r=length(l);
    if(m.z>.5&&t.w<.5){ float e=smoothstep(.98,.6,r+.18*fbm3(q*5.)); pad=max(pad,e); padH+=e*m.w; padW+=e; 
      float u=smoothstep(.92,.55,r+.2*fbm3(q*4.+9.)); urban=max(urban,u*min(1.,m.z));
      vec2 g=abs(fract(l/.052+.5)-.5); float on=step(.35,hash33(vec3(floor(l/.052+.5),float(id))).x*.5+.5); float big=max(smoothstep(.1,.0,abs(fract(l.x/.364+.5)-.5)*.364/.074),smoothstep(.1,.0,abs(fract(l.y/.364+.5)-.5)*.364/.074));
      street=max(street,u*(smoothstep(.1,.02,.5-max(g.x,g.y))*.35*on+big*.9)); coreLight=max(coreLight,exp(-r*r*7.)); }
    if(code==2&&t.w<.5){ float an=t.x*40.+t.y*23.; vec2 o=vec2(cos(an),sin(an))*(m.z>.5?.62:.2); float cr=length(l-o+.06*vec2(fbm3(q*4.),fbm3(q*4.+5.)))/(m.z>.5?.36:.62);
      float c=max(0.,1.-cr); cone=max(cone,c); if(c>0.) lavaC=max(lavaC,smoothstep(.2,.1,cr)); }
  }
  for(int k=0;k<4;k++) wT[k]/=max(wLand,1e-4);
  float lt=wLand/tot;
  #if TYPE<=1
    gBias=(lt-.5)*.34+pad*.3;
  #endif
  vec3 col; float rough,h0,land; planetSurface(d,col,rough,h0,land);
  #if TYPE>1
    land=1.;
  #endif
  float n=fbm5(q*3.); float hh=0.,lava=0.;
  float coast=1.;
  #if TYPE<=1
    coast=smoothstep(0.,.16,h0);
  #endif
  // plains: keep what you saw from orbit, with rolling relief
  float hP=.018+.045*n;
  // mountains
  float r=ridge4(q*1.15+3.); float r2=ridge4(q*3.1); float hM=.05+max(0.,r-.3)*.85+(r2-.4)*.06;
  #if TYPE==3
    hP+=h0*.16; hM*=.8;
  #endif
  // volcanic
  float vein=abs(fbm5(q*1.7+4.)); float hV=.03+.08*abs(n)+pow(cone,1.35)*.62+cone*.12*n; hV-=lavaC*.17;
  float lv=max(lavaC,smoothstep(.045,0.,vein)*(.15+.85*smoothstep(0.,.45,cone))*smoothstep(.35,.8,wT[2]));
  // tundra
  float sh=ridge4(q*2.1+7.); float hT=.03+.03*n+max(0.,sh-.45)*.3;
  hh=hP*wT[0]+hM*wT[1]+hV*wT[2]+hT*wT[3];
  hh*=mix(.25,1.,coast);
  vec3 rock=
  #if TYPE==2
    vec3(.3,.15,.08);
  #elif TYPE==3
    vec3(.2,.19,.185);
  #else
    vec3(.15,.135,.12);
  #endif
  float det=fbm5(q*9.);
  vec3 cM=rock*(1.+.9*det+.5*(r2-.5)); 
  #if TYPE<=1
    cM=mix(cM,vec3(.07,.1,.04),smoothstep(.16,.06,hM+det*.06)*.8); cM=mix(cM,vec3(.6,.64,.7),smoothstep(.36,.46,hM+det*.08));
  #elif TYPE==2
    cM=mix(cM,vec3(.45,.24,.12),smoothstep(.3,.7,fract(hM*14.+n*.6))*.5);
  #endif
  vec3 cV=vec3(.035,.028,.027)*(1.+1.2*det); cV=mix(cV,vec3(.1,.05,.035),smoothstep(.1,.4,n)*.7);
  vec3 cT=mix(vec3(.42,.48,.54),vec3(.22,.4,.56),smoothstep(.08,.2,hT)); cT*=1.+.35*det;
  #if TYPE==2
    cT=mix(cT,vec3(.6,.5,.43),.5);
  #elif TYPE==3
    cT*=.8;
  #endif
  vec3 c=col*wT[0]+cM*wT[1]+cV*wT[2]+cT*wT[3];
  ore/=max(wLand,1e-4); exo/=max(wLand,1e-4);
  float vn=smoothstep(.1,.24,fbm5(q*3.6+3.)); c=mix(c,vec3(.42,.13,.035),vn*ore*.95); c=mix(c,vec3(.22,.08,.5),vn*exo*.95);
  float cut=pad;
  hh=mix(hh,padH/max(padW,1e-4),cut); lava=lv*wT[2]*(1.-cut);
  vec3 conc=vec3(.085,.09,.1)*(1.+.5*det); c=mix(c,conc,urban*.72); c=mix(c,vec3(.16,.17,.18),street*.5*urban);
  c=mix(c,vec3(.012,.008,.008),smoothstep(0.,.5,lava));
  float water=0.;
  #if TYPE<=1
    water=1.-land; c=mix(col,c,land); hh=mix(0.,hh+.012,land); if(land<.01) hh=0.;
  #endif
  if(uPass==0) gl_FragColor=vec4(sqrt(clamp(c,0.,1.)),1.);
  else gl_FragColor=vec4(hh*uHex,lava*land,(street+coreLight*.12*urban)*land,water);
}`

export class PlanetBake {
  color: THREE.WebGLCubeRenderTarget
  data: THREE.WebGLCubeRenderTarget
  tiles: THREE.DataTexture
  private buf: Float32Array
  private mat: THREE.ShaderMaterial
  private scene = new THREE.Scene()
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  constructor(private renderer: THREE.WebGLRenderer, private hex: HexSphere, type: number, shared: Record<string, THREE.IUniform>) {
    const opt = { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }
    this.color = new THREE.WebGLCubeRenderTarget(BAKE_SIZE, { ...opt, type: THREE.UnsignedByteType })
    this.data = new THREE.WebGLCubeRenderTarget(BAKE_SIZE, { ...opt, type: THREE.HalfFloatType })
    this.color.texture.anisotropy = 8
    this.buf = new Float32Array(hex.n * 3 * 4)
    this.tiles = new THREE.DataTexture(this.buf, hex.n, 3, THREE.RGBAFormat, THREE.FloatType)
    this.mat = new THREE.ShaderMaterial({
      defines: { TYPE: type }, depthTest: false, depthWrite: false,
      uniforms: { ...shared, uFace: { value: new THREE.Matrix3() }, uIds: { value: tileIdCube(hex) }, uTiles: { value: this.tiles }, uHex: { value: hex.hexR }, uPass: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP=position.xy; gl_Position=vec4(position.xy,0.,1.); }', fragmentShader: FRAG
    })
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat)
    quad.frustumCulled = false
    this.scene.add(quad)
  }

  update(planet: Planet, padOf: (i: number) => number, urban: (i: number) => number) {
    const h = this.hex
    for (let i = 0; i < h.n; i++) {
      const s = planet.slots[i]!
      const c = h.centers[i]!
      const x = h.xAxis[i]!
      this.buf.set([c.x, c.y, c.z, (s as { water?: boolean }).water ? 1 : 0], i * 4)
      this.buf.set([CODE[(s.terrain ?? 'plains') as TerrainType], s.resourceNode === 'ore' ? 1 : s.resourceNode ? 2 : 0, urban(i), padOf(i)], (h.n + i) * 4)
      this.buf.set([x.x, x.y, x.z, 0], (h.n * 2 + i) * 4)
    }
    this.tiles.needsUpdate = true
    const r = this.renderer
    const prev = r.getRenderTarget()
    const tm = r.toneMapping
    r.toneMapping = THREE.NoToneMapping
    const m = this.mat.uniforms.uFace!.value as THREE.Matrix3
    const a = new THREE.Vector3(), b = new THREE.Vector3(), o = new THREE.Vector3()
    for (const [pass, rt] of [[0, this.color], [1, this.data]] as const) {
      this.mat.uniforms.uPass!.value = pass
      for (let f = 0; f < 6; f++) {
        cubeDir(f, 0, 0, o)
        cubeDir(f, 1, 0, a).sub(o)
        cubeDir(f, 0, 1, b).sub(o)
        m.set(a.x, b.x, o.x, a.y, b.y, o.y, a.z, b.z, o.z)
        rt.texture.generateMipmaps = f === 5
        r.setRenderTarget(rt, f)
        r.render(this.scene, this.cam)
      }
    }
    r.setRenderTarget(prev)
    r.toneMapping = tm
  }

  dispose() {
    this.color.dispose()
    this.data.dispose()
    this.tiles.dispose()
    this.mat.dispose()
  }
}

/** Cube-sphere patches; the vertex shader pushes them out to the baked height. */
export function spherePatches(P = 6, N = 48) {
  const out: Array<{ geo: THREE.BufferGeometry, dir: THREE.Vector3 }> = []
  const d = new THREE.Vector3()
  const warp = (t: number) => Math.tan(t * Math.PI / 4)
  for (let f = 0; f < 6; f++) {
    for (let py = 0; py < P; py++) {
      for (let px = 0; px < P; px++) {
        const pos = new Float32Array((N + 1) * (N + 1) * 3)
        const idx: number[] = []
        for (let y = 0; y <= N; y++) {
          for (let x = 0; x <= N; x++) {
            cubeDir(f, warp((px + x / N) / P * 2 - 1), warp((py + y / N) / P * 2 - 1), d).normalize().toArray(pos, (y * (N + 1) + x) * 3)
            if (x < N && y < N) {
              const k = y * (N + 1) + x
              idx.push(k, k + N + 1, k + 1, k + 1, k + N + 1, k + N + 2)
            }
          }
        }
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
        geo.setAttribute('normal', new THREE.BufferAttribute(pos, 3))
        // Wind outwards whatever the face orientation.
        const v = [0, N + 1, 1].map(k => new THREE.Vector3().fromArray(pos, k * 3))
        if (v[1]!.clone().sub(v[0]!).cross(v[2]!.clone().sub(v[0]!)).dot(v[0]!) < 0) for (let k = 0; k < idx.length; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2]!, idx[k + 1]!]
        geo.setIndex(idx)
        const dir = cubeDir(f, warp((px + 0.5) / P * 2 - 1), warp((py + 0.5) / P * 2 - 1)).normalize()
        geo.boundingSphere = new THREE.Sphere(dir.clone(), 1.6 / P + 0.25)
        out.push({ geo, dir })
      }
    }
  }
  return out
}
