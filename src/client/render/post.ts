import * as THREE from 'three';
import { OUTLINE_GLSL } from './art';
import { BLOOM_GLSL, createBloom } from './bloom';
import { FULLSCREEN_VERTEX, SURFACE_GLSL, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import type { NightLights } from './night-lights';
import type { Profiler } from './profiler';

export const POST_VIEWS = { glow: 1, halo: 2, bloom: 3, hot: 4 } as const;
export type Post = ReturnType<typeof createPost>;

export function createPost(
  g: GBuffer, lights: NightLights, lit: Lighting,
  camera: THREE.OrthographicCamera, unit: THREE.IUniform<number>, depthLim: THREE.IUniform<number>,
  profiler: Profiler | null = null,
) {
  const quad = new THREE.PlaneGeometry(2, 2);
  const bloom = createBloom(g, lights, lit, camera, quad, unit);
  const view = { value: 0 };
  const post = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    defines: import.meta.env?.DEV ? { POST_PREVIEW: 1 } : {},
    uniforms: {
      ...bloom.uniforms, unit, depthLim, span: { value: camera.far - camera.near },
      uDepth: { value: g.depth }, uGeometry: { value: g.geometry }, uPostView: view,
    },
    fragmentShader: /* glsl */`
      ${BLOOM_GLSL}
      ${SURFACE_GLSL}
      ${OUTLINE_GLSL}
      uniform highp sampler2D uDepth, uGeometry;
      uniform float unit, depthLim, span;
      #ifdef POST_PREVIEW
        uniform int uPostView;
      #endif
      out vec4 result;
      const vec3 CREASE_BIAS = normalize(vec3(-0.37, 0.91, 0.18));
      vec3 inkNormal(int key, ivec2 at) {
        // Letter strokes should not create creases against the horizontal plate underneath.
        // Water shares that normal. Sky has no surface to compare.
        int role = key & ROLE_MASK;
        if (key == 0 || role == LETTER || role == OCEAN) return viewMatrix[1].xyz;
        return octDecode(texelFetch(uGeometry, at, 0).xy);
      }
      vec3 softTone(vec3 x) {
        float m = peakOf(x);
        if (m <= 0.85) return x;
        float d = (m - 0.85) / 0.35;
        return x * ((0.85 + 0.15 * (d / (1.0 + d))) / m);
      }
      void main() {
        vec2 n[4] = vec2[4](vec2(1, 0), vec2(-1, 0), vec2(0, 1), vec2(0, -1));
        ivec2 pixel = ivec2(gl_FragCoord.xy), limit = textureSize(uSurface, 0) - 1;
        vec4 lit = texelFetch(uLit, pixel, 0);
        vec3 base = lit.rgb;
        float night = smoothstep(0.12, 1., uLamp);
        float z0 = texelFetch(uDepth, pixel, 0).x * span;
        int key = surfaceKey(texelFetch(uSurface, pixel, 0));
        bool has0 = key != 0;
        vec3 n0 = inkNormal(key, pixel);

        float bestJump = depthLim;
        ivec2 nearest = pixel;
        float convexAmt = 0.0;
        float concaveAmt = 0.0;

        for (int i = 0; i < 4; i++) {
          vec2 o = n[i];
          ivec2 u = clamp(pixel + ivec2(o), ivec2(0), limit);
          float zi = texelFetch(uDepth, u, 0).x * span;
          int neighbor = surfaceKey(texelFetch(uSurface, u, 0));
          bool hasI = neighbor != 0;
          vec3 ni = inkNormal(neighbor, u);
          float dz = zi - z0;

          float slope0 = has0 ? (dot(n0.xy, o) / max(n0.z, 0.22)) * unit : 0.0;
          float slopeI = hasI ? (dot(ni.xy, o) / max(ni.z, 0.22)) * unit : slope0;
          float minExp = has0 && hasI ? min(slope0, slopeI) : slope0;
          float maxExp = has0 && hasI ? max(slope0, slopeI) : slope0;
          float stepCloser = minExp - dz;

          if (hasI && stepCloser > bestJump) {
            bestJump = stepCloser;
            nearest = u;
          }

          if (has0 && hasI) {
            float gap = max(0.0, max(minExp - dz, dz - maxExp));
            if (gap < depthLim) {
              float nDiff = 1.0 - dot(n0, ni);
              if (nDiff > 0.16) {
                float div = dot(ni.xy - n0.xy, o);
                float biasDiff = dot(n0 - ni, CREASE_BIAS);
                bool mySide = biasDiff > 1e-4 || (abs(biasDiff) <= 1e-4 && (o.x + o.y) > 0.0);
                if (mySide) {
                  if (div > 0.18) convexAmt = max(convexAmt, smoothstep(0.16, 0.55, nDiff));
                  else if (div < -0.18) concaveAmt = max(concaveAmt, smoothstep(0.16, 0.55, nDiff));
                }
              }
            }
          }
        }

        vec3 shaded = base;
        if (bestJump > depthLim) {
          vec3 front = texelFetch(uLit, nearest, 0).rgb;
          float peak = peakOf(front);
          // A shallow return in a facade needs less ink than a silhouette against the sea.
          float stroke = smoothstep(depthLim, depthLim + max(0.68, 8. * unit), bestJump);
          float ink = mix(0.28, 0.96, stroke) * (1. - smoothstep(0.65, 1.24, peak));
          // Copying a bright foreground texel into the outline doubles the width of thin neon.
          float light = peakOf(texelFetch(uOptical, nearest, 0).rgb);
          stroke *= 1. - smoothstep(0.75, 1.12, light);
          shaded = mix(mix(base, front, stroke), outlineOf(front), ink);
        } else {
          float selfPeak = peakOf(base);
          float edgeMask = (1. - smoothstep(0.65, 1.24, selfPeak)) * (1. - smoothstep(0.04, 0.14, unit));
          if (concaveAmt > 0.0) {
            float creaseInk = mix(0.38, 0.28, uLamp) * concaveAmt * edgeMask;
            shaded = mix(base, outlineOf(base), creaseInk);
          } else if (convexAmt > 0.0) {
            shaded += (base * 0.12 + 0.008) * convexAmt * edgeMask;
          }
        }

        vec3 core = stripCore(pixel) * (1. - lit.a) * night;
        shaded += core;
        // Use the visible emitter, before scattering, to lift only the hottest centres towards white.
        vec3 emitter = texelFetch(uOptical, pixel, 0).rgb + core;
        float energy = min(peakOf(emitter), peakOf(shaded));
        float hot = 0.10 * smoothstep(1.10, 1.50, energy) + 0.30 * smoothstep(1.50, 4., energy);
        shaded += max(vec3(energy) - emitter, 0.) * hot;

        vec3 glow = vec3(0.), halo = vec3(0.);
        if (uBloom) {
          // The LETTER bit is shared by tile names and player indicators.
          float gain = night * ((key & LETTER) != 0 ? 0.35 : 1.);
          // Retain the source colour where several neon strokes touch.
          gain *= 1. - 0.68 * smoothstep(0.16, 1., energy);
          bool nearEmitter;
          halo = lampHalo(nearEmitter) * gain;
          if (nearEmitter && uWindowGlow) glow = windowGlow(pixel, limit) * gain;
          shaded += glow + halo;
        }
        #ifdef POST_PREVIEW
          if (uPostView == ${POST_VIEWS.glow}) shaded = glow;
          if (uPostView == ${POST_VIEWS.halo}) shaded = halo;
          if (uPostView == ${POST_VIEWS.bloom}) shaded = glow + halo;
          if (uPostView == ${POST_VIEWS.hot}) shaded = vec3(hot);
        #endif
        result = linearToOutputTexel(vec4(softTone(shaded), 1.));
      }`,
  }));
  post.frustumCulled = false;
  return {
    bloom,
    render(renderer: THREE.WebGLRenderer, preview = 0) {
      view.value = preview;
      if (profiler) profiler.gpuPass('bloom', renderer, () => bloom.render(renderer));
      else bloom.render(renderer);
      renderer.setRenderTarget(null);
      if (profiler) profiler.gpuPass('post', renderer, () => renderer.render(post, camera));
      else renderer.render(post, camera);
    },
    resize: bloom.resize,
    dispose() {
      bloom.dispose();
      quad.dispose();
      post.material.dispose();
    },
  };
}
