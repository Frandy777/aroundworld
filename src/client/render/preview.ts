import * as THREE from 'three';
import { FULLSCREEN_VERTEX, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import { INDIRECT_GLSL } from './indirect';
import type { LocalVolume } from './local-volume';
import type { NightLights } from './night-lights';
import { OCCLUSION_GLSL, type Occlusion } from './occlusion';
import { POST_VIEWS, type Post } from './post';
import { REFLECTION_GLSL, type Reflection } from './reflection';
import { SHADOW_TILES } from './shadow-grid';
import { SHADOW_UNIFORMS } from './shadow-sampling';
import type { createShadows } from './shadows';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

// DEV only. Inspect the actual frame attachments, including cutouts, without redrawing geometry.
const channels = {
  albedo: 'surface.rgb',
  material: 'fract(float(key & MAT_MASK) * vec3(0.618, 0.354, 0.159))',
  normal: 'key == 0 ? vec3(0.) : 0.5 + 0.5 * surfaceNormal(key, geometry)',
  shadow: 'vec3(geometry.z)',
  shadowStart: 'heightMap(uShadowStart, uStartWindow)',
  shadowEnd: 'heightMap(uShadowEnd, uEndWindow)',
  shadowBounds: 'key == 0 ? vec3(0.) : bounds(pixel, geometry.z)',
  shadowMotion: 'key == 0 ? vec3(0.) : motion(pixel, surface.rgb, geometry.z)',
  ao: 'vec3(1. - occlusion.r)',
  contact: 'vec3(1. - occlusion.g)',
  grounding: 'vec3(1. - occlusion.b)',
  ambientVisibility: 'vec3(receiver.ambientVisibility)',
  directVisibility: 'vec3(receiver.directVisibility)',
  ambient: 'terms.ambient',
  irradiance: 'incoming',
  indirect: 'indirectDiffuse(receiver, materialOf(key), incoming)',
  diffuse: 'terms.diffuse',
  specular: 'terms.specular',
  fresnel: 'terms.fresnel',
  emission: 'texelFetch(uEmission, pixel, 0).rgb',
  fill: '(key & ROLE_MASK) != OCEAN && (key & FLAT) == 0 ? surface.rgb * geometry.w * uLamp : vec3(0.)',
  reflected: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb',
  core: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uCore, pixel, 0).rgb',
  mirror: 'uReflect ? textureLod(uMirrorMap, mirrorAt(v), 0.).rgb : vec3(0.)',
  reflection: '(key & ROLE_MASK) == OCEAN ? seaReflection(v, geometry.w, uUnit).rgb : vec3(0.)',
  coverage: 'vec3(texelFetch(uLit, pixel, 0).a)',
  optical: 'texelFetch(uOptical, pixel, 0).rgb',
  lit: 'texelFetch(uLit, pixel, 0).rgb',
};
export type BufferView = keyof typeof channels | keyof typeof POST_VIEWS;

export function createBufferPreview(
  g: GBuffer, lights: NightLights, lit: Lighting, shadows: ReturnType<typeof createShadows>,
  occlusion: Occlusion, volume: LocalVolume, reflection: Reflection, post: Post,
  tileBatches: { enabled: boolean },
) {
  const query = new URLSearchParams(location.search);
  const queryShadowSize = query.has('shadowSize')
    ? THREE.MathUtils.clamp(Number(query.get('shadowSize')) || 4096, 1024, 4096)
    : null;
  function applyOverrides() {
    if (query.has('tileBatches')) tileBatches.enabled = query.get('tileBatches') !== '0';
    if (query.has('bloom')) post.bloom.enabled = query.get('bloom') !== '0';
    if (query.has('reflection')) reflection.enabled = query.get('reflection') !== '0';
    if (query.has('localOcclusion')) volume.enabled = query.get('localOcclusion') !== '0';
    if (query.has('occlusion')) occlusion.enabled = query.get('occlusion') !== '0';
    if (query.has('indirect')) {
      const source = query.get('indirect');
      occlusion.indirect.enabled = source !== '0';
      if (source === 'surfaces' || source === 'environment' || source === 'emitters') occlusion.indirect.source = source;
    }
    if (shadows.debug && query.has('shadowCache')) shadows.debug.reference = query.get('shadowCache') === '0';
  }
  applyOverrides();
  const attachments = Object.keys(channels) as (keyof typeof channels)[];
  const postViews: Partial<Record<BufferView, number>> = POST_VIEWS;
  const views = [...attachments, ...Object.keys(postViews)] as BufferView[];
  const channel = { value: 0 };
  const pages = (slots: Int16Array) => new THREE.DataTexture(slots, SHADOW_TILES, SHADOW_TILES, THREE.RedIntegerFormat, THREE.ShortType);
  const start = pages(shadows.first.tiles.slots), end = pages(shadows.last.tiles.slots);
  // Attachment views share a program. Integer samplers need complete integer
  // textures even before the motion branch is selected for the first time.
  start.needsUpdate = end.needsUpdate = true;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: {
      channel, ...SURFACE_UNIFORMS, ...SHADOW_UNIFORMS, ...reflection.uniforms, ...occlusion.resolveUniforms, uSourceCount: lights.count,
      uStartWindow: { value: shadows.first.tiles.window }, uEndWindow: { value: shadows.last.tiles.window },
      uStartPages: { value: start }, uEndPages: { value: end },
      uDepth: { value: g.depth }, uWorldFromClip: { value: new THREE.Matrix4() },
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry }, uEmission: { value: g.emission },
      uReflected: { value: lights.reflected }, uCore: { value: lights.core },
      uLit: { value: lit.color }, uOptical: { value: lit.optical },
    },
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      ${OCCLUSION_GLSL}
      ${INDIRECT_GLSL}
      ${REFLECTION_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uReflected, uCore, uLit, uOptical;
      uniform highp sampler2D uDepth, uShadowStart, uShadowEnd;
      uniform highp isampler2D uStartPages, uEndPages;
      uniform mat4 uStartProjection, uEndProjection, uWorldFromClip;
      uniform vec4 uStartWindow, uEndWindow;
      uniform int channel, uSourceCount;
      in vec2 v;
      out vec4 result;

      float margin(vec2 uv, vec4 region) {
        vec2 edge = min(uv - region.xy, region.zw - uv);
        return min(edge.x, edge.y);
      }
      vec3 heightMap(highp sampler2D depths, vec4 region) {
        vec2 uv = v - 0.5 + (region.xy + region.zw) * 0.5;
        if (margin(uv, region) < 0.) return vec3(0.);
        float depth = texture(depths, fract(uv)).r;
        return depth >= 1. ? vec3(0.) : vec3(1. - depth);
      }

      vec4 worldAt(ivec2 pixel) {
        float z = texelFetch(uDepth, pixel, 0).r;
        return uWorldFromClip * vec4(vec3(v, z) * 2. - 1., 1.);
      }
      int slotAt(highp isampler2D pages, vec4 projected) {
        ivec2 size = textureSize(pages, 0);
        ivec2 tile = ivec2(floor((projected.xy * 0.5 + 0.5) * vec2(size)));
        return texelFetch(pages, tile & (size - 1), 0).r;
      }
      vec3 motion(ivec2 pixel, vec3 albedo, float visibility) {
        vec4 world = worldAt(pixel);
        int a = slotAt(uStartPages, uStartProjection * world);
        int b = slotAt(uEndPages, uEndProjection * world);
        vec3 tint = min(a, b) < 0 ? vec3(1., 0.19, 0.02) : max(a, b) > 0 ? vec3(0.01, 0.82, 0.55) : vec3(0.19, 0.25, 0.36);
        return tint * (0.18 + 0.82 * dot(albedo, vec3(0.333))) * mix(0.28, 1., visibility);
      }
      // Red marks receivers outside either projection, yellow the two-texel guard.
      vec3 bounds(ivec2 pixel, float visibility) {
        vec4 world = worldAt(pixel);
        vec3 a = (uStartProjection * world).xyz, b = (uEndProjection * world).xyz;
        float edge = min(margin(0.5 * a.xy + 0.5, uStartWindow), margin(0.5 * b.xy + 0.5, uEndWindow));
        if (edge <= 0. || abs(a.z) >= 1.) return vec3(1., 0., 0.);
        if (edge <= 2. / float(textureSize(uShadowStart, 0).x)) return vec3(1., 1., 0.);
        return vec3(0., 0.1 + 0.4 * visibility, 0.15);
      }
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 surface = texelFetch(uSurface, pixel, 0), geometry = texelFetch(uGeometry, pixel, 0);
        int key = surfaceKey(surface);
        Daylight terms = Daylight(vec3(0.), vec3(0.), vec3(0.), vec3(0.));
        vec3 incoming;
        vec3 occlusion = occlusionAt(pixel, incoming);
        Surface receiver = readSurface(surface, geometry);
        applyOcclusion(receiver, occlusion);
        if (key != 0 && (key & FLAT) == 0) terms = daylight(receiver, materialOf(key));
        vec3 value = vec3(0.);
        ${attachments.map((view, i) => `if (channel == ${i}) value = ${channels[view]};`).join('\n')}
        result = linearToOutputTexel(vec4(value, 1.));
      }`,
  }));
  quad.frustumCulled = false;
  return {
    views,
    shadows, occlusion, volume, reflection, tileBatches, bloom: post.bloom,
    shadowSize: queryShadowSize,
    applyOverrides,
    halfFloat: query.get('mrt') === 'half',
    targets: { gBuffer: g.target, occlusion: occlusion.target, lights: lights.target, lighting: lit.target, reflection: reflection.target },
    view: null as BufferView | null,
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      if (!this.view) return;
      const mode = postViews[this.view];
      if (mode) return post.render(renderer, mode);
      channel.value = views.indexOf(this.view);
      if (this.view === 'shadowMotion') {
        start.image.data = shadows.first.tiles.slots;
        end.image.data = shadows.last.tiles.slots;
        start.needsUpdate = end.needsUpdate = true;
      }
      quad.material.uniforms.uStartWindow.value = shadows.first.tiles.window;
      quad.material.uniforms.uEndWindow.value = shadows.last.tiles.window;
      quad.material.uniforms.uWorldFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      renderer.setRenderTarget(null);
      renderer.render(quad, camera);
    },
    dispose() {
      start.dispose();
      end.dispose();
      quad.material.dispose();
      quad.geometry.dispose();
    },
  };
}
