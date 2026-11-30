// PROTOTYPE — throwaway. Hex tiles around a whole sphere (dual of a subdivided icosahedron:
// 10·f²+2 cells, all hexagons except the twelve pentagons every closed hex globe must have).
import * as THREE from 'three'

const V = THREE.Vector3
export interface HexSphere {
  freq: number
  n: number
  centers: THREE.Vector3[]
  corners: THREE.Vector3[][]
  neighbors: number[][]
  /** Tile frame: x points at the first corner, z completes it (y = centre direction). */
  xAxis: THREE.Vector3[]
  zAxis: THREE.Vector3[]
  /** Mean angular circumradius — the unit every building is modelled in. */
  hexR: number
}

const cache = new Map<number, HexSphere>()
export function hexSphere(freq: number): HexSphere {
  const hit = cache.get(freq)
  if (hit) return hit
  const ico = new THREE.IcosahedronGeometry(1, 0)
  const ip = ico.attributes.position!
  const centers: THREE.Vector3[] = []
  const keys = new Map<string, number>()
  const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.37, 0.61, 0.23))
  const id = (p: THREE.Vector3) => {
    const k = `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)},${Math.round(p.z * 1e4)}`
    let i = keys.get(k)
    if (i === undefined) {
      i = centers.length
      keys.set(k, i)
      centers.push(p.clone())
    }
    return i
  }
  const tris: Array<[number, number, number]> = []
  for (let f = 0; f < ip.count; f += 3) {
    const [a, b, c] = [0, 1, 2].map(k => new V().fromBufferAttribute(ip, f + k)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]
    const grid: number[][] = []
    for (let i = 0; i <= freq; i++) {
      grid.push([])
      for (let j = 0; j <= freq - i; j++) {
        grid[i]!.push(id(a.clone().multiplyScalar(freq - i - j).addScaledVector(b, i).addScaledVector(c, j).normalize()))
      }
    }
    for (let i = 0; i < freq; i++) {
      for (let j = 0; j < freq - i; j++) {
        tris.push([grid[i]![j]!, grid[i + 1]![j]!, grid[i]![j + 1]!])
        if (j < freq - i - 1) tris.push([grid[i + 1]![j]!, grid[i + 1]![j + 1]!, grid[i]![j + 1]!])
      }
    }
  }
  centers.forEach(c => c.applyQuaternion(tilt))
  const nb = centers.map(() => new Set<number>())
  const co = centers.map(() => [] as THREE.Vector3[])
  for (const t of tris) {
    const [p, q, r] = t.map(i => centers[i]!) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]
    const n = q.clone().sub(p).cross(r.clone().sub(p)).normalize()
    if (n.dot(p) < 0) n.negate()
    t.forEach((i, k) => {
      co[i]!.push(n)
      nb[i]!.add(t[(k + 1) % 3]!).add(t[(k + 2) % 3]!)
    })
  }
  const xAxis: THREE.Vector3[] = [], zAxis: THREE.Vector3[] = []
  let sum = 0, cnt = 0
  const corners = centers.map((c, i) => {
    const x = co[i]![0]!.clone().addScaledVector(c, -co[i]![0]!.dot(c)).normalize()
    const z = new V().crossVectors(x, c).normalize()
    xAxis.push(x)
    zAxis.push(z)
    return co[i]!.map((p) => {
      sum += Math.acos(Math.min(1, p.dot(c)))
      cnt++
      return { p, a: Math.atan2(p.dot(z), p.dot(x)) }
    }).sort((m, n) => m.a - n.a).map(m => m.p)
  })
  const out = { freq, n: centers.length, centers, corners, neighbors: nb.map(s => [...s]), xAxis, zAxis, hexR: sum / cnt }
  cache.set(freq, out)
  ico.dispose()
  return out
}

export function nearestTile(h: HexSphere, d: THREE.Vector3) {
  let best = 0, bd = -2
  for (let i = 0; i < h.n; i++) {
    const k = h.centers[i]!.dot(d)
    if (k > bd) {
      bd = k
      best = i
    }
  }
  return best
}

/** Cube map whose texels hold the four nearest tile ids — lets shaders skip the all-tiles loop. */
const idCache = new Map<number, THREE.CubeTexture>()
export function tileIdCube(h: HexSphere) {
  const hit = idCache.get(h.freq)
  if (hit) return hit
  const S = 128
  const faces: THREE.DataTexture[] = []
  const d = new V()
  for (let f = 0; f < 6; f++) {
    const data = new Uint8Array(S * S * 4)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        cubeDir(f, (x + 0.5) / S * 2 - 1, (y + 0.5) / S * 2 - 1, d).normalize()
        const id = [0, 0, 0, 0], dt = [-2, -2, -2, -2]
        for (let i = 0; i < h.n; i++) {
          const c = h.centers[i]!
          const k = c.x * d.x + c.y * d.y + c.z * d.z
          if (k <= dt[3]!) continue
          let s = 3
          while (s > 0 && k > dt[s - 1]!) {
            dt[s] = dt[s - 1]!
            id[s] = id[s - 1]!
            s--
          }
          dt[s] = k
          id[s] = i
        }
        data.set(id, (y * S + x) * 4)
      }
    }
    const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType)
    t.needsUpdate = true
    faces.push(t)
  }
  const cube = new THREE.CubeTexture(faces as unknown as HTMLImageElement[])
  cube.format = THREE.RGBAFormat
  cube.type = THREE.UnsignedByteType
  cube.magFilter = cube.minFilter = THREE.NearestFilter
  cube.generateMipmaps = false
  cube.flipY = false
  cube.needsUpdate = true
  idCache.set(h.freq, cube)
  return cube
}

/** GL cube-map face convention: (x, y) in −1..1 → direction. */
export function cubeDir(f: number, x: number, y: number, o = new V()) {
  if (f === 0) return o.set(1, -y, -x)
  if (f === 1) return o.set(-1, -y, x)
  if (f === 2) return o.set(x, 1, y)
  if (f === 3) return o.set(x, -1, -y)
  if (f === 4) return o.set(x, -y, 1)
  return o.set(-x, -y, -1)
}
