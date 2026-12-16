import * as THREE from 'three';
import { createGBuffer, FORWARD_LAYER, MIRROR_GLASS_LAYER, MIRROR_SURFACE_LAYER, mirrorPass, SURFACE_LAYER } from './gbuffer';
import { createIndirect } from './indirect';
import { createLighting } from './lighting';
import { createLocalVolume, LOCAL_UNIFORMS } from './local-volume';
import { createNightLights } from './night-lights';
import { createOcclusion } from './occlusion';
import { PlotDraws, PlotGroup } from './plot-group';
import { createPost } from './post';
import { createBufferPreview } from './preview';
import { createProfiler } from './profiler';
import { QUALITY_PRESETS, type QualitySettings, type ShadowQuality } from './quality';
import { createReflection } from './reflection';
import type { ShadowSource } from './shadow-casters';
import { createShadows } from './shadows';
import { shore } from './shore';
import { LAMP_START_DEG, sky } from './sky';
import { createTileBatches } from './tile-batches';
import { SURFACE_UNIFORMS } from './toon';

const PREWARM_DEG = 3;
const SHADOW_TIERS: Record<ShadowQuality, { enabled: boolean; dual: boolean; limit: number }> = {
  off: { enabled: false, dual: false, limit: 0 },
  low: { enabled: true, dual: false, limit: 1024 },
  medium: { enabled: true, dual: false, limit: 2048 },
  high: { enabled: true, dual: true, limit: 4096 },
};

export function createPipeline(camera: THREE.OrthographicCamera, orbitTarget: THREE.Vector3) {
  let previousAltitudeDeg = 0;
  let viewW = 1, viewH = 1, initialized = false;
  let activeShadows: ShadowQuality = 'high';
  const texel = new THREE.Vector2(), unit = { value: 1 }, depthLim = { value: 0.22 };
  const g = createGBuffer(), shadows = createShadows(orbitTarget), tiles = createTileBatches();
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
        gBuffer: g.target, tileData: tiles.views,
        lights: lights.target,
        lightsData: lights.textures,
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
  const preview = import.meta.env?.DEV ? createBufferPreview(g, lights, lighting, shadows, occlusion, volume, reflection, post, tiles) : null;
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

  const surface = new THREE.Scene(), forward = new THREE.Scene();
  surface.matrixWorldAutoUpdate = forward.matrixWorldAutoUpdate = false;
  const surfaceLayers = new THREE.Layers(), forwardLayers = new THREE.Layers();
  surfaceLayers.set(SURFACE_LAYER);
  surfaceLayers.enable(MIRROR_SURFACE_LAYER);
  forwardLayers.set(FORWARD_LAYER);
  forwardLayers.enable(MIRROR_GLASS_LAYER);
  const shadowMeshes: ShadowSource[] = [];
  const main = new THREE.Frustum(), mirror = new THREE.Frustum(), projection = new THREE.Matrix4();
  function queueSurface(node: THREE.Object3D, plot?: PlotDraws) {
    if (!(node instanceof THREE.Mesh && !node.children.length && tiles.collect(node, plot))) surface.children.push(node);
  }
  function collectPlot(plot: PlotGroup) {
    let list = plot.draws;
    if (!list) {
      list = new PlotDraws();
      for (const child of plot.children) collect(child, false, list);
      plot.draws = list;
    }
    shadowMeshes.push(list.shadows);
    // Geometry outside both views can still cast shadows or light a neighbour.
    if (!list.bounds || main.intersectsBox(list.bounds) || (reflection.enabled && mirror.intersectsBox(list.bounds))) {
      for (const node of list.surface) queueSurface(node, list);
      forward.children.push(...list.forward);
    }
    for (const node of list.footprints) occlusion.collect(node);
    for (const node of list.lights) lights.collect(node, volume);
    for (const node of list.emitters) indirect.emitters.collect(node, volume);
  }
  // Borrow visible leaves without reparenting them. Three traverses a drawable's
  // children itself, and an ordered group must retain its original sort scope.
  function collect(node: THREE.Object3D, queued = false, plot?: PlotDraws) {
    if (!node.visible) return;
    if (!queued && node instanceof PlotGroup && !node.moving) return collectPlot(node);
    if (node instanceof THREE.Mesh && (node.castShadow || node.receiveShadow)) (plot?.shadows ?? shadowMeshes).push(node);
    if (!queued && (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points ||
        node instanceof THREE.Sprite || (node instanceof THREE.Group && node.renderOrder))) {
      queued = node.children.length > 0;
      plot?.include(node);
      if (queued || node.layers.test(forwardLayers)) (plot?.forward ?? forward.children).push(node);
      if (queued || node.layers.test(surfaceLayers)) {
        if (plot) plot.surface.push(node);
        else queueSurface(node);
      }
    }
    if (plot) plot.collect(node);
    else {
      occlusion.collect(node);
      lights.collect(node, volume);
      indirect.emitters.collect(node, volume);
    }
    for (const child of node.children) collect(child, queued, plot);
  }

  function surfaces(renderer: THREE.WebGLRenderer, view: THREE.OrthographicCamera, pitch: number) {
    const isMirror = view === reflection.camera;
    unit.value = pitch;
    mirrorPass.value = isMirror;
    volume.project(view);
    renderer.autoClear = true;
    view.layers.set(isMirror ? MIRROR_SURFACE_LAYER : SURFACE_LAYER);
    renderer.setRenderTarget(g.target);
    const draw = () => {
      const size = surface.children.length;
      tiles.project(view, isMirror, surface.children, isMirror ? mirror : main);
      renderer.render(surface, view);
      surface.children.length = size;
    };
    if (profiler) profiler.gpuPass(isMirror ? 'mirrorSurface' : 'mainSurface', renderer, draw);
    else draw();

    // Sample scene depth only while it is detached from the current framebuffer.
    view.layers.set(FORWARD_LAYER);
    if (profiler) profiler.gpuPass(isMirror ? 'mirrorLights' : 'mainLights', renderer, () => lights.render(renderer, view));
    else lights.render(renderer, view);
  }

  function syncTargetSizes() {
    g.target.setSize(viewW, viewH);
    lights.target.setSize(viewW, viewH);
    lighting.target.setSize(viewW, viewH);
    reflection.target.setSize(reflection.enabled ? viewW : 1, reflection.enabled ? viewH : 1);
    const needOcclusion = occlusion.enabled || indirect.enabled;
    occlusion.target.setSize(needOcclusion ? viewW : 1, needOcclusion ? viewH : 1);
    post.resize(viewW, viewH);
    texel.set(1 / viewW, 1 / viewH);
  }

  function applySettings(settings: QualitySettings, renderer?: THREE.WebGLRenderer) {
    reflection.enabled = settings.reflection;
    occlusion.enabled = settings.occlusion !== 'off';
    occlusion.axes = settings.occlusion === 'high' ? 8 : 4;
    occlusion.contactShadow = settings.occlusion === 'high';
    indirect.enabled = settings.indirect !== 'off';
    indirect.source = settings.indirect === 'high' ? 'all' : 'environment';
    volume.enabled = settings.indirect !== 'off';
    volume.soft = settings.indirect === 'high';
    post.bloom.enabled = settings.bloom !== 'off';
    post.bloom.maxLevel = settings.bloom === 'high' ? 3 : 1;
    post.bloom.windowGlow = settings.bloom === 'high';
    preview?.applyOverrides();
    if (initialized && renderer && activeShadows !== settings.shadows) {
      activeShadows = settings.shadows;
      const tier = SHADOW_TIERS[activeShadows];
      shadows.init(renderer, preview?.shadowSize ?? tier.limit, { enabled: tier.enabled, dual: tier.dual });
    } else {
      activeShadows = settings.shadows;
    }
    syncTargetSizes();
  }

  return {
    preview, profiler,
    get width() { return g.target.width; },
    get height() { return g.target.height; },
    applyQuality(settings: QualitySettings, renderer?: THREE.WebGLRenderer) {
      applySettings(settings, renderer);
    },
    init(renderer: THREE.WebGLRenderer, settings: QualitySettings = QUALITY_PRESETS.high) {
      initialized = true;
      applySettings(settings);
      profiler?.init(renderer);
      const step = (name: 'formatsMs' | 'shadowsMs' | 'lightsMs' | 'emittersMs' | 'bloomMs', fn: () => void) =>
        (profiler ? profiler.measureInit(name, fn) : fn());
      step('formatsMs', () => selectFormats(renderer));
      const shadowTier = SHADOW_TIERS[activeShadows];
      step('shadowsMs', () => shadows.init(renderer, preview?.shadowSize ?? shadowTier.limit, { enabled: shadowTier.enabled, dual: shadowTier.dual }));
      // Start the night-only programs alongside model loading. Compiling
      // against the canvas would produce a different output colour space.
      const previous = renderer.getRenderTarget();
      try {
        renderer.setRenderTarget(lights.target);
        step('lightsMs', () => lights.compile(renderer));
        if (indirect.enabled && indirect.source !== 'environment') step('emittersMs', () => indirect.emitters.compile(renderer));
        if (post.bloom.enabled) step('bloomMs', () => post.bloom.compile(renderer));
      } finally {
        renderer.setRenderTarget(previous);
      }
      renderer.setClearColor(0, 0);
    },
    resize(w: number, h: number) {
      viewW = Math.max(1, w);
      viewH = Math.max(1, h);
      syncTargetSizes();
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
        if (reflection.enabled && (reflection.target.width !== viewW || reflection.target.height !== viewH)) {
          reflection.target.setSize(viewW, viewH);
        }
        const mirrorPitch = reflection.enabled
          ? reflection.fit(camera, worldUnitsPerPixel)
          : (reflection.uniforms.uReflect.value = false, worldUnitsPerPixel);
        // Gather once, including lights whose only visible receivers are in the water.
        unit.value = worldUnitsPerPixel;
        const gather = () => {
          surface.children.length = forward.children.length = shadowMeshes.length = 0;
          tiles.begin();
          // Allow 1 ms at normal speed. An accelerated sunset may leave only
          // a few frames to spread the same cold work before the lamps turn on.
          const prewarm = sky.hourAngleDeg > 0 && sky.lampK <= 0.12 && sky.altitudeDeg < LAMP_START_DEG + PREWARM_DEG;
          const fraction = (previousAltitudeDeg - sky.altitudeDeg) / PREWARM_DEG;
          volume.begin(prewarm ? THREE.MathUtils.clamp(60 * fraction, 1, 6) : 0);
          previousAltitudeDeg = sky.altitudeDeg;
          main.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
          if (reflection.enabled) mirror.setFromProjectionMatrix(projection.multiplyMatrices(reflection.camera.projectionMatrix, reflection.camera.matrixWorldInverse));
          lights.begin(main, reflection.enabled ? mirror : null);
          occlusion.begin();
          indirect.begin();
          collect(scene);
        };
        if (profiler) profiler.cpuStage('collect', gather);
        else gather();
        const shadowMirror = reflection.enabled ? reflection.camera : null;
        if (profiler) profiler.gpuPass('shadows', renderer, () => shadows.render(renderer, shadowMeshes, camera, shadowMirror, sky, volume.enabled));
        else shadows.render(renderer, shadowMeshes, camera, shadowMirror, sky, volume.enabled);
        if (profiler) profiler.cpuStage('volumeSync', () => volume.sync(shadows.casters));
        else volume.sync(shadows.casters);

        if (reflection.enabled) {
          surfaces(renderer, reflection.camera, mirrorPitch);
          renderer.autoClear = false;
          if (profiler) profiler.gpuPass('mirrorResolve', renderer, () => reflection.render(renderer));
          else reflection.render(renderer);
          reflection.camera.layers.set(MIRROR_GLASS_LAYER);
          if (profiler) profiler.gpuPass('mirrorGlass', renderer, () => renderer.render(forward, reflection.camera));
          else renderer.render(forward, reflection.camera);
        }

        surfaces(renderer, camera, worldUnitsPerPixel);
        const useOcclusion = occlusion.enabled || indirect.enabled;
        occlusion.resolveUniforms.uUseOcclusion.value = useOcclusion;
        if (useOcclusion) {
          if (occlusion.target.width !== viewW || occlusion.target.height !== viewH) occlusion.target.setSize(viewW, viewH);
          if (profiler) profiler.gpuPass('occlusion', renderer, () => occlusion.render(renderer));
          else occlusion.render(renderer);
          // Accumulate area emitters into the same irradiance attachment without clearing the visibility mask.
          renderer.autoClear = false;
          if (profiler) profiler.gpuPass('emitters', renderer, () => indirect.emitters.render(renderer));
          else indirect.emitters.render(renderer);
        } else {
          // Keep g.depth intact for the lighting resolve and forward glass pass.
          renderer.autoClear = false;
        }

        // Resolve every pixel without disturbing depth. Forward geometry then depth-tests
        // against the original surface and blends into the same colour and emission targets.
        if (profiler) profiler.gpuPass('lighting', renderer, () => lighting.render(renderer, camera));
        else lighting.render(renderer, camera);
        if (profiler) profiler.gpuPass('forward', renderer, () => renderer.render(forward, camera));
        else renderer.render(forward, camera);

        renderer.autoClear = true;
        if (post.bloom.enabled && post.bloom.targets[0].width !== Math.ceil(viewW / 2)) post.bloom.syncTargets();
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
      initialized = false;
      surface.children.length = forward.children.length = shadowMeshes.length = 0;
      tiles.release();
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
