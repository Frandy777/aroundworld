import * as THREE from 'three';
import { isShadedSurface, SURFACE_GLSL, type GBuffer } from './gbuffer';
import { emissivePatches, type Patch } from './emissive-patches';
import { SurfaceMaterial } from './materials';
import { LOCAL_GLSL, LOCAL_UNIFORMS, type LocalVolume } from './local-volume';
import { LIGHT_SPACE_GLSL } from './night-lights';
import { SURFACE_UNIFORMS } from './toon';

export function createEmitters(g: GBuffer, camera: THREE.OrthographicCamera, unit: THREE.IUniform<number>, texel: THREE.Vector2) {
  const minReach = 0.07, maxReach = 2.8, stride = 12, night = { value: 0 };
  const quad = new THREE.PlaneGeometry(2, 2), geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  function allocate(count: number) {
    const data = new THREE.InstancedInterleavedBuffer(new Float32Array(count * stride), stride).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('source', new THREE.InterleavedBufferAttribute(data, 4, 0));
    geometry.setAttribute('axis', new THREE.InterleavedBufferAttribute(data, 4, 4));
    geometry.setAttribute('power', new THREE.InterleavedBufferAttribute(data, 4, 8));
    return data;
  }
  let instances = allocate(256);
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, transparent: true, blending: THREE.AdditiveBlending,
    premultipliedAlpha: true, depthTest: false, depthWrite: false,
    uniforms: {
      ...LOCAL_UNIFORMS,
      uDepth: { value: g.depth }, uGeometry: { value: g.geometry }, uSurface: { value: g.surface },
      uNight: night, uUnit: unit, uSpan: { value: camera.far - camera.near }, uTexel: { value: texel },
    },
    vertexShader: /* glsl */`
      in vec4 source, axis, power;
      uniform vec2 uTexel;
      uniform float uUnit, uNight;
      flat out vec4 light, disk;
      flat out vec3 flux;
      void main() {
        float fade = mix(power.w, 1., uNight);
        float reach = min(${maxReach}, source.w * sqrt(fade));
        if (reach < ${minReach}) {
          gl_Position = vec4(2., 2., 0., 1.);
          return;
        }
        vec3 center = (projectionMatrix * viewMatrix * vec4(source.xyz, 1.)).xyz;
        vec3 n = mat3(viewMatrix) * axis.xyz;
        light = vec4(center * 0.5 + 0.5, reach);
        disk = vec4(n, axis.w);
        flux = power.rgb * (3.45 * uNight * fade);
        // The disk cannot send light back through its own plane.
        vec2 limit = sqrt(max(vec2(0.), 1. - n.xy * n.xy));
        vec2 extent = mix(limit, vec2(1.), step(vec2(0.), n.xy * position.xy));
        vec2 offset = reach * extent * position.xy * uTexel / uUnit;
        gl_Position = vec4(center.xy + 2. * offset, 0., 1.);
      }`,
    fragmentShader: /* glsl */`
      ${SURFACE_GLSL}
      ${LIGHT_SPACE_GLSL}
      uniform highp sampler2D uDepth, uGeometry, uSurface;
      ${LOCAL_GLSL}
      flat in vec4 light, disk;
      flat in vec3 flux;
      layout(location = 0) out vec4 maskOut;
      layout(location = 1) out vec4 irradianceOut;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        vec3 position = vec3(gl_FragCoord.xy * uTexel, texelFetch(uDepth, pixel, 0).r);
        vec3 delta = lightDelta(position, light.xyz);
        float d2 = dot(delta, delta);
        float r2 = d2 / (light.w * light.w);
        if (r2 >= 1.) discard;
        float inv = inversesqrt(d2 + 0.009 + 0.13 * disk.w);
        float exitCos = -dot(disk.xyz, delta) * inv;
        if (exitCos <= 0.) discard;
        int key = surfaceKey(texelFetch(uSurface, pixel, 0));
        if (key == 0 || (key & (ROLE_MASK | FLAT)) != 0 || (key & MAT_MASK) == LAMP) discard;
        vec3 n = octDecode(texelFetch(uGeometry, pixel, 0).xy);
        // A small receiver-side wrap lights the frame without putting
        // a highlight at the center of a coplanar emissive window.
        float rim = min(0.065, 0.26 * sqrt(disk.w));
        float cosine = min(1., (rim + dot(n, delta)) * inv);
        if (cosine <= 0.) discard;
        // The disk's projected solid angle stays finite even on the sill.
        float form = exitCos * cosine / (0.055 + disk.w + 3.141593 * d2);
        float falloff = 1. - smoothstep(0.12, 1., r2);
        // Visibility can only reduce this patch's contribution.
        float maxIrradiance = max(flux.r, max(flux.g, flux.b)) * (form * falloff);
        if (maxIrradiance < 0.001) discard;
        maskOut = vec4(0.);
        // An emitting surface is already integrated over many patches.
        // Trace its samples independently, then filter on the receiver.
        float visibility = localVisibility(position, n, delta, disk.xyz * 1.38, 0.85, 0.);
        irradianceOut = vec4(flux * (form * falloff * visibility), 0.);
      }`,
  }));
  mesh.frustumCulled = false;

  const sphere = new THREE.Sphere(), basis = new THREE.Matrix3();
  const pos = new THREE.Vector3(), n = new THREE.Vector3(), color = new THREE.Color();
  // A camera move changes only the projection. Share the integrated surface
  // across clones and repack a mesh only when its pose or tint changes.
  let frame = 0, active = true;
  const placed = new WeakMap<THREE.Mesh, {
    patches: Patch[]; transform: THREE.Matrix4; tint: THREE.Color; floor: number; data: Float32Array;
    packedFrame: number; offset: number; reach?: Uint32Array;
  }>();
  function place(node: THREE.Mesh, patches: Patch[], tint: THREE.Color, floor: number, volume: LocalVolume) {
    let block = placed.get(node);
    const precomputeReach = volume.warming && !block;
    if (!block || block.patches !== patches) {
      block = {
        patches, transform: new THREE.Matrix4(), tint: new THREE.Color(), floor: -1,
        data: new Float32Array(patches.length * stride), packedFrame: -1, offset: -1,
      };
      placed.set(node, block);
    } else if (block.transform.equals(node.matrixWorld) && block.tint.equals(tint) && block.floor === floor) {
      if (volume.enabled) block.reach ??= volume.emitterReach(block.data, stride, minReach, maxReach);
      return block;
    }
    block.offset = -1;
    block.reach = undefined;
    block.transform.copy(node.matrixWorld);
    block.tint.copy(tint);
    block.floor = floor;
    const data = block.data;
    basis.getNormalMatrix(node.matrixWorld);
    const det = Math.abs(node.matrixWorld.determinant());
    let i = 0;
    for (const patch of patches) {
      pos.copy(patch.center).applyMatrix4(node.matrixWorld).toArray(data, i);
      n.copy(patch.normal).applyMatrix3(basis);
      // A scaled or unfolding model changes its emitting area as well as its position.
      const scale = det * n.length();
      n.normalize().toArray(data, i + 4);
      data[i + 7] = patch.area * scale;
      data[i + 8] = patch.flux.x * tint.r * scale;
      data[i + 9] = patch.flux.y * tint.g * scale;
      data[i + 10] = patch.flux.z * tint.b * scale;
      data[i + 11] = floor;
      // Truncate the inverse-square tail at a fixed energy, so pin lights use small quads.
      data[i + 3] = 7.6 * Math.sqrt(Math.max(data[i + 8], data[i + 9], data[i + 10]));
      i += stride;
    }
    // Keep the first reach calculation off the cold rasterizer's frame.
    if (precomputeReach) block.reach = volume.emitterReach(data, stride, minReach, maxReach);
    return block;
  }
  function outside(center: THREE.Vector3, radius: number) {
    center.project(camera).multiplyScalar(0.5).addScalar(0.5);
    return Math.abs(center.x - 0.5) > 0.5 + radius * texel.x / unit.value ||
      Math.abs(center.y - 0.5) > 0.5 + radius * texel.y / unit.value;
  }
  function collect(node: THREE.Object3D, volume: LocalVolume) {
    if (!active || (!night.value && !volume.warming) || !(node instanceof THREE.Mesh)) return;
    const m = node.material, shape = node.geometry;
    if (!(m instanceof SurfaceMaterial) || !m.visible || !m.opacity) return;
    if (!isShadedSurface(m.uniforms.uKey.value) || !m.uniforms.uSwitch.value) return;
    const patches = emissivePatches(shape, m);
    if (!patches) return;
    if (!shape.boundingSphere) shape.computeBoundingSphere();
    sphere.copy(shape.boundingSphere).applyMatrix4(node.matrixWorld);
    if (outside(sphere.center, sphere.radius + maxReach)) return;
    color.copy(m.emissive).multiplyScalar(m.uniforms.uEmissiveIntensity.value * (m.transparent ? m.opacity : 1));
    const block = place(node, patches, color, m.uniforms.uEmitFloor.value, volume);
    const { data } = block;
    if (block.reach) volume.includeReach(block.reach);
    else if (volume.enabled) for (let i = 0; i < data.length; i += stride) {
      const r = Math.min(maxReach, data[i + 3]);
      if (r >= minReach) volume.include(data[i], data[i + 1], data[i + 2], r);
    }
    if (!night.value && !volume.prepareLights) return;
    const offset = geometry.instanceCount * stride;
    if (offset + data.length > instances.array.length) {
      geometry.dispose();
      const larger = allocate(THREE.MathUtils.ceilPowerOfTwo((offset + data.length) / stride));
      larger.array.set(instances.array);
      instances = larger;
    }
    // Keep the original accumulation order. After even one culled frame another
    // mesh may have occupied this range, even if the offset now matches again.
    if (block.packedFrame !== frame - 1 || block.offset !== offset) {
      instances.array.set(data, offset);
      instances.addUpdateRange(offset, data.length);
      block.offset = offset;
    }
    // Prewarming fills the CPU buffer without uploading it. Even unchanged
    // patches must be sent on the first lit frame.
    block.packedFrame = night.value ? frame : -1;
    geometry.instanceCount += patches.length;
  }
  return {
    collect,
    get count() { return geometry.instanceCount; },
    compile(renderer: THREE.WebGLRenderer) {
      renderer.compile(mesh, camera);
    },
    begin(enabled: boolean) {
      active = enabled;
      frame++;
      instances.clearUpdateRanges();
      geometry.instanceCount = 0;
      night.value = enabled ? THREE.MathUtils.smoothstep(SURFACE_UNIFORMS.uLamp.value, 0.12, 1) : 0;
    },
    render(renderer: THREE.WebGLRenderer) {
      if (!night.value) geometry.instanceCount = 0;
      if (!geometry.instanceCount) return;
      if (instances.updateRanges.length) instances.needsUpdate = true;
      renderer.render(mesh, camera);
    },
    dispose() {
      geometry.dispose();
      quad.dispose();
      mesh.material.dispose();
    },
  };
}
