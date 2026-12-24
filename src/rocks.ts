import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeNoise } from './noise';
import { mulberry32 } from './util';
import { detailTexture, rippleTexture, slopeTexture } from './textures';

/**
 * Shader pieces shared by the ground, the rocks and the mountains, so that a
 * cliff, a boulder and a peak all look like the same stone under the same snow.
 */
export const SURFACE_GLSL = `
  uniform sampler2D uDetail;
  uniform sampler2D uSlope;
  /** Stone seen at a point: colour in rgb, height (for bumps) in a. Projected from the three sides so it never smears. */
  vec4 stoneAt(vec3 p, vec3 n, vec3 tone) {
    vec3 w = abs(n);
    w = w * w * w;
    w /= w.x + w.y + w.z;
    vec4 a = texture2D(uDetail, p.zy * vec2(0.11, 0.16)) * w.x + texture2D(uDetail, p.xz * 0.12) * w.y + texture2D(uDetail, p.xy * vec2(0.11, 0.16)) * w.z;
    vec4 b = texture2D(uDetail, p.zy * 0.43 + 0.3) * w.x + texture2D(uDetail, p.xz * 0.43 + 0.3) * w.y + texture2D(uDetail, p.xy * 0.43 + 0.3) * w.z;
    // From afar the tiles would show as a grid: hand over to one drawn six times larger.
    float far = smoothstep(0.03, 0.22, length(fwidth(p)));
    if (far > 0.0) {
      vec4 wide = texture2D(uDetail, p.zy * vec2(0.017, 0.026) + 0.6) * w.x + texture2D(uDetail, p.xz * 0.019 + 0.6) * w.y + texture2D(uDetail, p.xy * vec2(0.017, 0.026) + 0.6) * w.z;
      a = mix(a, wide, far * 0.85);
      b = mix(b, vec4(0.5, 0.5, 0.25, 0.4), far * 0.8);
    }
    // Beds of darker and lighter stone, warped so they aren't ruled lines.
    float bed = sin(p.y * 1.7 + a.r * 5.0) * 0.5 + 0.5;
    float crack = max(a.b * a.b * 0.9, b.b * b.b * 0.35);
    float h = a.r * 0.6 + b.g * 0.25 + bed * 0.25 - crack * 0.5;
    vec3 c = tone * (0.62 + 0.42 * a.r + 0.3 * (b.g - 0.5) + 0.16 * bed) * (1.0 - 0.5 * crack);
    // Lichen and iron stain it here and there.
    c = mix(c, c * vec3(1.12, 1.0, 0.82), smoothstep(0.5, 0.75, b.a));
    return vec4(c, h);
  }
  /** Which way that stone leans, in world space, from slopes worked out in advance. */
  vec3 stoneSlope(vec3 p, vec3 n) {
    vec3 w = abs(n);
    w = w * w * w;
    w /= w.x + w.y + w.z;
    vec2 a = texture2D(uSlope, p.zy * vec2(0.11, 0.16)).rg + texture2D(uSlope, p.zy * 0.43 + 0.3).rg * 0.45 - 0.725;
    vec2 b = texture2D(uSlope, p.xz * 0.12).rg + texture2D(uSlope, p.xz * 0.43 + 0.3).rg * 0.45 - 0.725;
    vec2 c = texture2D(uSlope, p.xy * vec2(0.11, 0.16)).rg + texture2D(uSlope, p.xy * 0.43 + 0.3).rg * 0.45 - 0.725;
    float near = 1.0 - 0.75 * smoothstep(0.03, 0.22, length(fwidth(p)));
    return near * (vec3(0.0, a.y, a.x) * w.x + vec3(b.x, 0.0, b.y) * w.y + vec3(c.x, c.y, 0.0) * w.z);
  }
  /** Tilts a view-space normal against a world-space slope. */
  vec3 tilted(vec3 n, vec3 slope) {
    return normalize(n - (viewMatrix * vec4(slope, 0.0)).xyz);
  }`;

/**
 * A boulder about one unit across: a ball cut by a dozen random planes, so
 * it has the flat faces and worn edges of broken stone.
 */
export function makeRockGeometry(seed: number, detail = 7) {
  const rnd = mulberry32(seed * 97 + 5);
  const noise = makeNoise(seed);
  const cuts = Array.from({ length: 11 }, () => {
    const y = rnd() * 1.7 - 0.7;
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)));
    return { n: new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).normalize(), d: 0.62 + rnd() * 0.34 };
  });
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const p = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // Distance to the nearest cut in this direction, blended a little so edges are worn, not razor sharp.
    let sum = Math.exp(-24 * 1.12);
    for (const c of cuts) {
      const k = c.n.dot(v);
      if (k > 0.05) sum += Math.exp(-24 * Math.min(1.6, c.d / k));
    }
    let d = Math.min(1.15, -Math.log(sum) / 24);
    d *= 1 + 0.05 * noise.noise2(v.x * 2.4 + v.y * 1.9, v.z * 2.6 - v.y * 1.3) + 0.025 * noise.noise2(v.x * 7.1 - v.z * 5.3, v.y * 7.7);
    // Flatten the underside so it sits on the ground.
    p.setXYZ(i, v.x * d, Math.max(v.y * d, -0.5), v.z * d);
  }
  for (const name of ['uv', 'normal']) geo.deleteAttribute(name);
  const out = toCreasedNormals(geo, 0.42);
  geo.dispose();
  return out;
}

/** Stone with snow (or, on the meadows, a little moss) lying on whatever faces up, however the rock is turned. */
export function rockMaterial(tone: number, snowy: boolean, snowTint: number, plain = false, cap = snowy ? 1 : 0.6) {
  const mat = new THREE.MeshStandardMaterial({ color: tone, roughness: 0.92 });
  const uniforms = { uDetail: { value: detailTexture() }, uSlope: { value: slopeTexture() }, uCap: { value: new THREE.Color(snowy ? snowTint : 0x66803f) }, uCapAmt: { value: cap } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    if (plain) shader.fragmentShader = '#define PLAIN_GROUND\n' + shader.fragmentShader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStoneP;\nvarying vec3 vStoneN;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          mat4 toWorld = modelMatrix;
          #ifdef USE_INSTANCING
            toWorld = modelMatrix * instanceMatrix;
          #endif
          vStoneP = (toWorld * vec4(position, 1.0)).xyz;
          // Rocks are stretched more one way than another: dividing by the squared scale keeps the normal true.
          mat3 m3 = mat3(toWorld);
          vStoneN = m3 * (normal / vec3(dot(m3[0], m3[0]), dot(m3[1], m3[1]), dot(m3[2], m3[2])));
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vStoneP;\nvarying vec3 vStoneN;\nuniform vec3 uCap;\nuniform float uCapAmt;\n${SURFACE_GLSL}\nfloat stoneCap;`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 wn = normalize(vStoneN);
          #ifdef PLAIN_GROUND
            stoneCap = smoothstep(0.55, 0.7, wn.y) * uCapAmt;
          #else
            vec4 stone = stoneAt(vStoneP, wn, diffuseColor.rgb);
            diffuseColor.rgb = stone.rgb;
            stoneCap = smoothstep(0.5, 0.66, wn.y + (stone.a - 0.35) * 0.35) * uCapAmt;
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb, uCap, stoneCap);
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        #ifndef PLAIN_GROUND
          normal = tilted(normal, stoneSlope(vStoneP, normalize(vStoneN)) * 2.1 * (1.0 - stoneCap * 0.8));
        #endif`,
      );
  };
  return mat;
}

/** Open water: dark, reflecting the sky, with ripples running over it. */
export function waterMaterial(color: number, clock: { value: number }, env: { value: THREE.Texture | null }, plain: boolean) {
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.1, metalness: 0.25, transparent: true, opacity: 0.93, side: THREE.DoubleSide });
  // The reflections are photographed after the scenery is built, so pick them up on first draw.
  mat.onBeforeRender = () => {
    if (mat.envMap !== env.value) {
      mat.envMap = env.value;
      mat.needsUpdate = true;
    }
  };
  if (plain) return mat;
  const uniforms = { uRipple: { value: rippleTexture() }, uClock: clock };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vWater;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWater = (modelMatrix * vec4(position, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWater;\nuniform sampler2D uRipple;\nuniform float uClock;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 a = texture2D(uRipple, vWater * 0.09 + vec2(uClock * 0.05, uClock * 0.021)).rgb;
          vec3 b = texture2D(uRipple, vWater.yx * 0.17 - vec2(uClock * 0.03, uClock * 0.06)).rgb;
          vec2 slope = (a.xy + b.xy - 1.0) * 0.55 * smoothstep(160.0, 10.0, vViewPosition.z);
          normal = normalize((viewMatrix * vec4(slope.x, 1.0, slope.y, 0.0)).xyz);
          // Crests catch a little foam.
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.9, 0.95), smoothstep(1.36, 1.6, a.z + b.z) * 0.2);
        }`,
      );
  };
  return mat;
}
