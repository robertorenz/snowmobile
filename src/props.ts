import * as THREE from 'three';
import { Finish, Kit, P3, Station } from './kit';
import { mulberry32 } from './util';

/**
 * Man-made things beside and on the course, and the deer: each is a Kit, so
 * it can be as detailed as it likes and still be one draw call.
 */

const STEEL: Finish = { color: 0xaab4bd, rough: 0.35, metal: 0.85 };
const DARK: Finish = { color: 0x1a2027, rough: 0.6, metal: 0.2 };
const NAVY: Finish = { color: 0x16304a, rough: 0.45, metal: 0.35 };
const AMBER: Finish = { color: 0xf6a821, rough: 0.5 };
const RUBBER: Finish = { color: 0x101214, rough: 0.95 };
const GLASS: Finish = { color: 0x16212c, rough: 0.08, metal: 0.5 };
const SNOW: Finish = { color: 0xf3f7fb, rough: 0.92 };
const LAMP: Finish = { color: 0xfff2d0, rough: 0.3, glow: 2.2 };

/** Snow lying along something: a flattened, softly rounded slab. */
function drift(k: Kit, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  k.put(new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(w, h * 2, d), SNOW, x, y, z, rx, ry, rz);
}

/** A square lattice mast between two heights. */
function lattice(k: Kit, x: number, z: number, y0: number, y1: number, half: number, f: Finish) {
  const corners: [number, number][] = [[half, half], [half, -half], [-half, -half], [-half, half]];
  const bays = Math.max(2, Math.round((y1 - y0) / 0.9));
  corners.forEach(([cx, cz], i) => {
    k.rod([x + cx, y0, z + cz], [x + cx, y1, z + cz], 0.045, f, 0.045, 6);
    const [nx, nz] = corners[(i + 1) % 4];
    for (let b = 0; b < bays; b++) {
      const a = y0 + ((y1 - y0) * b) / bays;
      const c = y0 + ((y1 - y0) * (b + 1)) / bays;
      const flip = b % 2 === 0;
      k.rod([x + (flip ? cx : nx), a, z + (flip ? cz : nz)], [x + (flip ? nx : cx), c, z + (flip ? nz : cz)], 0.02, f, 0.02, 4);
    }
  });
}

/** The structure of a start or finish gate: lattice towers, a truss across the top, lights and padding. The banner is hung on it separately. */
export function gateFrame(span: number, winter: boolean, mat: THREE.Material) {
  const k = new Kit();
  const half = span / 2;
  for (const side of [1, -1]) {
    lattice(k, side * half, 0, 0, 8.4, 0.28, STEEL);
    // Weighted foot with a padded, amber-banded sleeve at sled height.
    k.box(1.7, 0.4, 1.7, DARK, side * half, 0.12, 0, 0, 0, 0, 0.06);
    k.box(0.92, 1.7, 0.92, NAVY, side * half, 1.1, 0, 0, 0, 0, 0.12);
    for (const y of [0.6, 1.55]) k.box(0.95, 0.16, 0.95, AMBER, side * half, y, 0, 0, 0, 0, 0.05);
    if (winter) {
      drift(k, 1.9, 0.2, 1.9, side * half, 0.28, 0);
      drift(k, 0.9, 0.14, 0.9, side * half, 8.42, 0);
    }
    // Pennants on the corners.
    k.rod([side * half, 8.4, 0], [side * half, 10.2, 0], 0.03, STEEL, 0.02, 6);
    k.plate([[0, 9.5], [0, 10.15], [-1.1, 9.83]], 0.015, AMBER, side * half);
  }
  // Truss.
  const top = 8.3;
  const low = 6.35;
  for (const [y, z] of [[top, 0.28], [top, -0.28], [low, 0.28], [low, -0.28]]) k.rod([-half, y, z], [half, y, z], 0.045, STEEL, 0.045, 6);
  const bays = Math.round(span / 1.5);
  for (let b = 0; b < bays; b++) {
    const x0 = -half + (span * b) / bays;
    const x1 = -half + (span * (b + 1)) / bays;
    k.rod([x0, top, -0.28], [x1, top, 0.28], 0.018, STEEL, 0.018, 4);
    k.rod([b % 2 ? x0 : x1, low, 0], [b % 2 ? x1 : x0, top, 0], 0.022, STEEL, 0.022, 4);
  }
  // Floodlights hung under the truss.
  for (let i = 0; i < 6; i++) {
    const x = -half + (span * (i + 0.5)) / 6;
    for (const z of [0.5, -0.5]) {
      k.box(0.34, 0.24, 0.2, DARK, x, low - 0.12, z, z > 0 ? 0.5 : -0.5, 0, 0, 0.03);
      k.box(0.28, 0.18, 0.02, LAMP, x, low - 0.17, z + Math.sign(z) * 0.1, z > 0 ? 0.5 : -0.5);
    }
    if (winter) drift(k, span / 7, 0.16, 0.7, x, top + 0.02, 0);
  }
  return k.mesh(mat);
}

/** A log cabin about six metres square: stacked logs, a porch, lit windows, a stone chimney, and snow or shingles on the roof. */
export function cabinGeometry(meadow: boolean, night: boolean, seed: number) {
  const k = new Kit();
  const rnd = mulberry32(seed * 57 + 1);
  const wood = (): Finish => ({ color: new THREE.Color(0x7a5232).multiplyScalar(0.8 + rnd() * 0.35), rough: 0.9 });
  const TRIM: Finish = { color: 0x4a3120, rough: 0.85 };
  const STONE = (): Finish => ({ color: new THREE.Color(0x767a80).multiplyScalar(0.75 + rnd() * 0.4), rough: 0.95 });
  const GLOW: Finish = { color: 0xffc56b, rough: 0.4, glow: night ? 2.2 : 0.75 };
  const [hx, hz] = [2.8, 3.0];
  // Stone footing.
  k.box(hx * 2 + 0.35, 0.9, hz * 2 + 0.35, STONE(), 0, 0.0, 0);
  // Walls: round logs, crossing at the corners.
  const r = 0.15;
  for (let i = 0; i < 9; i++) {
    const y = 0.58 + i * r * 1.86;
    for (const s of [1, -1]) {
      k.rod([-hx - 0.28, y, s * hz], [hx + 0.28, y, s * hz], r, wood(), r, 8);
      k.rod([s * hx, y + r * 0.93, -hz - 0.28], [s * hx, y + r * 0.93, hz + 0.28], r, wood(), r, 8);
    }
  }
  // Boarded gables.
  const eave = 0.58 + 9 * r * 1.86;
  const ridge = eave + 2.05;
  for (const s of [1, -1]) {
    const tri = new THREE.Shape([new THREE.Vector2(-hx - 0.1, eave - 0.1), new THREE.Vector2(hx + 0.1, eave - 0.1), new THREE.Vector2(0, ridge)]);
    k.put(new THREE.ExtrudeGeometry(tri, { depth: 0.12, bevelEnabled: false }), { color: 0x65442a, rough: 0.9 }, 0, 0, s * hz - 0.06);
    k.box(0.75, 0.6, 0.06, GLOW, 0, eave + 0.72, s * (hz + 0.08));
    for (const [w, h, x, y] of [[0.06, 0.6, 0, 0], [0.85, 0.07, 0, 0.33], [0.85, 0.07, 0, -0.33], [0.07, 0.72, 0.41, 0], [0.07, 0.72, -0.41, 0]]) k.box(w, h, 0.09, TRIM, x, eave + 0.72 + y, s * (hz + 0.09));
  }
  // Roof: two pitches with an overhang, thick with snow or shingled.
  const pitch = Math.atan2(2.05, hx + 0.1);
  const slope = Math.hypot(hx + 0.75, 2.05 * ((hx + 0.75) / (hx + 0.1)));
  for (const s of [1, -1]) {
    const cx = (s * (hx + 0.75)) / 2;
    const cy = ridge - (Math.tan(pitch) * (hx + 0.75)) / 2 + 0.06;
    k.box(slope, 0.12, hz * 2 + 1.9, TRIM, cx, cy, 0.25, 0, 0, -s * pitch);
    if (meadow) {
      for (let row = 0; row < 7; row++) {
        const t = (row + 0.5) / 7;
        k.box(slope / 6.4, 0.06, hz * 2 + 1.95, { color: new THREE.Color(0x6d4433).multiplyScalar(0.8 + rnd() * 0.4), rough: 0.9 }, s * (hx + 0.75) * t, ridge - Math.tan(pitch) * (hx + 0.75) * t + 0.15, 0.25, 0, 0, -s * (pitch - 0.05));
      }
    } else {
      k.box(slope * 0.99, 0.34, hz * 2 + 1.8, SNOW, cx + s * 0.02, cy + 0.2, 0.25, 0, 0, -s * pitch, 0.15);
      // Icicles along the eaves.
      for (let i = 0; i < 16; i++) {
        const len = 0.14 + rnd() * 0.36;
        k.rod([s * (hx + 0.72), eave - 0.42, -hz - 0.5 + (i / 15) * (hz * 2 + 1.4)], [s * (hx + 0.72), eave - 0.42 - len, -hz - 0.5 + (i / 15) * (hz * 2 + 1.4)], 0.035, { color: 0xcfe9f8, rough: 0.12, metal: 0.1 }, 0.004, 5);
      }
    }
  }
  if (!meadow) k.box(0.7, 0.26, hz * 2 + 1.8, SNOW, 0, ridge + 0.24, 0.25, 0, 0, 0, 0.12);
  // Door and windows.
  k.box(1.05, 1.95, 0.1, { color: 0x2f5a4a, rough: 0.7 }, 0, 1.4, hz + 0.14);
  for (const x of [-0.58, 0.58]) k.box(0.12, 2.1, 0.16, TRIM, x, 1.42, hz + 0.15);
  k.box(1.3, 0.14, 0.18, TRIM, 0, 2.45, hz + 0.15);
  k.put(new THREE.SphereGeometry(0.045, 8, 6), STEEL, 0.38, 1.38, hz + 0.22);
  const pane = (x: number, z: number, turn: number) => {
    const add = (w: number, h: number, d: number, f: Finish, px: number, py: number, out: number) => k.box(w, h, d, f, x + Math.cos(turn) * px + Math.sin(turn) * out, 1.65 + py, z - Math.sin(turn) * px + Math.cos(turn) * out, 0, turn);
    add(0.95, 0.85, 0.05, GLOW, 0, 0, 0.14);
    for (const [w, h, px, py] of [[0.05, 0.85, 0, 0], [0.95, 0.05, 0, 0], [1.1, 0.1, 0, 0.46], [1.1, 0.1, 0, -0.46], [0.1, 1.0, 0.52, 0], [0.1, 1.0, -0.52, 0]]) add(w, h, 0.1, TRIM, px, py, 0.16);
    if (!meadow) add(1.1, 0.09, 0.2, SNOW, 0, -0.38, 0.2);
  };
  for (const s of [1, -1]) {
    pane(s * 1.75, hz, 0);
    pane(s * hx, 0.9, (s * Math.PI) / 2);
    pane(s * hx, -1.3, (s * Math.PI) / 2);
  }
  // Porch: deck, posts and rail.
  k.box(hx * 2 + 0.3, 0.14, 1.25, { color: 0x6b4a30, rough: 0.9 }, 0, 0.38, hz + 0.72);
  for (const x of [-hx, -0.8, 0.8, hx]) k.rod([x, 0.4, hz + 1.2], [x, Math.abs(x) > 1 ? 2.7 : 1.15, hz + 1.2], 0.075, wood(), 0.07, 7);
  for (const s of [1, -1]) for (const y of [0.75, 1.1]) k.rod([s * 0.8, y, hz + 1.2], [s * hx, y, hz + 1.2], 0.04, wood(), 0.04, 6);
  k.rod([-hx - 0.2, 2.72, hz + 1.2], [hx + 0.2, 2.72, hz + 1.2], 0.08, wood(), 0.08, 7);
  // Chimney of rough stone, and a woodpile against the wall.
  for (let i = 0; i < 9; i++) k.box(0.86 + rnd() * 0.1, 0.32, 0.86 + rnd() * 0.1, STONE(), 1.55, eave + 0.1 + i * 0.3, -1.5, 0, (rnd() - 0.5) * 0.12, 0, 0.05);
  k.box(1.08, 0.12, 1.08, STONE(), 1.55, eave + 2.78, -1.5);
  if (!meadow) drift(k, 1.05, 0.16, 1.05, 1.55, eave + 2.84, -1.5);
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i < 8 - row; i++) k.put(new THREE.CylinderGeometry(0.11, 0.11, 0.6, 7), { color: new THREE.Color(i % 2 ? 0xb58f62 : 0x8a6644).multiplyScalar(0.85 + rnd() * 0.3), rough: 0.95 }, -hx - 0.55, 0.42 + row * 0.19, -1.9 + i * 0.23 + row * 0.11, 0, 0, Math.PI / 2);
  }
  if (!meadow) drift(k, 0.75, 0.14, 1.9, -hx - 0.55, 1.08, -1.1);
  return k.geometry();
}

/** A deer's body, facing +Z, standing on legs that are made and swung separately. */
export function deerParts() {
  const HIDE: Finish = { color: 0x8f6240, rough: 0.9 };
  const PALE: Finish = { color: 0xdccdb2, rough: 0.9 };
  const DUSK: Finish = { color: 0x3b2b1f, rough: 0.85 };
  const HORN: Finish = { color: 0xc4ac84, rough: 0.7 };
  const k = new Kit();
  const ring = (z: number, w: number, y0: number, y1: number): Station => ({ z, pts: Array.from({ length: 8 }, (_, i) => [i === 0 || i === 7 ? 0 : w * Math.sin((i / 7) * Math.PI), (y0 + y1) / 2 - (Math.cos((i / 7) * Math.PI) * (y1 - y0)) / 2] as [number, number]) });
  const coat = (panel: number) => (panel <= 1 ? PALE : HIDE);
  k.loft([ring(-0.78, 0.08, 1.12, 1.36), ring(-0.6, 0.23, 0.92, 1.45), ring(-0.2, 0.25, 0.88, 1.42), ring(0.25, 0.25, 0.82, 1.42), ring(0.55, 0.2, 0.9, 1.5), ring(0.72, 0.1, 1.08, 1.5)], coat, { sub: 3, crease: 1.2 });
  // Neck, head and muzzle.
  k.rod([0, 1.3, 0.55], [0, 1.92, 0.92], 0.17, HIDE, 0.1, 10);
  k.put(new THREE.SphereGeometry(0.15, 12, 9).scale(0.82, 0.9, 1.15), HIDE, 0, 1.97, 0.98);
  k.rod([0, 1.96, 1.04], [0, 1.86, 1.32], 0.105, HIDE, 0.06, 9);
  k.put(new THREE.SphereGeometry(0.062, 8, 6), DUSK, 0, 1.86, 1.33);
  k.put(new THREE.SphereGeometry(0.11, 8, 6).scale(0.9, 1.3, 0.6), PALE, 0, 1.24, -0.76, 0.5);
  for (const s of [1, -1]) {
    k.put(new THREE.SphereGeometry(0.022, 6, 5), DUSK, s * 0.11, 2.0, 1.08);
    k.put(new THREE.ConeGeometry(0.055, 0.2, 6).scale(1, 1, 0.45), HIDE, s * 0.17, 2.08, 0.88, -0.2, 0, -s * 1.05);
    // Antlers: a curving beam with three tines.
    const beam: P3[] = [[s * 0.06, 2.08, 0.93], [s * 0.2, 2.3, 0.82], [s * 0.36, 2.52, 0.86], [s * 0.38, 2.74, 1.0]];
    k.tube(beam, 0.021, HORN, 10, 5);
    k.rod([s * 0.13, 2.2, 0.87], [s * 0.14, 2.38, 1.03], 0.015, HORN, 0.004, 5);
    k.rod([s * 0.27, 2.4, 0.83], [s * 0.24, 2.64, 0.93], 0.015, HORN, 0.004, 5);
    k.rod([s * 0.36, 2.52, 0.86], [s * 0.47, 2.7, 0.82], 0.015, HORN, 0.004, 5);
  }
  /** A leg hanging from its joint at the origin. */
  const leg = (hind: boolean) => {
    const l = new Kit();
    const knee = hind ? -0.08 : 0.02;
    l.rod([0, 0.12, 0], [0, -0.42, knee], hind ? 0.12 : 0.085, HIDE, 0.05, 8);
    l.rod([0, -0.4, knee], [0, -0.86, 0], 0.045, HIDE, 0.032, 7);
    l.rod([0, -0.84, 0], [0, -0.95, 0.03], 0.038, DUSK, 0.05, 7);
    return l.geometry();
  };
  return { body: k.geometry(), foreleg: leg(false), hindleg: leg(true) };
}

/** A chairlift chair with its hanger, hung from the origin, and up to two skiers on it. Faces +X. */
export function chairGeometry(riders: (number | null)[]) {
  const k = new Kit();
  k.box(0.26, 0.12, 0.12, STEEL, 0, 0.02, 0);
  k.tube([[0, 0, 0], [-0.1, -0.6, 0], [-0.34, -1.4, 0], [-0.32, -1.8, 0]], 0.035, STEEL, 12);
  k.rod([-0.32, -1.8, -0.85], [-0.32, -1.8, 0.85], 0.03, STEEL);
  for (const z of [-0.85, 0.85]) k.tube([[-0.32, -1.8, z], [-0.3, -2.2, z], [-0.2, -2.42, z], [0.3, -2.4, z]], 0.025, STEEL, 10);
  for (let i = 0; i < 4; i++) k.box(0.035, 0.09, 1.7, { color: 0xd8343a, rough: 0.6 }, -0.3 + i * 0.012, -1.92 - i * 0.12, 0);
  k.box(0.46, 0.07, 1.66, { color: 0x23292f, rough: 0.8 }, 0.02, -2.38, 0, 0, 0, 0, 0.03);
  // Safety bar and footrest.
  k.tube([[-0.3, -1.85, 0.82], [0.32, -2.02, 0.82], [0.32, -2.02, -0.82], [-0.3, -1.85, -0.82]], 0.02, STEEL, 24);
  k.rod([0.36, -2.85, -0.7], [0.36, -2.85, 0.7], 0.018, STEEL);
  riders.forEach((coat, i) => {
    if (coat === null) return;
    const z = i ? 0.4 : -0.4;
    const JACKET: Finish = { color: coat, rough: 0.8 };
    const LEGS: Finish = { color: 0x26303a, rough: 0.85 };
    k.rod([-0.12, -2.3, z], [-0.1, -1.82, z], 0.17, JACKET, 0.14, 9);
    k.put(new THREE.SphereGeometry(0.125, 10, 8), { color: 0xe0ac82, rough: 0.8 }, -0.06, -1.58, z);
    k.put(new THREE.SphereGeometry(0.14, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.55), { color: 0x20303f, rough: 0.3 }, -0.07, -1.56, z);
    k.box(0.04, 0.07, 0.18, { color: 0x12161b, rough: 0.1, metal: 0.7 }, 0.06, -1.57, z, 0, 0, 0, 0.015);
    for (const s of [1, -1]) {
      k.rod([-0.08, -1.9, z + s * 0.17], [0.28, -2.06, z + s * 0.13], 0.055, JACKET, 0.045, 7);
      k.rod([-0.06, -2.3, z + s * 0.09], [0.32, -2.3, z + s * 0.1], 0.08, LEGS, 0.065, 7);
      k.rod([0.32, -2.3, z + s * 0.1], [0.36, -2.72, z + s * 0.1], 0.065, LEGS, 0.06, 7);
      k.box(0.26, 0.13, 0.1, DARK, 0.4, -2.77, z + s * 0.1, 0, 0, 0, 0.03);
      k.box(1.6, 0.02, 0.08, { color: coat, rough: 0.35 }, 0.42, -2.86, z + s * 0.1, 0, 0, -0.08);
    }
  });
  return k.geometry();
}

/** A lift tower thirteen metres tall, with a ladder and a rack of pulley wheels at each end of its arm. */
export function towerGeometry() {
  const k = new Kit();
  k.rod([0, -1.5, 0], [0, 13, 0], 0.42, STEEL, 0.26, 12);
  k.box(1.5, 0.7, 1.5, { color: 0x8b9095, rough: 0.95 }, 0, 0.1, 0, 0, 0, 0, 0.06);
  k.box(0.26, 0.3, 4.5, STEEL, 0, 13, 0, 0, 0, 0, 0.04);
  for (const s of [1, -1]) {
    k.rod([0, 12.2, 0], [0, 12.95, s * 1.6], 0.06, STEEL);
    for (let i = -2; i <= 2; i++) k.put(new THREE.CylinderGeometry(0.17, 0.17, 0.09, 12), DARK, i * 0.36, 12.86, s * 1.9, Math.PI / 2);
    k.box(1.8, 0.09, 0.05, STEEL, 0, 12.94, s * 1.98);
  }
  for (const x of [-0.17, 0.17]) k.rod([x, 1.5, 0.52], [x, 12.8, 0.38], 0.018, STEEL, 0.018, 4);
  for (let i = 0; i < 26; i++) k.rod([-0.17, 1.7 + i * 0.42, 0.51 - i * 0.005], [0.17, 1.7 + i * 0.42, 0.51 - i * 0.005], 0.013, STEEL, 0.013, 4);
  return k.geometry();
}

/** A car or a lorry, facing +X. */
export function vehicleGeometry(truck: boolean, color: number, length: number, height: number) {
  const k = new Kit();
  const PAINT: Finish = { color, rough: 0.25, metal: 0.3 };
  const half = length / 2;
  const wheel = (z: number, r: number) => {
    for (const s of [1, -1]) {
      k.put(new THREE.CylinderGeometry(r, r, 0.24, 16), RUBBER, s * 0.86, r, z, 0, 0, Math.PI / 2);
      k.put(new THREE.CylinderGeometry(r * 0.58, r * 0.58, 0.26, 12), STEEL, s * 0.86, r, z, 0, 0, Math.PI / 2);
    }
  };
  if (truck) {
    // Box body behind a separate cab.
    k.box(2.1, height * 0.86, length * 0.68, { color: 0xe9edf0, rough: 0.6 }, 0, 0.62 + height * 0.43, -length * 0.15, 0, 0, 0, 0.05);
    k.box(2.12, 0.36, length * 0.6, PAINT, 0, 1.25, -length * 0.15);
    k.box(1.7, 0.24, length * 0.94, DARK, 0, 0.5, 0);
    k.plate([[half - 1.9, 0.5], [half - 1.9, 2.25], [half - 0.95, 2.25], [half - 0.55, 1.5], [half - 0.05, 1.38], [half, 0.55]], 1.98, PAINT, 0, 0.05);
    k.plate([[half - 1.6, 1.5], [half - 1.6, 2.1], [half - 1.0, 2.1], [half - 0.68, 1.5]], 2.0, GLASS);
    k.box(1.7, 0.6, 0.03, GLASS, 0, 1.84, half - 0.755, -0.49);
    for (const z of [half - 0.95, -half + 1.7, -half + 0.75]) wheel(z, 0.45);
  } else {
    k.plate([[-half, 0.42], [-half + 0.03, 0.86], [-half + 0.9, 0.95], [half - 1.25, 0.93], [half - 0.12, 0.74], [half, 0.42], [half - 0.3, 0.28], [-half + 0.3, 0.28]], 1.84, PAINT, 0, 0.07);
    k.plate([[-half + 0.45, 0.9], [-half + 0.95, 1.4], [half - 2.0, 1.44], [half - 1.2, 0.9]], 1.56, GLASS, 0, 0.08);
    k.box(1.4, 0.05, 1.15, PAINT, 0, 1.47, -0.28, 0, 0, 0, 0.02);
    for (const z of [half - 0.82, -half + 0.85]) wheel(z, 0.34);
  }
  const y = truck ? 0.95 : 0.66;
  for (const s of [1, -1]) {
    k.box(0.36, 0.14, 0.06, LAMP, s * 0.66, y, half - 0.03);
    k.box(0.3, 0.13, 0.05, { color: 0xff2a2a, rough: 0.4, glow: 1.3 }, s * 0.7, y, -half + 0.0);
  }
  return k.geometry().rotateY(Math.PI / 2);
}

/** A piste machine: tracked, with a cab, an angled blade in front and a tiller behind. Faces +Z. */
export function groomerGeometry() {
  const k = new Kit();
  const ORANGE: Finish = { color: 0xe8752a, rough: 0.35, metal: 0.2 };
  k.plate([[-2.0, 0.75], [-2.05, 1.5], [-0.7, 1.72], [0.2, 1.72], [1.75, 1.35], [1.85, 0.75]], 1.7, ORANGE, 0, 0.08);
  k.plate([[-0.75, 1.7], [-0.6, 2.85], [0.55, 2.85], [1.15, 1.6]], 1.72, GLASS, 0, 0.07);
  k.box(1.85, 0.12, 1.4, ORANGE, 0, 2.9, 0, 0, 0, 0, 0.05);
  for (const s of [1, -1]) {
    k.rod([s * 0.84, 1.66, 1.12], [s * 0.84, 2.84, 0.56], 0.05, DARK);
    k.rod([s * 0.84, 1.7, -0.72], [s * 0.84, 2.84, -0.6], 0.05, DARK);
    // Tracks: a rounded loop with cleats, over road wheels.
    const loop: [number, number][] = [[-1.7, 0.02], [1.6, 0.02], [2.12, 0.42], [1.95, 0.8], [-1.95, 0.8], [-2.12, 0.42]];
    k.plate(loop, 0.62, RUBBER, s * 1.12, 0.03);
    for (let i = 0; i < 15; i++) for (const y of [0.0, 0.84]) k.box(0.7, 0.07, 0.07, STEEL, s * 1.12, y, -1.6 + i * 0.235);
    for (let i = 0; i < 5; i++) k.put(new THREE.CylinderGeometry(0.29, 0.29, 0.66, 14), STEEL, s * 1.12, 0.41, -1.45 + i * 0.73, 0, 0, Math.PI / 2);
    k.box(0.72, 0.06, 4.0, ORANGE, s * 1.12, 0.95, 0, 0, 0, 0, 0.02);
    // Work lights on the roof, mirrors, blade arms.
    for (const x of [0.28, 0.7]) {
      k.box(0.28, 0.17, 0.14, DARK, s * x, 3.05, 0.66, 0, 0, 0, 0.03);
      k.box(0.23, 0.12, 0.02, LAMP, s * x, 3.05, 0.74);
    }
    k.box(0.08, 0.34, 0.2, DARK, s * 1.12, 2.3, 0.95, 0, 0, 0, 0.03);
    k.rod([s * 0.5, 0.7, 1.7], [s * 0.5, 0.62, 2.35], 0.08, STEEL);
  }
  // Blade, dished and angled to throw the snow to one side.
  const blade = new Kit().plate([[0.02, 0.05], [0.24, 0.12], [0.12, 0.5], [0.16, 0.95], [0.3, 1.2], [0.2, 1.22], [0.02, 0.95], [-0.02, 0.5]], 3.7, STEEL);
  blade.box(3.72, 0.1, 0.06, { color: 0xf6a821, rough: 0.5 }, 0, 1.18, 0.27);
  k.put(blade.geometry(), STEEL, 0, 0, 2.4, 0, 0.3);
  k.box(2.9, 0.34, 0.7, DARK, 0, 0.35, -2.5, 0, 0, 0, 0.1);
  k.box(3.0, 0.04, 0.5, RUBBER, 0, 0.12, -2.95, 0.12);
  return k.geometry();
}

/** A log four metres and more long, lying along X: rough bark, ringed cut ends and stubs of branch. */
export function logGeometry(length: number, r: number, stubs: boolean, snowy: boolean) {
  const k = new Kit();
  const rnd = mulberry32(Math.round(length * 100));
  const BARK: Finish = { color: 0x5b4432, rough: 0.96 };
  const geo = new THREE.CylinderGeometry(r * 0.88, r, length, 18, 14).rotateZ(Math.PI / 2);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const a = Math.atan2(z, y);
    const d = 1 + 0.06 * Math.sin(a * 9 + Math.sin(x * 2.2) * 1.4) + 0.05 * Math.sin(x * 1.7 + a * 2);
    p.setXYZ(i, x, y * d, z * d);
  }
  geo.computeVertexNormals();
  k.put(geo, BARK);
  for (const s of [1, -1]) {
    const rr = s > 0 ? r * 0.88 : r;
    const turn = Math.PI / 2;
    for (const [f, c] of [[0.93, 0xc9a878], [0.72, 0xb08a58], [0.66, 0xd3b485], [0.42, 0xb08a58], [0.36, 0xd9bd90], [0.12, 0x9a7444]]) k.put(new THREE.CylinderGeometry(rr * f, rr * f, 0.02, 16), { color: c, rough: 0.9 }, s * (length / 2 + 0.012 - f * 0.012), 0, 0, 0, 0, turn);
  }
  if (stubs) {
    for (const x of [-1.7, -0.4, 1.2, 2.1]) {
      const a = (rnd() - 0.5) * 1.6;
      const len = 0.5 + rnd() * 0.5;
      k.rod([x, Math.cos(a) * r * 0.7, Math.sin(a) * r * 0.7], [x + 0.2 + rnd() * 0.2, Math.cos(a) * (r + len), Math.sin(a) * (r + len)], 0.1, BARK, 0.035, 7);
    }
  }
  if (snowy) for (const [x, w] of [[-1.5, 2.1], [0.35, 1.9], [1.9, 1.3]]) drift(k, w, 0.15, r * 1.35, x, r * 0.82, 0);
  return k.geometry();
}

/** The frame, feet and snow of a trackside barrier; its striped face is a separate board. */
export function barrierFrame(snowy: boolean) {
  const k = new Kit();
  for (const s of [1, -1]) {
    k.box(0.14, 1.3, 0.66, DARK, s * 1.24, 0.05, 0, 0, 0, 0, 0.03);
    k.box(0.34, 0.14, 1.25, DARK, s * 0.95, -0.52, 0, 0, 0, 0, 0.04);
    k.box(0.2, 0.16, 0.2, { color: 0xffb020, rough: 0.4, glow: 1.6 }, s * 1.24, 0.78, 0, 0, 0, 0, 0.05);
  }
  k.rod([-1.24, 0.6, 0], [1.24, 0.6, 0], 0.05, STEEL);
  if (snowy) drift(k, 2.4, 0.16, 0.6, 0, 0.56, 0);
  return k.geometry();
}

/** Things to ride through and collect. Each glows, so it reads at speed. */
export function pickupGeometry(kind: 'boost' | 'shield' | 'snowball' | 'repair') {
  const k = new Kit();
  if (kind === 'boost') {
    const CAN: Finish = { color: 0xf6a821, rough: 0.25, metal: 0.3, glow: 0.45 };
    k.put(new THREE.CylinderGeometry(0.3, 0.3, 0.72, 20), CAN, 0, -0.04, 0);
    k.put(new THREE.SphereGeometry(0.3, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.55, 1), CAN, 0, 0.32, 0);
    for (const y of [-0.38, 0.28]) k.put(new THREE.CylinderGeometry(0.325, 0.325, 0.08, 20), DARK, 0, y, 0);
    k.put(new THREE.CylinderGeometry(0.09, 0.11, 0.16, 12), STEEL, 0, 0.54, 0);
    k.put(new THREE.TorusGeometry(0.1, 0.025, 6, 14), STEEL, 0, 0.66, 0);
    // A lightning flash front and back.
    const bolt: [number, number][] = [[0.05, 0.24], [-0.13, -0.05], [-0.02, -0.05], [-0.07, -0.3], [0.13, 0.03], [0.02, 0.03]];
    k.plate(bolt, 0.655, { color: 0xffffff, rough: 0.3, glow: 1.3 });
  } else if (kind === 'shield') {
    const CORE: Finish = { color: 0x35bdf2, rough: 0.08, metal: 0.2, glow: 0.7 };
    k.put(new THREE.OctahedronGeometry(0.42).scale(0.8, 1.25, 0.8), CORE);
    k.put(new THREE.TorusGeometry(0.62, 0.035, 8, 36), { color: 0xd8f3ff, rough: 0.2, metal: 0.6, glow: 0.8 });
    k.put(new THREE.TorusGeometry(0.62, 0.025, 8, 36), { color: 0x8fdcff, rough: 0.2, metal: 0.6, glow: 0.6 }, 0, 0, 0, Math.PI / 2);
  } else if (kind === 'snowball') {
    const geo = new THREE.IcosahedronGeometry(0.46, 4);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const d = 1 + 0.05 * Math.sin(x * 13 + z * 5) * Math.sin(y * 11) + 0.03 * Math.sin(z * 21 + y * 9);
      p.setXYZ(i, x * d, y * d, z * d);
    }
    geo.computeVertexNormals();
    k.put(geo, { color: 0xf2f8fd, rough: 0.8, glow: 0.3 });
    k.put(new THREE.TorusGeometry(0.66, 0.022, 6, 32), { color: 0x9fd8f5, rough: 0.3, glow: 0.9 }, 0, 0, 0, Math.PI / 2 - 0.35);
  } else {
    const BOX: Finish = { color: 0x2fbf71, rough: 0.35, metal: 0.2, glow: 0.35 };
    k.box(0.92, 0.5, 0.5, BOX, 0, -0.08, 0, 0, 0, 0, 0.06);
    k.box(0.95, 0.07, 0.53, DARK, 0, 0.1, 0, 0, 0, 0, 0.02);
    k.tube([[-0.22, 0.17, 0], [-0.2, 0.36, 0], [0.2, 0.36, 0], [0.22, 0.17, 0]], 0.035, STEEL, 14);
    for (const s of [1, -1]) {
      k.box(0.3, 0.1, 0.02, { color: 0xffffff, rough: 0.4, glow: 1.1 }, 0, -0.12, s * 0.256);
      k.box(0.1, 0.3, 0.02, { color: 0xffffff, rough: 0.4, glow: 1.1 }, 0, -0.12, s * 0.257);
      k.box(0.08, 0.1, 0.03, STEEL, s * 0.3, 0.1, 0.27);
    }
  }
  return k.geometry();
}

/** A tall feather banner on a sprung pole. */
export function featherFlag(color: number) {
  const k = new Kit();
  k.tube([[0, 0, 0], [0, 2.6, 0], [0, 3.9, -0.12], [0, 4.5, -0.6], [0, 4.45, -0.95]], 0.028, STEEL, 18, 5);
  k.plate([[-0.03, 0.9], [-0.03, 2.6], [-0.1, 3.75], [-0.35, 4.28], [-0.62, 4.42], [-0.92, 4.35], [-0.98, 3.6], [-0.9, 2.4], [-0.72, 1.1]], 0.02, { color, rough: 0.8 });
  k.plate([[-0.03, 1.5], [-0.03, 1.9], [-0.84, 1.98], [-0.79, 1.58]], 0.026, { color: 0xf3f8fc, rough: 0.8 });
  k.box(0.5, 0.08, 0.5, DARK, 0, 0.02, 0);
  return k.geometry();
}
