import * as THREE from 'three';

export interface ShadowObject {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial | THREE.MeshDepthMaterial[]>;
  bounds: THREE.Box3;
}

export function depthProxy(geometry: THREE.BufferGeometry, material: ShadowObject['mesh']['material']) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
  mesh.frustumCulled = false;
  return mesh;
}

const CELL = 12;
const identity = new THREE.Matrix4();
const translation = new THREE.Matrix4();

// Baking rotations or scale can change depth rounding. Concatenate only solid
// geometry with a pure translation, keeping masked pieces in their original draw.
export function solidTranslation({ geometry, material, matrixWorld }: ShadowObject['mesh']) {
  return !Array.isArray(material) && material.visible && !material.alphaTest
    && !geometry.drawRange.start && geometry.drawRange.count === Infinity
    && translation.copy(matrixWorld).setPosition(0, 0, 0).equals(identity) ? material : null;
}

function batchKey({ mesh, bounds }: ShadowObject) {
  const material = solidTranslation(mesh);
  if (!material) return null;
  const { min, max } = bounds;
  return [material.side, Math.floor((min.x + max.x) / (2 * CELL)), Math.floor((min.z + max.z) / (2 * CELL))].join();
}

class Batch implements ShadowObject {
  readonly mesh: ShadowObject['mesh'];
  readonly bounds = new THREE.Box3();
  readonly members = new Set<ShadowObject>();

  constructor(material: ShadowObject['mesh']['material']) {
    this.mesh = depthProxy(new THREE.BufferGeometry(), material);
  }

  rebuild() {
    let count = 0;
    this.bounds.makeEmpty();
    for (const { mesh, bounds } of this.members) {
      count += mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count;
      this.bounds.union(bounds);
    }
    const xyz = new Float32Array(count * 3);
    let offset = 0;
    for (const { mesh } of this.members) {
      const m = mesh.matrixWorld.elements;
      const tx = Math.fround(m[12]), ty = Math.fround(m[13]), tz = Math.fround(m[14]);
      const { index, attributes: { position } } = mesh.geometry;
      const end = index?.count ?? position.count;
      for (let i = 0; i < end; i++) {
        const j = index ? index.getX(i) : i;
        xyz[offset++] = position.getX(j) + tx;
        xyz[offset++] = position.getY(j) + ty;
        xyz[offset++] = position.getZ(j) + tz;
      }
    }
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  }
}

// Updating membership never mutates the shared model assets. Only cells touched by
// construction, motion transitions or model replacement need new position buffers.
export function createStaticBatches() {
  const cells = new Map<string, Batch>(), dirty = new Set<Batch>();
  const objects = new Set<ShadowObject>();
  return {
    objects,
    add(object: ShadowObject) {
      const key = batchKey(object);
      if (key === null) {
        objects.add(object);
        return null;
      }
      let cell = cells.get(key);
      if (!cell) {
        cell = new Batch(object.mesh.material);
        cells.set(key, cell);
        objects.add(cell);
      }
      cell.members.add(object);
      dirty.add(cell);
      return key;
    },
    remove(object: ShadowObject, key: string | null) {
      if (key === null) {
        objects.delete(object);
        return;
      }
      const cell = cells.get(key)!;
      cell.members.delete(object);
      if (cell.members.size) dirty.add(cell);
      else {
        cell.mesh.geometry.dispose();
        dirty.delete(cell);
        cells.delete(key);
        objects.delete(cell);
      }
    },
    flush() {
      for (const cell of dirty) cell.rebuild();
      dirty.clear();
    },
    release() {
      for (const cell of cells.values()) cell.mesh.geometry.dispose();
    },
    clear() {
      dirty.clear();
      cells.clear();
      objects.clear();
    },
  };
}
