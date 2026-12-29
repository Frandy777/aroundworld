import * as THREE from 'three';
import { DEFAULT_MATCH, type BoardLayoutSpec, type BoardScenerySpec } from '../../shared/match';
import { TEXEL_DENSITY } from '../../shared/materials';

export const BOARD_K = 2, DENSITY = TEXEL_DENSITY, SEA_Y = -0.8;

export const S = 3 * BOARD_K, SZ = 92 / DENSITY, TOP = 0.6;
const DIRS: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const M = 0.25;
export const LOT = { x: 1.6, z: 1.0 };
export const PAD = { x: 1.6, z: 1.225, w: 2.5, d: 3.25, h: 0.3 };
export const PLATE = { x: M + 1.5 - SZ / 2, z: M + 1.125 - SZ / 2 };

export interface BoardGeometry extends BoardScenerySpec {
  pos: THREE.Vector3[];
  foot: [number, number, number, number][];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number; spanX: number; spanZ: number; halfX: number; halfZ: number };
  dais: NonNullable<BoardScenerySpec['dais']> | null;
  hasExplicitScenery: boolean;
}

export function buildLayout(spec: BoardLayoutSpec): BoardGeometry {
  const cells: [number, number][] = [], seen = new Set<string>();
  let x = 0, z = 0, left = 0, right = 0, top = 0, bottom = 0;
  for (const move of spec.moves.trim().split(/\s+|(?=[NSEW])/)) {
    const parsed = /^([NSEW])(\d+)$/.exec(move);
    if (!parsed || !Number.isSafeInteger(+parsed[2]) || !+parsed[2]) throw new Error(`Invalid board move: ${move}`);
    const [dx, dz] = DIRS[parsed[1]];
    for (let k = 0; k < +parsed[2]; k++) {
      const key = `${x},${z}`;
      if (seen.has(key)) throw new Error(`Board revisits ${key}`);
      seen.add(key);
      cells.push([x, z]);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, z); bottom = Math.max(bottom, z);
      x += dx; z += dz;
    }
  }
  if (cells.length < 4 || x || z) throw new Error('Board must form a closed loop');
  const cx = (left + right) / 2, cz = (top + bottom) / 2;
  const pos = cells.map(([x, z]) => new THREE.Vector3((x - cx) * S, TOP, (z - cz) * S));
  const foot: BoardGeometry['foot'] = pos.map(({ x, z }) => [x, z, SZ / 2, SZ / 2]);
  const spanX = (right - left) * S + SZ, spanZ = (bottom - top) * S + SZ;
  const halfX = spanX / 2, halfZ = spanZ / 2;
  const bounds = { minX: -halfX, maxX: halfX, minZ: -halfZ, maxZ: halfZ, spanX, spanZ, halfX, halfZ };
  if (spec.scenery) return { pos, foot, bounds, ...spec.scenery, dais: spec.scenery.dais ?? null, hasExplicitScenery: true };

  const edge = Math.max(halfX, halfZ);
  const clear = foot.every(([x, z, hx, hz]) => Math.hypot(Math.max(0, Math.abs(x) - hx), Math.max(0, Math.abs(z) - hz)) > 3.75);
  const outer = Math.hypot(halfX, halfZ) + 4 * S;
  return {
    pos, foot, bounds, hasExplicitScenery: false, dais: clear ? [0, 0, 3.75] : null,
    islets: [[-outer, -halfZ, 4], [outer, -halfZ, 4], [-outer, halfZ, 4], [outer, halfZ, 4]],
    shoreHalfExtent: outer + 2 * S, fitSpan: 2 * (edge + S), panBounds: { x: halfX + S, z: halfZ + S },
  };
}

let activeLayout = buildLayout(DEFAULT_MATCH.board.layout);
export const currentLayout = () => activeLayout;
export function setActiveLayout(layout: BoardGeometry) { activeLayout = layout; }
