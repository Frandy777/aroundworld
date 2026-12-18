import * as THREE from 'three';
import { DENSITY } from './layout';
import type { SurfaceMaterial } from './materials';
import { SRGB_TO_LIN, texturePixels } from './textures';

export interface Patch {
  center: THREE.Vector3;
  normal: THREE.Vector3;
  flux: THREE.Vector3;
  area: number;
}

// Work in barycentric coordinates. Clipping the unit triangle on each
// texel and cell boundary gives a constant source colour and bin per piece.
function subdivide(axes: THREE.Vector3[], sample: (u: number, v: number, fraction: number) => void) {
  function visit(polygon: THREE.Vector2[], start: number) {
    for (let i = start; i < axes.length; i++) {
      const axis = axes[i];
      const at = (p: THREE.Vector2) => axis.x + p.x * axis.y + p.y * axis.z;
      let low = Infinity, high = -Infinity;
      for (const p of polygon) {
        const k = at(p);
        low = Math.min(low, k);
        high = Math.max(high, k);
      }
      // Round-off at a previous cut must not split its boundary again.
      const first = Math.floor(low + 1e-7) + 1, last = Math.ceil(high - 1e-7) - 1;
      if (first > last) continue;
      const cut = Math.floor((first + last) / 2);
      const left: THREE.Vector2[] = [], right: THREE.Vector2[] = [];
      let a = polygon[polygon.length - 1], d = at(a) - cut;
      for (const b of polygon) {
        const e = at(b) - cut;
        if (d * e < 0) {
          const p = a.clone().lerp(b, d / (d - e));
          left.push(p);
          right.push(p);
        }
        if (e <= 0) left.push(b);
        if (e >= 0) right.push(b);
        a = b;
        d = e;
      }
      visit(left, i);
      visit(right, i);
      return;
    }

    // Signed double area is the fraction of the unit triangle.
    let a = polygon[polygon.length - 1], u = 0, v = 0, fraction = 0;
    for (const b of polygon) {
      const cross = a.cross(b);
      fraction += cross;
      u += (a.x + b.x) * cross;
      v += (a.y + b.y) * cross;
      a = b;
    }
    if (fraction > 1e-10) sample(u / (3 * fraction), v / (3 * fraction), fraction);
  }
  visit([new THREE.Vector2(), new THREE.Vector2(1, 0), new THREE.Vector2(0, 1)], 0);
}

// Integrate only the UVs used by this mesh. The same atlas can contain
// opaque walls, windows and unrelated lights on the other side of the model.
function integrate(geometry: THREE.BufferGeometry, map: THREE.Texture | null, mask: THREE.Texture | null, cutoff: number) {
  const { position, uv } = geometry.attributes, index = geometry.index;
  const emission = map && texturePixels(map);
  const coverage = mask && texturePixels(mask);
  if ((map && !emission) || (mask && !coverage) || ((map || mask) && !uv)) return [];
  const bins = new Map<string, Patch>();
  const origin = new THREE.Vector3(), edgeA = new THREE.Vector3(), edgeB = new THREE.Vector3();
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  const uv0 = new THREE.Vector2(), du = new THREE.Vector2(), dv = new THREE.Vector2(), at = new THREE.Vector2();
  const cell = 10 / DENSITY;
  const axes: THREE.Vector3[] = [];
  function addGrid(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) {
    axes.push(
      new THREE.Vector3(p.x, a.x, b.x).divideScalar(cell),
      new THREE.Vector3(p.y, a.y, b.y).divideScalar(cell),
      new THREE.Vector3(p.z, a.z, b.z).divideScalar(cell),
    );
  }
  function addPixels(tex: THREE.Texture, pixels: NonNullable<typeof emission>) {
    const m = tex.matrix.elements;
    for (const i of [0, 1]) {
      const offset = m[i] * uv0.x + m[i + 3] * uv0.y + m[i + 6];
      const x = m[i] * du.x + m[i + 3] * du.y, y = m[i] * dv.x + m[i + 3] * dv.y;
      axes.push(new THREE.Vector3(offset, x, y).multiplyScalar(i ? pixels.height : pixels.width));
    }
  }
  let face = 0, area = 0;
  function texel(tex: THREE.Texture, pixels: NonNullable<typeof emission>, u: number, v: number) {
    at.copy(uv0).addScaledVector(du, u).addScaledVector(dv, v);
    tex.transformUv(at);
    const x = Math.min(pixels.width - 1, Math.floor(at.x * pixels.width));
    const y = Math.min(pixels.height - 1, Math.floor(at.y * pixels.height));
    return 4 * (x + y * pixels.width);
  }
  function sample(u: number, v: number, fraction: number) {
    let size = area * fraction;
    if (mask && coverage) {
      const alpha = coverage.data[texel(mask, coverage, u, v) + 3] / 255;
      if (alpha < cutoff) return;
      if (!cutoff) size *= alpha;
    }
    let r = 1, g = 1, b = 1;
    if (map && emission) {
      const k = texel(map, emission, u, v);
      r = SRGB_TO_LIN[emission.data[k]];
      g = SRGB_TO_LIN[emission.data[k + 1]];
      b = SRGB_TO_LIN[emission.data[k + 2]];
    }
    const weight = size * Math.max(r, g, b);
    if (weight <= 0) return;
    point.copy(origin).addScaledVector(edgeA, u).addScaledVector(edgeB, v);
    const key = `${face}/${Math.floor(point.x / cell)}/${Math.floor(point.y / cell)}/${Math.floor(point.z / cell)}`;
    let patch = bins.get(key);
    if (!patch) {
      patch = { center: new THREE.Vector3(), normal: new THREE.Vector3(), flux: new THREE.Vector3(), area: 0 };
      bins.set(key, patch);
    }
    // Effective area weights dim texels less without losing their hue or energy.
    patch.area += weight;
    patch.center.addScaledVector(point, weight);
    patch.normal.addScaledVector(normal, weight);
    patch.flux.x += size * r;
    patch.flux.y += size * g;
    patch.flux.z += size * b;
  }
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const i0 = index ? index.getX(i) : i, i1 = index ? index.getX(i + 1) : i + 1, i2 = index ? index.getX(i + 2) : i + 2;
    origin.fromBufferAttribute(position, i0);
    edgeA.fromBufferAttribute(position, i1).sub(origin);
    edgeB.fromBufferAttribute(position, i2).sub(origin);
    normal.crossVectors(edgeA, edgeB);
    area = normal.length() * 0.5;
    if (area <= 0) continue;
    normal.normalize();
    // Opposite sides of a thin wall must never collapse into one two-sided source.
    const x = Math.abs(normal.x), y = Math.abs(normal.y), z = Math.abs(normal.z);
    face = x >= y && x >= z ? Math.sign(normal.x) : y >= z ? 2 * Math.sign(normal.y) : 3 * Math.sign(normal.z);
    if (map || mask) {
      uv0.set(uv.getX(i0), uv.getY(i0));
      du.set(uv.getX(i1), uv.getY(i1)).sub(uv0);
      dv.set(uv.getX(i2), uv.getY(i2)).sub(uv0);
    }
    axes.length = 0;
    addGrid(origin, edgeA, edgeB);
    if (map && emission) addPixels(map, emission);
    if (mask && coverage) addPixels(mask, coverage);
    subdivide(axes, sample);
  }
  const patches = [...bins.values()];
  for (const patch of patches) {
    patch.center.multiplyScalar(1 / patch.area);
    patch.normal.normalize();
  }
  return patches;
}

// GLTFLoader can share one primitive's geometry across different materials.
// Tint clones retain the original material metadata and atlas.
// Store `null` after integrating an empty mesh so emitters do not re-run it every frame.
const byShape = new WeakMap<THREE.BufferGeometry, Map<SurfaceMaterial['meta'], Patch[] | null>>();
export interface EmissionSource {
  geometry: THREE.BufferGeometry;
  transform: THREE.Matrix4;
}
const deferredByShape = new WeakMap<THREE.BufferGeometry, Map<SurfaceMaterial['meta'], EmissionSource[]>>();

export function hasEmissionSource(material: SurfaceMaterial) {
  return typeof document !== 'undefined' && !!(material.emissiveMap || material.meta.emission)
    && material.meta.flat === undefined && !!material.opacity;
}

function register(shape: THREE.BufferGeometry, material: SurfaceMaterial, patches: Patch[]) {
  const entries = byShape.get(shape) ?? new Map<SurfaceMaterial['meta'], Patch[] | null>();
  entries.set(material.meta, patches.length ? patches : null);
  byShape.set(shape, entries);
  return patches.length ? patches : undefined;
}

export function deferMergedEmission(shape: THREE.BufferGeometry, material: SurfaceMaterial, sources: EmissionSource[]) {
  if (!sources.length) return;
  const entries = deferredByShape.get(shape) ?? new Map<SurfaceMaterial['meta'], EmissionSource[]>();
  entries.set(material.meta, sources);
  deferredByShape.set(shape, entries);
}

export function emissivePatches(shape: THREE.BufferGeometry, material: SurfaceMaterial): Patch[] | undefined {
  const cached = byShape.get(shape);
  if (cached?.has(material.meta)) return cached.get(material.meta) ?? undefined;

  const deferredMap = deferredByShape.get(shape);
  const deferred = deferredMap?.get(material.meta);
  if (deferred) {
    deferredMap!.delete(material.meta);
    const parts: EmissionPart[] = [];
    for (const { geometry, transform } of deferred) {
      const patches = emissivePatches(geometry, material);
      if (patches) parts.push({ patches, transform });
    }
    return mergeEmission(shape, material, parts);
  }

  if (!hasEmissionSource(material)) return undefined;
  const mask = material.transparent || material.alphaTest ? material.map : null;
  return register(shape, material, integrate(shape, material.emissiveMap, mask, material.alphaTest / material.opacity));
}

export function prepareEmission(shape: THREE.BufferGeometry, material: SurfaceMaterial) {
  emissivePatches(shape, material);
}

export interface EmissionPart {
  patches: Patch[];
  transform: THREE.Matrix4;
}

export function mergeEmission(shape: THREE.BufferGeometry, material: SurfaceMaterial, parts: EmissionPart[]) {
  const combined: Patch[] = [];
  const basis = new THREE.Matrix3();
  for (const { transform, patches } of parts) {
    const det = Math.abs(transform.determinant());
    basis.getNormalMatrix(transform);
    for (const patch of patches) {
      const normal = patch.normal.clone().applyMatrix3(basis);
      const scale = det * normal.length();
      combined.push({
        center: patch.center.clone().applyMatrix4(transform), normal: normal.normalize(),
        flux: patch.flux.clone().multiplyScalar(scale), area: patch.area * scale,
      });
    }
  }
  return register(shape, material, combined);
}
