import * as THREE from 'three';
import { emissivePatches } from './emissive-patches';
import { SurfaceMaterial } from './materials';

const sphere = new THREE.Sphere(), box = new THREE.Box3();

export class PlotDraws {
  readonly shadows: THREE.Mesh[] = [];
  readonly surface: THREE.Object3D[] = [];
  readonly forward: THREE.Object3D[] = [];
  readonly lights: THREE.Object3D[] = [];
  readonly emitters: THREE.Mesh[] = [];
  readonly footprints: THREE.Object3D[] = [];
  bounds: THREE.Box3 | null = new THREE.Box3();

  // Enclose the same world spheres Three tests. A group with its own sort
  // scope or a custom drawable still goes through the renderer's traversal.
  include(node: THREE.Object3D) {
    if (!this.bounds) return;
    if (!(node instanceof THREE.Mesh) || node.constructor !== THREE.Mesh || !node.frustumCulled || node.children.length) {
      this.bounds = null;
      return;
    }
    const geometry: THREE.BufferGeometry = node.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    sphere.copy(geometry.boundingSphere!).applyMatrix4(node.matrixWorld);
    this.bounds.union(sphere.getBoundingBox(box));
  }

  collect(node: THREE.Object3D) {
    if (node.userData.awFootprint) this.footprints.push(node);
    if (node.userData.awLight) this.lights.push(node);
    if (node instanceof THREE.Mesh && node.material instanceof SurfaceMaterial &&
        emissivePatches(node.geometry, node.material)) this.emitters.push(node);
  }
}

// A settled plot owns an immutable subtree until the board edits it.
// Keep the real hierarchy for picking, animations and model replacement.
export class PlotGroup extends THREE.Group {
  readonly clips: THREE.Object3D[] = [];
  dirty = true;
  draws?: PlotDraws;

  refresh() {
    this.dirty = true;
    this.clips.length = 0;
    this.traverse((node) => { if (node.userData.tick) this.clips.push(node); });
  }

  get moving() { return this.matrixAutoUpdate || this.clips.length > 0; }

  override updateMatrixWorld(force?: boolean) {
    if (!force && !this.moving && !this.dirty && !this.matrixWorldNeedsUpdate) return;
    super.updateMatrixWorld(force);
    this.dirty = false;
    this.draws = undefined;
  }
}
