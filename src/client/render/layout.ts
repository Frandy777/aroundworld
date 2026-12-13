import * as THREE from 'three';
import { TEXEL_DENSITY } from '../../shared/materials';

export const BOARD_K = 2, DENSITY = TEXEL_DENSITY, SEA_Y = -0.8;

const S = 3 * BOARD_K, SZ = 92 / DENSITY, TOP = 0.6;
const DIRS: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const MOVES = 'N6 W4 N3 E4 N6 W4 S4 W7 N4 W4 S6 E4 S3 W4 S6 E4 N4 E7 S4 E4';
const cells: [number, number][] = [[0, 0]];
for (const [, d, n] of MOVES.matchAll(/([NSEW])(\d+)/g))
  for (let k = 0; k < +n; k++) { const [x, y] = cells[cells.length - 1], [dx, dy] = DIRS[d]; cells.push([x + dx, y + dy]); }
cells.pop();
const mid = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
const cx = mid(cells.map((c) => c[0])), cy = mid(cells.map((c) => c[1]));
export const POS = cells.map(([x, y]) => new THREE.Vector3((x - cx) * S, TOP, (y - cy) * S));
export { S, TOP, SZ };
export const FOOT = POS.map((p) => [p.x, p.z, SZ / 2, SZ / 2]);

const M = 0.25;
export const LOT = { x: 1.6, z: 1.0 };
export const PAD = { x: 1.6, z: 1.225, w: 2.5, d: 3.25, h: 0.3 };
export const PLATE = { x: M + 1.5 - SZ / 2, z: M + 1.125 - SZ / 2 };
