import * as THREE from 'three';
import { backgroundSize, backgroundTarget, createDepthCopy } from './shadow-background';
import { createShadowCasters, type ShadowSource } from './shadow-casters';
import { SHADOW_BOTTOM, SHADOW_TOP, ShadowGrid, ShadowInterval, ShadowView } from './shadow-grid';
import { SHADOW_UNIFORMS as U } from './shadow-sampling';
import { ShadowTiles } from './shadow-tiles';
import type { DaylightSample } from './sky';

function depthTarget() {
  // Across 32 world units a D16 step is <0.0005, well below the height bias, even for a low sun.
  return new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RedFormat, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedShortType),
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
}

// Three normally allocates an unused colour attachment for every shadow map.
// Use its external framebuffer hook where available, retaining the R8 fallback.
function bindDepthOnly(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) {
  const depth = target.depthTexture;
  if (!depth || renderer.properties.has(target)) return false;
  const gl = renderer.getContext();
  if (!(gl instanceof WebGL2RenderingContext) || !('setRenderTargetFramebuffer' in renderer)
    || typeof renderer.setRenderTargetFramebuffer !== 'function') return false;
  depth.image.width = target.width;
  depth.image.height = target.height;
  depth.needsUpdate = true;
  renderer.initTexture(depth);
  const { __webglTexture } = renderer.properties.get(depth) as { __webglTexture?: WebGLTexture };
  if (!__webglTexture) return false;
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) return false;
  const color = target.textures.pop()!;
  renderer.setRenderTargetFramebuffer(target, framebuffer);
  renderer.setRenderTarget(target);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, __webglTexture, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  // The external path bypasses Three's normal resize and context-loss cleanup.
  const dispose = () => {
    target.removeEventListener('dispose', dispose);
    gl.deleteFramebuffer(framebuffer);
    renderer.properties.remove(target);
    depth.dispose();
    // setSize updates attached images before dispatching the disposal event.
    color.image = { width: target.width, height: target.height, depth: target.depth };
    target.textures.push(color);
  };
  target.addEventListener('dispose', dispose);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return true;
  dispose();
  return false;
}

function endpoint() {
  const grid = new ShadowGrid(), target = depthTarget();
  return { target, depth: target.depthTexture!, background: backgroundTarget(), grid, tiles: new ShadowTiles(grid) };
}
type Endpoint = ReturnType<typeof endpoint>;

const frameStats = {
  full: 0, fullMaps: 0, regions: 0, pixels: 0, meshes: 0, staticDraws: 0, movingDraws: 0, extendedTiles: 0,
  restoredTiles: 0, savedTiles: 0, repairedTiles: 0, overflowTiles: 0,
};

export function createShadows(orbitTarget: THREE.Vector3) {
  const casters = createShadowCasters(), interval = new ShadowInterval(), view = new ShadowView();
  const projector = new THREE.OrthographicCamera(), copy = createDepthCopy();
  const queue = new THREE.Scene();
  queue.matrixWorldAutoUpdate = false;
  let first = endpoint(), last = endpoint();
  const stats = import.meta.env?.DEV ? { ...frameStats } : null;
  const debug = import.meta.env?.DEV ? { reference: false } : null;
  const invalidate = () => { first.grid.angleDeg = last.grid.angleDeg = NaN; };
  const targets = [first.target, last.target, first.background, last.background];
  let enabled = true, dual = true, sizeLimit = 4096;

  function shrinkPlaceholder(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) {
    target.setSize(1, 1);
    renderer.setRenderTarget(target);
  }

  function init(renderer: THREE.WebGLRenderer, limit = sizeLimit, options?: { enabled?: boolean; dual?: boolean }) {
    if (options?.enabled !== undefined) enabled = options.enabled;
    if (options?.dual !== undefined) dual = options.dual;
    sizeLimit = limit;
    const gl = renderer.getContext(), previous = renderer.getRenderTarget();
    const maxSize = Math.min(sizeLimit, renderer.capabilities.maxTextureSize, ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
    for (const target of targets) target.dispose();
    invalidate();
    U.uShadowsEnabled.value = enabled;
    try {
      if (!enabled) {
        shrinkPlaceholder(renderer, first.target);
        first.background.setSize(1, 1);
        last.target.setSize(1, 1);
        last.background.setSize(1, 1);
        U.uShadowStart.value = U.uShadowEnd.value = first.depth;
        U.uShadowWeight.value = 0;
        return;
      }
      const activeTargets = dual ? targets : [first.target, first.background];
      for (const size of [4096, 2048, 1024]) {
        if (size > maxSize) continue;
        if (activeTargets.every((target) => {
          if (target.depthTexture) target.setSize(size, size);
          else target.setSize(...backgroundSize(size));
          if (bindDepthOnly(renderer, target)) return true;
          renderer.setRenderTarget(target);
          return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        })) {
          if (!dual) {
            last.target.setSize(1, 1);
            last.background.setSize(1, 1);
          }
          U.uShadowStart.value = first.depth;
          U.uShadowEnd.value = dual ? last.depth : first.depth;
          return;
        }
        for (const target of activeTargets) target.dispose();
      }
      for (const target of targets) target.dispose();
      throw new Error('No supported depth target for directional shadows');
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  function submit(renderer: THREE.WebGLRenderer, { target, tiles }: Endpoint, layer: 'static' | 'moving' | 'reference', clear = false) {
    // The proxies already hold world matrices. Reuse a flat draw list, with no per-pass
    // reparenting or traversal of thousands of hidden meshes.
    const list = queue.children, moving = layer === 'moving';
    for (let i = 0; i < tiles.sliceCount; i++) {
      const slice = tiles.slices[i];
      const objects = moving ? casters.moving : layer === 'reference' ? casters.unbatched() : casters.stationary;
      for (const { mesh, bounds } of objects) if (tiles.intersects(bounds, moving, slice)) list.push(mesh);
      if (!list.length && !clear) continue;
      target.scissor.copy(slice.scissor);
      target.scissorTest = target.scissor.z !== target.width || target.scissor.w !== target.height;
      renderer.setRenderTarget(target);
      if (clear) renderer.clearDepth();
      if (!list.length) continue;
      if (stats) {
        stats.meshes += list.length;
        if (moving) stats.movingDraws += list.length;
        else stats.staticDraws += list.length;
      }
      projector.projectionMatrix.copy(slice.projection);
      projector.projectionMatrixInverse.copy(slice.projection).invert();
      renderer.render(queue, projector);
      list.length = 0;
    }
  }

  function draw(renderer: THREE.WebGLRenderer, node: Endpoint, angleDeg: number, slope: THREE.Vector2, reference: boolean) {
    const { grid, target, background, tiles } = node;
    const full = grid.fit(view, angleDeg, interval.moon, slope) || reference;
    if (!tiles.prepare(casters, view, target.width, full, reference)) return;
    if (!full) {
      // Restores use physical tile indices and can cross any of the projection slices.
      target.scissorTest = false;
      tiles.restore(copy);
      copy.flush(renderer, background, target);
    }
    // All moving depth has been removed from the touched tiles. Repair their static
    // surface only when its contents changed or a background patch did not fit.
    if (full || tiles.repaired) submit(renderer, node, reference ? 'reference' : 'static', full);
    tiles.save(copy);
    copy.flush(renderer, target, background);
    // Re-submit even stationary neighbours on the moving layer where they overlap.
    // The depth test combines both layers before any comparison or interpolation.
    submit(renderer, node, 'moving');
    if (stats) {
      stats.full += Number(full);
      stats.fullMaps += Number(full && tiles.area === target.width ** 2);
      stats.extendedTiles += tiles.extended;
      stats.regions += full ? tiles.sliceCount : tiles.restored + tiles.repaired;
      stats.pixels += full ? tiles.area : (tiles.restored + tiles.repaired) * tiles.tileArea;
      stats.restoredTiles += tiles.restored;
      stats.savedTiles += tiles.saved;
      stats.repairedTiles += tiles.repaired;
      stats.overflowTiles += tiles.overflow;
    }
  }

  return {
    init, invalidate, interval, stats, debug, casters,
    get enabled() { return enabled; },
    get dual() { return dual; },
    get first() { return first; },
    get last() { return last; },
    render(renderer: THREE.WebGLRenderer, meshes: ShadowSource[], camera: THREE.OrthographicCamera, mirror: THREE.OrthographicCamera | null, sky: DaylightSample, needCasters = false) {
      if (stats) Object.assign(stats, frameStats);
      U.uShadowsEnabled.value = enabled;
      if (!enabled) {
        if (needCasters) casters.sync(meshes);
        U.uShadowStart.value = U.uShadowEnd.value = first.depth;
        U.uShadowWeight.value = 0;
        return;
      }
      interval.sample(sky);
      casters.sync(meshes);
      view.fit(camera, mirror, orbitTarget, first.target.width, casters.elevated, interval);
      const reference = debug?.reference ?? false;
      renderer.autoClear = false;
      if (dual) {
        if (last.grid.matches(interval.startDeg, sky.moon) || first.grid.matches(interval.endDeg, sky.moon)) {
          [first, last] = [last, first];
        }
        draw(renderer, first, interval.startDeg, interval.start, reference);
        draw(renderer, last, interval.endDeg, interval.end, reference);
        U.uShadowStart.value = first.depth;
        U.uShadowEnd.value = last.depth;
        U.uStartProjection.value.copy(first.grid.matrix);
        U.uEndProjection.value.copy(last.grid.matrix);
        U.uShadowWeight.value = interval.weight;
      } else {
        draw(renderer, first, interval.startDeg, interval.start, reference);
        U.uShadowStart.value = U.uShadowEnd.value = first.depth;
        U.uStartProjection.value.copy(first.grid.matrix);
        U.uEndProjection.value.copy(first.grid.matrix);
        U.uShadowWeight.value = 0;
      }
      // Bound rise/run in world units. At the focus pitch this gives 0.005 depth per texel.
      const pitch = 2 * view.radius / first.target.width;
      U.uShadowGradientLimit.value = 4.096 * pitch / (SHADOW_TOP - SHADOW_BOTTOM);
    },
    release() {
      for (const target of targets) target.dispose();
      copy.dispose();
      casters.release();
      U.uShadowStart.value = U.uShadowEnd.value = null;
    },
    clear: casters.clear,
  };
}
