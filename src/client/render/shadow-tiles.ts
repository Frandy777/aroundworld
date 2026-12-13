import * as THREE from 'three';
import { BACKGROUND_SLOTS, type DepthCopy } from './shadow-background';
import type { ShadowCasters } from './shadow-casters';
import { SHADOW_TILES as SIDE, type ShadowGrid, type ShadowView } from './shadow-grid';

const DIRTY = 1, STATIC = 2, MOVING = 4;
const tileIndex = (x: number, y: number) => (y & (SIDE - 1)) * SIDE + (x & (SIDE - 1));

function difference(outer: THREE.Box2, inner: THREE.Box2, visit: (tile: number) => void) {
  const { min, max } = outer;
  for (let y = min.y; y < max.y; y++) for (let x = min.x; x < max.x; x++) {
    if (x >= inner.min.x && x < inner.max.x && y >= inner.min.y && y < inner.max.y) continue;
    visit(tileIndex(x, y));
  }
}

class Slice {
  bounds = new THREE.Box2();
  scissor = new THREE.Vector4();
  projection = new THREE.Matrix4();
}

export class ShadowTiles {
  private readonly flags = new Uint8Array(SIDE * SIDE);
  // 0 = clean background, positive = saved slot + 1, -1 = rebuild from static geometry.
  readonly slots = new Int16Array(SIDE * SIDE);
  private readonly dirty: number[] = [];
  private readonly free: number[] = [];
  private readonly box = new THREE.Box2();
  private readonly coverage = new THREE.Box2();
  readonly window = new THREE.Vector4();
  readonly slices = Array.from({ length: 4 }, () => new Slice());
  sliceCount = 0;
  area = 0;
  private tileSize = 0;
  private full = false;
  repaired = 0;
  restored = 0;
  saved = 0;
  overflow = 0;
  extended = 0;

  constructor(private readonly grid: ShadowGrid) {}

  private projectArea({ min, max }: THREE.Box2) {
    const { radius } = this.grid;
    const scale = SIDE / (2 * radius);
    this.box.min.set((min.x + radius) * scale, (radius - max.y) * scale);
    this.box.max.set((max.x + radius) * scale, (radius - min.y) * scale);
    return this.box;
  }

  private release = (tile: number) => {
    const slot = this.slots[tile];
    if (slot > 0) this.free.push(slot);
    this.slots[tile] = 0;
  };

  private enter = (tile: number) => {
    this.flags[tile] = DIRTY | STATIC;
    this.dirty.push(tile);
    this.extended++;
  };

  // A logical window can span two physical ranges along each axis. Its old and
  // new world-space intersection stays at identical addresses in both textures.
  private cover(view: ShadowView, size: number, reference: boolean) {
    const { coverage, grid, box } = this;
    if (!this.full && coverage.containsBox(this.projectArea(view.footprint(grid.slope, size)))) return;
    this.projectArea(view.orbitBounds(grid.slope, size));
    const { min, max } = box;
    if (reference) {
      min.lerp(max, 0.5).addScalar(-SIDE / 2).round();
      max.copy(min).addScalar(SIDE);
    } else {
      min.floor();
      max.ceil();
    }
    if (!this.full) {
      difference(coverage, box, this.release);
      difference(box, coverage, this.enter);
    }
    coverage.copy(box);
    this.window.set(min.x, min.y, max.x, max.y).divideScalar(SIDE);
    this.area = (max.x - min.x) * (max.y - min.y) * this.tileArea;
    this.sliceCount = 0;
    for (let j = Math.floor(min.y / SIDE); j * SIDE < max.y; j++) {
      for (let i = Math.floor(min.x / SIDE); i * SIDE < max.x; i++) {
        const { bounds, scissor, projection } = this.slices[this.sliceCount++];
        const x = i * SIDE, y = j * SIDE;
        bounds.min.set(x, y).max(min);
        bounds.max.set(x + SIDE, y + SIDE).min(max);
        scissor.set(bounds.min.x - x, bounds.min.y - y, bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y).multiplyScalar(this.tileSize);
        projection.copy(grid.matrix);
        projection.elements[12] -= 2 * i;
        projection.elements[13] -= 2 * j;
      }
    }
  }

  private project(bounds: THREE.Box3, clip = this.coverage) {
    const box = this.grid.project(bounds, SIDE, this.box).expandByScalar(1 / this.tileSize);
    box.min.floor().max(clip.min);
    box.max.ceil().min(clip.max);
    return box;
  }

  private mark(bounds: THREE.Box3, flags: number) {
    const { min, max } = this.project(bounds);
    for (let y = min.y; y < max.y; y++) for (let x = min.x; x < max.x; x++) {
      const tile = tileIndex(x, y);
      if ((flags & DIRTY) && !(this.flags[tile] & DIRTY)) this.dirty.push(tile);
      this.flags[tile] |= flags;
    }
  }

  prepare(casters: ShadowCasters, view: ShadowView, size: number, full: boolean, reference: boolean) {
    this.full = full;
    this.tileSize = size / SIDE;
    this.flags.fill(0);
    this.dirty.length = 0;
    this.repaired = this.restored = this.saved = this.overflow = this.extended = 0;
    this.cover(view, size, reference);
    if (full) {
      this.slots.fill(0);
      this.free.length = 0;
      for (let slot = BACKGROUND_SLOTS; slot > 0; slot--) this.free.push(slot);
    } else {
      for (const box of casters.staticChanges) this.mark(box, DIRTY | STATIC);
      for (const box of casters.motionChanges) this.mark(box, DIRTY);
      if (!this.dirty.length) return false;
    }
    for (const { bounds } of casters.moving) this.mark(bounds, full ? MOVING | DIRTY : MOVING);
    return true;
  }

  restore(copy: DepthCopy) {
    for (const tile of this.dirty) {
      const slot = this.slots[tile];
      if (slot < 0 || this.flags[tile] & STATIC) {
        this.flags[tile] |= STATIC;
        copy.restore(tile, -1);
        this.repaired++;
      } else if (slot > 0) {
        copy.restore(tile, slot - 1);
        this.restored++;
      }
      if (!(this.flags[tile] & MOVING)) this.release(tile);
    }
  }

  // Every read of the old slots finishes before any slot is recycled. A patch that
  // remains under motion can keep its background until the static scene changes there.
  save(copy: DepthCopy) {
    for (const tile of this.dirty) {
      if (!(this.flags[tile] & MOVING)) continue;
      let slot = this.slots[tile];
      if (slot > 0 && !(this.flags[tile] & STATIC)) continue;
      if (slot <= 0) this.slots[tile] = slot = this.free.pop() ?? -1;
      if (slot < 0) this.overflow++;
      else {
        copy.save(tile, slot - 1);
        this.saved++;
      }
    }
  }

  intersects(bounds: THREE.Box3, moving: boolean, slice: Slice) {
    const { min, max } = this.project(bounds, slice.bounds);
    if (this.full) return min.x < max.x && min.y < max.y;
    const mask = moving ? DIRTY : STATIC;
    for (let y = min.y; y < max.y; y++) for (let x = min.x; x < max.x; x++) {
      if (this.flags[tileIndex(x, y)] & mask) return true;
    }
    return false;
  }

  get tileArea() { return this.tileSize * this.tileSize; }
}
