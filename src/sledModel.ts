import * as THREE from 'three';
import { DEFAULT_SLED, SledShape } from './sleds';
import { BODIES, hullStations } from './sledBodies';
import { Finish, Kit, kitMaterial, P3, refine, Station } from './kit';

interface Strut {
  /** Mount on the sprung body, in body coordinates. */
  top: THREE.Vector3;
  /** Mount on the unsprung part (ski carrier or track frame), before that part's travel is added. */
  bottom: THREE.Vector3;
  /** Which ski carrier the bottom rides on: 0 left, 1 right, -1 the fixed track frame. */
  ski: number;
  /** Whole strut, aimed from top to bottom each frame. */
  node: THREE.Object3D;
  /** Parts that stretch with the strut's length (the coil spring and damper rod, a suspension arm). */
  stretch: THREE.Object3D;
}

/** An arm or a leg: two bones that bend at the elbow or knee so the hand or foot stays where it belongs. */
interface Limb {
  /** Shoulder or hip, in rider coordinates. */
  root: THREE.Vector3;
  /** Grip or footrest, in cockpit coordinates. */
  end: THREE.Vector3;
  /** Which way the joint points. */
  pole: THREE.Vector3;
  upper: number;
  lower: number;
  a: THREE.Object3D;
  b: THREE.Object3D;
  /** Hands go round with the handlebars. */
  steers: boolean;
}

export interface SledModel {
  group: THREE.Group;
  /** Sprung mass: hull, seat, rider. Rides up and down on the suspension. */
  body: THREE.Group;
  rider: THREE.Group;
  head: THREE.Object3D;
  /** Handlebars, turning on the steering column. */
  bars: THREE.Group;
  /** Ski carriers move up and down with the terrain; the pivots inside them steer. */
  skiCarriers: THREE.Group[];
  skis: THREE.Group[];
  struts: Strut[];
  limbs: Limb[];
  /** Where the lights are, in the model's own coordinates. */
  lamps: { front: P3[]; tail: P3 };
  /** Everything that reflects its surroundings. */
  shiny: THREE.MeshStandardMaterial[];
}

const DOWN = new THREE.Vector3(0, -1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();

/** Set once at start-up: on low graphics the sleds are built with fewer, coarser parts. */
let fine = true;
export function setSledDetail(on: boolean) {
  fine = on;
}

/** Colour and material of everything that isn't painted. */
const BLACK: Finish = { color: 0x15181c, rough: 0.55, metal: 0.1 };
const MATTE: Finish = { color: 0x101316, rough: 0.9 };
const RUBBER: Finish = { color: 0x0b0c0e, rough: 0.96 };
const VINYL: Finish = { color: 0x1a1d21, rough: 0.62 };
const STEEL: Finish = { color: 0xb9c2ca, rough: 0.28, metal: 0.9 };
const ALLOY: Finish = { color: 0x8f99a3, rough: 0.42, metal: 0.85 };
const CARBON: Finish = { color: 0x22262b, rough: 0.35, metal: 0.45 };
const LAMP: Finish = { color: 0xfff6dd, rough: 0.2, glow: 2.6 };
const TAIL: Finish = { color: 0xff2424, rough: 0.3, glow: 1.7 };
const CLOTH: Finish = { color: 0x1c232b, rough: 0.88 };

/** A two- or three-digit race number that is always the same for the same rider. */
export function raceNumber(name: string) {
  let h = 7;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 2 + (h % 97);
}

/**
 * The sled's graphics: slashes, the model's name and its race number for the
 * side panels on the top half; the number on its own for the rider's back
 * and the front plate underneath.
 */
function decalTexture(name: string, number: number, paint: THREE.Color, stripe: number) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  const css = (v: THREE.ColorRepresentation) => '#' + new THREE.Color(v).getHexString();
  const pale = paint.getHSL({ h: 0, s: 0, l: 0 }).l > 0.32;
  const ink = pale ? '#12161b' : '#f3f8fc';
  const accent = css(stripe);
  // Slashes sweeping back from the nose.
  for (const [x, w, fill] of [[4, 40, ink], [58, 18, accent], [90, 9, accent]] as const) {
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(x + 46, 0);
    g.lineTo(x + 46 + w, 0);
    g.lineTo(x + w, 128);
    g.lineTo(x, 128);
    g.fill();
  }
  g.fillStyle = ink;
  g.font = 'italic 900 58px "Segoe UI", Arial, sans-serif';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(name.toUpperCase(), 188, 62, 200);
  g.fillStyle = accent;
  g.fillRect(186, 100, 196, 7);
  // Number roundel.
  const roundel = (x: number, y: number, w: number, h: number, size: number) => {
    g.fillStyle = '#f6f9fb';
    g.beginPath();
    g.roundRect(x, y, w, h, 14);
    g.fill();
    g.fillStyle = '#12161b';
    g.font = `italic 900 ${size}px "Segoe UI", Arial, sans-serif`;
    g.textAlign = 'center';
    g.fillText(String(number), x + w / 2 - 3, y + h / 2 + size * 0.05, w * 0.86);
  };
  roundel(396, 8, 108, 112, 82);
  roundel(4, 134, 150, 118, 104);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Flat pictures laid just proud of a surface: corners are given top-left, top-right, bottom-left, bottom-right as read. */
class Decals {
  private pos: number[] = [];
  private uv: number[] = [];
  /** `grid` holds rows of points, top row first; [u0, v0, u1, v1] is the part of the picture to show, in texture coordinates. */
  add(grid: P3[][], [u0, v0, u1, v1]: [number, number, number, number]) {
    const R = grid.length - 1;
    const C = grid[0].length - 1;
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        for (const [i, j] of [[r, c], [r + 1, c], [r, c + 1], [r, c + 1], [r + 1, c], [r + 1, c + 1]]) {
          this.pos.push(...grid[i][j]);
          this.uv.push(u0 + ((u1 - u0) * j) / C, v1 + ((v0 - v1) * i) / R);
        }
      }
    }
  }
  mesh(tex: THREE.Texture) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.45, roughness: 0.35, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    return new THREE.Mesh(geo, mat);
  }
}

/** The section of a hull at z, eased between its stations. */
function sectionAt(rows: Station[], z: number) {
  let i = 0;
  while (i < rows.length - 2 && rows[i + 1].z < z) i++;
  const a = rows[i];
  const b = rows[i + 1];
  const t = THREE.MathUtils.clamp((z - a.z) / (b.z - a.z), 0, 1);
  return a.pts.map((p, j) => [p[0] + (b.pts[j][0] - p[0]) * t, p[1] + (b.pts[j][1] - p[1]) * t] as [number, number]);
}

/** Rounded cross-section, bottom to top, for lofting anything roughly oval. */
const oval = (w: number, h: number, y: number, n = 6, square = 1): [number, number][] =>
  Array.from({ length: n + 1 }, (_, k) => {
    const a = (k / n) * Math.PI;
    const r = Math.pow(Math.abs(Math.sin(a)), square);
    return [k === 0 || k === n ? 0 : w * r, y - Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), square) * h];
  });

/** Turns a loft swept along Z to stand upright, its section's "down" facing forward. */
const UPRIGHT = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** Builds a snowmobile and rider. Faces +Z, origin on the snow. */
export function buildSledModel(color: number, helmet: number, shape: SledShape = DEFAULT_SLED.shape, label = '', number = 7): SledModel {
  const def = BODIES[shape.hull];
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  // The body is built at standard size and stretched to the model's proportions...
  body.scale.set(shape.width, shape.height, shape.length);
  // ...while the cockpit undoes that, so the rider and the controls stay human-sized, in metres.
  const cockpit = new THREE.Group();
  cockpit.scale.set(1 / shape.width, 1 / shape.height, 1 / shape.length);
  body.add(cockpit);
  const mat = kitMaterial();

  const base = new THREE.Color(color);
  const PAINT: Finish = { color: base, rough: 0.26, metal: 0.12 };
  const SHADE: Finish = { color: base.clone().multiplyScalar(0.42), rough: 0.34, metal: 0.3 };
  const STRIPE: Finish = { color: shape.stripe, rough: 0.28, metal: 0.15 };
  // Springs stand out against the paint.
  const hue = base.getHSL({ h: 0, s: 0, l: 0 }).h;
  const SPRING: Finish = { color: hue < 0.06 || hue > 0.94 ? 0xffd23a : 0xe5343a, rough: 0.35, metal: 0.4 };

  // ---------- Hull ----------

  const kit = new Kit();
  const stations = hullStations(def);
  const rows = refine(stations, fine ? 5 : 2);
  const tipZ = rows[rows.length - 1].z;
  const lampZ = tipZ - def.lamp;
  kit.loft(
    stations,
    (panel, z) => {
      if (panel <= 1) return MATTE;
      // Headlamps: blades of light let into the shoulders of the nose, in a black surround.
      if (z > lampZ && !def.roundLamps) {
        if (panel === 4) return z > lampZ + 0.02 ? LAMP : MATTE;
        if (panel === 3) return CARBON;
      }
      if (panel === 2) return z > 0.75 || z < 0.05 ? CARBON : SHADE;
      if (panel === 6) return STRIPE;
      return PAINT;
    },
    { sub: fine ? 5 : 2, crease: 0.27 },
  );

  // Air intake under the nose, with a mesh of slats.
  const chin = sectionAt(rows, tipZ - 0.1);
  kit.box(chin[2][0] * 1.7, 0.05, 0.1, MATTE, 0, chin[2][1] - 0.005, tipZ - 0.06, 0.4);
  if (def.roundLamps) {
    const f = sectionAt(rows, tipZ);
    // A flat black grille with a pair of round lights.
    kit.box(f[4][0] * 1.86, 0.16, 0.05, MATTE, 0, (f[3][1] + f[4][1]) / 2 + 0.02, tipZ + 0.012, 0, 0, 0, 0.02);
    for (const side of [1, -1]) {
      const y = (f[3][1] + f[4][1]) / 2 + 0.02;
      kit.put(new THREE.CylinderGeometry(0.068, 0.074, 0.05, 18), STEEL, side * 0.22, y, tipZ + 0.035, Math.PI / 2);
      kit.put(new THREE.CylinderGeometry(0.054, 0.054, 0.02, 18), LAMP, side * 0.22, y, tipZ + 0.058, Math.PI / 2);
    }
    for (let k = -1; k <= 1; k++) kit.box(0.2, 0.014, 0.02, ALLOY, 0, 0.625 + k * 0.035, tipZ + 0.04);
  }

  for (const side of [1, -1]) {
    // Louvres behind the graphics, letting the heat out.
    for (let k = 0; k < 4; k++) {
      const z = 0.13 - k * 0.055;
      const s = sectionAt(rows, z);
      const u = 0.42;
      kit.box(0.02, 0.15, 0.022, MATTE, side * (s[3][0] + (s[4][0] - s[3][0]) * u + 0.002), s[3][1] + (s[4][1] - s[3][1]) * u, z, 0.45, 0, side * 0.42);
    }
    // Hood vents either side of the stripe.
    for (let k = 0; k < 2; k++) {
      const z = 0.7 - k * 0.11;
      const s = sectionAt(rows, z);
      kit.box(0.09, 0.012, 0.055, MATTE, side * (s[5][0] + s[6][0]) * 0.5, (s[5][1] + s[6][1]) / 2 + 0.004, z, 0.12, 0, -side * 0.28);
    }
    // Shock tower: where the front coil-over bolts to the chassis.
    kit.box(0.08, 0.1, 0.12, ALLOY, side * 0.375, 0.68, 0.84, 0, 0, side * 0.3, 0.015);
    if (def.splitter) {
      const s = sectionAt(rows, tipZ - 0.3);
      kit.box(0.2, 0.014, 0.34, CARBON, side * (s[2][0] - 0.02), s[1][1] - 0.01, tipZ - 0.3, 0.1, side * 0.42, -side * 0.12);
    }
  }
  // Front bumper: a hoop round the nose, or a full bull bar on the hauler.
  if (def.bullbar) {
    for (const side of [1, -1]) kit.tube([[side * 0.17, 0.32, 1.12], [side * 0.18, 0.38, 1.38], [side * 0.18, 0.66, 1.42], [side * 0.15, 0.8, 1.3]], 0.02, BLACK, 12);
    for (const y of [0.42, 0.68]) kit.rod([-0.3, y, 1.41], [0.3, y, 1.41], 0.018, BLACK);
  } else {
    const s = sectionAt(rows, tipZ - 0.12);
    const w = s[3][0] + 0.03;
    kit.tube([[-w, s[2][1], tipZ - 0.2], [-w * 0.75, s[2][1] - 0.02, tipZ + 0.02], [0, s[2][1] - 0.02, tipZ + 0.07], [w * 0.75, s[2][1] - 0.02, tipZ + 0.02], [w, s[2][1], tipZ - 0.2]], 0.016, BLACK, 18);
  }

  // ---------- Tunnel, running boards and seat ----------

  const TUNNEL: Finish = { color: 0x9aa3ac, rough: 0.38, metal: 0.8 };
  kit.plate([[0.05, 0.36], [0.05, 0.6], [-1.3, 0.6], [-1.42, 0.56], [-1.42, 0.4], [-0.9, 0.36]], 0.4, TUNNEL, 0, 0.012);
  // Painted side of the tunnel with lightening holes.
  for (const side of [1, -1]) {
    kit.plate([[-0.18, 0.44], [-0.18, 0.585], [-1.28, 0.585], [-1.2, 0.5], [-0.62, 0.44]], 0.014, PAINT, side * 0.206);
    for (let k = 0; k < 4; k++) kit.plate([[-0.72 - k * 0.13, 0.415], [-0.79 - k * 0.13, 0.478], [-0.83 - k * 0.13, 0.415]], 0.01, MATTE, side * 0.204);
    // Running board: a grating with a toe hoop at the front and a turned-up edge.
    kit.box(0.24, 0.018, 1.12, ALLOY, side * 0.33, 0.33, -0.6);
    if (fine) for (let k = 0; k < 9; k++) kit.box(0.17, 0.006, 0.055, MATTE, side * 0.33, 0.341, -0.2 - k * 0.112);
    kit.rod([side * 0.45, 0.335, -0.04], [side * 0.45, 0.335, -1.16], 0.014, BLACK);
    kit.tube([[side * 0.45, 0.34, -0.06], [side * 0.45, 0.44, 0.04], [side * 0.36, 0.5, 0.08], [side * 0.27, 0.46, 0.08]], 0.014, BLACK, 10);
    kit.rod([side * 0.21, 0.36, -1.0], [side * 0.44, 0.335, -1.14], 0.012, BLACK);
  }
  const st = def.seat;
  const seat = (z: number, w: number, top: number, bottom = 0.585): Station => ({
    z,
    pts: [[0, bottom], [w * 0.92, bottom], [w, bottom + 0.05], [w * 0.98, top - 0.055], [w * 0.72, top - 0.008], [w * 0.4, top], [0, top]],
  });
  const seatPaint = (panel: number): Finish => (panel === 2 ? PAINT : panel >= 4 ? VINYL : MATTE);
  kit.loft([seat(0.0, 0.1, 0.8 + st), seat(-0.16, 0.13, 0.755 + st), seat(-0.5, 0.165, 0.745 + st), seat(-0.82, 0.18, 0.765 + st), seat(-0.96, 0.17, 0.835 + st), seat(-1.1, 0.12, 0.8 + st, 0.61)], seatPaint, { sub: fine ? 3 : 1, crease: 0.6 });
  if (def.twoUp) {
    kit.loft([seat(-0.84, 0.17, 0.9), seat(-1.0, 0.18, 0.91), seat(-1.2, 0.16, 0.9)], seatPaint, { sub: 2, crease: 0.6 });
    kit.tube([[-0.2, 0.62, -0.95], [-0.23, 0.84, -1.0], [-0.23, 0.86, -1.2], [-0.19, 0.62, -1.28]], 0.014, BLACK, 12);
    kit.tube([[0.2, 0.62, -0.95], [0.23, 0.84, -1.0], [0.23, 0.86, -1.2], [0.19, 0.62, -1.28]], 0.014, BLACK, 12);
  }
  // Stitching along the seat's edges.
  for (const side of [1, -1]) kit.tube([[side * 0.075, 0.803 + st, -0.02], [side * 0.105, 0.757 + st, -0.2], [side * 0.125, 0.748 + st, -0.5], [side * 0.132, 0.766 + st, -0.8]], 0.004, STRIPE, 10, 3);

  // Tail: light bar, grab rail, snow flap.
  kit.box(0.4, 0.075, 0.05, BLACK, 0, 0.6, -1.41, 0, 0, 0, 0.015);
  kit.box(0.34, 0.03, 0.02, TAIL, 0, 0.605, -1.44);
  if (def.rack !== 'box') {
    kit.tube([[-0.19, 0.58, -1.2], [-0.21, 0.66, -1.42], [-0.12, 0.69, -1.52], [0.12, 0.69, -1.52], [0.21, 0.66, -1.42], [0.19, 0.58, -1.2]], 0.015, BLACK, 20);
  }
  kit.box(0.44, 0.27, 0.014, RUBBER, 0, 0.36, -1.47, 0.24);
  kit.box(0.3, 0.05, 0.016, STRIPE, 0, 0.37, -1.476, 0.24);

  if (def.rack === 'box') {
    // Cargo box on a tubular rack, with a painted lid, latches and a strapped-on bedroll.
    for (const side of [1, -1]) {
      kit.tube([[side * 0.2, 0.6, -0.98], [side * 0.27, 0.78, -1.06], [side * 0.27, 0.78, -1.56], [side * 0.2, 0.6, -1.4]], 0.014, BLACK, 12);
      kit.box(0.05, 0.07, 0.02, STEEL, side * 0.14, 1.0, -1.235);
    }
    kit.box(0.56, 0.25, 0.34, BLACK, 0, 0.92, -1.41, 0, 0, 0, 0.035);
    kit.box(0.59, 0.07, 0.37, PAINT, 0, 1.06, -1.41, 0, 0, 0, 0.03);
    kit.put(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 10), { color: 0x7b6a4a, rough: 0.95 }, 0, 1.16, -1.41, 0, 0, Math.PI / 2);
    for (const side of [1, -1]) kit.put(new THREE.CylinderGeometry(0.074, 0.074, 0.03, 10), MATTE, side * 0.14, 1.16, -1.41, 0, 0, Math.PI / 2);
  }
  if (def.wing === 'fin') {
    kit.plate([[-0.82, 0.8], [-1.2, 1.1], [-1.4, 1.12], [-1.34, 0.8], [-1.26, 0.6], [-0.95, 0.6]], 0.03, PAINT, 0, 0.006);
    kit.plate([[-1.16, 1.02], [-1.22, 1.08], [-1.385, 1.095], [-1.37, 1.02]], 0.036, STRIPE);
  } else if (def.wing === 'wing') {
    for (const side of [1, -1]) {
      kit.plate([[-1.14, 0.6], [-1.24, 1.0], [-1.33, 1.0], [-1.28, 0.6]], 0.016, CARBON, side * 0.15);
      kit.plate([[-1.14, 0.95], [-1.16, 1.09], [-1.42, 1.13], [-1.43, 0.97]], 0.014, STRIPE, side * 0.41);
    }
    kit.plate([[-1.15, 1.0], [-1.18, 1.03], [-1.3, 1.045], [-1.42, 1.09], [-1.4, 1.055], [-1.28, 1.012]], 0.82, PAINT);
  }
  if (def.exhaust) {
    for (const y of shape.hull === 'race' ? [0.4, 0.475] : [0.42]) {
      kit.put(new THREE.CylinderGeometry(0.036, 0.03, 0.2, 12, 1, true), STEEL, 0.4, y, 0.24, 0.5, 0, -1.15);
      kit.put(new THREE.CylinderGeometry(0.028, 0.028, 0.18, 10), MATTE, 0.4, y, 0.24, 0.5, 0, -1.15);
    }
  }
  kit.mesh(mat, body);

  // ---------- Windscreen ----------

  const scr = def.screen;
  const glassPos: number[] = [];
  const glassIdx: number[] = [];
  const U = 12;
  const V = 4;
  for (let v = 0; v <= V; v++) {
    for (let u = 0; u <= U; u++) {
      const k = (u / U) * 2 - 1;
      const t = v / V;
      const a = k * 1.15;
      const r = scr.w * (1 - 0.2 * t) * (1 - 0.1 * t * t);
      const zz = scr.z - scr.w * 0.75 + Math.cos(a) * r * 0.85 - t * t * 0.04 - t * scr.rake;
      const xx = Math.sin(a) * r * 1.08;
      // The foot follows the hood; the top edge dips toward the sides.
      const s = sectionAt(rows, Math.max(-0.1, zz));
      const foot = Math.abs(xx) < s[5][0] ? s[6][1] + (s[5][1] - s[6][1]) * Math.max(0, (Math.abs(xx) - s[6][0]) / (s[5][0] - s[6][0])) : s[5][1] - (Math.abs(xx) - s[5][0]) * 1.2;
      glassPos.push(xx, foot - 0.015 + t * scr.h * (1 - 0.32 * k * k), zz);
      if (u < U && v < V) {
        const i = v * (U + 1) + u;
        glassIdx.push(i, i + 1, i + U + 1, i + 1, i + U + 2, i + U + 1);
      }
    }
  }
  const glassGeo = new THREE.BufferGeometry();
  glassGeo.setAttribute('position', new THREE.Float32BufferAttribute(glassPos, 3));
  glassGeo.setIndex(glassIdx);
  glassGeo.computeVertexNormals();
  const glassMat = new THREE.MeshStandardMaterial({ color: scr.tint, transparent: true, opacity: scr.opacity, roughness: 0.06, metalness: 0.1, side: THREE.DoubleSide, depthWrite: false });
  const glass = new THREE.Mesh(glassGeo, glassMat);
  glass.renderOrder = 2;
  body.add(glass);

  // ---------- Graphics ----------

  const decals = new Decals();
  for (const side of [1, -1]) {
    // The picture runs nose to tail on the left and tail to nose on the right, so it reads properly from both sides.
    const cols = fine ? 16 : 6;
    // Placed so the name starts behind the front shock on every model.
    const from = Math.min(lampZ - 0.06, 1.065);
    const to = 0.17;
    const line = (v: number): P3[] =>
      Array.from({ length: cols + 1 }, (_, k) => {
        const z = side > 0 ? from + ((to - from) * k) / cols : to + ((from - to) * k) / cols;
        const s = sectionAt(rows, z);
        return [side * (s[3][0] + (s[4][0] - s[3][0]) * v + 0.004), s[3][1] + (s[4][1] - s[3][1]) * v + 0.002, z];
      });
    decals.add([line(0.95), line(0.05)], [0, 0.5, 1, 1]);
  }
  if (def.plate) {
    // A race plate where a trail sled has its screen.
    const y = 1.0;
    // Seen from in front, the sled's left is on the right.
    decals.add([[[-0.13, y + 0.2, 0.3], [0.13, y + 0.2, 0.3]], [[-0.11, y, 0.42], [0.11, y, 0.42]]], [0.01, 0.02, 0.3, 0.48]);
  }
  const tex = decalTexture(label || shape.hull, number, base, shape.stripe);
  const decalMesh = decals.mesh(tex);
  body.add(decalMesh);

  // ---------- Handlebars ----------

  const barY = 1.03 * shape.height + def.bars;
  const barZ = 0.13 * shape.length;
  const bars = new THREE.Group();
  bars.position.set(0, barY, barZ);
  bars.rotation.order = 'YXZ';
  cockpit.add(bars);
  const b = new Kit();
  b.rod([0, -0.24, 0.12], [0, 0, 0], 0.024, ALLOY);
  b.tube([[-0.38, 0.0, -0.05], [-0.22, 0.02, -0.01], [-0.1, 0.0, 0.01], [0.1, 0.0, 0.01], [0.22, 0.02, -0.01], [0.38, 0.0, -0.05]], 0.013, ALLOY, 18);
  b.box(0.17, 0.05, 0.05, VINYL, 0, 0.01, 0.005, 0, 0, 0, 0.018);
  // Instrument pod, lit.
  b.box(0.2, 0.1, 0.03, BLACK, 0, 0.03, 0.09, -0.65, 0, 0, 0.012);
  b.box(0.155, 0.066, 0.006, { color: 0x2bb8e6, rough: 0.3, glow: 0.8 }, 0, 0.036, 0.075, -0.65);
  for (const side of [1, -1]) {
    b.rod([side * 0.27, 0.012, -0.022], [side * 0.4, -0.003, -0.054], 0.019, RUBBER, 0.019, 8);
    b.rod([side * 0.25, 0.01, 0.025], [side * 0.37, 0.0, 0.03], 0.006, STEEL, 0.006, 5);
    // Hand guards.
    b.plate([[0.03, -0.055], [0.075, -0.05], [0.085, 0.0], [0.06, 0.055], [0.045, 0.05], [0.06, 0.0]], 0.17, PAINT, side * 0.335);
    b.rod([side * 0.42, 0.0, 0.05], [side * 0.4, 0.0, -0.05], 0.008, BLACK, 0.008, 5);
  }
  b.mesh(mat, bars);

  // ---------- Rider ----------

  const JACKET: Finish = { color: base, rough: 0.72 };
  const PANEL: Finish = { color: 0x1a2027, rough: 0.8 };
  const HI: Finish = { color: shape.stripe === 0x14181d || shape.stripe === 0x2b3440 ? 0xf3f8fc : shape.stripe, rough: 0.6 };
  const rider = new THREE.Group();
  rider.position.set(0, (0.77 + st) * shape.height, -0.52 * shape.length);
  cockpit.add(rider);
  const torso = new THREE.Group();
  torso.rotation.x = 0.36 + def.crouch;
  rider.add(torso);

  const r = new Kit();
  const ring = (y: number, w: number, d: number, back = 0): Station => ({ z: y, pts: oval(w, d, back, fine ? 10 : 6, 0.85) });
  // Pelvis and jacket, narrow at the waist, broad at the shoulders, with a high collar.
  r.loft(
    [ring(-0.06, 0.15, 0.12), ring(0.03, 0.18, 0.135), ring(0.12, 0.16, 0.115), ring(0.26, 0.175, 0.12), ring(0.42, 0.205, 0.13), ring(0.52, 0.19, 0.115), ring(0.57, 0.11, 0.085), ring(0.61, 0.075, 0.075)],
    (panel, z) => {
      const n = fine ? 10 : 6;
      const u = (panel + 0.5) / n;
      if (z < 0.08) return CLOTH;
      if (z < 0.12) return MATTE;
      // Dark side panels, with a bright flash across the chest and shoulders.
      if (u > 0.36 && u < 0.62 && z < 0.4) return PANEL;
      if (z > 0.4 && z < 0.44) return HI;
      if (z > 0.55) return PANEL;
      return JACKET;
    },
    { sub: fine ? 3 : 2, crease: 0.9, matrix: UPRIGHT },
  );
  // Chest protector and a small pack, like the racers wear.
  r.box(0.24, 0.2, 0.05, CARBON, 0, 0.32, 0.105, -0.08, 0, 0, 0.022);
  r.box(0.09, 0.05, 0.02, HI, 0, 0.36, 0.135, -0.08);
  r.box(0.25, 0.29, 0.08, PANEL, 0, 0.32, -0.145, 0.05, 0, 0, 0.03);
  for (const side of [1, -1]) {
    r.put(new THREE.SphereGeometry(0.085, fine ? 14 : 8, fine ? 10 : 6).scale(1, 0.85, 0.95), JACKET, side * 0.205, 0.475, 0);
    r.box(0.035, 0.2, 0.012, MATTE, side * 0.11, 0.43, 0.118, -0.12);
  }
  r.mesh(mat, torso);
  // Number on the rider's back.
  const back = new Decals();
  back.add([[[0.105, 0.43, -0.192], [-0.105, 0.43, -0.192]], [[0.105, 0.25, -0.182], [-0.105, 0.25, -0.182]]], [0.01, 0.02, 0.3, 0.48]);
  const backGeo = back.mesh(tex);
  (backGeo.material as THREE.Material).dispose();
  backGeo.material = decalMesh.material;
  torso.add(backGeo);

  // Helmet: a motocross lid with a chin bar, goggles and a peak.
  const head = new THREE.Group();
  head.position.set(0, 0.7, 0.03);
  torso.add(head);
  const h = new Kit();
  const SHELL: Finish = { color: helmet, rough: 0.2, metal: 0.15 };
  const seg = fine ? 22 : 12;
  h.put(new THREE.SphereGeometry(0.15, seg, Math.round(seg * 0.7)).scale(0.95, 1.06, 1.16), SHELL, 0, 0.02, 0);
  h.put(new THREE.SphereGeometry(0.1515, seg, Math.round(seg * 0.7)).scale(0.32, 1.065, 1.165), { color: base, rough: 0.24, metal: 0.2 }, 0, 0.02, 0);
  // Chin bar, a wedge that juts forward under the goggles, with a breather.
  h.loft(
    [
      { z: 0.0, pts: [[0, -0.13], [0.1, -0.125], [0.138, -0.07], [0.135, -0.03], [0, -0.03]] },
      { z: 0.13, pts: [[0, -0.135], [0.075, -0.13], [0.112, -0.095], [0.108, -0.045], [0, -0.035]] },
      { z: 0.225, pts: [[0, -0.12], [0.03, -0.118], [0.052, -0.095], [0.045, -0.062], [0, -0.055]] },
    ],
    () => SHELL,
    { sub: 3, crease: 0.7 },
  );
  h.box(0.05, 0.022, 0.02, MATTE, 0, -0.088, 0.225);
  h.put(new THREE.CylinderGeometry(0.153, 0.147, 0.1, 18, 1, true, -1.02, 2.04).scale(0.95, 1, 1.14), MATTE, 0, 0.018, 0.006);
  h.put(new THREE.CylinderGeometry(0.16, 0.154, 0.072, 18, 1, true, -0.86, 1.72).scale(0.95, 1, 1.15), { color: 0xf08a24, rough: 0.08, metal: 0.95 }, 0, 0.018, 0.006);
  // Peak.
  h.loft(
    [
      { z: 0.06, pts: [[0, 0.128], [0.1, 0.105], [0.128, 0.085], [0.12, 0.105], [0, 0.152]] },
      { z: 0.2, pts: [[0, 0.142], [0.09, 0.128], [0.112, 0.11], [0.105, 0.128], [0, 0.156]] },
      { z: 0.29, pts: [[0, 0.132], [0.05, 0.128], [0.07, 0.118], [0.065, 0.127], [0, 0.14]] },
    ],
    (panel) => (panel >= 3 ? { color: base, rough: 0.3 } : MATTE),
    { sub: 2, crease: 0.5 },
  );
  h.mesh(mat, head);

  // ---------- Arms and legs ----------

  const limbs: Limb[] = [];
  /** A tapering, rounded sleeve hanging from its joint. */
  const sleeve = (k: Kit, len: number, r0: number, r1: number, r2: number, f: Finish) => {
    const pts = [new THREE.Vector2(0.001, r0 * 0.7), new THREE.Vector2(r0 * 0.75, r0 * 0.45), new THREE.Vector2(r0, 0), new THREE.Vector2(r1, -len * 0.45), new THREE.Vector2(r2, -len * 0.95), new THREE.Vector2(r2 * 0.7, -len - r2 * 0.5), new THREE.Vector2(0.001, -len - r2 * 0.75)];
    // Lathes come out facing inward when the outline runs downward.
    k.put(new THREE.LatheGeometry(pts.reverse(), fine ? 11 : 7), f);
  };
  const limb = (root: P3, end: P3, pole: P3, upper: number, lower: number, steers: boolean, upperKit: Kit, lowerKit: Kit) => {
    const a = upperKit.mesh(mat, cockpit);
    const lowerMesh = lowerKit.mesh(mat, cockpit);
    limbs.push({ root: new THREE.Vector3(...root), end: new THREE.Vector3(...end), pole: new THREE.Vector3(...pole).normalize(), upper, lower, a, b: lowerMesh, steers });
  };
  const tilt = torso.rotation.x;
  const boardY = 0.34 * shape.height;
  for (const side of [1, -1]) {
    const upperArm = new Kit();
    sleeve(upperArm, 0.29, 0.078, 0.066, 0.054, JACKET);
    upperArm.put(new THREE.CylinderGeometry(0.071, 0.068, 0.035, 11), HI, 0, -0.12, 0);
    const foreArm = new Kit();
    sleeve(foreArm, 0.28, 0.06, 0.056, 0.042, JACKET);
    foreArm.box(0.075, 0.13, 0.045, PANEL, 0, -0.03, 0.035, 0, 0, 0, 0.018);
    // Glove: cuff, palm and curled fingers.
    foreArm.put(new THREE.CylinderGeometry(0.05, 0.056, 0.07, 10), PANEL, 0, -0.235, 0);
    foreArm.box(0.09, 0.085, 0.075, MATTE, 0, -0.29, 0.0, 0, 0, 0, 0.028);
    foreArm.box(0.03, 0.04, 0.05, HI, 0, -0.27, 0.035, 0, 0, 0, 0.01);
    // Shoulder in rider coordinates: the torso's own, turned forward by its lean.
    const sy = 0.47;
    limb([side * 0.215, sy * Math.cos(tilt), sy * Math.sin(tilt)], [side * 0.335, 0.012, -0.055], [side * 0.9, -0.35, -0.45], 0.29, 0.29, true, upperArm, foreArm);

    const thigh = new Kit();
    sleeve(thigh, 0.42, 0.098, 0.085, 0.066, CLOTH);
    thigh.box(0.012, 0.3, 0.05, JACKET, side * 0.083, -0.2, 0, 0, 0, side * -0.05);
    const shin = new Kit();
    sleeve(shin, 0.36, 0.07, 0.066, 0.055, CLOTH);
    shin.box(0.1, 0.15, 0.05, PANEL, 0, -0.02, 0.05, 0.05, 0, 0, 0.022);
    shin.box(0.05, 0.05, 0.02, HI, 0, -0.0, 0.074, 0.05, 0, 0, 0.008);
    // Boot, buckled up the front.
    shin.put(new THREE.CylinderGeometry(0.066, 0.064, 0.2, 11), MATTE, 0, -0.32, 0);
    for (let k = 0; k < 2; k++) shin.box(0.09, 0.018, 0.03, ALLOY, 0, -0.27 - k * 0.07, 0.052);
    limb([side * 0.095, 0.02, 0.02], [side * Math.max(0.33, 0.35 * shape.width), boardY + 0.09, -0.24 * shape.length], [side * 0.55, 0.75, 0.75], 0.42, 0.41, false, thigh, shin);
    // The foot itself stays flat on the board.
    const foot = new Kit();
    foot.box(0.105, 0.075, 0.27, MATTE, 0, -0.035, 0.05, 0, 0, 0, 0.03);
    foot.box(0.112, 0.022, 0.28, RUBBER, 0, -0.075, 0.05);
    const shoe = foot.mesh(mat, cockpit);
    shoe.position.set(side * Math.max(0.33, 0.35 * shape.width), boardY + 0.09, -0.24 * shape.length);
    shoe.rotation.y = side * 0.16;
  }

  // ---------- Unsprung: drive track ----------

  const drive = new THREE.Group();
  drive.scale.set(shape.width, 1, shape.length);
  group.add(drive);
  const t = new Kit();
  // Path of the belt, side on: along the snow, round the rear idler, back up over the top and round the front drive sprocket.
  const path: [number, number][] = [];
  const arc = (cz: number, cy: number, rad: number, a0: number, a1: number, n: number) => {
    for (let k = 0; k <= n; k++) {
      const a = a0 + ((a1 - a0) * k) / n;
      path.push([cz + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
    }
  };
  arc(-1.2, 0.155, 0.155, -Math.PI / 2, -Math.PI * 1.5, fine ? 9 : 5);
  arc(0.02, 0.32, 0.1, Math.PI / 2, -Math.PI * 0.3, fine ? 8 : 5);
  path.push([-0.22, 0.02], [-0.3, 0]);
  const n = path.length;
  const beltPos: P3[][] = [];
  for (let k = 0; k < n; k++) {
    const p = path[(k + n - 1) % n];
    const q = path[(k + 1) % n];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    // The path runs clockwise seen from the left, so its inside is to the right.
    const ix = (q[1] - p[1]) / l;
    const iy = -(q[0] - p[0]) / l;
    beltPos.push([[0, path[k][1], path[k][0]], [0, path[k][1] + iy * 0.028, path[k][0] + ix * 0.028]]);
  }
  const W = 0.19;
  const belt: number[] = [];
  const quad = (a: P3, b2: P3, c: P3, d: P3) => belt.push(...a, ...b2, ...c, ...a, ...c, ...d);
  for (let k = 0; k < n; k++) {
    const [o0, i0] = beltPos[k];
    const [o1, i1] = beltPos[(k + 1) % n];
    const L = (p: P3, x: number): P3 => [x, p[1], p[2]];
    quad(L(o0, W), L(o0, -W), L(o1, -W), L(o1, W));
    quad(L(i0, W), L(i1, W), L(i1, -W), L(i0, -W));
    quad(L(o0, W), L(o1, W), L(i1, W), L(i0, W));
    quad(L(o0, -W), L(i0, -W), L(i1, -W), L(o1, -W));
  }
  const beltGeo = new THREE.BufferGeometry();
  beltGeo.setAttribute('position', new THREE.Float32BufferAttribute(belt, 3));
  beltGeo.computeVertexNormals();
  t.put(beltGeo, RUBBER);
  // Paddles all the way round, evenly spaced.
  const pitch = fine ? 0.085 : 0.17;
  let carry = 0;
  for (let k = 0; k < n; k++) {
    const p = path[k];
    const q = path[(k + 1) % n];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    for (; carry < l; carry += pitch) {
      const u = carry / l;
      t.box(W * 2.04, 0.034, 0.022, MATTE, 0, p[1] + (q[1] - p[1]) * u - Math.cos(a) * -0.004, p[0] + (q[0] - p[0]) * u, -a);
    }
    carry -= l;
  }
  // Slide rails, bogie wheels and the big rear idlers.
  for (const side of [1, -1]) {
    t.box(0.03, 0.05, 0.92, ALLOY, side * 0.12, 0.07, -0.72);
    t.tube([[side * 0.12, 0.06, -0.28], [side * 0.12, 0.13, -0.16], [side * 0.12, 0.2, -0.1]], 0.016, ALLOY, 6);
    for (const [z, rad, y] of [[-0.46, 0.066, 0.1], [-0.72, 0.066, 0.1], [-0.96, 0.066, 0.1], [-1.2, 0.122, 0.155], [0.02, 0.07, 0.32]]) {
      t.put(new THREE.CylinderGeometry(rad, rad, 0.032, fine ? 16 : 10), RUBBER, side * 0.198, y, z, 0, 0, Math.PI / 2);
      t.put(new THREE.CylinderGeometry(rad * 0.66, rad * 0.66, 0.036, fine ? 14 : 8), { color: base, rough: 0.3, metal: 0.4 }, side * 0.198, y, z, 0, 0, Math.PI / 2);
      t.put(new THREE.CylinderGeometry(rad * 0.24, rad * 0.24, 0.044, 8), STEEL, side * 0.198, y, z, 0, 0, Math.PI / 2);
    }
    t.rod([side * 0.13, 0.1, -0.5], [side * 0.16, 0.36, -0.22], 0.016, ALLOY);
    t.rod([side * 0.13, 0.1, -1.0], [side * 0.16, 0.36, -0.72], 0.016, ALLOY);
  }
  t.rod([-0.2, 0.155, -1.2], [0.2, 0.155, -1.2], 0.018, STEEL);
  t.mesh(mat, drive);

  // ---------- Unsprung: skis ----------

  const skiCarriers: THREE.Group[] = [];
  const skis: THREE.Group[] = [];
  const struts: Strut[] = [];

  /** A strut between a body mount and an unsprung one: `fixed` stays put at the top, `stretch` is built one metre long and scaled to fit. */
  const strut = (top: P3, bottom: P3, ski: number, stretch: Kit, fixed?: Kit) => {
    const node = new THREE.Group();
    const bar = stretch.mesh(mat, node);
    fixed?.mesh(mat, node);
    group.add(node);
    struts.push({ top: new THREE.Vector3(...top), bottom: new THREE.Vector3(...bottom), ski, node, stretch: bar });
  };
  const shock = (top: P3, bottom: P3, ski: number) => {
    const turns = 6;
    const steps = fine ? 9 : 6;
    const coil: P3[] = Array.from({ length: turns * steps + 1 }, (_, i) => {
      const a = (i / steps) * Math.PI * 2;
      return [Math.cos(a) * 0.045, -0.06 - (i / (turns * steps)) * 0.82, Math.sin(a) * 0.045];
    });
    const spring = new Kit().tube(coil, 0.012, SPRING, turns * steps, 4).rod([0, -0.4, 0], [0, -1, 0], 0.012, STEEL);
    const can = new Kit().rod([0, 0.01, 0], [0, -0.2, 0], 0.027, ALLOY, 0.027, 10).rod([0, -0.02, 0], [0, -0.035, 0], 0.05, BLACK, 0.05, 12);
    // Piggyback reservoir.
    can.rod([0.0, -0.03, -0.055], [0.0, -0.15, -0.055], 0.02, { color: shape.stripe, rough: 0.3, metal: 0.6 }, 0.02, 9);
    strut(top, bottom, ski, spring, can);
  };
  const arm = (top: P3, bottom: P3, ski: number) => strut(top, bottom, ski, new Kit().rod([0, 0, 0], [0, -1, 0], 0.017, BLACK, 0.013, 7));

  [1, -1].forEach((side, i) => {
    const carrier = new THREE.Group();
    const skiX = shape.stance;
    const skiZ = 0.85 * shape.length;
    carrier.position.set(side * skiX, 0, skiZ);
    const pivot = new THREE.Group();
    carrier.add(pivot);
    pivot.scale.x = shape.ski;

    const s = new Kit();
    // The ski: a keeled runner, waisted in the middle, sweeping up to a pointed tip.
    const slice = (z: number, y: number, w: number, lip: number): Station => ({
      z,
      pts: [[0, y - 0.012], [0.014, y - 0.012], [0.018, y], [w * 0.86, y], [w, y + 0.012], [w, y + 0.012 + lip], [w * 0.84, y + 0.02], [0.03, y + 0.022], [0.018, y + 0.034], [0, y + 0.034]],
    });
    s.loft(
      [slice(-0.66, 0.05, 0.05, 0.01), slice(-0.55, 0.018, 0.07, 0.014), slice(-0.2, 0.014, 0.074, 0.016), slice(0.2, 0.014, 0.078, 0.018), slice(0.5, 0.022, 0.086, 0.02), slice(0.68, 0.062, 0.088, 0.02), slice(0.84, 0.135, 0.074, 0.016), slice(0.95, 0.215, 0.036, 0.008)],
      (panel, z) => (panel <= 1 ? STEEL : panel === 2 ? MATTE : panel === 6 && z < 0.5 ? BLACK : panel >= 7 ? STRIPE : PAINT),
      { sub: fine ? 3 : 2, crease: 0.5 },
    );
    // Grab loop, and the rubber the spindle sits on.
    s.tube([[0, 0.045, 0.42], [0, 0.17, 0.52], [0, 0.26, 0.68], [0, 0.275, 0.82], [0, 0.23, 0.93]], 0.012, BLACK, 14);
    s.box(0.07, 0.05, 0.24, RUBBER, 0, 0.055, 0, 0, 0, 0, 0.012);
    s.mesh(mat, pivot);

    // Spindle the suspension bolts to.
    const sp = new Kit();
    sp.box(0.036, 0.25, 0.055, ALLOY, -side * 0.045, 0.2, 0, -0.12, 0, side * 0.1, 0.012);
    sp.rod([-side * 0.09, 0.08, 0], [side * 0.05, 0.08, 0], 0.016, STEEL);
    sp.mesh(mat, carrier);
    group.add(carrier);
    skiCarriers.push(carrier);
    skis.push(pivot);

    // Double A-arms. Tops are in the body's own units (it gets stretched); bottoms are where the ski actually is.
    for (const dz of [0.17, -0.17]) {
      arm([side * 0.24, 0.31, 0.83 + dz], [side * (skiX - 0.06), 0.11, skiZ], i);
      arm([side * 0.27, 0.45, 0.81 + dz * 0.8], [side * (skiX - 0.05), 0.31, skiZ - 0.02], i);
    }
    shock([side * 0.385, 0.7, 0.84], [side * (skiX - 0.1), 0.17, skiZ + 0.01], i);
    // Rear coil-over, from the tunnel down to the track frame.
    shock([side * 0.15, 0.44, -0.42], [side * 0.15 * shape.width, 0.13, -0.86 * shape.length], -1);
  });

  const front = sectionAt(rows, tipZ - def.lamp * 0.4);
  const model: SledModel = {
    group,
    body,
    rider,
    head,
    bars,
    skiCarriers,
    skis,
    struts,
    limbs,
    lamps: {
      front: [1, -1].map((side) => [side * (def.roundLamps ? 0.22 : (front[4][0] + front[5][0]) / 2) * shape.width, (def.roundLamps ? 0.625 : (front[4][1] + front[5][1]) / 2) * shape.height, (def.roundLamps ? tipZ + 0.06 : tipZ - def.lamp * 0.3) * shape.length] as P3),
      tail: [0, 0.605 * shape.height, -1.46 * shape.length],
    },
    shiny: [mat, glassMat, decalMesh.material as THREE.MeshStandardMaterial],
  };
  poseSledModel(model, 0, 0, 0, 0, 0, 0);
  return model;
}

/** Gives a sled something to reflect: the sky and snow around it. */
export function setSledSurroundings(m: SledModel, env: THREE.Texture | null, intensity = 0.6) {
  for (const mat of m.shiny) {
    mat.envMap = env;
    mat.envMapIntensity = intensity;
    mat.needsUpdate = true;
  }
}

/**
 * Poses the moving parts for this frame: the body's ride height and attitude,
 * each ski's travel, every arm and shock stretched between its two mounts,
 * and the rider's arms and legs reaching for the bars and boards.
 */
export function poseSledModel(
  m: SledModel,
  heave: number,
  skiLeft: number,
  skiRight: number,
  steer: number,
  lean: number,
  pitch: number,
) {
  m.body.position.y = heave;
  m.body.rotation.set(pitch, 0, lean * 0.45);
  // The rider throws their weight further into the turn than the sled leans, but keeps their eyes level.
  m.rider.rotation.z = lean * 0.9;
  m.head.rotation.set(-m.head.parent!.rotation.x * 0.8 - pitch, steer * 0.3, -lean * 0.75);
  m.bars.rotation.y = steer * 0.3;
  m.skiCarriers[0].position.y = skiLeft;
  m.skiCarriers[1].position.y = skiRight;
  for (const ski of m.skis) ski.rotation.y = steer * 0.35;

  for (const s of m.struts) {
    _a.copy(s.top).multiply(m.body.scale).applyEuler(m.body.rotation);
    _a.y += heave;
    _b.copy(s.bottom);
    if (s.ski >= 0) _b.y += s.ski === 0 ? skiLeft : skiRight;
    const len = _a.distanceTo(_b);
    s.node.position.copy(_a);
    s.node.quaternion.setFromUnitVectors(DOWN, _d.copy(_b).sub(_a).divideScalar(len));
    s.stretch.scale.y = len;
  }

  for (const l of m.limbs) {
    _a.copy(l.root).applyEuler(m.rider.rotation).add(m.rider.position);
    _b.copy(l.end);
    if (l.steers) _b.applyEuler(m.bars.rotation).add(m.bars.position);
    _d.copy(_b).sub(_a);
    const dist = Math.max(0.05, _d.length());
    _d.divideScalar(dist);
    // A reach longer than the limb stretches it a touch rather than letting go.
    const k = Math.max(1, dist / ((l.upper + l.lower) * 0.995));
    const u = l.upper * k;
    const v = l.lower * k;
    // Distance along the reach to the foot of the joint, and how far the joint sticks out from it.
    const along = (u * u - v * v + dist * dist) / (2 * dist);
    const out = Math.sqrt(Math.max(0, u * u - along * along));
    _z.copy(l.pole).addScaledVector(_d, -l.pole.dot(_d)).normalize();
    // The joint, then each bone aimed at its far end with its front toward the pole.
    _x.copy(_a).addScaledVector(_d, along).addScaledVector(_z, out);
    aim(l.a, _a, _x, l.pole, k);
    aim(l.b, _x, _b, l.pole, k);
  }
}

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
/** Places a bone built hanging down -Y so that it runs from one point to another, its +Z side facing `front`. */
function aim(node: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, front: THREE.Vector3, stretch: number) {
  _p0.copy(from);
  _p1.copy(to);
  _y.copy(_p0).sub(_p1).normalize();
  const z = _d2.copy(front).addScaledVector(_y, -front.dot(_y)).normalize();
  const x = _x2.crossVectors(_y, z);
  node.position.copy(_p0);
  node.quaternion.setFromRotationMatrix(_m.makeBasis(x, _y, z));
  node.scale.y = stretch;
}
const _d2 = new THREE.Vector3();
const _x2 = new THREE.Vector3();
