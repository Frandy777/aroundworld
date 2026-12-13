import type * as THREE from 'three';
import { excludeFromMirror } from '../gbuffer';
import { getGlb, instantiateGlb } from '../model-loader';

const LEVEL_GLB: Record<number, string> = {
  1: '/models/city/lv1.glb',
  2: '/models/city/lv2.glb',
  3: '/models/city/lv3.glb',
};
const FLAG_GLB = '/models/city/flag.glb';
const SIGN_GLB = '/models/city/sign.glb';

export const CITY_GLBS = [...Object.values(LEVEL_GLB), FLAG_GLB, SIGN_GLB];

export function building(g: THREE.Group, level: number, regionColor: number, ownerColor: number, mortgaged: boolean) {
  const url = LEVEL_GLB[level];
  const asset = url ? getGlb(url) : undefined;
  if (asset) {
    g.add(instantiateGlb(asset, { state: { regionColor, ownerColor, mortgaged } }));
  }
}

export function flag(g: THREE.Group, ownerColor: number, mortgaged = false) {
  const asset = getGlb(FLAG_GLB);
  if (asset) g.add(instantiateGlb(asset, { state: { ownerColor, mortgaged } }));
}

export function sign(g: THREE.Group) {
  const asset = getGlb(SIGN_GLB);
  if (!asset) return;
  const saleSign = instantiateGlb(asset);
  saleSign.traverse(excludeFromMirror);
  g.add(saleSign);
}
