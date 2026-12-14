import * as THREE from 'three';
import { FULLSCREEN_VERTEX, renderTarget, WRITE_LIGHT_GLSL, type GBuffer } from './gbuffer';
import { INDIRECT_GLSL } from './indirect';
import type { NightLights } from './night-lights';
import { OCCLUSION_GLSL, type Occlusion } from './occlusion';
import { REFLECTION_GLSL, type Reflection } from './reflection';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

export type Lighting = ReturnType<typeof createLighting>;

export function createLighting(g: GBuffer, lights: NightLights, occlusion: Occlusion, reflection: Reflection) {
  // Depth is only tested by forward geometry. The full-screen resolve never samples or clears it.
  const target = renderTarget(2, g.depth);
  const [color, optical] = target.textures;
  const resolve = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
    uniforms: {
      ...SURFACE_UNIFORMS, ...reflection.uniforms, ...occlusion.resolveUniforms, uSourceCount: lights.count,
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry },
      uEmission: { value: g.emission }, uReflected: { value: lights.reflected },
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      ${OCCLUSION_GLSL}
      ${INDIRECT_GLSL}
      ${REFLECTION_GLSL}
      in vec2 v;
      ${WRITE_LIGHT_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uReflected;
      uniform int uSourceCount;

      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 surface = texelFetch(uSurface, pixel, 0);
        int key = surfaceKey(surface);
        if (key == 0) {
          writeLight(uSkyHorizon, vec3(0.), 0.);
          return;
        }
        vec4 geometry = texelFetch(uGeometry, pixel, 0);
        Surface receiver = readSurface(surface, geometry);
        if ((key & ROLE_MASK) == OCEAN) {
          vec3 sea = sunAndSky(receiver, materialOf(key));
          // Glints and wave bands reflect the sky independently of direct illumination.
          sea += uSkyHorizon * geometry.x + uSkyZenith * uLamp * (0.009 + geometry.y * 0.009);
          vec4 reflected = seaReflection(v, geometry.w, uUnit);
          writeLight(sea * (1. - reflected.a) + reflected.rgb, vec3(0.), 0.);
          return;
        }
        vec3 emission = texelFetch(uEmission, pixel, 0).rgb;
        vec3 local = uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb;
        vec3 incoming;
        applyOcclusion(receiver, occlusionAt(pixel, incoming));
        Toon material = materialOf(key);
        vec3 lit = shadeSurface(receiver, material, emission, local);
        writeLight(lit + indirectDiffuse(receiver, material, incoming), emission, 0.);
      }`,
  }));
  resolve.frustumCulled = false;
  return {
    target, color, optical,
    render(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      renderer.setRenderTarget(target);
      renderer.render(resolve, camera);
    },
    dispose() {
      resolve.material.dispose();
      resolve.geometry.dispose();
      target.dispose();
    },
  };
}
