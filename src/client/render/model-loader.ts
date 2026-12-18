import * as THREE from 'three';
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { parseAwMaterialMeta } from '../../shared/materials';
import { reportMetric } from '../metrics';
import { prepareEmission } from './emissive-patches';
import { FORWARD_LAYER, MIRROR_GLASS_LAYER, MIRROR_SURFACE_LAYER, SURFACE_LAYER } from './gbuffer';
import { SurfaceMaterial } from './materials';
import { buildLinearMipmapTexture, configurePixelTexture, isSharedTexture, loadSharedTexture, sharedTextureKeyFromUri } from './textures';
import { applySurfaceState, type SurfaceTintState } from './tinting';

export type { SurfaceTintState as GlbState };

export interface GlbAsset {
  url: string;
  base: THREE.Group;
  levels: THREE.Group[];
  clips: THREE.AnimationClip[];
  fx: Record<string, THREE.Vector3>;
}

const loader = new GLTFLoader();
// Share external `/textures/shared/*.png` GPU textures across all loaded GLBs without redundant fetches.
loader.register((parser: GLTFParser) => ({
  name: 'AW_shared_textures',
  loadTexture(textureIndex: number) {
    const texDef = parser.json.textures?.[textureIndex];
    const imgDef = texDef?.source !== undefined ? parser.json.images?.[texDef.source] : undefined;
    const key = sharedTextureKeyFromUri(imgDef?.uri);
    return key ? loadSharedTexture(key) : null;
  },
}));

const pending = new Map<string, Promise<GlbAsset>>();
const loaded = new Map<string, GlbAsset>();

function prepareAlbedoTexture(tex: THREE.Texture | null | undefined): THREE.Texture | undefined {
  if (!tex) return undefined;
  if (isSharedTexture(tex)) return tex;
  return configurePixelTexture(tex);
}

function prepareEmissiveTexture(
  rawEmissive: THREE.Texture | null | undefined,
  rawAlbedo: THREE.Texture | null | undefined,
  sharedKey?: string,
): THREE.Texture | undefined {
  if (!rawEmissive) return undefined;
  const source = rawEmissive === rawAlbedo && !isSharedTexture(rawEmissive)
    ? rawEmissive.clone()
    : rawEmissive;
  if (!isSharedTexture(source)) configurePixelTexture(source);
  const cacheKey = sharedKey ? `em:${sharedKey}` : (isSharedTexture(source) ? `em:${source.name}` : undefined);
  return buildLinearMipmapTexture(source, cacheKey);
}

function adaptMaterial(src: THREE.Material): SurfaceMaterial {
  const std = src as THREE.MeshStandardMaterial;
  const meta = parseAwMaterialMeta(src.userData.awMaterial, src.name || '(unnamed)');
  const map = prepareAlbedoTexture(std.map);
  const emissiveMap = prepareEmissiveTexture(std.emissiveMap, std.map, meta.sharedTexture);
  const color = std.color ? std.color.clone() : new THREE.Color(0xffffff);
  const emissive = std.emissive && std.emissive.getHex() !== 0 ? std.emissive.clone() : undefined;
  const isBlend = src.transparent;

  return new SurfaceMaterial(meta, {
    name: src.name,
    color,
    map,
    emissive,
    emissiveMap,
    emissiveIntensity: std.emissiveIntensity,
    transparent: isBlend,
    opacity: src.opacity,
    depthWrite: !isBlend,
    alphaTest: src.alphaTest,
    side: isBlend ? THREE.DoubleSide : src.side,
  });
}

function cloneDynamicMaterials(root: THREE.Object3D, cloneAll = false) {
  const map = new Map<THREE.Material, SurfaceMaterial>();
  const cloneOne = (m: THREE.Material) => {
    if (!(m instanceof SurfaceMaterial)) return m;
    if (!cloneAll && !m.dynamic) return m;
    let c = map.get(m);
    if (!c) {
      c = m.clone();
      map.set(m, c);
    }
    return c;
  };
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.material = Array.isArray(o.material) ? o.material.map(cloneOne) : cloneOne(o.material);
  });
}

function collectAnimatedTargets(clips: THREE.AnimationClip[]): Set<string> {
  const names = new Set<string>();
  for (const clip of clips) {
    for (const track of clip.tracks) {
      const target = track.name.split('.')[0];
      if (target) names.add(target);
    }
  }
  return names;
}

function normalizeGlb(url: string, root: THREE.Group, clips: THREE.AnimationClip[]): GlbAsset {
  const animated = collectAnimatedTargets(clips);
  const fx: Record<string, THREE.Vector3> = {};
  const matCache = new Map<THREE.Material, SurfaceMaterial>();

  const convertMat = (m: THREE.Material) => {
    let out = matCache.get(m);
    if (!out) { out = adaptMaterial(m); matCache.set(m, out); }
    return out;
  };

  root.updateMatrixWorld(true);

  const processNode = (node: THREE.Object3D, topLevel: boolean): boolean => {
    const name = node.name || '';
    if (name.startsWith('ref_')) return false;
    if (name.startsWith('fx_')) {
      const pos = new THREE.Vector3();
      node.getWorldPosition(pos);
      fx[name.slice(3)] = pos;
      return false;
    }

    if (node instanceof THREE.Mesh) {
      node.material = Array.isArray(node.material) ? node.material.map(convertMat) : convertMat(node.material);
      // GLTFLoader emits a separate mesh for each primitive, including BLEND parts of opaque models.
      if (node.material instanceof SurfaceMaterial) prepareEmission(node.geometry, node.material);
      const blendOnly = [node.material].flat().every((m) => m.transparent);
      node.layers.set(blendOnly ? FORWARD_LAYER : SURFACE_LAYER);
      node.layers.enable(blendOnly ? MIRROR_GLASS_LAYER : MIRROR_SURFACE_LAYER);
      node.castShadow = !blendOnly;
      node.receiveShadow = !blendOnly;
    }

    for (const child of [...node.children]) {
      if (!processNode(child, false)) child.removeFromParent();
    }

    if (!topLevel) {
      if (name.startsWith('keep_')) {
        node.name = name.slice(5);
      } else if (name.startsWith('anim_') || animated.has(name)) {
        // Keep exact name so bake() skips this subtree and AnimationMixer binds to it.
        node.name = name;
      } else {
        // Clear default exporter names on static nodes so bake() merges them into static batches.
        node.name = '';
      }
    }
    return true;
  };

  const base = new THREE.Group();
  const levels: THREE.Group[] = [];

  for (const child of [...root.children]) {
    const name = child.name || '';
    if (!processNode(child, true)) { child.removeFromParent(); continue; }
    const lvMatch = /^lv([1-9]\d*)$/i.exec(name);
    if (lvMatch) {
      const idx = Number(lvMatch[1]) - 1;
      child.name = '';
      const slot = (levels[idx] ??= new THREE.Group());
      slot.add(child);
    } else {
      if (name.startsWith('keep_')) child.name = name.slice(5);
      else if (!name.startsWith('anim_') && !animated.has(name)) child.name = '';
      base.add(child);
    }
  }

  return { url, base, levels, clips, fx };
}

const packedModels: Record<string, string> = import.meta.env?.AW_PACKED_MODELS ?? {};
let reportedFallback = false;

async function fetchGlb(url: string) {
  const packed = packedModels[url];
  if (!packed || typeof DecompressionStream === 'undefined') return loader.loadAsync(url);
  let data: ArrayBuffer;
  try {
    const response = await fetch(packed);
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch (err) {
    // A tab opened before a deploy may still request an older fingerprint.
    if (!reportedFallback) reportMetric('model-fallback');
    reportedFallback = true;
    console.warn(`[model-loader] falling back to ${url}`, err);
    return loader.loadAsync(url);
  }
  return loader.parseAsync(data, THREE.LoaderUtils.extractUrlBase(url));
}

export function loadGlb(url: string, bustCache = false): Promise<GlbAsset> {
  if (!bustCache) {
    const hit = pending.get(url);
    if (hit) return hit;
  }
  const fetchUrl = bustCache ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
  const promise = fetchGlb(fetchUrl).then((gltf) => {
    const asset = normalizeGlb(url, gltf.scene, gltf.animations);
    loaded.set(url, asset);
    return asset;
  });
  pending.set(url, promise);
  return promise;
}

export const getGlb = (url: string) => loaded.get(url);

export function reloadGlb(url: string): Promise<GlbAsset> {
  loaded.delete(url);
  pending.delete(url);
  return loadGlb(url, true);
}

export async function preloadGlbs(urls: string[], onSettled?: (settledCount: number, totalCount: number) => void): Promise<void> {
  const unique = [...new Set(urls)];
  let settledCount = 0;
  await Promise.all(unique.map((u) => loadGlb(u).catch((err) => {
    console.warn(`[model-loader] failed to load ${u}:`, err);
  }).finally(() => onSettled?.(++settledCount, unique.length))));
}

export { applySurfaceState as applyGlbState };

export function instantiateGlb(asset: GlbAsset, opts: { level?: number; state?: SurfaceTintState } = {}): THREE.Group {
  const src = opts.level ? asset.levels[opts.level - 1] : asset.base;
  if (!src) return new THREE.Group();
  const clone = src.clone(true);
  cloneDynamicMaterials(clone, !!opts.state?.mortgaged || !!opts.state?.selected);
  if (opts.state) applySurfaceState(clone, opts.state);
  if (asset.clips.length > 0) {
    const matching = asset.clips.filter((clip) => clip.tracks.some((tr) => {
      const target = tr.name.split('.')[0];
      return target ? !!clone.getObjectByName(target) : false;
    }));
    if (matching.length > 0) {
      const mixer = new THREE.AnimationMixer(clone);
      matching.forEach((clip) => mixer.clipAction(clip).play());
      clone.userData.tick = (t: number) => mixer.setTime(t);
      mixer.setTime(0);
    }
  }
  return clone;
}
