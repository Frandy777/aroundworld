import { useEffect, useRef, useState, type ReactNode } from 'react';
import { canMortgage, command } from '../../shared/state';
import type { Cmd, NewsCard, Notice, Prompt } from '../../shared/types';
import { hold } from '../asks';
import { AUDIO_AUDITIONS, auditionSound } from '../audio';
import { quickGame } from '../controller';
import { catalog, tileName, useLocale } from '../i18n';
import { devUrl, send } from '../net';
import { currentLayout } from '../render/layout';
import { camera, controls, fitZoom, jumpTo, lod, preview as renderPreview, profiler, resetView, viewAngles } from '../render/scene';
import { clock, wallHour } from '../render/sky';
import { FOCUS_VIEW, loop, playStrike } from '../stage';
import { G, currentMatch, actionBtn, paused, selectedTile, session, stageOnly, useCell, useMatch, type View } from '../store';
import { Slider } from './bits';
import { openAlert, openAsk, openNews, openNotice } from './open';

const samples = ({ board, balance } = currentMatch()) => ({
  notice: { k: 'bankrupt', player: 0, owed: 1200, raised: 800, creditor: null },
  news: { id: 'lostWallet', category: 'money', amount: 100, effect: { k: 'cash', amount: 100 } },
  deed: { k: 'deed', tile: 1, mode: 'buy', price: 1600 },
  pick: {
    k: 'pick', of: 'tile', context: { reason: 'forcedMortgage' },
    items: [{ index: 1, level: 2, amount: 800 }, { index: 2, level: 0, amount: 900 }], rule: { k: 'raise', cash: 100, need: 1200 },
  },
  confirm: { k: 'confirm', context: { reason: 'bail', tile: board.tileAt('devils-island'), bonus: balance.investment.prisonIslandJailBonus } },
  deposit: { k: 'deposit', maxPrincipal: 12000 },
} satisfies Record<string, Notice | NewsCard | Prompt>);
type Sample = keyof ReturnType<typeof samples>;
const sample = (key: Sample) => JSON.stringify(samples()[key], null, 1);

let fake = 0;
function preview(text: string) {
  const { ui: copy, news } = catalog();
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') return void openAlert(copy.preview, copy.previewInvalid);
    if ('k' in value && value.k === 'bankrupt') openNotice(value as Notice);
    else if ('category' in value && 'id' in value && typeof value.id === 'string' && Object.hasOwn(news, value.id) && 'effect' in value) openNews(value as NewsCard);
    else if ('k' in value && (value.k === 'deed' || value.k === 'pick' || value.k === 'confirm' || value.k === 'deposit' || value.k === 'news')) {
      const id = --fake, card = openAsk(id, Math.max(0, G.myPlayer), value as Prompt);
      if (card) hold(id, () => card.close());
    } else void openAlert(copy.preview, copy.previewInvalid);
  } catch (err) { void openAlert(copy.preview, String(err)); }
}

type Opt = [label: ReactNode, on: boolean, click: () => void, off?: boolean];
const Seg = ({ opts, cls = '' }: { opts: Opt[]; cls?: string }) => (
  <div className={`seg ${cls}`}>{opts.map(([label, on, click, off], i) => <button key={i} className={on ? 'on' : ''} disabled={off} onClick={click}>{label}</button>)}</div>
);
const Field = ({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) => <div className="field"><label>{label}{note !== undefined && <b>{note}</b>}</label>{children}</div>;
const TilePick = ({ tile, set, children }: { tile: number; set: (i: number) => void; children?: ReactNode }) => {
  const { tiles } = useMatch().board;
  const locale = useLocale();
  return <div className="pl-row">
    <select value={tile} onChange={(e) => set(+e.target.value)}>{tiles.map((t) => <option key={t.i} value={t.i}>{locale.ui.debugTile(t.i, tileName(t.id, locale), t.casinoVariant)}</option>)}</select>
    {children}
  </div>;
};
const focusTile = (i: number) => { controls.autoRotate = false; jumpTo(currentLayout().pos[i].x, currentLayout().pos[i].z, FOCUS_VIEW.zoom, FOCUS_VIEW.elev, FOCUS_VIEW.az); loop.draw(); };
const mod24 = (h: number) => ((h % 24) + 24) % 24;
const hhmm = (h: number) => new Date(mod24(h) * 36e5).toISOString().slice(11, 16);

interface Pane { show: boolean; tile: number; setTile: (i: number) => void }

function Scene({ show, tile, setTile, view, bump }: Pane & { view: View; bump: () => void }) {
  const { ui: copy } = useLocale();
  const bare = useCell(stageOnly), { elev } = viewAngles();
  const wall = wallHour(), hour = clock.stop ?? mod24(wall + clock.shift);
  const setClock = (shift: number, stop: number | null) => { clock.shift = shift; clock.stop = stop; loop.draw(); bump(); };
  const seek = (h: number) => setClock(clock.stop === null ? mod24(h - wall) : clock.shift, clock.stop === null ? null : mod24(h));
  const toggleStop = () => setClock(clock.stop === null ? clock.shift : mod24(clock.stop - wall), clock.stop === null ? hour : null);
  const setPace = (paused: boolean, scale = loop.scale) => { loop.paused = paused; loop.scale = scale; loop.draw(); bump(); };
  const cam = (f: () => void) => () => { controls.autoRotate = false; f(); bump(); };
  const { count } = useMatch().board;
  const fireStrike = () => { const from = (tile + Math.floor(count / 2)) % count; void playStrike(from, tile); };
  const orbit: Opt[] = view === 'game' ? [] : [[copy.devOrbit, controls.autoRotate, () => { controls.autoRotate = !controls.autoRotate; bump(); }]];
  return (
    <div className="bd" hidden={!show}>
      <Field label={copy.tile}>
        <TilePick tile={tile} set={setTile}>
          <button className="btn sm" onClick={() => { focusTile(tile); bump(); }}>{copy.devFocus}</button>
          <button className="btn sm" onClick={fireStrike}>{copy.devStrike}</button>
        </TilePick>
      </Field>
      <Field label={copy.devLook}>
        <Seg opts={[[copy.devStageOnly, bare, () => stageOnly.set(!bare)]]} />
      </Field>
      <Field label={copy.devCamera} note={copy.debugCameraReadout(camera.zoom, fitZoom, copy.debugLods[lod.n] ?? '-', elev)}>
        <Seg opts={[[copy.devFit, false, cam(() => { jumpTo(0, 0, 'fit'); loop.draw(); })], [copy.devReset, false, cam(() => void resetView())], ...orbit]} />
      </Field>
      <Field label={copy.devTime} note={hhmm(hour)}>
        <Slider value={hour} min={0} max={24} step={0.05} keyStep={0.5} label={copy.devTime} onChange={seek} />
        <Seg opts={[
          [copy.devPause, clock.stop !== null, toggleStop],
          [copy.devLive, clock.stop === null && !clock.shift, () => setClock(0, null)],
          ...[0, 6.2, 12, 18].map((h): Opt => [hhmm(h), clock.stop === h, () => setClock(0, h)]),
        ]} />
      </Field>
      <Field label={copy.devAnimation}>
        <Seg opts={[
          [copy.devPause, loop.paused, () => setPace(!loop.paused)],
          ...[0.25, 1, 2].map((s): Opt => [copy.stepSpeed(s), !loop.paused && loop.scale === s, () => setPace(false, s)]),
          [copy.stepDuration(0.2), false, () => { loop.step(0.2); bump(); }, !loop.paused],
        ]} />
      </Field>
    </div>
  );
}

function Sound({ show }: { show: boolean }) {
  const { ui: copy } = useLocale();
  return (
    <div className="bd" hidden={!show}>
      <Field label={copy.devAudio}>
        <div className="audition">
          {AUDIO_AUDITIONS.map((label) => <button key={label} className="btn sm" onClick={() => auditionSound(label)}>{copy.debugAudio[label]}</button>)}
        </div>
      </Field>
    </div>
  );
}

function Game({ show, tile, setTile }: Pane) {
  const match = useMatch();
  const { ui: copy, level } = useLocale();
  const { room } = useCell(session), run = useCell(actionBtn)?.submitAnswer, isPaused = useCell(paused), S = G.S;
  const [who, setWho] = useState(0), [lv, setLv] = useState(0), [mort, setMort] = useState(false), [draws, setDraws] = useState('3,4'), [cash, setCash] = useState('1000');
  const aim = match.board.tiles[tile], cap = match.board.maxLevel(aim), lotLevel = Math.min(lv, cap), mortgaged = mort && canMortgage(aim);
  const btn = (label: string, c: Cmd, cls = '') => <button className={`btn sm ${cls}`} disabled={!S || !run || !command(S, c, match)} onClick={() => run?.(c)}>{label}</button>;
  const st = !S ? 'none' : !room?.dev ? 'plain' : run ? 'go' : 'wait';
  return (
    <div className="bd" hidden={!show}>
      <div className="note"><span className={`badge ${st === 'go' ? 'green' : 'dim'}`}>{copy.debugStatus[st][0]}</span>{copy.debugStatus[st][1]}</div>
      {S && room?.dev && (
        <>
          <Field label={copy.devTarget}>
            <TilePick tile={tile} set={setTile}><button className="btn sm" onClick={() => focusTile(tile)}>{copy.devFocus}</button></TilePick>
            <Seg cls="fit" opts={S.players.map((p, i): Opt => [p.name, who === i, () => setWho(i), !!p.bankruptRound])} />
          </Field>
          <Field label={copy.devTeleport}>
            <div className="pl-row fill">{btn(copy.devMove, { c: 'goto', player: who, tile, resolveLanding: false })}{btn(copy.devLand, { c: 'goto', player: who, tile, resolveLanding: true }, 'primary')}</div>
          </Field>
          <Field label={copy.devDeed}>
            <Seg opts={[...[0, 1, 2, 3].map((n): Opt => [level(n), lotLevel === n, () => setLv(n), n > cap]), [copy.mortgageBadge, mortgaged, () => setMort(!mort), !canMortgage(aim)]]} />
            <div className="pl-row fill">{btn(copy.devGive, { c: 'own', tile, owned: { owner: who, level: lotLevel, mortgaged } })}{btn(copy.devClear, { c: 'own', tile, owned: null })}</div>
          </Field>
          <div className="pair">
            <Field label={copy.cash}>
              <div className="pl-row"><input inputMode="numeric" value={cash} onChange={(e) => setCash(e.target.value)} />{btn(copy.devSet, { c: 'cash', player: who, cash: Number(cash) })}</div>
            </Field>
            <Field label={copy.devRoom}>
              <button className={`btn sm ${isPaused ? 'on' : ''}`} onClick={() => send({ t: 'pause', paused: !isPaused })}>{copy.devPauseGame}</button>
            </Field>
          </div>
          <Field label={copy.devDraws}>
            <div className="pl-row"><input value={draws} onChange={(e) => setDraws(e.target.value)} />{btn(copy.devSet, { c: 'draw', draws: draws.split(/\D+/).filter(Boolean).map(Number) })}</div>
          </Field>
        </>
      )}
    </div>
  );
}

function Cards({ show }: { show: boolean }) {
  const { ui: copy } = useLocale();
  const [kind, setKind] = useState<Sample>('notice'), [json, setJson] = useState(() => sample('notice'));
  return (
    <div className="bd" hidden={!show}>
      <Field label={copy.devSample}>
        <div className="pl-row">
          <select value={kind} onChange={(e) => { const key = e.target.value as Sample; setKind(key); setJson(sample(key)); }}>{(Object.keys(samples()) as Sample[]).map((key) => <option key={key} value={key}>{copy.debugSamples[key]}</option>)}</select>
          <button className="btn sm" onClick={() => preview(json)}>{copy.devShow}</button>
        </div>
      </Field>
      <Field label={copy.devJson}><textarea rows={10} spellCheck={false} value={json} onChange={(e) => setJson(e.target.value)} /></Field>
    </div>
  );
}

function Perf({ show, active, tile, bump }: { show: boolean; active: boolean; tile: number; bump: () => void }) {
  const [frozen, setFrozen] = useState(false);
  const [copied, setCopied] = useState(false);
  const frozenSnap = useRef<ReturnType<NonNullable<typeof profiler>['snapshot']> | null>(null);
  const prof = profiler, rp = renderPreview;

  useEffect(() => {
    if (!prof) return;
    if (active && !frozen) {
      prof.start();
      return () => prof.stop();
    }
    prof.stop();
  }, [active, frozen, prof]);

  if (!show) return null;
  if (!prof || !rp) {
    return <div className="bd"><div className="note">Profiler is available in DEV builds only.</div></div>;
  }

  const snap = frozen && frozenSnap.current ? frozenSnap.current : prof.snapshot();
  if (!frozen) frozenSnap.current = snap;
  const sum = snap.recentSummary;
  const latest = snap.latest;
  const info = prof.info();
  const series = snap.series;

  const frameMs = sum?.frameIntervalMs.p50 ?? latest?.frameIntervalMs ?? 0;
  const fps = frameMs > 0 ? Math.round(1000 / frameMs) : 0;
  const cpuMs = sum?.cpuSubmitMs.p50 ?? latest?.cpuSubmitMs ?? 0;
  const gpuMs = sum?.gpuTotalMs?.p50 ?? latest?.gpuTotalMs ?? null;
  const calls = latest?.drawCalls ?? Math.round(sum?.drawCalls.mean ?? 0);
  const grp = sum?.drawCalls.groups;
  const uploadKb = ((latest?.bufferUploadBytes ?? 0) + (latest?.textureUploadBytes ?? 0)) / 1024;
  const vramMb = info.renderTargetMemory.totalBytes / (1024 * 1024);

  const maxChartMs = Math.max(20, ...series.map((s) => Math.max(s.frameMs, s.cpuMs)));
  const toPoints = (pick: (s: (typeof series)[number]) => number) => {
    if (series.length < 2) return '';
    const step = 300 / (series.length - 1);
    return series.map((s, i) => `${(i * step).toFixed(1)},${(50 - Math.min(1, pick(s) / maxChartMs) * 46).toFixed(1)}`).join(' ');
  };
  const budgetY = (50 - Math.min(1, 16.67 / maxChartMs) * 46).toFixed(1);

  const topCpu = sum
    ? Object.entries(sum.cpuStagesMs)
      .filter(([, v]) => v.mean >= 0.05)
      .sort((a, b) => b[1].mean - a[1].mean)
      .slice(0, 4)
    : [];

  const toggles: [label: string, on: boolean, toggle: () => void][] = [
    ['Mirror', rp.reflection.enabled, () => { rp.reflection.enabled = !rp.reflection.enabled; }],
    ['AO', rp.occlusion.enabled, () => { rp.occlusion.enabled = !rp.occlusion.enabled; }],
    ['Indirect', rp.occlusion.indirect.enabled, () => { rp.occlusion.indirect.enabled = !rp.occlusion.indirect.enabled; }],
    ['LocalVol', rp.volume.enabled, () => { rp.volume.enabled = !rp.volume.enabled; }],
    ['Bloom', rp.bloom.enabled, () => { rp.bloom.enabled = !rp.bloom.enabled; }],
    ['ShdCache', !(rp.shadows.debug?.reference ?? false), () => {
      if (rp.shadows.debug) {
        rp.shadows.debug.reference = !rp.shadows.debug.reference;
        rp.shadows.invalidate();
      }
    }],
  ];

  const exportConfig = () => {
    const { elev, az } = viewAngles(), t = controls.target;
    const hour = clock.stop ?? mod24(wallHour() + clock.shift);
    const payload = {
      tile: currentMatch().board.tiles[tile]?.id ?? tile,
      hour: +hour.toFixed(2),
      camera: { x: +t.x.toFixed(2), y: +t.y.toFixed(2), z: +t.z.toFixed(2), zoom: +camera.zoom.toFixed(3), elev: +elev.toFixed(1), az: +az.toFixed(1) },
      paused: loop.paused,
      toggles: {
        reflection: rp.reflection.enabled,
        occlusion: rp.occlusion.enabled,
        indirect: rp.occlusion.indirect.enabled,
        localOcclusion: rp.volume.enabled,
        bloom: rp.bloom.enabled,
        shadowCache: !(rp.shadows.debug?.reference ?? false),
      },
      metrics: sum ? {
        frameP50: sum.frameIntervalMs.p50,
        frameP95: sum.frameIntervalMs.p95,
        frameP99: sum.frameIntervalMs.p99,
        cpuSubmitP50: sum.cpuSubmitMs.p50,
        gpuP50: sum.gpuTotalMs?.p50 ?? null,
        drawCalls: Math.round(sum.drawCalls.mean),
        triangles: sum.triangles.mean,
        emitters: Math.round(sum.emittersCount.mean),
        vramMiB: +vramMb.toFixed(1),
      } : null,
    };
    void navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="bd">
      <div className="pl-row fill">
        <button className={`btn sm ${frozen ? 'on' : ''}`} onClick={() => setFrozen(!frozen)}>{frozen ? 'RESUME' : 'FREEZE'}</button>
        <button className="btn sm" onClick={() => { prof.reset(); frozenSnap.current = null; bump(); }}>RESET</button>
        <button className={`btn sm ${copied ? 'on' : ''}`} onClick={exportConfig}>{copied ? 'COPIED' : 'EXPORT'}</button>
      </div>

      <svg className="perf-chart" viewBox="0 0 300 54" preserveAspectRatio="none" aria-label="Frame time history">
        <line x1="0" y1={budgetY} x2="300" y2={budgetY} stroke="#5a6988" strokeWidth="1" strokeDasharray="3 3" />
        {series.length > 1 && <polyline fill="none" stroke="#4da3ff" strokeWidth="1.5" points={toPoints((s) => s.frameMs)} />}
        {series.length > 1 && <polyline fill="none" stroke="#f0a020" strokeWidth="1.2" points={toPoints((s) => s.cpuMs)} />}
        <text x="4" y="11" fill="#9fb0d0" fontSize="9" fontFamily="monospace">{`max ${maxChartMs.toFixed(0)}ms  16.7ms---`}</text>
      </svg>

      <div className="perf-grid">
        <div className="perf-row"><span>Frame</span><span><b>{frameMs.toFixed(1)} ms</b><em>{fps} FPS</em></span></div>
        <div className="perf-row"><span>CPU submit</span><b>{cpuMs.toFixed(1)} ms</b></div>
        <div className="perf-row"><span>GPU</span><b>{gpuMs === null ? 'n/a' : `${gpuMs.toFixed(1)} ms`}</b></div>
        <div className="perf-row"><span>Frame P95 / P99</span><b>{sum ? `${sum.frameIntervalMs.p95.toFixed(1)} / ${sum.frameIntervalMs.p99.toFixed(1)} ms` : '-'}</b></div>
        <div className="perf-sep" />
        <div className="perf-row"><span>Draw calls</span><span><b>{calls}</b><em>{`${((latest?.triangles ?? sum?.triangles.mean ?? 0) / 1000).toFixed(1)}k tri`}</em></span></div>
        {grp && (
          <>
            <div className="perf-row sub"><span>Main</span><b>{Math.round(grp.main)}</b></div>
            <div className="perf-row sub"><span>Mirror</span><b>{Math.round(grp.mirror)}</b></div>
            <div className="perf-row sub"><span>Forward</span><b>{Math.round(grp.forward)}</b></div>
            <div className="perf-row sub"><span>Shadows / Other</span><b>{`${Math.round(grp.shadows)} / ${Math.round(grp.post + grp.other)}`}</b></div>
          </>
        )}
        <div className="perf-sep" />
        <div className="perf-row"><span>Emitters / Lights</span><b>{`${latest?.emittersCount ?? 0} / ${latest?.lightsCount ?? 0}`}</b></div>
        <div className="perf-row"><span>Volume pages</span><b>{latest?.volume ? `${latest.volume.occupied} / ${latest.volume.capacity}` : '-'}</b></div>
        <div className="perf-row"><span>Shadow dirty px</span><b>{latest?.shadows ? latest.shadows.pixels.toLocaleString() : '-'}</b></div>
        <div className="perf-row"><span>Upload / RT VRAM</span><b>{`${uploadKb.toFixed(0)} KB/f · ${vramMb.toFixed(0)} MiB`}</b></div>
        {topCpu.length > 0 && (
          <>
            <div className="perf-sep" />
            {topCpu.map(([stage, stat]) => (
              <div className="perf-row sub" key={stage}><span>{`cpu.${stage}`}</span><b>{`${stat.mean.toFixed(2)} ms`}</b></div>
            ))}
          </>
        )}
      </div>

      <Field label="Passes">
        <div className="perf-toggles">
          {toggles.map(([label, on, fn]) => (
            <button key={label} className={`btn sm ${on ? 'on' : ''}`} onClick={() => { fn(); loop.draw(); bump(); }}>{label}</button>
          ))}
        </div>
      </Field>
    </div>
  );
}

const TABS = ['scene', 'game', 'audio', 'cards', 'perf'] as const;

export function Debug() {
  const { count } = useMatch().board;
  const { ui: copy } = useLocale();
  const { view, room } = useCell(session), sel = useCell(selectedTile);
  const [open, setOpen] = useState(false), [tab, setTab] = useState<(typeof TABS)[number]>('scene'), [pickedTile, setTile] = useState(1), [, setTick] = useState(0), [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const tile = Math.min(pickedTile, count - 1);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null);
  const dragMoved = useRef(false);
  useEffect(() => { if (sel >= 0) setTile(sel); }, [sel]);
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setTick((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [open]);

  if (!devUrl && !room?.dev) return null;
  const bump = () => setTick((n) => n + 1), pane = (t: (typeof TABS)[number]) => ({ show: tab === t, tile, setTile });
  return (
    <aside id="dev" style={pos ? { left: pos.x, top: pos.y } : undefined}>
      <div className="dock">
        <button
          className={`btn sm ${open ? 'on' : ''}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            const rect = e.currentTarget.closest('aside')!.getBoundingClientRect();
            dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, baseX: rect.left, baseY: rect.top, moved: false };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 4) return;
            drag.moved = true;
            const x = drag.baseX + e.clientX - drag.startX, y = drag.baseY + e.clientY - drag.startY;
            setPos({ x: Math.min(Math.max(0, x), innerWidth - 60), y: Math.min(Math.max(0, y), innerHeight - 30) });
          }}
          onPointerUp={(e) => {
            if (dragRef.current?.pointerId !== e.pointerId) return;
            dragMoved.current = dragRef.current.moved;
            dragRef.current = null;
          }}
          onClick={() => {
            if (dragMoved.current) { dragMoved.current = false; return; }
            setOpen(!open);
          }}
        >{copy.dev}</button>
        {!G.S && <button className="btn sm primary" disabled={busy} onClick={() => { setBusy(true); void quickGame(3).finally(() => setBusy(false)); }}>{copy.devQuick}</button>}
      </div>
      <div className="box" hidden={!open}>
        <nav className="tabs">{TABS.map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{copy.debugTabs[t]}</button>)}</nav>
        <Scene {...pane('scene')} view={view} bump={bump} />
        <Game {...pane('game')} />
        <Sound show={tab === 'audio'} />
        <Cards show={tab === 'cards'} />
        <Perf show={tab === 'perf'} active={open && tab === 'perf'} tile={tile} bump={bump} />
      </div>
    </aside>
  );
}
