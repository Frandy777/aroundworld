import * as THREE from 'three';
import { FULLSCREEN_VERTEX, renderTarget, SURFACE_GLSL, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import type { NightLights } from './night-lights';
import { SURFACE_UNIFORMS } from './toon';

const SOURCE_GLSL = /* glsl */`
  uniform highp sampler2D uLit, uOptical, uCore, uSurface;
  uniform int uSourceCount;
  uniform float uLamp;
  const float GLOW_KNEE = 0.52;
  float peakOf(vec3 c) { return max(c.r, max(c.g, c.b)); }
  vec3 stripCore(ivec2 pixel) {
    if (uSourceCount == 0) return vec3(0.);
    return texelFetch(uCore, pixel, 0).rgb;
  }
`;

const EXTRACT_GLSL = /* glsl */`
  ${SOURCE_GLSL}
  ${SURFACE_GLSL}
  uniform highp sampler2D uEmission;
  out vec4 result;

  vec4 emitter(ivec2 p) {
    vec3 optical = texelFetch(uOptical, p, 0).rgb;
    vec3 core = stripCore(p);
    // Glass coverage can only attenuate a strip. Skip the lit buffer for empty pixels.
    if (all(equal(optical + core, vec3(0.)))) return vec4(0.);
    float coverage = texelFetch(uLit, p, 0).a;
    vec3 strip = core * (1. - coverage);
    // Mark before separating the lamp contribution so windows also reach the near filter.
    float glow = step(GLOW_KNEE, peakOf(optical));
    // Only lamp surfaces and the light in front of ordinary glass or walls
    // feed the air halo. Window detail stays in the full-resolution filter.
    int id = surfaceKey(texelFetch(uSurface, p, 0)) & MAT_MASK;
    if (id != LAMP) optical = max(optical - texelFetch(uEmission, p, 0).rgb * (1. - coverage), 0.);
    vec3 light = optical * smoothstep(0.13, 0.94, peakOf(optical)) + strip * 0.32;
    // Limit a crossing of several bright strips before it spreads to other pixels.
    return vec4(light / (1. + 0.48 * max(0., peakOf(light) - 1.25)), glow);
  }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy) * 2, hi = textureSize(uOptical, 0) - 1;
    vec4 sum = emitter(p) + emitter(min(p + ivec2(1, 0), hi))
             + emitter(min(p + ivec2(0, 1), hi)) + emitter(min(p + 1, hi));
    result = sum * 0.25;
  }
`;

const BLUR_GLSL = /* glsl */`
  uniform highp sampler2D image;
  uniform vec2 stride, axis;
  out vec4 result;
  void main() {
    vec2 uv = gl_FragCoord.xy * stride;
    // Adjacent taps share a bilinear read. The weights sum to one per axis.
    vec2 a = axis * 1.236, b = axis * 3.061;
    vec4 c = texture(image, uv) * 0.352;
    c += (texture(image, uv+a) + texture(image, uv-a)) * 0.313;
    c += (texture(image, uv+b) + texture(image, uv-b)) * 0.011;
    result = c;
  }
`;

export const BLOOM_GLSL = /* glsl */`
  ${SOURCE_GLSL}
  uniform highp sampler2D uHalo[4];
  uniform vec4 uHaloWeights;
  uniform vec3 uGlowWeights;
  uniform bool uBloom, uWindowGlow;

  vec3 glowSource(ivec2 pixel, ivec2 limit) {
    vec3 source = texelFetch(uOptical, clamp(pixel, ivec2(0), limit), 0).rgb;
    float peak = peakOf(source), excess = max(0., peak - GLOW_KNEE);
    return source * (excess * excess / (peak * (excess + 0.24) + 1e-5));
  }
  vec3 windowGlow(ivec2 pixel, ivec2 limit) {
    const ivec2 offsets[4] = ivec2[4](ivec2(1,0), ivec2(0,1), ivec2(-1,0), ivec2(0,-1));
    vec3 glow = vec3(0.);
    for (int i = 0; i < 4; i++) {
      ivec2 o = offsets[i];
      glow += glowSource(pixel + o, limit) * uGlowWeights.x;
      glow += glowSource(pixel + o + ivec2(-o.y, o.x), limit) * uGlowWeights.y;
      glow += glowSource(pixel + o * 2, limit) * uGlowWeights.z;
    }
    return glow / (1. + 1.6 * peakOf(glow));
  }
  vec4 haloLayer(highp sampler2D layer, float scale) {
    // Each last texel covers a full footprint, including at odd viewport sizes.
    return textureLod(layer, gl_FragCoord.xy / (scale * vec2(textureSize(layer, 0))), 0.);
  }
  vec3 lampHalo(out bool nearEmitter) {
    // The positive first blur covers more than the two-pixel glow kernel.
    // A zero alpha safely skips all twelve full-resolution reads in empty areas.
    vec4 first = haloLayer(uHalo[0], 2.);
    nearEmitter = first.a > 0.;
    vec3 halo = first.rgb * uHaloWeights.x;
    if (uHaloWeights.y > 0.) halo += haloLayer(uHalo[1], 4.).rgb * uHaloWeights.y;
    if (uHaloWeights.z > 0.) halo += haloLayer(uHalo[2], 8.).rgb * uHaloWeights.z;
    if (uHaloWeights.w > 0.) halo += haloLayer(uHalo[3], 16.).rgb * uHaloWeights.w;
    // Keep isolated pin lights legible and let the faint tail fall into shadow.
    float peak = peakOf(halo);
    return halo * (0.54 * (peak + 0.0015) / ((peak + 0.005) * (1. + 4.2 * peak)));
  }
`;

// Radii are in world units. Very little energy should reach the longest tail.
const LOBES = [[0.075, 0.66], [0.17, 0.26], [0.38, 0.08]] as const;

function bloomTarget() {
  const target = renderTarget(1);
  target.texture.minFilter = target.texture.magFilter = THREE.LinearFilter;
  return target;
}

export function createBloom(
  g: GBuffer, lights: NightLights, lit: Lighting,
  camera: THREE.OrthographicCamera, quad: THREE.PlaneGeometry, unit: THREE.IUniform<number>,
) {
  const levels = Array.from({ length: 4 }, () => ({ field: bloomTarget(), scratch: bloomTarget() }));
  const sources = {
    uLit: { value: lit.color }, uOptical: { value: lit.optical }, uCore: { value: lights.core }, uSurface: { value: g.surface },
    uSourceCount: lights.count, uLamp: SURFACE_UNIFORMS.uLamp,
  };
  const extract = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: { ...sources, uEmission: { value: g.emission } },
    fragmentShader: EXTRACT_GLSL,
  }));
  const image = { value: levels[0].field.texture }, stride = new THREE.Vector2(), axis = new THREE.Vector2();
  const blur = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: { image, stride: { value: stride }, axis: { value: axis } },
    fragmentShader: BLUR_GLSL,
  }));
  extract.frustumCulled = blur.frustumCulled = false;
  const haloWeights = new THREE.Vector4(), glowWeights = new THREE.Vector3();
  const active = { value: false }, windowGlow = { value: true };
  let baseW = 1, baseH = 1;

  function updateWeights(maxLevel: number) {
    const sigma = THREE.MathUtils.clamp(0.029 / unit.value, 0.62, 1.65);
    const diagonal = Math.exp(-0.5 / (sigma * sigma));
    glowWeights.set(1, diagonal, diagonal ** 3).multiplyScalar(0.47 / (4 * (1 + diagonal + diagonal ** 3)));
    haloWeights.setScalar(0);
    // The first blur has a sigma of ~2.4 pixels. Split each lobe between
    // neighbouring levels so its radius stays continuous during a zoom.
    let lastLevel = 0;
    for (const [radius, weight] of LOBES) {
      const level = THREE.MathUtils.clamp(Math.log2(radius / (2.4 * unit.value)), 0, maxLevel);
      const lo = Math.floor(level), hi = Math.ceil(level), t = level - lo;
      haloWeights.setComponent(lo, haloWeights.getComponent(lo) + weight * (1 - t));
      haloWeights.setComponent(hi, haloWeights.getComponent(hi) + weight * t);
      lastLevel = Math.max(lastLevel, hi);
    }
    const overview = THREE.MathUtils.smoothstep(unit.value, 0.035, 0.11);
    glowWeights.multiplyScalar(1 - 0.50 * overview);
    haloWeights.multiplyScalar(1 - 0.65 * overview);
    return lastLevel;
  }

  function applySizes(enabled: boolean, maxLevel: number) {
    let w = baseW, h = baseH;
    levels.forEach(({ field, scratch }, i) => {
      w = Math.ceil(w / 2);
      h = Math.ceil(h / 2);
      if (enabled && i <= maxLevel) {
        field.setSize(w, h);
        scratch.setSize(w, h);
      } else {
        field.setSize(1, 1);
        scratch.setSize(1, 1);
      }
    });
  }

  return {
    enabled: true,
    maxLevel: levels.length - 1,
    windowGlow: true,
    targets: levels.flatMap(({ field, scratch }) => [field, scratch]),
    uniforms: {
      ...sources, uBloom: active, uWindowGlow: windowGlow, uGlowWeights: { value: glowWeights }, uHaloWeights: { value: haloWeights },
      uHalo: { value: levels.map(level => level.field.texture) },
    },
    compile(renderer: THREE.WebGLRenderer) {
      renderer.compile(extract, camera);
      renderer.compile(blur, camera);
    },
    syncTargets() {
      applySizes(this.enabled, this.maxLevel);
    },
    render(renderer: THREE.WebGLRenderer) {
      active.value = this.enabled && sources.uLamp.value > 0.12;
      windowGlow.value = this.windowGlow;
      if (!active.value) return;
      const lastLevel = updateWeights(this.maxLevel);
      let input = levels[0].field;
      renderer.setRenderTarget(input);
      renderer.render(extract, camera);
      for (let i = 0; i <= lastLevel; i++) {
        const { field, scratch } = levels[i];
        // Fuse each subsequent 2x reduction into the horizontal pass.
        const step = i === 0 ? 1 : 2;
        image.value = input.texture;
        stride.set(step / input.width, step / input.height);
        axis.set(stride.x, 0);
        renderer.setRenderTarget(scratch);
        renderer.render(blur, camera);
        image.value = scratch.texture;
        stride.set(1 / scratch.width, 1 / scratch.height);
        axis.set(0, stride.y);
        renderer.setRenderTarget(field);
        renderer.render(blur, camera);
        input = field;
      }
    },
    resize(w: number, h: number) {
      baseW = w;
      baseH = h;
      applySizes(this.enabled, this.maxLevel);
    },
    dispose() {
      for (const { field, scratch } of levels) {
        field.dispose();
        scratch.dispose();
      }
      extract.material.dispose();
      blur.material.dispose();
    },
  };
}
