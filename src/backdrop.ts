import * as THREE from 'three';
import type { Terrain } from './terrain';
import type { Theme, TrackDef } from './tracks';
import { makeNoise } from './noise';
import { SURFACE_GLSL } from './rocks';
import { detailTexture, slopeTexture } from './textures';
import { clamp, lerp, smoothstep } from './util';

/** The sky: a gradient with haze at the horizon, the sun and its glow, and clouds drifting over. */
export function skyMaterial(theme: Theme, clouds: boolean) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    defines: clouds && theme.fogFar > 500 ? { CLOUDS: 1 } : {},
    uniforms: {
      uTop: { value: new THREE.Color(theme.skyTop) },
      uHorizon: { value: new THREE.Color(theme.skyHorizon) },
      uSunDir: { value: new THREE.Vector3(...theme.sunDir).normalize() },
      uSun: { value: new THREE.Color(theme.sun) },
      uSunAmt: { value: theme.night ? 0.5 : theme.fogFar < 500 ? 0.0 : 1.0 },
      uDetail: { value: detailTexture() },
      uTime: { value: 0 },
      /** How lit up the clouds are: daylight, or barely there at night. */
      uCloud: { value: theme.night ? 0.12 : 1 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSun;
      uniform float uSunAmt;
      uniform sampler2D uDetail;
      uniform float uTime;
      uniform float uCloud;
      varying vec3 vDir;
      #ifdef CLOUDS
      float billow(vec2 p) {
        // Two sheets sliding over each other, so the clouds change shape as they go.
        float a = texture2D(uDetail, p * 0.055 + vec2(uTime * 0.0011, 0.0)).a;
        float b = texture2D(uDetail, p * 0.15 + vec2(uTime * 0.0019, uTime * 0.0006)).a;
        float c = texture2D(uDetail, p * 0.52 + vec2(uTime * 0.003, 0.0)).r;
        return a * 0.6 + b * 0.29 + c * 0.11;
      }
      #endif
      void main() {
        vec3 dir = normalize(vDir);
        float h = pow(clamp(dir.y, 0.0, 1.0), 0.55);
        vec3 col = mix(uHorizon, uTop, h);
        float s = max(dot(dir, uSunDir), 0.0);
        vec3 glow = uSun * (pow(s, 12.0) * 0.16 + pow(s, 3.0) * 0.05) * uSunAmt;
        float cover = 0.0;
        #ifdef CLOUDS
        if (dir.y > 0.015) {
          vec2 p = dir.xz / (dir.y + 0.16) * 3.1;
          float d = billow(p);
          cover = smoothstep(0.5, 0.69, d);
          // Thicker toward the sun means this side is in its own shade.
          float toward = billow(p + uSunDir.xz * 0.24);
          float shade = clamp(0.62 + (d - toward) * 3.2 + (0.62 - d) * 0.9, 0.0, 1.0);
          vec3 dark = mix(uTop, uHorizon, 0.72) * 0.86;
          vec3 bright = mix(vec3(1.0), uSun, 0.35) * 1.12;
          vec3 cloud = mix(dark, bright, shade) + uSun * pow(s, 8.0) * 0.35 * (1.0 - cover * 0.6) * uSunAmt;
          cloud *= mix(uHorizon * 1.6, vec3(1.0), smoothstep(0.0, 0.6, uCloud));
          cover *= smoothstep(0.015, 0.2, dir.y) * (uCloud < 0.5 ? 0.45 : 0.92);
          col = mix(col, cloud, cover);
        }
        #endif
        col += glow + uSun * pow(s, 900.0) * 4.0 * uSunAmt * (1.0 - cover * 0.85);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * The mountains beyond the map: one continuous range that takes over where
 * the course's own ground stops, climbs through foothills to ridged peaks,
 * and fades into the haze.
 */
export function makeMountains(terrain: Terrain, def: TrackDef, fine: boolean) {
  const theme = def.theme;
  const noise = makeNoise(def.seed + 501);
  const cx = terrain.minX + terrain.sizeX / 2;
  const cz = terrain.minZ + terrain.sizeZ / 2;
  const hx = terrain.sizeX / 2 - 6;
  const hz = terrain.sizeZ / 2 - 6;
  const around = fine ? 380 : 200;
  const deep = fine ? 44 : 24;
  const reach = 2100;
  const pos = new Float32Array((around + 1) * (deep + 1) * 3);
  /** Ridged noise: sharp crests with rounded valleys between them. */
  const ridged = (x: number, z: number) => {
    let sum = 0;
    let amp = 0.55;
    let f = 1;
    let carry = 1;
    for (let o = 0; o < 5; o++) {
      const r = 1 - Math.abs(noise.noise2(x * f + o * 13.7, z * f - o * 7.1));
      const v = r * r * carry;
      sum += v * amp;
      carry = clamp(v * 1.6, 0, 1);
      amp *= 0.5;
      f *= 2.1;
    }
    return sum;
  };
  for (let a = 0; a <= around; a++) {
    const ang = ((a % around) / around) * Math.PI * 2;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    // Where a ray from the middle of the map leaves it.
    const edge = Math.min(hx / Math.max(1e-6, Math.abs(dx)), hz / Math.max(1e-6, Math.abs(dz)));
    const edgeY = terrain.height(cx + dx * edge, cz + dz * edge) - 1.5;
    for (let r = 0; r <= deep; r++) {
      const t = r / deep;
      const out = Math.pow(t, 1.35) * reach;
      const x = cx + dx * (edge + out);
      const z = cz + dz * (edge + out);
      const climb = smoothstep(40, 1050, out) * (1 - 0.35 * smoothstep(1500, reach, out));
      const mass = 0.55 + 0.45 * noise.fbm(x * 0.0007 + 5, z * 0.0007 - 3, 2);
      const hills = noise.fbm(x * 0.006, z * 0.006, 3) * 26 * smoothstep(0, 160, out);
      const y = lerp(edgeY, edgeY * 0.4 + 20, smoothstep(0, 900, out)) + hills + climb * mass * (120 + 860 * ridged(x * 0.00125, z * 0.00125));
      pos.set([x, y, z], (a * (deep + 1) + r) * 3);
    }
  }
  const idx: number[] = [];
  for (let a = 0; a < around; a++) {
    for (let r = 0; r < deep; r++) {
      const i = a * (deep + 1) + r;
      const j = i + deep + 1;
      idx.push(i, j, i + 1, i + 1, j, j + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // The first and last columns are the same place: give them the same normal, so there is no seam.
  const n = geo.attributes.normal;
  for (let r = 0; r <= deep; r++) {
    const j = around * (deep + 1) + r;
    const v = new THREE.Vector3().fromBufferAttribute(n as THREE.BufferAttribute, r).add(new THREE.Vector3().fromBufferAttribute(n as THREE.BufferAttribute, j)).normalize();
    n.setXYZ(r, v.x, v.y, v.z);
    n.setXYZ(j, v.x, v.y, v.z);
  }

  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const uniforms = {
    uDetail: { value: detailTexture() },
    uSlope: { value: slopeTexture() },
    uLow: { value: new THREE.Color(theme.snowTint) },
    uPine: { value: new THREE.Color(theme.meadow ? (theme.autumn ? 0x5c5a34 : 0x35583a) : 0x4a6463) },
    uStone: { value: new THREE.Color(theme.meadow ? 0x7d7568 : 0x59626d) },
    uGreen: { value: theme.meadow ? 1 : 0 },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPeak;\nvarying vec3 vPeakN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPeak = position;\nvPeakN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPeak;\nvarying vec3 vPeakN;\nuniform vec3 uLow;\nuniform vec3 uPine;\nuniform vec3 uStone;\nuniform float uGreen;\n${SURFACE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 wn = normalize(vPeakN);
          vec4 big = texture2D(uDetail, vPeak.xz * 0.0021);
          vec4 mid = texture2D(uDetail, vPeak.xz * 0.011 + vPeak.y * 0.004);
          vec4 fineGrain = texture2D(uDetail, vPeak.xz * 0.037 + vPeak.y * 0.011);
          float rough = big.r * 0.42 + mid.r * 0.36 + fineGrain.r * 0.22;
          // Snow lies where it can: thin on steep faces, broken up by outcrops.
          float bare = smoothstep(0.045, -0.045, wn.y - 0.66 + (rough - 0.5) * 0.8);
          vec3 snow = mix(vec3(0.95, 0.97, 1.0), uLow, 1.0 - uGreen);
          float line = smoothstep(170.0, 330.0, vPeak.y + (rough - 0.5) * 260.0);
          vec3 ground = mix(uLow, snow, mix(1.0, line, uGreen));
          vec3 stone = uStone * (0.55 + 0.55 * mid.r + 0.2 * sin(vPeak.y * 0.09 + big.r * 9.0)) * (0.8 + 0.4 * fineGrain.g) * (1.0 - 0.4 * mid.b * mid.b);
          vec3 c = mix(ground, stone, bare);
          // Forest climbs the lower slopes in ragged tongues.
          float trees = smoothstep(0.42, 0.6, mid.a * 0.6 + big.a * 0.5) * (1.0 - smoothstep(90.0, 230.0, vPeak.y + (big.r - 0.5) * 160.0)) * smoothstep(0.45, 0.62, wn.y);
          c = mix(c, uPine * (0.7 + 0.6 * mid.g), trees * 0.82);
          diffuseColor.rgb = c;
        }`,
      )
      // Haze takes the colour out of the distance but never quite hides the peaks.
      .replace(
        '#include <fog_fragment>',
        `#ifdef USE_FOG
          float haze = smoothstep(fogNear, fogFar * 1.25, vFogDepth) * mix(0.8, 0.5, smoothstep(60.0, 620.0, vPeak.y));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, haze);
        #endif`,
      );
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}
