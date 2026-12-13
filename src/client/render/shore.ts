import * as THREE from 'three';
import { DENSITY, FOOT, POS, SZ, TOP } from './layout';

export const ISLETS: [number, number, number][] = [[-33, -30, 4], [33, -30, 4], [-33, 30, 4], [33, 30, 4], [-82, -8, 7], [82, 10, 7]];

const SHORE = 100, GRID = 400, DAIS = 3.75, RANGE = 8;
export const SEA_PALETTE = ['#1b3f8e', '#20469a', '#264ea6', '#2c57b2', '#3170c0', '#3a92d0', '#5ec2dc'].map((c) => new THREE.Color(c));

const dist = new Uint16Array(GRID * GRID);
export const shore = new THREE.DataTexture(dist, GRID, GRID, THREE.RedFormat, THREE.HalfFloatType);
shore.minFilter = shore.magFilter = THREE.LinearFilter;
const touchingWater = POS.map(() => true);
const gridAt = (v: number) => Math.max(0, Math.min(GRID, Math.round((v + SHORE) * GRID / (2 * SHORE))));

function paintShore(x: number, z: number, radius: number) {
  const reach = radius + SZ / 2 + RANGE;
  const tiles = FOOT.filter(([cx, cz], i) => touchingWater[i] && Math.abs(cx - x) < reach && Math.abs(cz - z) < reach);
  const left = gridAt(x - radius), right = gridAt(x + radius), bottom = gridAt(z + radius);
  for (let j = gridAt(z - radius); j < bottom; j++) for (let i = left; i < right; i++) {
    const wx = ((i + 0.5) / GRID * 2 - 1) * SHORE, wz = ((j + 0.5) / GRID * 2 - 1) * SHORE;
    let d = Math.min(RANGE, Math.hypot(wx, wz) - DAIS);
    for (const [cx, cz, r] of ISLETS) d = Math.min(d, Math.hypot(wx - cx, wz - cz) - r);
    for (const [cx, cz, hx, hz] of tiles) {
      const dx = Math.abs(wx - cx) - hx, dz = Math.abs(wz - cz) - hz;
      if (dx < RANGE && dz < RANGE) d = Math.min(d, Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0));
    }
    dist[j * GRID + i] = THREE.DataUtils.toHalfFloat(Math.max(d, -2));
  }
  shore.needsUpdate = true;
}
paintShore(0, 0, SHORE);

export function updateShore() {
  POS.forEach(({ x, y, z }, i) => {
    // The lift eases back asymptotically. Treat a gap smaller than one texel as contact.
    const touching = y - TOP < 1 / DENSITY;
    if (touching === touchingWater[i]) return;
    touchingWater[i] = touching;
    paintShore(x, z, SZ / 2 + RANGE);
  });
}

export const SHORE_GLSL = /* glsl */`
  uniform sampler2D uShore;
  float shoreDistance(vec2 p) { return texture(uShore, p / ${2 * SHORE}. + 0.5).r; }
`;
