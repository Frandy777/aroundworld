import * as THREE from 'three';
import { FORWARD_LAYER } from './gbuffer';
import { UnlitMaterial } from './unlit';
import { bake, freeBaked } from './builder';
import { getGlb, instantiateGlb } from './model-loader';
import { sky } from './sky';
import { SEA_Y } from './layout';

const RED = 0xd9423e, BLUE = 0x2447a8;

export const ISLETS: [number, number, number][] = [[-33, -30, 4], [33, -30, 4], [-33, 30, 4], [33, 30, 4], [-82, -8, 7], [82, 10, 7]];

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

const fleet = [
  { g: afloat(), url: CARGO_GLB, accent: undefined as number | undefined, lane: ring(58.5), s: 50, v: 1.1, stern: 2.5 },
  { g: afloat(), url: TRAWLER_GLB, accent: undefined as number | undefined, lane: ring(56), s: 170, v: 1.5, stern: 1.2 },
  { g: afloat(), url: SLOOP_GLB, accent: BLUE, lane: ring(61), s: 300, v: -1.7, stern: 1.4 },
  { g: afloat(0.8), url: SLOOP_GLB, accent: RED, lane: lane(12.5, 12.5), s: 10, v: -1.2, stern: 1.1 },
];
export const WAKES = fleet.map(() => new THREE.Vector4());
export const SPLASH = [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)];

const dolphin = afloat();
dolphin.visible = false;
const HOP = 1.4, HALF = 2.6, PEAK = 2.6;
const from = new THREE.Vector2(), to = new THREE.Vector2();
let age = 99, wait = 5;

const [vx, vz] = ISLETS[4];
const GREY = [0xa9a6bd, 0x948fab, 0xb8b6ca, 0x827e99, 0xa9a6bd, 0x9d9ab2].map((c) => new THREE.Color(c)), HOT = new THREE.Color(0xff8a3a);
const smoke = GREY.map(() => ({ g: new THREE.Group(), material: new UnlitMaterial(), heat: 0 }));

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
  ISLETS.forEach(([x, z], i) => {
    const asset = getGlb(ISLAND_GLBS[i]);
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
  smoke.forEach(({ g, material }, i) => {
    const p = (t * 0.2 + i / smoke.length) % 1;
    g.position.set(vx + 1.6 * p, 3.6 + 4.8 * p, vz);
    g.rotation.y = i + t * 0.3;
    g.scale.setScalar((0.6 + 1.2 * p) * Math.min(1, 5 * p, 5 * (1 - p)));
    smoke[i].heat = 1 - THREE.MathUtils.smoothstep(p, 0, 0.35);
    material.opacity = 0.85 * Math.min(1, 6 * p) * (1 - p);
  });
  fleet.forEach((b, i) => {
    b.s += b.v * dt;
    const [x, z, dx, dz] = b.lane(b.s), k = Math.sign(b.v), fx = dx * k, fz = dz * k;
    b.g.position.set(x, SEA_Y + 0.15 + Math.sin(t * 1.3 + i * 2) * 0.04, z);
    b.g.rotation.set(Math.sin(t * 0.9 + i) * 0.03, Math.atan2(-fz, fx), Math.sin(t * 1.1 + i * 3) * 0.02);
    WAKES[i].set(x - fx * b.stern, z - fz * b.stern, fx, fz);
  });
  age += dt;
  if ((wait -= dt) < 0) {
    const th = Math.random() * 2 * Math.PI, r = 9.2 + Math.random() * 1.2, k = Math.random() < 0.5 ? 1 : -1, tx = -k * Math.sin(th) * HALF, tz = k * Math.cos(th) * HALF;
    from.set(r * Math.cos(th) - tx, r * Math.sin(th) - tz); to.set(r * Math.cos(th) + tx, r * Math.sin(th) + tz);
    age = 0; wait = 10 + Math.random() * 8;
  }
  const u = age / HOP, dx = to.x - from.x, dz = to.y - from.y;
  dolphin.visible = u < 1;
  if (u < 1) {
    dolphin.position.set(from.x + dx * u, SEA_Y - 0.6 + 4 * PEAK * u * (1 - u), from.y + dz * u);
    dolphin.rotation.set(0, Math.atan2(-dz, dx), Math.atan2(4 * PEAK * (1 - 2 * u), Math.hypot(dx, dz)));
  }
  SPLASH[0].set(from.x, from.y, (age - 0.15) / 1.2); SPLASH[1].set(to.x, to.y, (age - 1.25) / 1.2);
}
