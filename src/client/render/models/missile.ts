import type * as THREE from 'three';
import { getGlb, instantiateGlb } from '../model-loader';

export const MISSILE_NAME = 'military-missile';
export const MISSILE_LENGTH = 2.6;
export const MISSILE_SCALE = 1.2;
export const LAUNCH_PAD = { x: -0.22, y: 0.48, z: -0.12 };
export const MISSILE_GLB = '/models/missile.glb';

export function missile(g: THREE.Group) {
  const asset = getGlb(MISSILE_GLB);
  if (asset) g.add(instantiateGlb(asset));
}
