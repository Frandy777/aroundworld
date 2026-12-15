import * as THREE from 'three';
import { SEA_Y } from './layout';
import { SurfaceMaterial } from './materials';
import { updateRgbaRows } from './textures';

// Three texels per instance, fitting a row within WebGL 2's minimum texture width.
const stride = 12, perRow = 512;
const identity = new THREE.Matrix4(), linear = new THREE.Matrix4();
type TileMesh = THREE.Mesh<THREE.BufferGeometry, SurfaceMaterial>;

// Three sorts opaque surfaces by material creation order. Create each variant
// alongside its source, before the lettering and models that sit on top of it.
const variants = new WeakMap<THREE.BufferGeometry, SurfaceMaterial>();
export function registerTileSurface(node: THREE.Object3D) {
  if (!(node instanceof THREE.Mesh)) return;
  const m = node.material;
  if (!(m instanceof SurfaceMaterial) || m.transparent || m.meta.emission || m.emissiveMap || node.renderOrder) return;
  // Keep untinted building details in their authored order relative to emission.
  if (!m.dynamic && m.meta.flat === undefined) return;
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
  return { mesh, members: [] as TileMesh[], mirrorOnly: shape.boundingBox!.min.y <= SEA_Y };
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
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), origin = new THREE.Vector3();
  const views: THREE.DataTexture[] = [];
  let projected = new Float32Array(perRow * stride), count = 0;
  function dispose({ mesh }: ReturnType<typeof makeBatch>) {
    mesh.geometry.dispose();
    mesh.material.uniforms.uTileData.value = null;
    mesh.material.dispose();
  }
  return {
    views, enabled: true,
    begin() {
      count = 0;
      for (const { members } of batches.values()) members.length = 0;
    },
    collect(node: THREE.Mesh) {
      if (!this.enabled) return false;
      const variant = variants.get(node.geometry), m = node.material;
      if (!variant || !(m instanceof SurfaceMaterial) || m.meta !== variant.meta || node.renderOrder || m.transparent) return false;
      if (!linear.copy(node.matrixWorld).setPosition(0, 0, 0).equals(identity)) return false;
      let batch = batches.get(node.geometry);
      if (!batch) batches.set(node.geometry, batch = makeBatch(node, variant));
      const { mesh, members } = batch;
      if (mesh.layers.mask !== node.layers.mask || variant.depthWrite !== m.depthWrite ||
          mesh.receiveShadow !== node.receiveShadow || variant.uniforms.uKey.value !== m.uniforms.uKey.value ||
          variant.map !== m.map || variant.opacity !== m.opacity || variant.alphaTest !== m.alphaTest || variant.side !== m.side) return false;
      members.push(node as TileMesh);
      count++;
      return true;
    },
    project(view: THREE.Camera, isMirror: boolean, list: THREE.Object3D[]) {
      if (!this.enabled) return;
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse));
      const index = isMirror ? 1 : 0;
      if (!views[index] || count > perRow * views[index].image.height) {
        views[index]?.dispose();
        views[index] = projectionTexture(Math.max(1, Math.ceil(count / perRow)));
      }
      const texture = views[index];
      if (projected.length < count * stride) projected = new Float32Array(texture.image.data!.length);
      let offset = 0;
      for (const [shape, batch] of batches) {
        const { mesh, members } = batch;
        if (!members.length) {
          dispose(batch);
          batches.delete(shape);
          continue;
        }
        if (!mesh.layers.test(view.layers)) continue;
        if (!isMirror && batch.mirrorOnly) {
          list.push(...members);
          continue;
        }
        const start = offset;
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
        if (start === offset) continue;
        mesh.material.uniforms.uTileData.value = texture;
        mesh.material.uniforms.uTileStart.value = start / stride;
        mesh.geometry.instanceCount = (offset - start) / stride;
        list.push(mesh);
      }
      updateRgbaRows(texture, projected, offset);
    },
    release() {
      for (const texture of views) texture?.dispose();
      views.length = 0;
      batches.forEach(dispose);
      batches.clear();
    },
  };
}
