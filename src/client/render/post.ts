import * as THREE from 'three';
import { OUTLINE_GLSL } from './art';
import { FULLSCREEN_VERTEX, renderTarget, SURFACE_GLSL, type GBuffer } from './gbuffer';
import type { Lighting } from './lighting';
import type { NightLights } from './night-lights';
import { SURFACE_UNIFORMS } from './toon';

const SOURCES_GLSL = /* glsl */`
  uniform highp sampler2D uLit, uOptical, uCore, uSurface;
  uniform int uSourceCount;
  uniform vec2 texel;
  vec3 stripCore(vec2 uv) {
    return uSourceCount == 0 ? vec3(0.) : textureLod(uCore, uv, 0.).rgb;
  }
`;

export function createPost(
  g: GBuffer, lights: NightLights, lit: Lighting,
  camera: THREE.OrthographicCamera, texel: THREE.Vector2, unit: THREE.IUniform<number>, depthLim: THREE.IUniform<number>,
) {
  const bloom = renderTarget(1), scratch = renderTarget(1);
  // The blur kernel pairs adjacent taps at fractional offsets.
  for (const { texture } of [bloom, scratch]) texture.minFilter = texture.magFilter = THREE.LinearFilter;
  const quad = new THREE.PlaneGeometry(2, 2);
  const sources = {
    uLit: { value: lit.color }, uOptical: { value: lit.optical }, uCore: { value: lights.core }, uSurface: { value: g.surface },
    uSourceCount: lights.count, texel: { value: texel },
  };
  const extract = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: { ...sources, uEmission: { value: g.emission } },
    fragmentShader: /* glsl */`
      ${SOURCES_GLSL}
      ${SURFACE_GLSL}
      uniform highp sampler2D uEmission;
      out vec4 result;
      vec3 bloomSource(vec3 emission) {
        float peak = max(emission.r, max(emission.g, emission.b));
        return emission * smoothstep(0.18, 1.1, peak);
      }
      vec3 emitter(vec2 uv) {
        vec3 optical = texture(uOptical, uv).rgb, core = stripCore(uv);
        if (all(equal(optical + core, vec3(0.)))) return vec3(0.);
        float transmission = 1. - textureLod(uLit, uv, 0.).a;
        int id = surfaceKey(textureLod(uSurface, uv, 0.)) & MAT_MASK;
        vec3 opaque = textureLod(uEmission, uv, 0.).rgb;
        // Keep narrow windows out of the broad halo, even with a luminous beam in front.
        vec3 front = max(optical - opaque * transmission, 0.);
        vec3 back = bloomSource(opaque) * (id == LAMP ? 1. : 0.04);
        return (back + core * 0.25) * transmission + bloomSource(front);
      }
      void main() {
        vec2 uv = (gl_FragCoord.xy * 2. - 0.5) * texel;
        vec3 sum = emitter(uv) + emitter(uv + vec2(texel.x, 0.)) + emitter(uv + vec2(0., texel.y)) + emitter(uv + texel);
        result = vec4(sum * 0.25, 1.);
      }`,
  }));
  const blur = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: { image: { value: bloom.texture }, stepUV: { value: new THREE.Vector2() } },
    fragmentShader: /* glsl */`
      uniform sampler2D image;
      uniform vec2 stepUV;
      in vec2 v;
      out vec4 result;
      void main() {
        vec3 c = texture(image, v).rgb * 0.228;
        vec2 a = stepUV * 1.385, b = stepUV * 3.23;
        c += (texture(image, v+a).rgb + texture(image, v-a).rgb) * 0.316;
        c += (texture(image, v+b).rgb + texture(image, v-b).rgb) * 0.07;
        result = vec4(c, 1.);
      }`,
  }));
  extract.frustumCulled = blur.frustumCulled = false;
  const post = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    uniforms: {
      ...sources, unit, depthLim, span: { value: camera.far - camera.near }, uLamp: SURFACE_UNIFORMS.uLamp,
      uDepth: { value: g.depth }, uGeometry: { value: g.geometry }, bloom: { value: bloom.texture },
    },
    fragmentShader: /* glsl */`
      ${SOURCES_GLSL}
      ${SURFACE_GLSL}
      ${OUTLINE_GLSL}
      uniform highp sampler2D uDepth, uGeometry, bloom;
      uniform float unit, depthLim, span, uLamp;
      in vec2 v;
      out vec4 result;
      const vec3 CREASE_BIAS = normalize(vec3(-0.37, 0.91, 0.18));
      vec3 inkNormal(int key, vec4 geometry) {
        // Letter strokes should not create creases against the horizontal plate underneath.
        return (key & ROLE_MASK) == LETTER ? viewMatrix[1].xyz : surfaceNormal(key, geometry);
      }
      vec3 glowSource(vec2 uv) {
        vec3 source = texture(uOptical, uv).rgb;
        float m = max(source.r, max(source.g, source.b));
        float threshold = mix(1., 0.73, smoothstep(0.12, 1., uLamp));
        return m > threshold ? source * ((m - threshold) / m) : vec3(0.);
      }
      vec3 softTone(vec3 x) {
        float m = max(x.r, max(x.g, x.b));
        if (m <= 0.85) return x;
        float d = (m - 0.85) / 0.35;
        return x * ((0.85 + 0.15 * (d / (1.0 + d))) / m);
      }
      vec3 waterLight(float depth, vec2 up, float ripple) {
        // In orthographic view a light h above water projects 2h*cos(elevation) above its reflection.
        // The depth match is screen-space, so only visible sources can be reflected.
        vec3 light = vec3(0.);
        float slope = 1. / up.y - 2. * up.y;
        float shift = (floor(ripple * 8.) + 0.5) / 8. - 0.5;
        for (int i = 0; i < 5; i++) {
          float h = 0.65 + float(i) * 1.1 + shift;
          vec2 uv = v + vec2(shift * 0.85, 2. * h * up.x) * texel / unit;
          if (uv.y >= 1. || uv.x < 0. || uv.x >= 1.) break;
          float gap = textureLod(uDepth, uv, 0.).x * span - depth - h * slope;
          float hit = 1. - smoothstep(0.2, 0.9, abs(gap) * up.y);
          if (hit == 0.) continue;
          vec3 source = textureLod(uOptical, uv, 0.).rgb + stripCore(uv) * (1. - textureLod(uLit, uv, 0.).a);
          vec3 colour = max(source - 0.25, 0.);
          light = max(light, colour * hit);
        }
        return light * ripple * 0.2;
      }
      void main() {
        vec2 n[4] = vec2[4](vec2(1, 0), vec2(-1, 0), vec2(0, 1), vec2(0, -1));
        ivec2 pixel = ivec2(gl_FragCoord.xy), limit = textureSize(uSurface, 0) - 1;
        vec4 lit = texelFetch(uLit, pixel, 0);
        vec3 base = lit.rgb;
        float night = smoothstep(0.12, 1., uLamp);
        float z0 = texelFetch(uDepth, pixel, 0).x * span;
        vec4 geometry = texelFetch(uGeometry, pixel, 0);
        int key = surfaceKey(texelFetch(uSurface, pixel, 0));
        bool has0 = key != 0;
        vec3 n0 = inkNormal(key, geometry);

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
          vec3 ni = inkNormal(neighbor, texelFetch(uGeometry, u, 0));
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
          float peak = max(front.r, max(front.g, front.b));
          // A shallow return in a facade needs less ink than a silhouette against the sea.
          float stroke = smoothstep(depthLim, depthLim + max(0.68, 8. * unit), bestJump);
          float ink = mix(0.28, 0.96, stroke) * (1. - smoothstep(0.65, 1.24, peak));
          shaded = mix(mix(base, front, stroke), outlineOf(front), ink);
        } else {
          float selfPeak = max(base.r, max(base.g, base.b));
          float edgeMask = (1. - smoothstep(0.65, 1.24, selfPeak)) * (1. - smoothstep(0.04, 0.14, unit));
          if (concaveAmt > 0.0) {
            float creaseInk = mix(0.38, 0.28, uLamp) * concaveAmt * edgeMask;
            shaded = mix(base, outlineOf(base), creaseInk);
          } else if (convexAmt > 0.0) {
            shaded += (base * 0.12 + 0.008) * convexAmt * edgeMask;
          }
        }
        if ((key & ROLE_MASK) == OCEAN) {
          if (night > 0. && geometry.w > 0.) shaded += waterLight(z0, n0.yz, geometry.w) * night * (1. - lit.a);
        } else {
          // At night allow ordinary lit windows, as well as HDR signs, to spill onto adjacent pixels.
          vec3 glow = vec3(0.0);
          for (int i = 0; i < 4; i++) {
            glow += glowSource(v + n[i] * texel) * 0.16;
            glow += glowSource(v + n[i] * texel * 2.0) * 0.06;
          }
          vec2 diag[4] = vec2[4](vec2(1, 1), vec2(-1, 1), vec2(1, -1), vec2(-1, -1));
          for (int i = 0; i < 4; i++) glow += glowSource(v + diag[i] * texel) * 0.09;
          shaded += glow * 0.55;
        }
        if (night > 0.) {
          // Add after outlining so ink cannot widen a one-pixel strip.
          shaded += stripCore(v) * (1. - lit.a) * night;
          // Compress broad signs more than pin lights so lettering survives at board scale.
          vec3 halo = texture(bloom, v).rgb;
          float peak = max(halo.r, max(halo.g, halo.b));
          shaded += halo * (night * 0.42 / (1. + 2.4 * peak));
        }
        result = linearToOutputTexel(vec4(softTone(shaded), 1.));
      }`,
  }));
  post.frustumCulled = false;
  return {
    render(renderer: THREE.WebGLRenderer) {
      if (SURFACE_UNIFORMS.uLamp.value > 0.12) {
        renderer.setRenderTarget(bloom);
        renderer.render(extract, camera);
        const u = blur.material.uniforms;
        u.image.value = bloom.texture;
        u.stepUV.value.set(1 / bloom.width, 0);
        renderer.setRenderTarget(scratch);
        renderer.render(blur, camera);
        u.image.value = scratch.texture;
        u.stepUV.value.set(0, 1 / bloom.height);
        renderer.setRenderTarget(bloom);
        renderer.render(blur, camera);
      }
      renderer.setRenderTarget(null);
      renderer.render(post, camera);
    },
    resize(w: number, h: number) {
      for (const target of [bloom, scratch]) target.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    },
    dispose() {
      for (const resource of [bloom, scratch, quad, extract.material, blur.material, post.material]) resource.dispose();
    },
  };
}
