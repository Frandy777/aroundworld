import * as THREE from 'three';
import { SHADOW_BOTTOM, SHADOW_TOP } from './shadow-grid';

export const SHADOW_UNIFORMS = {
  uShadowsEnabled: { value: true },
  uShadowStart: { value: null as THREE.DepthTexture | null },
  uShadowEnd: { value: null as THREE.DepthTexture | null },
  uStartProjection: { value: new THREE.Matrix4() },
  uEndProjection: { value: new THREE.Matrix4() },
  uShadowWeight: { value: 0 },
  uShadowGradientLimit: { value: 0 },
};

export const SHADOW_VERTEX = /* glsl */`
  uniform mat4 uStartProjection, uEndProjection;
  out vec3 vStartShadow;
  out vec2 vEndShadow;
  void projectShadow(vec3 position, vec3 normal) {
    vec4 receiver = vec4(position + 0.020 * (normal * mat3(viewMatrix)), 1.);
    vStartShadow = (uStartProjection * receiver).xyz * 0.5 + 0.5;
    // Both projections measure depth from the same horizontal plane.
    vEndShadow = (uEndProjection * receiver).xy * 0.5 + 0.5;
  }
`;

export const SHADOW_GLSL = /* glsl */`
  in vec3 vStartShadow;
  in vec2 vEndShadow;
  uniform highp sampler2D uShadowStart, uShadowEnd;
  uniform float uShadowWeight, uShadowGradientLimit;
  uniform bool uShadowsEnabled, receiveShadow;

  float shadowCoverage(highp sampler2D depths, vec2 uv, float depth) {
    ivec2 size = textureSize(depths, 0);
    vec3 p = vec3(uv * vec2(size) - 0.5, depth);
    #ifdef WORLD_SEA
      // The ocean is horizontal and both light projections take depth from world Y.
      vec2 grad = vec2(0.);
    #else
      // Predict the receiver plane's depth at each texel centre to avoid striping on walls.
      vec3 dx = dFdx(p), dy = dFdy(p);
      float det = dx.x * dy.y - dx.y * dy.x;
      vec2 grad = abs(det) > 1e-5 ? vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / det : vec2(0.);
      grad = clamp(grad, -uShadowGradientLimit, uShadowGradientLimit);
    #endif
    // Only wrap the physical fetches on the power-of-two map. Taking derivatives
    // after wrapping would tilt the receiver plane at the scrolling window seam.
    ivec2 cell = ivec2(floor(p.xy)), mask = size - 1;
    if (depth > 1.) return 1.;
    vec4 blockers = vec4(texelFetch(depths, cell & mask, 0).r,
                         texelFetch(depths, (cell + ivec2(1, 0)) & mask, 0).r,
                         texelFetch(depths, (cell + ivec2(0, 1)) & mask, 0).r,
                         texelFetch(depths, (cell + ivec2(1, 1)) & mask, 0).r);
    vec2 f = fract(p.xy);
    vec4 plane = vec4(depth - dot(grad, f)) + vec4(0., grad.x, grad.y, grad.x + grad.y);
    vec4 v = step(plane, blockers);
    return mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
  }

  float sunVisibility() {
    if (!uShadowsEnabled || !receiveShadow) return 1.;
    float depth = vStartShadow.z - ${0.012 / (SHADOW_TOP - SHADOW_BOTTOM)};
    float a = shadowCoverage(uShadowStart, vStartShadow.xy, depth);
    if (uShadowWeight <= 0.) return a;
    float b = shadowCoverage(uShadowEnd, vEndShadow, depth);
    return mix(a, b, uShadowWeight);
  }
`;
