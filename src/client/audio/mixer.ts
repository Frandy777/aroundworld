import cuts from '../../../assets/sounds/cues.json';
import interfaceUrl from '../../../assets/sounds/interface.wav';
import tableUrl from '../../../assets/sounds/table.wav';
import eventsUrl from '../../../assets/sounds/events.wav';
import { session, soundMuted, soundVolume } from '../store';

const urls = { interface: interfaceUrl, table: tableUrl, events: eventsUrl };
type Bank = keyof typeof urls;
type Sample = keyof typeof cuts.interface | keyof typeof cuts.table | keyof typeof cuts.events;
export type Hit = { sample: Sample; gain?: number; rate?: number; delayMs?: number };
export type Cue = readonly Hit[];

const samples = new Map<string, { bank: Bank; offsetSeconds: number; durationSeconds: number }>();
for (const bank of Object.keys(urls) as Bank[]) {
  for (const [name, [startMs, lengthMs]] of Object.entries(cuts[bank])) {
    samples.set(name, { bank, offsetSeconds: startMs / 1000, durationSeconds: lengthMs / 1000 });
  }
}

const buffers = new Map<Bank, Promise<AudioBuffer | null>>();
function load(bank: Bank) {
  const cached = buffers.get(bank);
  if (cached) return cached;
  // Decode ahead of the first gesture without opening the device or holding up the loading screen.
  const loading = fetch(urls[bank]).then(async (res) => {
    if (!res.ok) throw new Error(String(res.status));
    return new OfflineAudioContext(1, 1, 32000).decodeAudioData(await res.arrayBuffer());
  }).catch((error) => {
    console.warn('Audio unavailable:', bank, error);
    // A transient failure should recover without starting a fetch on every hop.
    setTimeout(() => buffers.delete(bank), 15000);
    return null;
  });
  buffers.set(bank, loading);
  return loading;
}

function prefetch() {
  if (soundMuted.get() || !window.OfflineAudioContext) return;
  void load('interface');
  if (session.get().view !== 'title') { void load('table'); void load('events'); }
}

function output(ctx: BaseAudioContext) {
  const master = ctx.createGain(), limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 6;
  limiter.ratio.value = 8;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.12;
  master.connect(limiter).connect(ctx.destination);
  return master;
}

function voice(master: GainNode, buffer: AudioBuffer, hit: Hit, at: number, pan?: number, loop = false) {
  const ctx = master.context, source = ctx.createBufferSource(), level = ctx.createGain();
  const { offsetSeconds, durationSeconds } = samples.get(hit.sample)!;
  const panner = pan !== undefined ? ctx.createStereoPanner() : null;
  const start = at + (hit.delayMs ?? 0) / 1000;
  source.buffer = buffer;
  source.playbackRate.value = hit.rate ?? 1;
  level.gain.value = hit.gain ?? 1;
  source.connect(level);
  if (panner) { panner.pan.value = pan ?? 0; level.connect(panner).connect(master); }
  else level.connect(master);
  if (loop) {
    source.loop = true;
    source.loopStart = offsetSeconds;
    source.loopEnd = offsetSeconds + durationSeconds;
    source.start(start, offsetSeconds);
  } else source.start(start, offsetSeconds, durationSeconds);
  return { source, level, panner };
}

type Voice = ReturnType<typeof voice>;
const latest = { preview: 0, casino: 0, turn: 0 };
type Channel = keyof typeof latest;
const active = new Map<Voice, Channel | undefined>();
const kept = (import.meta.hot?.data ?? {}) as { ctx?: AudioContext; master?: GainNode };
const volume = () => soundMuted.get() || document.hidden ? 0 : soundVolume.get() ** 2;
export const audible = () => !!kept.ctx && volume() > 0;
let generation = 0;

function stop(v: Voice) {
  if (!active.delete(v)) return;
  const now = v.source.context.currentTime;
  v.level.gain.setTargetAtTime(0, now, 0.006);
  v.source.stop(now + 0.03);
}

export function silence() {
  generation++;
  for (const v of active.keys()) stop(v);
}

export function unlock() {
  if (!volume()) return;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  if (!kept.ctx || kept.ctx.state === 'closed') {
    try {
      kept.ctx = new Ctor({ latencyHint: 'interactive' });
      kept.master = output(kept.ctx);
      kept.master.gain.value = volume();
    } catch { return; } // Device access can be disabled by the browser.
  }
  if (kept.ctx.state !== 'running') void kept.ctx.resume().catch(() => {});
}

export function initMixer(stopSounds: () => void) {
  const off = new AbortController();
  function sync() {
    if (!volume()) stopSounds();
    const { ctx, master } = kept;
    if (ctx && master) master.gain.setTargetAtTime(volume(), ctx.currentTime, 0.012);
  }
  window.addEventListener('pointerdown', unlock, { capture: true, signal: off.signal });
  window.addEventListener('keydown', unlock, { capture: true, signal: off.signal });
  document.addEventListener('visibilitychange', sync, { signal: off.signal });
  const unsubs = [session.sub(prefetch), soundVolume.sub(sync), soundMuted.sub(() => { sync(); prefetch(); })];
  prefetch();
  sync();
  return () => {
    off.abort();
    unsubs.forEach((unsub) => unsub());
    if (!import.meta.hot && kept.ctx) {
      void kept.ctx.close().catch(() => {});
      delete kept.ctx;
      delete kept.master;
    }
  };
}

async function start(cue: Cue, pan?: number, channel?: Channel, loop = false) {
  const { ctx, master } = kept;
  if (!ctx || !master || !volume()) return;
  const epoch = generation, requested = performance.now();
  const sequence = channel ? ++latest[channel] : 0;
  if (channel) for (const [v, playing] of active) if (playing === channel) stop(v);
  const decoded = await Promise.all(cue.map((hit) => load(samples.get(hit.sample)!.bank)));
  // Do not replay old inputs when a slow fetch completes, the tab wakes, or a new room takes over.
  if (epoch !== generation || !volume() || (channel && sequence !== latest[channel])) return;
  if (channel !== 'preview' && performance.now() - requested > 120) return;
  if (ctx.state !== 'running' && !navigator.userActivation?.isActive) return;
  // All layers start from the same clock even if their banks arrived at different times.
  const at = ctx.currentTime;
  for (const [i, hit] of cue.entries()) {
    const buffer = decoded[i];
    if (!buffer) continue;
    const v = voice(master, buffer, hit, at, pan, loop);
    active.set(v, channel);
    v.source.onended = () => {
      active.delete(v);
      v.source.disconnect(); v.level.disconnect(); v.panner?.disconnect();
    };
    if (loop) return v;
  }
}

export function mix(cue: Cue, pan?: number, channel?: Channel) {
  void start(cue, pan, channel);
}

export function engine(pan: number) {
  let current: Voice | undefined, stopped = false;
  void start([{ sample: 'engine', gain: 0, rate: 0.74 }], pan, undefined, true).then((v) => {
    if (v && stopped) stop(v);
    else current = v;
  });
  return {
    update(pan: number, ignition: number, sustain: number, dive: number) {
      if (!current || !active.has(current)) return;
      const { source, level, panner } = current, now = source.context.currentTime;
      panner?.pan.setTargetAtTime(pan, now, 0.03);
      source.playbackRate.setTargetAtTime(0.74 + ignition * 0.36 - sustain * 0.23 + dive * 0.72, now, 0.05);
      level.gain.setTargetAtTime(ignition * (0.76 - sustain * 0.42 + dive * 0.61), now, 0.04);
    },
    stop() { stopped = true; if (current) stop(current); },
  };
}

export async function render(cue: Cue, sampleRate: number) {
  const duration = Math.max(...cue.map((hit) => (hit.delayMs ?? 0) / 1000 + samples.get(hit.sample)!.durationSeconds / (hit.rate ?? 1)));
  const ctx = new OfflineAudioContext(1, Math.ceil((duration + 0.05) * sampleRate), sampleRate);
  const master = output(ctx);
  for (const hit of cue) {
    const buffer = await load(samples.get(hit.sample)!.bank);
    if (!buffer) return null;
    voice(master, buffer, hit, 0);
  }
  return (await ctx.startRendering()).getChannelData(0);
}
