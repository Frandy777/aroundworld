import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lodMap, pixelTexture, texels, toon, DENSITY } from './scene';
import { flat } from './light';
import { canvas, filler, ink, inkWidth, inkHeight, type Fill } from './art';
import { SZ, SLAB } from './layout';

export const memo = <A extends unknown[], R>(fn: (...a: A) => R) => { const c = new Map<string, R>(); return (...a: A): R => { const k = a.join('|'); if (!c.has(k)) c.set(k, fn(...a)); return c.get(k)!; }; };
const tex = (w: number, h: number, draw: (f: Fill, w: number, h: number, g: CanvasRenderingContext2D) => void, repeat?: number) => pixelTexture(canvas(w, h, (g, W, H) => draw(filler(g), W, H, g)), repeat);

export const sideTex = memo((L: number) => {
  const c = [3, 4, 8][L], rows = [2, 3, 3][L], wl = [1, 2, 5][L], jp = [8, 8, 16][L], top = L === 2 ? 2 : 1;
  const t = tex(texels(SZ / 2, L), texels(SLAB, L), (f, w, h) => {
    f('#bcbcbc', 0, 0, w, h); f('#f2f2f2', 0, 0, w, 1); if (L === 2) f('#dadada', 0, 1, w, 1);
    for (let r = 0; r < rows; r++) {
      const y = top + r * c;
      f('#d2d2d2', 0, y, w, 1); f('#7c7c7c', 0, y + c - 1, w, 1);
      for (let x = (r & 1) * (jp / 2); x < w; x += jp) f('#7c7c7c', x, y, 1, c - 1);
    }
    f('#6a6a6a', 0, h - wl, w, wl);
  });
  t.wrapS = THREE.RepeatWrapping; t.repeat.x = 2;
  return t;
});

const plate = memo((bg: string, fg: string, W: number, H: number, text: string, s: number, L: number) => {
  const k = 2 ** (2 - L), sl = s / k;
  return tex(Math.round(W / k), Math.round(H / k), (f, w, h, g) => {
    f(bg, 0, 0, w, h);
    if (H > 8) for (const [x, y, bw, bh] of [[0, 0, w, 1], [0, h - 1, w, 1], [0, 0, 1, h], [w - 1, 0, 1, h]]) f(fg, x, y, bw, bh);
    const tw = inkWidth(text) * sl, th = inkHeight(text) * sl;
    if (sl >= 1 && tw + 2 <= w && th + (H > 8 ? 2 : 0) <= h) { g.fillStyle = fg; ink(g, text, (w - tw) >> 1, ((h - th) >> 1) + th, sl); }
  });
});
const plateMat = memo((bg: string, fg: string, W: number, H: number, text: string, s: number, neon: boolean) => {
  const make = (L: number) => plate(bg, fg, W, H, text, s, L);
  return neon ? lodMap(new THREE.MeshBasicMaterial(), make) : flat(lodMap(toon(0xffffff), make));
});

export const INK = 0x23263a;
const geo = memo((w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d));
const mat = memo((c: THREE.ColorRepresentation) => toon(c));
const part = (g: THREE.Group, geometry: THREE.BufferGeometry, h: number, material: THREE.Material | THREE.Material[], x: number, y: number, z: number) => {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y + h / 2, z);
  m.castShadow = m.receiveShadow = true;
  g.add(m);
  return m;
};

let K = 1;
export const PK = 1.25;
export const box = (g: THREE.Group, w: number, h: number, d: number, color: THREE.ColorRepresentation, x = 0, y = 0, z = 0, m: THREE.Material | THREE.Material[] = mat(color)) => part(g, geo(w * K, h * K, d * K), h * K, m, x * K, y * K, z * K);
export const plaque = (g: THREE.Group, text: string, bg: string, fg: string, w: number, h: number, x: number, y: number, z: number, lit: 'sign' | 'neon' = 'sign', back?: THREE.ColorRepresentation, s = 1) => {
  const side = mat(bg), W = Math.max(texels(w * K), inkWidth(text) * s + 2), H = texels(h * K);
  return part(g, geo(W / DENSITY, H / DENSITY, 0.12 * K), H / DENSITY, [side, side, side, side, plateMat(bg, fg, W, H, text, s, lit === 'neon'), back === undefined ? side : mat(back)], x * K, y * K, z * K);
};

export type Prop = [color: number, w: number, h: number, d: number, x: number, y: number, z: number] | ((g: THREE.Group) => void);
export interface ModelDef {
  key: string;
  props?: Prop[];
  scale?: number;
  levels?: Prop[][];
  glb?: string;
  augment?: (root: THREE.Group, ctx: { fx: Record<string, THREE.Vector3> }) => void;
  owner?: (color: number | null) => void;
}
export const drawProps = (g: THREE.Group, props: Prop[], k = PK) => {
  K = k;
  for (const r of props) typeof r === 'function' ? r(g) : box(g, r[1], r[2], r[3], r[0], r[4], r[5], r[6]);
  K = 1;
};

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
  const bins = new Map<string, { src: THREE.Mesh; material: THREE.Material; geometries: THREE.BufferGeometry[] }>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const to = new THREE.Matrix4(), mats = [m.material].flat(), g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    for (let p: THREE.Object3D = m; p !== root; p = p.parent!) { p.updateMatrix(); to.premultiply(p.matrix); }
    for (const { start, count, materialIndex = 0 } of Array.isArray(m.material) ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }]) {
      const material = mats[materialIndex], k = [material.uuid, m.castShadow, m.receiveShadow].join(), cut = new THREE.BufferGeometry();
      for (const [name, a] of Object.entries(g.attributes)) cut.setAttribute(name, new THREE.BufferAttribute(a.array.slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize));
      (bins.get(k) ?? bins.set(k, { src: m, material, geometries: [] }).get(k)!).geometries.push(cut.applyMatrix4(to));
    }
  });
  root.clear();
  for (const { src, material, geometries } of bins.values()) {
    const m = new THREE.Mesh(mergeGeometries(geometries), material);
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
export const freeBaked = (root: THREE.Object3D) => root.traverse((o) => {
  const m = o as THREE.Mesh;
  if (m.isMesh && m.geometry.userData.own) m.geometry.dispose();
});
