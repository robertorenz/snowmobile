import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** What a part is made of. */
export interface Finish {
  color: THREE.ColorRepresentation;
  rough?: number;
  metal?: number;
  /** How brightly it lights itself up, in its own colour. */
  glow?: number;
}

export type P3 = [number, number, number];

/** One cross-section of a loft: where it sits along Z, and its right-hand half from bottom centre round to top centre. */
export interface Station {
  z: number;
  pts: [number, number][];
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Builds a detailed object out of many parts, then welds them into a single
 * mesh. Colour, roughness, metalness and glow are stored per vertex, so a
 * whole snowmobile body is one draw call however many pieces it has.
 */
export class Kit {
  private parts: THREE.BufferGeometry[] = [];

  /** Adds any geometry, turned by (rx, ry, rz) and then moved to (x, y, z). */
  put(geo: THREE.BufferGeometry, f: Finish, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s);
    return this.weld(geo.applyMatrix4(_m), f);
  }

  private weld(geo: THREE.BufferGeometry, f?: Finish) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'color', 'finish'].includes(name)) g.deleteAttribute(name);
    g.morphAttributes = {};
    if (f) {
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const fin = new Float32Array(n * 3);
      _c.set(f.color);
      for (let i = 0; i < n; i++) {
        col.set([_c.r, _c.g, _c.b], i * 3);
        fin.set([f.rough ?? 0.7, f.metal ?? 0, f.glow ?? 0], i * 3);
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('finish', new THREE.BufferAttribute(fin, 3));
    }
    this.parts.push(g);
    return this;
  }

  /** A box. A radius rounds its edges off, which is what catches the light. */
  box(w: number, h: number, d: number, f: Finish, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, radius = 0) {
    const geo = radius > 0 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(radius, w / 2.01, h / 2.01, d / 2.01)) : new THREE.BoxGeometry(w, h, d);
    return this.put(geo, f, x, y, z, rx, ry, rz);
  }

  /** A round bar between two points, tapering from r0 to r1. */
  rod(a: P3, b: P3, r0: number, f: Finish, r1 = r0, sides = 7) {
    _a.set(...a);
    _b.set(...b);
    const len = _a.distanceTo(_b);
    const geo = new THREE.CylinderGeometry(r1, r0, len, sides);
    _q.setFromUnitVectors(UP, _p.copy(_b).sub(_a).normalize());
    _m.compose(_a.add(_b).multiplyScalar(0.5), _q, _s);
    return this.weld(geo.applyMatrix4(_m), f);
  }

  /** A bent tube through a list of points. */
  tube(pts: P3[], r: number, f: Finish, segments = 14, sides = 6) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    return this.put(new THREE.TubeGeometry(curve, segments, r, sides), f);
  }

  /** A side-on outline (x = forward, y = up) given thickness across the sled, centred on x. */
  plate(outline: [number, number][], width: number, f: Finish, x = 0, bevel = 0) {
    const shape = new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(z, y)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 });
    geo.rotateY(-Math.PI / 2);
    geo.translate(width / 2 - bevel + x, 0, 0);
    return this.weld(geo, f);
  }

  /**
   * A shape swept through a series of cross-sections and mirrored left to
   * right. Each panel (the strip between two neighbouring points of the
   * section) gets its own finish, and edges sharper than `crease` stay sharp.
   */
  loft(stations: Station[], paint: (panel: number, z: number) => Finish, opts: { sub?: number; crease?: number; matrix?: THREE.Matrix4 } = {}) {
    const rows = refine(stations, opts.sub ?? 3);
    const m = rows[0].pts.length;
    const pos: number[] = [];
    const col: number[] = [];
    const fin: number[] = [];
    const tri = (f: Finish, ...p: P3[]) => {
      // Sections that close to a point leave slivers with no area.
      _a.set(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]);
      _b.set(p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]);
      if (_a.cross(_b).lengthSq() < 1e-14) return;
      _c.set(f.color);
      for (const v of p) {
        pos.push(...v);
        col.push(_c.r, _c.g, _c.b);
        fin.push(f.rough ?? 0.7, f.metal ?? 0, f.glow ?? 0);
      }
    };
    const at = (r: number, j: number, side: number): P3 => [rows[r].pts[j][0] * side, rows[r].pts[j][1], rows[r].z];
    for (let r = 0; r < rows.length - 1; r++) {
      const zm = (rows[r].z + rows[r + 1].z) / 2;
      for (let j = 0; j < m - 1; j++) {
        const f = paint(j, zm);
        for (const side of [1, -1]) {
          const a = at(r, j, side);
          const b = at(r, j + 1, side);
          const c = at(r + 1, j, side);
          const d = at(r + 1, j + 1, side);
          if (side > 0) {
            tri(f, a, b, c);
            tri(f, b, d, c);
          } else {
            tri(f, a, c, b);
            tri(f, b, c, d);
          }
        }
      }
    }
    for (const [r, front] of [[0, false], [rows.length - 1, true]] as const) {
      for (let j = 0; j < m - 1; j++) {
        const f = paint(j, rows[r].z);
        const a = at(r, j, 1);
        const b = at(r, j + 1, 1);
        const a2 = at(r, j, -1);
        const b2 = at(r, j + 1, -1);
        if (front) {
          tri(f, a2, a, b);
          tri(f, a2, b, b2);
        } else {
          tri(f, a2, b, a);
          tri(f, a2, b2, b);
        }
      }
    }
    let geo: THREE.BufferGeometry = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('finish', new THREE.Float32BufferAttribute(fin, 3));
    geo = toCreasedNormals(geo, opts.crease ?? 0.5);
    if (opts.matrix) geo.applyMatrix4(opts.matrix);
    return this.weld(geo);
  }

  /** Repeats everything added so far on the other side of the sled. */
  mirror() {
    for (const g of [...this.parts]) {
      const copy = g.clone();
      copy.scale(-1, 1, 1);
      // Mirroring turns every triangle inside out: swap two corners to put it right.
      for (const name of Object.keys(copy.attributes)) {
        const a = copy.attributes[name] as THREE.BufferAttribute;
        const arr = a.array as Float32Array;
        const k = a.itemSize;
        for (let i = 0; i < a.count; i += 3) {
          for (let c = 0; c < k; c++) {
            const p = (i + 1) * k + c;
            const q = (i + 2) * k + c;
            [arr[p], arr[q]] = [arr[q], arr[p]];
          }
        }
      }
      this.parts.push(copy);
    }
    return this;
  }

  /** Moves everything over from another kit. */
  take(other: Kit) {
    this.parts.push(...other.parts);
    other.parts = [];
    return this;
  }

  /** Everything added, welded into one geometry. */
  geometry() {
    const geo = mergeGeometries(this.parts)!;
    for (const p of this.parts) p.dispose();
    this.parts = [];
    return geo;
  }

  mesh(mat: THREE.Material, parent?: THREE.Object3D) {
    const mesh = new THREE.Mesh(this.geometry(), mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent?.add(mesh);
    return mesh;
  }
}

/** Adds in-between sections along a smooth curve, so a hull described by a few stations comes out flowing. */
export function refine(stations: Station[], sub: number): Station[] {
  const list = stations[0].z > stations[stations.length - 1].z ? [...stations].reverse() : stations;
  if (sub <= 1) return list;
  const out: Station[] = [];
  const pick = (i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  for (let i = 0; i < list.length - 1; i++) {
    const [p0, p1, p2, p3] = [pick(i - 1), pick(i), pick(i + 1), pick(i + 2)];
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      const h = p2.z - p1.z;
      // Slopes allow for stations being unevenly spaced.
      const ease = (a: number, b: number, c: number, d: number) => {
        const m1 = p2.z === p0.z ? 0 : ((c - a) / (p2.z - p0.z)) * h;
        const m2 = p3.z === p1.z ? 0 : ((d - b) / (p3.z - p1.z)) * h;
        const t2 = t * t;
        const t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * b + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * c + (t3 - t2) * m2;
      };
      out.push({
        z: p1.z + h * t,
        pts: p1.pts.map((_, j) => [Math.max(0, ease(p0.pts[j][0], p1.pts[j][0], p2.pts[j][0], p3.pts[j][0])), ease(p0.pts[j][1], p1.pts[j][1], p2.pts[j][1], p3.pts[j][1])]),
      });
    }
  }
  out.push(list[list.length - 1]);
  return out;
}

/** The one material every kit mesh uses: its look comes from the vertices. */
export function kitMaterial(env: THREE.Texture | null = null) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, envMap: env });
  mat.onBeforeCompile = finishShader;
  return mat;
}

function finishShader(shader: { vertexShader: string; fragmentShader: string }) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec3 finish;\nvarying vec3 vFinish;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFinish = finish;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vFinish;')
    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
    .replace('#include <metalnessmap_fragment>', `// With no sky to mirror, bare metal would come out black.
      #ifdef USE_ENVMAP
        float metalnessFactor = vFinish.y;
      #else
        float metalnessFactor = vFinish.y * 0.25;
      #endif`)
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vFinish.z;');
}
