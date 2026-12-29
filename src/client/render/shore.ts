import * as THREE from 'three';
import { currentLayout, SZ, type BoardGeometry } from './layout';

type Disk = BoardGeometry['islets'][number];
let { foot, shoreHalfExtent } = currentLayout();
export const uShoreSpan = { value: 2 * shoreHalfExtent };

const GRID = 400, RANGE = 8;
export const SEA_PALETTE = ['#1b3f8e', '#20469a', '#264ea6', '#2c57b2', '#3170c0', '#3a92d0', '#5ec2dc'].map((c) => new THREE.Color(c));

// Zero distance means breaking surf. Until the models arrive every texel is open sea.
const dist = new Uint16Array(GRID * GRID).fill(THREE.DataUtils.toHalfFloat(RANGE));
export const shore = new THREE.DataTexture(dist, GRID, GRID, THREE.RedFormat, THREE.HalfFloatType);
shore.minFilter = shore.magFilter = THREE.LinearFilter;
shore.needsUpdate = true;
let touchingWater = foot.map(() => false);
const disks = new Set<Disk>();
const gridAt = (v: number) => Math.max(0, Math.min(GRID, Math.round((v + shoreHalfExtent) * GRID / (2 * shoreHalfExtent))));

export function resetShore(layout: BoardGeometry) {
  ({ foot, shoreHalfExtent } = layout);
  uShoreSpan.value = 2 * shoreHalfExtent;
  touchingWater = foot.map(() => false);
  disks.clear();
  dist.fill(THREE.DataUtils.toHalfFloat(RANGE));
  shore.needsUpdate = true;
}

function paintShore(x: number, z: number, radius: number) {
  const reach = radius + SZ / 2 + RANGE;
  const tiles = foot.filter(([cx, cz], i) => touchingWater[i] && Math.abs(cx - x) < reach && Math.abs(cz - z) < reach);
  const nearby = [...disks].filter(([cx, cz, r]) => Math.abs(cx - x) < radius + r + RANGE && Math.abs(cz - z) < radius + r + RANGE);
  const left = gridAt(x - radius), right = gridAt(x + radius), bottom = gridAt(z + radius);
  for (let j = gridAt(z - radius); j < bottom; j++) for (let i = left; i < right; i++) {
    const wx = ((i + 0.5) / GRID * 2 - 1) * shoreHalfExtent, wz = ((j + 0.5) / GRID * 2 - 1) * shoreHalfExtent;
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
  const [x, z] = foot[i];
  paintShore(x, z, SZ / 2 + RANGE);
}

export const SHORE_GLSL = /* glsl */`
  uniform sampler2D uShore;
  uniform float uShoreSpan;
  float shoreDistance(vec2 p) { return textureLod(uShore, p / uShoreSpan + 0.5, 0.).r; }
`;

export const SWELL_GLSL = /* glsl */`
  float swellAt(vec2 p, float time) {
    return sin(dot(p, vec2(0.29, -0.22)) + time * 0.38);
  }
  float warpAt(vec2 p, float time, float swell) {
    return swell + 0.78 * sin(dot(p, vec2(0.19, 0.38)) - time * 0.21);
  }
`;

export const SURF_UNIFORMS = { uShoreSpan, uShore: { value: shore }, uSurfTime: { value: 0 } };
export const SURF_GLSL = /* glsl */`
  ${SHORE_GLSL}
  ${SWELL_GLSL}
  uniform float uSurfTime;
  const vec3 FOAM = vec3(0.64, 0.87, 0.9);
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  struct Surf { float age, strength, chop, grain, impact; };
  Surf surfAt(vec2 p) {
    float t = uSurfTime;
    float swell = swellAt(p, t), warp = warpAt(p, t, swell);
    // Keep one clock across corners and tile seams. Zero is the moment of impact.
    float phase = t + dot(p, vec2(0.21, -0.17)) + 0.76 * warp
                + 0.24 * sin(dot(p, vec2(0.64, 0.75)) - t * 0.6);
    float age = mod(phase + 1.65, 3.8) - 1.65;
    float strength = 0.18 + 0.44 * smoothstep(-0.94, 0.85, sin(dot(p, vec2(1.05, 1.24)) - t * 0.68 + swell));
    float chop = sin(dot(p, vec2(3.3, -2.7)) + t * 1.25 + warp)
               + 0.55 * sin(dot(p, vec2(5.1, 4.2)) - t * 1.4);
    float grain = hash(floor(p * 12.)) - 0.5;
    float impact = smoothstep(-0.18, 0.1, age) * (1. - smoothstep(0.12, 0.82, age));
    return Surf(age, strength, chop, grain, impact);
  }
`;
