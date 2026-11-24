import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toon } from './scene';
import { emitFloor, flat, lit, nightlit, switchOf } from './light';
import { INK } from './builder';

export interface MaterialRole {
  ownerLight: boolean;
  tintOwner: boolean;
  tintWall: boolean;
  tintPlayer: 'main' | 'dark' | 'light' | null;
  tintAccent: boolean;
  isTrans: boolean;
  isNeon: boolean;
  isNight: boolean;
  isFlat: boolean;
  baseColor: number;
}

export interface GlbAsset {
  url: string;
  base: THREE.Group;
  levels: THREE.Group[];
  clips: THREE.AnimationClip[];
  fx: Record<string, THREE.Vector3>;
}

export interface GlbState {
  ownerColor?: number | null;
  wallColor?: number;
  roofColor?: number;
  mortgaged?: boolean;
  accentColor?: number;
  playerColor?: number;
}

const loader = new GLTFLoader();
const pending = new Map<string, Promise<GlbAsset>>();
const loaded = new Map<string, GlbAsset>();

function parseRole(name: string, src: THREE.Material): MaterialRole {
  const n = name.toLowerCase();
  const std = src as THREE.MeshStandardMaterial;
  const baseColor = std.color ? std.color.getHex() : 0xffffff;
  const isNeon = /(?:^|_)neon(?:_|$)/.test(n) || n.includes('_emissive');
  const isNight = /(?:^|_)night(?:_|$)/.test(n);
  const isFlat = /(?:^|_)flat(?:_|$)/.test(n);
  const isTrans = /(?:^|_)trans(?:_|$)/.test(n) || src.transparent;
  const ownerLight = n.includes('_owner_light');
  const tintOwner = n.includes('_tint_owner') || n.includes('_tint_roof');
  const tintWall = n.includes('_tint_wall');
  const tintPlayer = n.includes('_tint_player_dark') ? 'dark' : n.includes('_tint_player_light') ? 'light' : n.includes('_tint_player') ? 'main' : null;
  const tintAccent = n.includes('_tint_accent');
  return { ownerLight, tintOwner, tintWall, tintPlayer, tintAccent, isTrans, isNeon, isNight, isFlat, baseColor };
}

function isDynamic(r: MaterialRole) {
  return r.ownerLight || r.tintOwner || r.tintWall || r.tintPlayer !== null || r.tintAccent;
}

function adaptTexture(tex: THREE.Texture | null | undefined) {
  if (!tex) return undefined;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapNearestFilter;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const SRGB_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const linToSrgb = (v: number) => {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return Math.round(c * 255);
};

// Standard GPU mipmap generation averages sRGB bytes directly, which destroys sparse emissive
// energy at distance (gamma-incorrect). Averaging in linear space with premultiplied alpha
// preserves light energy without dilating windows into solid blobs at grazing angles.
function buildLinearMipmapTexture(tex: THREE.Texture): THREE.Texture {
  if (typeof document === 'undefined') return tex;
  const img = tex.image as { width?: number; height?: number } | undefined;
  const w0 = img?.width ?? 0;
  const h0 = img?.height ?? 0;
  if (w0 <= 1 && h0 <= 1) return tex;

  const cv = document.createElement('canvas');
  cv.width = w0;
  cv.height = h0;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (!ctx) return tex;
  ctx.drawImage(img as CanvasImageSource, 0, 0);

  const raw0 = new Uint8Array(ctx.getImageData(0, 0, w0, h0).data);
  const mipmaps: { data: Uint8Array; width: number; height: number }[] = [{ data: raw0, width: w0, height: h0 }];

  // Keep working mip buffer in premultiplied linear RGBA so energy is conserved across levels.
  let prev = new Float32Array(w0 * h0 * 4);
  for (let i = 0; i < w0 * h0; i++) {
    const a = raw0[i * 4 + 3] / 255;
    prev[i * 4] = SRGB_TO_LIN[raw0[i * 4]] * a;
    prev[i * 4 + 1] = SRGB_TO_LIN[raw0[i * 4 + 1]] * a;
    prev[i * 4 + 2] = SRGB_TO_LIN[raw0[i * 4 + 2]] * a;
    prev[i * 4 + 3] = a;
  }

  let w = w0;
  let h = h0;
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    const nextLin = new Float32Array(nw * nh * 4);
    const nextBytes = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const y0 = y * 2;
      const y1 = y === nh - 1 ? h : Math.min(h, y0 + 2);
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2;
        const x1 = x === nw - 1 ? w : Math.min(w, x0 + 2);
        let r = 0, g = 0, b = 0, a = 0, count = 0;
        for (let sy = y0; sy < y1; sy++) {
          for (let sx = x0; sx < x1; sx++) {
            const idx = (sy * w + sx) * 4;
            r += prev[idx];
            g += prev[idx + 1];
            b += prev[idx + 2];
            a += prev[idx + 3];
            count++;
          }
        }
        const inv = 1 / count;
        r *= inv; g *= inv; b *= inv; a *= inv;
        const out = (y * nw + x) * 4;
        nextLin[out] = r;
        nextLin[out + 1] = g;
        nextLin[out + 2] = b;
        nextLin[out + 3] = a;
        const unpremul = a > 1e-4 ? 1 / a : 0;
        nextBytes[out] = linToSrgb(r * unpremul);
        nextBytes[out + 1] = linToSrgb(g * unpremul);
        nextBytes[out + 2] = linToSrgb(b * unpremul);
        nextBytes[out + 3] = Math.round(a * 255);
      }
    }
    mipmaps.push({ data: nextBytes, width: nw, height: nh });
    prev = nextLin;
    w = nw;
    h = nh;
  }

  const out = new THREE.DataTexture(mipmaps[0].data, w0, h0, THREE.RGBAFormat);
  out.name = tex.name;
  out.mipmaps = mipmaps as unknown as ImageData[];
  out.generateMipmaps = false;
  out.flipY = tex.flipY;
  out.wrapS = tex.wrapS;
  out.wrapT = tex.wrapT;
  out.magFilter = THREE.NearestFilter;
  out.minFilter = THREE.LinearMipmapLinearFilter;
  out.anisotropy = 8;
  out.colorSpace = THREE.SRGBColorSpace;
  out.needsUpdate = true;
  return out;
}

function adaptMaterial(src: THREE.Material): THREE.Material {
  const std = src as THREE.MeshStandardMaterial;
  const role = parseRole(src.name || '', src);
  const map = adaptTexture(std.map);
  const rawEmissive = std.emissiveMap;
  const emissiveMap = rawEmissive ? buildLinearMipmapTexture(adaptTexture(rawEmissive === std.map ? rawEmissive.clone() : rawEmissive)!) : undefined;

  const color = std.color ? std.color.clone() : new THREE.Color(0xffffff);
  const side = role.isTrans ? THREE.DoubleSide : src.side;
  const srcStrength = Number.isFinite(std.emissiveIntensity) && std.emissiveIntensity > 0 ? std.emissiveIntensity : 1;
  const emissiveIntensity = role.isNeon && srcStrength === 1 ? 1.35 : srcStrength;
  const hasEmission = !!emissiveMap || role.isNight || role.ownerLight || role.isNeon;

  const mat = toon(color, {
    map,
    ...(emissiveMap ? { emissive: role.tintOwner && role.isNeon ? 0x000000 : 0xffffff, emissiveMap, emissiveIntensity } : {}),
    transparent: role.isTrans,
    opacity: src.opacity,
    depthWrite: !role.isTrans,
    alphaTest: src.alphaTest,
    side,
  });

  if (hasEmission && !emissiveMap) {
    const em = std.emissive && std.emissive.getHex() !== 0 ? std.emissive : color;
    nightlit(mat, em, emissiveIntensity);
  }
  if (role.isNeon) emitFloor(mat, 0.55);
  if (role.isFlat) flat(mat, 0.8);
  if (role.ownerLight) switchOf(mat).value = 0;

  mat.name = src.name;
  mat.userData.bbRole = role;
  return mat;
}

function cloneDynamicMaterials(root: THREE.Object3D, cloneAll = false) {
  const map = new Map<THREE.Material, THREE.Material>();
  const cloneOne = (m: THREE.Material) => {
    const role = m.userData.bbRole as MaterialRole | undefined;
    if (!role || (!cloneAll && !isDynamic(role))) return m;
    let c = map.get(m);
    if (!c) {
      c = m.clone();
      if (c instanceof THREE.MeshToonMaterial) c.onBeforeCompile = lit;
      c.userData = { ...m.userData };
      if (role.ownerLight) c.userData.on = { value: switchOf(m).value };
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
  const matCache = new Map<THREE.Material, THREE.Material>();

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
      const mats = [node.material].flat();
      const trans = mats.every((m) => (m.userData.bbRole as MaterialRole | undefined)?.isTrans);
      node.castShadow = !trans;
      node.receiveShadow = !trans;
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

export function loadGlb(url: string, bustCache = false): Promise<GlbAsset> {
  if (!bustCache) {
    const hit = pending.get(url);
    if (hit) return hit;
  }
  const fetchUrl = bustCache ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
  const promise = new Promise<GlbAsset>((resolve, reject) => {
    loader.load(
      fetchUrl,
      (gltf) => {
        const asset = normalizeGlb(url, gltf.scene, gltf.animations);
        loaded.set(url, asset);
        resolve(asset);
      },
      undefined,
      reject,
    );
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

export async function preloadGlbs(urls: string[]): Promise<void> {
  const unique = [...new Set(urls)];
  await Promise.all(unique.map((u) => loadGlb(u).catch((err) => {
    console.warn(`[model-loader] failed to load ${u}:`, err);
  })));
}

export function applyGlbState(root: THREE.Object3D, state: GlbState) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const m of [o.material].flat()) {
      const role = m.userData.bbRole as MaterialRole | undefined;
      if (!role) continue;
      if (role.ownerLight) {
        const on = state.ownerColor !== undefined ? state.ownerColor !== null : !state.mortgaged;
        switchOf(m).value = on ? 1 : 0;
      }
      const mat = m as THREE.MeshToonMaterial | THREE.MeshBasicMaterial;
      if (role.tintOwner) {
        if (state.roofColor !== undefined) mat.color.setHex(state.roofColor);
        else if (state.ownerColor !== undefined) mat.color.setHex(state.ownerColor ?? INK);
        if (mat instanceof THREE.MeshToonMaterial && mat.emissiveMap && state.ownerColor !== undefined) {
          mat.emissive.setHex(state.ownerColor ?? 0);
        }
      } else if (role.tintWall && state.wallColor !== undefined) {
        mat.color.setHex(state.wallColor);
      } else if (role.tintAccent && state.accentColor !== undefined) {
        mat.color.setHex(state.accentColor);
      } else if (role.tintPlayer && state.playerColor !== undefined) {
        mat.color.setHex(state.playerColor);
        if (role.tintPlayer === 'dark') mat.color.multiplyScalar(0.7);
        else if (role.tintPlayer === 'light') mat.color.lerp(new THREE.Color(0xffffff), 0.35);
      } else if (state.mortgaged && !role.isNeon) {
        mat.color.setHex(0x8c8c8c);
      }
    }
  });
}

export function instantiateGlb(asset: GlbAsset, opts: { level?: number; state?: GlbState } = {}): THREE.Group {
  const src = opts.level ? asset.levels[opts.level - 1] : asset.base;
  if (!src) return new THREE.Group();
  const clone = src.clone(true);
  cloneDynamicMaterials(clone, !!opts.state?.mortgaged);
  if (opts.state) applyGlbState(clone, opts.state);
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
