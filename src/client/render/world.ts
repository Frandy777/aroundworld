import * as THREE from 'three';
import { scene, lod, DENSITY, BOARD_K } from './scene';
import { createSurfaceMaterial, patchSurfaceShader, surfaceOf } from './materials';
import { sky } from './sky';
import { FOOT, TOP } from './layout';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { ISLETS, WAKES, SPLASH, scenery, updateScenery } from './scenery';

export const SEA_Y = -0.8;
const SHORE = 100, GRID = 400, DAIS = 3.75;
const PALETTE = ['#1b3f8e', '#20469a', '#264ea6', '#2c57b2', '#3170c0', '#3a92d0', '#5ec2dc'].map((c) => new THREE.Color(c));

const dist = new Uint16Array(GRID * GRID);
for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
  const x = ((i + 0.5) / GRID * 2 - 1) * SHORE, z = ((j + 0.5) / GRID * 2 - 1) * SHORE;
  let d = Math.min(8, Math.hypot(x, z) - DAIS);
  for (const [cx, cz, r] of ISLETS) d = Math.min(d, Math.hypot(x - cx, z - cz) - r);
  for (const [cx, cz, hx, hz] of FOOT) {
    const dx = Math.abs(x - cx) - hx, dz = Math.abs(z - cz) - hz;
    if (dx < 8 && dz < 8) d = Math.min(d, Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0));
  }
  dist[j * GRID + i] = THREE.DataUtils.toHalfFloat(Math.max(d, -2));
}
const shore = new THREE.DataTexture(dist, GRID, GRID, THREE.RedFormat, THREE.HalfFloatType);
shore.minFilter = shore.magFilter = THREE.LinearFilter;
shore.needsUpdate = true;

const U = { uShore: { value: shore }, uPal: { value: PALETTE }, uTexel: { value: 1 / DENSITY }, uTime: { value: 0 }, uWake: { value: WAKES }, uSplash: { value: SPLASH } };
const mat = createSurfaceMaterial({ version: 1, id: 'water' }, { color: 0x20469a, name: 'world_sea' });
// Keep the flat procedural ocean palette crisp while retaining subtle sky Fresnel and sun sheen.
const seaSurface = surfaceOf(mat);
if (seaSurface) {
  seaSurface.uniforms.uFresnelIntensity.value = 0.14;
  seaSurface.uniforms.uSpecIntensity.value = 0.22;
}
mat.onBeforeCompile = (sh) => {
  patchSurfaceShader.call(mat, sh);
  Object.assign(sh.uniforms, U);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vW;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.)).xz;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec2 vW; uniform sampler2D uShore; uniform vec3 uPal[7], uSplash[2]; uniform vec4 uWake[${WAKES.length}]; uniform float uTexel, uTime;
      float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      float tx = uTexel;
      vec2 c = floor(vW / tx), q = (c + 0.5) * tx;
      float chk = mod(c.x + c.y, 2.) - 0.5, t = uTime;
      float d0 = texture2D(uShore, q / ${2 * SHORE}. + 0.5).r, d = d0 + chk * 1.5 * tx;
      float warp = sin(q.x * 0.53 + t * 0.3) * 1.3 + sin(dot(q, vec2(0.31, 0.23)) - t * 0.2) * 0.9;
      float s = sin(q.y * 1.05 + warp + t * 0.6) + 0.4 * sin(dot(q, vec2(1.9, 1.3)) + t * 0.9) + 0.4 * sin(dot(q, vec2(0.09, 0.06)) + t * 0.05) + chk * 3. * tx;
      float depth = step(-0.6, s) + step(0., s) + step(0.6, s);
      float da = abs(d);
      float shallow = step(da, 1.2) + step(da, 0.75) + step(da, 0.38);
      vec3 sea = uPal[int(depth + shallow)];
      float run = max(1., floor(0.14 / tx + 0.5));
      if (depth > 2.5 && d0 > 0.5 && hash(vec2(floor((c.x + 9. * hash(vec2(c.y, 1.))) / run), c.y) + floor(t * 2.)) > 0.992) sea = vec3(0.62, 0.8, 1.);
      float ph = fract(t * 0.18 + 0.15 * sin(dot(q, vec2(0.21, 0.17))));
      if (abs(d0 - 0.15 - 0.6 * ph) < 0.5 * max(0.045, tx) && hash(c + 5.) > ph) sea = vec3(0.45, 0.75, 0.9);
      float fw = max(0.09, tx);
      if (abs(d0) < fw) sea = vec3(0.9, 0.97, 1.);
      for (int i = 0; i < ${WAKES.length}; i++) {
        vec2 wr = q - uWake[i].xy, wf = uWake[i].zw;
        float wa = -dot(wr, wf), ws = abs(wf.x * wr.y - wf.y * wr.x);
        if (wa > 0. && wa < 5. && (abs(ws - 0.15 - 0.3 * wa) < 0.5 * fw || (wa < 1.2 && ws < 0.3)) && hash(c + float(i)) > wa / 5.) sea = vec3(0.9, 0.97, 1.);
      }
      for (int i = 0; i < 2; i++) {
        float k = uSplash[i].z;
        if (k >= 0. && k <= 1. && abs(length(q - uSplash[i].xy) - 0.25 - 1.6 * k) < 0.5 * fw && hash(c + 7.) > k) sea = vec3(0.9, 0.97, 1.);
      }
      diffuseColor.rgb = sea;`);
};
mat.customProgramCacheKey = () => `${SHORE} ${WAKES.length} ${mat.onBeforeCompile}`;
const sea = new THREE.Mesh(new THREE.PlaneGeometry(500, 500), mat);
sea.rotation.x = -Math.PI / 2;
sea.position.y = SEA_Y;
mat.onBeforeRender = () => (U.uTexel.value = 2 ** (2 - lod.n) / DENSITY);
const DIM = new THREE.Color(0x0a1a5c);
const dim = new THREE.Mesh(sea.geometry, new THREE.ShadowMaterial({ color: DIM, opacity: 0.34, depthWrite: false }));
dim.rotation.x = sea.rotation.x;
dim.position.y = sea.position.y + 0.01;
dim.receiveShadow = true;

const PLINTH_H = 0.25, BALL_GAP = 0.7;
// A bigger or higher ball hides Zurich and Berlin in the focus view (FOCUS_VIEW in stage.ts).
export const BALL = 1.5 * BOARD_K, FLOAT = TOP + PLINTH_H + BALL_GAP + BALL;
export const GLOBE_GLB = '/models/scenery/globe.glb';

const globe = new THREE.Group();
let ball: THREE.Object3D | null = null;

export function hydrateWorld() {
  freeBaked(globe);
  globe.clear();
  ball = null;
  const asset = getGlb(GLOBE_GLB);
  if (!asset) return;
  globe.add(instantiateGlb(asset));
  bake(globe);
  ball = globe.getObjectByName('ball') ?? null;
}

export const initWorld = () => scene.add(sea, dim, globe, scenery);

export function updateWorld(t: number, dt: number) {
  U.uTime.value = Math.floor(t * 4) / 4;
  dim.material.opacity = 0.34 * sky.lightK; dim.material.color.copy(DIM).multiplyScalar(sky.skyK);
  updateScenery(t, dt);
  if (ball) {
    ball.rotation.y += dt * 0.35;
    ball.position.y = FLOAT + Math.sin(t * 1.2) * 0.2;
  }
}
