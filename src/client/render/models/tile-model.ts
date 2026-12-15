import * as THREE from 'three';
import { bake } from '../builder';
import { getGlb, instantiateGlb, type GlbAsset, type GlbState } from '../model-loader';
import { registerTileModels } from '../tile-batches';

// Bake local offsets once per asset. The template owns the merged buffers,
// while each plot still owns its tint, lamp switches and animation pose.
const templates = new Map<string, { asset: GlbAsset; shapes: THREE.BufferGeometry[] }>();
export function prepareTileModels(urls: string[]) {
  const surfaces: THREE.Mesh[] = [];
  for (const url of new Set(urls)) {
    const previous = templates.get(url);
    if (previous) {
      for (const shape of previous.shapes) shape.dispose();
      templates.delete(url);
    }
    const asset = getGlb(url);
    if (!asset || asset.clips.length) continue;
    const base = new THREE.Group().add(asset.base.clone()), shapes: THREE.BufferGeometry[] = [];
    bake(base);
    base.matrixAutoUpdate = false;
    base.matrixWorldNeedsUpdate = true;
    base.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.geometry.userData.own) return;
      delete node.geometry.userData.own;
      shapes.push(node.geometry);
      surfaces.push(node);
    });
    templates.set(url, { asset: { ...asset, base }, shapes });
  }
  registerTileModels(surfaces);
}

export function buildTileModel(root: THREE.Group, url: string, state?: GlbState) {
  const template = templates.get(url), asset = template?.asset ?? getGlb(url);
  if (!asset) return;
  root.add(instantiateGlb(asset, { state }));
  if (!template) bake(root);
}
