import * as THREE from 'three';
import { DENSITY, SEA_Y, TOP } from './layout';
import { lightAt, MIN_ELEVATION_DEG, type DaylightSample } from './sky';

export const SHADOW_BOTTOM = -4, SHADOW_TOP = 28;
// The mirror image of this height reaches the original nine-unit skyline
// below the orbit target. Reserve the rest only where a tall receiver exists.
export const ORBIT_TOP = 9 + 2 * SEA_Y;
export const SHADOW_TILES = 128;
const ORBIT_PADDING = 0.35;
const BASE_STEP_DEG = 0.2, MIN_STEP_DEG = 0.025, REFERENCE_HEIGHT = 9.3;
const MAX_SLOPE = 1 / Math.tan(THREE.MathUtils.degToRad(MIN_ELEVATION_DEG));
const direction = new THREE.Vector3();
function slopeAt(angleDeg: number, moon: boolean, out: THREE.Vector2) {
  lightAt(angleDeg, moon, direction);
  return out.set(direction.x / direction.y, direction.z / direction.y);
}

export class ShadowInterval {
  startDeg = Infinity;
  endDeg = Infinity;
  start = new THREE.Vector2();
  end = new THREE.Vector2();
  moon = false;
  weight = 0;
  private middle = new THREE.Vector2();

  sample({ hourAngleDeg, moon }: DaylightSample) {
    const angle = Math.round(hourAngleDeg * 1e9) / 1e9;
    if (moon !== this.moon || angle < this.startDeg || angle >= this.endDeg) {
      this.moon = moon;
      // Anchor subdivisions to absolute time. A scrub, a reverse step and live playback
      // must all choose the same two projections for a given instant.
      for (let divisions = 1 / BASE_STEP_DEG; ; divisions *= 2) {
        const index = Math.floor(angle * divisions + 1e-10);
        this.startDeg = index / divisions;
        this.endDeg = (index + 1) / divisions;
        slopeAt(this.startDeg, moon, this.start);
        slopeAt(this.endDeg, moon, this.end);
        slopeAt((index + 0.5) / divisions, moon, this.middle);
        const travel = this.start.distanceTo(this.middle) + this.middle.distanceTo(this.end);
        if (travel * REFERENCE_HEIGHT <= 1 / DENSITY || divisions >= 1 / MIN_STEP_DEG) break;
      }
    }
    this.weight = THREE.MathUtils.clamp((angle - this.startDeg) / (this.endDeg - this.startDeg), 0, 1);
  }
}

const RADII = [64, 80, 96, 128, 160, 192, 256];
export class ShadowView {
  private corners = Array.from({ length: 16 }, () => new THREE.Vector3());
  private bounds = new THREE.Box2();
  private point = new THREE.Vector2();
  private pivot = new THREE.Vector2();
  private lowRadius = 0;
  private highRadius = 0;
  private elevated: THREE.Box3[] = [];
  private cornerCount = 16;
  radius = 0;

  fit(camera: THREE.OrthographicCamera, mirror: THREE.OrthographicCamera | null, target: THREE.Vector3, size: number, elevated: THREE.Box3[], interval: ShadowInterval) {
    // Unproject the snapped viewport including any off-centre HUD crop. The opaque
    // ocean hides submerged geometry. Allow higher receivers during jumps and upgrades.
    this.pivot.set(target.x, target.z);
    this.lowRadius = this.highRadius = 0;
    this.cornerCount = mirror ? 16 : 8;
    // The mirrored view may see an off-screen rooftop. Test both frusta
    // against the same world heights before selecting the shared shadow pitch.
    for (let i = 0; i < this.cornerCount; i++) {
      const view = i & 8 ? mirror! : camera;
      const m = view.matrixWorld.elements;
      const p = this.corners[i].set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0).unproject(view);
      const y = i & 4 ? ORBIT_TOP : SEA_Y, distance = (y - p.y) / m[9];
      p.set(p.x + m[8] * distance, y, p.z + m[10] * distance);
      const reach = Math.hypot(p.x - target.x, p.z - target.z);
      if (i & 4) this.highRadius = Math.max(this.highRadius, reach);
      else this.lowRadius = Math.max(this.lowRadius, reach);
    }
    // Cull taller receivers against the whole orbit. A fixed building
    // entering either view during a turn must not move the shadow grid.
    this.elevated.length = 0;
    const eye = camera.matrixWorld.elements;
    const run = Math.hypot(eye[8], eye[10]) / Math.abs(eye[9]);
    for (const box of elevated) {
      const dx = Math.max(0, box.min.x - target.x, target.x - box.max.x);
      const dz = Math.max(0, box.min.z - target.z, target.z - box.max.z);
      const radius = this.highRadius + run * (box.max.y - ORBIT_TOP) + ORBIT_PADDING;
      if (dx * dx + dz * dz <= radius * radius) this.elevated.push(box);
    }
    // During a pure orbit the corners sweep two discs. In shadow space their centres
    // can separate by at most height * cot(min elevation). Cover both at a fixed pitch.
    const diameter = this.lowRadius + this.highRadius + (ORBIT_TOP - SEA_Y) * MAX_SLOPE;
    let reach = Math.max(this.lowRadius, this.highRadius, diameter / 2);
    if (this.elevated.length) for (const slope of [interval.start, interval.end]) {
      const { x, y } = this.sweep(slope).getSize(this.point);
      reach = Math.max(reach, x / 2, y / 2);
    }
    // The filter footprint plus rounding the two edges outwards to whole tiles
    // must fit one period, even when the window straddles the texture seam.
    const required = (reach + ORBIT_PADDING) / (1 - 4 / size - 1 / SHADOW_TILES);
    // Hysteresis can retain the next larger tier, never an entire overview scale.
    const padded = required < this.radius ? Math.min(this.radius, required + 0.25) : required;
    this.radius = RADII.find((r) => r >= padded) ?? Math.ceil(padded / 32) * 32;
  }

  private includeElevated(slope: THREE.Vector2) {
    for (const { min, max } of this.elevated) {
      const x0 = slope.x * (TOP - min.y), x1 = slope.x * (TOP - max.y);
      const z0 = slope.y * (TOP - min.y), z1 = slope.y * (TOP - max.y);
      this.bounds.expandByPoint(this.point.set(min.x + Math.min(x0, x1), min.z + Math.min(z0, z1)));
      this.bounds.expandByPoint(this.point.set(max.x + Math.max(x0, x1), max.z + Math.max(z0, z1)));
    }
    return this.bounds;
  }

  private sweep(slope: THREE.Vector2) {
    const bounds = this.bounds.makeEmpty();
    this.point.copy(this.pivot).addScaledVector(slope, TOP - SEA_Y);
    bounds.min.copy(this.point).addScalar(-this.lowRadius);
    bounds.max.copy(this.point).addScalar(this.lowRadius);
    this.point.copy(this.pivot).addScaledVector(slope, TOP - ORBIT_TOP);
    bounds.expandByPoint(this.point.addScalar(-this.highRadius));
    bounds.expandByPoint(this.point.addScalar(2 * this.highRadius));
    return this.includeElevated(slope);
  }

  orbitBounds(slope: THREE.Vector2, size: number) {
    return this.sweep(slope).expandByScalar(ORBIT_PADDING + 4 * this.radius / size);
  }

  footprint(slope: THREE.Vector2, size: number) {
    const bounds = this.bounds.makeEmpty();
    for (let i = 0; i < this.cornerCount; i++) {
      const p = this.corners[i];
      bounds.expandByPoint(this.point.set(p.x, p.z).addScaledVector(slope, TOP - p.y));
    }
    // Include receiver normal offset, filter taps and snapping to a whole world texel.
    return this.includeElevated(slope).expandByScalar(0.2 + 4 * this.radius / size);
  }
}

export class ShadowGrid {
  readonly slope = new THREE.Vector2();
  readonly matrix = new THREE.Matrix4();
  radius = 0;
  angleDeg = NaN;
  moon = false;

  // Exact screen-aligned bounds of a world box under this shear. Only Y contributes
  // to both axes. It suffices to compare the two end heights.
  project(box: THREE.Box3, size: number, result: THREE.Box2) {
    const { min, max } = box, m = this.matrix.elements, scale = size / 2;
    const x0 = m[4] * min.y, x1 = m[4] * max.y, y0 = m[5] * min.y, y1 = m[5] * max.y;
    result.min.set((1 + m[12] + min.x * m[0] + Math.min(x0, x1)) * scale, (1 + m[13] + max.z * m[9] + Math.min(y0, y1)) * scale);
    result.max.set((1 + m[12] + max.x * m[0] + Math.max(x0, x1)) * scale, (1 + m[13] + min.z * m[9] + Math.max(y0, y1)) * scale);
    return result;
  }

  matches(angleDeg: number, moon: boolean) {
    return this.moon === moon && (this.angleDeg === angleDeg || Math.abs(this.angleDeg - angleDeg) === 360);
  }

  fit(view: ShadowView, angleDeg: number, moon: boolean, slope: THREE.Vector2) {
    const r = view.radius;
    // Even whole-texel translations change floating-point rounding at silhouettes.
    // Keep the lattice at world zero, regardless of where the camera first saw it.
    if (this.matches(angleDeg, moon) && this.radius === r) return false;

    this.angleDeg = angleDeg;
    this.moon = moon;
    this.radius = r;
    this.slope.copy(slope);
    // One world-to-clip transform for rasterization and receivers. Project along L onto
    // the board's XZ grid, with -Z up and the highest point on a ray nearest in depth.
    const { x, y: z } = slope, depth = SHADOW_TOP - SHADOW_BOTTOM;
    this.matrix.set(
      1 / r, -x / r, 0, x * TOP / r,
      0, z / r, -1 / r, -z * TOP / r,
      0, -2 / depth, 0, 2 * SHADOW_TOP / depth - 1,
      0, 0, 0, 1,
    );
    return true;
  }
}
