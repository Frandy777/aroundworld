import * as THREE from 'three';
import { createStaticBatches, depthProxy, type ShadowObject } from './shadow-batches';
import { ORBIT_TOP } from './shadow-grid';

type Source = THREE.Material & { map?: THREE.Texture | null };
type Depth = THREE.MeshDepthMaterial;
type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
export type ShadowSource = THREE.Mesh | THREE.Mesh[];
interface PlotShadows {
  frame: number;
  elevated: THREE.Box3[];
  variable: THREE.Mesh[];
}
interface Caster extends ShadowObject {
  object: THREE.Mesh;
  plot?: PlotShadows;
  previous: THREE.Box3;
  frame: number;
  movedAt: number;
  cell: string | null;
  position?: Attribute;
  index?: Attribute | null;
  uv?: Attribute;
  positionVersion?: number;
  indexVersion?: number;
  uvVersion?: number;
  drawStart?: number;
  drawCount?: number;
  groups?: string;
}
// Let brief holds in a clip stay on the moving layer. Frozen frames do not age it.
const STILL_FRAMES = 24;
const reverseSide = [THREE.BackSide, THREE.FrontSide, THREE.DoubleSide] as const;
const version = (a?: Attribute | null) => a instanceof THREE.InterleavedBufferAttribute ? a.data.version : a?.version;

// The depth camera has an identity view. Eased lifts can keep changing in JS
// long after the matrix uploaded to the vertex shader has settled.
function samePose(a: THREE.Matrix4, b: THREE.Matrix4) {
  const x = a.elements, y = b.elements;
  for (let i = 0; i < 16; i++) {
    if (x[i] !== y[i] && Math.fround(x[i]) !== Math.fround(y[i])) return false;
  }
  return true;
}

// Depth proxies share geometry, never colours or lamp uniforms. Keep them out of the
// player camera's layer/frustum tests: a building off screen can cast onto a visible tile.
export function createShadowCasters() {
  const casters = new Map<THREE.Mesh, Caster>();
  const plots = new WeakMap<THREE.Mesh[], PlotShadows>();
  const batches = createStaticBatches(), moving = new Set<Caster>();
  const solid = reverseSide.map((_, side) => new THREE.MeshDepthMaterial({ side: side as THREE.Side, colorWrite: false }));
  const hidden = new THREE.MeshDepthMaterial({ visible: false });
  const cutouts = new Map<Source, { depth: Depth; version: number; uv: THREE.Matrix3; frame: number }>();
  let frame = 0, motionFrame = 0;
  const staticChanges: THREE.Box3[] = [], motionChanges: THREE.Box3[] = [];
  // Local light rays need the individual surfaces, even when the directional
  // shadow maps combine them into one draw. Batch transitions don't change a surface.
  const changed: ShadowObject[] = [], removed: ShadowObject[] = [];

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

  const receiver = new THREE.Box3(), elevated: THREE.Box3[] = [];
  let elevatedCount = 0;
  function trackReceiver(bounds: THREE.Box3, plot?: PlotShadows) {
    if (bounds.max.y <= ORBIT_TOP) return;
    plot?.elevated.push(bounds.clone());
    const high = elevated[elevatedCount++] ??= new THREE.Box3();
    high.copy(bounds);
    high.min.y = Math.max(ORBIT_TOP, high.min.y);
  }

  function visit(object: THREE.Mesh, plot?: PlotShadows) {
    const geometry: THREE.BufferGeometry = object.geometry;
    if (!object.castShadow) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      trackReceiver(receiver.copy(geometry.boundingBox!).applyMatrix4(object.matrixWorld), plot);
      return;
    }
    let caster = casters.get(object);
    const material = materialFor(object.material, caster?.mesh.material);
    const { attributes: { position }, index, drawRange } = geometry;
    const uv = Array.isArray(material) || material.alphaTest ? geometry.attributes.uv : undefined;
    const groups = Array.isArray(material) ? JSON.stringify(geometry.groups) : undefined;
    if (!caster) {
      caster = {
        mesh: depthProxy(geometry, material), bounds: new THREE.Box3(), previous: new THREE.Box3(),
        object, frame, movedAt: motionFrame, cell: null,
      };
      casters.set(object, caster);
    }
    const { mesh, bounds } = caster;
    caster.plot = plot;
    caster.frame = frame;
    const added = !caster.position;
    const reshaped = caster.position !== position || caster.positionVersion !== version(position);
    if (reshaped || mesh.geometry !== geometry || mesh.material !== material || !samePose(mesh.matrixWorld, object.matrixWorld)
      || caster.index !== index || caster.indexVersion !== version(index) || caster.uv !== uv || caster.uvVersion !== version(uv)
      || caster.drawStart !== drawRange.start || caster.drawCount !== drawRange.count || caster.groups !== groups) {
      if (!added) {
        // Evict the old static contribution before saving any background for this pose.
        if (!moving.has(caster)) {
          batches.remove(caster, caster.cell);
          caster.cell = null;
          staticChanges.push(caster.previous.copy(bounds));
          moving.add(caster);
        } else motionChanges.push(caster.previous.copy(bounds));
      }
      // A mesh returning after being hidden may have been edited in the meantime.
      if (reshaped || !geometry.boundingBox) geometry.computeBoundingBox();
      mesh.geometry = geometry;
      mesh.material = material;
      mesh.matrixWorld.copy(object.matrixWorld);
      caster.position = position;
      caster.positionVersion = version(position);
      caster.index = index;
      caster.indexVersion = version(index);
      caster.uv = uv;
      caster.uvVersion = version(uv);
      caster.drawStart = drawRange.start;
      caster.drawCount = drawRange.count;
      caster.groups = groups;
      bounds.copy(geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
      changed.push(caster);
      if (added) {
        caster.cell = batches.add(caster);
        staticChanges.push(bounds);
      } else {
        caster.movedAt = motionFrame;
        motionChanges.push(bounds);
      }
    }
    if (object.receiveShadow) trackReceiver(bounds, plot);
  }

  // A settled plot keeps the same list until an edit. Revisit cutouts for
  // shared texture changes, and rebuild the group after any hidden frame.
  function visitPlot(meshes: THREE.Mesh[]) {
    const previous = plots.get(meshes);
    if (previous?.frame === frame - 1) {
      previous.frame = frame;
      for (const object of previous.variable) visit(object);
      for (const bounds of previous.elevated) trackReceiver(bounds);
      return;
    }
    const plot: PlotShadows = { frame, elevated: [], variable: [] };
    plots.set(meshes, plot);
    for (const object of meshes) {
      if (object.castShadow && (Array.isArray(object.material) || object.material.alphaTest)) {
        plot.variable.push(object);
        visit(object);
      } else visit(object, plot);
    }
  }

  return {
    staticChanges, motionChanges, moving, stationary: batches.objects, elevated, changed, removed,
    *all() {
      yield* casters.values();
    },
    *unbatched() {
      for (const caster of casters.values()) if (!moving.has(caster)) yield caster;
    },
    sync(meshes: ShadowSource[]) {
      frame++;
      changed.length = removed.length = 0;
      staticChanges.length = motionChanges.length = 0;
      elevatedCount = 0;
      for (const source of meshes) {
        if (Array.isArray(source)) visitPlot(source);
        else visit(source);
      }
      elevated.length = elevatedCount;
      for (const caster of casters.values()) if (caster.frame !== frame && caster.plot?.frame !== frame) {
        removed.push(caster);
        if (moving.delete(caster)) motionChanges.push(caster.bounds);
        else {
          batches.remove(caster, caster.cell);
          staticChanges.push(caster.bounds);
        }
        casters.delete(caster.object);
      }
      for (const [source, entry] of cutouts) if (entry.frame !== frame) {
        entry.depth.dispose();
        cutouts.delete(source);
      }
      if (motionChanges.length) {
        for (const caster of moving) if (motionFrame - caster.movedAt >= STILL_FRAMES) {
          moving.delete(caster);
          caster.cell = batches.add(caster);
          staticChanges.push(caster.bounds);
        }
        motionFrame++;
      }
      batches.flush();
    },
    release() {
      batches.release();
      for (const material of solid) material.dispose();
      hidden.dispose();
      for (const { depth } of cutouts.values()) depth.dispose();
    },
    clear() {
      frame++;
      changed.length = removed.length = 0;
      staticChanges.length = motionChanges.length = elevated.length = 0;
      batches.clear();
      moving.clear();
      casters.clear();
      cutouts.clear();
    },
  };
}

export type ShadowCasters = ReturnType<typeof createShadowCasters>;
