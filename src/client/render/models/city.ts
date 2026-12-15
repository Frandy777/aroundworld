import type * as THREE from 'three';
import { excludeFromMirror } from '../gbuffer';
import { buildTileModel } from './tile-model';

const LEVEL_GLB: Record<number, string> = {
  1: '/models/city/lv1.glb',
  2: '/models/city/lv2.glb',
  3: '/models/city/lv3.glb',
};
const FLAG_GLB = '/models/city/flag.glb';
export const SIGN_GLB = '/models/city/sign.glb';

export const CITY_GLBS = [...Object.values(LEVEL_GLB), FLAG_GLB, SIGN_GLB];

export function building(g: THREE.Group, level: number, regionColor: number, ownerColor: number, mortgaged: boolean) {
  const url = LEVEL_GLB[level];
  if (url) buildTileModel(g, url, { regionColor, ownerColor, mortgaged });
}

export function flag(g: THREE.Group, ownerColor: number, mortgaged = false) {
  buildTileModel(g, FLAG_GLB, { ownerColor, mortgaged });
}

export function sign(g: THREE.Group) {
  buildTileModel(g, SIGN_GLB);
  g.traverse(excludeFromMirror);
}
