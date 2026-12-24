import * as THREE from 'three';
import { mulberry32 } from './util';

/**
 * Textures painted in code. They are made once and shared by every track, so
 * they are never handed to a material's `map`: a world being torn down
 * disposes of those.
 */

/** Value noise that repeats every `period` cells, so the tile has no seams. */
function tileNoise(seed: number, period: number) {
  const rnd = mulberry32(seed);
  const grid = Float32Array.from({ length: period * period }, () => rnd());
  const at = (x: number, y: number) => grid[(((y % period) + period) % period) * period + (((x % period) + period) % period)];
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const u = x - xi;
    const v = y - yi;
    const s = u * u * (3 - 2 * u);
    const t = v * v * (3 - 2 * v);
    const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * s;
    const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * s;
    return a + (b - a) * t;
  };
}

/** Several octaves of tiling noise over the unit square, 0..1. */
function tileFbm(seed: number, period: number, octaves: number, gain = 0.5) {
  const layers = Array.from({ length: octaves }, (_, o) => tileNoise(seed + o * 17, period << o));
  return (u: number, v: number) => {
    let sum = 0;
    let amp = 1;
    let total = 0;
    layers.forEach((n, o) => {
      const p = period << o;
      sum += n(u * p, v * p) * amp;
      total += amp;
      amp *= gain;
    });
    return sum / total;
  };
}

function dataTexture(size: number, data: Uint8Array, repeat = true, anisotropy = 8) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));

let detail: THREE.Texture | undefined;
/**
 * Four kinds of roughness in one tile, for the ground and rock shaders:
 * r broad blotches, g fine grain, b cracks and ridges, a cloud-like billows.
 */
export function detailTexture() {
  if (detail) return detail;
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const blotch = tileFbm(3, 4, 5, 0.55);
  const grain = tileFbm(29, 32, 3, 0.7);
  const crackA = tileFbm(51, 4, 4, 0.5);
  const crackB = tileFbm(83, 6, 4, 0.5);
  const billow = tileFbm(131, 3, 6, 0.52);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const i = (y * size + x) * 4;
      const ridge = Math.min(Math.abs(crackA(u, v) - 0.5), Math.abs(crackB(u, v) - 0.5) * 1.3);
      data[i] = byte((blotch(u, v) - 0.5) * 1.7 + 0.5);
      data[i + 1] = byte((grain(u, v) - 0.5) * 1.8 + 0.5);
      data[i + 2] = byte(1 - Math.min(1, ridge * 9));
      data[i + 3] = byte((billow(u, v) - 0.5) * 1.9 + 0.5);
    }
  }
  return (detail = dataTexture(size, data));
}

let slopes: THREE.Texture | undefined;
/** The slopes of the detail tile, for lighting its bumps: rg for stone (blotches and cracks), ba for its fine grain alone. */
export function slopeTexture() {
  if (slopes) return slopes;
  const src = (detailTexture().image as { data: Uint8Array }).data;
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const at = (x: number, y: number, k: number) => src[(((y + size) % size) * size + ((x + size) % size)) * 4 + k] / 255;
  const stone = (x: number, y: number) => at(x, y, 0) * 0.8 - at(x, y, 2) * 0.35 + at(x, y, 1) * 0.12;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      data[i] = byte(0.5 + (stone(x + 1, y) - stone(x - 1, y)) * 1.6);
      data[i + 1] = byte(0.5 + (stone(x, y + 1) - stone(x, y - 1)) * 1.6);
      data[i + 2] = byte(0.5 + (at(x + 1, y, 1) - at(x - 1, y, 1)) * 0.8);
      data[i + 3] = byte(0.5 + (at(x, y + 1, 1) - at(x, y - 1, 1)) * 0.8);
    }
  }
  return (slopes = dataTexture(size, data));
}

let ripples: THREE.Texture | undefined;
/** Surface slopes of wind-blown snow (and, scrolled, of water): rg is the slope, b the height it came from. */
export function rippleTexture() {
  if (ripples) return ripples;
  const size = 256;
  const drift = tileFbm(211, 3, 4, 0.5);
  const warp = tileFbm(223, 3, 2);
  const grain = tileFbm(241, 32, 2, 0.6);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Drifts run across the wind: stretched one way, and sharper on their lee side.
      const wave = Math.sin((v * 7 + warp(u, v) * 1.5) * Math.PI * 2) * 0.5 + 0.5;
      h[y * size + x] = drift(u, v) * 0.75 + Math.pow(wave, 1.8) * 0.2 + grain(u, v) * 0.07;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      data[i] = byte(0.5 + (at(x + 1, y) - at(x - 1, y)) * 4);
      data[i + 1] = byte(0.5 + (at(x, y + 1) - at(x, y - 1)) * 4);
      data[i + 2] = byte(at(x, y));
      data[i + 3] = 255;
    }
  }
  return (ripples = dataTexture(size, data));
}

/** Parts of the foliage picture, as [u0, v0, u1, v1]. Boughs and twigs grow from the bottom edge up. */
export const LEAF_CELLS = {
  fir: [0.004, 0.504, 0.246, 0.996],
  pine: [0.254, 0.504, 0.496, 0.996],
  leaves: [0.504, 0.504, 0.996, 0.996],
  twigs: [0.004, 0.004, 0.496, 0.496],
  bark: [0.51, 0.01, 0.74, 0.49],
  birch: [0.76, 0.01, 0.99, 0.49],
} as const;

let foliage: THREE.Texture | undefined;
/**
 * Boughs, leaves, twigs and bark. This is not a colour picture: r is light
 * and shade, g is where snow lies, a is the outline. The tree shader mixes
 * in each species' own colour, so one picture does for every season.
 */
export function foliageTexture() {
  if (foliage) return foliage;
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  const rnd = mulberry32(4242);
  // Painted with blue as coverage: soft edges come out as less blue, which is undone below.
  const ink = (shade: number, snow: number) => `rgb(${byte(shade)},${byte(snow)},255)`;
  g.lineCap = 'round';
  const line = (x0: number, y0: number, x1: number, y1: number, w: number, style: string) => {
    g.strokeStyle = style;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  };

  // --- Fir bough: a spine with side shoots, each thick with short needles ---
  const bough = (ox: number, w: number, hgt: number, long: boolean) => {
    const cx = ox + w / 2;
    const foot = hgt - 2;
    const reach = hgt - 26;
    const shoots: [number, number, number, number, number][] = [];
    const n = long ? 9 : 17;
    for (let k = 0; k < n; k++) {
      const f = k / n;
      for (const side of [1, -1]) {
        const y = foot - reach * (0.03 + f * 0.9) - (side > 0 ? 7 : 0);
        // Widest a third of the way out, tapering to the tip.
        const len = (w * 0.5 - 14) * Math.min(1, 0.5 + f * 2.2) * (1 - Math.pow(f, 1.7) * 0.86) * (0.82 + rnd() * 0.24);
        const a = (long ? 0.72 : 0.62) + rnd() * 0.16;
        shoots.push([cx, y, cx + side * Math.cos(a) * len, y - Math.sin(a) * len, f]);
      }
    }
    shoots.push([cx, foot, cx, foot - reach, 0.5]);
    // Undersides first, then the lit needles on top.
    for (const pass of [0, 1, 2]) {
      for (const [x0, y0, x1, y1] of shoots) {
        const len = Math.hypot(x1 - x0, y1 - y0);
        const dx = (x1 - x0) / len;
        const dy = (y1 - y0) / len;
        if (pass === 0) {
          // A dark mass of older needles close in, so a bough isn't see-through.
          if (long) line(x0 + dx * len * 0.45, y0 + dy * len * 0.45, x1, y1, 17, ink(0.3, 0));
          else line(x0, y0, x1, y1, 15, ink(0.27 + rnd() * 0.06, 0));
          line(x0, y0, x1, y1, 5, ink(0.32, 0));
        }
        const count = Math.round(len / (long ? 2.6 : 2.1));
        for (let i = 0; i < count; i++) {
          const t = (i + rnd()) / count;
          if (long && t < 0.35 && rnd() < 0.7) continue;
          const px = x0 + dx * len * t;
          const py = y0 + dy * len * t;
          const side = rnd() < 0.5 ? 1 : -1;
          const splay = (long ? 0.5 : 0.75) + rnd() * 0.4;
          const nl = (long ? 21 : 11.5) * (0.75 + rnd() * 0.5) * (1 - t * 0.35);
          const ex = px + (dx * Math.cos(splay) - dy * Math.sin(splay) * side) * nl;
          const ey = py + (dy * Math.cos(splay) + dx * Math.sin(splay) * side) * nl;
          const lit = pass === 0 ? 0.3 + rnd() * 0.15 : 0.5 + rnd() * 0.42;
          // Snow settles along the shoots, in lumps, and leaves the needle tips bare.
          const lump = Math.sin(px * 0.11 + 1.7) * Math.sin(py * 0.083) * 0.5 + 0.5;
          const snow = pass === 2 && lump > 0.32 && rnd() < 0.62 ? 0.75 + rnd() * 0.25 : 0;
          const short = snow ? 0.7 : 1;
          line(px, py, px + (ex - px) * short, py + (ey - py) * short, snow ? 3.6 : long ? 1.9 : 2.5, ink(lit, snow));
        }
      }
    }
  };
  bough(0, 256, 512, false);
  bough(256, 256, 512, true);

  // --- Leaf cluster: a loose ball of overlapping leaves, darker inside ---
  for (let k = 0; k < 620; k++) {
    const layer = k / 620;
    const a = rnd() * Math.PI * 2;
    const rad = Math.sqrt(rnd()) * (205 - layer * 28) * (0.86 + 0.14 * Math.sin(a * 5 + 1));
    const x = 768 + Math.cos(a) * rad;
    const y = 256 + Math.sin(a) * rad;
    const s = 13 + rnd() * 9;
    g.save();
    g.translate(x, y);
    g.rotate(rnd() * Math.PI * 2);
    g.fillStyle = ink(0.34 + layer * 0.42 + rnd() * 0.2, 0);
    g.beginPath();
    g.moveTo(-s, 0);
    g.quadraticCurveTo(0, -s * 0.78, s, 0);
    g.quadraticCurveTo(0, s * 0.78, -s, 0);
    g.fill();
    g.strokeStyle = ink(0.3 + layer * 0.35, 0);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-s, 0);
    g.lineTo(s, 0);
    g.stroke();
    g.restore();
  }

  // --- Bare twigs, forking, with snow caught along their upper sides ---
  const fork = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    const x1 = x + Math.cos(a) * len;
    const y1 = y - Math.sin(a) * len;
    line(x, y, x1, y1, w, ink(0.5 + rnd() * 0.2, 0));
    if (Math.abs(Math.cos(a)) > 0.25 && w > 1.6) line(x, y - w * 0.45, x1, y1 - w * 0.4, w * 0.75, ink(0.9, 0.95));
    if (depth === 0) return;
    const kids = 2 + (rnd() < 0.45 ? 1 : 0);
    for (let k = 0; k < kids; k++) {
      const s = 0.45 + rnd() * 0.55;
      fork(x + (x1 - x) * s, y + (y1 - y) * s, a + (rnd() - 0.5) * 1.35, len * (0.6 + rnd() * 0.18), Math.max(1.3, w * 0.62), depth - 1);
    }
  };
  g.save();
  g.beginPath();
  g.rect(2, 514, 508, 508);
  g.clip();
  for (const a of [1.57, 1.1, 2.04, 1.35, 1.8]) fork(256, 1016, a, 170, 8, 4);
  g.restore();

  // --- Bark: furrowed for most trees, white with dark bars for birch ---
  for (let y = 512; y < 1024; y += 2) {
    for (let x = 512; x < 768; x += 2) {
      const u = (x - 512) / 256;
      const v = (y - 512) / 512;
      const furrow = Math.sin(u * Math.PI * 14 + Math.sin(v * 21 + u * 9) * 1.3) * 0.5 + 0.5;
      g.fillStyle = ink(0.42 + furrow * 0.42 + rnd() * 0.16, 0);
      g.fillRect(x, y, 2, 2);
    }
  }
  g.fillStyle = ink(0.9, 0);
  g.fillRect(768, 512, 256, 512);
  for (let k = 0; k < 900; k++) {
    g.fillStyle = ink(0.8 + rnd() * 0.2, 0);
    g.fillRect(768 + rnd() * 240, 512 + rnd() * 505, 10 + rnd() * 40, 3);
  }
  for (let k = 0; k < 44; k++) {
    g.fillStyle = ink(0.13 + rnd() * 0.15, 0);
    g.beginPath();
    g.ellipse(775 + rnd() * 242, 518 + rnd() * 500, 8 + rnd() * 26, 1.8 + rnd() * 4, 0, 0, Math.PI * 2);
    g.fill();
  }

  const src = g.getImageData(0, 0, size, size).data;
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      // Data textures start at the bottom row.
      const d = ((size - 1 - y) * size + x) * 4;
      const cover = src[s + 2] / 255;
      // Outside the outline, carry on an average shade so distant, blurred copies don't get dark edges.
      out[d] = cover > 0.02 ? Math.min(255, src[s] / cover) : 140;
      out[d + 1] = cover > 0.02 ? Math.min(255, src[s + 1] / cover) : 60;
      out[d + 3] = src[s + 2];
    }
  }
  return (foliage = dataTexture(size, out, false, 4));
}
