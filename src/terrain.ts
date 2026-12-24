import * as THREE from 'three';
import { Track } from './track';
import { makeNoise } from './noise';
import { clamp, smoothstep } from './util';
import { SURFACE_GLSL } from './rocks';
import { detailTexture, rippleTexture, slopeTexture } from './textures';

const MARGIN = 190;
/** Beyond this distance from the track the terrain no longer cares about it. */
const FAR = 150;
/** Width of the band where the flat track surface blends into the hills. */
const BLEND = 40;
const BUCKET = 50;
/** How far the river bed sits below the track, and the water surface above the bed. */
export const RIVER_DEPTH = 3.6;
export const RIVER_WATER = 2.2;
export const CHASM_DEPTH = 14;

/**
 * Heightmap terrain shaped around a track: flat across the racing surface,
 * rising into noisy hills and mountains further out.
 */
export class Terrain {
  readonly minX: number;
  readonly minZ: number;
  readonly cell: number;
  readonly nx: number;
  readonly nz: number;
  readonly heights: Float32Array;
  /** Distance from each grid vertex to the track centerline (capped at FAR). */
  readonly dist: Float32Array;
  /** Track half-width at the nearest point of the course, per grid vertex. */
  readonly halfWidths: Float32Array;
  /** 0..1 per grid vertex: how deep into the river channel, and how far onto the lake ice. */
  readonly wet: Float32Array;
  readonly ice: Float32Array;
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly sizeX: number;
  readonly sizeZ: number;

  constructor(track: Track, plain = false) {
    const def = track.def;
    const theme = def.theme;
    const noise = makeNoise(def.seed);

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < track.n; i++) {
      minX = Math.min(minX, track.px[i]);
      maxX = Math.max(maxX, track.px[i]);
      minZ = Math.min(minZ, track.pz[i]);
      maxZ = Math.max(maxZ, track.pz[i]);
    }
    minX -= MARGIN;
    maxX += MARGIN;
    minZ -= MARGIN;
    maxZ += MARGIN;
    const w = maxX - minX;
    const d = maxZ - minZ;
    const cell = Math.max(2.5, Math.sqrt((w * d) / 300000));
    const nx = Math.ceil(w / cell) + 1;
    const nz = Math.ceil(d / cell) + 1;
    this.minX = minX;
    this.minZ = minZ;
    this.cell = cell;
    this.nx = nx;
    this.nz = nz;
    this.sizeX = (nx - 1) * cell;
    this.sizeZ = (nz - 1) * cell;

    // Bucket the centerline samples so each vertex only checks nearby ones.
    const bnx = Math.ceil(w / BUCKET) + 1;
    const bnz = Math.ceil(d / BUCKET) + 1;
    const buckets: number[][] = new Array(bnx * bnz);
    for (let i = 0; i < track.n; i++) {
      // A bridge deck isn't ground: the land under it belongs to the road below.
      if (track.bridge[i]) continue;
      const bx = Math.floor((track.px[i] - minX) / BUCKET);
      const bz = Math.floor((track.pz[i] - minZ) / BUCKET);
      (buckets[bz * bnx + bx] ??= []).push(i);
    }
    const reach = Math.ceil(FAR / BUCKET);

    // Sparse samples used to carry the track's elevation out into the far field.
    const coarse: number[] = [];
    for (let i = 0; i < track.n; i += 10) if (!track.bridge[i]) coarse.push(i);

    const heights = new Float32Array(nx * nz);
    const dist = new Float32Array(nx * nz);
    const lat = new Float32Array(nx * nz);
    const hwv = new Float32Array(nx * nz);
    // Per vertex: how much ice, shale, rock and grass the racing surface shows here.
    const surf = new Float32Array(nx * nz * 4);
    const wet = new Float32Array(nx * nz);
    const ice = new Float32Array(nx * nz);
    const river = def.river;
    const lake = def.lake;
    const rugged = def.rugged ?? 0.5;

    for (let iz = 0; iz < nz; iz++) {
      const z = minZ + iz * cell;
      const bz = Math.floor((z - minZ) / BUCKET);
      for (let ix = 0; ix < nx; ix++) {
        const x = minX + ix * cell;
        const bx = Math.floor((x - minX) / BUCKET);

        let best = Infinity;
        let bi = -1;
        for (let dz = -reach; dz <= reach; dz++) {
          const cz = bz + dz;
          if (cz < 0 || cz >= bnz) continue;
          for (let dx = -reach; dx <= reach; dx++) {
            const cx = bx + dx;
            if (cx < 0 || cx >= bnx) continue;
            const list = buckets[cz * bnx + cx];
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const i = list[k];
              const ex = x - track.px[i];
              const ez = z - track.pz[i];
              const e = ex * ex + ez * ez;
              if (e < best) {
                best = e;
                bi = i;
              }
            }
          }
        }

        let far = 0;
        let wsum = 0;
        for (let k = 0; k < coarse.length; k++) {
          const i = coarse[k];
          const ex = x - track.px[i];
          const ez = z - track.pz[i];
          const q = ex * ex + ez * ez + 900;
          const wgt = 1 / (q * q);
          far += track.py[i] * wgt;
          wsum += wgt;
        }
        far /= wsum;

        let dd = FAR;
        let trackH = far;
        let side = 1;
        let hw = track.halfWidth;
        let pathS = 0;
        if (bi >= 0) {
          hw = track.hw[bi];
          dd = Math.min(FAR, Math.sqrt(best));
          const rx = x - track.px[bi];
          const rz = z - track.pz[bi];
          const along = clamp(rx * track.tx[bi] + rz * track.tz[bi], -track.ds, track.ds);
          trackH = track.py[bi] + along * track.slope[bi];
          pathS = bi * track.ds + along;
          side = rx * track.lx[bi] + rz * track.lz[bi] >= 0 ? 1 : -1;
        }

        const rise = smoothstep(hw + 6, hw + 150, dd);
        const ridge = noise.fbm(x * 0.0035, z * 0.0035, 4) * 0.5 + 0.5;
        const mountains = def.mountain * (0.25 + 0.75 * ridge) * Math.pow(rise, 1.4);
        const bumps = noise.fbm(x * 0.03, z * 0.03, 3) * 2.4 * smoothstep(hw + 2, hw + 25, dd);
        const t = smoothstep(hw + 1.5, hw + 1.5 + BLEND, dd);

        const idx = iz * nx + ix;
        // Rock ridges: sharp crests that rise close beside the course in places, steep enough to show bare rock.
        const ridgeLine = 1 - Math.min(1, Math.abs(noise.fbm(x * 0.011 + 31, z * 0.011 - 17, 3)) * 2.6);
        const patchy = smoothstep(0.38, 0.62, noise.fbm(x * 0.0045 - 9, z * 0.0045 + 4, 2) * 0.5 + 0.5);
        const crags = rugged * 26 * ridgeLine * ridgeLine * ridgeLine * (0.35 + 0.65 * patchy) * smoothstep(hw + 7, hw + 30, dd);
        let h = trackH * (1 - t) + (far + mountains + bumps + crags) * t;

        // River: a channel cut alongside the track.
        if (river && bi >= 0) {
          const u = bi / track.n;
          const reach = smoothstep(river.from, river.from + 0.03, u) * (1 - smoothstep(river.to - 0.03, river.to, u));
          if (reach > 0) {
            const centre = river.side * (hw + river.gap);
            const m = (1 - smoothstep(river.width / 2, river.width / 2 + 6, Math.abs(dd * side - centre))) * reach;
            h = h * (1 - m) + (trackH - RIVER_DEPTH) * m;
            wet[idx] = m;
          }
        }
        // Crossings: a river or chasm cut straight across the course, or a level bed for a highway.
        for (const c of track.crossings) {
          if (bi < 0 || c.kind === 'gate') continue;
          const q = Math.abs(pathS - c.s);
          if (q > c.half + 12) continue;
          const reach = 1 - smoothstep(70, 95, dd);
          if (c.kind === 'highway') {
            const m = (1 - smoothstep(c.half + 0.5, c.half + 2.5, q)) * reach;
            h = h * (1 - m) + c.y * m;
          } else {
            const m = (1 - smoothstep(c.half - 1.5, c.half + 1.5, q)) * reach;
            h = h * (1 - m) + (c.y - (c.kind === 'chasm' ? CHASM_DEPTH : RIVER_DEPTH)) * m;
            wet[idx] = Math.max(wet[idx], m);
          }
        }
        // Frozen lake: a dead-flat sheet of ice.
        if (lake) {
          const m = 1 - smoothstep(0.82, 1.08, Math.hypot((x - lake.x) / lake.rx, (z - lake.z) / lake.rz));
          h = h * (1 - m) + lake.y * m;
          ice[idx] = m;
        }
        heights[idx] = h;
        dist[idx] = dd;
        lat[idx] = dd * side;
        hwv[idx] = hw;
        if (bi >= 0 && track.surface[bi] && dd < hw + 3) {
          const sideOf = track.surfSide[bi];
          const across = sideOf === 0 ? 1 : smoothstep(-1.2, 1.2, dd * side * sideOf);
          surf[idx * 4 + track.surface[bi] - 1] = track.surfFade[bi] * across;
        }
      }
    }
    // Shortcuts: a narrow groomed way cut across country. Laid over the finished ground, leaving the road itself alone.
    for (const sc of track.shortcuts) {
      const reach = sc.hw + 18;
      const ix0 = Math.max(0, Math.floor((sc.minX - reach - minX) / cell));
      const ix1 = Math.min(nx - 1, Math.ceil((sc.maxX + reach - minX) / cell));
      const iz0 = Math.max(0, Math.floor((sc.minZ - reach - minZ) / cell));
      const iz1 = Math.min(nz - 1, Math.ceil((sc.maxZ + reach - minZ) / cell));
      for (let iz = iz0; iz <= iz1; iz++) {
        const z = minZ + iz * cell;
        for (let ix = ix0; ix <= ix1; ix++) {
          const x = minX + ix * cell;
          let best = Infinity;
          let bk = 0;
          for (let k = 0; k < sc.n; k++) {
            const ex = x - sc.x[k];
            const ez = z - sc.z[k];
            const e = ex * ex + ez * ez;
            if (e < best) {
              best = e;
              bk = k;
            }
          }
          const d = Math.sqrt(best);
          if (d > reach) continue;
          const k0 = Math.max(0, bk - 1);
          const k1 = Math.min(sc.n - 1, bk + 1);
          const tx = sc.x[k1] - sc.x[k0];
          const tz = sc.z[k1] - sc.z[k0];
          const tl = Math.hypot(tx, tz) || 1;
          const rx = x - sc.x[bk];
          const rz = z - sc.z[bk];
          const along = clamp((rx * tx + rz * tz) / tl, -2, 2);
          const level = sc.y[bk] + (along * (sc.y[k1] - sc.y[k0])) / tl;
          const idx = iz * nx + ix;
          // 0 on the road proper, 1 clear of it: the fork and the merge keep the road's own shape.
          const keep = smoothstep(hwv[idx] + 1, hwv[idx] + 9, dist[idx]);
          const m = (1 - smoothstep(sc.hw + 1.5, reach, d)) * keep;
          heights[idx] = heights[idx] * (1 - m) + level * m;
          if (sc.ice) ice[idx] = Math.max(ice[idx], (1 - smoothstep(sc.hw - 1.2, sc.hw + 0.3, d)) * keep);
          if (d - sc.hw < dist[idx] - hwv[idx]) {
            dist[idx] = d;
            lat[idx] = (rx * tz - rz * tx) / tl;
            hwv[idx] = sc.hw;
            surf.fill(0, idx * 4, idx * 4 + 4);
          }
        }
      }
    }
    this.heights = heights;
    this.dist = dist;
    this.halfWidths = hwv;
    this.wet = wet;
    this.ice = ice;

    // Mesh
    const pos = new Float32Array(nx * nz * 3);
    const col = new Float32Array(nx * nz * 3);
    // How much bare rock shows, before the shader breaks its edge up.
    const stony = new Float32Array(nx * nz);
    const snow = new THREE.Color(theme.snowTint);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iz * nx + ix;
        const x = minX + ix * cell;
        const z = minZ + iz * cell;
        pos[i * 3] = x;
        pos[i * 3 + 1] = heights[i];
        pos[i * 3 + 2] = z;

        const xl = heights[iz * nx + Math.max(0, ix - 1)];
        const xr = heights[iz * nx + Math.min(nx - 1, ix + 1)];
        const zu = heights[Math.max(0, iz - 1) * nx + ix];
        const zd = heights[Math.min(nz - 1, iz + 1) * nx + ix];
        const steep = Math.hypot(xr - xl, zd - zu) / (2 * cell);
        stony[i] = smoothstep(0.7, 1.3, steep + noise.noise2(x * 0.08, z * 0.08) * 0.15);
        // Grass varies more than snow does.
        const shade = theme.meadow
          ? 0.85 + 0.18 * noise.fbm(x * 0.015, z * 0.015, 3) + 0.06 * noise.noise2(x * 0.4, z * 0.4)
          : 0.95 + 0.05 * noise.noise2(x * 0.02, z * 0.02);
        col[i * 3] = snow.r * shade;
        col[i * 3 + 1] = snow.g * shade;
        col[i * 3 + 2] = snow.b * shade;
      }
    }
    const index = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let p = 0;
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = iz * nx + ix;
        const b = a + 1;
        const c = a + nx;
        const e = c + 1;
        index[p++] = a;
        index[p++] = c;
        index[p++] = b;
        index[p++] = b;
        index[p++] = c;
        index[p++] = e;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('stony', new THREE.BufferAttribute(stony, 1));
    geo.setAttribute('lat', new THREE.BufferAttribute(lat, 1));
    geo.setAttribute('trackHW', new THREE.BufferAttribute(hwv, 1));
    geo.setAttribute('ice', new THREE.BufferAttribute(ice, 1));
    geo.setAttribute('surf', new THREE.BufferAttribute(surf, 4));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeVertexNormals();

    this.material = makeSnowMaterial(track, plain);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.receiveShadow = true;
  }

  height(x: number, z: number) {
    const fx = clamp((x - this.minX) / this.cell, 0, this.nx - 1.001);
    const fz = clamp((z - this.minZ) / this.cell, 0, this.nz - 1.001);
    const ix = fx | 0;
    const iz = fz | 0;
    const u = fx - ix;
    const v = fz - iz;
    const i = iz * this.nx + ix;
    const H = this.heights;
    const a = H[i] + (H[i + 1] - H[i]) * u;
    const b = H[i + this.nx] + (H[i + this.nx + 1] - H[i + this.nx]) * u;
    return a + (b - a) * v;
  }

  /** Distance beyond the edge of the racing surface (negative on the track), from the baked grid. */
  edgeAt(x: number, z: number) {
    const ix = clamp(Math.round((x - this.minX) / this.cell), 0, this.nx - 1);
    const iz = clamp(Math.round((z - this.minZ) / this.cell), 0, this.nz - 1);
    const i = iz * this.nx + ix;
    return this.dist[i] - this.halfWidths[i];
  }

  private sample(grid: Float32Array, x: number, z: number) {
    const ix = clamp(Math.round((x - this.minX) / this.cell), 0, this.nx - 1);
    const iz = clamp(Math.round((z - this.minZ) / this.cell), 0, this.nz - 1);
    return grid[iz * this.nx + ix];
  }

  /** 0..1: how far into the river this point is. */
  wetAt(x: number, z: number) {
    return this.sample(this.wet, x, z);
  }

  /** 0..1: how far onto the frozen lake this point is. */
  iceAt(x: number, z: number) {
    return this.sample(this.ice, x, z);
  }

  normal(x: number, z: number, out: THREE.Vector3) {
    const e = 1.2;
    const gx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
    const gz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
    return out.set(-gx, 1, -gz).normalize();
  }
}

/**
 * The ground: wind-rippled snow or grass, bare rock where it is steep, the
 * groomed racing surface with its corduroy, coloured edge lines and the
 * chequered start/finish lines. All of it is drawn in the shader, so it stays
 * crisp regardless of terrain resolution.
 */
function makeSnowMaterial(track: Track, plain: boolean) {
  const theme = track.def.theme;
  const line = (i: number) => new THREE.Vector4(track.px[i], track.pz[i], track.tx[i], track.tz[i]);
  const uniforms = {
    uSoft: { value: theme.meadow ? 2.2 : 0.4 },
    uMeadow: { value: theme.meadow ? (theme.autumn ? 2 : 1) : 0 },
    uRock: { value: new THREE.Color(theme.meadow ? 0x8d8474 : 0x707984) },
    uTrackColor: { value: new THREE.Color(theme.trackTint) },
    uEdgeL: { value: new THREE.Color(0x1d6fd1) },
    uEdgeR: { value: new THREE.Color(0xd8343a) },
    uLineA: { value: line(track.startIdx) },
    uLineB: { value: line(track.finishIdx) },
    uDetail: { value: detailTexture() },
    uSlope: { value: slopeTexture() },
    uRipple: { value: rippleTexture() },
  };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    if (plain) shader.fragmentShader = '#define PLAIN_GROUND\n' + shader.fragmentShader;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float lat;
        attribute float trackHW;
        attribute float ice;
        attribute float stony;
        attribute vec4 surf;
        varying float vIce;
        varying float vStony;
        varying vec4 vSurf;
        varying float vLat;
        varying float vHW;
        varying vec3 vGround;
        varying vec3 vGroundN;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vLat = lat;
        vHW = trackHW;
        vIce = ice;
        vStony = stony;
        vSurf = surf;
        vGround = position;
        vGroundN = normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vLat;
        varying vec3 vGround;
        varying vec3 vGroundN;
        varying float vHW;
        varying float vIce;
        varying float vStony;
        varying vec4 vSurf;
        uniform float uSoft;
        uniform float uMeadow;
        uniform vec3 uRock;
        uniform vec3 uTrackColor;
        uniform vec3 uEdgeL;
        uniform vec3 uEdgeR;
        uniform vec4 uLineA;
        uniform vec4 uLineB;
        uniform sampler2D uRipple;
        ${SURFACE_GLSL}
        #define vWXZ vGround.xz
        // Worked out with the colour, used again for the bumps, the shine and the glitter.
        float gIce;
        float gRock;
        float gTrack;
        /** How strongly the corduroy, the grain of the grass, and loose stones stand up here. */
        float gRib;
        float gNap;
        float gStones;
        float gLoose;
        float hash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          // Low graphics: no texture in the ground, just flat colour.
          #ifdef PLAIN_GROUND
            return 0.5;
          #endif
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float chequer(vec4 line, float onTrack) {
          vec2 rel = vWXZ - line.xy;
          float al = dot(rel, line.zw);
          float la = dot(rel, vec2(line.w, -line.z));
          if (abs(al) > 1.8 || abs(la) > vHW + 8.0) return -1.0;
          return onTrack > 0.5 ? mod(floor(al / 0.9) + floor(la / 0.9), 2.0) : -1.0;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float d = abs(vLat);
          vec3 wn = normalize(vGroundN);
          gRib = gNap = gStones = 0.0;
          #ifdef PLAIN_GROUND
            vec4 broad = vec4(0.5);
            vec4 close = vec4(0.5);
          #else
            vec4 broad = texture2D(uDetail, vWXZ * 0.017);
            vec4 close = texture2D(uDetail, vWXZ * 0.13);
          #endif
          // On a meadow the snow road has a ragged, melting edge.
          float rag = uSoft > 1.0 ? (sin(vWXZ.x * 0.7) * sin(vWXZ.y * 0.9) + (close.r - 0.5) * 2.4) * 0.9 : 0.0;
          float onTrack = 1.0 - smoothstep(vHW - 0.4 + rag, vHW + uSoft + rag, d);
          float iceAmt = smoothstep(0.35, 0.65, vIce);

          // Open ground: grass or snow.
          if (uMeadow > 0.5) {
            // Sward: fresh and dry patches, clover-dark hollows, and a fine nap of blades.
            vec3 grass = diffuseColor.rgb;
            vec3 dry = uMeadow > 1.5 ? vec3(0.42, 0.29, 0.1) : vec3(0.36, 0.42, 0.13);
            grass = mix(grass, dry, smoothstep(0.5, 0.78, broad.r) * 0.6);
            grass = mix(grass, grass * vec3(0.55, 0.72, 0.5), smoothstep(0.52, 0.75, broad.a) * 0.75);
            #ifndef PLAIN_GROUND
              float nap = texture2D(uDetail, vWXZ * 0.71).g;
              grass *= 0.72 + 0.34 * nap + 0.28 * close.r;
              gNap = 1.0;
            #endif
            diffuseColor.rgb = grass;
          } else {
            // Wind-packed crust between softer, brighter drifts.
            diffuseColor.rgb *= mix(vec3(0.9, 0.945, 1.0), vec3(1.0), smoothstep(0.3, 0.7, broad.r * 0.7 + close.r * 0.3));
          }

          // Bare rock, with snow or turf still lying on its ledges.
          vec4 stone = vec4(uRock * 0.8, 0.0);
          #ifdef PLAIN_GROUND
            gRock = vStony;
          #else
            if (vStony > 0.02) stone = stoneAt(vGround, wn, uRock);
            gRock = smoothstep(0.34, 0.56, vStony + (broad.g - 0.5) * 0.25 + (stone.a - 0.4) * 0.65);
            if (vStony <= 0.02) gRock = 0.0;
          #endif
          gRock *= 1.0 - onTrack;
          diffuseColor.rgb = mix(diffuseColor.rgb, stone.rgb, gRock);
          gNap *= 1.0 - gRock;

          // Lake ice: deep blue under white fractures and dustings of snow.
          vec3 iceCol = vec3(0.13, 0.38, 0.62) * (0.8 + 0.4 * broad.r);
          float veins = smoothstep(0.72, 0.98, broad.b) * 0.55 + smoothstep(0.8, 1.0, close.b) * 0.3;
          iceCol = mix(iceCol, vec3(0.72, 0.88, 0.97), veins);
          float dusting = smoothstep(0.55, 0.8, broad.a * 0.7 + close.r * 0.35);
          iceCol = mix(iceCol, vec3(0.88, 0.94, 0.99), dusting * 0.7);
          diffuseColor.rgb = mix(diffuseColor.rgb, iceCol, iceAmt);

          // The groomed road: corduroy left by the piste machine, scuffed in places.
          float rib = sin(vLat * 24.0);
          float ribFade = 1.0 - smoothstep(0.12, 0.6, fwidth(vLat * 24.0) / 3.14159);
          float worn = smoothstep(0.35, 0.65, broad.r * 0.6 + close.r * 0.4);
          vec3 groomed = uTrackColor * (0.97 + 0.03 * sin(vLat * 2.2)) * (0.955 + 0.06 * worn);
          groomed *= 1.0 + rib * 0.03 * ribFade * (1.0 - worn * 0.65);
          diffuseColor.rgb = mix(diffuseColor.rgb, groomed, onTrack * (1.0 - 0.8 * iceAmt));
          gRib = cos(vLat * 24.0) * 0.17 * ribFade * (1.0 - worn * 0.7) * onTrack * (1.0 - iceAmt);
          gNap *= 1.0 - onTrack;

          // Patches of other ground showing through the snow road.
          vec4 s = vSurf * onTrack;
          if (s.x + s.y + s.z + s.w > 0.001) {
            vec3 sheet = mix(vec3(0.13, 0.4, 0.66), iceCol, 0.5) * (0.9 + 0.2 * vnoise(vWXZ * 0.6));
            float grit = vnoise(vWXZ * 3.1) * 0.6 + hash2(floor(vWXZ * 6.0)) * 0.4;
            vec3 shale = mix(vec3(0.2, 0.19, 0.18), vec3(0.43, 0.4, 0.36), grit);
            float slab = vnoise(vWXZ * 0.45);
            float crack = smoothstep(0.55, 0.95, close.b);
            vec3 slabs = mix(vec3(0.36, 0.37, 0.4), vec3(0.52, 0.53, 0.55), slab * 0.5 + vnoise(vWXZ * 1.4) * 0.5) * (1.0 - 0.45 * crack) * (0.75 + 0.5 * close.r);
            // Matted winter grass: mostly covered, with snow lying in the hollows and dry straw mixed in.
            float tuft = smoothstep(0.3, 0.5, vnoise(vWXZ * 0.55) * 0.55 + vnoise(vWXZ * 2.3) * 0.3 + vnoise(vWXZ * 9.0) * 0.15);
            vec3 turf = mix(vec3(0.19, 0.3, 0.12), vec3(0.36, 0.45, 0.2), vnoise(vWXZ * 1.7));
            turf = mix(turf, vec3(0.55, 0.5, 0.3), smoothstep(0.55, 0.8, vnoise(vWXZ * 4.3 + 17.0)) * 0.7);
            turf *= 0.84 + 0.32 * vnoise(vWXZ * 11.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, sheet, s.x);
            diffuseColor.rgb = mix(diffuseColor.rgb, shale, s.y);
            diffuseColor.rgb = mix(diffuseColor.rgb, slabs, s.z);
            diffuseColor.rgb = mix(diffuseColor.rgb, turf, s.w * tuft);
            gStones = max(s.y, s.z);
            gRib *= 1.0 - max(max(s.x, s.y), max(s.z, s.w));
          }

          // Edge lines, sprayed on: solid in the middle, speckled where the paint thins out.
          float edge = smoothstep(vHW - 1.55, vHW - 1.25, d) * (1.0 - smoothstep(vHW - 0.6, vHW - 0.3, d));
          #ifndef PLAIN_GROUND
            edge = smoothstep(0.2, 0.62, edge - (1.0 - close.g) * 0.3 + (close.r - 0.5) * 0.25);
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb, vLat > 0.0 ? uEdgeL : uEdgeR, edge * 0.85);
          float ca = chequer(uLineA, onTrack);
          float cb = chequer(uLineB, onTrack);
          float c = max(ca, cb);
          if (c >= 0.0) diffuseColor.rgb = mix(vec3(0.05), vec3(0.97), c) * (0.9 + 0.15 * close.r);

          gTrack = onTrack;
          gIce = max(iceAmt * (1.0 - dusting * 0.8) * (1.0 - onTrack * 0.15), s.x);
          // Loose, sparkling snow: anywhere that is snow, and most of all off the road.
          gLoose = (1.0 - gRock) * (1.0 - iceAmt) * (1.0 - edge) * (1.0 - max(max(s.x, s.y), max(s.z, s.w))) * (uMeadow > 0.5 ? onTrack : 1.0);
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.16, gIce);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        #ifndef PLAIN_GROUND
        {
          // Drifts and ripples, tilting the surface in world space; flattened where the road has been groomed.
          vec2 slope = (texture2D(uRipple, vWXZ * 0.021).rg - 0.5) * 0.85 + (texture2D(uRipple, vWXZ * 0.12).rg - 0.5) * 0.7;
          slope *= mix(gLoose, gLoose * 0.22, gTrack) + gIce * 0.05;
          normal = normalize(normal + (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz);
          if (gRib != 0.0) {
            // Which way is across the road: the direction vLat grows in, straight from the triangle.
            vec3 px = dFdx(vGround);
            vec3 pz = dFdy(vGround);
            vec3 up = normalize(vGroundN);
            vec3 r1 = cross(pz, up);
            vec3 r2 = cross(up, px);
            float det = dot(px, r1);
            vec3 across = (dFdx(vLat) * r1 + dFdy(vLat) * r2) / (abs(det) < 1e-9 ? 1e-9 : det);
            normal = tilted(normal, across * gRib);
          }
          if (gRock > 0.01) normal = tilted(normal, stoneSlope(vGround, normalize(vGroundN)) * 2.4 * gRock);
          float grain = max(gNap * 1.3, gStones * 1.8);
          if (grain > 0.0) {
            vec2 g = texture2D(uSlope, vWXZ * 0.71).ba + texture2D(uSlope, vWXZ * 0.13).rg - 1.0;
            normal = tilted(normal, vec3(g.x, 0.0, g.y) * grain);
          }
        }
        #endif`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        #ifdef USE_ENVMAP
          // Only ice mirrors the sky; the hemisphere light already covers the rest.
          iblIrradiance = vec3(0.0);
          radiance *= gIce;
        #endif`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        #ifndef PLAIN_GROUND
        {
          // Glitter: single crystals that catch the sun from one angle and not the next. In shade there are none.
          float near = smoothstep(26.0, 4.0, vViewPosition.z) * gLoose;
          if (near > 0.0) {
            vec2 cell = vWXZ * 34.0;
            vec2 id = floor(cell);
            float pick = hash2(id);
            vec3 eye = normalize(vViewPosition);
            float flash = fract(pick * 57.0 + dot(eye, vec3(5.1, 9.7, 3.3)) * 2.2);
            float dotted = smoothstep(0.42, 0.1, length(fract(cell) - 0.5));
            reflectedLight.directSpecular += reflectedLight.directDiffuse * step(0.975, pick) * smoothstep(0.86, 1.0, flash) * dotted * near * 5.0;
          }
        }
        #endif`,
      );
  };
  return mat;
}
