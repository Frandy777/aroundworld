import * as THREE from 'three';
import { DENSITY } from './layout';
import { solidTranslation, type ShadowObject } from './shadow-batches';
import type { ShadowCasters } from './shadow-casters';
import { createRasterizer } from './voxelize';

// Each page covers 16³ cells at the model texel pitch. The board, islands
// and moving pieces fit inside [-128,128) × [-4,28) × [-64,64).
const WIDTH = 1024, WORDS = 256, PAGE_TEXELS = WORDS / 4;
const pageOrigin = new THREE.Vector3(128, 4, 64);
function storage(height: number) {
  const texture = new THREE.DataTexture(new Uint32Array(4 * WIDTH * height), WIDTH, height, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
  texture.needsUpdate = true;
  return texture;
}

// One bit per vertical page. The endpoints of a local ray both lie in
// the light's reach. Include a guard for the origin biases and the filter.
function heightMask(low: number, high: number) {
  const first = Math.floor(low) + pageOrigin.y, last = Math.floor(high) + pageOrigin.y;
  if (first > 31 || last < 0) return 0;
  return (-1 << Math.max(first, 0)) & (0xffffffff >>> Math.max(31 - last, 0));
}

// Baked tile foundations have separate geometry objects but identical vertices.
// Only translate complete stamps by whole pages, never a clipped border.
const interior = new THREE.Box3(pageOrigin.clone().negate(), new THREE.Vector3(128, 28, 64)).expandByScalar(-1);
function sameShape(a: THREE.BufferGeometry, b: THREE.BufferGeometry) {
  if (a === b) return true;
  const p = a.attributes.position, q = b.attributes.position;
  if (a.index !== b.index || !(p instanceof THREE.BufferAttribute && q instanceof THREE.BufferAttribute)
    || p.normalized || q.normalized || p.itemSize !== q.itemSize || p.array.length !== q.array.length) return false;
  for (let i = 0; i < p.array.length; i++) if (p.array[i] !== q.array[i]) return false;
  return true;
}

type Stamp = Map<number, Uint32Array>;
interface Page {
  slot: number;
  masks: Set<Uint32Array>;
}

export const LOCAL_UNIFORMS = {
  uLocalPages: { value: null as THREE.DataTexture | null },
  uLocalBits: { value: null as THREE.DataTexture | null },
  uLocalFromClip: { value: new THREE.Matrix4() },
  uLocalOcclusion: { value: true },
};

export function createLocalVolume() {
  const lookup = storage(256);
  let atlas = storage(1), allocated = 0;
  const pages = new Map<number, Page>(), dirty = new Set<number>();
  const masks: Uint32Array[] = [], free: number[] = [];
  const stamps = new Map<ShadowObject, Stamp>();
  const pending = new Set<ShadowObject>();
  const reach = new Uint32Array(256 * 128);
  let active = false;
  function needed({ min, max }: THREE.Box3) {
    const heights = heightMask(min.y, max.y);
    if (!heights) return false;
    const x0 = Math.max(0, Math.floor(min.x) + pageOrigin.x), x1 = Math.min(255, Math.floor(max.x) + pageOrigin.x);
    const z0 = Math.max(0, Math.floor(min.z) + pageOrigin.z), z1 = Math.min(127, Math.floor(max.z) + pageOrigin.z);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      if (reach[z * 256 + x] & heights) return true;
    }
    return false;
  }

  const stats = import.meta.env?.DEV ? { surfaces: 0, reused: 0, pending: 0, touched: 0, updated: 0, occupied: 0, capacity: 0 } : null;
  let stamp: Stamp;
  let lastId = -1, lastMask: Uint32Array;
  function attach(id: number) {
    let mask = stamp.get(id);
    if (mask) return mask;
    mask = masks.pop() ?? new Uint32Array(WORDS);
    stamp.set(id, mask);
    let page = pages.get(id);
    if (!page) {
      page = { slot: free.pop() ?? ++allocated, masks: new Set() };
      pages.set(id, page);
    }
    page.masks.add(mask);
    dirty.add(id);
    return mask.fill(0);
  }
  // A 4³ block and its positive border fit in one RGBA32UI texel (5³ = 125 bits).
  // Replicate shared corners so the GPU can filter across any block or page seam.
  function store(x: number, y: number, z: number, bit: number) {
    const px = (x >> 4) + pageOrigin.x, py = (y >> 4) + pageOrigin.y, pz = (z >> 4) + pageOrigin.z;
    if (px < 0 || px >= 256 || pz < 0 || pz >= 128 || py < 0 || py >= 32) return;
    const id = (py * 128 + pz) * 256 + px;
    if (lastId !== id) {
      lastId = id;
      lastMask = attach(id);
    }
    const block = ((z & 12) << 2) | (y & 12) | ((x & 12) >> 2);
    lastMask[block * 4 + (bit >> 5)] |= 1 << (bit & 31);
  }
  const rasterize = createRasterizer(DENSITY, (x, y, z) => {
    const sx = x & 3, sy = y & 3, sz = z & 3;
    for (let k = sz; k <= 4; k += 4) for (let j = sy; j <= 4; j += 4) for (let i = sx; i <= 4; i += 4) {
      store(x - i, y - j, z - k, i + 5 * j + 25 * k);
    }
  });

  const templates = new Map<string, ShadowObject>();
  const shapeOf = new WeakMap<ShadowObject, string>();
  function reuse(caster: ShadowObject) {
    const { mesh, bounds } = caster;
    if (!solidTranslation(mesh) || !interior.containsBox(bounds)) return false;
    const count = mesh.geometry.attributes.position.count;
    const shape = [count, Math.round((bounds.max.x - bounds.min.x) * DENSITY), Math.round((bounds.max.z - bounds.min.z) * DENSITY)].join();
    const previous = templates.get(shape);
    templates.set(shape, caster);
    shapeOf.set(caster, shape);
    if (!previous) return false;
    const a = mesh.matrixWorld.elements, b = previous.mesh.matrixWorld.elements;
    const x = a[12] - b[12], y = a[13] - b[13], z = a[14] - b[14];
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || !sameShape(mesh.geometry, previous.mesh.geometry)) return false;
    const offset = (y * 128 + z) * 256 + x;
    for (const [id, mask] of stamps.get(previous)!) attach(id + offset).set(mask);
    return true;
  }

  // Contributors must remain separable. Removing a token from the same
  // voxel as the pavement cannot erase the pavement underneath it.
  function detach(caster: ShadowObject) {
    const shape = shapeOf.get(caster);
    if (shape && templates.get(shape) === caster) templates.delete(shape);
    const old = stamps.get(caster);
    if (!old) return;
    for (const [id, mask] of old) {
      pages.get(id)!.masks.delete(mask);
      masks.push(mask);
      dirty.add(id);
    }
    old.clear();
  }

  const combined = new Uint32Array(WORDS);
  let reset = true;
  function upload() {
    if (allocated * PAGE_TEXELS + PAGE_TEXELS > atlas.image.width * atlas.image.height) {
      const previous = atlas;
      atlas = storage(THREE.MathUtils.ceilPowerOfTwo(Math.ceil((allocated + 1) * PAGE_TEXELS / WIDTH)));
      atlas.image.data!.set(previous.image.data!);
      previous.dispose();
      reset = true;
    }
    if (reset) {
      // Both textures are always bound together. Until that first draw
      // (possibly after a context restore), keep a full upload pending.
      atlas.onUpdate = () => { reset = false; };
      lookup.clearUpdateRanges();
      atlas.clearUpdateRanges();
    }
    const index = lookup.image.data!, bits = atlas.image.data!;
    let indices = 0, updated = 0;
    for (const id of dirty) {
      const page = pages.get(id)!;
      if (!page.masks.size) {
        free.push(page.slot);
        pages.delete(id);
        page.slot = 0;
      }
      if (index[id] !== page.slot) {
        index[id] = page.slot;
        if (!reset) lookup.addUpdateRange(id & ~3, 4);
        indices++;
      }
      if (!page.slot) continue;
      let first = true;
      for (const mask of page.masks) {
        if (first) combined.set(mask);
        else for (let i = 0; i < WORDS; i++) combined[i] |= mask[i];
        first = false;
      }
      const start = page.slot * WORDS;
      let i = 0;
      while (i < WORDS && bits[start + i] === combined[i]) i++;
      if (i === WORDS) continue;
      bits.set(combined, start);
      if (!reset) atlas.addUpdateRange(start, WORDS);
      updated++;
    }
    if (indices || reset) lookup.needsUpdate = true;
    if (updated || reset) atlas.needsUpdate = true;
    LOCAL_UNIFORMS.uLocalPages.value = lookup;
    LOCAL_UNIFORMS.uLocalBits.value = atlas;
    if (stats) {
      stats.touched = dirty.size;
      stats.updated = updated;
      stats.occupied = pages.size;
      stats.capacity = bits.length / WORDS;
    }
    dirty.clear();
  }

  return {
    stats, enabled: true, warming: false,
    begin(prewarm: boolean) {
      this.warming = this.enabled && prewarm;
      active = false;
      reach.fill(0);
    },
    include(x: number, y: number, z: number, radius: number) {
      if (!this.enabled) return;
      active = true;
      const r = radius + 4 / DENSITY;
      const heights = heightMask(y - r, y + r);
      const x0 = Math.max(0, Math.floor(x - r) + pageOrigin.x), x1 = Math.min(255, Math.floor(x + r) + pageOrigin.x);
      const z0 = Math.max(0, Math.floor(z - r) + pageOrigin.z), z1 = Math.min(127, Math.floor(z + r) + pageOrigin.z);
      for (let k = z0; k <= z1; k++) for (let i = x0; i <= x1; i++) reach[k * 256 + i] |= heights;
    },
    sync({ changed, removed, moving }: ShadowCasters) {
      if (stats) stats.surfaces = stats.reused = 0;
      for (const caster of removed) {
        pending.delete(caster);
        detach(caster);
        stamps.delete(caster);
      }
      // Evict the previous pose even outside the lit region. A static shell
      // stays cached across camera moves until the object actually changes.
      for (const caster of changed) {
        detach(caster);
        pending.add(caster);
      }
      // Budget only speculative work. Once lights contribute, every needed
      // shell (including the current moving pose) must be ready this frame.
      const mobile: ReadonlySet<ShadowObject> = moving;
      let budget = 0;
      if (active) for (const caster of pending) {
        if (!needed(caster.bounds) || (this.warming && mobile.has(caster))) continue;
        pending.delete(caster);
        stamp = stamps.get(caster) ?? new Map();
        stamps.set(caster, stamp);
        lastId = -1;
        if (!reuse(caster)) rasterize(caster);
        else if (stats) stats.reused++;
        if (stats) stats.surfaces++;
        if (this.warming && (budget += stamp.size + 2) >= 192) break;
      }
      if (stats) stats.pending = pending.size;
      upload();
    },
    project(camera: THREE.OrthographicCamera) {
      LOCAL_UNIFORMS.uLocalFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      LOCAL_UNIFORMS.uLocalOcclusion.value = this.enabled;
    },
    // A context loss keeps the CPU masks. A scene teardown also
    // discards the identities shared with the directional caster cache.
    clear() {
      templates.clear();
      stamps.clear();
      pending.clear();
      pages.clear();
      dirty.clear();
      masks.length = free.length = allocated = 0;
      lookup.image.data!.fill(0);
      atlas = storage(1);
      stamp = new Map();
      lastId = -1;
    },
    release() {
      lookup.dispose();
      atlas.dispose();
      LOCAL_UNIFORMS.uLocalPages.value = LOCAL_UNIFORMS.uLocalBits.value = null;
      reset = true;
    },
  };
}

export type LocalVolume = ReturnType<typeof createLocalVolume>;

export const LOCAL_GLSL = /* glsl */`
  uniform highp usampler2D uLocalPages, uLocalBits;
  uniform mat4 uLocalFromClip;
  uniform bool uLocalOcclusion;

  uint localPage(ivec3 cell) {
    ivec3 p = (cell >> 4) + ivec3(${pageOrigin.toArray().join(',')});
    if (any(lessThan(p, ivec3(0))) || any(greaterThanEqual(p, ivec3(256, 32, 128)))) return 0u;
    int id = (p.y * 128 + p.z) * 256 + p.x;
    return texelFetch(uLocalPages, ivec2((id >> 2) & 1023, id >> 12), 0)[id & 3];
  }

  float occupancy(ivec3 cell, uint page, vec3 f) {
    ivec3 block = (cell & 15) >> 2, corner = cell & 3;
    int code = int(page) * ${PAGE_TEXELS} + block.x + 4 * block.y + 16 * block.z;
    uvec4 bits = texelFetch(uLocalBits, ivec2(code & 1023, code >> 10), 0);
    if (!any(notEqual(bits, uvec4(0u)))) return 0.;
    // The eight corners span exactly 32 bits starting at this corner.
    int index = corner.x + 5 * corner.y + 25 * corner.z;
    int word = index >> 5, shift = index & 31;
    uint v = bits[word] >> shift;
    if (shift != 0) v |= bits[word + 1] << (32 - shift);
    uvec4 plane = uvec4(v) >> uvec4(0u, 1u, 5u, 6u);
    vec4 face = mix(vec4(plane & 1u), vec4((plane >> 25u) & 1u), f.z);
    vec2 row = mix(face.xy, face.zw, f.y);
    return mix(row.x, row.y, f.x);
  }

  float traceLocal(vec3 p, vec3 span) {
    vec3 width = abs(span);
    float stride = max(width.x, max(width.y, width.z));
    float steps = max(1., ceil(stride));
    vec3 inc = span / steps;
    float thickness = 0.;
    ivec3 block = ivec3(-1000000);
    uint page = 0u;
    for (int i = 0; i < int(steps); ++i) {
      vec3 point = p + (float(i) + 0.5) * inc;
      ivec3 cell = ivec3(floor(point));
      if (any(notEqual(cell >> 4, block))) {
        block = cell >> 4;
        page = localPage(cell);
      }
      if (page == 0u) continue;
      thickness += occupancy(cell, page, fract(point)) * (stride / steps);
      if (thickness > 1.05) break;
    }
    return smoothstep(0.12, 1.03, thickness);
  }

  // All input vectors are in the active camera's view space. Offset both
  // ends in model texels, independently of the camera's angle or zoom.
  float localVisibility(vec3 position, vec3 normal, vec3 delta, vec3 sourceBias, float housing, float aperture) {
    if (!uLocalOcclusion) return 1.;
    vec3 ray = delta * ${DENSITY}.;
    float distanceToLight = length(ray);
    if (distanceToLight <= 2.4) return 1.;
    vec3 world = (uLocalFromClip * vec4(position * 2. - 1., 1.)).xyz;
    mat3 view = mat3(viewMatrix);
    vec3 start = normal * 1.38;
    vec3 end = ray + sourceBias - ray * (housing / distanceToLight);
    vec3 p = world * ${DENSITY}. + start * view;
    vec3 span = (end - start) * view;
    float blocked = traceLocal(p, span);
    if (aperture > 0.) {
      // Project a symmetric set of taps onto the apparent light disk.
      // The tetrahedron stays fixed in the world as the camera turns.
      vec3 axis = (ray / distanceToLight) * view;
      const vec3 taps[4] = vec3[4](vec3(1,1,1), vec3(1,-1,-1), vec3(-1,1,-1), vec3(-1,-1,1));
      for (int i = 0; i < 4; i++) {
        vec3 offset = taps[i] - axis * dot(axis, taps[i]);
        blocked += traceLocal(p, span + offset * aperture);
      }
      blocked *= 0.2;
    }
    return 1. - smoothstep(2.4, 4., distanceToLight) * blocked;
  }
`;
