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

// In a block's 5³ shared corners, the bits for a rectangle are the
// intersection of three inclusive axis ranges. Each range takes four words.
function axisRanges(stride: number) {
  const ranges = new Uint32Array(5 * 5 * 4);
  for (let bit = 0; bit < 125; bit++) {
    const coordinate = Math.floor(bit / stride) % 5;
    for (let lo = 0; lo <= coordinate; lo++) for (let hi = coordinate; hi <= 4; hi++) {
      ranges[(5 * lo + hi) * 4 + (bit >> 5)] |= 1 << (bit & 31);
    }
  }
  return ranges;
}
const xRanges = axisRanges(1), yRanges = axisRanges(5), zRanges = axisRanges(25);
const rangeOffset = (base: number, lo: number, hi: number) =>
  (5 * Math.max(lo - base, 0) + Math.min(hi - base, 4)) * 4;

// One bit per vertical page. The endpoints of a local ray both lie in
// the light's reach. Include a guard for the origin biases and the filter.
function heightMask(low: number, high: number) {
  const first = Math.floor(low) + pageOrigin.y, last = Math.floor(high) + pageOrigin.y;
  if (first > 31 || last < 0) return 0;
  return (-1 << Math.max(first, 0)) & (0xffffffff >>> Math.max(31 - last, 0));
}

function markReach(target: Uint32Array, x: number, y: number, z: number, radius: number, columns?: number[]) {
  const r = radius + 4 / DENSITY;
  const heights = heightMask(y - r, y + r);
  if (!heights) return;
  const x0 = Math.max(0, Math.floor(x - r) + pageOrigin.x), x1 = Math.min(255, Math.floor(x + r) + pageOrigin.x);
  const z0 = Math.max(0, Math.floor(z - r) + pageOrigin.z), z1 = Math.min(127, Math.floor(z + r) + pageOrigin.z);
  for (let k = z0; k <= z1; k++) for (let i = x0; i <= x1; i++) {
    const index = k * 256 + i;
    if (columns && !target[index]) columns.push(index);
    target[index] |= heights;
  }
}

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
  uLocalSoft: { value: true },
};

export function createLocalVolume() {
  const lookup = new THREE.DataTexture(
    new Uint16Array(4 * WIDTH * 256), WIDTH, 256, THREE.RGBAIntegerFormat, THREE.UnsignedShortType,
  );
  let atlas = storage(1), allocated = 0;
  const pages = new Map<number, Page>(), dirty = new Set<number>();
  const masks: Uint32Array[] = [], free: number[] = [];
  const stamps = new Map<ShadowObject, Stamp>();
  const pending = new Set<ShadowObject>();
  const reach = new Uint32Array(256 * 128);
  const scratch = new Uint32Array(reach.length), columns: number[] = [];
  let active = false, placingEmitters = false, lightsPrepared = false, needsRepopulate = false;
  let warmupMs = 0;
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
  function blockOffset(x: number, y: number, z: number) {
    const px = (x >> 4) + pageOrigin.x, py = (y >> 4) + pageOrigin.y, pz = (z >> 4) + pageOrigin.z;
    if (px < 0 || px >= 256 || pz < 0 || pz >= 128 || py < 0 || py >= 32) return -1;
    const id = (py * 128 + pz) * 256 + px;
    if (lastId !== id) {
      lastId = id;
      lastMask = attach(id);
    }
    const block = ((z & 12) << 2) | (y & 12) | ((x & 12) >> 2);
    return block * 4;
  }
  function mark(bit: number) {
    lastMask[bit >> 5] |= 1 << (bit & 31);
  }
  function point(x: number, y: number, z: number) {
    const sx = x & 3, sy = y & 3, sz = z & 3;
    // Inside a page all copies share a mask. Moving one block back on
    // each axis puts the same point on its positive border.
    if ((x & 15) && (y & 15) && (z & 15)) {
      const offset = blockOffset(x, y, z);
      if (offset < 0) return;
      const bit = offset * 32 + sx + 5 * sy + 25 * sz;
      const dx = 128 - 4, dy = 4 * 128 - 20, dz = 16 * 128 - 100;
      mark(bit);
      if (!sx) mark(bit - dx);
      if (!sy) {
        mark(bit - dy);
        if (!sx) mark(bit - dy - dx);
      }
      if (!sz) {
        mark(bit - dz);
        if (!sx) mark(bit - dz - dx);
        if (!sy) {
          mark(bit - dz - dy);
          if (!sx) mark(bit - dz - dy - dx);
        }
      }
      return;
    }
    for (let k = sz; k <= 4; k += 4) for (let j = sy; j <= 4; j += 4) for (let i = sx; i <= 4; i += 4) {
      const offset = blockOffset(x - i, y - j, z - k), bit = i + 5 * j + 25 * k;
      if (offset >= 0) lastMask[offset + (bit >> 5)] |= 1 << (bit & 31);
    }
  }
  function rectangle(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    // Include the preceding block when the low edge lies on a shared corner.
    for (let z = (z0 - 1) & ~3; z <= z1; z += 4) {
      const iz = rangeOffset(z, z0, z1);
      for (let y = (y0 - 1) & ~3; y <= y1; y += 4) {
        const iy = rangeOffset(y, y0, y1);
        for (let x = (x0 - 1) & ~3; x <= x1; x += 4) {
          const ix = rangeOffset(x, x0, x1), offset = blockOffset(x, y, z);
          if (offset < 0) continue;
          for (let i = 0; i < 4; i++) lastMask[offset + i] |= xRanges[ix + i] & yRanges[iy + i] & zRanges[iz + i];
        }
      }
    }
  }
  const rasterize = createRasterizer(DENSITY, point, rectangle);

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
  const firstIndex = new Uint32Array(lookup.image.height), endIndex = new Uint32Array(lookup.image.height);
  // Existing slots survive atlas growth. Keep a full lookup upload pending
  // until its first bind after a format change or context restore.
  let fullLookup = true, fullAtlas = true;
  lookup.onUpdate = () => { fullLookup = false; };
  const atlasReady = () => { fullAtlas = false; };
  atlas.onUpdate = atlasReady;
  function upload() {
    if (allocated * PAGE_TEXELS + PAGE_TEXELS > atlas.image.width * atlas.image.height) {
      const previous = atlas;
      atlas = storage(THREE.MathUtils.ceilPowerOfTwo(Math.ceil((allocated + 1) * PAGE_TEXELS / WIDTH)));
      atlas.image.data!.set(previous.image.data!);
      previous.dispose();
      atlas.onUpdate = atlasReady;
      fullAtlas = true;
      // Zero denotes an empty page. Widen the lookup before a live slot would wrap to zero.
      if (allocated > 0xffff && lookup.type === THREE.UnsignedShortType) {
        lookup.dispose();
        lookup.clearUpdateRanges();
        lookup.image.data = new Uint32Array(lookup.image.data!);
        lookup.type = THREE.UnsignedIntType;
        fullLookup = true;
      }
    }
    const index = lookup.image.data!, bits = atlas.image.data!;
    // A new view can touch hundreds of disjoint texels in the same rows.
    // Keep single-texel edits for the few pages changed by moving actors.
    const bulk = fullAtlas || dirty.size >= lookup.image.height;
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
        if (!fullLookup && bulk) {
          const row = Math.floor(id / (4 * WIDTH));
          if (!endIndex[row] || id < firstIndex[row]) firstIndex[row] = id & ~3;
          endIndex[row] = Math.max(endIndex[row], (id | 3) + 1);
        } else if (!fullLookup) lookup.addUpdateRange(id & ~3, 4);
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
      if (!fullAtlas) atlas.addUpdateRange(start, WORDS);
      updated++;
    }
    if (indices && bulk && !fullLookup) {
      for (let row = 0; row < endIndex.length; row++) if (endIndex[row]) {
        lookup.addUpdateRange(firstIndex[row], endIndex[row] - firstIndex[row]);
        endIndex[row] = 0;
      }
    }
    if (indices || fullLookup) lookup.needsUpdate = true;
    if (updated || fullAtlas) atlas.needsUpdate = true;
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
    stats, enabled: true, soft: true, prepareLights: false,
    get warming() { return warmupMs > 0; },
    begin(budgetMs: number) {
      // Let the first placement of the light patches finish before starting
      // the cold rasterizer. Once lights contribute, no work can be deferred.
      placingEmitters = this.enabled && budgetMs > 0 && !this.warming && !stamps.size;
      warmupMs = this.enabled ? budgetMs : 0;
      active = false;
      reach.fill(0);
    },
    include(x: number, y: number, z: number, radius: number) {
      if (!this.enabled) return;
      active = true;
      markReach(reach, x, y, z, radius);
    },
    // Hundreds of patches on one facade often cover the same few columns.
    // Store their exact union, keeping moving emitters on the direct path.
    emitterReach(data: Float32Array, stride: number, minReach: number, maxReach: number) {
      for (let i = 0; i < data.length; i += stride) {
        const r = Math.min(maxReach, data[i + 3]);
        if (r >= minReach) markReach(scratch, data[i], data[i + 1], data[i + 2], r, columns);
      }
      const pairs = new Uint32Array(columns.length * 2);
      for (let i = 0; i < columns.length; i++) {
        const id = columns[i];
        pairs[2 * i] = id;
        pairs[2 * i + 1] = scratch[id];
        scratch[id] = 0;
      }
      columns.length = 0;
      return pairs;
    },
    includeReach(pairs: Uint32Array) {
      if (!this.enabled || !pairs.length) return;
      active = true;
      for (let i = 0; i < pairs.length; i += 2) reach[pairs[i]] |= pairs[i + 1];
    },
    sync(casters: ShadowCasters) {
      const { changed, removed, moving } = casters;
      if (stats) stats.surfaces = stats.reused = 0;
      if (!this.enabled) {
        if (stamps.size || pending.size || pages.size) {
          this.clear();
          upload();
        } else if (!LOCAL_UNIFORMS.uLocalPages.value || !LOCAL_UNIFORMS.uLocalBits.value) {
          // Keep valid integer textures bound to usampler2D uniforms even while local occlusion is off.
          upload();
        }
        needsRepopulate = true;
        if (stats) stats.pending = stats.touched = stats.updated = stats.occupied = 0;
        return;
      }
      if (needsRepopulate) {
        needsRepopulate = false;
        for (const caster of casters.all()) pending.add(caster);
      }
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
      // A wide island can fill 128 pages in the very first rasterization.
      // Start with smaller surfaces while the rasterizer is cold.
      if (placingEmitters) for (const caster of [...pending]) {
        const { min, max } = caster.bounds;
        if (max.x - min.x <= 4 && max.z - min.z <= 4) continue;
        pending.delete(caster);
        pending.add(caster);
      }
      // Limit only speculative work, between complete shells. Once lights
      // contribute, every needed pose must be ready this frame.
      const mobile: ReadonlySet<ShadowObject> = moving;
      const deadline = this.warming ? performance.now() + warmupMs : 0;
      let complete = active && !placingEmitters;
      if (complete) for (const caster of pending) {
        if (!needed(caster.bounds) || (this.warming && mobile.has(caster))) continue;
        pending.delete(caster);
        stamp = stamps.get(caster) ?? new Map();
        stamps.set(caster, stamp);
        lastId = -1;
        if (!reuse(caster)) rasterize(caster);
        else if (stats) stats.reused++;
        if (stats) stats.surfaces++;
        if (this.warming && performance.now() >= deadline) { complete = false; break; }
      }
      // Once a sweep finishes within budget, use the next daylight frame
      // to pack lamp and emitter data without competing with cold voxelization.
      this.prepareLights = this.warming && complete && !lightsPrepared;
      if (complete) lightsPrepared = true;
      if (stats) stats.pending = pending.size;
      upload();
    },
    project(camera: THREE.OrthographicCamera) {
      LOCAL_UNIFORMS.uLocalFromClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      LOCAL_UNIFORMS.uLocalOcclusion.value = this.enabled;
      LOCAL_UNIFORMS.uLocalSoft.value = this.soft;
    },
    // A context loss keeps the CPU masks. A scene teardown also
    // discards the identities shared with the directional caster cache.
    clear() {
      warmupMs = 0;
      this.prepareLights = lightsPrepared = false;
      templates.clear();
      stamps.clear();
      pending.clear();
      pages.clear();
      dirty.clear();
      masks.length = free.length = allocated = 0;
      // Disabling indirect light replaces the atlas while the GL context stays live.
      lookup.clearUpdateRanges();
      lookup.image.data!.fill(0);
      atlas.dispose();
      atlas = storage(1);
      atlas.onUpdate = atlasReady;
      fullLookup = fullAtlas = true;
      stamp = new Map();
      lastId = -1;
    },
    release() {
      lookup.clearUpdateRanges();
      atlas.clearUpdateRanges();
      lookup.dispose();
      atlas.dispose();
      LOCAL_UNIFORMS.uLocalPages.value = LOCAL_UNIFORMS.uLocalBits.value = null;
      fullLookup = fullAtlas = true;
    },
  };
}

export type LocalVolume = ReturnType<typeof createLocalVolume>;

export const LOCAL_GLSL = /* glsl */`
  uniform highp usampler2D uLocalPages, uLocalBits;
  uniform mat4 uLocalFromClip;
  uniform bool uLocalOcclusion, uLocalSoft;

  uint localPage(ivec3 cell) {
    ivec3 p = (cell >> 4) + ivec3(${pageOrigin.toArray().join(',')});
    if (any(greaterThanEqual(uvec3(p), uvec3(256, 32, 128)))) return 0u;
    int id = (p.y * 128 + p.z) * 256 + p.x;
    uvec4 pages = texelFetch(uLocalPages, ivec2((id >> 2) & 1023, id >> 12), 0);
    // Fixed swizzles avoid dynamic vector indexing when a ray enters a page.
    uvec2 pair = (id & 2) == 0 ? pages.xy : pages.zw;
    return (id & 1) == 0 ? pair.x : pair.y;
  }

  float occupancy(ivec3 cell, uint page, vec3 f) {
    ivec3 block = (cell & 15) >> 2, corner = cell & 3;
    int code = int(page) * ${PAGE_TEXELS} + block.x + 4 * block.y + 16 * block.z;
    uvec4 bits = texelFetch(uLocalBits, ivec2(code & 1023, code >> 10), 0);
    // The eight corners span 32 bits starting at index 0..93, so only three word pairs are possible.
    int index = corner.x + 5 * corner.y + 25 * corner.z;
    uvec2 words = index < 32 ? bits.xy : index < 64 ? bits.yz : bits.zw;
    int shift = index & 31;
    // Split the high word shift to keep both counts below 32, even at offset zero.
    uint v = (words.x >> shift) | ((words.y << 1) << (31 - shift));
    // Each 5x5 plane contributes two adjacent pairs, starting at bits 0 and 5.
    const uvec4 xy = uvec4(1u, 2u, 32u, 64u);
    // The extra branch slows down the forward shader's per-fragment lamp loop.
    #ifndef FORWARD
      const uint faceMask = xy.x | xy.y | xy.z | xy.w;
      if ((v & (faceMask | (faceMask << 25u))) == 0u) return 0.;
    #endif
    vec4 low = vec4(bvec4(v & xy));
    vec4 high = vec4(bvec4(v & (xy << 25u)));
    vec4 face = mix(low, high, f.z);
    vec2 row = mix(face.xy, face.zw, f.y);
    return mix(row.x, row.y, f.x);
  }

  float traceLocal(vec3 p, vec3 span) {
    vec3 width = abs(span);
    float stride = max(width.x, max(width.y, width.z));
    // Weight each midpoint by its span below so wider steps preserve optical thickness.
    float steps = max(1., ceil(stride * 0.5));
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
      // Slot zero is reserved and cleared, so missing pages use the same corner lookup.
      thickness += occupancy(cell, page, fract(point)) * (stride / steps);
      if (thickness >= 1.03) break;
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
    if (uLocalSoft && aperture > 0.) {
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
