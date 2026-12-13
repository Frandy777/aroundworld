import * as THREE from 'three';
import { renderTarget, type GBuffer } from './gbuffer';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

// Covers all fixtures even with a full board of four-lamp cottages and all landmarks upgraded.
const MAX_LIGHTS = 576;
const GRID_SIDE = 8, CELL_COUNT = GRID_SIDE * GRID_SIDE;

// The same projected sources feed the opaque light quads and the few forward glass surfaces.
// Glass cannot sample the depth texture it's using for depth testing.
export const FORWARD_LIGHTS = {
  uSources: { value: null as THREE.DataTexture | null },
  uCells: { value: null as THREE.DataTexture | null },
  uSourceCount: { value: 0 },
  uTexel: { value: new THREE.Vector2() },
  uUnit: { value: 1 },
  uSpan: { value: 1 },
};

export type NightLights = ReturnType<typeof createNightLights>;

const LAMP_GLSL = /* glsl */`
  uniform vec2 uTexel;
  uniform float uUnit, uSpan;

  vec3 lampDelta(vec3 position, vec3 source) {
    // Orthographic depth is linear. Reconstruct the vector in the normal buffer's view space.
    return vec3((source.xy - position.xy) / uTexel * uUnit, (position.z - source.z) * uSpan);
  }
  bool isStrip(vec4 beam) { return beam.w < 0. && dot(beam.xyz, beam.xyz) > 0.; }
  vec3 closestOffset(vec4 beam, vec3 delta) {
    return isStrip(beam) ? beam.xyz * clamp(-dot(delta, beam.xyz) / dot(beam.xyz, beam.xyz), -1., 1.) : vec3(0.);
  }
  vec3 lampResponse(Toon m, vec3 albedo, vec3 normal, vec3 delta, vec4 beam, float radius) {
    float d2 = dot(delta, delta), r2 = d2 / (radius * radius);
    if (r2 >= 1.) return vec3(0.);
    // Offset flush-mounted strips slightly away from the wall for diffuse illumination.
    float standOff = isStrip(beam) ? 0.18 * radius : 0.;
    float invD = inversesqrt(max(0.00001, d2 + standOff * standOff));
    vec3 L = delta * invD;
    float facing = min(1., dot(normal, L) + standOff * invD);
    if (facing <= 0.) return vec3(0.);
    float cone = beam.w < 0. ? 1. : smoothstep(beam.w, mix(beam.w, 1., 0.66), dot(beam.xyz, -L));
    float falloff = (1. - r2) * (1. - r2) / (1. + 3. * r2);
    // Hard diffuse bands would stack into rings under overlapping lamps.
    vec3 direction = delta * inversesqrt(max(1e-6, d2));
    float ndl = dot(normal, direction);
    vec3 dye = mix(m.shadowTint, m.highlightTint, clamp(ndl, 0., 1.));
    vec3 diffuse = (0.04 + 0.62 * sqrt(albedo)) * dye * (1. - 0.25 * m.metallic);
    return (diffuse + specular(m, albedo, normal, direction, ndl)) * facing * falloff * cone;
  }
`;

export const FORWARD_LAMPS_GLSL = /* glsl */`
  ${LAMP_GLSL}
  uniform highp sampler2D uSources;
  uniform highp usampler2D uCells;
  uniform int uSourceCount;
  vec3 forwardLamps(Toon m, vec3 albedo, vec3 normal) {
    if (uSourceCount == 0) return vec3(0.);
    vec3 position = vec3(gl_FragCoord.xy * uTexel, gl_FragCoord.z);
    ivec2 cell = ivec2(position.xy * ${GRID_SIDE}.);
    int column = cell.y * ${GRID_SIDE} + cell.x;
    int count = int(texelFetch(uCells, ivec2(column, 0), 0).r);
    vec3 light = vec3(0.);
    for (int row = 1; row <= count; ++row) {
      int i = int(texelFetch(uCells, ivec2(column, row), 0).r);
      vec4 lamp = texelFetch(uSources, ivec2(0, i), 0);
      vec3 delta = lampDelta(position, lamp.xyz);
      // Power.w bounds the entire segment, so distant strips need just two reads.
      vec4 power = texelFetch(uSources, ivec2(1, i), 0);
      if (dot(delta, delta) >= power.w) continue;
      vec4 beam = texelFetch(uSources, ivec2(2, i), 0);
      light += power.rgb * lampResponse(m, albedo, normal, delta + closestOffset(beam, delta), beam, lamp.w);
    }
    return light;
  }
`;

export function createNightLights(g: GBuffer, camera: THREE.OrthographicCamera, unit: THREE.IUniform<number>, texel: THREE.Vector2) {
  const target = renderTarget(2);
  const [reflected, core] = target.textures;
  const quad = new THREE.PlaneGeometry(2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  const data = new Float32Array(MAX_LIGHTS * 12);
  const instances = new THREE.InstancedInterleavedBuffer(data, 12).setUsage(THREE.DynamicDrawUsage);
  const source = new THREE.InterleavedBufferAttribute(instances, 4, 0);
  const power = new THREE.InterleavedBufferAttribute(instances, 4, 4);
  const axis = new THREE.InterleavedBufferAttribute(instances, 4, 8);
  geometry.setAttribute('source', source);
  geometry.setAttribute('power', power);
  geometry.setAttribute('axis', axis);
  const sources = new THREE.DataTexture(data, 3, MAX_LIGHTS, THREE.RGBAFormat, THREE.FloatType);
  // Each screen cell has a count followed by indices in draw order. No per-cell light limit
  // or reordering of overlapping fixtures as the camera crosses a cell boundary.
  const indices = new Uint16Array(CELL_COUNT * (MAX_LIGHTS + 1));
  const cells = new THREE.DataTexture(indices, CELL_COUNT, MAX_LIGHTS + 1, THREE.RedIntegerFormat, THREE.UnsignedShortType);
  cells.needsUpdate = true;
  FORWARD_LIGHTS.uSources.value = sources;
  FORWARD_LIGHTS.uCells.value = cells;
  FORWARD_LIGHTS.uTexel.value = texel;
  FORWARD_LIGHTS.uSpan.value = camera.far - camera.near;

  const lamps = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, transparent: true, blending: THREE.AdditiveBlending,
    premultipliedAlpha: true, depthTest: false, depthWrite: false,
    uniforms: {
      ...SURFACE_UNIFORMS, ...FORWARD_LIGHTS,
      uDepth: { value: g.depth }, uSurface: { value: g.surface }, uGeometry: { value: g.geometry },
    },
    vertexShader: /* glsl */`
      in vec4 source, axis, power;
      uniform vec2 uTexel;
      uniform float uUnit;
      flat out vec4 lamp, beam;
      flat out vec3 radiance;
      void main() {
        lamp = source;
        radiance = power.rgb;
        beam = axis;
        vec2 reach = vec2(max(source.w, uUnit));
        if (axis.w < 0.) reach += abs(axis.xy);
        vec2 uv = source.xy + position.xy * reach * uTexel / uUnit;
        gl_Position = vec4(uv * 2. - 1., 0., 1.);
      }`,
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      ${LAMP_GLSL}
      uniform highp sampler2D uDepth, uSurface, uGeometry;
      flat in vec4 lamp, beam;
      flat in vec3 radiance;
      layout(location = 0) out vec4 reflectedOut;
      layout(location = 1) out vec4 coreOut;

      float visibility(vec3 position, vec3 target) {
        // Only the nearest surface is available. Ignore distant foreground silhouettes and the lamp housing.
        float visible = 1.;
        float bias = max(0.035, 1.6 * uUnit);
        for (int i = 1; i <= 4; i++) {
          vec3 at = mix(position, target, float(i) * 0.17);
          if (any(notEqual(at.xy, clamp(at.xy, 0., 1.)))) break;
          float gap = (at.z - texture(uDepth, at.xy).r) * uSpan;
          float block = smoothstep(bias, 2. * bias, gap) * (1. - smoothstep(0.34, 0.62, gap));
          visible *= 1. - 0.68 * block;
        }
        return visible;
      }
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec3 position = vec3(gl_FragCoord.xy * uTexel, texelFetch(uDepth, pixel, 0).r);
        vec3 delta = lampDelta(position, lamp.xyz);
        Surface surface = readSurface(texelFetch(uSurface, pixel, 0), texelFetch(uGeometry, pixel, 0));
        int key = surface.key;
        vec3 normal = surface.normal;
        float core = 0.;
        if (isStrip(beam)) {
          // Filter the projected core over one pixel even when the strip is narrower.
          float t = clamp(-dot(delta.xy, beam.xy) / max(dot(beam.xy, beam.xy), 1.e-8), -1., 1.);
          vec3 p = (delta + t * beam.xyz) / uUnit;
          float width = 0.016 / uUnit;
          float edge = 0.5 * max(0., width - 1.);
          float coverage = 1. - smoothstep(edge, edge + 1., length(p.xy));
          // A grazing face can span many depth samples within one pixel of the strip.
          float gap = normal.z > 0. ? max(p.z, dot(p, normal)) : p.z;
          core = 3. * min(1., 2. * width) * coverage * smoothstep(-0.8, -0.1, gap);
        }
        vec3 light = vec3(0.);
        vec3 offset = closestOffset(beam, delta);
        int role = key & ROLE_MASK;
        if (key > 0 && (key & FLAT) == 0 && role != OCEAN && role != LETTER && length(delta + offset) < lamp.w) {
          light = lampResponse(materialOf(key), surface.albedo, normal, delta + offset, beam, lamp.w);
          if (any(greaterThan(light, vec3(0.)))) {
            light *= visibility(position, lamp.xyz + offset * vec3(uTexel / uUnit, -1. / uSpan));
          }
        }
        if (core == 0. && all(equal(light, vec3(0.)))) discard;
        reflectedOut = vec4(radiance * light, 0.);
        coreOut = vec4(radiance * core, 0.);
      }`,
  }));
  lamps.frustumCulled = false;
  const pos = new THREE.Vector3(), dir = new THREE.Vector3(), scale = new THREE.Vector3();
  const basis = new THREE.Matrix3();
  function collect(node: THREE.Object3D) {
    const i = geometry.instanceCount;
    if (i >= MAX_LIGHTS) return;
    const { rgb, direction, cutoff, halfSegment } = node.userData.awLight;
    // The checkpoint alternates its red and blue lenses by collapsing their height.
    scale.setFromMatrixScale(node.matrixWorld);
    const radius = node.userData.awLight.radius * Math.min(scale.x, scale.y, scale.z);
    if (radius < unit.value && (!halfSegment || !radius)) return;
    pos.setFromMatrixPosition(node.matrixWorld).project(camera).multiplyScalar(0.5).addScalar(0.5);
    // Omnidirectional lights reuse the spot axis for the vector from midpoint to end (zero for points).
    if (halfSegment) {
      dir.fromArray(halfSegment).applyMatrix3(basis.setFromMatrix4(node.matrixWorld))
        .applyMatrix3(basis.setFromMatrix4(camera.matrixWorldInverse));
    } else dir.setScalar(0);
    const reach = Math.max(radius, unit.value);
    const dx = (reach + Math.abs(dir.x)) / unit.value * texel.x;
    const dy = (reach + Math.abs(dir.y)) / unit.value * texel.y;
    if (Math.abs(pos.x - 0.5) > 0.5 + dx || Math.abs(pos.y - 0.5) > 0.5 + dy) return;
    const x0 = Math.max(0, Math.floor((pos.x - dx) * GRID_SIDE)), x1 = Math.min(GRID_SIDE - 1, Math.floor((pos.x + dx) * GRID_SIDE));
    const y0 = Math.max(0, Math.floor((pos.y - dy) * GRID_SIDE)), y1 = Math.min(GRID_SIDE - 1, Math.floor((pos.y + dy) * GRID_SIDE));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const cell = y * GRID_SIDE + x;
      const row = ++indices[cell];
      indices[row * CELL_COUNT + cell] = i;
    }
    if (direction) dir.fromArray(direction).transformDirection(node.matrixWorld).transformDirection(camera.matrixWorldInverse);
    source.setXYZW(i, pos.x, pos.y, pos.z, radius);
    power.setXYZW(i, rgb[0], rgb[1], rgb[2], (radius + (halfSegment ? dir.length() : 0)) ** 2);
    axis.setXYZW(i, dir.x, dir.y, dir.z, cutoff ?? -1);
    geometry.instanceCount++;
  }

  return {
    target, reflected, core, count: FORWARD_LIGHTS.uSourceCount,
    render(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
      geometry.instanceCount = 0;
      indices.fill(0, 0, CELL_COUNT);
      if (SURFACE_UNIFORMS.uLamp.value > 0.12) scene.traverseVisible((o) => {
        if (o.userData.awLight) collect(o);
      });
      FORWARD_LIGHTS.uSourceCount.value = geometry.instanceCount;
      FORWARD_LIGHTS.uUnit.value = unit.value;
      if (geometry.instanceCount === 0) return;
      cells.needsUpdate = sources.needsUpdate = instances.needsUpdate = true;
      renderer.setRenderTarget(target);
      renderer.render(lamps, camera);
    },
    dispose() {
      for (const resource of [target, sources, cells, geometry, quad, lamps.material]) resource.dispose();
    },
  };
}
