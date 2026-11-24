import type * as THREE from 'three';
import { box, plaque } from '../builder';
import { getGlb, instantiateGlb } from '../model-loader';

const LEVEL_GLB: Record<number, string> = {
  1: '/models/city/lv1.glb',
  2: '/models/city/lv2.glb',
  3: '/models/city/lv3.glb',
};
const FLAG_GLB = '/models/city/flag.glb';
const SIGN_GLB = '/models/city/sign.glb';

export const CITY_GLBS = [...Object.values(LEVEL_GLB), FLAG_GLB, SIGN_GLB];

export function building(g: THREE.Group, lv: number, wall: number, roof: number, m: boolean) {
  const url = LEVEL_GLB[lv];
  const asset = url ? getGlb(url) : undefined;
  if (asset) g.add(instantiateGlb(asset, { state: { wallColor: wall, roofColor: roof, mortgaged: m, ownerColor: m ? null : roof } }));
}

export function flag(g: THREE.Group, color: number) {
  const asset = getGlb(FLAG_GLB);
  if (asset) g.add(instantiateGlb(asset, { state: { ownerColor: color } }));
}

export function sign(g: THREE.Group) {
  const asset = getGlb(SIGN_GLB);
  if (asset) g.add(instantiateGlb(asset));
}

const SPOT = [-0.85, 1.2], BACK = 0x5e3d1e;
export const level = (g: THREE.Group, lv: number, m: boolean) => {
  if (!lv) return;
  const [x, z] = SPOT;
  box(g, 0.1, 0.4, 0.1, 0x8a5a2b, x + 0.5, 0, z - 0.1);
  plaque(g, 'LV ' + lv, m ? '#8c8c8c' : '#ffd23f', '#23263a', 1.0, 0.5, x + 0.5, 0.35, z, 'sign', BACK);
};
