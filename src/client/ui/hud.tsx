import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { REGION_COLORS } from '../../shared/catalog';
import { lotValue, maxRounds, ranking } from '../../shared/state';
import type { LogLine } from '../../shared/types';
import { leaveRoom } from '../controller';
import { playClockWarn } from '../audio';
import { send } from '../net';
import { hex, inkOn, inkShadowOn } from '../render/art';
import { CAM, focusTok, lookAtTile } from '../stage';
import { G, actionBtn, assetsOpen, cardHitAt, cards, cardsSetAside, cashEls, cityRentsOf, countdown, floats, fullscreen, hoveredTileTip, hudLive, lastRoll, logOpen, monopolyBonusOf, paused, selectedTile, session, statsOf, tileOpen, toasts, useCell, useGame, useMatch, viewedPlayer, waitingFor } from '../store';
import { money, shortMoney, signedMoney, specialValue, tileName, useLocale } from '../i18n';
import { Die, Face, Flag, FullBtn, Icon, Named, Pips, RichParts, SoundBtn, SpBadge, TileSubtitle } from './bits';
import { openMenu, openRules } from './open';
import { TileBody } from './tile';

function Topbar() {
  const { ui: copy } = useLocale();
  const S = useGame(), last = maxRounds(S, useMatch()), p = useCell(paused), room = useCell(session).room;
  return (
    <header id="topbar" className="box">
      <div id="round">
        <span className="lbl">{copy.round}</span>
        <b>{S.round}</b>
        <span className="of">{last === Infinity ? copy.endlessRound : copy.roundLimit(last)}</span>
        {p && <span className="badge blue">{copy.paused}</span>}
        {room && room.spectatorCount > 0 && <span className="badge dim">{copy.spectatorCount(room.spectatorCount)}</span>}
      </div>
    </header>
  );
}

function Sysbar() {
  const { ui: copy } = useLocale();
  const S = useGame(), me = G.myPlayer >= 0 ? S.players[G.myPlayer] : null;
  return (
    <div id="sysbar" className="box">
      <div id="camctl">
        {CAMS.map(([c, ic]) => <button key={c} className="btn sm ghost" data-cam={c} title={copy.camera[c]} onClick={CAM[c]}><Icon n={ic} /></button>)}
      </div>
      <i className="dock-sep" />
      <div className="tools">
        <button className="btn sm ghost" id="btn-help" title={copy.helpTooltip} onClick={() => void openRules()}><Icon n="help" /></button>
        <button className="btn sm ghost" id="btn-menu" title={copy.menuTooltip} onClick={() => void openMenu(leaveRoom, me && !me.bankruptRound && !S.over ? () => send({ t: 'bankrupt' }) : undefined)}><Icon n="menu" /></button>
        <SoundBtn />
        <FullBtn />
      </div>
    </div>
  );
}

function useRoll(cash: number) {
  const [shown, setShown] = useState(cash);
  const at = useRef(cash);
  useEffect(() => {
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const k = 1 - Math.pow(1e-5, Math.min((now - last) / 1000, 0.1));
      last = now;
      at.current = Math.abs(cash - at.current) < 1 ? cash : at.current + (cash - at.current) * k;
      setShown(at.current);
      if (at.current !== cash) raf = requestAnimationFrame(tick);
    };
    if (at.current !== cash) raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cash]);
  return shown;
}

function Clock({ i }: { i: number }) {
  const c = useCell(countdown), p = useCell(paused);
  useEffect(() => {
    if (c?.player !== i || i !== G.myPlayer || p) return;
    let lastSec = -1;
    const check = () => {
      const sec = Math.ceil((c.expiresAt - performance.now()) / 1000);
      if (sec >= 1 && sec <= 3 && sec !== lastSec) {
        lastSec = sec;
        playClockWarn(sec);
      }
    };
    check();
    const id = setInterval(check, 150);
    return () => clearInterval(id);
  }, [c, i, p]);
  if (c?.player !== i) return null;
  return <div className="clock" key={c.expiresAt}><i style={{ '--w': `${(c.remainingMs * 100) / c.totalMs}%`, '--t': `${c.remainingMs}ms`, animationPlayState: p ? 'paused' : undefined } as CSSProperties} /></div>;
}

function PCard({ i, on, viewing }: { i: number; on: boolean; viewing: boolean }) {
  const { ui: copy } = useLocale();
  const match = useMatch(), S = useGame(), p = S.players[i], s = statsOf(i), v = useRoll(p.cash), room = useCell(session).room;
  const hasInvestments = match.board.tiles.some((t) => t.type === 'investment');
  const hitAt = useCell(cardHitAt)[i];
  const [hit, setHit] = useState(false);
  useEffect(() => {
    if (!hitAt) return;
    setHit(true);
    const id = setTimeout(() => setHit(false), 250);
    return () => clearTimeout(id);
  }, [hitAt]);
  const seat = room?.seats.find((x) => x.playerIndex === i);
  const offline = seat?.online === false;
  return (
    <div className={`pcard box ${on ? 'on' : ''} ${viewing ? 'viewing' : ''} ${p.bankruptRound ? 'out' : ''} ${v < p.cash ? 'gain' : v > p.cash ? 'loss' : ''} ${hit ? 'hit' : ''}`}
      style={{ '--pc': hex(p.color) } as CSSProperties}
      onClick={() => {
        if (assetsOpen.get() && viewedPlayer.get() === i) {
          assetsOpen.set(false);
        } else {
          viewedPlayer.set(i);
          assetsOpen.set(true);
          focusTok(i);
        }
      }}>
      <div className="pcard-in">
        <div className="face-wrap">
          <Face color={p.color} />
          {p.jail && <i className="jail-bars" title={copy.inJail} />}
          {!!p.bankruptRound && <span className="out-stamp">{copy.out}</span>}
        </div>
        <div className="p-main">
          <div className="nm">
            <span className="pl-title" title={p.name}>{p.name}</span>
            <span className="tags">
              {offline && <span className="badge dim">{copy.off}</span>}
              {p.party && <span className="badge blue">{copy.party}</span>}
              {p.stay && <span className="badge blue">{copy.stay}</span>}
            </span>
          </div>
          <div className="cash" ref={(c) => { cashEls[i] = c; }} title={money(p.cash)}>
            <span className="amt-full">{money(v)}</span>
            <span className="amt-short">{shortMoney(v)}</span>
          </div>
        </div>
        <div className="p-stats">
          <div className="worth" title={`${copy.netWorth} ${money(s.netWorth)}`}>
            <Icon n="worth" />
            <span className="amt-full">{money(s.netWorth)}</span>
            <span className="amt-short">{shortMoney(s.netWorth)}</span>
          </div>
          <div className="sub">
            <span title={copy.cities}><Icon n="city" />{s.cities}</span>
            {(hasInvestments || s.investments > 0) && <span title={copy.investments}><Icon n="invest" />{s.investments}</span>}
            {s.mortgaged > 0 && <span title={copy.mortgagedTooltip}><Icon n="lock" />{s.mortgaged}</span>}
          </div>
        </div>
      </div>
      <Clock i={i} />
    </div>
  );
}

function Players() {
  const S = useGame(), act = S.turnOrder[S.turnIndex], view = useCell(viewedPlayer), open = useCell(assetsOpen);
  return <aside id="players">{S.turnOrder.map((i) => <PCard key={i} i={i} on={i === act} viewing={open && view === i} />)}</aside>;
}

function TilePane() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const sel = useCell(selectedTile);
  if (sel < 0) return <div className="empty">{copy.chooseTile}<br />{copy.hoverTile}</div>;
  const t = tiles[sel], name = tileName(t.id, locale), ink = inkOn(t.color);
  return (
    <>
      <div className="hd" style={{ '--tone': hex(t.color), color: ink, '--hd-sh': inkShadowOn(ink) } as CSSProperties}>
        <span>
          <Flag tile={t.id} />
          <span className="tile-name" title={name}>{name}</span>
          {t.type === 'special-city' && <SpBadge title={copy.specialCityTooltip} />}
        </span>
        <small><TileSubtitle tile={t} compact /></small>
      </div>
      <div className="bd"><TileBody t={t} /></div>
    </>
  );
}

function TilePanel() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const open = useCell(tileOpen), sel = useCell(selectedTile);
  if (!open) {
    const t = sel >= 0 ? tiles[sel] : null;
    return (
      <button type="button" id="tile-tab" className="fold-tab box" title={copy.showTile} onClick={() => tileOpen.set(true)}>
        {t ? <><Flag tile={t.id} /><span>{tileName(t.id, locale)}</span></> : <><Icon n="city" /><span>{copy.tile}</span></>}
        <Icon n="right" />
      </button>
    );
  }
  return (
    <aside id="tile-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="city" />{copy.tile}</span>
        <button type="button" className="panel-fold" title={copy.collapseTile} onClick={() => tileOpen.set(false)}><Icon n="left" /></button>
      </div>
      <div id="pane-tile" className="pane"><TilePane /></div>
    </aside>
  );
}

// Newest first, as `S.log` is, with a heading per round.
function Log() {
  const locale = useLocale(), { ui: copy } = locale;
  const rounds: { round: number; lines: LogLine[] }[] = [];
  for (const line of useGame().log) {
    const last = rounds[rounds.length - 1];
    if (last?.round === line.round) last.lines.push(line); else rounds.push({ round: line.round, lines: [line] });
  }
  return (
    <div id="pane-log" className="pane">
      {rounds.map((r) => (
        <div className="log-round" key={r.round}>
          <div className="log-hd">{copy.roundHeading(r.round)}</div>
          {r.lines.map((l) => <div className="logline" key={l.id}><RichParts parts={locale.log(l.entry)} /></div>)}
        </div>
      ))}
    </div>
  );
}

function LogPanel() {
  const { ui: copy } = useLocale();
  const open = useCell(logOpen);
  if (!open) {
    return (
      <button type="button" id="log-tab" className="fold-tab box" title={copy.showLog} onClick={() => logOpen.set(true)}>
        <Icon n="left" /><Icon n="log" /><span>{copy.log}</span>
      </button>
    );
  }
  return (
    <aside id="log-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="log" />{copy.log}</span>
        <button type="button" className="panel-fold" title={copy.collapseLog} onClick={() => logOpen.set(false)}><Icon n="right" /></button>
      </div>
      <Log />
    </aside>
  );
}

type AssetBucket = 'cash' | 'dep' | 'lot';

interface AssetSlice {
  key: AssetBucket;
  value: number;
  pct: number;
  label: string;
  barCls: string;
  valCls: string;
}

const DONUT_SIZE = 120;
const DONUT_CENTER = DONUT_SIZE / 2;
const DONUT_OUTER_R = 57.2;
const DONUT_INNER_R = 38.6;
const DONUT_TONES: Record<AssetBucket | 'empty', { hi: string; mid: string; lo: string }> = {
  cash: { hi: '#9ef0bc', mid: '#44bd76', lo: '#217344' },
  dep: { hi: '#e0ccff', mid: '#9d7be6', lo: '#603fa8' },
  lot: { hi: '#a6e0ff', mid: '#4da3ff', lo: '#2b68d4' },
  empty: { hi: '#253359', mid: '#16203b', lo: '#0d1428' },
};
const DONUT_INK = '#070a12';

function sharePercents(values: readonly number[]): number[] {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => 0);
  const exact = values.map((v) => (Math.max(0, v) / total) * 100);
  const floors = exact.map((v) => Math.floor(v));
  const remainder = 100 - floors.reduce((sum, v) => sum + v, 0);
  const order = exact.map((v, index) => ({ index, frac: v - floors[index] })).sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < remainder; i++) floors[order[i].index]++;
  return floors;
}

function visualArcs(slices: readonly { key: AssetBucket; value: number }[]): { key: AssetBucket; start: number; end: number }[] {
  const active = slices.filter((s) => s.value > 0);
  if (!active.length) return [];
  const total = active.reduce((sum, s) => sum + s.value, 0);
  const minShare = 0.035; // keep tiny non-zero slices legible on the pixel grid
  const raw = active.map((s) => s.value / total);
  const small = raw.reduce((sum, f) => sum + (f < minShare ? minShare : 0), 0);
  const largeSum = raw.reduce((sum, f) => sum + (f >= minShare ? f : 0), 0);
  const shares = raw.map((f) => (f < minShare ? minShare : largeSum > 0 ? (f / largeSum) * (1 - small) : 1 / active.length));
  let cursor = 0;
  return active.map((s, index) => {
    const start = cursor;
    cursor = index === active.length - 1 ? 1 : cursor + shares[index];
    return { key: s.key, start, end: cursor };
  });
}

function rasterizeDonut(slices: readonly { key: AssetBucket; value: number }[]) {
  const N = DONUT_SIZE, C = DONUT_CENTER, R = DONUT_OUTER_R, r = DONUT_INNER_R;
  const arcs = visualArcs(slices);
  const boundaries = arcs.length > 1 ? arcs.map((a) => a.start * Math.PI * 2) : [];
  const ringMask = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x + 0.5 - C, y + 0.5 - C);
      if (d >= r && d <= R) ringMask[y * N + x] = 1;
    }
  }
  const isRing = (x: number, y: number) => x >= 0 && x < N && y >= 0 && y < N && ringMask[y * N + x] === 1;
  const hasRingNeighbor = (x: number, y: number) => isRing(x - 1, y) || isRing(x + 1, y) || isRing(x, y - 1) || isRing(x, y + 1);
  const layers: Record<string, Record<string, string>> = { base: {}, empty: {}, cash: {}, dep: {}, lot: {} };
  const appendRun = (layer: string, color: string, x: number, y: number, len: number) => {
    layers[layer][color] = (layers[layer][color] || '') + `M${x} ${y}h${len}v1h-${len}z`;
  };
  for (let y = 0; y < N; y++) {
    let runLayer = '', runColor = '', runStart = 0, runLen = 0;
    const flush = () => {
      if (runLen > 0) appendRun(runLayer, runColor, runStart, y, runLen);
      runLayer = '';
      runColor = '';
      runLen = 0;
    };
    for (let x = 0; x < N; x++) {
      const dx = x + 0.5 - C, dy = y + 0.5 - C, d = Math.hypot(dx, dy);
      let layer = '', color = '';
      if (ringMask[y * N + x]) {
        let onSeam = false;
        for (const b of boundaries) {
          const rx = Math.sin(b), ry = -Math.cos(b);
          if (dx * rx + dy * ry > 0) {
            const signedPerp = dx * ry - dy * rx;
            if (signedPerp > -0.5 && signedPerp <= 0.5) { onSeam = true; break; }
          }
        }
        if (onSeam) {
          layer = 'base';
          color = DONUT_INK;
        } else {
          let bucket: AssetBucket | 'empty' = 'empty';
          if (arcs.length) {
            const u = ((Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
            bucket = (arcs.find((a) => u >= a.start && u < a.end) ?? arcs[arcs.length - 1]).key;
          }
          const tone = DONUT_TONES[bucket];
          const litOut = (-0.42 * dx - 0.91 * dy) / d;
          if (d > R - 1.85) color = litOut > 0.22 ? tone.hi : litOut < -0.22 ? tone.lo : tone.mid;
          else if (d < r + 1.85) color = -litOut > 0.22 ? tone.hi : -litOut < -0.22 ? tone.lo : tone.mid;
          else color = tone.mid;
          layer = bucket;
        }
      } else if (hasRingNeighbor(x, y)) {
        layer = 'base';
        color = DONUT_INK;
      }
      if (layer && layer === runLayer && color === runColor) {
        runLen++;
      } else {
        flush();
        if (layer) { runLayer = layer; runColor = color; runStart = x; runLen = 1; }
      }
    }
    flush();
  }
  return {
    base: Object.entries(layers.base),
    segments: (['empty', 'cash', 'dep', 'lot'] as const)
      .map((key) => ({ key, paths: Object.entries(layers[key]) }))
      .filter((seg) => seg.paths.length > 0),
  };
}

function PixelDonut({ slices, hovered, onHover }: {
  slices: readonly AssetSlice[]; hovered: AssetBucket | null; onHover(bucket: AssetBucket | null): void;
}) {
  const sig = slices.map((s) => `${s.key}:${Math.max(0, Math.round(s.value))}`).join('|');
  const { base, segments } = useMemo(() => rasterizeDonut(slices), [sig]);
  const active = hovered ? slices.find((s) => s.key === hovered) ?? null : null;
  return (
    <div className="as-donut" onPointerLeave={() => onHover(null)}>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`} width={DONUT_SIZE} height={DONUT_SIZE} shapeRendering="crispEdges">
        <g>{base.map(([fill, d], index) => <path key={index} fill={fill} d={d} />)}</g>
        {segments.map((seg) => {
          const interactive = seg.key !== 'empty';
          const bucket = interactive ? seg.key as AssetBucket : null;
          const cls = interactive ? `as-donut-seg${hovered === bucket ? ' active' : hovered ? ' dim' : ''}` : undefined;
          return (
            <g key={seg.key} className={cls} onPointerEnter={bucket ? () => onHover(bucket) : undefined}>
              {seg.paths.map(([fill, d], index) => <path key={index} fill={fill} d={d} />)}
            </g>
          );
        })}
      </svg>
      {active && (
        <div className="as-donut-center">
          <b className={`as-donut-pct ${active.valCls}`}>{active.pct}%</b>
          <span className="as-donut-lbl">{active.label}</span>
        </div>
      )}
    </div>
  );
}

function AssetsSheet() {
  const match = useMatch(), { tiles, maxLevel } = match.board;
  const hasBank = match.board.kindAt('bank') >= 0;
  const hasInvestments = tiles.some((t) => t.type === 'investment');
  const locale = useLocale(), { ui: copy } = locale;
  const S = useGame(), open = useCell(assetsOpen), view = useCell(viewedPlayer), room = useCell(session).room;
  const [hoveredBucket, setHoveredBucket] = useState<AssetBucket | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') assetsOpen.set(false); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => { setHoveredBucket(null); }, [open, view]);
  if (!open) return null;
  const pi = view >= 0 && S.players[view] ? view : (G.myPlayer >= 0 ? G.myPlayer : S.turnOrder[0]);
  const p = S.players[pi], st = statsOf(pi);
  const seat = room?.seats.find((x) => x.playerIndex === pi);
  const offline = seat?.online === false;
  const mine = Object.entries(S.ownedByTile).filter(([, o]) => o.owner === pi).map(([k, o]) => [tiles[+k], o] as const);
  const regions = [...new Set([null, ...mine.map(([t]) => t.region)])];
  const groups = regions.flatMap((region) => {
    const items = mine.filter(([t]) => t.region === region);
    if (!items.length) return [];
    return [{ region, items, mono: Boolean(region && items.some(([t]) => monopolyBonusOf(t) > 0)) }];
  });
  const totalEarned = mine.reduce((sum, [, o]) => sum + (o.earnedCash ?? 0), 0);
  const rank = p.bankruptRound
    ? ranking(S, match).findIndex((r) => r.player === pi) + 1
    : 1 + S.players.filter((other, index) => index !== pi && !other.bankruptRound && statsOf(index).netWorth > st.netWorth).length;
  const showDeposit = hasBank || !!p.deposit;
  const depositValue = showDeposit ? st.deposit : 0;
  const positiveCash = Math.max(0, p.cash);
  const rawSlices = [
    { key: 'cash' as const, value: positiveCash, displayValue: p.cash, label: copy.cash, barCls: 'b-cash', valCls: 'cash-val' },
    ...(showDeposit ? [{ key: 'dep' as const, value: depositValue, displayValue: st.deposit, label: copy.deposit, barCls: 'b-dep', valCls: 'deposit' }] : []),
    { key: 'lot' as const, value: st.propertyValue, displayValue: st.propertyValue, label: copy.lots, barCls: 'b-lot', valCls: 'lots-val' },
  ];
  const roundedPcts = sharePercents(rawSlices.map((s) => s.value));
  const slices: AssetSlice[] = rawSlices.map((s, index) => ({
    key: s.key,
    value: s.displayValue,
    pct: roundedPcts[index],
    label: s.label,
    barCls: s.barCls,
    valCls: s.valCls,
  }));
  const hasTags = pi === G.myPlayer || !!seat?.bot || offline || p.jail || p.party || p.stay || !!p.bankruptRound;
  const investmentsGroup = groups.find((g) => g.region === null) ?? null;
  const regionGroups = groups.filter((g) => g.region !== null);
  // Balance region cards across two columns by estimated height (header + rows) so neither column leaves a tall void.
  const regionCols: [typeof regionGroups, typeof regionGroups] = [[], []];
  const colWeight = [0, 0];
  for (const group of regionGroups) {
    const col = colWeight[0] <= colWeight[1] ? 0 : 1;
    regionCols[col].push(group);
    colWeight[col] += 1.45 + group.items.length;
  }
  const renderGroup = ({ region, items, mono }: (typeof groups)[number]) => {
    const grpColor = region ? REGION_COLORS[region] : items[0][0].color;
    const hdInk = inkOn(grpColor);
    return (
      <div className="as-grp" key={region ?? 'inv'}>
        <div className="as-grp-hd" style={{ '--tone': hex(grpColor), color: hdInk, '--hd-sh': inkShadowOn(hdInk) } as CSSProperties}>
          <span className="as-grp-name">
            <span className="as-grp-label">{region ? locale.regions[region].toUpperCase() : copy.investmentsHeading}</span>
            {mono && <span className="monopoly-plaque">{copy.monopolyBadge}</span>}
          </span>
          <span className="as-earned-hd">{copy.earned}</span>
        </div>
        <div className="as-list">
          {items.map(([t, o]) => (
            <div className="item" key={t.i} data-tile={t.i} onClick={() => { lookAtTile(t.i); assetsOpen.set(false); }}>
              <Flag tile={t.id} />
              <span className="grow">{tileName(t.id, locale)}</span>
              {o.mortgaged && <span className="pill red">{copy.mortgageBadge}</span>}
              {t.type !== 'investment' && <Pips n={o.level} max={maxLevel(t) || 1} />}
              <b className={`as-earned ${o.earnedCash ? 'good' : 'dim'}`}>{signedMoney(o.earnedCash ?? 0)}</b>
            </div>
          ))}
        </div>
      </div>
    );
  };
  return (
    <>
      <div id="assets-backdrop" onClick={() => assetsOpen.set(false)} />
      <section id="assets-sheet" className={`box${p.bankruptRound ? ' out' : ''}`} style={{ '--pc': hex(p.color) } as CSSProperties}>
        <div className="as-hd">
          <span className="panel-title">{copy.portfolioHeading}</span>
          <button type="button" className="panel-fold" title={copy.closePortfolio} onClick={() => assetsOpen.set(false)}><Icon n="close" /></button>
        </div>

        <div className="as-split">
          <aside className="as-side">
            <div className="as-who">
              <div className="face-wrap">
                <Face color={p.color} z={3} />
                {p.jail && <i className="jail-bars" title={copy.inJail} />}
                {!!p.bankruptRound && <span className="out-stamp">{copy.out}</span>}
              </div>
              <div className="as-id">
                <div className="as-name-row">
                  <b title={p.name}>{p.name}</b>
                  <span className={`pill as-rank${rank === 1 && !p.bankruptRound ? ' gold' : ''}`}>#{rank}</span>
                </div>
                {hasTags && (
                  <div className="tags">
                    {pi === G.myPlayer && <span className="badge cyan">{copy.you}</span>}
                    {seat?.bot && <span className="badge dim">{copy.bot}</span>}
                    {offline && <span className="badge dim">{copy.off}</span>}
                    {p.jail && <span className="badge">{copy.jail}</span>}
                    {p.party && <span className="badge blue">{copy.party}</span>}
                    {p.stay && <span className="badge blue">{copy.stay}</span>}
                    {!!p.bankruptRound && <span className="badge">{copy.bankruptRound(p.bankruptRound)}</span>}
                  </div>
                )}
              </div>
            </div>

            <i className="as-sep" />

            <div className="as-wealth">
              <div className="as-sec-hd">
                <span className="as-sec-lbl">{copy.portfolioNetWorth}</span>
                <b className="as-hd-worth" title={money(st.netWorth)}>{money(st.netWorth)}</b>
              </div>
              <div className="as-donut-stage">
                <PixelDonut slices={slices} hovered={hoveredBucket} onHover={setHoveredBucket} />
              </div>
              <div className="as-metrics">
                {slices.map((s) => (
                  <div
                    key={s.key}
                    className={`as-metric${s.value > 0 ? ' interactive' : ''}${hoveredBucket === s.key ? ' active' : ''}`}
                    onPointerEnter={s.value > 0 ? () => setHoveredBucket(s.key) : undefined}
                    onPointerLeave={() => setHoveredBucket(null)}
                  >
                    <i className={`dot ${s.barCls}`} />
                    <span className="as-metric-name">{s.label}</span>
                    <span className="as-metric-pct">{s.pct}%</span>
                    <b className={s.valCls}>{money(s.value)}</b>
                  </div>
                ))}
              </div>
            </div>

            <i className="as-sep" />

            <div className="as-holdings">
              <div className="as-sec-hd">
                <span className="as-sec-lbl">{copy.portfolioTotalEarned}</span>
                <b className={`as-hd-earned ${totalEarned > 0 ? 'good' : 'dim'}`}>{signedMoney(totalEarned)}</b>
              </div>
              <div className="as-stat-grid">
                <div className="as-stat">
                  <div className="as-stat-num"><Icon n="city" /><b>{st.cities}</b></div>
                  <span className="as-stat-lbl">{copy.cities}</span>
                </div>
                {(hasInvestments || st.investments > 0) && (
                  <div className="as-stat">
                    <div className="as-stat-num"><Icon n="invest" /><b>{st.investments}</b></div>
                    <span className="as-stat-lbl">{copy.investments}</span>
                  </div>
                )}
                <div className="as-stat">
                  <div className="as-stat-num"><Icon n="lock" /><b className={st.mortgaged > 0 ? 'bad' : undefined}>{st.mortgaged}</b></div>
                  <span className="as-stat-lbl">{copy.mortgagedTooltip}</span>
                </div>
              </div>
            </div>
          </aside>

          <div className="as-body">
            {!mine.length ? <div className="empty">{copy.noProperties}</div> : (
              <div className="as-stack">
                {investmentsGroup && renderGroup(investmentsGroup)}
                {regionGroups.length === 1 && renderGroup(regionGroups[0])}
                {regionGroups.length > 1 && (
                  <div className="as-cols">
                    <div className="as-col">{regionCols[0].map((g) => renderGroup(g))}</div>
                    <div className="as-col">{regionCols[1].map((g) => renderGroup(g))}</div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

function Actions() {
  const { ui: copy } = useLocale();
  const S = useGame();
  const chip = useCell(lastRoll), btn = useCell(actionBtn), aside = useCell(cardsSetAside), waiting = useCell(waitingFor), who = waiting >= 0 ? S.players[waiting] : null;
  const me = G.myPlayer, spectating = me < 0 && !S.over, bankrupt = me >= 0 && !S.over && !!S.players[me].bankruptRound;
  return (
    <footer id="actions">
      {chip && <div className="dice-chip box"><Die v={chip[0]} /><Die v={chip[1]} /><span>= {chip[0] + chip[1]}</span></div>}
      {btn && <button className="btn big primary" onClick={btn.click}>{copy[btn.action]}{btn.spaceShortcut && <> <kbd>{copy.space}</kbd></>}</button>}
      {aside && <button className="btn big primary" onClick={() => cardsSetAside.set(false)}>{copy.showCard} <kbd>{copy.space}</kbd></button>}
      {(spectating || bankrupt || who) && (
        <div className="status-row">
          {spectating && <div className="status-chip box">{copy.spectatingMode}</div>}
          {bankrupt && <div className="status-chip box">{copy.spectating(S.players[me].bankruptRound)}</div>}
          {who && <div className="status-chip box"><RichParts parts={copy.waitingFor(waiting)} /></div>}
        </div>
      )}
    </footer>
  );
}

function DeedHand() {
  const match = useMatch(), { tiles, maxLevel } = match.board;
  const locale = useLocale(), { ui: copy } = locale;
  const S = useGame(), view = useCell(viewedPlayer);
  const investmentKinds = Object.keys(match.balance.investment.prices);
  const trackRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const meLive = G.myPlayer >= 0 && !S.players[G.myPlayer]?.bankruptRound;
  const owner = meLive ? G.myPlayer : (view >= 0 && !S.players[view]?.bankruptRound ? view : S.turnOrder[S.turnIndex]);
  const mine = Object.entries(S.ownedByTile)
    .filter(([, o]) => o.owner === owner)
    .map(([k, o]) => [tiles[+k], o] as const)
    .sort(([a], [b]) => {
      const rank = (t: typeof a) => (t.type === 'investment' ? 1 : 0);
      const rankDiff = rank(a) - rank(b);
      if (rankDiff) return rankDiff;
      if (a.type === 'investment' && b.type === 'investment') {
        return investmentKinds.indexOf(a.kind) - investmentKinds.indexOf(b.kind) || a.i - b.i;
      }
      return a.i - b.i;
    });
  const n = mine.length;
  const overlap = n <= 6 ? 8 : Math.max(-56, 8 - (n - 6) * 8);
  const push = Math.max(12, -overlap + 8);

  useEffect(() => {
    const el = trackRef.current, row = rowRef.current;
    if (!el || !row) return;
    // Measure row.offsetWidth (+ track horizontal padding) rather than el.scrollWidth so hover translateX never triggers false overflow.
    const contentWidth = () => {
      const cs = getComputedStyle(el);
      return row.offsetWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    };
    const sync = () => setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < contentWidth() - 2 });
    const onWheel = (e: WheelEvent) => {
      if (contentWidth() <= el.clientWidth + 2) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft += d;
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', sync); el.removeEventListener('wheel', onWheel); ro.disconnect(); };
  }, [n, overlap]);

  if (!n) return null;
  const nudge = (dir: number) => trackRef.current?.scrollBy({ left: dir * 240, behavior: 'smooth' });
  const overflow = edges.left || edges.right;
  return (
    <div id="hand" className={overflow ? 'overflow' : undefined} style={{ '--overlap': `${overlap}px`, '--push': `${push}px` } as CSSProperties}>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.left} title={copy.scrollLeft} onClick={() => nudge(-1)}><Icon n="left" /></button>}
      <div className="hand-track" ref={trackRef}>
        <div className="hand-row" ref={rowRef}>
          {mine.map(([t, o]) => {
            const rent = cityRentsOf(t);
            const spVal = t.type === 'special-city' ? specialValue(t.id, o.level) : null;
            const invGroup = t.type === 'investment' ? tiles.filter((x) => x.kind === t.kind) : null;
            const invOwned = invGroup ? invGroup.filter((x) => S.ownedByTile[x.i]?.owner === owner).length : 0;
            const hdInk = inkOn(t.color);
            return (
              <button
                key={t.i}
                type="button"
                className={`deed${o.mortgaged ? ' mort' : ''}${rent?.monopoly ? ' mono' : ''}`}
                style={{ '--tone': hex(t.color), '--hd-ink': hdInk, '--hd-sh': inkShadowOn(hdInk) } as CSSProperties}
                onClick={() => lookAtTile(t.i)}
              >
                <div className="deed-hd">
                  <Flag tile={t.id} />
                  <span>{tileName(t.id, locale)}</span>
                </div>
                <div className="deed-bd">
                  {(t.type === 'city' || t.type === 'special-city') && (
                    <>
                      <div className="deed-k">{locale.regions[t.region]}</div>
                      <div className="deed-v">{rent ? money(rent.rents[o.level]) : spVal}</div>
                      <div className="deed-pips"><Pips n={o.level} max={maxLevel(t) || 1} /></div>
                      <div className="deed-val">{copy.deedValue(lotValue(t, o))}</div>
                    </>
                  )}
                  {t.type === 'investment' && (
                    <>
                      <div className="deed-k">{locale.investments[t.kind].label}</div>
                      <div className="deed-v">{invOwned}/{invGroup!.length}</div>
                      <div className="deed-bar"><i style={{ width: `${(invOwned / invGroup!.length) * 100}%` }} /></div>
                      <div className="deed-val">{money(t.price)}</div>
                    </>
                  )}
                </div>
                {o.mortgaged && <div className="deed-mort">{copy.mortgageBadge}</div>}
              </button>
            );
          })}
        </div>
      </div>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.right} title={copy.scrollRight} onClick={() => nudge(1)}><Icon n="right" /></button>}
    </div>
  );
}

const CAMS = [['in', 'plus'], ['out', 'minus'], ['follow', 'focus'], ['map', 'globe']] as const;

export function Hud() {
  const live = useCell(hudLive);
  if (!live) return null;
  return (
    <div id="hud">
      <div id="top-hud">
        <Topbar />
        <Players />
        <Sysbar />
      </div>
      <TilePanel />
      <LogPanel />
      <AssetsSheet />
      <Actions />
      <DeedHand />
    </div>
  );
}

export function Tip() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const t = useCell(hoveredTileTip);
  const tipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!t || !el) return;
    el.style.left = '0px';
    el.style.top = '0px';
    const w = el.offsetWidth, h = el.offsetHeight;
    const pad = 8, aboveGap = 16, sideRight = 56, sideLeft = 32;
    const aboveTop = t.y - h - aboveGap;
    let left: number, top: number;
    if (aboveTop >= pad) {
      // Place above the cursor hotspot (y=0 on our custom cursors) so enlarged OS pointers never cover the label.
      left = Math.max(pad, Math.min(t.x - w / 2, innerWidth - w - pad));
      top = aboveTop;
    } else {
      top = Math.max(pad, Math.min(t.y, innerHeight - h - pad));
      left = t.x + sideRight + w <= innerWidth - pad ? t.x + sideRight : Math.max(pad, t.x - w - sideLeft);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  });
  if (!t || !G.S) return null;
  const S = G.S, tile = tiles[t.tile], o = S.ownedByTile[t.tile], p = o && S.players[o.owner];
  return (
    <div id="tip" ref={tipRef} className="box">
      <b><Named tile={tile.id} /></b>{tile.type !== 'public' && <span className="tip-price">{money(tile.price)}</span>}
      {p && <><br /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b> {'\u00B7'} {locale.levels[o.level]}{o.mortgaged && copy.mortgageSuffix}</>}
    </div>
  );
}

export function Overlays() {
  const { toast } = useLocale();
  const ts = useCell(toasts), fs = useCell(floats), cs = useCell(cards), aside = useCell(cardsSetAside);
  return (
    <>
      <div id="toasts">{ts.map((t) => {
        const { tone, parts } = toast(t.data);
        return <div key={t.id} className={`toast box ${tone}`}><RichParts parts={parts} /></div>;
      })}</div>
      <div id="floats">{fs.map((f) => <div key={f.id} className={`float ${f.cls}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}</div>
      <div id="modals" hidden={aside}>{cs.map((c) => <Fragment key={c.key}>{c.node}</Fragment>)}</div>
    </>
  );
}

export function Narrow() {
  const { ui: copy } = useLocale();
  const fs = useCell(fullscreen);
  return (
    <div id="narrow">
      <div className="card box">
        <div className="hd"><span>{copy.widerScreen}</span></div>
        <div className="bd"><div className="note">{copy.widerScreenNote}</div></div>
        <div className="ft">{!fs && document.fullscreenEnabled && <button className="btn primary" onClick={() => fullscreen.set(true)}>{copy.fullscreenButton} <kbd>{copy.fullscreenKey}</kbd></button>}</div>
      </div>
    </div>
  );
}
