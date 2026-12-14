import * as THREE from 'three';
import { createGBuffer, FORWARD_LAYER, MIRROR_GLASS_LAYER, MIRROR_SURFACE_LAYER, mirrorPass, SURFACE_LAYER } from './gbuffer';
import { createIndirect } from './indirect';
import { createLighting } from './lighting';
import { createLocalVolume, LOCAL_UNIFORMS } from './local-volume';
import { createNightLights, FORWARD_LIGHTS } from './night-lights';
import { createOcclusion } from './occlusion';
import { createPost } from './post';
import { createBufferPreview } from './preview';
import { createProfiler } from './profiler';
import { createReflection } from './reflection';
import { createShadows } from './shadows';
import { shore } from './shore';
import { LAMP_START_DEG, sky } from './sky';
import { SURFACE_UNIFORMS } from './toon';

export function createPipeline(camera: THREE.OrthographicCamera, orbitTarget: THREE.Vector3) {
  const texel = new THREE.Vector2(), unit = { value: 1 }, depthLim = { value: 0.22 };
  const g = createGBuffer(), shadows = createShadows(orbitTarget);
  const volume = createLocalVolume();
  const lights = createNightLights(g, camera, unit, texel);
  const indirect = createIndirect(g, lights, camera, unit, texel);
  const occlusion = createOcclusion(g, indirect, camera, unit);
  const reflection = createReflection(g, lights);
  const lighting = createLighting(g, lights, occlusion, reflection);
  let post!: ReturnType<typeof createPost>;
  const profiler = import.meta.env?.DEV
    ? createProfiler(
      {
        gBuffer: g.target,
        lights: lights.target,
        lightsData: [FORWARD_LIGHTS.uSources.value, FORWARD_LIGHTS.uCells.value],
        occlusion: occlusion.target,
        lighting: lighting.target,
        reflection: reflection.target,
        get bloom() { return post.bloom.targets; },
        shadows: () => [shadows.first.target, shadows.last.target, shadows.first.background, shadows.last.background],
        volume: () => [LOCAL_UNIFORMS.uLocalPages.value, LOCAL_UNIFORMS.uLocalBits.value],
        shore,
      },
      {
        lightsCount: () => lights.count.value,
        emittersCount: () => indirect.emitters.count,
        shadowStats: () => shadows.stats,
        volumeStats: () => volume.stats,
      },
    )
    : null;
  post = createPost(g, lights, lighting, camera, unit, depthLim, profiler);
  const preview = import.meta.env?.DEV ? createBufferPreview(g, lights, lighting, shadows, occlusion, volume, reflection, post) : null;
  const targets = [g.target, lights.target, occlusion.target, lighting.target, reflection.target];

  const radiance = [g.emission, lights.core, occlusion.irradiance, lighting.optical];
  function selectFormats(renderer: THREE.WebGLRenderer) {
    if (!preview?.halfFloat && renderer.extensions.has('EXT_color_buffer_float')) {
      if (tryPackedFormats(renderer)) return;
      for (const target of targets) target.dispose();
    }
    // A restored context can lack formats that the previous one supported.
    for (const texture of [g.surface, occlusion.target.texture, ...radiance]) {
      texture.type = THREE.HalfFloatType;
      texture.format = THREE.RGBAFormat;
      texture.colorSpace = THREE.NoColorSpace;
    }
  }

  function tryPackedFormats(renderer: THREE.WebGLRenderer) {
    // SRGB8_ALPHA8 encodes linear albedo on write and decodes on read. The key stays linear.
    g.surface.type = THREE.UnsignedByteType;
    g.surface.colorSpace = THREE.SRGBColorSpace;
    occlusion.target.texture.type = THREE.UnsignedByteType;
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

  function collect(node: THREE.Object3D) {
    occlusion.collect(node);
    lights.collect(node, volume);
    indirect.emitters.collect(node, volume);
  }

  function surfaces(renderer: THREE.WebGLRenderer, scene: THREE.Scene, view: THREE.OrthographicCamera, pitch: number) {
    const isMirror = view === reflection.camera;
    unit.value = pitch;
    mirrorPass.value = isMirror;
    volume.project(view);
    renderer.autoClear = true;
    view.layers.set(isMirror ? MIRROR_SURFACE_LAYER : SURFACE_LAYER);
    renderer.setRenderTarget(g.target);
    if (profiler) profiler.gpuPass(isMirror ? 'mirrorSurface' : 'mainSurface', renderer, () => renderer.render(scene, view));
    else renderer.render(scene, view);

    // Sample scene depth only while it is detached from the current framebuffer.
    view.layers.set(FORWARD_LAYER);
    if (profiler) profiler.gpuPass(isMirror ? 'mirrorLights' : 'mainLights', renderer, () => lights.render(renderer, view));
    else lights.render(renderer, view);
  }

  return {
    preview, profiler,
    get width() { return g.target.width; },
    get height() { return g.target.height; },
    init(renderer: THREE.WebGLRenderer) {
      profiler?.init(renderer);
      const step = (name: 'formatsMs' | 'shadowsMs' | 'lightsMs' | 'emittersMs' | 'bloomMs', fn: () => void) =>
        (profiler ? profiler.measureInit(name, fn) : fn());
      step('formatsMs', () => selectFormats(renderer));
      step('shadowsMs', () => shadows.init(renderer, preview?.shadowSize));
      // Start the night-only programs alongside model loading. Compiling
      // against the canvas would produce a different output colour space.
      const previous = renderer.getRenderTarget();
      try {
        renderer.setRenderTarget(lights.target);
        step('lightsMs', () => lights.compile(renderer));
        step('emittersMs', () => indirect.emitters.compile(renderer));
        step('bloomMs', () => post.bloom.compile(renderer));
      } finally {
        renderer.setRenderTarget(previous);
      }
      renderer.setClearColor(0, 0);
    },
    resize(w: number, h: number) {
      for (const target of targets) target.setSize(w, h);
      post.resize(w, h);
      texel.set(1 / w, 1 / h);
    },
    render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, worldUnitsPerPixel: number) {
      depthLim.value = Math.max(0.22, 2.2 * worldUnitsPerPixel);
      const previous = renderer.getRenderTarget(), layers = camera.layers.mask;
      const autoClear = renderer.autoClear, updateWorld = scene.matrixWorldAutoUpdate;
      const frameToken = profiler?.beginFrame(renderer) ?? null;
      try {
        // Freeze a single world pose across the two projections, G-buffer, lamps and glass.
        if (updateWorld) {
          if (profiler) profiler.cpuStage('worldMatrix', () => scene.updateMatrixWorld());
          else scene.updateMatrixWorld();
        }
        scene.matrixWorldAutoUpdate = false;
        const mirrorPitch = reflection.fit(camera, worldUnitsPerPixel);
        if (profiler) profiler.gpuPass('shadows', renderer, () => shadows.render(renderer, scene, camera, reflection.camera, sky));
        else shadows.render(renderer, scene, camera, reflection.camera, sky);
        // Gather once, including lights whose only visible receivers are in the water.
        unit.value = worldUnitsPerPixel;
        const gather = () => {
          // Spread the first evening's static work over the last few seconds of daylight.
          volume.begin(sky.hourAngleDeg > 0 && sky.lampK <= 0.12 && sky.altitudeDeg < LAMP_START_DEG + 3);
          lights.begin(reflection.enabled ? reflection.camera : null);
          occlusion.begin();
          indirect.begin();
          scene.traverseVisible(collect);
        };
        if (profiler) profiler.cpuStage('collect', gather);
        else gather();
        if (profiler) profiler.cpuStage('volumeSync', () => volume.sync(shadows.casters));
        else volume.sync(shadows.casters);

        if (reflection.enabled) {
          surfaces(renderer, scene, reflection.camera, mirrorPitch);
          renderer.autoClear = false;
          if (profiler) profiler.gpuPass('mirrorResolve', renderer, () => reflection.render(renderer));
          else reflection.render(renderer);
          reflection.camera.layers.set(MIRROR_GLASS_LAYER);
          if (profiler) profiler.gpuPass('mirrorGlass', renderer, () => renderer.render(scene, reflection.camera));
          else renderer.render(scene, reflection.camera);
        }

        surfaces(renderer, scene, camera, worldUnitsPerPixel);
        if (profiler) profiler.gpuPass('occlusion', renderer, () => occlusion.render(renderer));
        else occlusion.render(renderer);
        // Accumulate area emitters into the same irradiance attachment without clearing the visibility mask.
        renderer.autoClear = false;
        if (profiler) profiler.gpuPass('emitters', renderer, () => indirect.emitters.render(renderer));
        else indirect.emitters.render(renderer);

        // Resolve every pixel without disturbing depth. Forward geometry then depth-tests
        // against the original surface and blends into the same colour and emission targets.
        if (profiler) profiler.gpuPass('lighting', renderer, () => lighting.render(renderer, camera));
        else lighting.render(renderer, camera);
        if (profiler) profiler.gpuPass('forward', renderer, () => renderer.render(scene, camera));
        else renderer.render(scene, camera);

        renderer.autoClear = true;
        if (preview?.view) preview.render(renderer, camera);
        else post.render(renderer);
      } finally {
        profiler?.endFrame(renderer, frameToken);
        if (renderer.getRenderTarget() !== previous) renderer.setRenderTarget(previous);
        renderer.autoClear = autoClear;
        scene.matrixWorldAutoUpdate = updateWorld;
        mirrorPass.value = false;
        camera.layers.mask = layers;
      }
    },
    release() {
      profiler?.release();
      preview?.dispose();
      post.dispose();
      lighting.dispose();
      reflection.dispose();
      lights.dispose();
      indirect.emitters.dispose();
      occlusion.dispose();
      g.target.dispose();
      volume.release();
      shadows.release();
      SURFACE_UNIFORMS.uMaterials.value.dispose();
    },
    dispose() {
      this.release();
      volume.clear();
      shadows.clear();
    },
  };
}
