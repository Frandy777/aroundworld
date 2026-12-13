import * as THREE from 'three';
import { scene, lod } from './scene';
import { SURFACE_LAYER, WRITE_SURFACE_GLSL } from './gbuffer';
import { SURFACE_VERTEX } from './materials';
import { SHADOW_GLSL, SHADOW_UNIFORMS } from './shadow-sampling';
import { BOARD_K, DENSITY, FOOT, POS, SEA_Y, SZ, TOP } from './layout';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { ISLETS, WAKES, SPLASH, scenery, updateScenery } from './scenery';

const SHORE = 100, GRID = 400, DAIS = 3.75, RANGE = 8;
const PALETTE = ['#1b3f8e', '#20469a', '#264ea6', '#2c57b2', '#3170c0', '#3a92d0', '#5ec2dc'].map((c) => new THREE.Color(c));

const dist = new Uint16Array(GRID * GRID);
const shore = new THREE.DataTexture(dist, GRID, GRID, THREE.RedFormat, THREE.HalfFloatType);
shore.minFilter = shore.magFilter = THREE.LinearFilter;
const touchingWater = POS.map(() => true);
const gridAt = (v: number) => Math.max(0, Math.min(GRID, Math.round((v + SHORE) * GRID / (2 * SHORE))));

function paintShore(x: number, z: number, radius: number) {
  const reach = radius + SZ / 2 + RANGE;
  const tiles = FOOT.filter(([cx, cz], i) => touchingWater[i] && Math.abs(cx - x) < reach && Math.abs(cz - z) < reach);
  const left = gridAt(x - radius), right = gridAt(x + radius), bottom = gridAt(z + radius);
  for (let j = gridAt(z - radius); j < bottom; j++) for (let i = left; i < right; i++) {
    const wx = ((i + 0.5) / GRID * 2 - 1) * SHORE, wz = ((j + 0.5) / GRID * 2 - 1) * SHORE;
    let d = Math.min(RANGE, Math.hypot(wx, wz) - DAIS);
    for (const [cx, cz, r] of ISLETS) d = Math.min(d, Math.hypot(wx - cx, wz - cz) - r);
    for (const [cx, cz, hx, hz] of tiles) {
      const dx = Math.abs(wx - cx) - hx, dz = Math.abs(wz - cz) - hz;
      if (dx < RANGE && dz < RANGE) d = Math.min(d, Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0));
    }
    dist[j * GRID + i] = THREE.DataUtils.toHalfFloat(Math.max(d, -2));
  }
  shore.needsUpdate = true;
}
paintShore(0, 0, SHORE);

const U = { uShore: { value: shore }, uPal: { value: PALETTE }, uTexel: { value: 1 / DENSITY }, uTime: { value: 0 }, uWake: { value: WAKES }, uSplash: { value: SPLASH } };
const mat = new THREE.ShaderMaterial({
  name: 'world_sea', glslVersion: THREE.GLSL3, defines: { WORLD_SEA: 1 },
  uniforms: { ...SHADOW_UNIFORMS, ...U },
  vertexShader: SURFACE_VERTEX,
  fragmentShader: /* glsl */`
    ${SHADOW_GLSL}
    ${WRITE_SURFACE_GLSL}
    in vec2 vWorldXZ;
    uniform sampler2D uShore;
    uniform vec3 uPal[7], uSplash[2];
    uniform vec4 uWake[${WAKES.length}];
    uniform float uTexel, uTime;
    float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
    void main() {
      float tx = uTexel;
      vec2 q = (floor(vWorldXZ / tx) + 0.5) * tx;
      float t = uTime;
      float coast = texture(uShore, vWorldXZ / ${2 * SHORE}. + 0.5).r;
      float swell = sin(dot(q, vec2(0.29, -0.22)) + t * 0.38);
      float warp = swell + 0.78 * sin(dot(q, vec2(0.19, 0.38)) - t * 0.21);
      float wave = sin(dot(q, vec2(0.52, 0.64)) + warp + t * 0.48)
                 + 0.44 * sin(dot(q, vec2(-0.16, 0.62)) + warp - t * 0.42)
                 + 0.24 * sin(dot(q, vec2(1.64, 1.85)) + t * 0.74);
      float depth = step(-0.92, wave) + step(0., wave) + step(1.04, wave);
      float d = abs(coast) + wave * 0.16;
      float shallow = step(d, 2.2) + step(d, 1.1) + step(d, 0.55);
      // At board scale, narrow the waves' value range within each blue band.
      float wide = smoothstep(0.045, 0.11, length(dFdx(vWorldXZ)));
      vec3 sea = mix(uPal[int(depth + shallow)], uPal[int(2. + shallow)], 0.42 * wide);

      // Anchor each glint in world space but keep its stroke horizontal as the board turns.
      vec2 across = vec2(viewMatrix[0].x, viewMatrix[2].x), along = vec2(-across.y, across.x);
      vec2 ripple = vWorldXZ * 0.7;
      vec2 cell = floor(ripple);
      float seed = hash(cell);
      vec2 offset = fract(ripple) - 0.25 - 0.5 * vec2(seed, hash(cell + 8.));
      vec2 r = abs(vec2(dot(offset, across), dot(offset, along)));
      float sheen = sin(t * 1.35 + seed * 31.);
      float glint = 0.;
      if (wave > 0.45 && coast > 1. && sheen > 0.3 && r.x < 0.14 * sheen && r.y < min(tx * 0.5, 0.07))
        glint = (0.09 + 0.24 * step(0.92, sheen)) * (1. - 0.35 * wide);

      float fw = max(0.1, tx * 0.8);
      vec3 foam = vec3(0.64, 0.87, 0.9);
      float tide = sin(dot(q, vec2(1.4, -1.1)) + t * 1.1);
      if (abs(coast - 0.49 - 0.21 * swell - 0.1 * tide) < fw && tide > -0.3) sea = mix(sea, foam, 0.55);
      if (abs(coast) < fw) sea = mix(sea, foam, 0.72);
      for (int i = 0; i < ${WAKES.length}; i++) {
        vec2 wr = vWorldXZ - uWake[i].xy, wf = uWake[i].zw;
        float wa = -dot(wr, wf), ws = abs(wf.x * wr.y - wf.y * wr.x);
        if (wa > 0. && wa < 5. && (abs(ws - 0.15 - 0.3 * wa) < fw || (wa < 1.2 && ws < 0.3))) sea = mix(sea, foam, 1. - wa / 5.);
      }
      for (int i = 0; i < 2; i++) {
        float k = uSplash[i].z;
        if (k >= 0. && k <= 1. && abs(length(vWorldXZ - uSplash[i].xy) - 0.25 - 1.6 * k) < fw) sea = mix(sea, foam, 1. - k);
      }
      // The horizontal ocean has an analytic normal. Its two coordinates carry the glint and wave band.
      float row = floor(dot(vWorldXZ, along) * 4.);
      float reflection = smoothstep(0.05, 0.7, coast) * (0.5 + 0.48 * sin(row * 2.4 + warp * 0.3 + t * 0.7));
      writeSurface(WATER | OCEAN, sea, vec2(glint, depth), sunVisibility(), reflection, vec3(0.));
    }`,
});
const sea = new THREE.Mesh(new THREE.PlaneGeometry(500, 500), mat);
mat.addEventListener('dispose', () => shore.dispose());
sea.layers.set(SURFACE_LAYER);
sea.receiveShadow = true;
sea.rotation.x = -Math.PI / 2;
sea.position.y = SEA_Y;
mat.onBeforeRender = () => (U.uTexel.value = 2 ** (2 - lod.n) / DENSITY);

const PLINTH_H = 0.25, BALL_GAP = 0.7;
// A bigger or higher ball hides Zurich and Berlin in the focus view (FOCUS_VIEW in stage.ts).
export const BALL = 1.5 * BOARD_K, FLOAT = TOP + PLINTH_H + BALL_GAP + BALL;
export const GLOBE_GLB = '/models/scenery/globe.glb';

const globe = new THREE.Group();
let ball: THREE.Object3D | null = null;
let initialYaw = 0;

export function hydrateWorld() {
  freeBaked(globe);
  globe.clear();
  ball = null;
  const asset = getGlb(GLOBE_GLB);
  if (!asset) return;
  globe.add(instantiateGlb(asset));
  bake(globe);
  ball = globe.getObjectByName('ball') ?? null;
  initialYaw = ball?.rotation.y ?? 0;
}

export const initWorld = () => scene.add(sea, globe, scenery);

export function updateWorld(t: number, dt: number) {
  POS.forEach(({ x, y, z }, i) => {
    // The lift eases back asymptotically. Treat a gap smaller than one texel as contact.
    const touching = y - TOP < 1 / DENSITY;
    if (touching === touchingWater[i]) return;
    touchingWater[i] = touching;
    paintShore(x, z, SZ / 2 + RANGE);
  });
  U.uTime.value = Math.floor(t * 4) / 4;
  updateScenery(t, dt);
  if (ball) {
    // Scrubbing or replacing the model must seek the spin and bob to the same pose.
    ball.rotation.y = initialYaw + t * 0.35;
    ball.position.y = FLOAT + Math.sin(t * 1.2) * 0.2;
  }
}
