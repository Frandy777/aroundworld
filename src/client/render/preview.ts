import * as THREE from 'three';
import { FULLSCREEN_VERTEX, SURFACE_GLSL, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import type { NightLights } from './night-lights';
import { SURFACE_UNIFORMS } from './toon';

// DEV only. Inspect the actual frame attachments, including cutouts, without redrawing geometry.
const channels = {
  albedo: 'surface.rgb',
  material: 'fract(float(key & MAT_MASK) * vec3(0.618, 0.354, 0.159))',
  normal: 'key == 0 ? vec3(0.) : 0.5 + 0.5 * surfaceNormal(key, geometry)',
  shadow: 'vec3(geometry.z)',
  emission: 'texelFetch(uEmission, pixel, 0).rgb',
  fill: '(key & (OCEAN | FLAT)) == 0 ? surface.rgb * geometry.w * uLamp : vec3(0.)',
  reflected: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb',
  core: 'uSourceCount == 0 ? vec3(0.) : texelFetch(uCore, pixel, 0).rgb',
  coverage: 'vec3(texelFetch(uLit, pixel, 0).a)',
  optical: 'texelFetch(uOptical, pixel, 0).rgb',
  lit: 'texelFetch(uLit, pixel, 0).rgb',
};
export type BufferView = keyof typeof channels;

export function createBufferPreview(g: GBuffer, lights: NightLights, lit: Lighting) {
  const views = Object.keys(channels) as BufferView[];
  const channel = { value: 0 };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: {
      channel, uLamp: SURFACE_UNIFORMS.uLamp, uSourceCount: lights.count,
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry }, uEmission: { value: g.emission },
      uReflected: { value: lights.reflected }, uCore: { value: lights.core },
      uLit: { value: lit.color }, uOptical: { value: lit.optical },
    },
    fragmentShader: /* glsl */`
      ${SURFACE_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uReflected, uCore, uLit, uOptical;
      uniform int channel, uSourceCount;
      uniform float uLamp;
      out vec4 result;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 surface = texelFetch(uSurface, pixel, 0), geometry = texelFetch(uGeometry, pixel, 0);
        int key = surfaceKey(surface);
        vec3 value = vec3(0.);
        ${views.map((view, i) => `if (channel == ${i}) value = ${channels[view]};`).join('\n')}
        result = linearToOutputTexel(vec4(value, 1.));
      }`,
  }));
  quad.frustumCulled = false;
  return {
    views,
    halfFloat: new URLSearchParams(location.search).get('mrt') === 'half',
    targets: { gBuffer: g.target, lights: lights.target, lighting: lit.target },
    view: null as BufferView | null,
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      if (!this.view) return;
      channel.value = views.indexOf(this.view);
      renderer.setRenderTarget(null);
      renderer.render(quad, camera);
    },
    dispose() {
      quad.material.dispose();
      quad.geometry.dispose();
    },
  };
}
