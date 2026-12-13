import * as THREE from 'three';
import { createGBuffer, FORWARD_LAYER, SURFACE_LAYER } from './gbuffer';
import { createLighting } from './lighting';
import { createNightLights } from './night-lights';
import { createOcclusion } from './occlusion';
import { createPost } from './post';
import { createBufferPreview } from './preview';
import { createShadows } from './shadows';
import { sky } from './sky';
import { SURFACE_UNIFORMS } from './toon';

export function createPipeline(camera: THREE.OrthographicCamera, orbitTarget: THREE.Vector3) {
  const texel = new THREE.Vector2(), unit = { value: 1 }, depthLim = { value: 0.22 };
  const g = createGBuffer(), shadows = createShadows(orbitTarget);
  const occlusion = createOcclusion(g, camera, unit);
  const lights = createNightLights(g, camera, unit, texel);
  const lighting = createLighting(g, lights, occlusion);
  const post = createPost(g, lights, lighting, camera, texel, unit, depthLim);
  const preview = import.meta.env?.DEV ? createBufferPreview(g, lights, lighting, shadows, occlusion) : null;
  const targets = [g.target, lights.target, lighting.target];

  const radiance = [g.emission, lights.core, lighting.optical];
  function selectFormats(renderer: THREE.WebGLRenderer) {
    if (!preview?.halfFloat && renderer.extensions.has('EXT_color_buffer_float')) {
      if (tryPackedFormats(renderer)) return;
      for (const target of targets) target.dispose();
    }
    // A restored context can lack formats that the previous one supported.
    for (const texture of [g.surface, ...radiance]) {
      texture.type = THREE.HalfFloatType;
      texture.format = THREE.RGBAFormat;
      texture.colorSpace = THREE.NoColorSpace;
    }
  }

  function tryPackedFormats(renderer: THREE.WebGLRenderer) {
    // SRGB8_ALPHA8 encodes linear albedo on write and decodes on read. The key stays linear.
    g.surface.type = THREE.UnsignedByteType;
    g.surface.colorSpace = THREE.SRGBColorSpace;
    // Only nonnegative RGB can be packed. Preserve half precision for the sum of lamp reflections.
    for (const texture of radiance) {
      texture.format = THREE.RGBFormat;
      texture.type = THREE.UnsignedInt101111Type;
    }
    // Some drivers support the formats individually but reject mixed attachments.
    const gl = renderer.getContext(), previous = renderer.getRenderTarget();
    try {
      return targets.every((target) => {
        renderer.setRenderTarget(target);
        return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      });
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  return {
    preview,
    get width() { return g.target.width; },
    get height() { return g.target.height; },
    init(renderer: THREE.WebGLRenderer) {
      selectFormats(renderer);
      shadows.init(renderer, preview?.shadowSize);
      renderer.setClearColor(0, 0);
    },
    resize(w: number, h: number) {
      for (const target of targets) target.setSize(w, h);
      occlusion.target.setSize(w, h);
      post.resize(w, h);
      texel.set(1 / w, 1 / h);
    },
    render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, worldUnitsPerPixel: number) {
      unit.value = worldUnitsPerPixel;
      depthLim.value = Math.max(0.22, 2.2 * worldUnitsPerPixel);
      const previous = renderer.getRenderTarget(), layers = camera.layers.mask;
      const autoClear = renderer.autoClear, updateWorld = scene.matrixWorldAutoUpdate;
      try {
        // Freeze a single world pose across the two projections, G-buffer, lamps and glass.
        if (updateWorld) scene.updateMatrixWorld();
        scene.matrixWorldAutoUpdate = false;
        shadows.render(renderer, scene, camera, sky);
        renderer.autoClear = true;
        camera.layers.set(SURFACE_LAYER);
        renderer.setRenderTarget(g.target);
        renderer.render(scene, camera);

        // Sample the shared depth only while it is detached from the current framebuffer.
        camera.layers.set(FORWARD_LAYER);
        occlusion.render(renderer, scene);
        lights.render(renderer, scene);

        // Resolve every pixel without disturbing depth. Forward geometry then depth-tests
        // against the original surface and blends into the same colour and emission targets.
        renderer.autoClear = false;
        lighting.render(renderer, camera);
        renderer.render(scene, camera);

        renderer.autoClear = true;
        if (preview?.view) preview.render(renderer, camera);
        else post.render(renderer);
      } finally {
        if (renderer.getRenderTarget() !== previous) renderer.setRenderTarget(previous);
        renderer.autoClear = autoClear;
        scene.matrixWorldAutoUpdate = updateWorld;
        camera.layers.mask = layers;
      }
    },
    release() {
      preview?.dispose();
      post.dispose();
      lighting.dispose();
      lights.dispose();
      occlusion.dispose();
      g.target.dispose();
      shadows.release();
      SURFACE_UNIFORMS.uMaterials.value.dispose();
    },
    dispose() {
      this.release();
      shadows.clear();
    },
  };
}
