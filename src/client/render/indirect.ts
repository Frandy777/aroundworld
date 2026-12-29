import type * as THREE from 'three';
import { createEmitters } from './emitters';
import type { GBuffer } from './gbuffer';
import { SEA_Y } from './layout';
import type { NightLights } from './night-lights';
import { SEA_PALETTE, shore, SHORE_GLSL, uShoreSpan } from './shore';
import { SURFACE_UNIFORMS } from './toon';

export const TRANSPORT_GLSL = /* glsl */`
  uniform highp sampler2D uReflected, uMaterials;
  uniform bool uSurfaceBounce, uEnvironment;
  uniform int uSourceCount;
  uniform vec3 uHemiSky, uHemiGround, uDirect;
  uniform float uLamp;

  ${SHORE_GLSL}
  uniform vec3 uShallowWater, uSkyHorizon, uHorizonAxis;

  // Broad return survives disocclusion. A low wall facing the shore sees
  // the paving, while the face looking out to sea sees the bright shallows.
  vec3 environmentReturn(vec3 normal, float visibility) {
    float night = smoothstep(0.12, 1., uLamp);
    vec3 n = normal * mat3(viewMatrix);
    if (night == 0. || n.y > 0.95) return vec3(0.);
    float h = max(0., world.y - ${SEA_Y.toFixed(2)});
    float upper = smoothstep(1.3, 5.6, h);
    float toward = clamp(0.5 + 0.5 * dot(n, uHorizonAxis), 0., 1.);
    vec3 sky = uHemiSky * vec3(0.075, 0.073, 0.048);
    vec3 horizon = uSkyHorizon * vec3(0.041, 0.072, 0.098);
    vec3 light = mix(horizon * (0.3 + 0.9 * toward), sky, 0.22 + 0.68 * upper);
    float coast = shoreDistance(world.xz + n.xz * (0.7 + min(2.6, h * 0.54)));
    float sea = smoothstep(-0.28, 0.83, coast) / (1. + 0.98 * h * h);
    light += sea * uShallowWater * (0.075 + 0.10 * uHemiSky);
    float sun = smoothstep(0., 0.45, dot(n, uLightDirection)) * visibility * min(1., length(uDirect));
    float side = (1. - smoothstep(-0.15, 0.95, n.y)) * (1. - 0.77 * sun);
    return light * (side * night);
  }

  // Each elevated horizon replaces part of the sky. Read only the source
  // surface's outgoing diffuse light, never the already resolved frame.
  vec3 outgoing(ivec2 p) {
    vec4 base = texelFetch(uSurface, p, 0);
    int key = surfaceKey(base);
    if ((key & FLAT) != 0 || (key & MAT_MASK) == LAMP) return vec3(0.);
    vec4 geometry = texelFetch(uGeometry, p, 0);
    vec3 normal = octDecode(geometry.xy);
    float z = (depth - texelFetch(uDepth, p, 0).r) * uSpan;
    vec3 delta = vec3(vec2(p - pixel) * uUnit, z);
    float facing = -dot(normal, normalize(delta));
    if (facing <= 0.) return vec3(0.);
    vec4 params = texelFetch(uMaterials, ivec2(0, key & MAT_MASK), 0);
    float up = dot(normal, viewMatrix[1].xyz);
    vec3 sky = mix(uHemiGround, uHemiSky, 0.5 + 0.5 * up);
    vec3 direct = uDirect * geometry.z * max(0., dot(normal, mat3(viewMatrix) * uLightDirection));
    vec3 diffuse = base.rgb * (sky * params.z + direct) * (1. - 0.8 * params.y) / 3.141593;
    if (uSourceCount > 0) {
      vec4 lamp = texelFetch(uReflected, p, 0);
      // Preserve the hue of overlapping lamps while bounding the energy
      // by their diffuse luminance. A specular-only hit carries no light.
      float energy = dot(lamp.rgb, vec3(0.2126, 0.7152, 0.0722));
      float peak = max(lamp.r, max(lamp.g, lamp.b));
      diffuse += 2.55 * lamp.rgb * (lamp.a / max(energy, 0.00001)) * smoothstep(0.12, 1., uLamp) / (1. + 1.15 * peak);
    }
    return diffuse * smoothstep(0., 0.38, facing);
  }
`;

export const INDIRECT_GLSL = /* glsl */`
  vec3 indirectDiffuse(Surface s, Toon m, vec3 incoming) {
    if (s.key == 0 || (s.key & (ROLE_MASK | FLAT)) != 0 || m.id == LAMP) return vec3(0.);
    float night = smoothstep(0.12, 1., uLamp);
    vec3 reflectance = mix(s.albedo, sqrt(s.albedo), mix(0.46, 0.58, night));
    vec3 light = incoming * reflectance * m.ambient * (1. - 0.84 * m.metallic);
    light *= mix(0.23, 1.65, night) * smoothstep(0.12, 0.8, s.ambientVisibility);
    float peak = max(light.r, max(light.g, light.b));
    return light / (1. + 5.7 * peak);
  }
`;

export type Indirect = ReturnType<typeof createIndirect>;

export function createIndirect(g: GBuffer, lights: NightLights, camera: THREE.OrthographicCamera, unit: THREE.IUniform<number>, texel: THREE.Vector2) {
  const emitters = createEmitters(g, camera, unit, texel);
  const uniforms = {
    ...SURFACE_UNIFORMS, uReflected: { value: lights.reflected }, uSourceCount: lights.count,
    uShoreSpan, uShore: { value: shore }, uShallowWater: { value: SEA_PALETTE[5] },
    uSurfaceBounce: { value: true }, uEnvironment: { value: true },
  };
  return {
    uniforms, emitters, enabled: true, source: 'all' as 'all' | 'surfaces' | 'environment' | 'emitters',
    begin() {
      uniforms.uSurfaceBounce.value = this.enabled && (this.source === 'all' || this.source === 'surfaces');
      uniforms.uEnvironment.value = this.enabled && (this.source === 'all' || this.source === 'environment');
      emitters.begin(this.enabled && (this.source === 'all' || this.source === 'emitters'));
    },
  };
}
