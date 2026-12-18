import * as THREE from 'three';
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { parseAwMaterialMeta } from '../../shared/materials';
import { reportMetric } from '../metrics';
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

interface ModelPackInfo {
  group: string;
  url: string;
  compressedBytes: number;
  count: number;
}

const modelPacks: readonly ModelPackInfo[] | undefined = import.meta.env?.AW_MODEL_PACKS;
const FALLBACK_CONCURRENCY = 6;
const PARSE_CONCURRENCY = 4;
const PACK_RETRIES = 1;
const PACK_MAGIC = 0x4b505741; // 'AWPK' little-endian
const textDecoder = new TextDecoder();
let reportedFallback = false;

function reportModelFallback(err: unknown) {
  if (!reportedFallback) reportMetric('model-fallback');
  reportedFallback = true;
  console.warn('[model-loader] falling back to individual GLBs', err);
}

function parseGlbBuffer(url: string, buffer: ArrayBuffer): Promise<GlbAsset> {
  const hit = pending.get(url);
  if (hit) return hit;
  const promise = loader.parseAsync(buffer, THREE.LoaderUtils.extractUrlBase(url)).then((gltf) => {
    const asset = normalizeGlb(url, gltf.scene, gltf.animations);
    loaded.set(url, asset);
    return asset;
  }).catch((err) => {
    pending.delete(url);
    throw err;
  });
  pending.set(url, promise);
  return promise;
}

class StreamByteReader {
  private readonly chunks: Uint8Array[] = [];
  private headOffset = 0;
  private bufferedBytes = 0;
  private ended = false;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader;
  }

  private async ensure(byteCount: number) {
    while (this.bufferedBytes < byteCount) {
      if (this.ended) throw new Error('Unexpected end of model pack stream');
      const { value, done } = await this.reader.read();
      if (done) {
        this.ended = true;
        if (this.bufferedBytes < byteCount) throw new Error('Truncated model pack stream');
        return;
      }
      if (value && value.byteLength > 0) {
        this.chunks.push(value);
        this.bufferedBytes += value.byteLength;
      }
    }
  }

  async readBytes(byteCount: number): Promise<Uint8Array<ArrayBuffer>> {
    await this.ensure(byteCount);
    const out = new Uint8Array(new ArrayBuffer(byteCount));
    let written = 0;
    while (written < byteCount) {
      const head = this.chunks[0];
      const available = head.byteLength - this.headOffset;
      const take = Math.min(available, byteCount - written);
      out.set(head.subarray(this.headOffset, this.headOffset + take), written);
      written += take;
      this.headOffset += take;
      this.bufferedBytes -= take;
      if (this.headOffset >= head.byteLength) {
        this.chunks.shift();
        this.headOffset = 0;
      }
    }
    return out;
  }
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const count = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await worker(item);
    }
  }));
}

// Shared parse-slot limiter across concurrent model packs so in-flight GLB memory stays bounded.
class ParseLimiter {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  private readonly tasks = new Set<Promise<void>>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async schedule(run: () => Promise<void>) {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    const task = run().finally(() => {
      this.active--;
      this.tasks.delete(task);
      this.waiters.shift()?.();
    });
    this.tasks.add(task);
  }

  async drain() {
    while (this.tasks.size) await Promise.all([...this.tasks]);
  }
}

async function preloadFromPacks(urls: string[], onProgress?: (fraction: number) => void): Promise<boolean> {
  if (!modelPacks?.length || typeof DecompressionStream === 'undefined' || typeof TransformStream === 'undefined') return false;
  const wanted = new Set(urls);
  const packState = modelPacks.map((pack) => ({
    received: 0,
    total: Math.max(1, pack.compressedBytes),
    parsed: 0,
    entries: Math.max(1, pack.count),
  }));

  const report = () => {
    if (!onProgress) return;
    let receivedSum = 0, totalSum = 0, parsedSum = 0, entriesSum = 0;
    for (const s of packState) {
      receivedSum += Math.min(s.received, s.total);
      totalSum += s.total;
      parsedSum += Math.min(s.parsed, s.entries);
      entriesSum += s.entries;
    }
    const downloadFraction = totalSum > 0 ? Math.min(1, receivedSum / totalSum) : 1;
    const parseFraction = entriesSum > 0 ? Math.min(1, parsedSum / entriesSum) : 1;
    onProgress(downloadFraction * 0.8 + parseFraction * 0.2);
  };

  const limiter = new ParseLimiter(PARSE_CONCURRENCY);
  let anyFailed = false;

  const loadOnePack = async (pack: ModelPackInfo, state: (typeof packState)[number]): Promise<void> => {
    for (let attempt = 0; attempt <= PACK_RETRIES; attempt++) {
      state.received = 0;
      state.parsed = 0;
      try {
        const response = await fetch(pack.url, { mode: 'cors', credentials: 'same-origin' });
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        const contentLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > 0) state.total = contentLength;

        const meter = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, controller) {
            state.received += chunk.byteLength;
            report();
            controller.enqueue(chunk);
          },
        });
        const stream = response.body.pipeThrough(meter).pipeThrough(new DecompressionStream('gzip'));
        const reader = new StreamByteReader(stream.getReader());

        const header = await reader.readBytes(12);
        const headerView = new DataView(header.buffer);
        if (headerView.getUint32(0, true) !== PACK_MAGIC || headerView.getUint32(4, true) !== 1) {
          throw new Error(`Invalid model pack header (${pack.group})`);
        }
        const entryCount = headerView.getUint32(8, true);
        state.entries = Math.max(1, entryCount);

        for (let i = 0; i < entryCount; i++) {
          const meta = await reader.readBytes(6);
          const metaView = new DataView(meta.buffer);
          const urlLen = metaView.getUint16(0, true);
          const glbLen = metaView.getUint32(2, true);
          const url = textDecoder.decode(await reader.readBytes(urlLen));
          const glbBytes = await reader.readBytes(glbLen);
          if (!wanted.has(url) || loaded.has(url) || pending.has(url)) {
            state.parsed++;
            report();
            continue;
          }
          await limiter.schedule(async () => {
            try {
              await parseGlbBuffer(url, glbBytes.buffer);
            } catch (err) {
              console.warn(`[model-loader] failed to parse ${url}:`, err);
            } finally {
              state.parsed++;
              report();
            }
          });
        }

        state.received = state.total;
        report();
        return;
      } catch (err) {
        if (attempt < PACK_RETRIES) {
          console.warn(`[model-loader] retrying pack ${pack.group}:`, err);
          continue;
        }
        anyFailed = true;
        reportModelFallback(err);
      }
    }
  };

  await Promise.all(modelPacks.map((pack, index) => loadOnePack(pack, packState[index])));
  // Drain every in-flight parse before fallback checks which URLs are still missing.
  await limiter.drain();
  return !anyFailed;
}

export function loadGlb(url: string, bustCache = false): Promise<GlbAsset> {
  if (!bustCache) {
    const hit = pending.get(url);
    if (hit) return hit;
  }
  const fetchUrl = bustCache ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
  const promise = loader.loadAsync(fetchUrl).then((gltf) => {
    const asset = normalizeGlb(url, gltf.scene, gltf.animations);
    loaded.set(url, asset);
    return asset;
  }).catch((err) => {
    pending.delete(url);
    throw err;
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

export async function preloadGlbs(urls: string[], onProgress?: (fraction: number) => void): Promise<void> {
  const unique = [...new Set(urls)];
  if (!unique.length) {
    onProgress?.(1);
    return;
  }
  const fromPack = await preloadFromPacks(unique, onProgress);
  const missing = unique.filter((u) => !loaded.has(u));
  if (!missing.length) {
    onProgress?.(1);
    return;
  }
  if (!fromPack && modelPacks?.length && typeof DecompressionStream === 'undefined') {
    reportModelFallback(new Error('DecompressionStream unavailable'));
  }
  let settledCount = unique.length - missing.length;
  await runPool(missing, FALLBACK_CONCURRENCY, async (u) => {
    try {
      await loadGlb(u);
    } catch (err) {
      console.warn(`[model-loader] failed to load ${u}:`, err);
    } finally {
      settledCount++;
      onProgress?.(settledCount / unique.length);
    }
  });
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
