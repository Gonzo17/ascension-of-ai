// PROTOTYPE — throwaway. A galaxy is a real photo turned into particles, so you can fly into it.
import * as THREE from 'three'
import { DISC_FRAG, POINTS_FRAG, POINTS_VERT, QUAD_VERT } from './shaders'

export interface GalaxyPhoto { url: string, cx: number, cy: number, angle: number, squash: number, reach: number, boost: number }
/** Photos that show a whole galaxy; the tilted ones are deprojected (rotate + stretch the minor axis). */
export const PHOTOS: GalaxyPhoto[] = [
  { url: '/galaxies/3.webp', cx: 0.497, cy: 0.452, angle: 0, squash: 1, reach: 0.4, boost: 1 },
  { url: '/galaxies/0.webp', cx: 0.505, cy: 0.49, angle: 1.31, squash: 0.52, reach: 0.31, boost: 1 },
  { url: '/galaxies/5.webp', cx: 0.53, cy: 0.5, angle: -0.35, squash: 0.5, reach: 0.4, boost: 1.5 }
]

async function pixels(url: string) {
  const img = new Image()
  img.src = url
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.drawImage(img, 0, 0)
  return x.getImageData(0, 0, c.width, c.height)
}

const gauss = () => Math.sqrt(-2 * Math.log(Math.random() + 1e-9)) * Math.cos(Math.random() * 6.283)

/** Returns N samples in the unit disc (x,z) with colour; thickness applied by the caller. */
async function samplePhoto(ph: GalaxyPhoto, n: number) {
  const im = await pixels(ph.url)
  const out: Array<[number, number, number, number, number]> = []
  const ca = Math.cos(ph.angle), sa = Math.sin(ph.angle)
  let guard = 0
  while (out.length < n && guard++ < n * 60) {
    const r = Math.sqrt(Math.random()), a = Math.random() * 6.283
    const gx = r * Math.cos(a), gz = r * Math.sin(a)
    const u = gx, v = gz * ph.squash
    const px = ph.cx + (u * ca - v * sa) * ph.reach, py = ph.cy + (u * sa + v * ca) * ph.reach
    if (px < 0 || py < 0 || px >= 1 || py >= 1) continue
    const k = ((py * im.height | 0) * im.width + (px * im.width | 0)) * 4
    const R = im.data[k]! / 255, G = im.data[k + 1]! / 255, B = im.data[k + 2]! / 255
    const l = Math.max(0, (R + G + B) / 3 - 0.05) * ph.boost
    if (Math.random() > Math.pow(l, 1.35) * 2.2 * (1 - r * r * r * 0.85)) continue
    const m = Math.max(R, G, B, 0.01)
    const sat = 1.25
    const av = (R + G + B) / 3 / m
    out.push([gx, gz, Math.max(0, av + (R / m - av) * sat), Math.max(0, av + (G / m - av) * sat), Math.max(0, av + (B / m - av) * sat)])
  }
  return out
}

/** Fallback for galaxies without a fitting photo: a barred spiral. */
function sampleSpiral(n: number, warm: boolean) {
  const out: Array<[number, number, number, number, number]> = []
  for (let i = 0; i < n; i++) {
    const r = -Math.log(1 - Math.random() * 0.93) * 0.37 * (0.9 + Math.random() * 0.2)
    if (r > 0.98) continue
    const arm = Math.floor(Math.random() * 2) * Math.PI
    const loose = Math.random() < 0.3
    const a = arm + Math.log(r + 0.08) * 3.1 + gauss() * (loose ? 0.95 : 0.2 + 0.22 * Math.random()) * (1.3 - r * 0.6)
    const core = Math.exp(-r * 5)
    const pink = Math.random() < 0.06 && r > 0.25
    const c = pink ? [1, 0.5, 0.55] : [0.66 + core * 0.4 + (warm ? 0.22 : 0), 0.72 + core * 0.12, 0.92 - core * 0.45 - (warm ? 0.3 : 0)]
    out.push([Math.cos(a) * r, Math.sin(a) * r, c[0]!, c[1]!, c[2]!])
  }
  return out
}

export async function makeGalaxy(radius: number, index: number, count: number, uniforms: Record<string, THREE.IUniform>) {
  const photo = PHOTOS[index]
  const samples = photo ? await samplePhoto(photo, count) : sampleSpiral(count, index === 4)
  const mk = (pts: typeof samples, size: (i: number) => number, thick: number, gain: number, soft: number, near: number, max: number) => {
    const p = new Float32Array(pts.length * 3), c = new Float32Array(pts.length * 3), s = new Float32Array(pts.length)
    pts.forEach((q, i) => {
      const r = Math.hypot(q[0], q[1])
      p[i * 3] = q[0] * radius
      p[i * 3 + 1] = gauss() * thick * radius * (0.35 + 2.2 * Math.exp(-r * 6))
      p[i * 3 + 2] = q[1] * radius
      c.set([q[2], q[3], q[4]], i * 3)
      s[i] = size(i)
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(p, 3))
    g.setAttribute('aColor', new THREE.BufferAttribute(c, 3))
    g.setAttribute('aSize', new THREE.BufferAttribute(s, 1))
    const m = new THREE.ShaderMaterial({
      vertexShader: POINTS_VERT, fragmentShader: POINTS_FRAG, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...uniforms, uGain: { value: gain }, uSoft: { value: soft }, uNear: { value: near }, uMin: { value: 1.3 }, uMax: { value: max } }
    })
    const o = new THREE.Points(g, m)
    o.frustumCulled = false
    return o
  }
  const group = new THREE.Group()
  const stars = mk(samples, () => radius * 0.0009 * (0.5 + Math.pow(Math.random(), 9) * 4), 0.012, 0.5, 0, 900, 5)
  const gas = mk(samples.filter((_, i) => i % 40 === 0), () => radius * (0.12 + Math.random() * 0.2), 0.008, 0.006, 1, radius * 0.05, 500)
  const core = mk([[0, 0, 1, 0.8, 0.56]], () => radius * 0.5, 0, 0.16, 1, radius * 0.05, 600)
  let map: THREE.Texture
  if (photo) {
    map = new THREE.TextureLoader().load(photo.url)
  } else {
    const c = document.createElement('canvas')
    c.width = c.height = 640
    const x = c.getContext('2d')!
    x.fillStyle = '#000'
    x.fillRect(0, 0, 640, 640)
    x.globalCompositeOperation = 'lighter'
    for (const q of samples) {
      const r = Math.random() < 0.1 ? 5 : 1.6
      x.fillStyle = `rgba(${q[2] * 255 | 0},${q[3] * 255 | 0},${q[4] * 255 | 0},${r > 2 ? 0.07 : 0.22})`
      x.beginPath()
      x.arc(320 + q[0] * 300, 320 + q[1] * 300, r, 0, 6.3)
      x.fill()
    }
    const c2 = document.createElement('canvas')
    c2.width = c2.height = 640
    const x2 = c2.getContext('2d')!
    x2.filter = 'blur(3px)'
    x2.drawImage(c, 0, 0)
    map = new THREE.CanvasTexture(c2)
  }
  map.colorSpace = THREE.SRGBColorSpace
  const ph = photo ?? { cx: 0.5, cy: 0.5, angle: 0, squash: 1, reach: 300 / 640, boost: 1 }
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    vertexShader: QUAD_VERT, fragmentShader: DISC_FRAG, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { uMap: { value: map }, uXf: { value: new THREE.Vector4(ph.cx, ph.cy, Math.cos(ph.angle), Math.sin(ph.angle)) }, uSq: { value: new THREE.Vector3(ph.squash, ph.reach, 0) }, uK: { value: 1 } }
  }))
  disc.scale.setScalar(radius)
  disc.frustumCulled = false
  const discGain = photo ? 1.05 * Math.sqrt(photo.boost) : 0.42
  group.add(disc, gas, core, stars)
  return { group, stars, gas, core, disc, discGain }
}
