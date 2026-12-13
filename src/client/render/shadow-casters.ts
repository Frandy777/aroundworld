import * as THREE from 'three';
import type { ShadowGrid } from './shadow-grid';

type Source = THREE.Material & { map?: THREE.Texture | null };
type Depth = THREE.MeshDepthMaterial;
type Caster = {
  mesh: THREE.Mesh<THREE.BufferGeometry, Depth | Depth[]>;
  bounds: THREE.Box3;
  previous: THREE.Box3;
  frame: number;
  positionVersion: number;
  indexVersion: number;
};
// Reserve the skyline even in an empty game. It normally clears the tallest tower.
const RECEIVER_TOP = 9;
const reverseSide = [THREE.BackSide, THREE.FrontSide, THREE.DoubleSide] as const;

// Depth proxies share geometry, never colours or lamp uniforms. Keep them out of the
// player camera's layer/frustum tests: a building off screen can cast onto a visible tile.
export function createShadowCasters() {
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const casters = new Map<THREE.Mesh, Caster>();
  const solid = reverseSide.map((_, side) => new THREE.MeshDepthMaterial({ side: side as THREE.Side, colorWrite: false }));
  const hidden = new THREE.MeshDepthMaterial({ visible: false });
  const cutouts = new Map<Source, { depth: Depth; version: number; uv: THREE.Matrix3; frame: number }>();
  let frame = 0;
  const changes: THREE.Box3[] = [];
  const projected = new THREE.Box2();

  function depthFor(source: Source) {
    if (!source.visible) return hidden;
    const side = source.shadowSide ?? reverseSide[source.side];
    if (!source.alphaTest) return solid[side];
    const map = source.map ?? null;
    let entry = cutouts.get(source);
    if (entry?.frame === frame) return entry.depth;
    if (map?.matrixAutoUpdate) map.updateMatrix();
    if (!entry || entry.depth.side !== side || entry.depth.map !== map || entry.depth.opacity !== source.opacity
      || entry.depth.alphaTest !== source.alphaTest || (map && (entry.version !== map.version || !entry.uv.equals(map.matrix)))) {
      entry?.depth.dispose();
      const depth = new THREE.MeshDepthMaterial({ colorWrite: false, side, map, alphaTest: source.alphaTest, opacity: source.opacity });
      entry = { depth, version: map?.version ?? 0, uv: map?.matrix.clone() ?? new THREE.Matrix3(), frame };
      cutouts.set(source, entry);
    }
    entry.frame = frame;
    return entry.depth;
  }

  function materialFor(source: Source | Source[], previous?: Depth | Depth[]) {
    if (!Array.isArray(source)) return depthFor(source);
    if (Array.isArray(previous) && previous.length === source.length && source.every((m, i) => depthFor(m) === previous[i])) return previous;
    return source.map(depthFor);
  }

  const receiver = new THREE.Box3();
  let maxY = RECEIVER_TOP;
  function visit(object: THREE.Object3D) {
    if (!(object instanceof THREE.Mesh) || !(object.castShadow || object.receiveShadow)) return;
    const geometry: THREE.BufferGeometry = object.geometry;
    if (!object.castShadow) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      maxY = Math.max(maxY, receiver.copy(geometry.boundingBox!).applyMatrix4(object.matrixWorld).max.y);
      return;
    }
    const position = geometry.getAttribute('position');
    const positionVersion = position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position.version;
    const indexVersion = geometry.index?.version ?? 0;
    let caster = casters.get(object);
    const material = materialFor(object.material, caster?.mesh.material);
    if (!caster) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.frustumCulled = false;
      caster = { mesh, bounds: new THREE.Box3(), previous: new THREE.Box3(), frame, positionVersion, indexVersion };
      casters.set(object, caster);
      scene.add(mesh);
    }
    const { mesh, bounds } = caster;
    caster.frame = frame;
    if (bounds.isEmpty() || mesh.geometry !== geometry || mesh.material !== material
      || caster.positionVersion !== positionVersion || caster.indexVersion !== indexVersion || !mesh.matrixWorld.equals(object.matrixWorld)) {
      if (!geometry.boundingBox || caster.positionVersion !== positionVersion) geometry.computeBoundingBox();
      mesh.geometry = geometry;
      mesh.material = material;
      mesh.matrixWorld.copy(object.matrixWorld);
      caster.positionVersion = positionVersion;
      caster.indexVersion = indexVersion;
      if (!bounds.isEmpty()) changes.push(caster.previous.copy(bounds));
      bounds.copy(geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
      changes.push(bounds);
    }
    if (object.receiveShadow) maxY = Math.max(maxY, bounds.max.y);
  }

  return {
    scene, changes,
    select(grid: ShadowGrid, size: number, regions: THREE.Box2[]) {
      let count = 0;
      for (const { mesh, bounds } of casters.values()) {
        grid.project(bounds, size, projected);
        mesh.visible = false;
        for (const region of regions) if (projected.intersectsBox(region)) {
          mesh.visible = true;
          count++;
          break;
        }
      }
      return count;
    },
    get maxY() { return maxY; },
    sync(root: THREE.Scene) {
      frame++;
      changes.length = 0;
      maxY = RECEIVER_TOP;
      root.traverseVisible(visit);
      for (const [object, caster] of casters) if (caster.frame !== frame) {
        changes.push(caster.bounds);
        scene.remove(caster.mesh);
        casters.delete(object);
      }
      for (const [source, entry] of cutouts) if (entry.frame !== frame) {
        entry.depth.dispose();
        cutouts.delete(source);
      }
    },
    dispose() {
      changes.length = 0;
      scene.clear();
      casters.clear();
      for (const material of solid) material.dispose();
      hidden.dispose();
      for (const { depth } of cutouts.values()) depth.dispose();
      cutouts.clear();
    },
  };
}
