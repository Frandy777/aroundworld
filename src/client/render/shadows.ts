import * as THREE from 'three';
import { createShadowCasters } from './shadow-casters';
import { SHADOW_BOTTOM, SHADOW_TOP, ShadowGrid, ShadowInterval, ShadowView } from './shadow-grid';
import { SHADOW_UNIFORMS as U } from './shadow-sampling';
import type { DaylightSample } from './sky';

function endpoint() {
  // WebGLRenderer needs a colour attachment. Leave R8 unwritten. Across 32 world units
  // a D16 step is <0.0005, well below the height bias, even for a low sun.
  const depth = new THREE.DepthTexture(1, 1, THREE.UnsignedShortType);
  const target = new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RedFormat, depthTexture: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  return { target, depth, grid: new ShadowGrid() };
}
type Endpoint = ReturnType<typeof endpoint>;

export function createShadows(orbitTarget: THREE.Vector3) {
  const casters = createShadowCasters(), interval = new ShadowInterval(), view = new ShadowView();
  const projector = new THREE.OrthographicCamera();
  let first = endpoint(), last = endpoint();
  let canvas: HTMLCanvasElement;
  const stats = import.meta.env?.DEV ? { full: 0, regions: 0, pixels: 0, meshes: 0 } : null;
  const regions: THREE.Box2[] = [], spare: THREE.Box2[] = [], patch = new THREE.Box2();
  const whole = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2());
  const invalidate = () => { first.grid.angleDeg = last.grid.angleDeg = NaN; };

  function init(renderer: THREE.WebGLRenderer, limit = 4096) {
    const gl = renderer.getContext(), previous = renderer.getRenderTarget();
    const maxSize = Math.min(limit, renderer.capabilities.maxTextureSize, ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    canvas = renderer.domElement;
    invalidate();
    try {
      for (const size of [4096, 2048, 1024]) {
        if (size > maxSize) continue;
        if ([first, last].every(({ target }) => {
          target.setSize(size, size);
          renderer.setRenderTarget(target);
          return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        })) {
          canvas.addEventListener('webglcontextrestored', invalidate);
          return;
        }
      }
      first.target.dispose();
      last.target.dispose();
      throw new Error('No supported depth target for directional shadows');
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  function damage(grid: ShadowGrid, size: number, full: boolean) {
    while (regions.length) spare.push(regions.pop()!);
    whole.max.setScalar(size);
    if (full) {
      regions.push((spare.pop() ?? new THREE.Box2()).copy(whole));
      return;
    }
    for (const change of casters.changes) {
      grid.project(change, size, patch).expandByScalar(1).intersect(whole);
      if (patch.isEmpty()) continue;
      patch.min.floor();
      patch.max.ceil();
      for (let i = 0; i < regions.length;) {
        if (!patch.intersectsBox(regions[i])) { i++; continue; }
        patch.union(regions[i]);
        spare.push(regions[i]);
        regions[i] = regions[regions.length - 1];
        regions.pop();
        i = 0;
      }
      regions.push((spare.pop() ?? new THREE.Box2()).copy(patch));
    }
  }

  function draw(renderer: THREE.WebGLRenderer, { grid, target }: Endpoint, angleDeg: number, slope: THREE.Vector2) {
    const full = grid.fit(view, target.width, angleDeg, interval.moon, slope);
    damage(grid, target.width, full);
    if (!regions.length) return;
    const count = casters.select(grid, target.width, regions);
    if (stats) {
      stats.full += Number(full);
      stats.regions += regions.length;
      stats.meshes += count;
    }
    // Clear only old/new footprints, then draw their intersecting casters once. The
    // depth test takes min(static, moving) before filtering. Outside the clears, only
    // unchanged fragments can be drawn and re-submitting their depth is idempotent.
    target.scissorTest = !full;
    for (const { min, max } of regions) {
      const w = max.x - min.x, h = max.y - min.y;
      target.scissor.set(min.x, min.y, w, h);
      renderer.setRenderTarget(target);
      renderer.clearDepth();
      if (stats) stats.pixels += w * h;
    }
    target.scissorTest = false;
    if (!count) return;
    projector.projectionMatrix.copy(grid.matrix);
    projector.projectionMatrixInverse.copy(grid.matrix).invert();
    renderer.setRenderTarget(target);
    renderer.render(casters.scene, projector);
  }

  return {
    init, invalidate, interval, stats,
    get first() { return first; },
    get last() { return last; },
    render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.OrthographicCamera, sky: DaylightSample) {
      if (stats) stats.full = stats.regions = stats.pixels = stats.meshes = 0;
      interval.sample(sky);
      casters.sync(scene);
      view.fit(camera, orbitTarget, first.target.width, casters.maxY);
      if (last.grid.matches(interval.startDeg, sky.moon) || first.grid.matches(interval.endDeg, sky.moon)) {
        [first, last] = [last, first];
      }
      renderer.autoClear = false;
      draw(renderer, first, interval.startDeg, interval.start);
      draw(renderer, last, interval.endDeg, interval.end);
      U.uShadowStart.value = first.depth;
      U.uShadowEnd.value = last.depth;
      U.uStartProjection.value.copy(first.grid.matrix);
      U.uEndProjection.value.copy(last.grid.matrix);
      U.uShadowWeight.value = interval.weight;
      // Bound rise/run in world units. At the focus pitch this gives 0.005 depth per texel.
      const pitch = 2 * view.radius / first.target.width;
      U.uShadowGradientLimit.value = 4.096 * pitch / (SHADOW_TOP - SHADOW_BOTTOM);
    },
    dispose() {
      canvas?.removeEventListener('webglcontextrestored', invalidate);
      first.target.dispose();
      last.target.dispose();
      casters.dispose();
      U.uShadowStart.value = U.uShadowEnd.value = null;
    },
  };
}
