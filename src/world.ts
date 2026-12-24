import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Track, GATE_HEIGHT, GRASS, ROCK, SHALE, ICE } from './track';
import { Terrain, RIVER_DEPTH, RIVER_WATER, CHASM_DEPTH } from './terrain';
import { ALL_SURFACES } from './tracks';
import type { TrackDef, Theme, SurfaceOptions } from './tracks';
import { mulberry32 } from './util';
import { makeTreeSpecies, Forest } from './forest';
import type { TreeSpecies } from './forest';
import { makeRockGeometry, rockMaterial, waterMaterial } from './rocks';
import { detailTexture } from './textures';
import { makeMountains, skyMaterial } from './backdrop';
import { kitMaterial } from './kit';
import { barrierFrame, featherFlag, gateFrame, logGeometry, pickupGeometry, vehicleGeometry } from './props';
import { Ambient } from './ambient';
import { QUALITY, QualityDef } from './quality';
import { SnowTrails } from './trails';
import { Hazards, bridgeAngle, bridgeRed, BRIDGE_RIDEABLE } from './hazards';
import type { Crossing } from './track';

export interface Collider {
  x: number;
  z: number;
  r: number;
}

const GRID = 8;

/** A car or truck on a highway crossing. */
export interface Vehicle {
  x: number;
  y: number;
  z: number;
  /** Unit direction of the road it drives along. */
  dx: number;
  dz: number;
  halfLength: number;
  height: number;
  mesh: THREE.Object3D;
  /** Road origin, lane offset along the track, speed (signed), and starting offset. */
  ox: number;
  oz: number;
  lane: number;
  speed: number;
  phase: number;
}

/** Something to ride through and collect. */
export interface Pickup {
  kind: 'boost' | 'shield' | 'snowball' | 'repair';
  x: number;
  y: number;
  z: number;
  mesh: THREE.Object3D;
  /** Seconds until it comes back after being taken; 0 while available. */
  respawn: number;
}

/** Half the length of highway that traffic runs along, either side of the track. */
const ROAD_HALF = 92;

/** Spatial hash of solid scenery (trees, rocks) for sled collisions. */
export class ColliderGrid {
  private cells = new Map<number, Collider[]>();

  private key(cx: number, cz: number) {
    return (cx + 4096) * 8192 + (cz + 4096);
  }

  add(c: Collider) {
    const k = this.key(Math.floor(c.x / GRID), Math.floor(c.z / GRID));
    const list = this.cells.get(k);
    if (list) list.push(c);
    else this.cells.set(k, [c]);
  }

  /** Calls fn for every collider in the 3x3 cells around a point. */
  near(x: number, z: number, fn: (c: Collider) => void) {
    const cx = Math.floor(x / GRID);
    const cz = Math.floor(z / GRID);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = this.cells.get(this.key(cx + dx, cz + dz));
        if (list) for (const c of list) fn(c);
      }
    }
  }
}

/** Pool of snow particles kicked up behind the sleds. */
export class SnowSpray {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private next = 0;
  private readonly count = 900;

  constructor() {
    this.pos = new Float32Array(this.count * 3).fill(-1e5);
    this.vel = new Float32Array(this.count * 3);
    this.life = new Float32Array(this.count);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.55,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      map: softDot(),
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.count;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.life[i] = 0.5 + Math.random() * 0.4;
  }

  update(dt: number) {
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        this.pos[k + 1] = -1e5;
        continue;
      }
      this.vel[k + 1] -= 9 * dt;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
  }
}

let dotTexture: THREE.Texture | undefined;
export function softDot() {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  dotTexture = new THREE.CanvasTexture(c);
  return dotTexture;
}

/** Everything that makes up one track's scene: course, terrain, scenery, sky and light. */
export class World {
  readonly scene = new THREE.Scene();
  readonly track: Track;
  readonly terrain: Terrain;
  readonly colliders = new ColliderGrid();
  readonly spray = new SnowSpray();
  readonly theme: Theme;
  private sun: THREE.DirectionalLight;
  private hemi!: THREE.HemisphereLight;
  private skyMat!: THREE.ShaderMaterial;
  private starMat?: THREE.PointsMaterial;
  /** 0 full daylight to 1 night, on tracks where the light fails during the race. */
  darkness = 0;
  private skyGroup = new THREE.Group();
  private snowMat?: THREE.ShaderMaterial;
  private auroraMat?: THREE.ShaderMaterial;
  private time = 0;
  readonly vehicles: Vehicle[] = [];
  private forest: Forest | null = null;
  /** The stone every rock, crag and tunnel is made of. */
  rockMat!: THREE.MeshStandardMaterial;
  /** Clock for the wind in the trees, the water and the clouds. */
  private wind = { value: 0 };
  readonly pickups: Pickup[] = [];
  /** Ploughs, rockfalls and rolling logs. */
  hazards!: Hazards;
  /** The race clock, as last set. Everything that moves on the course runs off it. */
  raceTime = 0;
  /** Each drawbridge: where it is, which way it runs, and how far its leaves are lifted right now. */
  private draws: { c: Crossing; x: number; z: number; tx: number; tz: number; hw: number; angle: number; a: THREE.Group; b: THREE.Group; lamps: THREE.MeshStandardMaterial }[] = [];
  /** Sled trails and the packed racing line. */
  readonly trails: SnowTrails;
  /** 0 clear to 1 thick: how heavy the weather is right now. */
  weather = 0;
  private snowSize = 70 * Math.min(window.devicePixelRatio, 2);
  get train() {
    return this.ambient.train;
  }
  /** Deer and anything else alive on the course. */
  get animals() {
    return this.ambient.animals;
  }
  private ambient!: Ambient;

  constructor(
    readonly def: TrackDef,
    readonly surfaces: SurfaceOptions = ALL_SURFACES,
    /** How much scenery to build. The course itself is the same at every level. */
    readonly quality: QualityDef = QUALITY.high,
  ) {
    const theme = (this.theme = def.theme);
    this.track = new Track(def, surfaces);
    this.terrain = new Terrain(this.track, this.quality.plainGround);
    for (let i = 0; i < this.track.n; i++) {
      // Lake ice and full-width ice patches both count as ice for the AI's cornering.
      const sheet = this.track.surface[i] === ICE && this.track.surfSide[i] === 0;
      this.track.ice[i] = sheet || this.terrain.iceAt(this.track.px[i], this.track.pz[i]) > 0.5 ? 1 : 0;
    }
    this.scene.add(this.terrain.mesh);
    if (def.lake || !this.quality.plainGround) this.reflective(this.terrain.material, 1);
    this.trails = new SnowTrails(this, this.quality.snowTracks);
    if (this.trails.mesh) this.scene.add(this.trails.mesh);
    this.scene.add(this.spray.points);

    this.scene.fog = new THREE.Fog(theme.fog, theme.fogNear, theme.fogFar);
    this.scene.background = new THREE.Color(theme.fog);

    const hemi = (this.hemi = new THREE.HemisphereLight(theme.ambientSky, theme.ambientGround, theme.ambientIntensity));
    this.scene.add(hemi);

    const sun = (this.sun = new THREE.DirectionalLight(theme.sun, theme.sunIntensity));
    sun.castShadow = this.quality.shadows;
    sun.shadow.mapSize.set(this.quality.shadowSize, this.quality.shadowSize);
    const sc = sun.shadow.camera;
    sc.left = -75;
    sc.right = 75;
    sc.top = 75;
    sc.bottom = -75;
    sc.near = 10;
    sc.far = 420;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.08;
    this.scene.add(sun, sun.target);

    this.buildSky();
    this.buildScenery();
    this.ambient = new Ambient(this, this.quality.extras);
    this.hazards = new Hazards(this);
  }

  private buildSky() {
    const theme = this.theme;
    const sky = new THREE.Mesh(new THREE.SphereGeometry(5000, 48, 24), skyMaterial(theme, this.quality.extras));
    this.skyMat = sky.material;
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.skyGroup.add(sky);

    if (theme.stars || theme.dusk) {
      const n = 1600;
      const p = new Float32Array(n * 3);
      const rnd = mulberry32(99);
      for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2;
        const y = 0.06 + rnd() * 0.94;
        const r = Math.sqrt(1 - y * y);
        p[i * 3] = Math.cos(a) * r * 4500;
        p[i * 3 + 1] = y * 4500;
        p[i * 3 + 2] = Math.sin(a) * r * 4500;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      const stars = new THREE.Points(
        g,
        new THREE.PointsMaterial({ color: 0xdcecff, size: 1.8, sizeAttenuation: false, fog: false, depthWrite: false, transparent: true, opacity: theme.dusk ? 0 : 1 }),
      );
      this.starMat = stars.material as THREE.PointsMaterial;
      stars.frustumCulled = false;
      this.skyGroup.add(stars);
    }

    if (theme.aurora) {
      this.auroraMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 } },
        vertexShader: `
          uniform float uTime;
          varying vec2 vUv;
          void main() {
            vUv = uv;
            vec3 p = position;
            p.z += sin(p.x * 0.0022 + uTime * 0.12) * 380.0 + sin(p.x * 0.006 + uTime * 0.2) * 90.0;
            p.y += sin(p.x * 0.004 + uTime * 0.17) * 70.0;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: `
          uniform float uTime;
          varying vec2 vUv;
          void main() {
            float curtain = 0.55 + 0.45 * sin(vUv.x * 90.0 + uTime * 0.5 + sin(vUv.x * 17.0 + uTime * 0.3) * 3.0);
            float a = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.2, 1.0, vUv.y)) * curtain;
            a *= smoothstep(0.0, 0.2, vUv.x) * (1.0 - smoothstep(0.8, 1.0, vUv.x));
            vec3 col = mix(vec3(0.15, 1.0, 0.55), vec3(0.1, 0.65, 0.95), vUv.y);
            gl_FragColor = vec4(col * a * 0.7, a);
          }`,
      });
      for (let i = 0; i < 3; i++) {
        const ribbon = new THREE.Mesh(new THREE.PlaneGeometry(5200, 900, 96, 1), this.auroraMat);
        ribbon.position.set(0, 1300 + i * 250, -3000 + i * 200);
        const pivot = new THREE.Group();
        pivot.rotation.y = -0.5 + i * 1.3;
        pivot.add(ribbon);
        ribbon.frustumCulled = false;
        this.skyGroup.add(pivot);
      }
    }
    this.scene.add(this.skyGroup);

    // Falling snow, wrapped into a box that follows the camera.
    const count = Math.round(theme.snowfall * this.quality.snow);
    if (count > 0) {
      const p = new Float32Array(count * 3);
      const seed = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        p[i * 3] = Math.random() * 90;
        p[i * 3 + 1] = Math.random() * 50;
        p[i * 3 + 2] = Math.random() * 90;
        seed[i] = Math.random();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
      this.snowMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uCam: { value: new THREE.Vector3() },
          uWind: { value: new THREE.Vector3(...theme.wind) },
          uSize: { value: 70 * Math.min(window.devicePixelRatio, 2) },
          uAlpha: { value: theme.night ? 0.6 : 0.85 },
        },
        vertexShader: `
          uniform float uTime;
          uniform vec3 uCam;
          uniform vec3 uWind;
          uniform float uSize;
          attribute float seed;
          void main() {
            vec3 box = vec3(90.0, 50.0, 90.0);
            vec3 p = position + uWind * uTime * (0.7 + 0.6 * seed);
            p.x += sin(uTime * 0.8 + seed * 40.0) * 0.7;
            p = mod(p - uCam + box * 0.5, box) - box * 0.5 + uCam;
            vec4 mv = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = uSize * (0.5 + 0.9 * seed) / max(-mv.z, 1.0);
          }`,
        fragmentShader: `
          uniform float uAlpha;
          void main() {
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.15, d) * uAlpha;
            gl_FragColor = vec4(1.0, 1.0, 1.0, a);
          }`,
      });
      const snow = new THREE.Points(g, this.snowMat);
      snow.frustumCulled = false;
      this.scene.add(snow);
    }
  }

  private buildScenery() {
    const { track, terrain, def, theme } = this;
    const rnd = mulberry32(def.seed * 7919);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const v = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    // Keep trees clear of the waterfalls so they can be seen.
    const falls = (def.waterfalls ?? []).map((w) => {
      const i = track.wrap(Math.round(w.at * track.n));
      const off = w.side * (track.hw[i] + w.gap);
      return [track.px[i] + track.lx[i] * off, track.pz[i] + track.lz[i] * off];
    });
    // ...and out from under bridges and off tunnel roofs.
    const built: number[] = [];
    for (const [a, b] of [...track.bridgeSpans, ...track.tunnelSpans]) for (let i = a; i <= b; i += 3) built.push(i);
    const nearFall = (x: number, z: number) =>
      falls.some(([fx, fz]) => Math.hypot(x - fx, z - fz) < 17) ||
      built.some((i) => Math.hypot(x - track.px[i], z - track.pz[i]) < track.hw[i] + 6);

    // --- Trees: several species, each instance its own size, lean and shade ---
    const detail = this.quality;
    const treeCount = Math.round(def.trees * detail.trees);
    const species = detail.simpleTrees ? makeSimpleTrees(!theme.meadow) : makeTreeSpecies(!!theme.meadow, def.seed, !!theme.autumn);
    const planted = species.map(() => [] as THREE.Matrix4[]);
    // Trees proper come first in the list; undergrowth (bushes, stumps, fallen logs) after.
    const firstLow = species.findIndex((sp) => sp.low);
    const tall = firstLow < 0 ? species.length : firstLow;
    const lean = new THREE.Euler();
    let placed = 0;
    let tries = 0;
    while (placed < treeCount && tries < treeCount * 40) {
      tries++;
      const x = terrain.minX + rnd() * terrain.sizeX;
      const z = terrain.minZ + rnd() * terrain.sizeZ;
      const d = terrain.edgeAt(x, z);
      if (d < 3.5 || terrain.wetAt(x, z) > 0.02 || terrain.iceAt(x, z) > 0.02 || this.onRoad(x, z) || nearFall(x, z)) continue;
      // Dense forest lining the course, thinning out up the slopes.
      const keep = d < 45 ? 0.9 : d < 118 ? 0.35 : 0.05;
      if (rnd() > keep) continue;
      terrain.normal(x, z, v);
      if (v.y < 0.78) continue;
      // Pick a species by its share of the forest.
      let pick = rnd();
      let kind = 0;
      while (kind < tall - 1 && pick > species[kind].share) pick -= species[kind++].share;
      const scale = 0.9 + rnd() * 1.15;
      // No tree grows dead straight.
      q.setFromEuler(lean.set((rnd() - 0.5) * 0.12, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.12));
      s.set(scale * (0.85 + rnd() * 0.3), scale * (0.85 + rnd() * 0.4), scale * (0.85 + rnd() * 0.3));
      v.set(x, terrain.height(x, z) - 0.2, z);
      planted[kind].push(new THREE.Matrix4().compose(v, q, s));
      placed++;
      if (d < 60) this.colliders.add({ x, z, r: 0.35 * scale });
    }
    // Undergrowth: thick along the edge of the course, thinning into the forest. Nothing to crash into.
    let low = 0;
    tries = 0;
    const lowWanted = firstLow < 0 ? 0 : Math.round(def.trees * 0.45 * detail.undergrowth);
    while (low < lowWanted && tries++ < lowWanted * 30) {
      const x = terrain.minX + rnd() * terrain.sizeX;
      const z = terrain.minZ + rnd() * terrain.sizeZ;
      const d = terrain.edgeAt(x, z);
      if (d < 2.2 || d > 70 || (d > 22 && rnd() < 0.7) || terrain.wetAt(x, z) > 0.02 || terrain.iceAt(x, z) > 0.02 || this.onRoad(x, z) || nearFall(x, z)) continue;
      terrain.normal(x, z, v);
      if (v.y < 0.8) continue;
      let pick = rnd();
      let kind = tall;
      while (kind < species.length - 1 && pick > species[kind].share) pick -= species[kind++].share;
      const scale = 0.7 + rnd() * 0.9;
      q.setFromEuler(lean.set(0, rnd() * Math.PI * 2, 0));
      s.set(scale, scale * (0.8 + rnd() * 0.4), scale);
      v.set(x, terrain.height(x, z) - 0.05, z);
      planted[kind].push(new THREE.Matrix4().compose(v, q, s));
      low++;
    }
    const forest = detail.simpleTrees ? null : new Forest(this.scene, this.wind, theme.meadow ? 0 : 1, theme.snowTint, detail.antialias);
    species.forEach((sp, k) => {
      const tints = planted[k].map(() => {
        // Lighter or darker, a touch warmer or cooler, but always a green: red and blue never exceed it.
        // Undergrowth keeps its own colours: a green cast would spoil snow and berries.
        const g = sp.low ? 1 : 0.84 + rnd() * 0.3;
        return sp.low ? new THREE.Color(1, 1, 1) : new THREE.Color(g * (0.9 + rnd() * 0.1), g, g * (0.88 + rnd() * 0.1));
      });
      if (forest) {
        forest.add(sp, planted[k], tints);
        return;
      }
      if (!planted[k].length) return;
      const trees = new THREE.InstancedMesh(sp.near, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), planted[k].length);
      planted[k].forEach((mat, j) => {
        trees.setMatrixAt(j, mat);
        trees.setColorAt(j, tints[j]);
      });
      trees.frustumCulled = false;
      this.scene.add(trees);
    });
    this.forest = forest;
    // --- Rocks ---
    const rockCount = Math.round(160 * detail.rocks);
    const rockGeos = [1, 2, 3, 4].map((k) => makeRockGeometry(def.seed * 10 + k, detail.plainGround ? 2 : detail.rocks < 1 ? 5 : 7));
    const rockMat = (this.rockMat = rockMaterial(theme.meadow ? 0x9a9080 : 0x7b838d, !theme.meadow, theme.snowTint, detail.plainGround));
    const rocks = new THREE.InstancedMesh(makeRockGeometry(def.seed * 10 + 9, detail.plainGround ? 1 : 4), rockMat, rockCount);
    placed = 0;
    tries = 0;
    while (placed < rockCount && tries < rockCount * 60) {
      tries++;
      const x = terrain.minX + rnd() * terrain.sizeX;
      const z = terrain.minZ + rnd() * terrain.sizeZ;
      const d = terrain.edgeAt(x, z);
      if (d < 6 || d > 108 || terrain.wetAt(x, z) > 0.02 || terrain.iceAt(x, z) > 0.02) continue;
      const scale = 0.8 + rnd() * 2.2;
      q.setFromEuler(new THREE.Euler(rnd() * 3, rnd() * 3, rnd() * 3));
      s.set(scale * (0.8 + rnd() * 0.6), scale * (0.5 + rnd() * 0.4), scale * (0.8 + rnd() * 0.6));
      v.set(x, terrain.height(x, z) + scale * 0.1, z);
      rocks.setMatrixAt(placed++, m.compose(v, q, s));
      this.colliders.add({ x, z, r: scale * 0.85 });
    }
    rocks.count = placed;
    rocks.castShadow = true;
    rocks.receiveShadow = true;
    rocks.frustumCulled = false;
    this.scene.add(rocks);

    // --- Marker poles along both edges ---
    const step = Math.max(1, Math.round(22 / track.ds));
    const poleCount = Math.ceil(track.n / step) * 2;
    const poleGeo = new THREE.LatheGeometry([[0.001, -0.3], [0.085, -0.3], [0.075, 1.2], [0.06, 2.12], [0.035, 2.2], [0.001, 2.21]].map(([r, y]) => new THREE.Vector2(r, y)), 8);
    const poles = new THREE.InstancedMesh(
      poleGeo,
      new THREE.MeshStandardMaterial({
        roughness: 0.5,
        emissive: 0xffffff,
        emissiveIntensity: theme.night ? 0.9 : 0.25,
      }),
      poleCount,
    );
    const blue = new THREE.Color(0x1d6fd1);
    const red = new THREE.Color(0xd8343a);
    // Emissive tint follows the instance colour so poles read in fog and at night.
    (poles.material as THREE.MeshStandardMaterial).onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance *= diffuseColor.rgb;`,
      );
    };
    placed = 0;
    q.identity();
    s.set(1, 1, 1);
    for (let i = 0; i < track.n; i += step) {
      if (track.walled[i]) continue;
      for (const side of [1, -1]) {
        const x = track.px[i] + track.lx[i] * side * (track.hw[i] + 0.4);
        const z = track.pz[i] + track.lz[i] * side * (track.hw[i] + 0.4);
        v.set(x, terrain.height(x, z), z);
        poles.setMatrixAt(placed, m.compose(v, q, s));
        poles.setColorAt(placed, side > 0 ? blue : red);
        placed++;
      }
    }
    poles.count = placed;
    poles.frustumCulled = false;
    poles.castShadow = true;
    this.scene.add(poles);
    // Reflective sleeves, two to a pole.
    const sleeve = mergeGeometries([1.55, 1.85].map((y) => new THREE.CylinderGeometry(0.082, 0.084, 0.16, 8).translate(0, y, 0)))!;
    const sleeves = new THREE.InstancedMesh(sleeve, new THREE.MeshStandardMaterial({ color: 0xf6fafc, roughness: 0.25, emissive: 0xffffff, emissiveIntensity: theme.night ? 0.7 : 0.15 }), Math.max(1, placed));
    for (let k = 0; k < placed; k++) {
      poles.getMatrixAt(k, m);
      sleeves.setMatrixAt(k, m);
    }
    sleeves.count = placed;
    sleeves.frustumCulled = false;
    this.scene.add(sleeves);

    // --- Rock outcrops beside the course ---
    const cragCount = Math.round((def.crags ?? 60) * detail.rocks);
    const perGeo = rockGeos.map(() => [] as THREE.Matrix4[]);
    tries = 0;
    let made = 0;
    while (made < cragCount && tries++ < cragCount * 60) {
      const cx = terrain.minX + rnd() * terrain.sizeX;
      const cz = terrain.minZ + rnd() * terrain.sizeZ;
      const d = terrain.edgeAt(cx, cz);
      // Most stand close enough to the course to loom over it.
      if (d < 5 || d > 95 || (d > 40 && rnd() < 0.6)) continue;
      // Each outcrop is a tight cluster: one big rock with smaller ones against it.
      const big = 3 + rnd() * 5.5;
      const parts = 2 + Math.floor(rnd() * 3);
      for (let k = 0; k < parts; k++) {
        const size = k === 0 ? big : big * (0.35 + rnd() * 0.35);
        const a = rnd() * Math.PI * 2;
        const x = cx + (k === 0 ? 0 : Math.cos(a) * big * 0.9);
        const z = cz + (k === 0 ? 0 : Math.sin(a) * big * 0.9);
        if (nearFall(x, z) || terrain.edgeAt(x, z) < size * 0.9 + 1.5 || terrain.wetAt(x, z) > 0.02 || terrain.iceAt(x, z) > 0.02 || this.onRoad(x, z)) continue;
        q.setFromAxisAngle(yAxis, rnd() * Math.PI * 2);
        // Some are squat boulders, some tall spires.
        s.set(size, size * (0.7 + rnd() * rnd() * 2.2), size * (0.75 + rnd() * 0.5));
        v.set(x, terrain.height(x, z) + s.y * 0.3, z);
        perGeo[Math.floor(rnd() * rockGeos.length)].push(new THREE.Matrix4().compose(v, q, s));
        if (terrain.edgeAt(x, z) < 50) this.colliders.add({ x, z, r: size * 0.8 });
      }
      made++;
    }
    rockGeos.forEach((geo, k) => {
      const mesh = new THREE.InstancedMesh(geo, rockMat, Math.max(1, perGeo[k].length));
      perGeo[k].forEach((mat, j) => mesh.setMatrixAt(j, mat));
      mesh.count = perGeo[k].length;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    });

    // --- Obstacles on the racing surface ---
    if (track.obstacles.length) {
      const stripes = stripeTexture();
      const barrierMat = new THREE.MeshStandardMaterial({
        map: stripes,
        roughness: 0.7,
        emissive: 0xffffff,
        emissiveMap: stripes,
        emissiveIntensity: theme.night ? 0.7 : 0.25,
      });
      const iceMat = this.reflective(new THREE.MeshStandardMaterial({ color: 0x5aa6dc, roughness: 0.12, metalness: 0.15, emissive: 0x0d3c63, emissiveIntensity: 0.5 }));
      const kitMat = kitMaterial();
      const barrierGeo = new THREE.BoxGeometry(2.42, 0.98, 0.36);
      const frameGeo = barrierFrame(!theme.meadow);
      const boulderGeo = makeRockGeometry(def.seed * 10 + 7, detail.plainGround ? 1 : 5);
      const logGeo = logGeometry(5.4, 0.46, true, !theme.meadow);
      const place = (mesh: THREE.Object3D) => {
        mesh.traverse((m) => {
          m.castShadow = true;
          m.receiveShadow = true;
        });
        this.scene.add(mesh);
      };
      for (const o of track.obstacles) {
        const y = terrain.height(o.x, o.z);
        if (o.kind === 'log') {
          // A fallen trunk lying across part of the course, with a few broken branch stubs.
          const log = new THREE.Mesh(logGeo, kitMat);
          const yaw = track.yawAt(o.idx) + o.angle;
          log.position.set(o.x, y + 0.42, o.z);
          // The trunk is built along X; turn it so it lies at o.angle to the direction of travel.
          log.rotation.y = yaw - Math.PI / 2;
          place(log);
          const ax = Math.sin(yaw);
          const az = Math.cos(yaw);
          for (const k of [-2.1, -0.7, 0.7, 2.1]) this.colliders.add({ x: o.x + ax * k, z: o.z + az * k, r: 0.75 });
          continue;
        }
        let mesh: THREE.Mesh;
        if (o.kind === 'barrier') {
          mesh = new THREE.Mesh(barrierGeo, barrierMat);
          mesh.add(new THREE.Mesh(frameGeo, kitMat));
          mesh.position.set(o.x, y + 0.55, o.z);
          mesh.rotation.y = track.yawAt(o.idx);
        } else if (o.kind === 'rock') {
          mesh = new THREE.Mesh(rockGeos[o.idx % rockGeos.length], rockMat);
          mesh.position.set(o.x, y + o.radius * 0.3, o.z);
          mesh.scale.set(o.radius, o.radius * 0.95, o.radius);
          mesh.rotation.y = o.idx * 1.7;
        } else {
          mesh = new THREE.Mesh(boulderGeo, iceMat);
          mesh.position.set(o.x, y + o.radius * 0.35, o.z);
          mesh.scale.set(o.radius, o.radius * 0.8, o.radius);
          mesh.rotation.y = o.idx;
        }
        place(mesh);
        this.colliders.add({ x: o.x, z: o.z, r: o.kind === 'rock' ? o.radius * 0.9 : o.radius });
      }
    }

    // --- Grass tufts and loose stones standing up out of the surface patches (ride straight through them) ---
    const tufts: THREE.Matrix4[] = [];
    const stones: THREE.Matrix4[] = [];
    for (let i = 0; i < track.n; i++) {
      const type = track.surface[i];
      if ((type !== GRASS && type !== ROCK && type !== SHALE) || track.surfFade[i] < 0.5) continue;
      const per = type === GRASS ? 16 : type === ROCK ? 2 : 1;
      for (let k = 0; k < per; k++) {
        const side = track.surfSide[i];
        const reach = track.hw[i] - 0.6;
        const lat = side === 0 ? (rnd() * 2 - 1) * reach : side * rnd() * reach;
        const x = track.px[i] + track.lx[i] * lat + track.tx[i] * (rnd() - 0.5) * track.ds;
        const z = track.pz[i] + track.lz[i] * lat + track.tz[i] * (rnd() - 0.5) * track.ds;
        q.setFromAxisAngle(yAxis, rnd() * Math.PI * 2);
        if (type === GRASS) {
          const size = 0.4 + rnd() * rnd() * 1.0;
          s.set(size, size * (0.7 + rnd() * 0.7), size);
          v.set(x, terrain.height(x, z) - 0.02, z);
          tufts.push(new THREE.Matrix4().compose(v, q, s));
        } else {
          const size = type === ROCK ? 0.16 + rnd() * 0.22 : 0.08 + rnd() * 0.1;
          s.set(size * (1 + rnd()), size * 0.6, size * (1 + rnd()));
          v.set(x, terrain.height(x, z) + size * 0.1, z);
          stones.push(new THREE.Matrix4().compose(v, q, s));
        }
      }
    }
    const tint = new THREE.Color();
    const litter = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], vary = false) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((mat4, j) => {
        mesh.setMatrixAt(j, mat4);
        // Each clump its own shade, from fresh green to winter-dry straw.
        if (vary) mesh.setColorAt(j, tint.setHSL(0.17 + rnd() * 0.13, 0.35 + rnd() * 0.3, 0.42 + rnd() * 0.16));
      });
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    };
    litter(makeGrassClump(def.seed), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }), tufts, true);
    litter(makeRockGeometry(def.seed * 10 + 8, detail.plainGround ? 1 : 3), rockMaterial(0x6b7078, !theme.meadow, theme.snowTint, detail.plainGround, 0.12), stones);

    // --- Waterfalls ---
    for (const w of def.waterfalls ?? []) {
      const i = track.wrap(Math.round(w.at * track.n));
      const off = w.side * (track.hw[i] + w.gap);
      const x = track.px[i] + track.lx[i] * off;
      const z = track.pz[i] + track.lz[i] * off;
      const downstream = w.facing === 'downstream';
      // Face along the track to feed a river, otherwise toward the course.
      const face = downstream ? track.yawAt(i) : Math.atan2(-w.side * track.lx[i], -w.side * track.lz[i]);
      const height = 15 + rnd() * 6;
      const fall = new THREE.Group();
      fall.position.set(x, terrain.height(x, z) - 0.8, z);
      fall.rotation.y = face;
      // A wall of rock, with a thin slab set back in the middle for the water to run down.
      for (let k = -2; k <= 2; k++) {
        const rock = new THREE.Mesh(rockGeos[(k + 2) % rockGeos.length], rockMat);
        const hgt = height * (k === 0 ? 0.84 : 0.6 + rnd() * 0.25);
        rock.scale.set((k === 0 ? 4.6 : 3.4) + rnd(), hgt, (k === 0 ? 1.4 : 3.2) + rnd());
        rock.position.set(k * 3.1 + Math.sign(k) * 1.5, hgt * 0.6, k === 0 ? -1.4 : -0.6 - Math.abs(k) * 0.5);
        const turn = rnd() * 6;
        rock.rotation.y = k === 0 ? 0 : turn;
        rock.castShadow = true;
        rock.receiveShadow = true;
        fall.add(rock);
      }
      const water = new THREE.Mesh(new THREE.PlaneGeometry(4.2, height * 1.02, 1, 12), this.fallMaterial());
      water.position.set(0, height * 0.5, 1.5);
      water.rotation.x = -0.06;
      fall.add(water);
      if (!downstream) {
        const pool = new THREE.Mesh(
          new THREE.CircleGeometry(5.5, 20).rotateX(-Math.PI / 2),
          this.water(),
        );
        pool.position.set(0, 1.0, 4.2);
        fall.add(pool);
      }
      // Spray hanging where the water lands.
      const mistPts: number[] = [];
      for (let k = 0; k < 26; k++) mistPts.push((rnd() - 0.5) * 6, 0.6 + rnd() * 3.2, 1 + rnd() * 3.5);
      const mistGeo = new THREE.BufferGeometry();
      mistGeo.setAttribute('position', new THREE.Float32BufferAttribute(mistPts, 3));
      const mist = new THREE.Points(
        mistGeo,
        new THREE.PointsMaterial({ color: 0xffffff, size: 3.4, map: softDot(), transparent: true, opacity: 0.28, depthWrite: false }),
      );
      fall.add(mist);
      this.scene.add(fall);
      this.colliders.add({ x, z, r: 6.5 });
    }

    // --- River water: a ribbon riding just below the banks ---
    const river = def.river;
    if (river) {
      const pts: number[] = [];
      const idxs: number[] = [];
      const half = river.width / 2 + 7;
      const a = Math.floor(river.from * track.n);
      const b = Math.min(track.n - 1, Math.ceil(river.to * track.n));
      for (let i = a; i <= b; i++) {
        const off = river.side * (track.hw[i] + river.gap);
        const y = track.py[i] - RIVER_DEPTH + RIVER_WATER;
        for (const e of [off - half, off + half]) {
          pts.push(track.px[i] + track.lx[i] * e, y, track.pz[i] + track.lz[i] * e);
        }
        if (i > a) {
          const k = (i - a) * 2;
          idxs.push(k - 2, k, k - 1, k - 1, k, k + 1);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      geo.setIndex(idxs);
      geo.computeVertexNormals();
      const water = new THREE.Mesh(
        geo,
        this.water(),
      );
      water.receiveShadow = true;
      this.scene.add(water);
    }

    this.buildStructures();
    this.buildCrossings();
    this.buildShortcutSigns();
    this.buildPickups();

    // --- Start / finish gates ---
    if (detail.extras) this.buildStartBoards();
    this.scene.add(this.makeGate(track.startIdx, track.closed ? 'START / FINISH' : 'START'));
    if (!track.closed) this.scene.add(this.makeGate(track.finishIdx, 'FINISH'));

    // --- Distant peaks ---
    if (theme.fogFar > 600) {
      this.scene.add(makeMountains(terrain, def, detail.trees === 1));
    }
  }

  private makeGate(idx: number, label: string) {
    const { track, terrain } = this;
    const hw = track.hw[idx];
    const gate = new THREE.Group();
    const span = hw * 2 + 4;
    const postMat = new THREE.MeshStandardMaterial({ color: 0x18344f, roughness: 0.6, metalness: 0.3 });
    gate.add(gateFrame(span, !this.theme.meadow, this.reflective(kitMaterial(), 0.6)));
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = '#0e2033';
    g.fillRect(0, 0, c.width, c.height);
    for (let x = 0; x < c.width; x += 24) {
      for (let y = 0; y < 2; y++) {
        g.fillStyle = (x / 24 + y) % 2 ? '#f3f8fc' : '#0b1622';
        g.fillRect(x, y * 12, 24, 12);
        g.fillRect(x, c.height - 24 + y * 12, 24, 12);
      }
    }
    g.fillStyle = '#f6a821';
    g.font = 'italic 900 44px "Segoe UI", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, c.width / 2, c.height / 2 + 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const faceMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35 });
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span - 1.1, span * 0.082, 0.7), [
      postMat,
      postMat,
      postMat,
      postMat,
      faceMat,
      faceMat,
    ]);
    beam.position.y = 7.35;
    beam.castShadow = true;
    gate.add(beam);

    gate.position.set(track.px[idx], terrain.height(track.px[idx], track.pz[idx]), track.pz[idx]);
    // Local +Z of the beam faces along the track, so racers read the banner head-on.
    gate.rotation.y = track.yawAt(idx) + Math.PI;
    return gate;
  }

  /** Sponsor boards and feather banners down both sides of the start straight, in front of the crowd. */
  private buildStartBoards() {
    const { track, terrain, theme } = this;
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 512;
    const g = c.getContext('2d')!;
    // Four boards, one to a row, all from the game's own palette.
    const boards: [string, string, string, string][] = [
      ['POWDER RUSH', '#12283d', '#f6a821', '#1ea7e1'],
      ['SNOWMOBILE RACING', '#f3f8fc', '#12283d', '#f6a821'],
      ['RIDE THE SNOW', '#1ea7e1', '#ffffff', '#12283d'],
      ['POWDER RUSH', '#f6a821', '#12283d', '#ffffff'],
    ];
    boards.forEach(([text, bg, fg, trim], i) => {
      const y = i * 128;
      g.fillStyle = bg;
      g.fillRect(0, y, 1024, 128);
      g.fillStyle = trim;
      for (const x of [0, 26, 950, 976]) {
        g.beginPath();
        g.moveTo(x + 22, y);
        g.lineTo(x + 38, y);
        g.lineTo(x + 16, y + 128);
        g.lineTo(x, y + 128);
        g.fill();
      }
      g.fillStyle = fg;
      g.font = 'italic 900 84px "Segoe UI", Arial, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, 512, y + 69, 820);
    });
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const pos: number[] = [];
    const uv: number[] = [];
    const flags = [0xf6a821, 0x1ea7e1, 0xd8343a].map((color) => ({ geo: featherFlag(color), at: [] as THREE.Matrix4[] }));
    // Whole boards, each spanning as many samples as make about six metres.
    const step = Math.max(1, Math.round(6 / track.ds));
    const spot = (i: number, side: number, off: number) => {
      const x = track.px[i] + track.lx[i] * side * (track.hw[i] + off);
      const z = track.pz[i] + track.lz[i] * side * (track.hw[i] + off);
      return new THREE.Vector3(x, terrain.height(x, z), z);
    };
    let n = 0;
    for (let k = -4 * step; k <= 7 * step; k += step) {
      // Leave a gap for the gate itself.
      if (Math.abs(k) * track.ds < 5) continue;
      const i = track.wrap(track.startIdx + k);
      const j = track.wrap(track.startIdx + k + step);
      if (track.walled[i] || track.walled[j]) continue;
      if (!track.closed && (track.startIdx + k < 0 || track.startIdx + k + step >= track.n)) continue;
      n++;
      for (const side of [1, -1]) {
        const a = spot(i, side, 1.9);
        const b = spot(j, side, 1.9);
        if (terrain.wetAt(a.x, a.z) > 0 || terrain.wetAt(b.x, b.z) > 0) continue;
        a.lerp(b, 0.02);
        const row = (n + (side > 0 ? 0 : 2)) % 4;
        const v1 = 1 - row / 4;
        const v0 = v1 - 0.25;
        // Read from the road: left to right is up the course on one side, and back down it on the other.
        const [l, r] = side > 0 ? [a, b] : [b, a];
        const lean = side * 0.12;
        const top = (p: THREE.Vector3) => [p.x + track.lx[i] * lean, p.y + 0.98, p.z + track.lz[i] * lean];
        const low = (p: THREE.Vector3) => [p.x, p.y + 0.06, p.z];
        for (const [p, u, v] of [[low(l), 0, v0], [low(r), 1, v0], [top(l), 0, v1], [low(r), 1, v0], [top(r), 1, v1], [top(l), 0, v1]] as const) {
          pos.push(...p);
          uv.push(u, v);
        }
        if (n % 2 === 0) {
          const f = spot(i, side, 2.4);
          flags[(n / 2 + (side > 0 ? 0 : 1)) % 3].at.push(new THREE.Matrix4().makeRotationY(track.yawAt(i)).setPosition(f));
        }
      }
    }
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: theme.night ? 0.45 : 0.08 }));
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    const cloth = kitMaterial();
    cloth.side = THREE.DoubleSide;
    for (const f of flags) {
      if (!f.at.length) continue;
      const inst = new THREE.InstancedMesh(f.geo, cloth, f.at.length);
      f.at.forEach((mat, k) => inst.setMatrixAt(k, mat));
      inst.castShadow = true;
      this.scene.add(inst);
    }
  }

  /**
   * Height of whatever a sled at track sample idx is riding on: the bridge
   * deck if it's on a bridge, otherwise the terrain.
   */
  ground(x: number, z: number, idx: number) {
    const t = this.track;
    for (const d of this.draws) {
      const rx = x - d.x;
      const rz = z - d.z;
      if (Math.abs(rx) + Math.abs(rz) > 60) continue;
      const along = rx * d.tx + rz * d.tz;
      const half = d.c.half;
      if (Math.abs(along) > half + 0.6 || Math.abs(rx * d.tz - rz * d.tx) > d.hw) continue;
      // Lifted past the point of riding, there is nothing here but the river.
      if (d.angle > BRIDGE_RIDEABLE) break;
      return d.c.y + Math.tan(d.angle) * Math.max(0, half - Math.abs(along));
    }
    if (t.bridge[idx]) {
      const rx = x - t.px[idx];
      const rz = z - t.pz[idx];
      if (Math.abs(rx * t.lx[idx] + rz * t.lz[idx]) < t.hw[idx] + 1.5) {
        const along = Math.max(-t.ds, Math.min(t.ds, rx * t.tx[idx] + rz * t.tz[idx]));
        return t.py[idx] + along * t.slope[idx];
      }
    }
    return this.terrain.height(x, z);
  }

  /** How far a drawbridge's leaves are lifted right now, in radians. */
  bridgeAngleOf(c: Crossing) {
    return bridgeAngle(c, this.raceTime);
  }

  groundNormal(x: number, z: number, idx: number, out: THREE.Vector3) {
    for (const d of this.draws) {
      const rx = x - d.x;
      const rz = z - d.z;
      if (Math.abs(rx) + Math.abs(rz) > 60) continue;
      const along = rx * d.tx + rz * d.tz;
      if (Math.abs(along) > d.c.half + 0.6 || Math.abs(rx * d.tz - rz * d.tx) > d.hw || d.angle > BRIDGE_RIDEABLE) continue;
      // A leaf slopes up toward the middle of the bridge.
      const slope = -Math.sign(along) * Math.tan(d.angle);
      return out.set(-d.tx * slope, 1, -d.tz * slope).normalize();
    }
    if (!this.track.bridge[idx]) return this.terrain.normal(x, z, out);
    const t = this.track;
    // The deck is flat across and tilted along its length.
    return out.set(-t.tx[idx] * t.slope[idx], 1, -t.tz[idx] * t.slope[idx]).normalize();
  }

  private fallMat?: THREE.ShaderMaterial;

  /** Falling water: streaks sliding down a white-blue sheet. One material, shared by every waterfall. */
  private fallMaterial() {
    this.fallMat ??= new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uDetail: { value: detailTexture() } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float uTime;
        uniform sampler2D uDetail;
        varying vec2 vUv;
        void main() {
          // Long threads of water, two layers falling at different speeds and gathering pace as they drop.
          float drop = 1.0 - vUv.y;
          float fall = drop * (0.75 + 0.25 * drop);
          float threads = texture2D(uDetail, vec2(vUv.x * 0.85, 0.16 * fall - uTime * 0.13)).r;
          float strands = texture2D(uDetail, vec2(vUv.x * 2.1 + 0.4, 0.3 * fall - uTime * 0.21)).g;
          float white = clamp(threads * 0.75 + strands * 0.55 + smoothstep(0.75, 1.0, drop) * 0.6 - 0.1, 0.0, 1.0);
          vec3 col = mix(vec3(0.42, 0.66, 0.82), vec3(1.0), white);
          float ragged = (threads - 0.5) * 0.12;
          float edge = smoothstep(0.02, 0.17, vUv.x + ragged) * smoothstep(0.02, 0.17, 1.0 - vUv.x + ragged);
          float lip = smoothstep(0.0, 0.07, drop + (strands - 0.5) * 0.05);
          gl_FragColor = vec4(col, edge * lip * (0.62 + 0.38 * white));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    return this.fallMat;
  }

  /** True on a highway's tarmac, where nothing should be planted. */
  private onRoad(x: number, z: number) {
    const track = this.track;
    for (const c of track.crossings) {
      if (c.kind !== 'highway') continue;
      const rx = x - track.px[c.idx];
      const rz = z - track.pz[c.idx];
      const along = rx * track.tx[c.idx] + rz * track.tz[c.idx];
      const across = rx * track.lx[c.idx] + rz * track.lz[c.idx];
      if (Math.abs(along) < c.half + 5 && Math.abs(across) < ROAD_HALF + 10) return true;
    }
    return false;
  }

  /** Boost canisters, shields and snowballs floating over the road, one every 230 m or so. */
  private buildPickups() {
    const { track, def } = this;
    const rnd = mulberry32(def.seed * 613 + 1);
    const mat = this.reflective(kitMaterial(), 0.6);
    const shapes = { boost: pickupGeometry('boost'), shield: pickupGeometry('shield'), snowball: pickupGeometry('snowball'), repair: pickupGeometry('repair') };
    const kinds: Pickup['kind'][] = ['boost', 'snowball', 'repair', 'shield', 'boost', 'snowball', 'repair'];
    const from = track.startS + 150;
    const to = (track.closed ? track.length : track.finishIdx * track.ds) - 60;
    let k = Math.floor(rnd() * kinds.length);
    for (let s = from + rnd() * 80; s < to; s += 200 + rnd() * 70) {
      const i = track.wrap(Math.round(s / track.ds));
      // Not in the middle of a jump or its landing, and not on a highway.
      if (track.respawn[i] !== i || track.asphalt[i]) continue;
      const lat = (rnd() * 2 - 1) * (track.hw[i] - 2) * 0.6;
      const x = track.px[i] + track.lx[i] * lat;
      const z = track.pz[i] + track.lz[i] * lat;
      const kind = kinds[k++ % kinds.length];
      const mesh = new THREE.Mesh(shapes[kind], mat);
      mesh.scale.setScalar(1.35);
      const y = this.ground(x, z, i) + 1.15;
      mesh.position.set(x, y, z);
      this.scene.add(mesh);
      this.pickups.push({ kind, x, y, z, mesh, respawn: 0 });
    }
  }

  /** Bridges where the course crosses over itself, and tunnels. */
  private buildStructures() {
    const { track, terrain, theme } = this;
    const steel = new THREE.MeshStandardMaterial({ color: 0x33404d, roughness: 0.6, metalness: 0.5, side: THREE.DoubleSide });
    const deckMat = new THREE.MeshStandardMaterial({ color: theme.trackTint, roughness: 0.9 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xd8343a, roughness: 0.6 });
    /** A strip of quads between two polylines. */
    const strip = (a: number[], b: number[], mat: THREE.Material) => {
      const idx: number[] = [];
      const n = a.length / 3;
      for (let k = 0; k < n - 1; k++) idx.push(k, n + k, k + 1, k + 1, n + k, n + k + 1);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b], 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    };
    /** Points along a span, offset sideways and vertically from the centerline. */
    const line = (a: number, b: number, side: number, dy: number) => {
      const out: number[] = [];
      for (let i = a; i <= b; i++) {
        out.push(track.px[i] + track.lx[i] * side * track.hw[i], track.py[i] + dy, track.pz[i] + track.lz[i] * side * track.hw[i]);
      }
      return out;
    };

    for (const [a, b] of track.bridgeSpans) {
      // Deck, underside, girders and guard rails.
      strip(line(a, b, 1, 0.02), line(a, b, -1, 0.02), deckMat);
      strip(line(a, b, -1, -1.3), line(a, b, 1, -1.3), steel);
      for (const side of [1, -1]) {
        strip(line(a, b, side, -1.3), line(a, b, side, 1.0), steel);
        strip(line(a, b, side * 1.02, 0.95), line(a, b, side * 1.02, 1.2), railMat);
      }
      // Piers down to the ground, except where the road below runs.
      const pierGeo = new THREE.CylinderGeometry(0.55, 0.7, 1, 8);
      for (let i = a; i <= b; i += 7) {
        for (const side of [1, -1]) {
          const x = track.px[i] + track.lx[i] * side * (track.hw[i] - 0.8);
          const z = track.pz[i] + track.lz[i] * side * (track.hw[i] - 0.8);
          if (terrain.edgeAt(x, z) < 2.5) continue;
          const base = terrain.height(x, z) - 1;
          const top = track.py[i] - 1.3;
          if (top - base < 1) continue;
          const pier = new THREE.Mesh(pierGeo, steel);
          pier.scale.y = top - base;
          pier.position.set(x, (top + base) / 2, z);
          pier.castShadow = true;
          this.scene.add(pier);
          this.colliders.add({ x, z, r: 0.9 });
        }
      }
    }

    const rockOut = this.rockMat;
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c2229, roughness: 0.9, side: THREE.BackSide });
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffc56b, emissiveIntensity: 3 });
    for (const [a, b] of track.tunnelSpans) {
      // A vaulted tube: rings of points from one wall, over the roof, to the other.
      const K = 10;
      const pos: number[] = [];
      const idx: number[] = [];
      for (let i = a; i <= b; i++) {
        const r = track.hw[i] + 0.9;
        for (let k = 0; k <= K; k++) {
          const ang = (k / K) * Math.PI;
          const side = Math.cos(ang) * r;
          pos.push(track.px[i] + track.lx[i] * side, track.py[i] - 0.5 + Math.sin(ang) * r * 0.82 + 0.5, track.pz[i] + track.lz[i] * side);
        }
        if (i > a) {
          const row = (i - a) * (K + 1);
          for (let k = 0; k < K; k++) {
            const p = row + k;
            const q = p - (K + 1);
            idx.push(q, p, q + 1, q + 1, p, p + 1);
          }
        }
        // A lamp on the roof every so often.
        if ((i - a) % 6 === 3) {
          const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.12, 0.3), lampMat);
          lamp.position.set(track.px[i], track.py[i] + r * 0.82 - 0.15, track.pz[i]);
          lamp.rotation.y = track.yawAt(i);
          this.scene.add(lamp);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const shell = new THREE.Mesh(geo, rockOut);
      shell.castShadow = true;
      // The same shell seen from inside is dark.
      this.scene.add(shell, new THREE.Mesh(geo, dark));
      // A heavy stone arch at each mouth.
      for (const i of [a, b]) {
        const r = track.hw[i] + 1.5;
        const arch = new THREE.Mesh(new THREE.TorusGeometry(r, 0.9, 6, 14, Math.PI), rockOut);
        arch.scale.y = 0.82;
        arch.position.set(track.px[i], track.py[i], track.pz[i]);
        arch.rotation.y = track.yawAt(i);
        arch.castShadow = true;
        this.scene.add(arch);
      }
    }
  }

  /** What riders have to jump: water, a pit, a fence, or a road with traffic on it. */
  private buildCrossings() {
    const { track, terrain, theme } = this;
    const stripes = stripeTexture();
    const signMat = new THREE.MeshStandardMaterial({
      map: stripes,
      emissive: 0xffffff,
      emissiveMap: stripes,
      emissiveIntensity: theme.night ? 0.8 : 0.3,
      roughness: 0.7,
    });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x2a3440, roughness: 0.7 });
    const rnd = mulberry32(track.def.seed * 17 + 3);

    for (const c of track.crossings) {
      const i = c.idx;
      const yaw = track.yawAt(i);
      // Local frame: +Z runs along the track, +X to its left, origin on the ground mid-crossing.
      const node = new THREE.Group();
      node.position.set(track.px[i], c.y, track.pz[i]);
      node.rotation.y = yaw;
      this.scene.add(node);

      // Warning boards either side of the ramp's lip.
      const lip = track.wrap(Math.round(c.lipS / track.ds));
      for (const side of [1, -1]) {
        const off = side * (track.hw[lip] + 1.4);
        const x = track.px[lip] + track.lx[lip] * off;
        const z = track.pz[lip] + track.lz[lip] * off;
        const y = terrain.height(x, z);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.4, 0.14), postMat);
        post.position.set(x, y + 1.7, z);
        const board = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.9, 0.1), signMat);
        board.position.set(x, y + 3.2, z);
        board.rotation.y = yaw;
        post.castShadow = board.castShadow = true;
        this.scene.add(post, board);
      }

      if (c.kind === 'river' || c.kind === 'drawbridge') {
        if (c.kind === 'drawbridge') this.buildDrawbridge(c, node);
        const water = new THREE.Mesh(
          new THREE.PlaneGeometry(190, c.half * 2 + 8).rotateX(-Math.PI / 2),
          this.water(),
        );
        water.position.y = -RIVER_DEPTH + RIVER_WATER;
        node.add(water);
      } else if (c.kind === 'chasm') {
        // A black floor, so the pit reads as bottomless.
        const floor = new THREE.Mesh(
          new THREE.PlaneGeometry(190, c.half * 2 + 6).rotateX(-Math.PI / 2),
          new THREE.MeshBasicMaterial({ color: 0x04070a, fog: false }),
        );
        floor.position.y = -CHASM_DEPTH + 1.5;
        node.add(floor);
      } else if (c.kind === 'gate') {
        const hw = track.hw[i];
        const wood = new THREE.MeshStandardMaterial({ color: 0x7a5636, roughness: 0.9 });
        const white = new THREE.MeshStandardMaterial({ color: 0xf3f6f8, roughness: 0.7 });
        const red = new THREE.MeshStandardMaterial({ color: 0xd8343a, roughness: 0.7 });
        const span = hw * 2 + 22;
        // Fence running off into the snow either side, and a painted gate across the course.
        for (const h of [0.55, 1.05, GATE_HEIGHT - 0.06]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(span, 0.12, 0.1), wood);
          rail.position.y = h;
          rail.castShadow = true;
          node.add(rail);
          const bar = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.16, 0.14), h === 1.05 ? red : white);
          bar.position.y = h;
          bar.castShadow = true;
          node.add(bar);
        }
        for (let x = -span / 2; x <= span / 2 + 0.01; x += span / 14) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, GATE_HEIGHT + 0.3, 0.2), Math.abs(x) < hw ? white : wood);
          post.position.set(x, (GATE_HEIGHT + 0.3) / 2, 0);
          post.castShadow = true;
          node.add(post);
        }
      } else {
        // Highway: tarmac with lane markings, a tunnel mouth at each end, and traffic.
        const rc = document.createElement('canvas');
        rc.width = 128;
        rc.height = 256;
        const g = rc.getContext('2d')!;
        g.fillStyle = '#2b2f34';
        g.fillRect(0, 0, 128, 256);
        g.fillStyle = '#e8e8e2';
        g.fillRect(0, 10, 128, 6);
        g.fillRect(0, 240, 128, 6);
        g.fillStyle = '#e9b93a';
        g.fillRect(16, 124, 72, 8);
        const tex = new THREE.CanvasTexture(rc);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.repeat.set(ROAD_HALF / 4, 1);
        tex.anisotropy = 8;
        const road = new THREE.Mesh(
          new THREE.PlaneGeometry(ROAD_HALF * 2, c.half * 2).rotateX(-Math.PI / 2),
          new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }),
        );
        road.position.y = 0.07;
        road.receiveShadow = true;
        node.add(road);
        const tunnelMat = new THREE.MeshStandardMaterial({ color: 0x1b2026, roughness: 0.9 });
        for (const side of [1, -1]) {
          const mouth = new THREE.Mesh(new THREE.BoxGeometry(10, 7, c.half * 2 + 3), tunnelMat);
          mouth.position.set(side * (ROAD_HALF + 3), 3.5, 0);
          node.add(mouth);
        }

        const traffic = this.reflective(kitMaterial(), 0.7);
        const colors = [0xc0392b, 0x2471a3, 0xe5e8ea, 0x1e8449, 0xd68910, 0x34495e];
        const count = 6;
        for (let k = 0; k < count; k++) {
          const lane = k % 2 ? 1 : -1;
          const truck = rnd() < 0.35;
          const length = truck ? 7.5 : 4.2;
          const height = truck ? 2.3 : 1.5;
          const mesh = new THREE.Mesh(vehicleGeometry(truck, colors[k % colors.length], length, height), traffic);
          mesh.castShadow = true;
          // Meshes are built facing +X; oncoming traffic is turned around.
          mesh.rotation.y = yaw + (lane > 0 ? 0 : Math.PI);
          this.scene.add(mesh);
          this.vehicles.push({
            x: 0,
            y: c.y,
            z: 0,
            dx: track.lx[i],
            dz: track.lz[i],
            halfLength: length / 2,
            height,
            mesh,
            ox: track.px[i],
            oz: track.pz[i],
            // Lane offset is along the track; lane 1 drives toward the track's left.
            lane: lane * c.half * 0.48,
            speed: lane * (13 + rnd() * 7),
            phase: (k / count) * ROAD_HALF * 2 + rnd() * 12,
          });
        }
      }
    }
    this.setRaceTime(0);
  }

  /** A bridge in two leaves that lift from the banks, with a tower at each corner and warning lamps. */
  private buildDrawbridge(c: Crossing, node: THREE.Group) {
    const track = this.track;
    const i = c.idx;
    const hw = track.hw[i];
    const deck = new THREE.MeshStandardMaterial({ color: 0x5b4a3a, roughness: 0.9 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x2d3945, roughness: 0.6, metalness: 0.5 });
    const rail = new THREE.MeshStandardMaterial({ color: 0xf6a821, roughness: 0.6 });
    const lamps = new THREE.MeshStandardMaterial({ color: 0x2fbf71, emissive: 0x2fbf71, emissiveIntensity: 2.5 });
    const leaf = (dir: 1 | -1) => {
      const hinge = new THREE.Group();
      hinge.position.set(0, 0, -dir * c.half);
      const slab = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.4, c.half), deck);
      slab.position.set(0, -0.2, (dir * c.half) / 2);
      slab.castShadow = slab.receiveShadow = true;
      hinge.add(slab);
      for (const side of [1, -1]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, c.half), rail);
        bar.position.set(side * (hw - 0.2), 0.9, (dir * c.half) / 2);
        const kerb = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.5, c.half), steel);
        kerb.position.set(side * (hw - 0.2), 0.25, (dir * c.half) / 2);
        hinge.add(bar, kerb);
      }
      node.add(hinge);
      return hinge;
    };
    const a = leaf(1);
    const b = leaf(-1);
    for (const z of [-c.half - 1.2, c.half + 1.2]) {
      for (const side of [1, -1]) {
        const tower = new THREE.Mesh(new THREE.BoxGeometry(1.1, 7.5, 1.1), steel);
        tower.position.set(side * (hw + 0.9), 2.2, z);
        tower.castShadow = true;
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 8), lamps);
        lamp.position.set(side * (hw + 0.9), 6.3, z);
        node.add(tower, lamp);
      }
    }
    this.draws.push({ c, x: track.px[i], z: track.pz[i], tx: track.tx[i], tz: track.tz[i], hw, angle: 0, a, b, lamps });
  }

  /** Signs at the mouth of each shortcut. */
  private buildShortcutSigns() {
    const { track, terrain } = this;
    if (!track.shortcuts.length) return;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = '#f6a821';
    g.fillRect(0, 0, 256, 96);
    g.fillStyle = '#12283d';
    g.font = '900 44px "Segoe UI", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('SHORTCUT', 128, 52);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: this.theme.night ? 0.9 : 0.3, roughness: 0.7, side: THREE.DoubleSide });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x2a3440, roughness: 0.7 });
    for (const sc of track.shortcuts) {
      // Far enough along that the shortcut has parted from the road.
      const k = Math.round(sc.n * 0.2);
      const tx = sc.x[k + 1] - sc.x[k - 1];
      const tz = sc.z[k + 1] - sc.z[k - 1];
      const tl = Math.hypot(tx, tz) || 1;
      for (const side of [1, -1]) {
        const x = sc.x[k] + (tz / tl) * side * (sc.hw + 1.2);
        const z = sc.z[k] - (tx / tl) * side * (sc.hw + 1.2);
        const y = terrain.height(x, z);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.6, 0.14), postMat);
        post.position.set(x, y + 1.8, z);
        const board = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.86, 0.08), face);
        board.position.set(x, y + 3.3, z);
        board.rotation.y = Math.atan2(tx, tz);
        post.castShadow = board.castShadow = true;
        this.scene.add(post, board);
      }
    }
  }

  /** Moves highway traffic to where it is at the given race time. */
  setRaceTime(t: number) {
    this.raceTime = t;
    this.hazards?.setTime(t);
    for (const d of this.draws) {
      d.angle = bridgeAngle(d.c, t);
      d.a.rotation.x = -d.angle;
      d.b.rotation.x = d.angle;
      const red = bridgeRed(d.c, t);
      d.lamps.color.setHex(red ? 0xe5484d : 0x2fbf71);
      // Red flashes; green is steady.
      d.lamps.emissive.setHex(red ? 0xe5484d : 0x2fbf71);
      d.lamps.emissiveIntensity = red ? (Math.sin(t * 12) > 0 ? 3.5 : 0.6) : 2.5;
    }
    const span = ROAD_HALF * 2;
    for (const v of this.vehicles) {
      const along = ((((v.phase + t * v.speed) % span) + span) % span) - ROAD_HALF;
      // Tangent of the track at this road = the direction lanes are offset in.
      const tx = -v.dz;
      const tz = v.dx;
      v.x = v.ox + v.dx * along + tx * v.lane;
      v.z = v.oz + v.dz * along + tz * v.lane;
      v.mesh.position.set(v.x, v.y + 0.08, v.z);
    }
  }

  /**
   * Sets how far the day has gone on a dusk track: 0 is the track's own
   * light, 1 is night. Sky, fog, sun and ambient light all slide toward a
   * night palette and the stars come out.
   */
  setDarkness(k: number) {
    if (!this.theme.dusk || Math.abs(k - this.darkness) < 0.004) return;
    this.darkness = k;
    const th = this.theme;
    const mix = (day: number, night: number, into: THREE.Color) => into.setHex(day).lerp(_night.setHex(night), k);
    const u = this.skyMat.uniforms;
    mix(th.skyTop, 0x030814, u.uTop.value);
    mix(th.skyHorizon, 0x10304c, u.uHorizon.value);
    u.uSunAmt.value = 1 - k * 0.8;
    u.uCloud.value = 1 - k * 0.88;
    const fog = this.scene.fog as THREE.Fog;
    mix(th.fog, 0x0c2439, fog.color);
    (this.scene.background as THREE.Color).copy(fog.color);
    mix(th.sun, 0xa9c8ff, this.sun.color);
    this.sun.intensity = th.sunIntensity * (1 - 0.62 * k);
    mix(th.ambientSky, 0x3f6fa8, this.hemi.color);
    mix(th.ambientGround, 0x1d3a55, this.hemi.groundColor);
    this.hemi.intensity = th.ambientIntensity * (1 - 0.4 * k);
    if (this.starMat) this.starMat.opacity = Math.max(0, k * 1.6 - 0.6);
  }

  private waterMat?: THREE.MeshStandardMaterial;

  /** The surface of every river and pool. */
  private water() {
    return (this.waterMat ??= waterMaterial(this.theme.meadow ? 0x1f6c94 : 0x1c4c6e, this.wind, this.envRef, this.quality.plainGround));
  }

  /** Has a material reflect the sky once the reflections have been photographed. */
  reflective<T extends THREE.MeshStandardMaterial>(mat: T, strength = 0.8): T {
    mat.envMapIntensity = strength;
    this.shiny.push(mat);
    return mat;
  }
  private shiny: THREE.MeshStandardMaterial[] = [];
  private envRef: { value: THREE.Texture | null } = { value: null };

  /** The sky and snow as seen in anything shiny. Null until built, and on low graphics. */
  get env() {
    return this.envRef.value;
  }
  private envTarget?: THREE.WebGLRenderTarget;

  /** Photographs the sky over a plain snowfield, for paint, glass and ice to reflect. */
  buildReflections(renderer: THREE.WebGLRenderer) {
    const room = new THREE.Scene();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), this.skyMat);
    const dim = this.theme.night ? 0.12 : 0.62;
    const ground = new THREE.Mesh(
      new THREE.SphereGeometry(40, 32, 8, 0, Math.PI * 2, Math.PI * 0.51, Math.PI * 0.49),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(this.theme.snowTint).multiplyScalar(dim), side: THREE.BackSide }),
    );
    // A dark band of forest along the horizon gives curved panels a line to bend.
    const trees = new THREE.Mesh(
      new THREE.CylinderGeometry(39, 39, 7, 40, 1, true),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(this.theme.meadow ? 0x33502f : 0x3c5260).multiplyScalar(this.theme.night ? 0.15 : 0.7), side: THREE.BackSide }),
    );
    trees.position.y = 1.5;
    room.add(sky, ground, trees);
    const maker = new THREE.PMREMGenerator(renderer);
    this.envTarget?.dispose();
    this.envTarget = maker.fromScene(room, 0.015, 0.1, 200);
    const env = (this.envRef.value = this.envTarget.texture);
    for (const m of this.shiny) {
      m.envMap = env;
      m.needsUpdate = true;
    }
    maker.dispose();
    for (const m of [sky, ground, trees]) m.geometry.dispose();
    ground.material.dispose();
    trees.material.dispose();
  }

  /** Per-frame upkeep: keep sky, snowfall and shadows centred on the action. */
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3) {
    this.time += dt;
    this.skyGroup.position.copy(camera.position);
    if (this.snowMat) {
      this.snowMat.uniforms.uTime.value = this.time;
      (this.snowMat.uniforms.uCam.value as THREE.Vector3).copy(camera.position);
    }
    if (this.auroraMat) this.auroraMat.uniforms.uTime.value = this.time;
    if (this.fallMat) this.fallMat.uniforms.uTime.value = this.time;
    const d = this.theme.sunDir;
    const l = Math.hypot(d[0], d[1], d[2]);
    this.sun.target.position.copy(focus);
    this.sun.position.set(focus.x + (d[0] / l) * 200, focus.y + (d[1] / l) * 200, focus.z + (d[2] / l) * 200);
    this.spray.update(dt);
    this.ambient.update(dt);
    this.wind.value = this.time;
    this.skyMat.uniforms.uTime.value = this.time;
    this.forest?.update(focus, camera.position);

    // Weather drifts: every few minutes the air thickens and the snow comes down harder, then clears again.
    const fog = this.scene.fog as THREE.Fog;
    if (this.theme.fogFar > 500) {
      const w = 0.5 + 0.5 * Math.sin(this.time * 0.035 + this.def.seed);
      const k = w * w;
      this.weather = k;
      fog.far = this.theme.fogFar * (1 - 0.5 * k);
      fog.near = this.theme.fogNear * (1 - 0.4 * k);
      if (this.snowMat) {
        this.snowMat.uniforms.uAlpha.value = (this.theme.night ? 0.6 : 0.85) * (0.55 + 0.75 * k);
        this.snowMat.uniforms.uSize.value = this.snowSize * (0.8 + 0.8 * k);
      }
    }
    for (const p of this.pickups) {
      p.mesh.visible = p.respawn <= 0;
      p.mesh.rotation.y += dt * 2.2;
      p.mesh.position.y = p.y + Math.sin(this.time * 2.4 + p.x) * 0.15;
    }
  }

  dispose() {
    this.envTarget?.dispose();
    this.forest?.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) return;
      for (const one of Array.isArray(mat) ? mat : [mat]) {
        const map = (one as THREE.MeshStandardMaterial).map;
        if (map && map !== dotTexture) map.dispose();
        one.dispose();
      }
    });
  }
}

/**
 * A clump of grass: a dozen thin blades fanning out from one point, each
 * bending over toward its tip. Vertex colours run dark at the root to pale
 * at the tip, and the instance colour tints the whole clump.
 */
function makeGrassClump(seed: number) {
  const rnd = mulberry32(seed * 31 + 9);
  const pos: number[] = [];
  const col: number[] = [];
  const blades = 12;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + rnd() * 0.5;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const h = 0.22 + rnd() * 0.3;
    const lean = 0.08 + rnd() * 0.28;
    const w = 0.022 + rnd() * 0.014;
    // Blade outline: two points at the root, two at the knee, one at the tip.
    const root = 0.03 + rnd() * 0.04;
    const pts = [
      [dx * root - dz * w, 0, dz * root + dx * w],
      [dx * root + dz * w, 0, dz * root - dx * w],
      [dx * (root + lean * 0.35) - dz * w * 0.75, h * 0.6, dz * (root + lean * 0.35) + dx * w * 0.75],
      [dx * (root + lean * 0.35) + dz * w * 0.75, h * 0.6, dz * (root + lean * 0.35) - dx * w * 0.75],
      [dx * (root + lean), h, dz * (root + lean)],
    ];
    for (const k of [0, 1, 2, 1, 3, 2, 2, 3, 4]) {
      pos.push(pts[k][0], pts[k][1], pts[k][2]);
      const up = pts[k][1] / h;
      col.push(0.45 + up * 0.55, 0.5 + up * 0.5, 0.4 + up * 0.45);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

const _night = new THREE.Color();

/** Amber and black hazard stripes. */
function stripeTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f6a821';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#14181d';
  for (let x = -64; x < 256; x += 64) {
    g.beginPath();
    g.moveTo(x, 64);
    g.lineTo(x + 32, 64);
    g.lineTo(x + 96, 0);
    g.lineTo(x + 64, 0);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * The low-detail forest: one kind of tree, a trunk under three stacked
 * cones, about a fifth of the triangles of a detailed conifer.
 */
function makeSimpleTrees(frosted: boolean): TreeSpecies[] {
  const parts: THREE.BufferGeometry[] = [];
  const paint = (g: THREE.BufferGeometry, fn: (y: number) => THREE.Color) => {
    const p = g.attributes.position;
    const c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) fn(p.getY(i)).toArray(c, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  };
  const bark = new THREE.Color(0x4a3628);
  const trunk = new THREE.CylinderGeometry(0.16, 0.22, 1.4, 5).translate(0, 0.7, 0);
  paint(trunk, () => bark);
  parts.push(trunk);
  const green = new THREE.Color(frosted ? 0x1f4a38 : 0x2c6a3c);
  const frost = new THREE.Color(0xe9f2f8);
  const tmp = new THREE.Color();
  for (const [r, h, y] of [[1.55, 2.3, 1.0], [1.2, 2.0, 2.3], [0.8, 1.8, 3.5]]) {
    const cone = new THREE.ConeGeometry(r, h, 7);
    paint(cone, (py) => tmp.copy(green).lerp(frost, frosted ? Math.pow((py + h / 2) / h, 1.6) * 0.75 : 0));
    cone.translate(0, y + h / 2, 0);
    parts.push(cone);
  }
  return [{ name: 'pine', near: mergeGeometries(parts)!.toNonIndexed(), share: 1 }];
}
