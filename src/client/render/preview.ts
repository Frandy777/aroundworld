import * as THREE from 'three';
import { FULLSCREEN_VERTEX, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import type { NightLights } from './night-lights';
import { SHADOW_UNIFORMS } from './shadow-sampling';
import type { createShadows } from './shadows';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

// DEV only. Inspect the actual frame attachments, including cutouts, without redrawing geometry.
const channels = {
  albedo: 'surface.rgb',
  material: 'fract(float(key & MAT_MASK) * vec3(0.618, 0.354, 0.159))',
  normal: 'key == 0 ? vec3(0.) : 0.5 + 0.5 * surfaceNormal(key, geometry)',
  shadow: 'vec3(geometry.z)',
  shadowStart: 'heightMap(uShadowStart)',
  shadowEnd: 'heightMap(uShadowEnd)',
  shadowBounds: 'key == 0 ? vec3(0.) : bounds(pixel, geometry.z)',
  ambient: 'terms.ambient',
  diffuse: 'terms.diffuse',
  specular: 'terms.specular',
  fresnel: 'terms.fresnel',
  emission: 'texelFetch(uEmission, pixel, 0).rgb',
  fill: '(key & (OCEAN | FLAT)) == 0 ? surface.rgb * geometry.w * uLamp : vec3(0.)',
  reflected: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb',
  core: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uCore, pixel, 0).rgb',
  coverage: 'vec3(texelFetch(uLit, pixel, 0).a)',
  optical: 'texelFetch(uOptical, pixel, 0).rgb',
  lit: 'texelFetch(uLit, pixel, 0).rgb',
};
export type BufferView = keyof typeof channels;

export function createBufferPreview(g: GBuffer, lights: NightLights, lit: Lighting, shadows: ReturnType<typeof createShadows>) {
  const query = new URLSearchParams(location.search);
  const views = Object.keys(channels) as BufferView[];
  const channel = { value: 0 };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: {
      channel, ...SURFACE_UNIFORMS, ...SHADOW_UNIFORMS, uSourceCount: lights.count,
      uDepth: { value: g.depth }, uWorldFromClip: { value: new THREE.Matrix4() },
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry }, uEmission: { value: g.emission },
      uReflected: { value: lights.reflected }, uCore: { value: lights.core },
      uLit: { value: lit.color }, uOptical: { value: lit.optical },
    },
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uReflected, uCore, uLit, uOptical;
      uniform highp sampler2D uDepth, uShadowStart, uShadowEnd;
      uniform mat4 uStartProjection, uEndProjection, uWorldFromClip;
      uniform int channel, uSourceCount;
      in vec2 v;
      out vec4 result;

      vec3 heightMap(highp sampler2D depths) {
        float depth = texture(depths, v).r;
        return depth >= 1. ? vec3(0.) : vec3(1. - depth);
      }

      // Red marks receivers outside either projection, yellow the two-texel guard.
      vec3 bounds(ivec2 pixel, float visibility) {
        float z = texelFetch(uDepth, pixel, 0).r;
        vec4 world = uWorldFromClip * vec4(vec3(v, z) * 2. - 1., 1.);
        vec3 a = abs((uStartProjection * world).xyz), b = abs((uEndProjection * world).xyz);
        vec3 extent = max(a, b);
        float edge = max(extent.x, extent.y);
        if (max(edge, extent.z) >= 1.) return vec3(1., 0., 0.);
        if (edge >= 1. - 4. / float(textureSize(uShadowStart, 0).x)) return vec3(1., 1., 0.);
        return vec3(0., 0.1 + 0.4 * visibility, 0.15);
      }
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 surface = texelFetch(uSurface, pixel, 0), geometry = texelFetch(uGeometry, pixel, 0);
        int key = surfaceKey(surface);
        Daylight terms = Daylight(vec3(0.), vec3(0.), vec3(0.), vec3(0.));
        if (key != 0 && (key & FLAT) == 0) terms = daylight(readSurface(surface, geometry), materialOf(key));
        vec3 value = vec3(0.);
        ${views.map((view, i) => `if (channel == ${i}) value = ${channels[view]};`).join('\n')}
        result = linearToOutputTexel(vec4(value, 1.));
      }`,
  }));
  quad.frustumCulled = false;
  return {
    views,
    shadows,
    redrawShadows: query.get('shadowCache') === '0',
    shadowSize: THREE.MathUtils.clamp(Number(query.get('shadowSize')) || 4096, 1024, 4096),
    halfFloat: query.get('mrt') === 'half',
    targets: { gBuffer: g.target, lights: lights.target, lighting: lit.target },
    view: null as BufferView | null,
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      if (!this.view) return;
      channel.value = views.indexOf(this.view);
      quad.material.uniforms.uWorldFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      renderer.setRenderTarget(null);
      renderer.render(quad, camera);
    },
    dispose() {
      quad.material.dispose();
      quad.geometry.dispose();
    },
  };
}
