#!/usr/bin/env node
// Reproducible WebGL/CPU performance benchmark CLI via headless Chrome + `window.__aw.perf`.
// Usage:
//   npm run perf -- --profile quick
//   npm run perf -- --profile full
//   npm run perf -- --tile=hong-kong --hours=12,18,0
//   npm run perf -- --vs=main
//   npm run perf -- --sweep=reflection,bloom,indirect,localOcclusion
//   npm run perf -- --serve --profile quick

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEMO_LOTS } from '../src/client/seed.ts';
import { maxLevel, TILES } from '../src/shared/data.ts';
import { PROFILES, SCENARIOS, SWEEPABLE_TOGGLES } from './perf-scenarios.mjs';
import { matchesTile, slug } from './tile-slug.mjs';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = '1';
      }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const die = (msg) => { console.error(msg); process.exit(1); };

if (args.help) {
  console.log(`Usage: npm run perf -- [options]

Target:
  --url=http://localhost:5173   Dev server URL (without --url/--serve, probes 5173-5176)
  --serve                       Spawn a throwaway \`vite --port 0\` for this checkout
  --size=1600x900               Viewport size (default: 1600x900)
  --dpr=1                       Device pixel ratio (default: 1)
  --vsync                       Keep Chrome vsync (default runs uncapped so fast GPUs show real frame time)
  --gpu=0|1                     Enable GPU timer queries (default: 1, use 0 to isolate CPU cost)
  --gpu-passes=0|1              Collect per-pass GPU timer probe (default: 1)
  --draw-batch=32               Also time N frozen draws through GPU completion (default: off)
  --batch-hz=60                 Sample animation poses in the batch at this rate (default: 0, one pose)
  --q=key=val                   Extra URL query string appended to page boot URL

Workload (pick one or combine):
  --profile=quick|full          Standard scenario profile (default: quick)
  --scenarios=a,b,c             Specific named scenarios (${Object.keys(SCENARIOS).join(', ')})
  --tile=name|idx               Ad-hoc tile benchmark (or --tiles=a,b)
  --hours=12,18,0               Hours for --tile mode (default: 12,18,0)
  --lv=3                        Building level for --tile mode (default: tile's maximum)
  --frozen                      Pause animation clock in --tile mode
  --frames=60                   Sampled frames per scenario (default: 60)
  --warmup=20                   Warmup frames before sampling (default: 20)
  --repeats=1                   Repeat each scenario N times to gauge run-to-run noise

Analysis:
  --vs[=git-ref]                Compare working tree against a git ref (default: HEAD when bare)
  --baseline-first              Run the --vs ref first to check for order effects
  --cmp=path/to/perf.json       Compare working tree against a saved JSON report
  --sweep=f1,f2,...             Ablate features one-by-one (${SWEEPABLE_TOGGLES.join(',')})

Output:
  --out=/tmp/aw-perf            Output directory or base path (writes perf.json & perf.md)`);
  process.exit(0);
}

const num = (v, fallback) => {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) die(`Expected a finite number, got "${v}"`);
  return n;
};

const tileIx = (v, what = '--tile') => {
  if (typeof v === 'number' || /^\d+$/.test(String(v).trim())) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= TILES.length) die(`${what}: tile index ${n} out of range 0-${TILES.length - 1}`);
    return n;
  }
  const s = slug(v);
  const hits = TILES.filter((t) => matchesTile(t, s)).map((t) => t.i);
  if (!hits.length) die(`${what}: no tile named or of kind "${v}"`);
  if (hits.length > 1) die(`${what}: "${v}" matches several tiles (${hits.join(', ')}); pass an index instead`);
  return hits[0];
};

const [width, height] = (args.size ?? '1600x900').split('x').map(Number);
if (!width || !height) die(`--size must be WxH, got "${args.size}"`);
const dpr = num(args.dpr, 1);
const defaultFrames = Math.max(10, Math.round(num(args.frames, 60)));
const defaultWarmup = Math.max(0, Math.round(num(args.warmup, 20)));
const repeats = Math.max(1, Math.round(num(args.repeats, 1)));
const vsync = args.vsync === '1' || args.vsync === 'true' || args.uncapped === '0' || args.uncapped === 'false';
const uncapped = !vsync;
const gpuTiming = args.gpu !== '0' && args.gpu !== 'false';
const gpuPassesProbe = gpuTiming && args['gpu-passes'] !== '0' && args['gpu-passes'] !== 'false';
const baselineFirst = args['baseline-first'] === '1' || args['baseline-first'] === 'true';
const batchFrames = num(args['draw-batch'], 0);
if (!Number.isSafeInteger(batchFrames) || batchFrames < 0) die('--draw-batch must be a nonnegative integer');
const batchHz = num(args['batch-hz'], 0);
if (batchHz < 0 || (batchHz && !batchFrames)) die('--batch-hz requires --draw-batch and a nonnegative rate');
const query = args.q ? `&${args.q.replace(/^[?&]/, '')}` : '';

const sweepList = args.sweep
  ? args.sweep.split(',').map((s) => s.trim()).filter(Boolean)
  : null;
if (sweepList) {
  for (const flag of sweepList) {
    if (!SWEEPABLE_TOGGLES.includes(flag)) {
      die(`--sweep: unknown toggle "${flag}". Valid: ${SWEEPABLE_TOGGLES.join(', ')}`);
    }
  }
}

const vs = args.vs === undefined ? null : (args.vs === '1' ? 'HEAD' : args.vs);
const cmpFile = args.cmp ?? null;
if (vs && cmpFile) die('--vs and --cmp are mutually exclusive');
if (cmpFile && !fs.existsSync(cmpFile)) die(`--cmp: file not found: ${cmpFile}`);

// ---- Build scenario plan ----
function resolvePlan() {
  const tileArg = args.tiles ?? args.tile;
  if (tileArg) {
    const tiles = tileArg.split(',').map((s) => s.trim()).filter(Boolean);
    const hours = (args.hours ?? '12,18,0').split(',').map((s) => Number(s.trim())).filter(Number.isFinite);
    const frozen = args.frozen === '1' || args.frozen === 'true';
    const plan = [];
    for (const tok of tiles) {
      const idx = tileIx(tok, '--tile');
      const id = TILES[idx].id;
      const lv = num(args.lv, maxLevel(TILES[idx]));
      for (const hour of hours) {
        plan.push({
          id: `${id}-lv${lv}-h${hour}${frozen ? '-frozen' : ''}`,
          label: `${id} Lv${lv} h=${hour}${frozen ? ' (frozen)' : ' (live)'}`,
          focusArea: 'ad-hoc tile',
          tileIndex: idx,
          tileName: id,
          lv,
          hour,
          focus: true,
          frozen,
          frames: defaultFrames,
          warmup: defaultWarmup,
        });
      }
    }
    return plan;
  }

  let names;
  if (args.scenarios) {
    names = args.scenarios.split(',').map((s) => s.trim()).filter(Boolean);
  } else if (args.profile) {
    names = PROFILES[args.profile];
    if (!names) die(`--profile: unknown profile "${args.profile}". Valid: ${Object.keys(PROFILES).join(', ')}`);
  } else if (sweepList) {
    names = ['hk-night-live'];
  } else {
    names = PROFILES.quick;
  }

  return names.map((id) => {
    const spec = SCENARIOS[id];
    if (!spec) die(`Unknown scenario "${id}". Valid: ${Object.keys(SCENARIOS).join(', ')}`);
    return {
      id,
      ...spec,
      tileIndex: spec.tile !== undefined ? tileIx(spec.tile, `scenario.${id}`) : undefined,
      tileName: spec.tile,
      frames: args.frames !== undefined ? defaultFrames : (spec.frames ?? defaultFrames),
      warmup: args.warmup !== undefined ? defaultWarmup : (spec.warmup ?? defaultWarmup),
    };
  });
}

const plan = resolvePlan();
if (batchFrames && !plan.some((s) => s.frozen)) die('--draw-batch needs a frozen scenario, e.g. --tile=hong-kong --frozen');

// ---- Output paths ----
const outArg = args.out ?? '/tmp/aw-perf';
const outJson = outArg.endsWith('.json') ? outArg : path.join(outArg, 'perf.json');
const outMd = outArg.endsWith('.json') ? outArg.replace(/\.json$/, '.md') : path.join(outArg, 'perf.md');
const outDir = path.dirname(outJson);

// ---- Processes & cleanup ----
const repo = path.resolve(import.meta.dirname, '..');
const REPO = fs.realpathSync(repo);
const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
const vsSha = vs ? (git('rev-parse', '--verify', `${vs}^{commit}`) ?? die(`--vs: no commit "${vs}"`)) : null;

const procs = new Set();
const tmps = [];
const track = (p) => (procs.add(p), p);
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmps.push(d); return d; };
const stop = async (p) => {
  if (p.exitCode === null) {
    p.kill('SIGTERM');
    await new Promise((r) => { p.once('exit', r); setTimeout(r, 1500).unref(); });
  }
  procs.delete(p);
};
process.once('SIGINT', () => { for (const p of procs) p.kill('SIGKILL'); process.exit(130); });
process.on('exit', () => {
  for (const p of procs) p.kill('SIGTERM');
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const chromeBin = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const servers = new Map();
const fail = (msg, phase, server) => { throw Object.assign(new Error(msg), { phase, server }); };

async function serverId(u) {
  try {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetch(`${u}/__aw-id`, { signal: ctrl.signal });
      return res.ok ? await res.json() : null;
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

async function startVite(cwd) {
  const proc = track(spawn('npx', ['vite', '--port', '0'], { cwd, stdio: ['ignore', 'pipe', 'inherit'] }));
  const url = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`vite printed no Local URL within 30s:\n${buf}`)), 30_000);
    proc.stdout.on('data', (c) => {
      buf += c;
      const m = buf.match(/Local:\s+(https?:\/\/\S+)/) ?? buf.match(/(https?:\/\/(?:localhost|127\.0\.0\.1):\d+)/);
      if (m) { clearTimeout(timer); resolve(m[1].replace(/\/$/, '')); }
    });
    proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`vite exited early (${code}):\n${buf}`)); });
    proc.once('error', (e) => { clearTimeout(timer); reject(new Error(`vite could not start: ${e.message}`)); });
  });
  const id = await serverId(url);
  if (id && id.root !== fs.realpathSync(cwd)) fail(`spawned vite at ${url} reports root ${id.root}, not ${fs.realpathSync(cwd)}`, 'server', { url, saw: id });
  return [url, proc, id];
}

async function workingTreeUrl() {
  const found = (url, id, via) => (servers.set(url, { url, id, via }), servers.get(url));
  if (args.serve !== undefined) {
    const [url, , id] = await startVite(repo);
    if (!id) fail(`--serve: spawned vite at ${url} has no /__aw-id`, 'server', { url });
    console.log(`--serve: spawned vite at ${url} (${id.root}, pid ${id.pid})`);
    return found(url, id, 'serve');
  }
  const given = args.url?.replace(/\/$/, '');
  if (given) {
    const id = await serverId(given);
    if (!id) fail(`--url: ${given} has no /__aw-id. Restart the dev server or pass --serve.`, 'server', { requested: given, want: REPO });
    if (id.root !== REPO) fail(`--url: ${given} serves ${id.root}, expected ${REPO}.`, 'server', { requested: given, want: REPO, saw: id });
    console.log(`dev server at ${given} serves ${id.root} (pid ${id.pid})`);
    return found(given, id, 'url');
  }
  const others = [];
  for (const p of [5173, 5174, 5175, 5176]) {
    const u = `http://localhost:${p}`, id = await serverId(u);
    if (id) {
      if (id.root === REPO) { console.log(`dev server found at ${u} (${id.root}, pid ${id.pid})`); return found(u, id, 'probe'); }
      others.push(`${u} serves ${id.root}`);
    }
  }
  fail(`No dev server for ${REPO} on localhost:5173-5176.${others.length ? `\n  - ${others.join('\n  - ')}` : ''}\nPass --url=... or --serve.`, 'server', { want: REPO });
}

function waitWsEndpoint(proc) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools:\n${stderr}`)), 10_000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}):\n${stderr}`)); });
    proc.once('error', (e) => { clearTimeout(timer); reject(new Error(`Chrome could not start: ${e.message}`)); });
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    const gone = (e) => { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); };
    ws.addEventListener('close', () => gone(new Error('DevTools socket closed')));
    ws.addEventListener('error', () => gone(new Error('DevTools socket errored')));
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
      } else {
        for (const fn of this.events) fn(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

// Fallback sampler used only when --vs targets an older commit that predates `window.__aw.perf`.
const LEGACY_SAMPLER_FN = `async function legacySample(opts) {
  const a = window.__aw;
  const renderer = a.refs?.renderer;
  const gl = renderer?.getContext?.();
  const warmup = opts.warmup ?? 20, frames = opts.frames ?? 60;
  const intervals = [], calls = [], tris = [];
  let last = 0;
  for (let i = 0; i < warmup + frames; i++) {
    const now = await new Promise((r) => requestAnimationFrame(r));
    if (i >= warmup) {
      const idx = i - warmup;
      opts.onFrame?.(idx);
      if (last) intervals.push(now - last);
      calls.push(renderer?.info?.render?.calls ?? 0);
      tris.push(renderer?.info?.render?.triangles ?? 0);
    }
    last = now;
  }
  const stat = (arr) => {
    if (!arr.length) return { p50: 0, p95: 0, p99: 0, mean: 0, min: 0, max: 0 };
    const s = [...arr].sort((x, y) => x - y);
    const pct = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
    const mean = s.reduce((x, y) => x + y, 0) / s.length;
    return { p50: +pct(50).toFixed(3), p95: +pct(95).toFixed(3), p99: +pct(99).toFixed(3), mean: +mean.toFixed(3), min: +s[0].toFixed(3), max: +s[s.length - 1].toFixed(3) };
  };
  const fi = stat(intervals);
  const avg = (x) => (x.length ? x.reduce((u, v) => u + v, 0) / x.length : 0);
  const debugInfo = gl?.getExtension?.('WEBGL_debug_renderer_info');
  return {
    legacyFallback: true,
    frameCount: frames,
    gpuResolvedFrames: 0,
    timerQuerySupported: false,
    frameIntervalMs: fi,
    fps: { p50: fi.p50 ? +(1000 / fi.p50).toFixed(1) : 0, mean: fi.mean ? +(1000 / fi.mean).toFixed(1) : 0, min: fi.max ? +(1000 / fi.max).toFixed(1) : 0 },
    advanceMs: stat([]),
    cameraMs: stat([]),
    cpuSubmitMs: stat([]),
    gpuTotalMs: null,
    cpuStagesMs: {},
    gpuPassesMs: {},
    drawCalls: { mean: +avg(calls).toFixed(2), max: calls.length ? Math.max(...calls) : 0, byPass: {}, groups: { main: 0, mirror: 0, forward: 0, shadows: 0, post: 0, other: 0 } },
    triangles: { mean: Math.round(avg(tris)), max: tris.length ? Math.max(...tris) : 0, byPass: {} },
    uploads: { bufferBytesMean: 0, bufferBytesMax: 0, bufferBytesTotal: 0, bufferCallsMean: 0, textureBytesMean: 0, textureBytesMax: 0, textureBytesTotal: 0, textureCallsMean: 0 },
    shaders: { compileCount: 0, compileMs: 0, linkCount: 0, linkMs: 0 },
    lightsCount: { mean: 0, max: 0 },
    emittersCount: { mean: 0, max: 0 },
    shadows: null,
    volume: null,
    memory: {
      renderTargetBytes: 0,
      renderTargetBreakdown: null,
      geometries: renderer?.info?.memory?.geometries ?? 0,
      textures: renderer?.info?.memory?.textures ?? 0,
      programs: renderer?.info?.programs?.length ?? 0,
      jsHeapUsedBytes: performance.memory?.usedJSHeapSize ?? null,
    },
    gpuRenderer: debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)) : 'unknown',
  };
}`;

// Keep the batch in one task so no automatic frames slip into the queue
// during a fence wait. Amortize one synchronous readback over all draws.
async function drawBatch({ refs: { renderer, loop }, perf }, frames, poseHz, toggles, timeGpu) {
  const gl = renderer?.getContext();
  if (!gl || !loop?.draw || (poseHz && !loop.scrub)) return null;
  if (toggles) perf.setToggles(toggles);
  const pixel = new Uint8Array(4);
  const drain = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  // Absolute time gives both versions the same moving casters regardless
  // of how quickly they submit the preceding draws.
  if (poseHz) loop.scrub(0);
  else loop.draw();
  drain();
  // Cross-check one timer spanning all draws against an independent wall
  // clock. Some drivers report more GPU time than the entire query lifetime.
  const ext = timeGpu && gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const query = ext ? gl.createQuery() : null;
  if (query) gl.getParameter(ext.GPU_DISJOINT_EXT);
  const start = performance.now();
  if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
  for (let i = 1; i <= frames; i++) {
    if (poseHz) loop.scrub(i / poseHz);
    else loop.draw();
  }
  if (query) gl.endQuery(ext.TIME_ELAPSED_EXT);
  drain();
  const elapsedMs = performance.now() - start;
  const error = gl.getError();
  if (error !== gl.NO_ERROR || gl.isContextLost()) throw new Error(`WebGL batch or readback failed (0x${error.toString(16)})`);
  if (poseHz) loop.scrub(0);
  let gpu = null;
  if (query) {
    // WebGL exposes the result only after control returns to the browser.
    for (let i = 0; i < 16; i++) {
      await new Promise(requestAnimationFrame);
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) break;
      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        const elapsedMs = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        gpu = { elapsedMs: +elapsedMs.toFixed(3), windowMs: +(performance.now() - start).toFixed(3) };
        break;
      }
    }
    gl.deleteQuery(query);
  }
  return { msPerDraw: +(elapsedMs / frames).toFixed(3), gpu };
}

function scenarioScriptExpr(scenario) {
  switch (scenario.script) {
    case 'dusk-to-night':
      return `(i) => {
        const t = i / Math.max(1, ${scenario.frames} - 1);
        window.__aw.refs.clock.stop = sc.hour + t * (sc.endHour - sc.hour);
      }`;
    case 'pan-zoom':
      return `(i) => {
        const a = window.__aw, P = a.refs.POS[${scenario.tileIndex ?? 0}];
        const t = i / Math.max(1, ${scenario.frames} - 1);
        const angle = t * Math.PI * 2;
        const zoom = 1.0 + 1.9 * Math.abs(Math.sin(t * Math.PI));
        const x = P.x + Math.cos(angle) * 6;
        const z = P.z + Math.sin(angle) * 6;
        const cam = a.refs.camera, ctrl = a.refs.controls;
        const dx = x - ctrl.target.x, dz = z - ctrl.target.z;
        ctrl.target.x += dx; ctrl.target.z += dz;
        cam.position.x += dx; cam.position.z += dz;
        cam.zoom = zoom; cam.updateProjectionMatrix();
      }`;
    case 'upgrade-lift':
      return `(i) => {
        const a = window.__aw, tile = ${scenario.tileIndex ?? 0};
        const step = (n) => Math.floor(n * sc.frames / 9);
        const setLot = a.perf?.setLot ?? a.setLot;
        if (i === step(1)) setLot(tile, { owner: 0, level: 1 });
        else if (i === step(4)) setLot(tile, { owner: 0, level: 2 });
        else if (i === step(7)) {
          if (a.perf?.selectTile) a.perf.selectTile(tile);
          else a.setView({ tile, select: true });
        }
      }`;
    default:
      return 'undefined';
  }
}

async function runBenchmarkSession(baseUrl, scenarioPlan, { sweep = null, label = 'working tree' } = {}) {
  const profileDir = tmp('aw-perf-chrome-');
  const chromeArgs = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--mute-audio',
    `--window-size=${width},${height}`,
    ...(uncapped ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []),
    'about:blank',
  ];
  const chrome = track(spawn(chromeBin, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] }));
  const errors = [];
  let ws = null;
  try {
    const wsUrl = await waitWsEndpoint(chrome);
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('DevTools socket never opened')), 10_000);
      ws.addEventListener('open', () => { clearTimeout(t); res(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); rej(new Error('DevTools socket failed')); }, { once: true });
    });
    const cdp = new Cdp(ws);
    const { product: chromeVersion } = await cdp.send('Browser.getVersion');
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    cdp.events.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.text ?? 'Uncaught exception');
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        errors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });

    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false }, sessionId);

    const evalJs = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
      return res.result?.value;
    };

    const navStart = Date.now();
    const params = new URLSearchParams(query);
    if (!params.has('hour')) params.set('hour', scenarioPlan[0]?.hour ?? 12);
    if (scenarioPlan[0]?.frozen && !params.has('paused')) params.set('paused', '1');
    await cdp.send('Page.navigate', { url: `${baseUrl}/?dev=1&fresh=1&ui=0&${params}` }, sessionId);
    await evalJs(`(async () => {
      for (let i = 0; i < 400 && !window.__aw; i++) await new Promise((r) => setTimeout(r, 25));
      if (!window.__aw) throw new Error('window.__aw not available (server must run in DEV mode)');
      await window.__aw.ready;
    })()`);
    const wallBootMs = Date.now() - navStart;

    const envInfo = await evalJs(`(() => {
      const a = window.__aw;
      if (a.perf) return { hasPerf: true, scriptedBeforeDraw: !!a.perf.setLot, info: a.perf.info(), boot: a.perf.boot() };
      const gl = a.refs?.renderer?.getContext?.();
      const dbg = gl?.getExtension?.('WEBGL_debug_renderer_info');
      return {
        hasPerf: false,
        info: {
          gpuRenderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown',
          gpuVendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'unknown',
          softwareRenderer: false,
          timerQuerySupported: false,
          viewport: { width: ${width}, height: ${height} },
          initCompile: null,
          renderTargetMemory: null,
        },
        boot: { wallBootMs: ${wallBootMs} },
      };
    })()`);
    envInfo.boot.wallBootMs = wallBootMs;
    envInfo.chromeVersion = chromeVersion;

    if (envInfo.info.softwareRenderer) {
      console.warn(`WARNING [${label}]: software WebGL renderer detected (${envInfo.info.gpuRenderer}); GPU timings will not reflect hardware.`);
    }

    // A frozen overview has no setLot step to finish the demo's opening
    // pop-in. Settle it independently of the model loading speed.
    if (scenarioPlan[0]?.frozen) await evalJs('window.__aw.step(0.6)');
    // Settle initial orbit camera twice just like shot-matrix.mjs.
    await evalJs(`window.__aw.setView({ rotate: false, zoom: 'fit', x: 0, z: 0, lift: 0, az: 0 })`);
    await evalJs(`window.__aw.setView({ rotate: false, zoom: 'fit', x: 0, z: 0, lift: 0, az: 0 })`);

    const scenarioResults = [];
    const sweepResults = [];

    for (const sc of scenarioPlan) {
      let prepared = false;
      const runSample = async (togglesOverride = null, overrideOpts = null) => {
        const expr = `(async () => {
          ${LEGACY_SAMPLER_FN}
          const a = window.__aw;
          const sc = ${JSON.stringify(sc)};
          if (a.perf && ${JSON.stringify(togglesOverride)}) a.perf.setToggles(${JSON.stringify(togglesOverride)});
          if (sc.hudScene) {
            await a.setUi(true);
            if (${!prepared}) await a.scenario(sc.hudScene);
            await a.setView({ tile: sc.tileIndex, focus: sc.focus, hour: sc.hour, rotate: false });
            a.setLoop({ paused: !!sc.frozen, scale: 1 });
          } else {
            await a.setUi(false);
            if (sc.script === 'upgrade-lift') a.perf?.selectTile?.(-1);
            if (${!prepared || sc.script === 'upgrade-lift'} && sc.tileIndex !== undefined && sc.lv !== undefined) {
              await a.setLot(sc.tileIndex, { owner: 0, level: sc.lv });
              await a.step(0.6);
            }
            const view = {
              hour: sc.hour ?? 12,
              rotate: !!sc.rotate,
              ui: false,
              ...(sc.tileIndex !== undefined ? { tile: sc.tileIndex } : { x: 0, z: 0, lift: 0 }),
              ...(sc.focus ? { focus: true } : {}),
              ...(sc.zoom !== undefined ? { zoom: sc.zoom } : {}),
              ...(sc.elev !== undefined ? { elev: sc.elev } : {}),
              ...(sc.az !== undefined ? { az: sc.az } : {}),
            };
            await a.setView(view);
            a.setLoop({ paused: !!sc.frozen, scale: 1 });
            if (sc.frozen) await a.scrub(0);
          }
          const onFrame = ${scenarioScriptExpr(sc)};
          const extra = ${JSON.stringify(overrideOpts ?? {})};
          const opts = { frames: extra.frames ?? sc.frames, warmup: extra.warmup ?? sc.warmup, gpuMode: extra.gpuMode ?? '${gpuTiming ? 'frame' : 'off'}', onFrame };
          const result = a.perf ? await a.perf.sample(opts) : await legacySample(opts);
          // Measure the source scene outside the timed window. Shared attributes
          // count once, regardless of how many meshes or views reference them.
          const arrays = new Set(), positions = new Set();
          a.refs?.scene?.traverse(({ geometry: g }) => {
            if (!g?.attributes.position) return;
            positions.add(g.attributes.position);
            for (const attr of Object.values(g.attributes)) arrays.add(attr.array);
            if (g.index) arrays.add(g.index.array);
          });
          if (arrays.size) {
            result.memory.sceneVertices = [...positions].reduce((sum, attr) => sum + attr.count, 0);
            result.memory.sceneGeometryBytes = [...arrays].reduce((sum, array) => sum + array.byteLength, 0);
          }
          return result;
        })()`;
        const result = await evalJs(expr);
        prepared = true;
        return result;
      };

      const baseToggles = sweep && envInfo.hasPerf ? await evalJs('window.__aw.perf.getToggles()') : null;
      const configs = [{ feature: 'baseline', toggles: baseToggles, runs: [] }];
      if (baseToggles) for (const feature of sweep) {
        if (!baseToggles[feature]) {
          console.warn(`Skipping ${feature}=off (already off or unavailable)`);
          continue;
        }
        configs.push({ feature: `${feature}=off`, toggles: { ...baseToggles, [feature]: false }, runs: [] });
      }
      // Keep the same room and lot between runs. Alternate sweep order so
      // warming caches or drifting clocks don't always favour one variant.
      for (let r = 0; r < repeats; r++) {
        for (const config of r % 2 ? [...configs].reverse() : configs) {
          config.runs.push(await runSample(config.toggles));
        }
      }
      const entries = configs.map(({ feature, runs }) => ({ feature, ...mergeRepeats(runs) }));
      const primary = entries[0];
      // Run a short secondary probe for per-pass GPU breakdown so flushing on ANGLE Metal
      // never perturbs the primary frame/CPU/GPU-total measurements.
      if (gpuPassesProbe && envInfo.hasPerf && envInfo.info.timerQuerySupported && !sc.script) {
        const passProbe = await runSample(baseToggles, { gpuMode: 'passes', frames: Math.min(24, sc.frames), warmup: Math.min(8, sc.warmup) });
        primary.summary.gpuPassesMs = passProbe.gpuPassesMs;
        primary.summary.gpuPassProbeSumMs = passProbe.gpuTotalMs?.mean ?? null;
      }
      scenarioResults.push({
        id: sc.id,
        label: sc.label,
        focusArea: sc.focusArea,
        frozen: !!sc.frozen,
        frames: sc.frames,
        warmup: sc.warmup,
        repeats,
        summary: primary.summary,
        noise: primary.noise,
      });

      const s = primary.summary;
      const gpuStr = s.gpuTotalMs ? `${s.gpuTotalMs.p50.toFixed(2)}ms` : 'n/a';
      console.log(`  [${label}] ${sc.id.padEnd(18)} frame p50=${s.frameIntervalMs.p50.toFixed(2)}ms p95=${s.frameIntervalMs.p95.toFixed(2)}ms | cpu=${s.cpuSubmitMs.p50.toFixed(2)}ms | gpu=${gpuStr} | calls=${Math.round(s.drawCalls.mean)}`);

      if (baseToggles) {
        for (const { feature, summary: res } of entries.slice(1)) {
          const g = res.gpuTotalMs ? `${res.gpuTotalMs.p50.toFixed(2)}ms` : 'n/a';
          console.log(`    sweep ${feature} -> frame p50=${res.frameIntervalMs.p50.toFixed(2)}ms | cpu=${res.cpuSubmitMs.p50.toFixed(2)}ms | gpu=${g} | calls=${Math.round(res.drawCalls.mean)}`);
        }
        sweepResults.push({ scenarioId: sc.id, scenarioLabel: sc.label, entries });
      }
      if (batchFrames && sc.frozen) {
        // Alternate the order to reduce sensitivity to clock and load changes.
        const batches = entries.map((entry, i) => ({ entry, toggles: configs[i].toggles, runs: [] }));
        for (let r = 0; r < repeats; r++) {
          for (const { toggles, runs } of batches) {
            const run = await evalJs(`(${drawBatch})(window.__aw, ${batchFrames}, ${batchHz}, ${JSON.stringify(toggles)}, ${gpuTiming})`);
            if (run) runs.push(run);
          }
          batches.reverse();
        }
        for (const { entry, runs } of batches) {
          if (!runs.length) continue;
          const median = [...runs].sort((x, y) => x.msPerDraw - y.msPerDraw)[Math.floor(runs.length / 2)];
          const { msPerDraw, gpu } = median;
          entry.summary.drawBatch = {
            frames: batchFrames, poseHz: batchHz, msPerDraw, runsMs: runs.map((r) => r.msPerDraw),
            ...(gpuTiming ? { gpu, gpuRuns: runs.map((r) => r.gpu) } : {}),
          };
          console.log(`  [${label}] ${sc.id} ${entry.feature} batch (${batchFrames} draws) ${msPerDraw} ms/draw`);
          const over = overlongQueries(entry.summary.drawBatch);
          if (over) console.warn(`WARNING [${label}] ${sc.id} ${entry.feature} — ${over} GPU batch readings exceeded their entire query window. Use synchronized wall time.`);
        }
      }
      if (baseToggles) await evalJs(`window.__aw.perf.setToggles(${JSON.stringify(baseToggles)})`);
      if (sc.hudScene) await evalJs('window.__aw.leaveRoom(); window.__aw.setUi(false)');
      // A standalone scenario and a profile should start with the same lots.
      if (sc.tileIndex !== undefined && sc.lv !== undefined) {
        const [owner, demoLevel, mortgaged] = DEMO_LOTS[sc.tileIndex] ?? [-1, 0];
        const level = Math.min(demoLevel, maxLevel(TILES[sc.tileIndex]));
        await evalJs(`(async () => {
          const a = window.__aw;
          a.perf?.selectTile?.(-1);
          await a.setLot(${sc.tileIndex}, ${JSON.stringify({ owner, level, mortgaged: !!mortgaged })});
          await a.step(0.6);
        })()`);
      }
    }

    ws.close();
    return { env: envInfo, scenarios: scenarioResults, sweeps: sweepResults, errors };
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    await stop(chrome);
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function mergeRepeats(runs) {
  if (runs.length === 1) return { summary: runs[0], noise: null };
  // Keep all metrics from one run. Prefer GPU timing when enabled, then CPU, then the legacy rAF interval.
  const score = (r) => (r.gpuTotalMs?.p50 || r.cpuSubmitMs.p50 || r.frameIntervalMs.p50);
  const sorted = [...runs].sort((a, b) => score(a) - score(b));
  const mid = sorted[Math.floor(sorted.length / 2)];
  const spread = (getter) => {
    const vals = runs.map(getter).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (vals.length < 2) return null;
    return +(Math.max(...vals) - Math.min(...vals)).toFixed(3);
  };
  return {
    summary: mid,
    noise: {
      frameP50SpreadMs: spread((r) => r.frameIntervalMs.p50),
      frameP95ByRunMs: runs.map((r) => r.frameIntervalMs.p95),
      cpuP50SpreadMs: spread((r) => r.cpuSubmitMs.p50),
      gpuP50SpreadMs: spread((r) => r.gpuTotalMs?.p50),
    },
  };
}

async function runBaselineCommit(ref, sha) {
  console.log(`--vs: benchmarking ${ref} (${sha.slice(0, 8)}) from a throwaway copy`);
  const tree = tmp('aw-perf-tree-');
  if (spawnSync('sh', ['-c', 'git archive "$0" | tar -x -C "$1"', sha, tree], { cwd: repo }).status !== 0) {
    fail(`--vs: git archive ${sha} failed`, 'setup');
  }
  const modules = path.join(repo, 'node_modules');
  if (spawnSync('cp', ['-cR', modules, tree]).status !== 0) spawnSync('cp', ['-R', modules, tree]);
  const [url, vite, id] = await startVite(tree);
  servers.set(url, { url, id: id ?? null, via: 'vs-baseline', dir: tree });
  try {
    return await runBenchmarkSession(url, plan, { sweep: null, label: `${ref}@${sha.slice(0, 7)}` });
  } finally {
    await stop(vite);
  }
}

// ---- Comparison & Markdown formatting ----
const fmtMs = (v) => (v == null ? '-' : `${v.toFixed(2)}`);
const fmtKb = (b) => `${(b / 1024).toFixed(1)}`;
const fmtMb = (b) => `${(b / (1024 * 1024)).toFixed(2)}`;
const fmtPair = (before, after, fmt) => before == null || after == null ? '-' : `${fmt(before)} → ${fmt(after)}`;
const overlongQueries = (batch) => batch?.gpuRuns?.filter((q) => q && q.elapsedMs > q.windowMs).length ?? 0;
const fmtDelta = (before, after, unit = 'ms', lowerIsBetter = true) => {
  if (before == null || after == null || before === 0) return '-';
  const diff = after - before;
  const pct = (diff / before) * 100;
  const sign = diff > 0 ? '+' : '';
  const mark = Math.abs(pct) < 3 && Math.abs(diff) < 0.25 ? '' : (lowerIsBetter ? (diff < 0 ? ' FASTER' : ' SLOWER') : (diff > 0 ? ' UP' : ' DOWN'));
  return `${sign}${diff.toFixed(2)}${unit} (${sign}${pct.toFixed(1)}%)${mark}`;
};

function comparisonMetrics({ summary: s, noise }) {
  const measured = !s.legacyFallback;
  return {
    frameP50: s.frameIntervalMs.p50,
    frameP95: s.frameIntervalMs.p95,
    frameP99: s.frameIntervalMs.p99,
    frameMax: s.frameIntervalMs.max,
    cpuP50: measured ? (s.cpuSubmitMs?.p50 ?? null) : null,
    cpuP95: measured ? (s.cpuSubmitMs?.p95 ?? null) : null,
    cpuMax: measured ? (s.cpuSubmitMs?.max ?? null) : null,
    peakCpuFrame: s.peakCpuFrame,
    cpuStagesMs: measured ? s.cpuStagesMs : null,
    gpuP50: s.gpuTotalMs?.p50 ?? null,
    drawCalls: measured ? s.drawCalls.mean : null,
    uploadBytes: measured && s.uploads ? s.uploads.bufferBytesMean + s.uploads.textureBytesMean : null,
    textureUploadBytesTotal: measured ? s.uploads?.textureBytesTotal : null,
    sceneGeometryBytes: s.memory?.sceneGeometryBytes ?? null,
    drawBatch: s.drawBatch,
    noise,
  };
}

function renderMarkdown(report) {
  const lines = [];
  const { env, git: g, scenarios, sweeps, compare } = report;
  lines.push('# AroundWorld Performance Report');
  lines.push('');
  lines.push(`- **Commit**: \`${g.sha?.slice(0, 8) ?? 'unknown'}\`${g.dirty ? ' (dirty)' : ''} | **Viewport**: \`${width}x${height}@${dpr}x\`${uncapped ? ' (uncapped)' : ''}`);
  lines.push(`- **Browser**: ${env.chromeVersion ?? 'unknown'}`);
  lines.push(`- **GPU**: ${env.info.gpuRenderer} (${env.info.gpuVendor})${env.info.softwareRenderer ? ' **[SOFTWARE RENDERER]**' : ''}`);
  lines.push(`- **EXT_disjoint_timer_query_webgl2**: ${env.info.timerQuerySupported ? 'supported' : 'unavailable (CPU + rAF + ablation only)'}`);
  if (gpuTiming && env.info.isAngleMetal) lines.push('- ANGLE Metal pass queries can share command-buffer bounds. If whole-frame timings exceed frame intervals, cross-check with `--vsync` and a frozen `--draw-batch`.');
  if (!gpuTiming) lines.push('- GPU timer queries disabled (`--gpu=0`).');
  if (env.boot) {
    const ic = env.boot.initCompile;
    lines.push(`- **Cold Boot**: wall=${env.boot.wallBootMs}ms, modelsReady=${env.boot.devBootToModelsReadyMs ?? '-'}ms, initCompile=${ic ? `${ic.totalMs}ms (shadows ${ic.shadowsMs}ms, lights ${ic.lightsMs}ms, emitters ${ic.emittersMs}ms, bloom ${ic.bloomMs}ms; ${ic.shaderCompileCount} shaders / ${ic.programLinkCount} programs)` : '-'}`);
  }
  if (env.info.renderTargetMemory) {
    const m = env.info.renderTargetMemory;
    lines.push(`- **Render targets and data textures at boot** — **${fmtMb(m.totalBytes)} MiB** (shadows ${fmtMb(m.shadows)}, gBuffer ${fmtMb(m.gBuffer)}, lights ${fmtMb(m.lights)}, tile data ${fmtMb(m.tileData ?? 0)}, lighting ${fmtMb(m.lighting)}, reflection ${fmtMb(m.reflection)}, occlusion ${fmtMb(m.occlusion)}, bloom ${fmtMb(m.bloom)}, volume ${fmtMb(m.volume)}, shore ${fmtMb(m.shore)})`);
  }
  lines.push('');

  lines.push('## Scenario Summary');
  lines.push('');
  lines.push('| Scenario | Mode | Frame P50/P95/P99 (ms) | CPU Submit P50/P95 (ms) | GPU P50/P95 (ms) | Calls (Main/Mir/Fwd/Shd) | Tris | Upload KiB/f | Shadow Dirty px | Vol Pages | Emitters | Shaders |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const sc of scenarios) {
    const s = sc.summary;
    const gStr = s.gpuTotalMs ? `${fmtMs(s.gpuTotalMs.p50)} / ${fmtMs(s.gpuTotalMs.p95)}` : 'n/a';
    const grp = s.drawCalls.groups;
    const callStr = `${Math.round(s.drawCalls.mean)} (${Math.round(grp.main)}/${Math.round(grp.mirror)}/${Math.round(grp.forward)}/${Math.round(grp.shadows)})`;
    const upKb = fmtKb(s.uploads.bufferBytesMean + s.uploads.textureBytesMean);
    const shdPx = s.shadows ? `${s.shadows.dirtyPixelsMean}` : '-';
    const volStr = s.volume ? `${s.volume.occupiedPagesMax} (+${s.volume.updatedPagesTotal})` : '-';
    const shdrStr = s.shaders.compileCount || s.shaders.linkCount ? `${s.shaders.compileCount}c/${s.shaders.linkCount}l (${fmtMs(s.shaders.compileMs + s.shaders.linkMs)}ms)` : '0';
    lines.push(`| ${sc.id} | ${sc.frozen ? 'frozen' : 'live'} | ${fmtMs(s.frameIntervalMs.p50)} / ${fmtMs(s.frameIntervalMs.p95)} / ${fmtMs(s.frameIntervalMs.p99)} | ${fmtMs(s.cpuSubmitMs.p50)} / ${fmtMs(s.cpuSubmitMs.p95)} | ${gStr} | ${callStr} | ${s.triangles.mean} | ${upKb} | ${shdPx} | ${volStr} | ${Math.round(s.emittersCount.mean)} | ${shdrStr} |`);
  }
  lines.push('');

  lines.push('## Per-Pass Breakdown (Mean ms / Calls)');
  lines.push('');
  for (const sc of scenarios) {
    const s = sc.summary;
    lines.push(`### ${sc.id} — ${sc.label}`);
    lines.push('');
    const peak = s.peakCpuFrame;
    if (peak) {
      const [stage, elapsed] = Object.entries(peak.cpuStagesMs).sort((a, b) => b[1] - a[1])[0];
      const prior = compare?.rows.find((r) => r.id === sc.id)?.before;
      const when = prior?.peakCpuFrame ? ` at sample index ${prior.peakCpuFrame.sampleIndex}` : '';
      const baseline = prior?.cpuMax == null ? '' : ` Baseline peak was ${fmtMs(prior.cpuMax)} ms${when}.`;
      lines.push(`Peak CPU submit was ${fmtMs(peak.cpuSubmitMs)} ms at sample index ${peak.sampleIndex} (zero-based). Largest stage was ${stage} at ${fmtMs(elapsed)} ms.${baseline}`);
      lines.push('');
    }
    if (s.drawBatch) {
      const b = s.drawBatch;
      const before = compare?.rows.find((r) => r.id === sc.id)?.before.drawBatch;
      const sameBatch = before?.frames === b.frames && (before.poseHz ?? 0) === b.poseHz;
      const delta = sameBatch ? ` Baseline ${before.msPerDraw} ms/draw (${fmtDelta(before.msPerDraw, b.msPerDraw)}).` : '';
      const mode = b.poseHz ? `Animation sampled at ${b.poseHz} Hz` : 'Frozen pose';
      lines.push(`${mode} — ${b.frames} draws averaged ${b.msPerDraw} ms/draw in the median run. Runs in ms/draw — ${b.runsMs.join(', ')}.${delta}`);
      lines.push(`Includes ${b.poseHz ? 'animation scrubbing, ' : ''}CPU submission and one blocking pixel readback per batch for GPU completion. Excludes presentation.`);
      if (b.gpuRuns) {
        const resolved = b.gpuRuns.filter(Boolean);
        const over = overlongQueries(b);
        lines.push(`GPU batch queries resolved in ${resolved.length}/${b.gpuRuns.length} runs.`);
        if (b.gpu) lines.push(`The selected run reported ${fmtMs(b.gpu.elapsedMs)} ms of GPU time in a ${fmtMs(b.gpu.windowMs)} ms window from query start to result retrieval.`);
        const priorOver = sameBatch ? overlongQueries(before) : 0;
        if (over || priorOver) lines.push(`**GPU timing is unreliable.** Readings exceeded the entire query window in ${over} current runs${priorOver ? ` and ${priorOver} baseline runs` : ''}. Use synchronized wall times for throughput.`);
      }
      lines.push('');
    }
    if (sc.noise) {
      const n = sc.noise;
      lines.push(`P50 spread over ${sc.repeats} runs (max − min, ms) — frame ${fmtMs(n.frameP50SpreadMs)}, CPU ${fmtMs(n.cpuP50SpreadMs)}, GPU ${fmtMs(n.gpuP50SpreadMs)}.`);
      const prior = compare?.rows.find((r) => r.id === sc.id)?.before.noise?.frameP95ByRunMs;
      const range = (values) => `${fmtMs(Math.min(...values))}–${fmtMs(Math.max(...values))} ms`;
      lines.push(`The frame interval P95 range was ${range(n.frameP95ByRunMs)} across runs.${prior ? ` Baseline range was ${range(prior)}.` : ''}`);
      lines.push('');
    }
    if (s.gpuTimingMode === 'frame' && s.timerQuerySupported && s.gpuResolvedFrames < s.frameCount) {
      lines.push(`GPU timing covers ${s.gpuResolvedFrames} of ${s.frameCount} frames.`);
      lines.push('');
    }
    if (s.memory.sceneGeometryBytes) {
      lines.push(`Source scene has ${s.memory.sceneVertices} vertices and ${fmtMb(s.memory.sceneGeometryBytes)} MiB of unique attribute and index data.`);
      lines.push('');
    }
    lines.push('| Stage / Pass | CPU Mean (ms) | CPU P95 (ms) | GPU Mean (ms) | GPU P95 (ms) | Calls | Triangles |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const [stage, cpu] of Object.entries(s.cpuStagesMs)) {
      const gpu = s.gpuPassesMs[stage];
      const calls = s.drawCalls.byPass[stage];
      const tris = s.triangles.byPass[stage];
      if (cpu.mean === 0 && (!gpu || gpu.mean === 0) && !calls) continue;
      lines.push(`| ${stage} | ${fmtMs(cpu.mean)} | ${fmtMs(cpu.p95)} | ${gpu ? fmtMs(gpu.mean) : '-'} | ${gpu ? fmtMs(gpu.p95) : '-'} | ${calls !== undefined ? Math.round(calls) : '-'} | ${tris !== undefined ? tris : '-'} |`);
    }
    lines.push('');
  }

  if (sweeps?.length) {
    lines.push('## Feature Ablation Sweep');
    lines.push('');
    for (const sw of sweeps) {
      const base = sw.entries[0].summary;
      lines.push(`### ${sw.scenarioId}`);
      lines.push('');
      lines.push('| Config | Frame P50 (ms) | CPU Submit P50 (ms) | CPU Δ | GPU P50 (ms) | GPU Δ | Calls | Calls Δ | Batch ms/draw |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      for (const e of sw.entries) {
        const s = e.summary;
        const isBase = e === sw.entries[0];
        lines.push(`| ${e.feature} | ${fmtMs(s.frameIntervalMs.p50)} | ${fmtMs(s.cpuSubmitMs.p50)} | ${isBase ? '-' : fmtDelta(base.cpuSubmitMs.p50, s.cpuSubmitMs.p50)} | ${s.gpuTotalMs ? fmtMs(s.gpuTotalMs.p50) : 'n/a'} | ${isBase || !base.gpuTotalMs || !s.gpuTotalMs ? '-' : fmtDelta(base.gpuTotalMs.p50, s.gpuTotalMs.p50, 'ms', false)} | ${Math.round(s.drawCalls.mean)} | ${isBase ? '-' : Math.round(s.drawCalls.mean - base.drawCalls.mean)} | ${fmtMs(s.drawBatch?.msPerDraw)} |`);
      }
      lines.push('');
    }
  }

  if (compare) {
    lines.push(`## Comparison vs ${compare.baselineLabel}`);
    lines.push('');
    if (compare.scriptedTimingChanged) {
      lines.push('The baseline advances scripted actions after drawing. Treat transition, camera sweep and upgrade timings as approximate.');
      lines.push('');
    }
    lines.push('| Scenario | Frame P50 Δ | Frame P95 Δ | CPU Submit P50 Δ | GPU P50 Δ | Draw Calls Δ | Upload KiB/frame (before → after) | Source geometry MiB (before → after) |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of compare.rows) {
      const dcDelta = row.before.drawCalls == null ? '-' : `${row.after.drawCalls - row.before.drawCalls >= 0 ? '+' : ''}${Math.round(row.after.drawCalls - row.before.drawCalls)}`;
      const uploads = fmtPair(row.before.uploadBytes, row.after.uploadBytes, fmtKb);
      const geometry = fmtPair(row.before.sceneGeometryBytes, row.after.sceneGeometryBytes, fmtMb);
      lines.push(`| ${row.id} | ${fmtDelta(row.before.frameP50, row.after.frameP50)} | ${fmtDelta(row.before.frameP95, row.after.frameP95)} | ${fmtDelta(row.before.cpuP50, row.after.cpuP50)} | ${fmtDelta(row.before.gpuP50, row.after.gpuP50, 'ms', false)} | ${dcDelta} | ${uploads} | ${geometry} |`);
    }
    lines.push('');
  }

  lines.push('## Visual Parity Companion Check');
  lines.push('');
  lines.push('```bash');
  lines.push(`npm run shots --${args.serve !== undefined ? ' --serve' : ''} --tiles=hong-kong,las-vegas --lv=2 --hours=12,18,0 --size=${width}x${height} --dpr=${dpr} --vs${vsSha ? `=${vsSha}` : ''} --expect=same`);
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

// ---- Main ----
let base = null;
try {
  if (!fs.existsSync(chromeBin)) fail(`Chrome binary not found at "${chromeBin}". Set CHROME_BIN.`, 'launch');
  base = await workingTreeUrl();

  const lengths = (key) => [...new Set(plan.map((sc) => sc[key]))].join('/');
  console.log(`Running ${plan.length} scenario(s) at ${width}x${height}@${dpr}x (frames=${lengths('frames')}, warmup=${lengths('warmup')}, repeats=${repeats}${uncapped ? ', uncapped' : ''})`);
  let baselineRaw = null;
  if (vs && baselineFirst) baselineRaw = await runBaselineCommit(vs, vsSha);
  const after = await runBenchmarkSession(base.url, plan, { sweep: sweepList, label: 'working' });

  let compare = null;
  if (vs && !baselineRaw) {
    baselineRaw = await runBaselineCommit(vs, vsSha);
  } else if (cmpFile) {
    baselineRaw = JSON.parse(fs.readFileSync(cmpFile, 'utf8'));
  }

  if (baselineRaw) {
    const beforeMap = new Map(baselineRaw.scenarios.map((s) => [s.id, s]));
    const rows = [];
    for (const sc of after.scenarios) {
      const baseScenario = beforeMap.get(sc.id);
      if (!baseScenario?.summary) continue;
      rows.push({ id: sc.id, before: comparisonMetrics(baseScenario), after: comparisonMetrics(sc) });
    }
    compare = {
      baselineLabel: vs ? `${vs} (${vsSha.slice(0, 8)})` : cmpFile,
      baselineEnv: baselineRaw.env,
      legacyBaseline: !!baselineRaw.scenarios.some((s) => s.summary?.legacyFallback),
      scriptedTimingChanged: !!after.env.scriptedBeforeDraw && !baselineRaw.env?.scriptedBeforeDraw && plan.some((sc) => sc.script),
      rows,
    };
  }

  const report = {
    timestamp: new Date().toISOString(),
    argv: process.argv.slice(2),
    viewport: { width, height, dpr, uncapped },
    server: servers.get(base.url) ?? { url: base.url },
    git: { sha: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain') },
    env: after.env,
    scenarios: after.scenarios,
    sweeps: after.sweeps,
    ...(compare ? { compare } : {}),
    ...(after.errors.length ? { consoleErrors: after.errors } : {}),
    ...(baselineRaw?.errors?.length ? { baselineErrors: baselineRaw.errors } : {}),
  };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2));
  fs.writeFileSync(outMd, renderMarkdown(report));
  console.log(`\nSaved performance report:\n  JSON: ${outJson}\n  MD:   ${outMd}`);

  if (compare) {
    console.log(`\nComparison vs ${compare.baselineLabel}:`);
    for (const row of compare.rows) {
      console.log(`  ${row.id.padEnd(18)} frameP50=${fmtDelta(row.before.frameP50, row.after.frameP50)} | cpuP50=${fmtDelta(row.before.cpuP50, row.after.cpuP50)} | gpuQueryP50=${fmtDelta(row.before.gpuP50, row.after.gpuP50, 'ms', false)}`);
    }
  }

  if (after.errors.length) {
    console.error(`Console/WebGL errors (${after.errors.length}):\n` + after.errors.map((e) => `  - ${e}`).join('\n'));
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`perf failed (${e.phase ?? 'run'}): ${e.message}`);
  process.exitCode = 1;
} finally {
  for (const p of [...procs]) await stop(p);
}
