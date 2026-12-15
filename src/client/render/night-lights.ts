import * as THREE from 'three';
import { mirrorPass, renderTarget, type GBuffer } from './gbuffer';
import { SEA_Y } from './layout';
import { LOCAL_GLSL, LOCAL_UNIFORMS, type LocalVolume } from './local-volume';
import { updateRgbaRows } from './textures';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';

// Covers all fixtures even with a full board of four-lamp cottages and all landmarks upgraded.
const MAX_LIGHTS = 576;
const GRID_SIDE = 8, CELL_COUNT = GRID_SIDE * GRID_SIDE;
// Pack the counts and first 63 entries of every cell into one RGBA row
// so a typical view needs just one short upload of the cell list.
const CELL_ROW_WIDTH = CELL_COUNT * 64 / 4;

// The same projected sources feed the opaque light quads and the few forward glass surfaces.
// Glass cannot sample the depth texture it's using for depth testing.
export const FORWARD_LIGHTS = {
  ...LOCAL_UNIFORMS,
  uSources: { value: null as THREE.DataTexture | null },
  uCells: { value: null as THREE.DataTexture | null },
  uSourceCount: { value: 0 },
  uTexel: { value: new THREE.Vector2() },
  uUnit: { value: 1 },
  uSpan: { value: 1 },
};

export type NightLights = ReturnType<typeof createNightLights>;

export const LIGHT_SPACE_GLSL = /* glsl */`
  uniform vec2 uTexel;
  uniform float uUnit, uSpan;

  vec3 lightDelta(vec3 position, vec3 source) {
    // Orthographic depth is linear. Reconstruct the vector in the normal buffer's view space.
    return vec3((source.xy - position.xy) / uTexel * uUnit, (position.z - source.z) * uSpan);
  }
`;

const LAMP_GLSL = /* glsl */`
  ${LIGHT_SPACE_GLSL}
  ${LOCAL_GLSL}
  bool isStrip(vec4 beam) { return beam.w < 0. && dot(beam.xyz, beam.xyz) > 0.; }
  vec3 closestOffset(vec4 beam, vec3 delta) {
    return isStrip(beam) ? beam.xyz * clamp(-dot(delta, beam.xyz) / dot(beam.xyz, beam.xyz), -1., 1.) : vec3(0.);
  }
  float lampVisibility(vec3 position, vec3 normal, vec3 delta, vec4 beam, float radius) {
    // Match the stand-off in the lighting model for strips mounted flush on a facade.
    vec3 bias = isStrip(beam) ? normal * 1.4 : vec3(0.);
    float aperture = beam.w < 0. ? 0. : min(1.5, radius * 0.70);
    return localVisibility(position, normal, delta, bias, clamp(1. + radius, 1.4, 3.2), aperture);
  }
  vec3 lampResponse(Toon m, vec3 albedo, vec3 normal, vec3 delta, vec4 beam, float radius, out vec3 scatter) {
    scatter = vec3(0.);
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
    scatter = diffuse * facing * falloff * cone;
    return (diffuse + specular(m, albedo, normal, direction, ndl)) * facing * falloff * cone;
  }
`;

export const FORWARD_LAMPS_GLSL = /* glsl */`
  ${LAMP_GLSL}
  uniform highp sampler2D uSources;
  uniform highp usampler2D uCells;
  uniform int uSourceCount;
  int cellEntry(int column, int row) {
    int index = (row * ${CELL_COUNT} + column) / 4;
    ivec2 p = ivec2(index % ${CELL_ROW_WIDTH}, index / ${CELL_ROW_WIDTH});
    return int(texelFetch(uCells, p, 0)[column & 3]);
  }
  vec3 forwardLamps(Toon m, vec3 albedo, vec3 normal) {
    if (uSourceCount == 0) return vec3(0.);
    vec3 position = vec3(gl_FragCoord.xy * uTexel, gl_FragCoord.z);
    ivec2 cell = ivec2(position.xy * ${GRID_SIDE}.);
    int column = cell.y * ${GRID_SIDE} + cell.x;
    int count = cellEntry(column, 0);
    vec3 light = vec3(0.);
    for (int row = 1; row <= count; ++row) {
      int i = 3 * cellEntry(column, row);
      vec4 lamp = texelFetch(uSources, ivec2(i, 0), 0);
      vec3 delta = lightDelta(position, lamp.xyz);
      // Power.w bounds the entire segment, so distant strips need just two reads.
      vec4 power = texelFetch(uSources, ivec2(i + 1, 0), 0);
      if (dot(delta, delta) >= power.w) continue;
      vec4 beam = texelFetch(uSources, ivec2(i + 2, 0), 0);
      vec3 scatter;
      delta += closestOffset(beam, delta);
      vec3 response = lampResponse(m, albedo, normal, delta, beam, lamp.w, scatter);
      if (any(greaterThan(response, vec3(0.)))) light += power.rgb * response * lampVisibility(position, normal, delta, beam, lamp.w);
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
  // Both the instanced quads and the forward glass read the same three texels.
  const records = new THREE.BufferAttribute(data, 4);
  // Each screen cell has a count followed by indices in draw order. No per-cell light limit
  // or reordering of overlapping fixtures as the camera crosses a cell boundary.
  const rows = Math.ceil(CELL_COUNT * (MAX_LIGHTS + 1) / (4 * CELL_ROW_WIDTH));
  const indices = new Uint16Array(4 * CELL_ROW_WIDTH * rows);
  function lightView() {
    const sources = new THREE.DataTexture(new Float32Array(data.length), 3 * MAX_LIGHTS, 1, THREE.RGBAFormat, THREE.FloatType);
    const cells = new THREE.DataTexture(new Uint16Array(indices.length), CELL_ROW_WIDTH, rows, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
    cells.needsUpdate = sources.needsUpdate = true;
    return { sources, cells };
  }
  const mainData = lightView(), mirrorData = lightView();
  const textures = [mainData.sources, mainData.cells, mirrorData.sources, mirrorData.cells];
  FORWARD_LIGHTS.uSources.value = mainData.sources;
  FORWARD_LIGHTS.uCells.value = mainData.cells;
  FORWARD_LIGHTS.uTexel.value = texel;
  FORWARD_LIGHTS.uSpan.value = camera.far - camera.near;

  const lamps = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, transparent: true, blending: THREE.AdditiveBlending,
    premultipliedAlpha: true, depthTest: false, depthWrite: false,
    uniforms: {
      ...SURFACE_UNIFORMS, ...FORWARD_LIGHTS, uMirror: mirrorPass,
      uDepth: { value: g.depth }, uSurface: { value: g.surface }, uGeometry: { value: g.geometry },
    },
    vertexShader: /* glsl */`
      uniform highp sampler2D uSources;
      uniform vec2 uTexel;
      uniform float uUnit;
      flat out vec4 lamp, beam;
      flat out vec3 radiance;
      void main() {
        int i = 3 * gl_InstanceID;
        lamp = texelFetch(uSources, ivec2(i, 0), 0);
        radiance = texelFetch(uSources, ivec2(i + 1, 0), 0).rgb;
        beam = texelFetch(uSources, ivec2(i + 2, 0), 0);
        vec2 reach = vec2(max(lamp.w, uUnit));
        if (beam.w < 0.) reach += abs(beam.xy);
        vec2 uv = lamp.xy + position.xy * reach * uTexel / uUnit;
        gl_Position = vec4(uv * 2. - 1., 0., 1.);
      }`,
    fragmentShader: /* glsl */`
      ${TOON_GLSL}
      ${LAMP_GLSL}
      uniform highp sampler2D uDepth, uSurface, uGeometry;
      uniform bool uMirror;
      flat in vec4 lamp, beam;
      flat in vec3 radiance;
      layout(location = 0) out vec4 reflectedOut;
      layout(location = 1) out vec4 coreOut;

      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec3 position = vec3(gl_FragCoord.xy * uTexel, texelFetch(uDepth, pixel, 0).r);
        vec3 delta = lightDelta(position, lamp.xyz);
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
          if (uMirror && core > 0.) {
            float height = (uLocalFromClip * vec4(lamp.xyz * 2. - 1., 1.)).y + t * dot(beam.xyz, viewMatrix[1].xyz);
            if (height < ${SEA_Y}) core = 0.;
          }
        }
        vec3 light = vec3(0.), scatter = vec3(0.);
        vec3 offset = closestOffset(beam, delta);
        int role = key & ROLE_MASK;
        if (key > 0 && (key & FLAT) == 0 && role != OCEAN && role != LETTER && length(delta + offset) < lamp.w) {
          light = lampResponse(materialOf(key), surface.albedo, normal, delta + offset, beam, lamp.w, scatter);
          if (any(greaterThan(light, vec3(0.)))) {
            float visible = lampVisibility(position, normal, delta + offset, beam, lamp.w);
            light *= visible;
            scatter *= visible;
          }
        }
        if (core == 0. && all(equal(light, vec3(0.)))) discard;
        // Keep diffuse energy separate from view-dependent highlights.
        reflectedOut = vec4(radiance * light, dot(radiance * scatter, vec3(0.2126, 0.7152, 0.0722)));
        coreOut = vec4(radiance * core, 0.);
      }`,
  }));
  lamps.frustumCulled = false;
  const pos = new THREE.Vector3(), dir = new THREE.Vector3(), scale = new THREE.Vector3();
  const basis = new THREE.Matrix3();
  interface Fixture {
    center: THREE.Vector3;
    axis: THREE.Vector3;
    rgb: number[];
    radius: number;
    cutoff: number;
    strip: boolean;
  }
  const visible: Fixture[] = [];
  const main = new THREE.Frustum(), mirror = new THREE.Frustum(), projection = new THREE.Matrix4();
  const reach = new THREE.Sphere();
  let count = 0, night = false, reflecting = false;
  function project({ center, axis: worldAxis, rgb, radius, cutoff, strip }: Fixture, view: THREE.OrthographicCamera) {
    const i = geometry.instanceCount;
    if (i >= MAX_LIGHTS || (radius < unit.value && !strip)) return;
    pos.copy(center).project(view).multiplyScalar(0.5).addScalar(0.5);
    // The segment carries length as well as direction. Camera rotations preserve both.
    dir.copy(worldAxis).applyMatrix3(basis);
    const extent = Math.max(radius, unit.value);
    const dx = (extent + (strip ? Math.abs(dir.x) : 0)) / unit.value * texel.x;
    const dy = (extent + (strip ? Math.abs(dir.y) : 0)) / unit.value * texel.y;
    if (Math.abs(pos.x - 0.5) > 0.5 + dx || Math.abs(pos.y - 0.5) > 0.5 + dy) return;
    const x0 = Math.max(0, Math.floor((pos.x - dx) * GRID_SIDE)), x1 = Math.min(GRID_SIDE - 1, Math.floor((pos.x + dx) * GRID_SIDE));
    const y0 = Math.max(0, Math.floor((pos.y - dy) * GRID_SIDE)), y1 = Math.min(GRID_SIDE - 1, Math.floor((pos.y + dy) * GRID_SIDE));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const cell = y * GRID_SIDE + x;
      const row = ++indices[cell];
      indices[row * CELL_COUNT + cell] = i;
    }
    records.setXYZW(3 * i, pos.x, pos.y, pos.z, radius);
    records.setXYZW(3 * i + 1, rgb[0], rgb[1], rgb[2], (radius + (strip ? dir.length() : 0)) ** 2);
    records.setXYZW(3 * i + 2, dir.x, dir.y, dir.z, cutoff);
    geometry.instanceCount++;
  }

  return {
    target, reflected, core, textures, count: FORWARD_LIGHTS.uSourceCount,
    compile(renderer: THREE.WebGLRenderer) {
      renderer.compile(lamps, camera);
    },
    begin(reflectedView: THREE.OrthographicCamera | null) {
      count = 0;
      night = SURFACE_UNIFORMS.uLamp.value > 0.12;
      reflecting = reflectedView !== null;
      main.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      if (reflectedView) mirror.setFromProjectionMatrix(projection.multiplyMatrices(reflectedView.projectionMatrix, reflectedView.matrixWorldInverse));
    },
    collect(node: THREE.Object3D, volume: LocalVolume) {
      const light = node.userData.awLight;
      if (!light || (!night && !volume.warming)) return;
      // The checkpoint alternates its red and blue lenses by collapsing their height.
      scale.setFromMatrixScale(node.matrixWorld);
      const radius = light.radius * Math.min(scale.x, scale.y, scale.z);
      if (!radius || (radius < unit.value && !light.halfSegment)) return;
      reach.center.setFromMatrixPosition(node.matrixWorld);
      reach.radius = Math.max(radius, unit.value);
      if (light.halfSegment) reach.radius += dir.fromArray(light.halfSegment).applyMatrix3(basis.setFromMatrix4(node.matrixWorld)).length();
      if (!main.intersectsSphere(reach) && !(reflecting && mirror.intersectsSphere(reach))) return;
      volume.include(reach.center.x, reach.center.y, reach.center.z, reach.radius);
      if (!night) return;
      const fixture = visible[count++] ??= {
        center: new THREE.Vector3(), axis: new THREE.Vector3(), rgb: [], radius: 0, cutoff: -1, strip: false,
      };
      fixture.center.copy(reach.center);
      fixture.rgb = light.rgb;
      fixture.radius = radius;
      fixture.cutoff = light.cutoff ?? -1;
      fixture.strip = !!light.halfSegment;
      if (fixture.strip) fixture.axis.copy(dir);
      else if (light.direction) fixture.axis.fromArray(light.direction).transformDirection(node.matrixWorld);
      else fixture.axis.setScalar(0);
    },
    render(renderer: THREE.WebGLRenderer, view: THREE.OrthographicCamera) {
      geometry.instanceCount = 0;
      indices.fill(0, 0, CELL_COUNT);
      basis.setFromMatrix4(view.matrixWorldInverse);
      for (let i = 0; i < count; ++i) project(visible[i], view);
      FORWARD_LIGHTS.uSourceCount.value = geometry.instanceCount;
      FORWARD_LIGHTS.uUnit.value = unit.value;
      if (geometry.instanceCount === 0) return;
      const { sources, cells } = view === camera ? mainData : mirrorData;
      FORWARD_LIGHTS.uSources.value = sources;
      FORWARD_LIGHTS.uCells.value = cells;
      updateRgbaRows(sources, data, geometry.instanceCount * 12);
      let longest = 0;
      for (let i = 0; i < CELL_COUNT; i++) longest = Math.max(longest, indices[i]);
      updateRgbaRows(cells, indices, (longest + 1) * CELL_COUNT);
      renderer.setRenderTarget(target);
      renderer.render(lamps, view);
    },
    dispose() {
      // A restored context has no previous projection.
      for (const texture of textures) {
        texture.clearUpdateRanges();
        texture.image.data!.fill(0);
        texture.dispose();
      }
      for (const resource of [target, geometry, quad, lamps.material]) resource.dispose();
    },
  };
}
