import * as THREE from 'three';
import { scene, lod } from './scene';
import { SURFACE_LAYER, WRITE_SURFACE_GLSL } from './gbuffer';
import { SURFACE_VERTEX } from './materials';
import { SHADOW_GLSL, SHADOW_UNIFORMS } from './shadow-sampling';
import { BOARD_K, DENSITY, SEA_Y, TOP } from './layout';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { seaTime, SWELL_GLSL } from './reflection';
import { SEA_PALETTE, shore, SHORE_GLSL, updateShore } from './shore';
import { WAKES, SPLASH, scenery, updateScenery } from './scenery';

const U = { uShore: { value: shore }, uPal: { value: SEA_PALETTE }, uTexel: { value: 1 / DENSITY }, uTime: seaTime, uWake: { value: WAKES }, uSplash: { value: SPLASH } };
const mat = new THREE.ShaderMaterial({
  name: 'world_sea', glslVersion: THREE.GLSL3, defines: { WORLD_SEA: 1 },
  uniforms: { ...SHADOW_UNIFORMS, ...U },
  vertexShader: SURFACE_VERTEX,
  fragmentShader: /* glsl */`
    ${SHADOW_GLSL}
    ${WRITE_SURFACE_GLSL}
    in vec2 vWorldXZ;
    ${SHORE_GLSL}
    ${SWELL_GLSL}
    uniform vec3 uPal[7], uSplash[2];
    uniform vec4 uWake[${WAKES.length}];
    uniform float uTexel, uTime;
    float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
    void main() {
      float tx = uTexel;
      vec2 q = (floor(vWorldXZ / tx) + 0.5) * tx;
      float t = uTime;
      float coast = shoreDistance(vWorldXZ);
      float swell = swellAt(q, t), warp = warpAt(q, t, swell);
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
      float clear = 1.;
      float tide = sin(dot(q, vec2(1.4, -1.1)) + t * 1.1);
      if (abs(coast - 0.49 - 0.21 * swell - 0.1 * tide) < fw && tide > -0.3) clear *= 0.45;
      if (abs(coast) < fw) clear *= 0.28;
      for (int i = 0; i < ${WAKES.length}; i++) {
        vec2 wr = vWorldXZ - uWake[i].xy, wf = uWake[i].zw;
        float wa = -dot(wr, wf), ws = abs(wf.x * wr.y - wf.y * wr.x);
        if (wa > 0. && wa < 5. && (abs(ws - 0.15 - 0.3 * wa) < fw || (wa < 1.2 && ws < 0.3))) clear *= wa / 5.;
      }
      for (int i = 0; i < 2; i++) {
        float k = uSplash[i].z;
        if (k >= 0. && k <= 1. && abs(length(vWorldXZ - uSplash[i].xy) - 0.25 - 1.6 * k) < fw) clear *= k;
      }
      // The horizontal ocean has an analytic normal. Its two coordinates carry the glint and wave band.
      sea = mix(vec3(0.64, 0.87, 0.9), sea, clear);
      float reflection = clear * smoothstep(0.015, 0.36, coast);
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
  updateShore();
  U.uTime.value = Math.floor(t * 4) / 4;
  updateScenery(t, dt);
  if (ball) {
    // Scrubbing or replacing the model must seek the spin and bob to the same pose.
    ball.rotation.y = initialYaw + t * 0.35;
    ball.position.y = FLOAT + Math.sin(t * 1.2) * 0.2;
  }
}
