import { Fragment, useMemo, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { COUNTRY, PLAYER_DEFS, type Tile, type TileId } from '../../shared/catalog';
import { playVolumePreview } from '../audio';
import { ICONS, PAL, dieRows, faceRows, facePal, hex, svgParts, type Pal } from '../render/art';
import { FLAG_PAL, flagRows } from '../render/flags';
import { badgeRows, spBadgeRows } from '../render/badges';
import { G, fullscreen, setSoundVolume, soundMuted, soundVolume, toggleSoundMute, useCell, useMatch } from '../store';

import { LOCALES, locale, setLocale, signedMoney, tileName, useLocale, type RichText } from '../i18n';

function Sprite({ rows, cls = '', pal = PAL, z = 1 }: { rows: string[]; cls?: string; pal?: Pal; z?: number }) {
  const { w, h, paths } = useMemo(() => svgParts(rows, pal), [rows, pal]);
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className={cls} viewBox={`0 0 ${w} ${h}`} width={w * z} height={h * z} shapeRendering="crispEdges">
      {paths.map(([f, d], k) => <path key={k} fill={f} d={d} />)}
    </svg>
  );
}
export const Icon = ({ n, z = 1 }: { n: string; z?: 1 | 2 }) => <Sprite rows={ICONS[n]} cls="ic" z={z} />;
export function FullBtn({ corner }: { corner?: boolean }) {
  const { ui: copy } = useLocale();
  const fs = useCell(fullscreen);
  if (!document.fullscreenEnabled) return null;
  return <button className={`btn sm${corner ? ' corner' : ''}`} id="btn-full" title={fs ? copy.exitFullscreenTooltip : copy.fullscreenTooltip} onClick={() => fullscreen.set(!fs)}><Icon n={fs ? 'shrink' : 'full'} /></button>;
}
export function LangBtn() {
  const { ui: copy } = useLocale();
  const current = useCell(locale);
  const next = LOCALES.find((item) => item.id !== current) ?? LOCALES[0];
  return <button className="btn sm lang-btn" id="btn-lang" title={copy.switchLanguageTooltip} onClick={() => setLocale(next.id)}>{next.short}</button>;
}
export function LangRow() {
  const { ui: copy } = useLocale();
  const current = useCell(locale);
  return (
    <div className="field">
      <label>{copy.language}</label>
      <div className="seg" role="group" aria-label={copy.language}>
        {LOCALES.map((item) => (
          <button key={item.id} className={current === item.id ? 'on' : ''} aria-pressed={current === item.id} onClick={() => setLocale(item.id)}>{item.label}</button>
        ))}
      </div>
    </div>
  );
}
export function SoundBtn({ corner }: { corner?: boolean }) {
  const { ui: copy } = useLocale();
  const muted = useCell(soundMuted), volume = useCell(soundVolume);
  const off = muted || volume <= 0;
  const toggle = () => { toggleSoundMute(); if (!soundMuted.get()) playVolumePreview(); };
  return <button className={`btn sm${corner ? ' corner' : ''}`} id="btn-sound" title={off ? copy.unmuteSound : copy.muteSound} onClick={toggle}><Icon n={off ? 'mute' : 'sound'} /></button>;
}
export function Slider({ value, min, max, step, keyStep = step, label, valueText, muted, onChange }: {
  value: number; min: number; max: number; step: number; keyStep?: number; label: string; valueText?: string; muted?: boolean; onChange(value: number): void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const pct = ((value - min) / (max - min)) * 100;
  const set = (v: number) => onChange(Math.max(min, Math.min(max, min + Math.round((v - min) / step) * step)));
  const seek = (clientX: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    set(min + ((clientX - r.left) / r.width) * (max - min));
  };
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seek(e.clientX);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e.clientX);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); set(value - keyStep); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); set(value + keyStep); }
    else if (e.key === 'Home') { e.preventDefault(); set(min); }
    else if (e.key === 'End') { e.preventDefault(); set(max); }
  };
  return (
    <div ref={trackRef} className={`slider${muted ? ' muted' : ''}`} role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={valueText} onPointerDown={onDown} onPointerMove={onMove} onKeyDown={onKey}>
      <i style={{ width: `${pct}%` }} />
      <b style={{ left: `${pct}%` }} />
    </div>
  );
}
export function VolumeRow() {
  const { ui: copy } = useLocale();
  const muted = useCell(soundMuted), volume = useCell(soundVolume);
  const changed = useRef(false);
  const off = muted || volume <= 0;
  const pct = off ? 0 : Math.round(volume * 100);
  const apply = (percent: number) => {
    setSoundVolume(percent / 100);
    if (off || soundVolume.get() !== volume) changed.current = true;
  };
  const preview = () => {
    if (changed.current && !soundMuted.get() && soundVolume.get() > 0) playVolumePreview();
    changed.current = false;
  };
  return (
    <div className="vol-row" onPointerUp={preview} onKeyUp={preview} onPointerCancel={() => { changed.current = false; }}>
      <SoundBtn />
      <Slider value={pct} min={0} max={100} step={1} keyStep={5} label={copy.soundVolume} muted={off} onChange={apply} />
      <span className={`vol-val${off ? ' dim' : ''}`}>{off ? copy.mute : `${pct}%`}</span>
    </div>
  );
}
export function Face({ color, z = 2 }: { color: number; z?: 1 | 2 | 3 }) {
  const [rows, pal] = useMemo(() => { const i = Math.max(0, PLAYER_DEFS.findIndex((p) => p.color === color)); return [faceRows(i), facePal(color, i)] as const; }, [color]);
  return <Sprite rows={rows} cls="face" pal={pal} z={z} />;
}
const FLAGS = new Map<string, string[]>();
export function Flag({ tile, z = 1 }: { tile: TileId; z?: number }) {
  const code = COUNTRY[tile];
  const key = code ?? tile;
  if (!FLAGS.has(key)) {
    const rows = code ? flagRows(code) : badgeRows(tile);
    if (!rows) return null;
    FLAGS.set(key, rows);
  }
  return <Sprite rows={FLAGS.get(key)!} cls="flag" pal={FLAG_PAL} z={z} />;
}
let spBadgeCache: string[] | null = null;
export function SpBadge({ title, z = 1 }: { title?: string; z?: number }) {
  spBadgeCache ??= spBadgeRows();
  return <span className="tile-sp" title={title}><Sprite rows={spBadgeCache} cls="flag" pal={FLAG_PAL} z={z} /></span>;
}
export function Named({ tile, z }: { tile: TileId; z?: number }) {
  const copy = useLocale();
  return <><Flag tile={tile} z={z} />{tileName(tile, copy)}</>;
}

export function TileSubtitle({ tile, compact = false }: { tile: Tile; compact?: boolean }) {
  const copy = useLocale();
  switch (tile.type) {
    case 'city': return copy.regions[tile.region];
    case 'special-city': return compact ? copy.regions[tile.region] : <><Icon n="star" /> {copy.ui.special} {'\u00B7'} {copy.regions[tile.region]}</>;
    case 'investment': return copy.investments[tile.kind].label;
    case 'public': return copy.ui.publicTile;
  }
}

export function Die({ v, cls = '', n = 16, z = 2 }: { v: number; cls?: string; n?: number; z?: 1 | 2 }) {
  const rows = useMemo(() => dieRows(v, n), [v, n]);
  return <div className={`die ${cls}`}><Sprite rows={rows} z={z} /></div>;
}

export function RichParts({ parts, z, MoneyTag = 'b' }: { parts: RichText; z?: number; MoneyTag?: 'b' | 'span' }) {
  const { tiles } = useMatch().board;
  return <>{parts.map((part, index) => {
    if (typeof part === 'string') return part;
    switch (part.k) {
      case 'player': {
        const player = G.S?.players[part.player] ?? PLAYER_DEFS[part.player];
        return part.plain ? player.name : <b key={index} className="pl-ref" style={{ '--pc': hex(player.color) } as CSSProperties}>{player.name}</b>;
      }
      case 'tile': {
        const name = <Named tile={tiles[part.tile].id} z={z} />;
        return part.bold ? <b key={index}>{name}</b> : <Fragment key={index}>{name}</Fragment>;
      }
      case 'bold': return <b key={index} className={part.tone}>{part.text}</b>;
      case 'signedMoney': return <MoneyTag key={index} className={part.amount > 0 ? 'good' : part.amount < 0 ? 'bad' : ''}>{signedMoney(part.amount)}</MoneyTag>;
    }
  })}</>;
}

export const Rows = ({ a }: { a: [ReactNode, ReactNode, string?][] }) => (
  <div className="rows">{a.map(([k, v, c = ''], i) => <div className={`row ${c}`} key={i}><span>{k}</span><b>{v}</b></div>)}</div>
);
export const Pips = ({ n, max }: { n: number; max: number }) => <span className="lv">{[...Array(max)].map((_, i) => <i key={i} className={i < n ? 'on' : ''} />)}</span>;
