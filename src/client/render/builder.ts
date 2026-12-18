import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { deferMergedEmission, hasEmissionSource, type EmissionSource } from './emissive-patches';
import { SurfaceMaterial } from './materials';

export const memo = <A extends unknown[], R>(fn: (...a: A) => R) => {
  const c = new Map<string, R>();
  return (...a: A): R => {
    const k = a.join('|');
    if (!c.has(k)) c.set(k, fn(...a));
    return c.get(k)!;
  };
};

export interface ModelDef {
  key: string;
  glb: string;
  augment?: (root: THREE.Group, ctx: { fx: Record<string, THREE.Vector3> }) => void;
}

const IDENT = new THREE.Matrix4();
export function bake(root: THREE.Group) {
  const kept: [THREE.Object3D, THREE.Matrix4][] = [];
  const hold = (o: THREE.Object3D) => {
    for (const c of [...o.children]) {
      if (c.userData.tick || c.name) {
        const m = new THREE.Matrix4();
        for (let p = c.parent!; p !== root; p = p.parent!) { p.updateMatrix(); m.premultiply(p.matrix); }
        kept.push([c, m]);
        c.removeFromParent();
      } else hold(c);
    }
  };
  hold(root);
  interface Batch {
    src: THREE.Mesh;
    material: THREE.Material;
    geometries: THREE.BufferGeometry[];
    emitterSources: EmissionSource[];
  }
  const bins = new Map<string, Batch>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const to = new THREE.Matrix4(), mats = [m.material].flat();
    // Group ranges address index entries. Only those cuts need to expand
    // triangles; whole GLB primitives can keep their shared vertices.
    const g = Array.isArray(m.material) && m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    for (let p: THREE.Object3D = m; p !== root; p = p.parent!) { p.updateMatrix(); to.premultiply(p.matrix); }
    for (const { start, count, materialIndex = 0 } of Array.isArray(m.material) ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }]) {
      const material = mats[materialIndex], k = [material.uuid, m.layers.mask, m.castShadow, m.receiveShadow].join(), cut = new THREE.BufferGeometry();
      if (g.index) cut.setIndex(g.index.clone());
      for (const [name, a] of Object.entries(g.attributes)) cut.setAttribute(name, new THREE.BufferAttribute(a.array.slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize));
      let bin = bins.get(k);
      if (!bin) {
        bin = { src: m, material, geometries: [], emitterSources: [] };
        bins.set(k, bin);
      }
      bin.geometries.push(cut.applyMatrix4(to));
      // Defer CPU triangle/texel emission integration until high-tier night emitters actually query it.
      if (material instanceof SurfaceMaterial && hasEmissionSource(material)) {
        bin.emitterSources.push({ geometry: m.geometry, transform: to });
      }
    }
  });
  root.clear();
  for (const { src, material, geometries, emitterSources } of bins.values()) {
    // Three requires a consistent index layout within a merge.
    const mixed = geometries.some(g => !!g.index !== !!geometries[0].index);
    const shape = geometries.length === 1 ? geometries[0]
      : mergeGeometries(mixed ? geometries.map(g => g.index ? g.toNonIndexed() : g) : geometries);
    const m = new THREE.Mesh(shape, material);
    // Local transforms are in the vertices. Animation stays on the parent
    // or on one of the unmerged pivots kept above.
    m.matrixAutoUpdate = false;
    m.matrixWorldNeedsUpdate = true;
    if (emitterSources.length && material instanceof SurfaceMaterial) deferMergedEmission(m.geometry, material, emitterSources);
    m.layers.mask = src.layers.mask;
    m.castShadow = src.castShadow; m.receiveShadow = src.receiveShadow;
    m.geometry.userData.own = true;
    root.add(m);
  }
  for (const [o, m] of kept) {
    if (m.equals(IDENT)) { root.add(o); continue; }
    const w = new THREE.Group();
    m.decompose(w.position, w.quaternion, w.scale);
    w.add(o);
    root.add(w);
  }
}

// Atlas textures and static materials belong to the GLB. Baked geometry and the materials
// cloned for tinting belong to this instance, including those on unmerged animated parts.
export function freeBaked(root: THREE.Object3D) {
  const owned = new Set<SurfaceMaterial>();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (o.geometry.userData.own) o.geometry.dispose();
    for (const mat of [o.material].flat()) if (mat instanceof SurfaceMaterial && mat.owned) owned.add(mat);
  });
  for (const mat of owned) mat.dispose();
}
