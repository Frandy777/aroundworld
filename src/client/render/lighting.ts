import * as THREE from 'three';
import { FULLSCREEN_VERTEX, renderTarget, WRITE_LIGHT_GLSL, type GBuffer } from './gbuffer';
import type { NightLights } from './night-lights';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

export type Lighting = ReturnType<typeof createLighting>;

export function createLighting(g: GBuffer, lights: NightLights) {
  // Depth is only tested by forward geometry. The full-screen resolve never samples or clears it.
  const target = renderTarget(2, g.depth);
  const [color, optical] = target.textures;
  const resolve = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
    uniforms: {
      ...SURFACE_UNIFORMS, uSourceCount: lights.count,
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry },
      uEmission: { value: g.emission }, uReflected: { value: lights.reflected },
      uSeaShadow: { value: new THREE.Color(0x0a1a5c) },
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      ${WRITE_LIGHT_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uReflected;
      uniform vec3 uSeaShadow;
      uniform float uLightK;
      uniform int uSourceCount;

      vec3 oceanLight(vec3 albedo, vec4 geometry) {
        // Keep the flat procedural ocean palette crisp while retaining subtle sky Fresnel and sun sheen.
        Toon water = materialOf(WATER);
        water.fresnelIntensity = 0.14;
        water.specIntensity = 0.22;
        vec3 sea = sunAndSky(water, albedo, viewMatrix[1].xyz, 1.);
        // Keep warm sunset colours on the glints and cool twilight in the wave bands.
        sea += uSkyHorizon * geometry.x + uSkyZenith * uLamp * (0.009 + geometry.y * 0.009);
        return mix(sea, uSeaShadow * uSkyK, (1. - geometry.z) * 0.34 * uLightK);
      }

      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec4 surface = texelFetch(uSurface, pixel, 0);
        int key = surfaceKey(surface);
        if (key == 0) {
          writeLight(uSkyHorizon, vec3(0.), 0.);
          return;
        }
        vec4 geometry = texelFetch(uGeometry, pixel, 0);
        if ((key & OCEAN) != 0) {
          writeLight(oceanLight(surface.rgb, geometry), vec3(0.), 0.);
          return;
        }
        vec3 emission = texelFetch(uEmission, pixel, 0).rgb;
        vec3 local = uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb;
        vec3 lit = shadeSurface(readSurface(surface, geometry), materialOf(key), emission, local);
        writeLight(lit, emission, 0.);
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
