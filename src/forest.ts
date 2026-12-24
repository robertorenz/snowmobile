import * as THREE from 'three';
import { mulberry32 } from './util';
import { foliageTexture, LEAF_CELLS } from './textures';

type V3 = [number, number, number];
type Cell = readonly [number, number, number, number];

/** One kind of tree, and how much of the forest it makes up. */
export interface TreeSpecies {
  name: string;
  /** Undergrowth rather than a tree: planted by its own rules, and not solid. */
  low?: boolean;
  /** Close up, and a cheaper stand-in for the distance (undergrowth has none: it is too small to see). */
  near: THREE.BufferGeometry;
  far?: THREE.BufferGeometry;
  share: number;
}

const V = (p: V3) => new THREE.Vector3(...p);
const UP = new THREE.Vector3(0, 1, 0);

/** Collects the textured triangles of one tree. */
class TreeMesh {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  /** Per corner: picture coordinates, how much snow it takes, and whether it is foliage (1) or wood (0). */
  private leaf: number[] = [];

  private vert(p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color, u: number, v: number, snow: number, kind: number) {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.col.push(c.r, c.g, c.b);
    this.leaf.push(u, v, snow, kind);
  }

  /** A tapering length of trunk or limb, with bark round it. Snow lies along the top of anything that isn't upright. */
  stick(a: V3, b: V3, r0: number, r1: number, color: THREE.Color, sides = 5, cell: Cell = LEAF_CELLS.bark, snow = 1) {
    const from = V(a);
    const to = V(b);
    const d = to.clone().sub(from).normalize();
    const u = (Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP.clone()).cross(d).normalize();
    const w = new THREE.Vector3().crossVectors(d, u);
    const ring = (k: number) => {
      const ang = (k / sides) * Math.PI * 2;
      return u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(w, Math.sin(ang));
    };
    const across = Math.min(1, r0 * 3.2 + 0.15);
    const up = Math.min(1, from.distanceTo(to) * 0.22 + 0.05);
    for (let k = 0; k < sides; k++) {
      const n0 = ring(k);
      const n1 = ring(k + 1);
      const u0 = cell[0] + (cell[2] - cell[0]) * across * (k / sides);
      const u1 = cell[0] + (cell[2] - cell[0]) * across * ((k + 1) / sides);
      const v0 = cell[1];
      const v1 = cell[1] + (cell[3] - cell[1]) * up;
      const p = (n: THREE.Vector3, end: THREE.Vector3, r: number) => end.clone().addScaledVector(n, r);
      const A = p(n0, from, r0);
      const B = p(n1, from, r0);
      const C = p(n0, to, r1);
      const D = p(n1, to, r1);
      for (const [q, n, uu, vv] of [[A, n0, u0, v0], [B, n1, u1, v0], [C, n0, u0, v1], [B, n1, u1, v0], [D, n1, u1, v1], [C, n0, u0, v1]] as const) this.vert(q, n, color, uu, vv, snow, 0);
    }
  }

  /**
   * A bough: a strip that leaves the trunk, arches over and hangs. It is
   * folded along its spine so that it has some body from every angle, and
   * lit as part of a rounded tree rather than as a flat card.
   */
  bough(root: THREE.Vector3, out: THREE.Vector3, len: number, width: number, rise: number, droop: number, cell: Cell, color: THREE.Color, snow: number, steps: number, fold: number) {
    const side = new THREE.Vector3().crossVectors(UP, out).normalize();
    const at = (s: number) => root.clone().addScaledVector(out, len * s * (1 - 0.12 * droop * s)).add(new THREE.Vector3(0, len * (rise * s - droop * s * s), 0));
    const inner = color.clone().multiplyScalar(0.5);
    const cols = [-1, 0, 1];
    for (let i = 0; i < steps; i++) {
      const s0 = i / steps;
      const s1 = (i + 1) / steps;
      const p0 = at(s0);
      const p1 = at(s1);
      for (let c = 0; c < cols.length - 1; c++) {
        const corner = (p: THREE.Vector3, s: number, x: number) => {
          const q = p.clone().addScaledVector(side, (x * width) / 2);
          q.y -= Math.abs(x) * fold * width * (0.4 + 0.6 * s);
          return { q, n: out.clone().multiplyScalar(0.55 + s * 0.35).addScaledVector(side, x * 0.45).add(new THREE.Vector3(0, 0.85, 0)).normalize(), c: inner.clone().lerp(color, Math.min(1, 0.15 + s * 1.15)), u: cell[0] + (cell[2] - cell[0]) * (x + 1) * 0.5, v: cell[1] + (cell[3] - cell[1]) * s };
        };
        const a = corner(p0, s0, cols[c]);
        const b = corner(p0, s0, cols[c + 1]);
        const d = corner(p1, s1, cols[c]);
        const e = corner(p1, s1, cols[c + 1]);
        // Wound so that the front face looks up: the shader leaves undersides dark and bare of snow.
        for (const k of [a, d, b, b, d, e]) this.vert(k.q, k.n, k.c, k.u, k.v, snow, 1);
      }
    }
  }

  /** A flat picture of leaves or twigs standing at a point. `axis` is the way it grows. */
  card(p: THREE.Vector3, axis: THREE.Vector3, face: THREE.Vector3, w: number, h: number, cell: Cell, color: THREE.Color, normal: THREE.Vector3, snow: number, centred: boolean) {
    const side = new THREE.Vector3().crossVectors(axis, face).normalize();
    const base = centred ? p.clone().addScaledVector(axis, -h / 2) : p;
    const c = (x: number, y: number) => ({ q: base.clone().addScaledVector(side, x * w).addScaledVector(axis, y * h), u: cell[0] + (cell[2] - cell[0]) * (x + 0.5), v: cell[1] + (cell[3] - cell[1]) * y });
    const [a, b, d, e] = [c(-0.5, 0), c(0.5, 0), c(-0.5, 1), c(0.5, 1)];
    for (const k of [a, b, d, b, e, d]) this.vert(k.q, normal, color, k.u, k.v, snow, 2);
  }

  /** A ball of leaves: crossed pictures, lit as one round mass about `centre`. */
  clump(p: V3, size: number, color: THREE.Color, centre: V3, rnd: () => number, cards = 3) {
    const at = V(p);
    const n = at.clone().sub(V(centre)).normalize().multiplyScalar(0.8).add(new THREE.Vector3(0, 0.55, 0)).normalize();
    const turn = rnd() * Math.PI;
    for (let k = 0; k < cards; k++) {
      const a = turn + (k / cards) * Math.PI;
      const face = new THREE.Vector3(Math.cos(a), (rnd() - 0.5) * 0.9, Math.sin(a)).normalize();
      const axis = UP.clone().addScaledVector(face, -face.y).normalize();
      // Undersides of the crown sit in shade.
      const lit = color.clone().multiplyScalar(0.62 + 0.4 * n.y + (rnd() - 0.5) * 0.34);
      this.card(at, axis, face, size * 2, size * 1.8, LEAF_CELLS.leaves, lit, n, 0, true);
    }
  }

  /** A smooth lump, for snow lying over a bush or berries on a twig. */
  blob(p: V3, r: number, squash: number, color: THREE.Color, snow: number, detail = 1) {
    const geo = new THREE.IcosahedronGeometry(1, detail);
    const q = geo.attributes.position;
    const cu = (LEAF_CELLS.birch[0] + LEAF_CELLS.birch[2]) / 2;
    for (let i = 0; i < q.count; i++) {
      const n = new THREE.Vector3(q.getX(i), q.getY(i), q.getZ(i));
      const wob = 1 + 0.12 * Math.sin(n.x * 4 + p[0] * 9) * Math.sin(n.z * 5 + p[2] * 7);
      this.vert(new THREE.Vector3(p[0] + n.x * r * wob, p[1] + n.y * r * squash * wob, p[2] + n.z * r * wob), n, color, cu, 0.2, snow, 3);
    }
    geo.dispose();
  }

  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setAttribute('leaf', new THREE.Float32BufferAttribute(this.leaf, 4));
    return geo;
  }
}

/**
 * The forest's species, each with its own silhouette:
 *
 * - Spruce: broad and dense, boughs to the ground.
 * - Douglas fir: very tall and narrow, dark, with long drooping boughs.
 * - White pine: a long bare trunk under open, level whorls of branches.
 * - Young fir: a small conifer.
 * - Tamarack (larch): a slim, airy conifer that sheds its needles, so it stands bare in winter.
 * - Elm: a trunk that divides into limbs fanning up and out like a vase.
 * - Birch: slender, with white bark and fine upswept branches.
 * - Maple: a short thick trunk and a wide, rounded crown.
 * - Aspen: a tall, thin, pale trunk with a small crown right at the top.
 * - Cedar: a dense, narrow column of foliage from the ground up.
 * - Snags: dead, broken trunks.
 *
 * The broadleaf trees and tamarack are bare with snow on them on winter
 * tracks and in leaf on the meadow tracks.
 */
export function makeTreeSpecies(meadow: boolean, seed: number, autumn = false): TreeSpecies[] {
  /** A leaf colour: its summer green, or what it turns in autumn. */
  const turn = (green: number, fall: number) => new THREE.Color(autumn ? fall : green);
  const bark = new THREE.Color(0x4f3c2f);

  const conifer = (
    o: {
      /** Whorls of boughs up the trunk, and boughs in each. */
      tiers: number;
      boughs: number;
      /** Spread at the bottom, height, and how much trunk is bare below the first boughs. */
      spread: number;
      height: number;
      bare: number;
      rise: number;
      droop: number;
      green: number;
      /** Bough width as a share of its length. */
      wide?: number;
      trunk?: number;
      snow?: number;
      cell?: Cell;
      /** How far a bough's sides hang below its spine, as a share of its width. */
      fold?: number;
      /** Shape of the outline: 1 a straight cone, below 1 fuller, above 1 more pinched. */
      taper?: number;
      /** Shortest bough, at the very top. */
      tip?: number;
    },
    far: boolean,
  ) => {
    const rnd = mulberry32(seed * 419 + o.height * 100);
    const m = new TreeMesh();
    const cell = o.cell ?? LEAF_CELLS.fir;
    const snow = o.snow ?? 1;
    const trunk = o.trunk ?? 0.2;
    m.stick([0, -0.3, 0], [0, o.height * 0.55, 0], trunk, trunk * 0.55, bark, far ? 4 : 8, LEAF_CELLS.bark, 0.2);
    m.stick([0, o.height * 0.55, 0], [0, o.height * 0.97, 0], trunk * 0.55, 0.02, bark, far ? 3 : 6, LEAF_CELLS.bark, 0.2);
    const tiers = far ? Math.max(4, Math.round(o.tiers * 0.55)) : o.tiers;
    const fat = far ? 1.35 : 1;
    for (let t = 0; t < tiers; t++) {
      const f = (t + (far ? 0.25 : 0)) / tiers;
      const y = o.bare + (o.height - o.bare) * Math.pow(f, 0.94) * 0.985;
      const r = Math.max(o.tip ?? 0.24, o.spread * Math.pow(1 - f, o.taper ?? 0.9));
      const count = Math.max(4, Math.round((far ? o.boughs * 0.62 : o.boughs) * (1 - f * 0.42)));
      const phase = t * 2.4 + rnd();
      for (let k = 0; k < count; k++) {
        const a = phase + ((k + (rnd() - 0.5) * 0.5) / count) * Math.PI * 2;
        const len = r * (0.84 + rnd() * 0.3);
        const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
        const root = new THREE.Vector3(out.x * 0.04, y + (rnd() - 0.5) * 0.12, out.z * 0.04);
        // Boughs near the top reach up; lower ones sag under their own weight.
        const lift = o.rise + f * 0.2;
        const tone = new THREE.Color(o.green).multiplyScalar(0.86 + rnd() * 0.28);
        m.bough(root, out, len, len * (o.wide ?? 0.92) * fat, lift, o.droop * (1 - f * 0.25) + rnd() * 0.1, cell, tone, snow * (0.75 + rnd() * 0.35), far ? 1 : 3, o.fold ?? 0.34);
      }
    }
    // The leader: two upright sprigs crossed at the very top.
    const green = new THREE.Color(o.green);
    for (const a of far ? [0.4] : [0.4, 1.97]) {
      const face = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const h = Math.min(1.1, o.height * 0.13);
      m.card(new THREE.Vector3(0, o.height - h * 0.72, 0), UP, face, h * 0.55, h, cell, green, new THREE.Vector3(face.x * 0.4, 0.9, face.z * 0.4).normalize(), snow * 0.7, false);
    }
    return m.build();
  };

  /**
   * Grows a branch and its offshoots. Each generation is shorter, thinner
   * and splays further from its parent; `lift` bends growth back toward the
   * sky. `tip` is called at every end, to hang leaves or twigs there.
   */
  const grow = (
    m: TreeMesh,
    rnd: () => number,
    from: V3,
    dir: THREE.Vector3,
    len: number,
    r: number,
    depth: number,
    o: { kids: number; spread: number; shrink: number; lift: number; wood: THREE.Color; far: boolean; tip: (p: V3, dir: THREE.Vector3, size: number) => void },
  ) => {
    // Limbs bend: two lengths with a slight kink.
    const bend = dir.clone().add(new THREE.Vector3((rnd() - 0.5) * 0.35, o.lift * 0.4, (rnd() - 0.5) * 0.35)).normalize();
    const mid: V3 = [from[0] + dir.x * len * 0.5, from[1] + dir.y * len * 0.5, from[2] + dir.z * len * 0.5];
    const to: V3 = [mid[0] + bend.x * len * 0.5, mid[1] + bend.y * len * 0.5, mid[2] + bend.z * len * 0.5];
    const sides = o.far ? 3 : depth > 1 ? 6 : 4;
    if (!o.far || depth > 0) {
      m.stick(from, mid, r, r * 0.82, o.wood, sides);
      m.stick(mid, to, r * 0.82, r * 0.6, o.wood, sides);
    }
    if (depth === 0) {
      o.tip(to, bend, len);
      return;
    }
    for (let k = 0; k < o.kids; k++) {
      const around = (k / o.kids) * Math.PI * 2 + rnd() * 1.2;
      const side = new THREE.Vector3(Math.cos(around), 0, Math.sin(around));
      const next = bend.clone().multiplyScalar(Math.cos(o.spread)).addScaledVector(side, Math.sin(o.spread) * (0.7 + rnd() * 0.6));
      next.y += o.lift;
      next.normalize();
      // Offshoots leave from the outer part of the limb, not all from its very end.
      const s = 0.25 + rnd() * 0.75;
      const base: V3 = k === 0 ? to : [mid[0] + (to[0] - mid[0]) * s, mid[1] + (to[1] - mid[1]) * s, mid[2] + (to[2] - mid[2]) * s];
      grow(m, rnd, base, next, len * o.shrink * (0.85 + rnd() * 0.3), r * 0.6, depth - 1, o);
    }
  };

  /** What hangs at the end of a branch: leaves in season, otherwise a spray of bare twigs. */
  const spray = (m: TreeMesh, rnd: () => number, far: boolean, leaf: THREE.Color, twig: THREE.Color, centre: V3, size: number, twigSize: number) => (p: V3, dir: THREE.Vector3) => {
    if (meadow) {
      m.clump([p[0], p[1] + size * 0.15, p[2]], size * (0.85 + rnd() * 0.35) * (far ? 1.2 : 1), leaf, centre, rnd, far ? 1 : 3);
      return;
    }
    const n = V(p).sub(V(centre)).normalize().add(new THREE.Vector3(0, 0.8, 0)).normalize();
    for (let k = 0; k < (far ? 1 : 2); k++) {
      const face = new THREE.Vector3(rnd() - 0.5, 0, rnd() - 0.5).normalize();
      const axis = dir.clone().add(new THREE.Vector3(0, 0.25, 0)).normalize();
      const s = twigSize * (0.85 + rnd() * 0.4) * (far ? 1.25 : 1);
      m.card(V(p).addScaledVector(axis, -s * 0.12), axis, face, s * 1.05, s, LEAF_CELLS.twigs, twig, n, 1, false);
    }
  };

  const elm = (far: boolean) => {
    const rnd = mulberry32(seed * 7 + 1);
    const m = new TreeMesh();
    const wood = new THREE.Color(0x6f5c4c);
    m.stick([0, -0.3, 0], [0, 0.5, 0], 0.42, 0.3, wood, far ? 4 : 9, LEAF_CELLS.bark, 0);
    m.stick([0, 0.5, 0], [0.05, 2.5, 0], 0.3, 0.24, wood, far ? 4 : 9, LEAF_CELLS.bark, 0);
    grow(m, rnd, [0.05, 2.35, 0], UP, 1.4, 0.21, far ? 2 : 3, {
      kids: 3, spread: 0.5, shrink: 0.82, lift: 0.28, wood, far,
      tip: spray(m, rnd, far, turn(0x5c9a41, 0xd39c2c), new THREE.Color(0x6a5748), [0, 4.8, 0], far ? 1.35 : 0.85, far ? 2.1 : 1.25),
    });
    return m.build();
  };

  const birch = (far: boolean) => {
    const rnd = mulberry32(seed * 7 + 2);
    const m = new TreeMesh();
    const white = new THREE.Color(0xf4f1e8);
    const h = 6.4;
    const steps = far ? 2 : 5;
    let x = 0;
    let z = 0;
    for (let k = 0; k < steps; k++) {
      const nx = x + (rnd() - 0.5) * 0.14;
      const nz = z + (rnd() - 0.5) * 0.14;
      const r = (f: number) => 0.15 * (1 - f) + 0.025;
      m.stick([x, (k / steps) * h - (k ? 0 : 0.3), z], [nx, ((k + 1) / steps) * h, nz], r(k / steps), r((k + 1) / steps), white, far ? 4 : 8, LEAF_CELLS.birch, 0);
      x = nx;
      z = nz;
    }
    const count = far ? 6 : 12;
    for (let k = 0; k < count; k++) {
      const f = k / (count - 1);
      const a = k * 2.4 + rnd();
      const dir = new THREE.Vector3(Math.cos(a) * 0.62, 0.72, Math.sin(a) * 0.62).normalize();
      grow(m, rnd, [0, 2.1 + f * 4, 0], dir, 1.25 - f * 0.6, 0.045, far ? 0 : 1, {
        kids: 2, spread: 0.45, shrink: 0.7, lift: 0.08, wood: new THREE.Color(0x8a7a6c), far,
        tip: spray(m, rnd, far, turn(0x93c452, 0xeec23c), new THREE.Color(0x7a5f50), [0, 4.4, 0], far ? 0.85 : 0.52, far ? 1.5 : 0.95),
      });
    }
    return m.build();
  };

  const tamarack = (far: boolean) => {
    if (meadow) return conifer({ tiers: 15, boughs: 7, spread: 1.45, height: 7.4, bare: 1.3, rise: 0.14, droop: 0.5, green: autumn ? 0xe0ac38 : 0x9cc65a, wide: 0.8, trunk: 0.13 }, far);
    const rnd = mulberry32(seed * 7 + 3);
    const m = new TreeMesh();
    const wood = new THREE.Color(0x7d6755);
    const h = 7.4;
    m.stick([0, -0.3, 0], [0, h, 0], 0.15, 0.02, wood, far ? 4 : 7, LEAF_CELLS.bark, 0);
    const whorls = far ? 7 : 12;
    for (let k = 0; k < whorls; k++) {
      const f = k / (whorls - 1);
      const y = 1.3 + f * (h - 1.8);
      const len = 1.45 * (1 - f) + 0.3;
      for (let b = 0; b < (far ? 3 : 4); b++) {
        const a = (b / 4) * Math.PI * 2 + k * 0.7 + rnd() * 0.5;
        // Lower branches sag; upper ones reach up.
        const dir = new THREE.Vector3(Math.cos(a), -0.12 + f * 0.5, Math.sin(a)).normalize();
        const s = len * (0.9 + rnd() * 0.35);
        m.card(new THREE.Vector3(0, y, 0), dir, new THREE.Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize(), s * 0.75, s, LEAF_CELLS.twigs, wood, UP, 1, false);
        if (!far) m.stick([0, y, 0], [dir.x * len * 0.7, y + dir.y * len * 0.7, dir.z * len * 0.7], 0.03, 0.01, wood, 3);
      }
    }
    return m.build();
  };

  const maple = (far: boolean) => {
    const rnd = mulberry32(seed * 7 + 4);
    const m = new TreeMesh();
    const wood = new THREE.Color(0x65513f);
    const leaf = turn(0x4b8c3b, 0xd2491f);
    m.stick([0, -0.3, 0], [0, 0.4, 0], 0.46, 0.33, wood, far ? 4 : 9, LEAF_CELLS.bark, 0);
    m.stick([0, 0.4, 0], [0, 1.9, 0], 0.33, 0.26, wood, far ? 4 : 9, LEAF_CELLS.bark, 0);
    grow(m, rnd, [0, 1.7, 0], UP, 1.3, 0.24, 2, {
      kids: far ? 3 : 4, spread: 0.85, shrink: 0.85, lift: 0.22, wood, far,
      tip: spray(m, rnd, far, leaf, new THREE.Color(0x604c3e), [0, 3.6, 0], far ? 1.7 : 1.05, far ? 2.2 : 1.6),
    });
    if (meadow) {
      // Fill out the heart of the crown.
      for (let k = 0; k < (far ? 3 : 9); k++) {
        const a = k * 2.4;
        m.clump([Math.cos(a) * 1.0, 3.7 + (k % 3) * 0.55, Math.sin(a) * 1.0], far ? 1.6 : 1.1, leaf, [0, 3.4, 0], rnd, far ? 2 : 3);
      }
    }
    return m.build();
  };

  const aspen = (far: boolean) => {
    const rnd = mulberry32(seed * 7 + 5);
    const m = new TreeMesh();
    const pale = new THREE.Color(0xd6d8c4);
    const h = 7.2;
    m.stick([0, -0.3, 0], [0.06, h * 0.5, 0.04], 0.15, 0.1, pale, far ? 4 : 8, LEAF_CELLS.birch, 0);
    m.stick([0.06, h * 0.5, 0.04], [0, h, 0], 0.1, 0.025, pale, far ? 4 : 7, LEAF_CELLS.birch, 0);
    const count = far ? 5 : 11;
    for (let k = 0; k < count; k++) {
      const f = k / (count - 1);
      const a = k * 2.2 + rnd();
      const dir = new THREE.Vector3(Math.cos(a) * 0.55, 0.78, Math.sin(a) * 0.55).normalize();
      grow(m, rnd, [0, 4 + f * 2.9, 0], dir, 0.95 - f * 0.4, 0.04, far ? 0 : 1, {
        kids: 2, spread: 0.5, shrink: 0.65, lift: 0.1, wood: new THREE.Color(0x9a937e), far,
        tip: spray(m, rnd, far, turn(0xa5cd55, 0xf0c93a), new THREE.Color(0x80766a), [0, 5.6, 0], far ? 0.8 : 0.48, far ? 1.3 : 0.85),
      });
    }
    return m.build();
  };

  const snag = (far: boolean) => {
    const rnd = mulberry32(seed * 7 + 6);
    const m = new TreeMesh();
    const grey = new THREE.Color(0x9a948a);
    m.stick([0, -0.3, 0], [0.06, 2.4, 0.04], 0.28, 0.2, grey, far ? 4 : 8, LEAF_CELLS.bark, 0);
    m.stick([0.06, 2.4, 0.04], [0.2, 4.5, 0.12], 0.2, 0.1, grey, far ? 4 : 7, LEAF_CELLS.bark, 0);
    // Snapped off to a splintered point.
    m.stick([0.2, 4.5, 0.12], [0.3, 4.95, 0.1], 0.09, 0.01, grey, 4);
    for (let k = 0; k < 6; k++) {
      const a = k * 1.9 + rnd();
      const dir = new THREE.Vector3(Math.cos(a), 0.2 + rnd() * 0.35, Math.sin(a)).normalize();
      grow(m, rnd, [0.03 * k, 1.5 + k * 0.52, 0.02 * k], dir, 0.6 + rnd() * 0.6, 0.06, k % 2, { kids: 1, spread: 0.6, shrink: 0.6, lift: 0, wood: grey, far, tip: () => {} });
    }
    return m.build();
  };

  // ----- Undergrowth -----

  /** A bush: leaves in spring; in winter, twigs standing out of a mound of snow. */
  const bush = (berries: boolean) => {
    const rnd = mulberry32(seed * 7 + (berries ? 7 : 8));
    const m = new TreeMesh();
    const leaf = turn(berries ? 0x5a913c : 0x6ba044, berries ? 0xa86229 : 0xc0862e);
    const twig = new THREE.Color(0x7b6353);
    const white = new THREE.Color(0xffffff);
    if (meadow) {
      for (let k = 0; k < 6; k++) {
        const a = k * 2.4 + rnd();
        const off = k === 0 ? 0 : 0.35;
        m.clump([Math.cos(a) * off, 0.38 + rnd() * 0.18, Math.sin(a) * off], 0.46, leaf, [0, 0.1, 0], rnd, 3);
      }
    } else {
      m.blob([0, 0.02, 0], 0.62, 0.42, white, 1, 2);
      m.blob([0.42, 0, 0.2], 0.4, 0.4, white, 1, 2);
      for (let k = 0; k < 5; k++) {
        const a = k * 1.9 + rnd();
        const axis = new THREE.Vector3(Math.cos(a) * 0.45, 1, Math.sin(a) * 0.45).normalize();
        m.card(new THREE.Vector3(Math.cos(a) * 0.12, 0.05, Math.sin(a) * 0.12), axis, new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)), 0.95, 1.05, LEAF_CELLS.twigs, twig, UP, 1, false);
      }
    }
    // Berries, the one spot of colour in the snow.
    if (berries) {
      const red = new THREE.Color(0xd02a24);
      for (let k = 0; k < 12; k++) {
        const a = k * 2.4;
        const r = 0.18 + rnd() * 0.36;
        m.blob([Math.cos(a) * r, 0.5 + rnd() * 0.42, Math.sin(a) * r], 0.042, 1, red, 0, 0);
      }
    }
    return m.build();
  };

  const stump = () => {
    const m = new TreeMesh();
    const wood = new THREE.Color(0x7a6150);
    m.stick([0, -0.2, 0], [0, 0.2, 0], 0.5, 0.35, wood, 9, LEAF_CELLS.bark, 0);
    m.stick([0, 0.2, 0], [0, 0.56, 0], 0.35, 0.31, wood, 9, LEAF_CELLS.bark, 0);
    if (meadow) m.stick([0, 0.56, 0], [0, 0.565, 0], 0.31, 0.001, new THREE.Color(0xd9b987), 9, LEAF_CELLS.birch, 0);
    else m.blob([0, 0.54, 0], 0.37, 0.42, new THREE.Color(0xffffff), 1, 2);
    return m.build();
  };

  const deadfall = () => {
    const rnd = mulberry32(seed * 7 + 9);
    const m = new TreeMesh();
    const wood = new THREE.Color(0x6c5645);
    m.stick([-2.2, 0.22, 0], [0.2, 0.26, 0.1], 0.27, 0.22, wood, 8);
    m.stick([0.2, 0.26, 0.1], [2.3, 0.32, 0.35], 0.22, 0.13, wood, 8);
    m.stick([0.6, 0.3, 0.05], [1.0, 1.0, -0.5], 0.06, 0.02, wood, 4);
    m.stick([-0.9, 0.28, 0], [-1.2, 0.85, 0.5], 0.06, 0.02, wood, 4);
    for (const x of [1.6, 2.2]) m.card(new THREE.Vector3(x, 0.3, 0.3), new THREE.Vector3(0.7, 0.6, rnd() - 0.5).normalize(), new THREE.Vector3(0, 0.2, 1).normalize(), 0.9, 1.0, LEAF_CELLS.twigs, wood, UP, 1, false);
    return m.build();
  };

  /** Meadow only: a tussock of long grass, with a few flowers standing out of it. */
  const tussock = (flower: number) => {
    const rnd = mulberry32(seed * 7 + flower);
    const m = new TreeMesh();
    const grass = turn(0x7fae4a, 0xc2a654);
    for (let k = 0; k < 22; k++) {
      const a = k * 2.4;
      const r = 0.05 + rnd() * 0.28;
      const lean = new THREE.Vector3(Math.cos(a) * (0.2 + r), 1, Math.sin(a) * (0.2 + r)).normalize();
      const h = 0.3 + rnd() * 0.35;
      const p: V3 = [Math.cos(a) * r, -0.05, Math.sin(a) * r];
      m.stick(p, [p[0] + lean.x * h, p[1] + lean.y * h, p[2] + lean.z * h], 0.018, 0.002, grass.clone().multiplyScalar(0.8 + rnd() * 0.5), 3, LEAF_CELLS.birch, 0);
      if (k % 4 === 0) m.blob([p[0] + lean.x * h, p[1] + lean.y * h, p[2] + lean.z * h], 0.045, 0.6, new THREE.Color(flower), 0, 0);
    }
    return m.build();
  };

  /** A tree at both levels of detail. */
  const both = (name: string, share: number, make: (far: boolean) => THREE.BufferGeometry): TreeSpecies => ({ name, share, near: make(false), far: make(true) });
  const w = !meadow;
  const species: TreeSpecies[] = [
    both('spruce', 0.152, (far) => conifer({ tiers: 14, boughs: 9, spread: 2.05, height: 6.3, bare: 0.75, rise: 0.05, droop: 0.62, trunk: 0.17, green: w ? 0x356b4c : 0x3d7d47 }, far)),
    both('douglas fir', 0.152, (far) => conifer({ tiers: 20, boughs: 8, spread: 1.95, height: 10.3, bare: 1.7, rise: 0.05, droop: 0.78, green: w ? 0x2c5f47 : 0x2f6b43, trunk: 0.24, snow: 0.85 }, far)),
    both('white pine', 0.137, (far) => conifer({ tiers: 10, boughs: 9, spread: 2.3, height: 8.6, bare: 2.9, rise: 0.3, droop: 0.28, fold: 0.42, green: w ? 0x437a62 : 0x4a8a5a, trunk: 0.22, snow: 0.9, cell: LEAF_CELLS.pine, wide: 1.05, taper: 0.55, tip: 0.6 }, far)),
    both('young fir', 0.091, (far) => conifer({ tiers: 10, boughs: 8, spread: 1.35, height: 3.4, bare: 0.4, rise: 0.08, droop: 0.56, green: w ? 0x427d52 : 0x55994f, trunk: 0.1 }, far)),
    both('tamarack', 0.091, tamarack),
    both('elm', 0.061, elm),
    both('birch', 0.076, birch),
    both('cedar', 0.1, (far) => conifer({ tiers: 16, boughs: 8, spread: 1.05, height: 6.5, bare: 0.1, rise: 1.0, droop: 0.5, trunk: 0.14, green: w ? 0x45794a : 0x55923f, snow: 0.7, wide: 0.95, taper: 0.55, tip: 0.3 }, far)),
    both('maple', 0.05, maple),
    both('aspen', 0.06, aspen),
    both('snag', 0.03, snag),
    // Undergrowth: shares are of the undergrowth, not of the trees.
    ...(meadow
      ? [
          { name: 'bush', near: bush(false), share: 0.24, low: true },
          { name: 'berry bush', near: bush(true), share: 0.12, low: true },
          { name: 'daisies', near: tussock(0xfbfaf0), share: 0.26, low: true },
          { name: 'buttercups', near: tussock(0xf6c22e), share: 0.24, low: true },
          { name: 'stump', near: stump(), share: 0.07, low: true },
          { name: 'deadfall', near: deadfall(), share: 0.07, low: true },
        ]
      : [
          { name: 'bush', near: bush(false), share: 0.5, low: true },
          { name: 'berry bush', near: bush(true), share: 0.22, low: true },
          { name: 'stump', near: stump(), share: 0.16, low: true },
          { name: 'deadfall', near: deadfall(), share: 0.12, low: true },
        ]),
  ];
  if (meadow) {
    // Down in the valley in spring the broadleaf trees take over.
    const shares: Record<string, number> = { spruce: 0.09, 'douglas fir': 0.09, 'white pine': 0.1, 'young fir': 0.06, tamarack: 0.1, elm: 0.13, birch: 0.12, cedar: 0.07, maple: 0.12, aspen: 0.1, snag: 0.02 };
    for (const sp of species) if (!sp.low) sp.share = shares[sp.name];
  }
  return species;
}

/** Bends the tops in the wind; the trunks stay put. */
const SWAY = `
  #ifdef USE_INSTANCING
    float gust = sin(uWind * 1.4 + instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17);
    transformed.x += gust * 0.0035 * position.y * position.y;
    transformed.z += cos(uWind * 1.1 + instanceMatrix[3].x * 0.13) * 0.0022 * position.y * position.y;
    // Leaves and needles tremble on their own.
    transformed.y += leaf.w > 0.5 ? sin(uWind * 3.1 + position.x * 5.0 + position.z * 4.0) * 0.012 * length(position.xz) : 0.0;
  #endif`;

/** One species planted across the map, with every tree's place and tint. */
interface Stand {
  near: THREE.InstancedMesh;
  far: THREE.InstancedMesh | null;
  x: Float32Array;
  z: Float32Array;
  matrices: Float32Array;
  tints: Float32Array;
  low: boolean;
}

/** Trees closer than this are drawn in full; undergrowth beyond the second distance isn't drawn at all. */
const NEAR = 95;
const LOW_RANGE = 130;

/**
 * Draws the forest. Trees round the action are fully modelled and cast
 * shadows; the rest are simple stand-ins. The split is redone whenever the
 * view has moved a few metres.
 */
export class Forest {
  private stands: Stand[] = [];
  private lastX = Infinity;
  private lastZ = Infinity;
  private lastCamX = Infinity;
  private lastCamZ = Infinity;
  private material: THREE.MeshStandardMaterial;
  private depth: THREE.MeshDepthMaterial;

  constructor(
    private scene: THREE.Scene,
    wind: { value: number },
    /** 0..1: how much snow the trees carry. */
    snow: number,
    snowTint: number,
    smooth: boolean,
  ) {
    const uniforms = { uWind: wind, uLeaf: { value: foliageTexture() }, uSnowAmt: { value: snow }, uSnowCol: { value: new THREE.Color(snowTint) } };
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: smooth });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uWind;\nattribute vec4 leaf;\nvarying vec4 vLeaf;\nvarying float vUp;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLeaf = leaf;\nvUp = normal.y;${SWAY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uLeaf;\nuniform float uSnowAmt;\nuniform vec3 uSnowCol;\nvarying vec4 vLeaf;\nvarying float vUp;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            vec4 pic = texture2D(uLeaf, vLeaf.xy);
            bool wood = vLeaf.w < 0.5;
            bool lump = vLeaf.w > 2.5;
            bool card = vLeaf.w > 1.5 && !lump;
            float shade = lump ? 1.0 : 0.35 + pic.r * 0.95;
            diffuseColor.rgb *= shade;
            float lie = lump ? 1.0 : wood ? smoothstep(0.35, 0.7, vUp + (pic.r - 0.6) * 0.5) : pic.g;
            // Boughs carry snow on top only; their undersides are in shadow.
            if (!wood && !card && !lump && !gl_FrontFacing) {
              lie = 0.0;
              diffuseColor.rgb *= 0.5;
            }
            diffuseColor.rgb = mix(diffuseColor.rgb, uSnowCol * (0.88 + 0.12 * pic.r), clamp(lie * vLeaf.z, 0.0, 1.0) * uSnowAmt);
            // Thin shapes fade out as they shrink with distance: thicken them to match.
            vec2 dx = dFdx(vLeaf.xy * 1024.0);
            vec2 dy = dFdy(vLeaf.xy * 1024.0);
            float level = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
            diffuseColor.a = wood || lump ? 1.0 : pic.a * (1.0 + level * 0.28);
          }`,
        )
        // Leaves are lit by the direction set in the model, whichever side is showing.
        .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
    };
    this.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, alphaTest: 0.5 });
    this.depth.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uWind;\nattribute vec4 leaf;\nvarying vec4 vLeaf;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLeaf = leaf;${SWAY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uLeaf;\nvarying vec4 vLeaf;')
        .replace('#include <map_fragment>', 'diffuseColor.a = vLeaf.w < 0.5 || vLeaf.w > 2.5 ? 1.0 : texture2D(uLeaf, vLeaf.xy).a * 1.3;');
    };
  }

  add(sp: TreeSpecies, planted: THREE.Matrix4[], tints: THREE.Color[]) {
    const n = planted.length;
    if (!n) return;
    const make = (geo: THREE.BufferGeometry, shadow: boolean) => {
      const mesh = new THREE.InstancedMesh(geo, this.material, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.customDepthMaterial = this.depth;
      mesh.count = 0;
      this.scene.add(mesh);
      return mesh;
    };
    const stand: Stand = { near: make(sp.near, true), far: sp.far ? make(sp.far, false) : null, x: new Float32Array(n), z: new Float32Array(n), matrices: new Float32Array(n * 16), tints: new Float32Array(n * 3), low: !!sp.low };
    planted.forEach((m, i) => {
      m.toArray(stand.matrices, i * 16);
      stand.x[i] = m.elements[12];
      stand.z[i] = m.elements[14];
      tints[i].toArray(stand.tints, i * 3);
    });
    this.stands.push(stand);
  }

  /** Sorts the trees into near and far, measured from the sled and from the camera, whichever is closer. */
  update(focus: THREE.Vector3, eye: THREE.Vector3) {
    const moved = Math.max(Math.abs(focus.x - this.lastX), Math.abs(focus.z - this.lastZ), Math.abs(eye.x - this.lastCamX), Math.abs(eye.z - this.lastCamZ));
    if (moved < 8) return;
    this.lastX = focus.x;
    this.lastZ = focus.z;
    this.lastCamX = eye.x;
    this.lastCamZ = eye.z;
    for (const s of this.stands) {
      let near = 0;
      let far = 0;
      const reach = (s.low ? LOW_RANGE : NEAR) ** 2;
      const put = (mesh: THREE.InstancedMesh, slot: number, i: number) => {
        const m = mesh.instanceMatrix.array as Float32Array;
        const c = mesh.instanceColor!.array as Float32Array;
        for (let k = 0; k < 16; k++) m[slot * 16 + k] = s.matrices[i * 16 + k];
        for (let k = 0; k < 3; k++) c[slot * 3 + k] = s.tints[i * 3 + k];
      };
      for (let i = 0; i < s.x.length; i++) {
        const a = (s.x[i] - focus.x) ** 2 + (s.z[i] - focus.z) ** 2;
        const b = (s.x[i] - eye.x) ** 2 + (s.z[i] - eye.z) ** 2;
        if (Math.min(a, b) < reach) put(s.near, near++, i);
        else if (s.far) put(s.far, far++, i);
      }
      for (const [mesh, count] of [[s.near, near], [s.far, far]] as const) {
        if (!mesh) continue;
        mesh.count = count;
        mesh.visible = count > 0;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor!.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.depth.dispose();
  }
}
