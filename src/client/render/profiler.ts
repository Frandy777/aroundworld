import * as THREE from 'three';

export const GPU_PASSES = [
  'shadows',
  'mirrorSurface',
  'mirrorLights',
  'mirrorResolve',
  'mirrorGlass',
  'mainSurface',
  'mainLights',
  'occlusion',
  'emitters',
  'lighting',
  'forward',
  'bloom',
  'post',
] as const;
export type GpuPassName = (typeof GPU_PASSES)[number];

export const CPU_STAGES = [
  'worldMatrix',
  'shadows',
  'collect',
  'volumeSync',
  'mirrorSurface',
  'mirrorLights',
  'mirrorResolve',
  'mirrorGlass',
  'mainSurface',
  'mainLights',
  'occlusion',
  'emitters',
  'lighting',
  'forward',
  'bloom',
  'post',
] as const;
export type CpuStageName = (typeof CPU_STAGES)[number];

export interface StatsSummary {
  p50: number;
  p95: number;
  p99: number;
  mean: number;
  min: number;
  max: number;
}

export interface PassTimingSummary {
  mean: number;
  p95: number;
  max: number;
}

export interface RenderTargetMemoryBreakdown {
  gBuffer: number;
  lights: number;
  tileData: number;
  occlusion: number;
  lighting: number;
  reflection: number;
  bloom: number;
  shadows: number;
  volume: number;
  shore: number;
  totalBytes: number;
}

export interface InitCompileTimings {
  formatsMs: number;
  shadowsMs: number;
  lightsMs: number;
  emittersMs: number;
  bloomMs: number;
  totalMs: number;
  shaderCompileCount: number;
  programLinkCount: number;
}

export interface ShadowFrameSnapshot {
  full: number;
  fullMaps: number;
  regions: number;
  pixels: number;
  meshes: number;
  staticDraws: number;
  movingDraws: number;
  extendedTiles: number;
  restoredTiles: number;
  savedTiles: number;
  repairedTiles: number;
  overflowTiles: number;
}

export interface VolumeFrameSnapshot {
  surfaces: number;
  reused: number;
  pending: number;
  touched: number;
  updated: number;
  occupied: number;
  capacity: number;
}

export interface FrameSample {
  index: number;
  timestampMs: number;
  frameIntervalMs: number;
  advanceMs: number;
  cameraMs: number;
  cpuSubmitMs: number;
  gpuTotalMs: number | null;
  cpuStagesMs: Record<CpuStageName, number>;
  gpuPassesMs: Partial<Record<GpuPassName, number>>;
  drawCalls: number;
  triangles: number;
  passDrawCalls: Record<GpuPassName, number>;
  passTriangles: Record<GpuPassName, number>;
  bufferUploadBytes: number;
  bufferUploadCalls: number;
  textureUploadBytes: number;
  textureUploadCalls: number;
  shaderCompileCount: number;
  shaderCompileMs: number;
  programLinkCount: number;
  programLinkMs: number;
  lightsCount: number;
  emittersCount: number;
  shadows: ShadowFrameSnapshot | null;
  volume: VolumeFrameSnapshot | null;
}

export type GpuTimingMode = 'frame' | 'passes' | 'off';

export interface PerfSampleSummary {
  frameCount: number;
  gpuResolvedFrames: number;
  gpuTimingMode: GpuTimingMode;
  timerQuerySupported: boolean;
  frameIntervalMs: StatsSummary;
  fps: { p50: number; mean: number; min: number };
  advanceMs: StatsSummary;
  cameraMs: StatsSummary;
  cpuSubmitMs: StatsSummary;
  gpuTotalMs: StatsSummary | null;
  cpuStagesMs: Record<CpuStageName, PassTimingSummary>;
  gpuPassesMs: Partial<Record<GpuPassName, PassTimingSummary>>;
  drawCalls: {
    mean: number;
    max: number;
    byPass: Record<GpuPassName, number>;
    groups: { main: number; mirror: number; forward: number; shadows: number; post: number; other: number };
  };
  triangles: {
    mean: number;
    max: number;
    byPass: Record<GpuPassName, number>;
  };
  uploads: {
    bufferBytesMean: number;
    bufferBytesMax: number;
    bufferBytesTotal: number;
    bufferCallsMean: number;
    textureBytesMean: number;
    textureBytesMax: number;
    textureBytesTotal: number;
    textureCallsMean: number;
  };
  shaders: {
    compileCount: number;
    compileMs: number;
    linkCount: number;
    linkMs: number;
  };
  lightsCount: { mean: number; max: number };
  emittersCount: { mean: number; max: number };
  shadows: {
    fullFrames: number;
    fullMapFrames: number;
    dirtyPixelsMean: number;
    dirtyPixelsMax: number;
    staticDrawsMean: number;
    movingDrawsMean: number;
    restoredTilesMean: number;
    savedTilesMean: number;
    repairedTilesMean: number;
    overflowTilesMax: number;
  } | null;
  volume: {
    surfacesTotal: number;
    reusedTotal: number;
    updatedPagesTotal: number;
    occupiedPagesMax: number;
    capacityPagesMax: number;
    pendingMax: number;
  } | null;
  memory: {
    renderTargetBytes: number;
    renderTargetBreakdown: RenderTargetMemoryBreakdown;
    geometries: number;
    textures: number;
    programs: number;
    jsHeapUsedBytes: number | null;
  };
}

export interface ProfilerMemorySources {
  gBuffer: THREE.WebGLRenderTarget;
  lights: THREE.WebGLRenderTarget;
  lightsData: (THREE.Texture | null)[];
  tileData: THREE.Texture[];
  occlusion: THREE.WebGLRenderTarget;
  lighting: THREE.WebGLRenderTarget;
  reflection: THREE.WebGLRenderTarget;
  bloom: THREE.WebGLRenderTarget[];
  shadows: () => THREE.WebGLRenderTarget[];
  volume: () => (THREE.Texture | null)[];
  shore: THREE.Texture;
}

export interface ProfilerFrameSources {
  lightsCount: () => number;
  emittersCount: () => number;
  shadowStats: () => ShadowFrameSnapshot | null;
  volumeStats: () => VolumeFrameSnapshot | null;
}

interface DisjointTimerQueryWebGL2 {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

interface GlCounters {
  active: boolean;
  bufferUploadBytes: number;
  bufferUploadCalls: number;
  textureUploadBytes: number;
  textureUploadCalls: number;
  shaderCompileCount: number;
  shaderCompileMs: number;
  programLinkCount: number;
  programLinkMs: number;
  totalShaderCompileCount: number;
  totalShaderCompileMs: number;
  totalProgramLinkCount: number;
  totalProgramLinkMs: number;
}

interface GlHookState {
  counters: GlCounters;
}

const glHooks = new WeakMap<WebGL2RenderingContext, GlHookState>();

function bytesPerTexelGl(gl: WebGL2RenderingContext, format: number, type: number): number {
  let channels = 4;
  if (format === gl.RED || format === gl.RED_INTEGER || format === gl.DEPTH_COMPONENT || format === gl.ALPHA || format === gl.LUMINANCE) channels = 1;
  else if (format === gl.RG || format === gl.RG_INTEGER || format === gl.LUMINANCE_ALPHA || format === gl.DEPTH_STENCIL) channels = 2;
  else if (format === gl.RGB || format === gl.RGB_INTEGER) channels = 3;

  switch (type) {
    case gl.UNSIGNED_BYTE:
    case gl.BYTE:
      return channels;
    case gl.UNSIGNED_SHORT:
    case gl.SHORT:
    case gl.HALF_FLOAT:
      return channels * 2;
    case gl.UNSIGNED_INT:
    case gl.INT:
    case gl.FLOAT:
      return channels * 4;
    case gl.UNSIGNED_INT_10F_11F_11F_REV:
    case gl.UNSIGNED_INT_2_10_10_10_REV:
    case gl.UNSIGNED_INT_5_9_9_9_REV:
    case gl.UNSIGNED_INT_24_8:
      return 4;
    case gl.UNSIGNED_SHORT_5_6_5:
    case gl.UNSIGNED_SHORT_4_4_4_4:
    case gl.UNSIGNED_SHORT_5_5_5_1:
      return 2;
    default:
      return channels * 4;
  }
}

function bufferArgBytes(src: unknown, srcOffset?: number, length?: number): number {
  if (typeof src === 'number') return src;
  if (src instanceof ArrayBuffer) return src.byteLength;
  if (ArrayBuffer.isView(src)) {
    const bpe = (src as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
    if (typeof length === 'number' && length > 0) return length * bpe;
    if (typeof srcOffset === 'number' && srcOffset > 0) return Math.max(0, src.byteLength - srcOffset * bpe);
    return src.byteLength;
  }
  return 0;
}

function textureUploadBytes(gl: WebGL2RenderingContext, args: unknown[], isSub: boolean): number {
  // 9-arg WebGL2 form: (..., width, height, [border], format, type, pixels, srcOffset?)
  if (args.length >= 9) {
    const width = Number(args[isSub ? 4 : 3]) || 0;
    const height = Number(args[isSub ? 5 : 4]) || 0;
    const format = Number(args[6]) || 0;
    const type = Number(args[7]) || 0;
    const pixels = args[8];
    if (pixels == null && !isSub) return 0; // Allocation without host upload (e.g. FBO storage).
    return width * height * bytesPerTexelGl(gl, format, type);
  }
  // 6/7-arg DOM source form: (..., format, type, source)
  const format = Number(args[isSub ? 4 : 3]) || 0;
  const type = Number(args[isSub ? 5 : 4]) || 0;
  const source = args[isSub ? 6 : 5] as { width?: number; height?: number; videoWidth?: number; videoHeight?: number } | null;
  if (!source) return 0;
  const w = source.videoWidth ?? source.width ?? 0;
  const h = source.videoHeight ?? source.height ?? 0;
  return w * h * bytesPerTexelGl(gl, format, type);
}

// Install once per WebGL2 context so HMR never stacks wrappers around the same GL methods.
function attachGlHooks(gl: WebGL2RenderingContext): GlCounters {
  const existing = glHooks.get(gl);
  if (existing) return existing.counters;
  const counters: GlCounters = {
    active: false,
    bufferUploadBytes: 0,
    bufferUploadCalls: 0,
    textureUploadBytes: 0,
    textureUploadCalls: 0,
    shaderCompileCount: 0,
    shaderCompileMs: 0,
    programLinkCount: 0,
    programLinkMs: 0,
    totalShaderCompileCount: 0,
    totalShaderCompileMs: 0,
    totalProgramLinkCount: 0,
    totalProgramLinkMs: 0,
  };

  const origBufferData = gl.bufferData.bind(gl) as (...args: unknown[]) => void;
  const origBufferSubData = gl.bufferSubData.bind(gl) as (...args: unknown[]) => void;
  const origTexImage2D = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
  const origTexSubImage2D = gl.texSubImage2D.bind(gl) as (...args: unknown[]) => void;
  const origCompileShader = gl.compileShader.bind(gl);
  const origLinkProgram = gl.linkProgram.bind(gl);

  (gl as unknown as Record<string, unknown>).bufferData = (...args: unknown[]) => {
    if (counters.active && args[1] != null && typeof args[1] !== 'number') {
      counters.bufferUploadBytes += bufferArgBytes(args[1], args[3] as number | undefined, args[4] as number | undefined);
      counters.bufferUploadCalls++;
    }
    return origBufferData(...args);
  };
  (gl as unknown as Record<string, unknown>).bufferSubData = (...args: unknown[]) => {
    if (counters.active && args[2] != null) {
      counters.bufferUploadBytes += bufferArgBytes(args[2], args[3] as number | undefined, args[4] as number | undefined);
      counters.bufferUploadCalls++;
    }
    return origBufferSubData(...args);
  };
  (gl as unknown as Record<string, unknown>).texImage2D = (...args: unknown[]) => {
    if (counters.active) {
      const bytes = textureUploadBytes(gl, args, false);
      if (bytes > 0) {
        counters.textureUploadBytes += bytes;
        counters.textureUploadCalls++;
      }
    }
    return origTexImage2D(...args);
  };
  (gl as unknown as Record<string, unknown>).texSubImage2D = (...args: unknown[]) => {
    if (counters.active) {
      const bytes = textureUploadBytes(gl, args, true);
      if (bytes > 0) {
        counters.textureUploadBytes += bytes;
        counters.textureUploadCalls++;
      }
    }
    return origTexSubImage2D(...args);
  };
  gl.compileShader = (shader: WebGLShader) => {
    const t0 = performance.now();
    origCompileShader(shader);
    const dt = performance.now() - t0;
    counters.totalShaderCompileCount++;
    counters.totalShaderCompileMs += dt;
    if (counters.active) {
      counters.shaderCompileCount++;
      counters.shaderCompileMs += dt;
    }
  };
  gl.linkProgram = (program: WebGLProgram) => {
    const t0 = performance.now();
    origLinkProgram(program);
    const dt = performance.now() - t0;
    counters.totalProgramLinkCount++;
    counters.totalProgramLinkMs += dt;
    if (counters.active) {
      counters.programLinkCount++;
      counters.programLinkMs += dt;
    }
  };

  glHooks.set(gl, { counters });
  return counters;
}

function bytesPerThreeTexture(texture: THREE.Texture): number {
  if (texture.type === THREE.UnsignedInt101111Type) return 4;
  if (texture.format === THREE.DepthFormat) {
    if (texture.type === THREE.UnsignedShortType) return 2;
    return 4;
  }
  if (texture.format === THREE.DepthStencilFormat) return 4;

  let channels = 4;
  if (texture.format === THREE.RedFormat || texture.format === THREE.RedIntegerFormat || texture.format === THREE.AlphaFormat) channels = 1;
  else if (texture.format === THREE.RGFormat || texture.format === THREE.RGIntegerFormat) channels = 2;
  else if (texture.format === THREE.RGBFormat || texture.format === THREE.RGBIntegerFormat) channels = 3;

  switch (texture.type) {
    case THREE.UnsignedByteType:
    case THREE.ByteType:
      return channels;
    case THREE.ShortType:
    case THREE.UnsignedShortType:
    case THREE.HalfFloatType:
      return channels * 2;
    case THREE.IntType:
    case THREE.UnsignedIntType:
    case THREE.FloatType:
      return channels * 4;
    default:
      return channels * 4;
  }
}

function textureBytes(texture: THREE.Texture | null | undefined, seen: Set<THREE.Texture>): number {
  if (!texture || seen.has(texture)) return 0;
  seen.add(texture);
  const img = texture.image as { width?: number; height?: number } | undefined;
  const w = img?.width ?? 0, h = img?.height ?? 0;
  return w * h * bytesPerThreeTexture(texture);
}

function targetBytes(target: THREE.WebGLRenderTarget, seen: Set<THREE.Texture>): number {
  let bytes = 0;
  const w = target.width, h = target.height;
  for (const tex of target.textures) {
    if (seen.has(tex)) continue;
    seen.add(tex);
    bytes += w * h * bytesPerThreeTexture(tex);
  }
  if (target.depthTexture && !seen.has(target.depthTexture)) {
    seen.add(target.depthTexture);
    bytes += w * h * bytesPerThreeTexture(target.depthTexture);
  } else if (target.depthBuffer && !target.depthTexture) {
    bytes += w * h * (target.stencilBuffer ? 4 : 3);
  }
  return bytes;
}

function emptyCpuStages(): Record<CpuStageName, number> {
  return {
    worldMatrix: 0, shadows: 0, collect: 0, volumeSync: 0,
    mirrorSurface: 0, mirrorLights: 0, mirrorResolve: 0, mirrorGlass: 0,
    mainSurface: 0, mainLights: 0, occlusion: 0, emitters: 0,
    lighting: 0, forward: 0, bloom: 0, post: 0,
  };
}

function emptyGpuPassCounts(): Record<GpuPassName, number> {
  return {
    shadows: 0, mirrorSurface: 0, mirrorLights: 0, mirrorResolve: 0, mirrorGlass: 0,
    mainSurface: 0, mainLights: 0, occlusion: 0, emitters: 0,
    lighting: 0, forward: 0, bloom: 0, post: 0,
  };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarizeNumbers(values: number[]): StatsSummary {
  if (!values.length) return { p50: 0, p95: 0, p99: 0, mean: 0, min: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  return {
    p50: +percentile(sorted, 50).toFixed(3),
    p95: +percentile(sorted, 95).toFixed(3),
    p99: +percentile(sorted, 99).toFixed(3),
    mean: +(sum / sorted.length).toFixed(3),
    min: +sorted[0].toFixed(3),
    max: +sorted[sorted.length - 1].toFixed(3),
  };
}

function summarizeStage(values: number[]): PassTimingSummary {
  if (!values.length) return { mean: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  return {
    mean: +(sum / sorted.length).toFixed(3),
    p95: +percentile(sorted, 95).toFixed(3),
    max: +sorted[sorted.length - 1].toFixed(3),
  };
}

const HISTORY_LIMIT = 300;
const MAX_IN_FLIGHT_GPU_FRAMES = 12;

export function createProfiler(memorySources: ProfilerMemorySources, frameSources: ProfilerFrameSources) {
  let gl: WebGL2RenderingContext | null = null;
  let ext: DisjointTimerQueryWebGL2 | null = null;
  let counters: GlCounters | null = null;
  let rendererRef: THREE.WebGLRenderer | null = null;
  let gpuRenderer = 'unknown';
  let gpuVendor = 'unknown';
  let softwareRenderer = false;
  let isAngleMetal = false;
  let manualRecording = false;
  let gpuMode: GpuTimingMode = 'frame';
  let frameSeq = 0;
  let lastRafNow = 0;

  const initCompile: InitCompileTimings = {
    formatsMs: 0, shadowsMs: 0, lightsMs: 0, emittersMs: 0, bloomMs: 0, totalMs: 0,
    shaderCompileCount: 0, programLinkCount: 0,
  };

  const history: FrameSample[] = [];
  let sampler: {
    readonly done: boolean;
    prepare(): void;
    accept(sample: FrameSample): void;
    reject(error: unknown): void;
  } | null = null;
  // Closing the perf panel must not stop an in-flight scripted sample.
  const recording = () => sampler ? !sampler.done : manualRecording;

  interface PendingGpuFrame {
    sample: FrameSample;
    mode: GpuTimingMode;
    queries: { pass: GpuPassName | 'frame'; query: WebGLQuery }[];
  }
  const inFlight: PendingGpuFrame[] = [];
  const freeQueries: WebGLQuery[] = [];
  let currentSample: FrameSample | null = null;
  let currentQueries: { pass: GpuPassName | 'frame'; query: WebGLQuery }[] | null = null;
  let frameGpuQuery: WebGLQuery | null = null;
  let activeGpuQuery = false;
  let pendingOuter: { frameIntervalMs: number; advanceMs: number; cameraMs: number } | null = null;

  function acquireQuery(): WebGLQuery | null {
    if (!gl || !ext) return null;
    return freeQueries.pop() ?? gl.createQuery();
  }

  function recycleQueries(queries: { query: WebGLQuery }[]) {
    for (const q of queries) freeQueries.push(q.query);
  }

  function pollGpu() {
    if (!gl || !ext || !inFlight.length) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    if (disjoint) {
      while (inFlight.length) recycleQueries(inFlight.shift()!.queries);
      return;
    }
    while (inFlight.length) {
      const head = inFlight[0];
      const last = head.queries[head.queries.length - 1];
      if (!last) {
        head.sample.gpuTotalMs = 0;
        inFlight.shift();
        continue;
      }
      const available = gl.getQueryParameter(last.query, gl.QUERY_RESULT_AVAILABLE);
      if (!available) break;
      let totalNs = 0;
      for (const { pass, query } of head.queries) {
        const ns = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) || 0;
        totalNs += ns;
        if (pass !== 'frame') {
          head.sample.gpuPassesMs[pass] = +((head.sample.gpuPassesMs[pass] ?? 0) + ns / 1e6).toFixed(4);
        }
      }
      head.sample.gpuTotalMs = +(totalNs / 1e6).toFixed(4);
      recycleQueries(head.queries);
      inFlight.shift();
    }
    // Cap backlog if the driver stalls or stops resolving queries.
    while (inFlight.length > MAX_IN_FLIGHT_GPU_FRAMES) recycleQueries(inFlight.shift()!.queries);
  }

  function computeRenderTargetMemory(): RenderTargetMemoryBreakdown {
    const seen = new Set<THREE.Texture>();
    const gBuffer = targetBytes(memorySources.gBuffer, seen);
    const lights = targetBytes(memorySources.lights, seen)
      + memorySources.lightsData.reduce((acc, t) => acc + textureBytes(t, seen), 0);
    const tileData = memorySources.tileData.reduce((sum, t) => sum + textureBytes(t, seen), 0);
    const occlusion = targetBytes(memorySources.occlusion, seen);
    const lighting = targetBytes(memorySources.lighting, seen);
    const reflection = targetBytes(memorySources.reflection, seen);
    const bloom = memorySources.bloom.reduce((acc, t) => acc + targetBytes(t, seen), 0);
    const shadows = memorySources.shadows().reduce((acc, t) => acc + targetBytes(t, seen), 0);
    const volume = memorySources.volume().reduce((acc, t) => acc + textureBytes(t, seen), 0);
    const shore = textureBytes(memorySources.shore, seen);
    const totalBytes = gBuffer + lights + tileData + occlusion + lighting + reflection + bloom + shadows + volume + shore;
    return { gBuffer, lights, tileData, occlusion, lighting, reflection, bloom, shadows, volume, shore, totalBytes };
  }

  function buildSummary(samples: FrameSample[]): PerfSampleSummary {
    const frameIntervalMs = summarizeNumbers(samples.map((s) => s.frameIntervalMs).filter((v) => v > 0));
    const advanceMs = summarizeNumbers(samples.map((s) => s.advanceMs));
    const cameraMs = summarizeNumbers(samples.map((s) => s.cameraMs));
    const cpuSubmitMs = summarizeNumbers(samples.map((s) => s.cpuSubmitMs));
    const gpuResolved = samples.filter((s) => s.gpuTotalMs !== null);
    const gpuTotalMs = gpuResolved.length ? summarizeNumbers(gpuResolved.map((s) => s.gpuTotalMs!)) : null;

    const cpuStagesMs = {} as Record<CpuStageName, PassTimingSummary>;
    for (const stage of CPU_STAGES) cpuStagesMs[stage] = summarizeStage(samples.map((s) => s.cpuStagesMs[stage]));

    const gpuPassesMs: Partial<Record<GpuPassName, PassTimingSummary>> = {};
    if (gpuResolved.length) {
      for (const pass of GPU_PASSES) {
        const vals = gpuResolved.map((s) => s.gpuPassesMs[pass] ?? 0);
        if (vals.some((v) => v > 0)) gpuPassesMs[pass] = summarizeStage(vals);
      }
    }

    const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    const maxOf = (arr: number[]) => (arr.length ? Math.max(...arr) : 0);
    const sumOf = (arr: number[]) => arr.reduce((a, b) => a + b, 0);

    const byPassCalls = emptyGpuPassCounts();
    const byPassTris = emptyGpuPassCounts();
    for (const pass of GPU_PASSES) {
      byPassCalls[pass] = +avg(samples.map((s) => s.passDrawCalls[pass])).toFixed(2);
      byPassTris[pass] = Math.round(avg(samples.map((s) => s.passTriangles[pass])));
    }
    const groups = {
      main: +(byPassCalls.mainSurface + byPassCalls.mainLights + byPassCalls.lighting).toFixed(2),
      mirror: +(byPassCalls.mirrorSurface + byPassCalls.mirrorLights + byPassCalls.mirrorResolve + byPassCalls.mirrorGlass).toFixed(2),
      forward: +byPassCalls.forward.toFixed(2),
      shadows: +byPassCalls.shadows.toFixed(2),
      post: +(byPassCalls.bloom + byPassCalls.post).toFixed(2),
      other: +(byPassCalls.occlusion + byPassCalls.emitters).toFixed(2),
    };

    const shadowFrames = samples.map((s) => s.shadows).filter((s): s is ShadowFrameSnapshot => s !== null);
    const volumeFrames = samples.map((s) => s.volume).filter((s): s is VolumeFrameSnapshot => s !== null);
    const memBreakdown = computeRenderTargetMemory();
    const perfMem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;

    return {
      frameCount: samples.length,
      gpuResolvedFrames: gpuResolved.length,
      gpuTimingMode: gpuMode,
      timerQuerySupported: !!ext,
      frameIntervalMs,
      fps: {
        p50: frameIntervalMs.p50 > 0 ? +(1000 / frameIntervalMs.p50).toFixed(1) : 0,
        mean: frameIntervalMs.mean > 0 ? +(1000 / frameIntervalMs.mean).toFixed(1) : 0,
        min: frameIntervalMs.max > 0 ? +(1000 / frameIntervalMs.max).toFixed(1) : 0,
      },
      advanceMs,
      cameraMs,
      cpuSubmitMs,
      gpuTotalMs,
      cpuStagesMs,
      gpuPassesMs,
      drawCalls: {
        mean: +avg(samples.map((s) => s.drawCalls)).toFixed(2),
        max: maxOf(samples.map((s) => s.drawCalls)),
        byPass: byPassCalls,
        groups,
      },
      triangles: {
        mean: Math.round(avg(samples.map((s) => s.triangles))),
        max: maxOf(samples.map((s) => s.triangles)),
        byPass: byPassTris,
      },
      uploads: {
        bufferBytesMean: Math.round(avg(samples.map((s) => s.bufferUploadBytes))),
        bufferBytesMax: maxOf(samples.map((s) => s.bufferUploadBytes)),
        bufferBytesTotal: sumOf(samples.map((s) => s.bufferUploadBytes)),
        bufferCallsMean: +avg(samples.map((s) => s.bufferUploadCalls)).toFixed(2),
        textureBytesMean: Math.round(avg(samples.map((s) => s.textureUploadBytes))),
        textureBytesMax: maxOf(samples.map((s) => s.textureUploadBytes)),
        textureBytesTotal: sumOf(samples.map((s) => s.textureUploadBytes)),
        textureCallsMean: +avg(samples.map((s) => s.textureUploadCalls)).toFixed(2),
      },
      shaders: {
        compileCount: sumOf(samples.map((s) => s.shaderCompileCount)),
        compileMs: +sumOf(samples.map((s) => s.shaderCompileMs)).toFixed(3),
        linkCount: sumOf(samples.map((s) => s.programLinkCount)),
        linkMs: +sumOf(samples.map((s) => s.programLinkMs)).toFixed(3),
      },
      lightsCount: {
        mean: +avg(samples.map((s) => s.lightsCount)).toFixed(1),
        max: maxOf(samples.map((s) => s.lightsCount)),
      },
      emittersCount: {
        mean: +avg(samples.map((s) => s.emittersCount)).toFixed(1),
        max: maxOf(samples.map((s) => s.emittersCount)),
      },
      shadows: shadowFrames.length ? {
        fullFrames: shadowFrames.filter((s) => s.full > 0).length,
        fullMapFrames: shadowFrames.filter((s) => s.fullMaps > 0).length,
        dirtyPixelsMean: Math.round(avg(shadowFrames.map((s) => s.pixels))),
        dirtyPixelsMax: maxOf(shadowFrames.map((s) => s.pixels)),
        staticDrawsMean: +avg(shadowFrames.map((s) => s.staticDraws)).toFixed(2),
        movingDrawsMean: +avg(shadowFrames.map((s) => s.movingDraws)).toFixed(2),
        restoredTilesMean: +avg(shadowFrames.map((s) => s.restoredTiles)).toFixed(2),
        savedTilesMean: +avg(shadowFrames.map((s) => s.savedTiles)).toFixed(2),
        repairedTilesMean: +avg(shadowFrames.map((s) => s.repairedTiles)).toFixed(2),
        overflowTilesMax: maxOf(shadowFrames.map((s) => s.overflowTiles)),
      } : null,
      volume: volumeFrames.length ? {
        surfacesTotal: sumOf(volumeFrames.map((v) => v.surfaces)),
        reusedTotal: sumOf(volumeFrames.map((v) => v.reused)),
        updatedPagesTotal: sumOf(volumeFrames.map((v) => v.updated)),
        occupiedPagesMax: maxOf(volumeFrames.map((v) => v.occupied)),
        capacityPagesMax: maxOf(volumeFrames.map((v) => v.capacity)),
        pendingMax: maxOf(volumeFrames.map((v) => v.pending)),
      } : null,
      memory: {
        renderTargetBytes: memBreakdown.totalBytes,
        renderTargetBreakdown: memBreakdown,
        geometries: rendererRef?.info.memory.geometries ?? 0,
        textures: rendererRef?.info.memory.textures ?? 0,
        programs: rendererRef?.info.programs?.length ?? 0,
        jsHeapUsedBytes: perfMem?.usedJSHeapSize ?? null,
      },
    };
  }

  return {
    get recording() { return recording(); },
    get initCompile() { return { ...initCompile }; },
    init(renderer: THREE.WebGLRenderer) {
      rendererRef = renderer;
      const context = renderer.getContext();
      if (context instanceof WebGL2RenderingContext) {
        gl = context;
        ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerQueryWebGL2 | null;
        counters = attachGlHooks(gl);
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        gpuRenderer = String(debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
        gpuVendor = String(debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
        softwareRenderer = /swiftshader|llvmpipe|software|basic render/i.test(gpuRenderer);
        isAngleMetal = /angle metal/i.test(gpuRenderer);
      }
    },
    measureInit(step: 'formatsMs' | 'shadowsMs' | 'lightsMs' | 'emittersMs' | 'bloomMs', fn: () => void) {
      const c0 = counters?.totalShaderCompileCount ?? 0;
      const l0 = counters?.totalProgramLinkCount ?? 0;
      const t0 = performance.now();
      fn();
      const dt = +(performance.now() - t0).toFixed(3);
      initCompile[step] = dt;
      initCompile.totalMs = +(initCompile.formatsMs + initCompile.shadowsMs + initCompile.lightsMs + initCompile.emittersMs + initCompile.bloomMs).toFixed(3);
      if (counters) {
        initCompile.shaderCompileCount += counters.totalShaderCompileCount - c0;
        initCompile.programLinkCount += counters.totalProgramLinkCount - l0;
      }
    },
    prepareOuterFrame() {
      sampler?.prepare();
    },
    recordOuterFrame(now: number, advanceMs: number, cameraMs: number) {
      const interval = lastRafNow ? now - lastRafNow : 0;
      lastRafNow = now;
      pendingOuter = { frameIntervalMs: interval, advanceMs, cameraMs };
    },
    beginFrame(renderer: THREE.WebGLRenderer) {
      pollGpu();
      // Manual redraws (e.g. setView) have no new animation interval and must
      // not consume a step of a scripted sample.
      const outer = pendingOuter;
      pendingOuter = null;
      if (!recording() || (sampler && !outer)) return null;
      const prevAutoReset = renderer.info.autoReset;
      renderer.info.autoReset = false;
      renderer.info.reset();
      if (counters) {
        counters.active = true;
        counters.bufferUploadBytes = counters.bufferUploadCalls = 0;
        counters.textureUploadBytes = counters.textureUploadCalls = 0;
        counters.shaderCompileCount = counters.shaderCompileMs = 0;
        counters.programLinkCount = counters.programLinkMs = 0;
      }
      currentSample = {
        index: ++frameSeq,
        timestampMs: performance.now(),
        frameIntervalMs: outer?.frameIntervalMs ?? 0,
        advanceMs: outer?.advanceMs ?? 0,
        cameraMs: outer?.cameraMs ?? 0,
        cpuSubmitMs: 0,
        gpuTotalMs: null,
        cpuStagesMs: emptyCpuStages(),
        gpuPassesMs: {},
        drawCalls: 0,
        triangles: 0,
        passDrawCalls: emptyGpuPassCounts(),
        passTriangles: emptyGpuPassCounts(),
        bufferUploadBytes: 0,
        bufferUploadCalls: 0,
        textureUploadBytes: 0,
        textureUploadCalls: 0,
        shaderCompileCount: 0,
        shaderCompileMs: 0,
        programLinkCount: 0,
        programLinkMs: 0,
        lightsCount: 0,
        emittersCount: 0,
        shadows: null,
        volume: null,
      };
      currentQueries = ext && gpuMode !== 'off' ? [] : null;
      frameGpuQuery = null;
      if (currentQueries && gpuMode === 'frame' && gl && ext && !activeGpuQuery) {
        const q = acquireQuery();
        if (q) {
          gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
          frameGpuQuery = q;
          activeGpuQuery = true;
        }
      }
      return { prevAutoReset, startMs: performance.now() };
    },
    endFrame(renderer: THREE.WebGLRenderer, token: { prevAutoReset: boolean; startMs: number } | null) {
      if (!token || !currentSample) return;
      if (frameGpuQuery && gl && ext && activeGpuQuery) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        activeGpuQuery = false;
        currentQueries!.push({ pass: 'frame', query: frameGpuQuery });
        frameGpuQuery = null;
      }
      const sample = currentSample;
      sample.cpuSubmitMs = performance.now() - token.startMs;
      sample.drawCalls = renderer.info.render.calls;
      sample.triangles = renderer.info.render.triangles;
      if (counters) {
        sample.bufferUploadBytes = counters.bufferUploadBytes;
        sample.bufferUploadCalls = counters.bufferUploadCalls;
        sample.textureUploadBytes = counters.textureUploadBytes;
        sample.textureUploadCalls = counters.textureUploadCalls;
        sample.shaderCompileCount = counters.shaderCompileCount;
        sample.shaderCompileMs = counters.shaderCompileMs;
        sample.programLinkCount = counters.programLinkCount;
        sample.programLinkMs = counters.programLinkMs;
        counters.active = false;
      }
      sample.lightsCount = frameSources.lightsCount();
      sample.emittersCount = frameSources.emittersCount();
      const sStats = frameSources.shadowStats();
      sample.shadows = sStats ? { ...sStats } : null;
      const vStats = frameSources.volumeStats();
      sample.volume = vStats ? { ...vStats } : null;

      if (currentQueries && currentQueries.length) {
        inFlight.push({ sample, mode: gpuMode, queries: currentQueries });
      }
      currentSample = null;
      currentQueries = null;
      renderer.info.autoReset = token.prevAutoReset;

      history.push(sample);
      if (history.length > HISTORY_LIMIT) history.shift();
      sampler?.accept(sample);
    },
    cpuStage<T>(stage: CpuStageName, fn: () => T): T {
      if (!currentSample) return fn();
      const t0 = performance.now();
      try {
        return fn();
      } finally {
        currentSample.cpuStagesMs[stage] += performance.now() - t0;
      }
    },
    gpuPass<T>(pass: GpuPassName, renderer: THREE.WebGLRenderer, fn: () => T): T {
      if (!currentSample) return fn();
      const calls0 = renderer.info.render.calls;
      const tris0 = renderer.info.render.triangles;
      const t0 = performance.now();
      const query = currentQueries && gpuMode === 'passes' && !activeGpuQuery ? acquireQuery() : null;
      if (query && gl && ext) {
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        activeGpuQuery = true;
      }
      try {
        return fn();
      } finally {
        if (query && gl && ext && activeGpuQuery) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          activeGpuQuery = false;
          currentQueries!.push({ pass, query });
        }
        currentSample.cpuStagesMs[pass] += performance.now() - t0;
        currentSample.passDrawCalls[pass] += renderer.info.render.calls - calls0;
        currentSample.passTriangles[pass] += renderer.info.render.triangles - tris0;
      }
    },
    start() {
      manualRecording = true;
    },
    stop() {
      manualRecording = false;
    },
    reset() {
      history.length = 0;
      lastRafNow = 0;
    },
    info() {
      const mem = computeRenderTargetMemory();
      const drawingBuffer = rendererRef ? rendererRef.getDrawingBufferSize(new THREE.Vector2()) : new THREE.Vector2();
      return {
        gpuRenderer,
        gpuVendor,
        softwareRenderer,
        isAngleMetal,
        timerQuerySupported: !!ext,
        viewport: { width: drawingBuffer.x, height: drawingBuffer.y },
        initCompile: { ...initCompile },
        cumulativeShaders: counters ? {
          compileCount: counters.totalShaderCompileCount,
          compileMs: +counters.totalShaderCompileMs.toFixed(3),
          linkCount: counters.totalProgramLinkCount,
          linkMs: +counters.totalProgramLinkMs.toFixed(3),
        } : null,
        renderTargetMemory: mem,
      };
    },
    snapshot() {
      pollGpu();
      const recent = history.slice(-120);
      const latest = recent[recent.length - 1] ?? null;
      return {
        recording: recording(),
        latest,
        recentSummary: recent.length ? buildSummary(recent) : null,
        series: recent.map((s) => ({ frameMs: s.frameIntervalMs, cpuMs: s.cpuSubmitMs, gpuMs: s.gpuTotalMs })),
      };
    },
    async sample(opts: { frames?: number; warmup?: number; gpuMode?: GpuTimingMode; onFrame?: (frameIndex: number) => void } = {}) {
      const warmup = Math.max(0, Math.round(opts.warmup ?? 20));
      const targetFrames = Math.max(1, Math.round(opts.frames ?? 60));
      if (!Number.isSafeInteger(warmup) || !Number.isSafeInteger(targetFrames)) throw new Error('Invalid performance sample length');
      if (sampler) throw new Error('A performance sample is already in progress');
      const prevGpuMode = gpuMode;
      gpuMode = opts.gpuMode ?? 'frame';
      lastRafNow = 0;

      const collected: FrameSample[] = [];
      let frameIndex = -warmup;
      try {
        await new Promise<void>((resolve, reject) => {
          sampler = {
            get done() { return frameIndex >= targetFrames; },
            prepare() {
              if (frameIndex < 0 || this.done) return;
              try { opts.onFrame?.(frameIndex); } catch (error) { reject(error); }
            },
            accept(sample) {
              if (frameIndex++ >= 0) collected.push(sample);
              if (this.done) resolve();
            },
            reject,
          };
        });

        // Let async GPU timer queries finish on subsequent rAF ticks without stalling mid-window.
        if (ext && gpuMode !== 'off') {
          for (let i = 0; i < 16 && collected.some((s) => s.gpuTotalMs === null); i++) {
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            pollGpu();
          }
        }
        // A first-use stall can disappear even at P99. Keep the matching
        // counters so the CLI can attribute it to the right scripted pose.
        const peak = collected.reduce((a, b) => b.cpuSubmitMs > a.cpuSubmitMs ? b : a);
        return {
          ...buildSummary(collected),
          peakCpuFrame: { ...peak, sampleIndex: collected.indexOf(peak) },
        };
      } finally {
        sampler = null;
        gpuMode = prevGpuMode;
      }
    },
    release() {
      sampler?.reject(new Error('Renderer released during a performance sample'));
      if (gl) {
        while (inFlight.length) {
          for (const { query } of inFlight.shift()!.queries) gl.deleteQuery(query);
        }
        while (freeQueries.length) gl.deleteQuery(freeQueries.pop()!);
      }
      currentSample = null;
      currentQueries = null;
      activeGpuQuery = false;
      gl = null;
      ext = null;
      counters = null;
    },
  };
}

export type Profiler = ReturnType<typeof createProfiler>;
