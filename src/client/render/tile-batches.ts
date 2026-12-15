import * as THREE from 'three';
import { SEA_Y } from './layout';
import { SurfaceMaterial } from './materials';
import type { PlotDraws } from './plot-group';
import { updateRgbaRows } from './textures';

// Three texels per instance, fitting a row within WebGL 2's minimum texture width.
const stride = 12, perRow = 512;
const identity = new THREE.Matrix4(), linear = new THREE.Matrix4();
type TileMesh = THREE.Mesh<THREE.BufferGeometry, SurfaceMaterial>;

// An animated landmark can share a plot with a stationary deck and label.
// For these plots compare only the inputs that can change the packed rows.
class TilePose {
  private readonly origin = new THREE.Vector3(NaN, 0, 0);
  private readonly color = new THREE.Color();
  private backlit = 0;
  private visible = true;
  private culled = true;

  update(node: THREE.Mesh, m: SurfaceMaterial) {
    const w = node.matrixWorld.elements, backlit = m.uniforms.uBacklit.value;
    if (this.origin.x === w[12] && this.origin.y === w[13] && this.origin.z === w[14] && this.color.equals(m.color)
        && this.backlit === backlit && this.visible === m.visible && this.culled === node.frustumCulled) return false;
    this.origin.setFromMatrixPosition(node.matrixWorld);
    this.color.copy(m.color);
    this.backlit = backlit;
    this.visible = m.visible;
    this.culled = node.frustumCulled;
    return true;
  }
}

const sharedDetail = (m: SurfaceMaterial) => !m.dynamic && m.meta.flat === undefined;

// At equal depth the shared details precede per-plot tints. Keep those in
// original material order, then the established deck, pad and roof order.
export function registerTileModels(surfaces: THREE.Mesh[]) {
  const order = ({ material }: THREE.Mesh) =>
    material instanceof SurfaceMaterial && sharedDetail(material) ? material.id : Number.MAX_SAFE_INTEGER;
  surfaces.sort((a, b) => order(a) - order(b)).forEach(registerTileSurface);
}

// Three sorts opaque surfaces by material creation order. Create each variant
// alongside its source, before the lettering and models that sit on top of it.
const variants = new WeakMap<THREE.BufferGeometry, SurfaceMaterial>();
export function registerTileSurface(node: THREE.Object3D) {
  if (!(node instanceof THREE.Mesh)) return;
  const m = node.material;
  if (!(m instanceof SurfaceMaterial) || m.transparent || node.renderOrder) return;
  if (m.dynamic && (m.meta.emission || m.emissiveMap)) return;
  if (variants.has(node.geometry) || node.geometry.drawRange.start || node.geometry.drawRange.count !== Infinity) return;
  const variant = m.clone();
  variant.defines.TILE_SURFACE = 1;
  variant.defines.TILES_PER_ROW = perRow;
  variant.uniforms.uTileStart = { value: 0 };
  variant.uniforms.uTileData = { value: null };
  variants.set(node.geometry, variant);
}

function makeBatch(source: THREE.Mesh, material: SurfaceMaterial) {
  const shape = source.geometry.clone(), geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(shape.index);
  for (const [name, attr] of Object.entries(shape.attributes)) geometry.setAttribute(name, attr);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = source.receiveShadow;
  mesh.layers.mask = source.layers.mask;
  mesh.frustumCulled = false;
  // Plots are translated upwards. Only their deep side walls can reach
  // the waterline, where foam depends on exact world-space interpolation.
  if (!shape.boundingBox) shape.computeBoundingBox();
  // Reflected building details also use interpolated height for distortion.
  return {
    mesh, members: [] as TileMesh[], sources: [] as (PlotDraws | TilePose)[], used: 0, revision: 0,
    mainOnly: sharedDetail(material), mirrorOnly: shape.boundingBox!.min.y <= SEA_Y,
    slices: [0, 1].map(() => ({ start: 0, end: 0, revision: -1 })),
  };
}

// Pack a whole projection into contiguous rows, avoiding a separate buffer
// upload per shape whenever the camera moves.
function projectionTexture(rows: number) {
  const data = new Float32Array(rows * perRow * stride);
  const texture = new THREE.DataTexture(data, perRow * 3, rows, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

// Only the colour passes share instances. Keep the original mesh identities
// for picking, incremental shadows and changes to individual owners.
export function createTileBatches() {
  const batches = new Map<THREE.BufferGeometry, ReturnType<typeof makeBatch>>();
  const origin = new THREE.Vector3();
  const views: THREE.DataTexture[] = [];
  const passes = [0, 1].map(() => ({
    camera: new THREE.Matrix4(), projection: new THREE.Matrix4(), projected: new Float32Array(0),
  }));
  let count = 0;
  function dispose({ mesh }: ReturnType<typeof makeBatch>) {
    mesh.geometry.dispose();
    mesh.material.uniforms.uTileData.value = null;
    mesh.material.dispose();
  }
  return {
    views, enabled: true,
    begin() {
      count = 0;
      for (const batch of batches.values()) batch.used = 0;
    },
    collect(node: THREE.Mesh, plot?: PlotDraws) {
      if (!this.enabled) return false;
      const variant = variants.get(node.geometry), m = node.material;
      if (!variant) return false;
      let batch = batches.get(node.geometry);
      // A static plot replaces its list on any geometry, transform or material edit.
      if (plot && batch && batch.sources[batch.used] === plot && batch.members[batch.used] === node) {
        batch.used++;
        count++;
        return true;
      }
      if (!(m instanceof SurfaceMaterial) || m.meta !== variant.meta || node.renderOrder || m.transparent) return false;
      // A private copy (e.g. after a mortgage) sorts after the shared details.
      if (m.owned && sharedDetail(m)) return false;
      if (!linear.copy(node.matrixWorld).setPosition(0, 0, 0).equals(identity)) return false;
      if (!batch) batches.set(node.geometry, batch = makeBatch(node, variant));
      const { mesh, members } = batch;
      if (mesh.layers.mask !== node.layers.mask || variant.depthWrite !== m.depthWrite ||
          mesh.receiveShadow !== node.receiveShadow || variant.uniforms.uKey.value !== m.uniforms.uKey.value ||
          variant.map !== m.map || variant.opacity !== m.opacity || variant.alphaTest !== m.alphaTest || variant.side !== m.side) return false;
      const i = batch.used++, previous = batch.sources[i];
      const source = plot ?? (previous instanceof TilePose ? previous : new TilePose());
      if (!(source instanceof TilePose) || source.update(node, m) || members[i] !== node) batch.revision++;
      members[i] = node as TileMesh;
      batch.sources[i] = source;
      count++;
      return true;
    },
    project(view: THREE.Camera, isMirror: boolean, list: THREE.Object3D[], frustum: THREE.Frustum) {
      if (!this.enabled) return;
      const index = isMirror ? 1 : 0;
      const pass = passes[index];
      const resize = !views[index] || count > perRow * views[index].image.height;
      if (resize) {
        views[index]?.dispose();
        views[index] = projectionTexture(Math.max(1, Math.ceil(count / perRow)));
        pass.projected = new Float32Array(views[index].image.data!.length);
      }
      const texture = views[index], { projected } = pass;
      const fixed = !resize && pass.camera.equals(view.matrixWorldInverse) && pass.projection.equals(view.projectionMatrix);
      pass.camera.copy(view.matrixWorldInverse);
      pass.projection.copy(view.projectionMatrix);
      let offset = 0, changed = false;
      for (const [shape, batch] of batches) {
        const { mesh, members } = batch;
        if (!batch.used) {
          dispose(batch);
          batches.delete(shape);
          continue;
        }
        if (members.length !== batch.used) {
          members.length = batch.sources.length = batch.used;
          batch.revision++;
        }
        if (!mesh.layers.test(view.layers)) continue;
        if (isMirror ? batch.mainOnly : batch.mirrorOnly) {
          list.push(...members);
          continue;
        }
        const start = offset, slice = batch.slices[index];
        // Each camera packs a different visible prefix. A change earlier in
        // this pass may shift the destination even for a stationary batch.
        if (fixed && slice.start === start && slice.revision === batch.revision) offset = slice.end;
        else {
          changed = true;
          slice.start = start;
          slice.revision = batch.revision;
          for (const member of members) {
            if (!member.material.visible || (member.frustumCulled && !member.intersectsFrustum(frustum))) continue;
            origin.setFromMatrixPosition(member.matrixWorld).toArray(projected, offset);
            // Match Three's double-precision modelView translation before rounding to
            // float. Multiplying world positions in GLSL can move an edge by a pixel.
            origin.applyMatrix4(view.matrixWorldInverse).toArray(projected, offset + 4);
            member.material.color.toArray(projected, offset + 8);
            projected[offset + 11] = member.material.uniforms.uBacklit.value;
            offset += stride;
          }
          slice.end = offset;
        }
        if (start === offset) continue;
        mesh.material.uniforms.uTileData.value = texture;
        mesh.material.uniforms.uTileStart.value = start / stride;
        mesh.geometry.instanceCount = (offset - start) / stride;
        list.push(mesh);
      }
      if (changed) updateRgbaRows(texture, projected, offset);
    },
    release() {
      for (const texture of views) texture?.dispose();
      views.length = 0;
      batches.forEach(dispose);
      batches.clear();
    },
  };
}
