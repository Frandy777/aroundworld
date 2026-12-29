import * as THREE from 'three';
import { scene, lod } from './scene';
import { SURFACE_LAYER, WRITE_SURFACE_GLSL } from './gbuffer';
import { SURFACE_VERTEX } from './materials';
import { SHADOW_GLSL, SHADOW_UNIFORMS } from './shadow-sampling';
import { BOARD_K, currentLayout, DENSITY, SEA_Y, TOP, type BoardGeometry } from './layout';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { seaTime } from './reflection';
import { SEA_PALETTE, shore, SURF_GLSL, SURF_UNIFORMS, setDiskShore } from './shore';
import { WAKES, SPLASH, scenery, updateScenery } from './scenery';

const U = {
  ...SURF_UNIFORMS, uPal: { value: SEA_PALETTE }, uTexel: { value: 1 / DENSITY },
  uTime: seaTime, uWake: { value: WAKES }, uSplash: { value: SPLASH },
};
const mat = new THREE.ShaderMaterial({
  name: 'world_sea', glslVersion: THREE.GLSL3, defines: { WORLD_SEA: 1 },
  uniforms: { ...SHADOW_UNIFORMS, ...U },
  vertexShader: SURFACE_VERTEX,
  fragmentShader: /* glsl */`
    ${SHADOW_GLSL}
    ${WRITE_SURFACE_GLSL}
    in vec2 vWorldXZ;
    ${SURF_GLSL}
    uniform vec3 uPal[7], uSplash[2];
    struct Wake { vec2 stern, forward, bend; float halfWidth, reach, distance; };
    const int WAKE_COUNT = ${WAKES.length};
    uniform Wake uWake[WAKE_COUNT];
    uniform float uTexel, uTime;

    bool inWakeRange(vec2 delta, float reach) {
      return dot(delta, delta) <= 1.5 * reach * reach;
    }

    float surfFoam(Surf s, float coast, float wide, inout float shallowDistance) {
      float d = max(coast, 0.);
      // Fast incoming crest, then a slower and wider wash back out to sea.
      float retreat = max(s.age, 0.);
      float reach = max(-s.age, 0.) * 1.32 + retreat * (1.18 - 0.3 * retreat);
      float edge = d - reach - 0.09 * s.chop + 0.14 * s.grain;
      float ridge = 1. - smoothstep(0.045, 0.21 + 0.11 * retreat + 0.09 * wide, abs(edge));
      float life = smoothstep(-1.6, -0.62, s.age) * (1. - smoothstep(0., 1.85, s.age));
      float surge = life * (1. - smoothstep(0., 0.66, abs(edge)));
      shallowDistance += (0.3 - s.strength * (0.32 + 0.58 * surge) - 0.08 * s.chop) * (1. - smoothstep(1.2, 2.7, d));
      float crest = life * ridge * (0.24 + 0.76 * smoothstep(-1.1, 0.8, s.chop + s.grain));
      float froth = s.impact * (1. - smoothstep(0.12, 0.68, d - 0.1 * s.chop + 0.24 * s.grain));
      float foam = 0.42 * crest + froth * (0.26 + 0.38 * smoothstep(-0.42, 0.35, s.grain + 0.26 * s.chop));
      return min(0.48, foam * s.strength) * (1. - 0.4 * wide);
    }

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
      float wide = smoothstep(0.045, 0.11, length(dFdx(vWorldXZ)));
      float shallowDistance = abs(coast) + wave * 0.16;
      float clear = 1.;
      if (coast < 2.7) clear -= surfFoam(surfAt(vWorldXZ), coast, wide, shallowDistance);
      float shallow = step(shallowDistance, 2.2) + step(shallowDistance, 1.1) + step(shallowDistance, 0.55);
      // At board scale, narrow the waves' value range within each blue band.
      vec3 sea = mix(uPal[int(depth + shallow)], uPal[int(2. + shallow)], 0.42 * wide);

      // Anchor each glint in world space but keep its stroke horizontal as the board turns.
      float glint = 0.;
      if (wave > 0.45 && coast > 1.) {
        vec2 across = vec2(viewMatrix[0].x, viewMatrix[2].x), along = vec2(-across.y, across.x);
        vec2 ripple = vWorldXZ * 0.7;
        vec2 cell = floor(ripple);
        float seed = hash(cell);
        vec2 offset = fract(ripple) - 0.25 - 0.5 * vec2(seed, hash(cell + 8.));
        vec2 r = abs(vec2(dot(offset, across), dot(offset, along)));
        float sheen = sin(t * 1.35 + seed * 31.);
        if (sheen > 0.3 && r.x < 0.14 * sheen && r.y < min(tx * 0.5, 0.07))
          glint = (0.09 + 0.24 * step(0.92, sheen)) * (1. - 0.35 * wide);
      }

      // Most of the ocean misses every wake. Check just the sterns and radii
      // before entering the full loop, retaining the original order on overlaps.
      int firstWake = WAKE_COUNT;
      for (int i = 0; i < WAKE_COUNT; i++) {
        if (inWakeRange(vWorldXZ - uWake[i].stern, uWake[i].reach)) firstWake = min(firstWake, i);
      }
      float wash = 0., foam = 0.;
      for (int i = firstWake; i < WAKE_COUNT; i++) {
        Wake wake = uWake[i];
        vec2 delta = vWorldXZ - wake.stern;
        float back = -dot(delta, wake.forward);
        if (back <= 0. || back >= wake.reach || !inWakeRange(delta, wake.reach)) continue;
        // Interpolate the lateral offsets at the stern, midpoint and end of the trail.
        float age = back / wake.reach;
        float bend = age * (wake.bend.y + (1. - age) * (4. * wake.bend.x - 2. * wake.bend.y));
        float side = wake.forward.x * delta.y - wake.forward.y * delta.x - bend;
        float grain = hash(floor(vWorldXZ * 12.)) - 0.5;
        // Let crests lag behind the hull continuously, even between stepped sea frames.
        float tide = sin(dot(q, vec2(1.4, -1.1)) + t * 1.1);
        float chop = sin(5. * back + 3. * side - 4. * wake.distance + warp)
                   + 0.55 * sin(8. * side - 3. * back + 2. * wake.distance + tide);
        float width = wake.halfWidth + back * 0.22;
        float edge = abs(side + 0.07 * swell) - width - 0.09 * chop + 0.16 * grain;
        float fade = (1. - smoothstep(0., 1., age)) * (1. - 0.4 * wide);
        float crest = (1. - smoothstep(0.04, 0.17, abs(edge))) * smoothstep(-0.6, 0.65, chop + grain);
        float froth = (1. - smoothstep(-0.12, 0.12, edge)) * (1. - smoothstep(0., 0.58, age));
        wash = max(wash, fade * (1. - smoothstep(-0.18, 0.25, edge)) * (0.32 + 0.15 * chop));
        foam = max(foam, fade * (0.32 * crest + froth * (0.06 + 0.33 * smoothstep(0., 0.8, grain + 0.4 * chop))));
      }
      sea = mix(sea, uPal[5], wash);
      clear *= 1. - foam;
      float fw = max(0.1, tx * 0.8);
      for (int i = 0; i < 2; i++) {
        float k = uSplash[i].z;
        if (k >= 0. && k <= 1. && abs(length(vWorldXZ - uSplash[i].xy) - 0.25 - 1.6 * k) < fw) clear *= k;
      }
      // The horizontal ocean has an analytic normal. Its two coordinates carry the glint and wave band.
      sea = mix(FOAM, sea, clear);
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

export function configureWorld(layout: BoardGeometry) {
  globe.visible = !!layout.dais;
  if (layout.dais) {
    const [x, z] = layout.dais;
    globe.position.set(x, 0, z);
    setDiskShore(layout.dais, !!getGlb(GLOBE_GLB));
  }
}

export function hydrateWorld() {
  freeBaked(globe);
  globe.clear();
  ball = null;
  const { dais } = currentLayout();
  if (!dais) return;
  const asset = getGlb(GLOBE_GLB);
  setDiskShore(dais, !!asset);
  if (!asset) return;
  globe.add(instantiateGlb(asset));
  bake(globe);
  ball = globe.getObjectByName('ball') ?? null;
  initialYaw = ball?.rotation.y ?? 0;
}

export const initWorld = () => scene.add(sea, globe, scenery);

export function updateWorld(t: number, dt: number) {
  U.uTime.value = Math.floor(t * 4) / 4;
  U.uSurfTime.value = t * 0.65;
  updateScenery(t, dt);
  if (ball) {
    // Scrubbing or replacing the model must seek the spin and bob to the same pose.
    ball.rotation.y = initialYaw + t * 0.35;
    ball.position.y = FLOAT + Math.sin(t * 1.2) * 0.2;
  }
}
