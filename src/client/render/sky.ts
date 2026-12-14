import * as THREE from 'three';

const { clamp, smoothstep, degToRad, radToDeg } = THREE.MathUtils;
const LAT = degToRad(38), DAY_SECONDS = 600, HANDOFF_DEG = -3;
export const MIN_ELEVATION_DEG = 12, LAMP_START_DEG = 18;
export const wallHour = (now = Date.now()) => ((now / 1000 / DAY_SECONDS) % 1) * 24;
export const clock = { shift: 0, stop: null as number | null };

// Shape-preserving Hermite interpolation in linear light. Zero tangents at extrema and
// clamped ends let a source hand off at exactly zero intensity and zero rate of change.
function curve(rows: number[][]) {
  const angles = rows.map(([angle]) => angle), values = rows.map((row) => row.slice(1));
  const slopes = values.map((row, i) => row.map((value, j) => {
    if (!i || i === rows.length - 1) return 0;
    const d = angles[i] - angles[i - 1], e = angles[i + 1] - angles[i];
    const p = (value - values[i - 1][j]) / d, q = (values[i + 1][j] - value) / e;
    return p * q <= 0 ? 0 : 3 * (d + e) / ((2 * e + d) / p + (e + 2 * d) / q);
  }));
  const result = values[0].slice();
  return (altitude: number) => {
    let i = 0;
    while (i < rows.length - 2 && angles[i + 1] < altitude) i++;
    const width = angles[i + 1] - angles[i], t = clamp((altitude - angles[i]) / width, 0, 1);
    const blend = t * t * (3 - 2 * t), tangent = width * t * (1 - t);
    for (let j = 0; j < result.length; j++) {
      result[j] = values[i][j] + (values[i + 1][j] - values[i][j]) * blend
        + tangent * ((1 - t) * slopes[i][j] - t * slopes[i + 1][j]);
    }
    return result;
  };
}

const rgb = (hex: number) => new THREE.Color(hex).toArray();
const sunlight = curve([
  [HANDOFF_DEG, 0, ...rgb(0xff7a3c)], [0, 0.42, ...rgb(0xff873f)], [5, 0.88, ...rgb(0xffab51)],
  [15, 0.98, ...rgb(0xffe0b8)], [35, 1, ...rgb(0xffffff)],
]);
const moonlight = curve([[-14, 0.48], [-12, 0.46], [-8, 0.29], [-6, 0.165], [HANDOFF_DEG, 0]]);
const atmosphere = curve([
  [-12, 0x8495f2, 0.46, 0x0e1952, 0x1a3177], [-6, 0x9f94f5, 0.64, 0x36298c, 0xa7549d],
  [-3, 0xe4aceb, 0.79, 0x5435ad, 0xff7382], [0, 0xffbfd4, 0.84, 0x5847ad, 0xff965c],
  [5, 0xffdce3, 0.90, 0x6063bb, 0xffb776], [15, 0xf8eaff, 0.96, 0x5578b8, 0xf1cccf],
  [35, 0xffffff, 1, 0x5981bf, 0xadc8f1],
].map(([angle, tint, scale, zenith, horizon]) => [angle, scale, ...rgb(tint), ...rgb(zenith), ...rgb(horizon)]));
const horizonFill = curve([
  [-12, 0.70, 0.90, 1.45, 0.60, 0.80, 1.50], [-6, 1.60, 0.75, 1.00, 0.50, 0.60, 1.40],
  [-3, 3.80, 1.10, 0.80, 0.50, 0.55, 1.20], [0, 5.60, 1.55, 0.60, 0.95, 0.70, 1.10],
  [5, 4.70, 2.10, 1.15, 1.55, 1.35, 1.60], [15, 3.00, 2.30, 2.05, 1.85, 1.85, 2.15],
  [35, 2.70, 2.50, 2.25, 2.15, 2.15, 2.30],
]);
const sunColor = new THREE.Color(0xfff0d0), moonColor = new THREE.Color(0x9ab4ff);
const skyBase = new THREE.Color(0xd8ecff), groundBase = new THREE.Color(0x56648a);

export class DaylightSample {
  hourAngleDeg = 0;
  altitudeDeg = 0;
  moon = false;
  sun = new THREE.Vector3();
  light = new THREE.Vector3();
  horizonAxis = new THREE.Vector3();
  direct = new THREE.Color();
  hemiSky = new THREE.Color();
  hemiGround = new THREE.Color();
  toward = new THREE.Color();
  away = new THREE.Color();
  zenith = new THREE.Color();
  horizon = new THREE.Color();
  lightK = 1;
  skyK = 1;
  lampK = 1;
}

function sunAt(hourAngleDeg: number, out: THREE.Vector3) {
  const h = degToRad(hourAngleDeg);
  return out.set(-Math.sin(h), Math.cos(LAT) * Math.cos(h), Math.sin(LAT) * Math.cos(h));
}

// Limit long shadows without moving the sun in the sky. Both shadow nodes inherit the
// actual time's source, even when the interval straddles the sun/moon handoff.
export function lightAt(hourAngleDeg: number, moon: boolean, out: THREE.Vector3) {
  sunAt(hourAngleDeg, out);
  if (moon) out.negate();
  const elevation = radToDeg(Math.asin(out.y));
  if (elevation >= 15) return out;
  const angle = degToRad(MIN_ELEVATION_DEG + Math.max(0, elevation - 9) ** 2 / 12);
  return out.setY(0).setLength(Math.cos(angle)).setY(Math.sin(angle));
}

export function sampleDaylight(hour: number, out: DaylightSample) {
  if (!Number.isFinite(hour)) throw new TypeError('Daylight requires a finite hour');
  out.hourAngleDeg = (THREE.MathUtils.euclideanModulo(hour, 24) - 12) * 15;
  sunAt(out.hourAngleDeg, out.sun);
  const altitude = radToDeg(Math.asin(out.sun.y));
  const a = out.altitudeDeg = Math.abs(altitude - HANDOFF_DEG) < 1e-10 ? HANDOFF_DEG : altitude;
  out.moon = a < HANDOFF_DEG;
  lightAt(out.hourAngleDeg, out.moon, out.light);
  out.horizonAxis.copy(out.sun).setY(0).normalize();

  const solar = sunlight(a), air = atmosphere(a), fill = horizonFill(a);
  out.lightK = out.moon ? moonlight(a)[0] : solar[0];
  if (out.moon) out.direct.copy(moonColor);
  else out.direct.fromArray(solar, 1);
  out.direct.multiply(sunColor).multiplyScalar(2.4 * out.lightK);
  out.skyK = air[0];
  const hemi = 1.6 * out.skyK * (1 - 0.12 * smoothstep(-out.sun.y, 0, 0.2));
  out.hemiSky.fromArray(air, 1).multiply(skyBase).multiplyScalar(hemi);
  out.hemiGround.fromArray(air, 1).multiply(groundBase).multiplyScalar(hemi);
  out.zenith.fromArray(air, 4);
  out.horizon.fromArray(air, 7);
  out.toward.fromArray(fill);
  out.away.fromArray(fill, 3);
  out.lampK = 1 - 0.88 * smoothstep(a, HANDOFF_DEG, LAMP_START_DEG);
  return out;
}

export const sky = new DaylightSample();
export const updateSky = (now = Date.now()) => sampleDaylight(clock.stop ?? wallHour(now) + clock.shift, sky);
