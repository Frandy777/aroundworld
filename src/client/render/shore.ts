import * as THREE from 'three';
import { FOOT, SZ } from './layout';

type Disk = [number, number, number];
export const ISLETS: Disk[] = [[-33, -30, 4], [33, -30, 4], [-33, 30, 4], [33, 30, 4], [-82, -8, 7], [82, 10, 7]];
export const DAIS: Disk = [0, 0, 3.75];

const SHORE = 100, GRID = 400, RANGE = 8;
export const SEA_PALETTE = ['#1b3f8e', '#20469a', '#264ea6', '#2c57b2', '#3170c0', '#3a92d0', '#5ec2dc'].map((c) => new THREE.Color(c));

// Zero distance means breaking surf. Until the models arrive every texel is open sea.
const dist = new Uint16Array(GRID * GRID).fill(THREE.DataUtils.toHalfFloat(RANGE));
export const shore = new THREE.DataTexture(dist, GRID, GRID, THREE.RedFormat, THREE.HalfFloatType);
shore.minFilter = shore.magFilter = THREE.LinearFilter;
shore.needsUpdate = true;
const touchingWater = FOOT.map(() => false);
const disks = new Set<Disk>();
const gridAt = (v: number) => Math.max(0, Math.min(GRID, Math.round((v + SHORE) * GRID / (2 * SHORE))));

function paintShore(x: number, z: number, radius: number) {
  const reach = radius + SZ / 2 + RANGE;
  const tiles = FOOT.filter(([cx, cz], i) => touchingWater[i] && Math.abs(cx - x) < reach && Math.abs(cz - z) < reach);
  const nearby = [...disks].filter(([cx, cz, r]) => Math.abs(cx - x) < radius + r + RANGE && Math.abs(cz - z) < radius + r + RANGE);
  const left = gridAt(x - radius), right = gridAt(x + radius), bottom = gridAt(z + radius);
  for (let j = gridAt(z - radius); j < bottom; j++) for (let i = left; i < right; i++) {
    const wx = ((i + 0.5) / GRID * 2 - 1) * SHORE, wz = ((j + 0.5) / GRID * 2 - 1) * SHORE;
    let d = RANGE;
    for (const [cx, cz, r] of nearby) d = Math.min(d, Math.hypot(wx - cx, wz - cz) - r);
    for (const [cx, cz, hx, hz] of tiles) {
      const dx = Math.abs(wx - cx) - hx, dz = Math.abs(wz - cz) - hz;
      if (dx < RANGE && dz < RANGE) d = Math.min(d, Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0));
    }
    dist[j * GRID + i] = THREE.DataUtils.toHalfFloat(Math.max(d, -2));
  }
  shore.needsUpdate = true;
}

export function setDiskShore(disk: Disk, present: boolean) {
  if (disks.has(disk) === present) return;
  if (present) disks.add(disk);
  else disks.delete(disk);
  const [x, z, r] = disk;
  paintShore(x, z, r + RANGE);
}

export function setTileShore(i: number, touching: boolean) {
  if (touchingWater[i] === touching) return;
  touchingWater[i] = touching;
  const [x, z] = FOOT[i];
  paintShore(x, z, SZ / 2 + RANGE);
}

export const SHORE_GLSL = /* glsl */`
  uniform sampler2D uShore;
  float shoreDistance(vec2 p) { return texture(uShore, p / ${2 * SHORE}. + 0.5).r; }
`;
