import * as THREE from 'three';
import { FORWARD_LAYER } from './gbuffer';
import { UnlitMaterial } from './unlit';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { sky } from './sky';
import { setDiskShore } from './shore';
import { currentLayout, SEA_Y, type BoardGeometry } from './layout';

const RED = 0xd9423e, BLUE = 0x2447a8;

const ISLAND_GLBS = [
  '/models/scenery/island_palm.glb',
  '/models/scenery/island_lighthouse.glb',
  '/models/scenery/island_penguin.glb',
  '/models/scenery/island_shrine.glb',
  '/models/scenery/island_volcano.glb',
  '/models/scenery/island_windmill.glb',
];
const CARGO_GLB = '/models/scenery/cargo.glb';
const TRAWLER_GLB = '/models/scenery/trawler.glb';
const SLOOP_GLB = '/models/scenery/sloop.glb';
const DOLPHIN_GLB = '/models/scenery/dolphin.glb';
const SMOKE_GLB = '/models/scenery/smoke.glb';

export const SCENERY_GLBS = [...ISLAND_GLBS, CARGO_GLB, TRAWLER_GLB, SLOOP_GLB, DOLPHIN_GLB, SMOKE_GLB];

const isles = new THREE.Group();
let sails: THREE.Object3D | null = null;

const lane = (h: number, r: number) => {
  const side = 2 * (h - r), leg = side + (Math.PI * r) / 2;
  return (s: number): [number, number, number, number] => {
    s = ((s % (4 * leg)) + 4 * leg) % (4 * leg);
    let k = Math.floor(s / leg), u = s - k * leg, x = u - h + r, z = -h, dx = 1, dz = 0;
    if (u > side) { const a = (u - side) / r; [x, z, dx, dz] = [h - r + r * Math.sin(a), -(h - r) - r * Math.cos(a), Math.cos(a), Math.sin(a)]; }
    for (; k > 0; k--) [x, z, dx, dz] = [-z, x, -dz, dx];
    return [x, z, dx, dz];
  };
};
const ring = (h: number) => lane(h, h - 44);

const afloat = (k = 1) => {
  const g = new THREE.Group();
  g.rotation.order = 'YZX';
  g.scale.setScalar(k);
  return g;
};

function fleetLanes(layout: BoardGeometry) {
  if (layout.hasExplicitScenery) return [ring(58.5), ring(56), ring(61), lane(12.5, 12.5)];
  const edge = Math.max(layout.bounds.halfX, layout.bounds.halfZ);
  const outer = (gap: number) => lane(edge + gap, gap);
  const inner = layout.foot.reduce((r, [x, z, hx, hz]) =>
    Math.min(r, Math.hypot(Math.max(0, Math.abs(x) - hx), Math.max(0, Math.abs(z) - hz)) - 2), edge);
  return [outer(9), outer(6), outer(12), inner > (layout.dais?.[2] ?? 0) + 2 ? lane(inner, inner) : outer(3)];
}

let lanes = fleetLanes(currentLayout());
const fleet = [
  { g: afloat(), url: CARGO_GLB, startDistance: 50, speed: 1.1, sternOffset: 2.375, halfWidth: 0.56 },
  { g: afloat(), url: TRAWLER_GLB, startDistance: 170, speed: 1.5, sternOffset: 1.1875, halfWidth: 0.29 },
  { g: afloat(), url: SLOOP_GLB, accent: BLUE, startDistance: 300, speed: -1.7, sternOffset: 1.375, halfWidth: 0.25 },
  { g: afloat(0.8), url: SLOOP_GLB, accent: RED, startDistance: 10, speed: -1.2, sternOffset: 1.1, halfWidth: 0.2 },
];
export const WAKES = fleet.map(({ halfWidth }) => ({
  stern: new THREE.Vector2(), forward: new THREE.Vector2(), bend: new THREE.Vector2(),
  halfWidth, reach: 0, distance: 0,
}));
export const SPLASH = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)];

const dolphin = afloat();
dolphin.visible = false;
const HOP = 1.4, HALF = 2.6, PEAK = 2.6;
const from = new THREE.Vector2(), to = new THREE.Vector2();
let age = 99, wait = 5;

let { islets } = currentLayout();
let hopRadius = 9.2;
const GREY = [0xa9a6bd, 0x948fab, 0xb8b6ca, 0x827e99, 0xa9a6bd, 0x9d9ab2].map((c) => new THREE.Color(c)), HOT = new THREE.Color(0xff8a3a);
const smoke = GREY.map(() => ({ g: new THREE.Group(), material: new UnlitMaterial(), heat: 0 }));

export function configureScenery(layout: BoardGeometry) {
  islets = layout.islets;
  lanes = fleetLanes(layout);
  for (const { g } of smoke) g.visible = !!islets[4];
  hopRadius = layout.hasExplicitScenery ? 9.2 : Math.hypot(layout.bounds.halfX, layout.bounds.halfZ) + 4;
  age = 99;
  wait = 5;
  dolphin.visible = false;
  SPLASH[0].z = SPLASH[1].z = -1;
}

function fillMoving(g: THREE.Group, url: string, accent?: number) {
  freeBaked(g);
  g.clear();
  const asset = getGlb(url);
  if (!asset) return;
  g.add(instantiateGlb(asset, accent !== undefined ? { state: { accentColor: accent } } : {}));
  bake(g);
  g.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = false; });
}

export function hydrateScenery() {
  freeBaked(isles);
  isles.clear();
  sails = null;
  islets.forEach(([x, z], i) => {
    const asset = getGlb(ISLAND_GLBS[i % ISLAND_GLBS.length]);
    setDiskShore(islets[i], !!asset);
    if (!asset) return;
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.add(instantiateGlb(asset));
    isles.add(g);
  });
  bake(isles);
  sails = isles.getObjectByName('sails') ?? null;
  fleet.forEach((b) => fillMoving(b.g, b.url, b.accent));
  fillMoving(dolphin, DOLPHIN_GLB);
  const puff = getGlb(SMOKE_GLB);
  for (const [i, particle] of smoke.entries()) {
    const { g, material } = particle;
    g.clear();
    if (!puff) continue;
    g.add(instantiateGlb(puff));
    g.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.material = material;
      // A paused time jump can change daylight without advancing the smoke simulation.
      o.onBeforeRender = () => {
        const dim = THREE.MathUtils.mapLinear(sky.lampK, 0.12, 1, 1, 0.3);
        material.color.copy(GREY[i]).multiplyScalar(dim).lerp(HOT, particle.heat);
      };
      o.layers.set(FORWARD_LAYER);
      o.castShadow = o.receiveShadow = false;
    });
  }
}

export const scenery = new THREE.Group().add(isles, ...smoke.map((s) => s.g), dolphin, ...fleet.map((b) => b.g));

export function updateScenery(t: number, dt: number) {
  if (sails) sails.rotation.z = t * 0.5;
  const [vx, vz] = islets[4] ?? [0, 0];
  smoke.forEach(({ g, material }, i) => {
    const p = (t * 0.2 + i / smoke.length) % 1;
    g.position.set(vx + 1.6 * p, 3.6 + 4.8 * p, vz);
    g.rotation.y = i + t * 0.3;
    g.scale.setScalar((0.6 + 1.2 * p) * Math.min(1, 5 * p, 5 * (1 - p)));
    smoke[i].heat = 1 - THREE.MathUtils.smoothstep(p, 0, 0.35);
    material.opacity = 0.85 * Math.min(1, 6 * p) * (1 - p);
  });
  fleet.forEach((b, i) => {
    const s = b.startDistance + b.speed * t;
    const [x, z, dx, dz] = lanes[i](s), k = Math.sign(b.speed), fx = dx * k, fz = dz * k;
    b.g.position.set(x, SEA_Y + 0.15 + Math.sin(t * 1.3 + i * 2) * 0.04, z);
    b.g.rotation.set(Math.sin(t * 0.9 + i) * 0.03, Math.atan2(-fz, fx), Math.sin(t * 1.1 + i * 3) * 0.02);
    const wake = WAKES[i];
    if (!b.g.children.length || !b.g.visible) {
      wake.reach = 0;
      return;
    }
    wake.stern.set(x - fx * b.sternOffset, z - fz * b.sternOffset);
    wake.forward.set(fx, fz);
    wake.distance = Math.abs(b.speed) * t;
    wake.reach = Math.abs(b.speed) * 1.9 + b.halfWidth * 5;
    // Sample the stern's path, including its swing on bends, without a frame history.
    const lateral = (back: number) => {
      const [px, pz, ux, uz] = lanes[i](s - k * back);
      return fx * (pz - uz * k * b.sternOffset - wake.stern.y) - fz * (px - ux * k * b.sternOffset - wake.stern.x);
    };
    wake.bend.set(lateral(wake.reach * 0.5), lateral(wake.reach));
  });
  age += dt;
  if ((wait -= dt) < 0) {
    const th = Math.random() * 2 * Math.PI, r = hopRadius + Math.random() * 1.2, k = Math.random() < 0.5 ? 1 : -1, tx = -k * Math.sin(th) * HALF, tz = k * Math.cos(th) * HALF;
    from.set(r * Math.cos(th) - tx, r * Math.sin(th) - tz); to.set(r * Math.cos(th) + tx, r * Math.sin(th) + tz);
    age = 0; wait = 10 + Math.random() * 8;
  }
  const u = age / HOP, dx = to.x - from.x, dz = to.y - from.y;
  dolphin.visible = u < 1;
  if (u < 1) {
    dolphin.position.set(from.x + dx * u, SEA_Y - 0.6 + 4 * PEAK * u * (1 - u), from.y + dz * u);
    dolphin.rotation.set(0, Math.atan2(-dz, dx), Math.atan2(4 * PEAK * (1 - 2 * u), Math.hypot(dx, dz)));
  }
  if (dolphin.children.length) {
    SPLASH[0].set(from.x, from.y, (age - 0.15) / 1.2); SPLASH[1].set(to.x, to.y, (age - 1.25) / 1.2);
  } else SPLASH[0].z = SPLASH[1].z = -1;
}
