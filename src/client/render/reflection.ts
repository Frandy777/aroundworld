import * as THREE from 'three';
import { FULLSCREEN_VERTEX, renderTarget, type GBuffer } from './gbuffer';
import { SEA_Y } from './layout';
import type { NightLights } from './night-lights';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

export const seaTime = { value: 0 };
export const SWELL_GLSL = /* glsl */`
  float swellAt(vec2 p, float time) {
    return sin(dot(p, vec2(0.29, -0.22)) + time * 0.38);
  }
  float warpAt(vec2 p, float time, float swell) {
    return swell + 0.78 * sin(dot(p, vec2(0.19, 0.38)) - time * 0.21);
  }
`;
export type Reflection = ReturnType<typeof createReflection>;

// The mirror uses the same G-buffer, depth and lamp targets before the main
// view overwrites them. Only its resolved linear colour needs to survive.
export function createReflection(g: GBuffer, lights: NightLights) {
  const target = renderTarget(1, g.depth);
  target.texture.minFilter = target.texture.magFilter = THREE.LinearFilter;
  const camera = new THREE.OrthographicCamera();
  camera.matrixAutoUpdate = false;
  const plane = new THREE.Matrix4().makeScale(1, -1, 1).setPosition(0, 2 * SEA_Y, 0);
  const flip = new THREE.Matrix4().makeScale(1, -1, 1);
  const mapping = new THREE.Vector4();
  const origin = new THREE.Vector3();
  const uniforms = {
    uMirrorMap: { value: target.texture }, uMirrorUV: { value: mapping },
    uSeaFromClip: { value: new THREE.Matrix4() }, uSeaTime: seaTime,
    uReflect: { value: true },
  };
  const resolve = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
    uniforms: {
      ...SURFACE_UNIFORMS, uSourceCount: lights.count, uCore: { value: lights.core }, uReflected: { value: lights.reflected },
      uSurface: { value: g.surface }, uGeometry: { value: g.geometry }, uEmission: { value: g.emission },
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      uniform highp sampler2D uSurface, uGeometry, uEmission, uCore, uReflected;
      uniform int uSourceCount;
      out vec4 result;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec3 core = uSourceCount == 0 ? vec3(0.) : texelFetch(uCore, pixel, 0).rgb;
        core *= smoothstep(0.12, 1., uLamp);
        vec4 base = texelFetch(uSurface, pixel, 0);
        if (surfaceKey(base) == 0) {
          result = vec4(core, 0.);
          return;
        }
        Surface s = readSurface(base, texelFetch(uGeometry, pixel, 0));
        float height = 0.;
        if ((s.key & FLAT) == 0) {
          height = s.nightFactor;
          s.nightFactor = 0.;
        }
        vec3 emission = texelFetch(uEmission, pixel, 0).rgb;
        vec3 local = uSourceCount == 0 ? vec3(0.) : texelFetch(uReflected, pixel, 0).rgb;
        vec3 color = shadeSurface(s, materialOf(s.key), emission, local);
        // Alpha below one denotes partial coverage. A fully covered sample
        // also carries the distance above the water for the distortion footprint.
        result = vec4(color + core, 1. + height);
      }`,
  }));
  resolve.frustumCulled = false;

  return {
    target, camera, uniforms, enabled: true,
    fit(main: THREE.OrthographicCamera, unit: number) {
      // Reflect the camera's basis and flip its vertical axis to preserve
      // handedness, face winding and the original horizontal HUD offset.
      camera.matrix.multiplyMatrices(plane, main.matrixWorld).multiply(flip);
      camera.matrix.decompose(camera.position, camera.quaternion, camera.scale);
      camera.near = main.near;
      camera.far = main.far;
      camera.updateMatrixWorld(true);
      const { width, height } = target;
      const padding = Math.ceil(0.58 / unit) + 3;
      const ratio = 1 + 2 * padding / Math.min(width, height);
      const m = camera.projectionMatrix.copy(main.projectionMatrix).elements;
      m[0] /= ratio;
      m[5] /= ratio;
      m[12] /= ratio;
      m[13] /= -ratio;
      // Snap this sampling grid, too. Otherwise panning by integer game
      // pixels still moves thin mirrored lights through fractional pixels.
      origin.set(0, 0, 0).project(camera);
      const x = origin.x * width / 2, y = origin.y * height / 2;
      const dx = (Math.round(x) - x) / width, dy = (Math.round(y) - y) / height;
      m[12] += 2 * dx;
      m[13] += 2 * dy;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      mapping.set(1 / ratio, -1 / ratio, 0.5 + dx, 0.5 + dy);
      uniforms.uSeaFromClip.value.multiplyMatrices(main.matrixWorld, main.projectionMatrixInverse);
      uniforms.uReflect.value = this.enabled;
      return unit * ratio;
    },
    render(renderer: THREE.WebGLRenderer) {
      renderer.setRenderTarget(target);
      renderer.render(resolve, camera);
    },
    dispose() {
      resolve.geometry.dispose();
      resolve.material.dispose();
      target.dispose();
    },
  };
}

export const REFLECTION_GLSL = /* glsl */`
  uniform highp sampler2D uMirrorMap;
  uniform vec4 uMirrorUV;
  uniform mat4 uSeaFromClip;
  uniform float uSeaTime;
  uniform bool uReflect;

  ${SWELL_GLSL}
  vec2 mirrorAt(vec2 uv) { return (uv - 0.5) * uMirrorUV.xy + uMirrorUV.zw; }

  // Wave fronts stay on fixed world axes. Rotate their relative weights
  // instead of rotating or reseeding a stripe pattern with the camera.
  vec3 ripples(vec2 point, vec2 toward) {
    vec4 axis = vec4(toward, (toward.x + toward.y) * 0.7071, (toward.x - toward.y) * 0.7071);
    vec4 w = axis * axis;
    w *= w;
    w *= w * w;
    w /= dot(w, vec4(1.));
    vec4 rows = vec4(point, (point.x + point.y) * 0.7071, (point.x - point.y) * 0.7071);
    vec2 p = (floor(point * 4.) + 0.5) / 4.;
    float warp = warpAt(p, uSeaTime, swellAt(p, uSeaTime));
    // Quantize along each wave front, not on an XZ checkerboard. Break
    // long parallel bands into short strokes with an independent phase.
    vec4 row = floor(rows * 3.8);
    vec4 along = floor(rows.yxwz * 1.28 + sin(row * 2.6));
    vec4 phase = row * 2.31 + 1.04 * sin(row * 1.73 + along * 0.83);
    vec4 crest = sin(phase + 0.57 * warp + uSeaTime * 0.87);
    vec4 chop = sin(row * 3.73 - 0.9 * warp - uSeaTime * 1.2 + along * 0.72);
    vec2 tilt = vec2(dot(w, chop), dot(w, crest));
    float sparkle = smoothstep(-0.72, 0.88, tilt.y + 0.24 * tilt.x);
    return vec3(tilt + vec2(0.16, -0.2) * warp, sparkle);
  }

  // RGB is reflected radiance. A is the fraction of the underlying
  // sky/water colour replaced, so even a dark wall has a silhouette.
  vec4 seaReflection(vec2 uv, float shore, float unit) {
    if (!uReflect || shore <= 0.) return vec4(0.);
    vec3 eye = vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z);
    vec3 point = (uSeaFromClip * vec4(uv * 2. - 1., 0., 1.)).xyz;
    vec2 surface = point.xz + eye.xz * ((${SEA_Y} - point.y) / max(0.05, eye.y));
    vec2 center = mirrorAt(uv);
    vec4 base = textureLod(uMirrorMap, center, 0.);
    float height = clamp((base.a - 1.) * 0.2, 0., 1.);
    float wide = smoothstep(0.045, 0.15, unit);
    vec3 wave = ripples(surface, normalize(eye.xz));
    float angle = 1. - smoothstep(0.25, 0.96, eye.y);
    float reach = mix(0.042, 0.17, height) * (1. - 0.48 * wide);
    vec2 texel = 1. / vec2(textureSize(uMirrorMap, 0));
    vec2 scale = texel * uMirrorUV.x / unit;
    vec2 at = center + wave.xy * vec2(1., 0.40) * reach * scale;
    vec2 offset = vec2(max(0.68 * texel.x, scale.x * (0.025 + height * 0.055)), 0.);
    vec4 signal = textureLod(uMirrorMap, at, 0.) * 0.46
                + textureLod(uMirrorMap, at + offset, 0.) * 0.21
                + textureLod(uMirrorMap, at - offset, 0.) * 0.21
                + base * 0.12;
    float peak = max(signal.r, max(signal.g, signal.b));
    float contrast = mix(0.32, 1., smoothstep(0.045, 0.31, peak));
    float strength = mix(0.19, 1., angle) * shore * mix(0.66, mix(0.42, 0.90, wave.z), contrast * (1. - wide));
    vec3 color = signal.rgb * vec3(0.73, 0.87, 1.);
    // The mirror already carries the night lights. A second night boost
    // makes the reflected windows compete with the playable board.
    float gain = 0.26 / (1. + peak * 1.12);
    return vec4(color * gain, min(1., signal.a) * 0.18) * strength;
  }
`;
