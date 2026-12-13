import * as THREE from 'three';

const LAT = THREE.MathUtils.degToRad(38), DECL = 0;
const DAY = 600;
const SHADOW_STEP = THREE.MathUtils.degToRad(0.2);
const FLIP = -3;
const FLOOR = Math.sin(THREE.MathUtils.degToRad(3));

const sunAt = (h: number, v: THREE.Vector3) =>
  v.set(-Math.cos(DECL) * Math.sin(h), Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(h), Math.sin(LAT) * Math.cos(DECL) * Math.cos(h) - Math.cos(LAT) * Math.sin(DECL));

export const wallHour = (now = Date.now()) => ((now / 1000 / DAY) % 1) * 24;
export const clock = { shift: 0, stop: null as number | null };

type Row = [height: number, light: number, lightK: number, sky: number, skyK: number, zenith: number, horizon: number];
const RAMP: Row[] = [
  [-12, 0x9ab4ff, 0.48, 0x8495f2, 0.46, 0x0e1952, 0x1a3177],
  [-6, 0x9ab4ff, 0.28, 0x9f94f5, 0.64, 0x36298c, 0xa7549d],
  [FLIP, 0xff7a3c, 0, 0xe4aceb, 0.79, 0x5435ad, 0xff7382],
  [0, 0xff873f, 0.82, 0xffbfd4, 0.84, 0x5847ad, 0xff965c],
  [5, 0xffab51, 0.94, 0xffdce3, 0.9, 0x6063bb, 0xffb776],
  [15, 0xffe0b8, 0.98, 0xf8eaff, 0.96, 0x5578b8, 0xf1cccf],
  [35, 0xffffff, 1, 0xffffff, 1, 0x5981bf, 0xadc8f1],
];

export const sky = {
  sun: new THREE.Vector3(),
  light: new THREE.Vector3(),
  shadowDirection: new THREE.Vector3(),
  lightC: new THREE.Color(), lightK: 1,
  skyC: new THREE.Color(), skyK: 1,
  lampK: 1,
  zenith: new THREE.Color(), horizon: new THREE.Color(),
};

const c0 = new THREE.Color(), c1 = new THREE.Color();
const mix = (out: THREE.Color, a: number, b: number, t: number) => out.lerpColors(c0.set(a), c1.set(b), t);
const between = (alt: number) => {
  let i = 1;
  while (i < RAMP.length - 1 && RAMP[i][0] < alt) i++;
  const a = RAMP[i - 1], b = RAMP[i];
  return [a, b, THREE.MathUtils.clamp((alt - a[0]) / (b[0] - a[0]), 0, 1)] as const;
};

function orientLight(direction: THREE.Vector3, alt: number) {
  if (alt < FLIP) direction.negate();
  else if (direction.y < FLOOR) direction.setY(FLOOR).normalize();
}

export function updateSky(now = Date.now()) {
  const hour = clock.stop ?? (wallHour(now) + clock.shift) % 24;
  const h = (hour / 24 - 0.5) * 2 * Math.PI;
  sunAt(h, sky.sun);
  const alt = THREE.MathUtils.radToDeg(Math.asin(sky.sun.y));
  orientLight(sky.light.copy(sky.sun), alt);
  orientLight(sunAt(Math.round(h / SHADOW_STEP) * SHADOW_STEP, sky.shadowDirection), alt);
  const [a, b, t] = between(alt);
  mix(sky.lightC, a[1], b[1], t); mix(sky.skyC, a[3], b[3], t); mix(sky.zenith, a[5], b[5], t); mix(sky.horizon, a[6], b[6], t);
  sky.lightK = THREE.MathUtils.lerp(a[2], b[2], t); sky.skyK = THREE.MathUtils.lerp(a[4], b[4], t);
  sky.lampK = THREE.MathUtils.lerp(1, 0.12, THREE.MathUtils.smoothstep(alt, -3, 18));
}
