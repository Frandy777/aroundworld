import * as THREE from 'three';
import { MAX_PLAYERS } from '../../shared/catalog';
import { FULLSCREEN_VERTEX, renderTarget, SURFACE_GLSL, type GBuffer } from './gbuffer';
import { TRANSPORT_GLSL, type Indirect } from './indirect';
import { DENSITY } from './layout';

export type Occlusion = ReturnType<typeof createOcclusion>;

// The connection mask must use the same bit order during estimation and resolve.
const NEIGHBOURS = /* glsl */`
  const ivec2 NEIGHBOURS[4] = ivec2[4](ivec2(1,0), ivec2(-1,0), ivec2(0,1), ivec2(0,-1));
`;

// Integer offsets follow the snapped image without jitter or history. Use
// world distances for the horizon falloff across orthographic zoom levels.
const HORIZONS = /* glsl */`
  ${NEIGHBOURS}
  const float RADIUS = 14. / ${DENSITY}.;
  // Beyond the end of smoothstep the sample cannot raise either horizon.
  const float FALLOFF_END = 0.85;
  const float MAX_D2 = FALLOFF_END * (RADIUS * RADIUS);
  const int STEPS[10] = int[10](1, 2, 4, 7, 11, 17, 26, 40, 61, 93);
  const ivec2 AXES[8] = ivec2[8](
    ivec2(1,0), ivec2(0,1), ivec2(1,1), ivec2(-1,1),
    ivec2(2,1), ivec2(-2,1), ivec2(1,2), ivec2(-1,2));

  float sampleHorizon(ivec2 p, float z, vec2 projected, float r, float tangent, float top, inout ivec2 hit) {
    float d2 = r * r + z * z;
    float rise = dot(projected, vec2(r, z));
    if (d2 > MAX_D2 || rise <= 0.001) return top;
    float inv = inversesqrt(d2);
    float weight = smoothstep(0.012, 0.11, rise * inv) * (1. - smoothstep(0.01, FALLOFF_END, d2 / (RADIUS * RADIUS)));
    float a = mix(tangent, z * inv, weight);
    if (a <= top || outside(p) || !solid(p)) return top;
    hit = p;
    return a;
  }

  float integrate(vec2 n, vec2 tangent, float top) {
    if (top <= tangent.y) return 0.;
    // Integrate (N dot L) * sin(theta) from the visible horizon to the
    // receiver tangent in this slice. A flat slope has exactly zero area.
    float radial = sqrt(max(0., 1. - top * top));
    float angle = acos(clamp(dot(tangent, vec2(radial, top)), -1., 1.));
    return max(0., n.x * (angle + radial * top) + n.y * top * top);
  }

  vec4 slice(ivec2 axis, vec3 n) {
    float stride = length(vec2(axis)) * uUnit;
    vec2 projected = vec2(dot(n.xy, normalize(vec2(axis))), max(n.z, 0.001));
    vec2 opposite = projected * vec2(-1., 1.);
    vec2 tangent = normalize(vec2(projected.y, -projected.x));
    vec2 top = vec2(tangent.y, -tangent.y);
    ivec2 front = pixel, back = pixel;
    // Distances increase along both rays. The cutoff is uniform across the view.
    // Trim the outer taps without rescaling the falloff of the remaining samples.
    for (int i = 0; i < 10; i++) {
      float r = stride * float(STEPS[i]);
      if (r >= 0.70 * RADIUS) break;
      ivec2 offset = STEPS[i] * axis;
      ivec2 p = pixel + offset, q = pixel - offset;
      float z0 = depthDelta(p), z1 = depthDelta(q);
      top.x = sampleHorizon(p, z0, projected, r, tangent.y, top.x, front);
      top.y = sampleHorizon(q, z1, opposite, r, -tangent.y, top.y, back);
    }
    float a = integrate(projected, tangent, top.x);
    float b = integrate(opposite, vec2(tangent.x, -tangent.y), top.y);
    vec3 bounce = vec3(0.);
    if (uSurfaceBounce && a > 0.) bounce += a * outgoing(front);
    if (uSurfaceBounce && b > 0.) bounce += b * outgoing(back);
    return vec4(bounce, a + b);
  }

  vec4 horizons(vec3 normal) {
    vec4 sum = vec4(0.);
    if (uOcclusionAxes <= 4) {
      for (int i = 0; i < 4; i++) sum += slice(AXES[i], normal);
      return sum / 8.;
    }
    // The integer lattice spans 26.565 degrees on the axes and 18.435
    // on the diagonals. Weight by those arcs to avoid an azimuth bias.
    for (int i = 0; i < 8; i++) {
      float arc = i < 2 ? 1.18067 : i < 4 ? 0.81933 : 1.;
      sum += arc * slice(AXES[i], normal);
    }
    return sum / 16.;
  }

  int filterEdges(vec3 n) {
    // At grazing angles two pixels on the same plane can be far apart in depth.
    int edges = 0;
    for (int i = 0; i < 4; i++) {
      ivec2 offset = NEIGHBOURS[i];
      ivec2 p = pixel + offset;
      if (outside(p)) continue;
      float z = (depth - texelFetch(uDepth, p, 0).r) * uSpan;
      vec3 delta = vec3(vec2(offset) * uUnit, z);
      if (abs(dot(n, delta)) > 0.22 * uUnit || !receiver(p)) continue;
      vec3 other = octDecode(texelFetch(uGeometry, p, 0).xy);
      if (dot(n, other) > 0.92 && abs(dot(other, delta)) <= 0.22 * uUnit) edges |= 1 << i;
    }
    return edges;
  }
`;

const CONTACT = /* glsl */`
  const float REACH = 6. / ${DENSITY}.;
  const float CONTACT_STRENGTH = 0.82;
  float blocker(ivec2 offset, float z, vec3 n, float expected) {
    ivec2 p = pixel + offset;
    float gap = z - expected;
    if (gap <= 0. || gap >= 0.28 || outside(p) || !solid(p)) return 0.;
    // Reject the receiver's own plane, distant foreground and thickness
    // beyond the short segment. The shadow maps handle long projections.
    float rise = dot(n, vec3(vec2(offset) * uUnit, z));
    float bias = max(0.003, 0.12 * uUnit);
    return smoothstep(bias, 3. * bias, rise) * smoothstep(bias, 3. * bias, gap) * (1. - smoothstep(0.14, 0.28, gap));
  }
  float contactShadow(vec3 normal) {
    vec3 light = mat3(viewMatrix) * uLightDirection;
    float ndl = dot(normal, light);
    float major = max(abs(light.x), abs(light.y));
    if (ndl <= 0. || major * REACH <= uUnit) return 0.;
    // Sample both sides of the projected ray instead of rounding a shallow
    // diagonal onto a different row as the sun moves.
    bool horizontal = abs(light.x) > abs(light.y);
    ivec2 across = horizontal ? ivec2(0, 1) : ivec2(1, 0);
    float blocked = 0.;
    for (int i = 1; i <= 32; i++) {
      // Higher resolutions need the same world reach. Only thin the far taps.
      int stepPixels = i + 2 * max(i - 16, 0);
      float t = float(stepPixels) * uUnit / major;
      if (t >= REACH) break;
      float at = (horizontal ? light.y : light.x) * float(stepPixels) / major;
      int along = (horizontal ? light.x : light.y) > 0. ? stepPixels : -stepPixels;
      ivec2 offset = across * int(floor(at)) + across.yx * along;
      float f = fract(at);
      float z0 = depthDelta(pixel + offset), z1 = depthDelta(pixel + offset + across);
      float a = blocker(offset, z0, normal, t * light.z);
      float b = blocker(offset + across, z1, normal, t * light.z);
      blocked = max(blocked, mix(a, b, f) * (1. - smoothstep(0.06, REACH, t)));
    }
    return blocked * CONTACT_STRENGTH * smoothstep(0., 0.2, ndl);
  }
`;

// The undersides disappear behind the actors in the gameplay view. Use the
// actual receiver height and the pose of each base or die to fill this gap.
const MAX_FOOTPRINTS = MAX_PLAYERS + 2;
const FOOTPRINT_RADIUS = 1.8;
const GROUNDING = /* glsl */`
  struct Footprint {
    mat4 fromWorld;
    vec3 origin;
    float scale;
    bool die;
  };
  uniform Footprint uFootprints[${MAX_FOOTPRINTS}];
  uniform int uFootprintCount;

  float grounding(vec3 normal) {
    if (uFootprintCount == 0 || dot(normal, viewMatrix[1].xyz) < 0.9) return 0.;
    float amount = 0.;
    for (int i = 0; i < uFootprintCount; i++) {
      Footprint f = uFootprints[i];
      vec3 delta = (f.origin - world.xyz) / f.scale;
      if (dot(delta, delta) > ${FOOTPRINT_RADIUS ** 2} || delta.y < -0.08) continue;
      vec3 local = (f.fromWorld * vec4(world, 1.)).xyz;
      float weight;
      if (f.die) {
        // A tumbling cube can touch at a corner long before a whole face lands.
        float gap = length(max(abs(local) - 0.6, 0.));
        weight = 1. - smoothstep(0., 0.49, gap);
      } else {
        vec2 p = abs(local.xz);
        float edge = max(max(p.x, p.y), (p.x + p.y) * 0.707107) - 0.56;
        float lift = smoothstep(0., 0.82, delta.y);
        weight = (1. - lift) * (1. - smoothstep(0., 0.38 + lift * 0.22, edge));
      }
      amount = max(amount, weight * smoothstep(-0.08, 0., delta.y) * smoothstep(0., 0.35, f.scale));
    }
    return 0.72 * amount;
  }
`;

// R = ambient occlusion, G = direct contact, B = grounding, A = filter connections.
// The lighting target has the scene depth attached, so reuse these connections
// instead of sampling that depth while it is bound for writing.
export const OCCLUSION_GLSL = /* glsl */`
  ${NEIGHBOURS}
  uniform highp sampler2D uOcclusion, uIrradiance;
  uniform float uUnit;
  uniform bool uUseOcclusion;
  vec3 occlusionAt(ivec2 pixel, out vec3 incoming) {
    if (!uUseOcclusion) {
      incoming = vec3(0.);
      return vec3(0.);
    }
    incoming = texelFetch(uIrradiance, pixel, 0).rgb;
    vec4 raw = texelFetch(uOcclusion, pixel, 0);
    // A fixed pixel filter exposes bands at high zoom. Walk the connected
    // surface up to half an art texel, stopping before any depth break.
    float radius = clamp(0.5 / (${DENSITY}. * uUnit), 1., 4.);
    float sum = raw.r, weight = 1.;
    for (int i = 0; i < 4; i++) {
      vec4 tap = raw;
      for (int j = 1; j <= 4; j++) {
        if (float(j) >= radius + 1. || (int(round(tap.a * 255.)) & (1 << i)) == 0) break;
        tap = texelFetch(uOcclusion, pixel + j * NEIGHBOURS[i], 0);
        float w = (1. - float(j) / (radius + 1.)) * (1. - smoothstep(0.08, 0.3, abs(tap.r - raw.r)));
        incoming += w * texelFetch(uIrradiance, pixel + j * NEIGHBOURS[i], 0).rgb;
        sum += w * tap.r;
        weight += w;
      }
    }
    incoming /= weight;
    return vec3(sum / weight, raw.gb);
  }
  void applyOcclusion(inout Surface s, vec3 occlusion) {
    // Each pair estimates the same obstruction. Multiplying would darken
    // the same contact twice wherever both estimates resolve it.
    s.ambientVisibility = 1. - max(occlusion.r, occlusion.b);
    s.directVisibility = min(s.directVisibility, 1. - occlusion.g);
  }
`;

export function createOcclusion(g: GBuffer, indirect: Indirect, camera: THREE.OrthographicCamera, unit: THREE.IUniform<number>) {
  const footprints = Array.from({ length: MAX_FOOTPRINTS }, () => ({
    fromWorld: new THREE.Matrix4(), origin: new THREE.Vector3(), scale: 1, die: false,
  }));
  const projected = new THREE.Vector3();
  const target = renderTarget(2);
  const [occlusion, irradiance] = target.textures;
  const uniforms = {
    uSurface: { value: g.surface }, uGeometry: { value: g.geometry }, uDepth: { value: g.depth },
    ...indirect.uniforms, uOcclude: { value: true }, uOcclusionAxes: { value: 8 }, uContactShadow: { value: true },
    uUnit: unit, uSpan: { value: camera.far - camera.near },
    uFootprints: { value: footprints }, uFootprintCount: { value: 0 }, uWorldFromClip: { value: new THREE.Matrix4() },
  };
  function collect(node: THREE.Object3D) {
    const shape = node.userData.awFootprint;
    if (!shape || uniforms.uFootprintCount.value >= MAX_FOOTPRINTS) return;
    const footprint = footprints[uniforms.uFootprintCount.value];
    footprint.scale = projected.setFromMatrixColumn(node.matrixWorld, 0).length();
    if (footprint.scale < 0.001) return;
    footprint.origin.setFromMatrixPosition(node.matrixWorld);
    projected.copy(footprint.origin).project(camera);
    const diameter = 2 * FOOTPRINT_RADIUS * footprint.scale / unit.value;
    if (Math.abs(projected.x) > 1 + diameter / target.width || Math.abs(projected.y) > 1 + diameter / target.height) return;
    footprint.fromWorld.copy(node.matrixWorld).invert();
    footprint.die = shape === 'die';
    uniforms.uFootprintCount.value++;
  }
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms, glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
      ${SURFACE_GLSL}
      uniform highp sampler2D uDepth, uGeometry, uSurface;
      uniform float uSpan, uUnit;
      uniform bool uOcclude, uContactShadow;
      uniform int uOcclusionAxes;
      uniform vec3 uLightDirection;
      layout(location = 0) out vec4 result;
      layout(location = 1) out vec4 irradiance;
      ivec2 pixel, size;
      uniform mat4 uWorldFromClip;
      float depth;
      vec3 world;
      bool outside(ivec2 p) { return any(greaterThanEqual(uvec2(p), uvec2(size))); }
      // Issue both depth reads before either ray branches. Clamping keeps the
      // fetch valid at the viewport edge. Out-of-bounds hits are still rejected.
      float depthDelta(ivec2 p) {
        return (depth - texelFetch(uDepth, clamp(p, ivec2(0), size - 1), 0).r) * uSpan;
      }
      // Surface keys are stored as key / 255. Test the gaps between codes
      // directly in both packed and half-float buffers, excluding the sky.
      bool surfaceBelow(ivec2 p, int limit) {
        float key = texelFetch(uSurface, p, 0).a;
        return key > 0. && key < (float(limit) - 0.5) / 255.;
      }
      bool solid(ivec2 p) { return surfaceBelow(p, LETTER); }
      bool receiver(ivec2 p) { return surfaceBelow(p, FLAT); }
      ${TRANSPORT_GLSL}
      ${HORIZONS}
      ${CONTACT}
      ${GROUNDING}
      void main() {
        pixel = ivec2(gl_FragCoord.xy);
        size = textureSize(uDepth, 0);
        result = vec4(0.);
        irradiance = vec4(0.);
        if (!receiver(pixel)) return;
        vec4 geometry = texelFetch(uGeometry, pixel, 0);
        vec3 n = octDecode(geometry.xy);
        depth = texelFetch(uDepth, pixel, 0).r;
        vec2 uv = gl_FragCoord.xy / vec2(size);
        world = (uWorldFromClip * vec4(vec3(uv, depth) * 2. - 1., 1.)).xyz;
        if (uEnvironment) irradiance.rgb = environmentReturn(n, geometry.z);
        if (uOcclude) result.b = grounding(n);
        // Fade subpixel detail before it collapses to a one-pixel outline.
        float detail = 1. - smoothstep(1., 3., uUnit * ${DENSITY}.);
        if (detail <= 0.) return;
        result.a = float(filterEdges(n)) / 255.;
        if (!(uOcclude || uSurfaceBounce)) return;
        vec4 gathered = horizons(n);
        irradiance.rgb += detail * gathered.rgb;
        if (!uOcclude) return;
        result.r = detail * min(0.74, 1.12 * gathered.a);
        // The short ray cannot lower visibility further in a deeper mapped shadow.
        if (uContactShadow && geometry.z > 1. - detail * CONTACT_STRENGTH) result.g = detail * contactShadow(n);
      }
    `,
  }));
  quad.frustumCulled = false;
  return {
    target, irradiance, indirect, enabled: true, axes: 8, contactShadow: true,
    resolveUniforms: { uOcclusion: { value: occlusion }, uIrradiance: { value: irradiance }, uUnit: unit, uUseOcclusion: { value: true } },
    collect,
    begin() {
      uniforms.uFootprintCount.value = 0;
    },
    render(renderer: THREE.WebGLRenderer) {
      renderer.setRenderTarget(target);
      uniforms.uOcclude.value = this.enabled;
      uniforms.uOcclusionAxes.value = this.axes;
      uniforms.uContactShadow.value = this.contactShadow;
      uniforms.uWorldFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      renderer.render(quad, camera);
    },
    dispose() {
      quad.geometry.dispose();
      quad.material.dispose();
      target.dispose();
    },
  };
}
