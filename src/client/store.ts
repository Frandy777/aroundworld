import type { ReactNode } from 'react';
import type { Tile } from '../shared/catalog';
import { DEFAULT_MATCH, type MatchRuntime } from '../shared/match';
import type { RoomInfo } from '../shared/protocol';
import { hasMonopoly, stats } from '../shared/state';
import type { Answer, GameState, ToastData } from '../shared/types';

import { cell, useCell, type Cell } from './cell';
import {
  QUALITY_PRESETS,
  matchQualityPreset,
  readStoredQuality,
  writeStoredQuality,
  type QualityPreset,
  type QualitySettings,
} from './render/quality';

export { cell, useCell, type Cell } from './cell';

// ---- Session: where this client is ----
export type View = 'title' | 'lobby' | 'game';
export const session = cell<{ view: View; room: RoomInfo | null }>({ view: 'title', room: null });

// ---- Game: what is on screen. The director plays the server's events into `S`, so it trails the real game by whatever is still animating.
// It is mutated in place; `bump` tells the components that show it. A component that shows the game reads it with `useGame`: `state()` does not
// subscribe, so what reads it only changes when something else happens to render it. ----
export const G = {
  S: null as GameState | null,
  myPlayer: -1,
};
const version = cell(0);
export const bump = () => version.set(version.get() + 1);
export const useGame = () => { useCell(version); return G.S as GameState; };
export const state = () => G.S as GameState;

// A player's `stats`, kept until ownership or cash changes (`bumpAssets`): a card draws again every frame while its cash rolls
let cachedPlayerStats: ReturnType<typeof stats>[] = [];
export const activeMatch = cell<MatchRuntime>(DEFAULT_MATCH);
export const currentMatch = () => activeMatch.get();
export const useMatch = () => useCell(activeMatch);
export function setActiveMatch(match: MatchRuntime) {
  if (match.cacheKey === currentMatch().cacheKey) return;
  cachedPlayerStats = [];
  activeMatch.set(match);
}

export const statsOf = (i: number) => (cachedPlayerStats[i] ??= stats(state(), i, currentMatch()));
export const bumpAssets = () => { cachedPlayerStats = []; bump(); };

export function monopolyBonusOf(tile: Tile) {
  const match = currentMatch();
  return tile.type === 'city' && hasMonopoly(state(), tile, match) ? match.balance.city.monopolyRentBonus : 0;
}

export function cityRentsOf(tile: Tile) {
  if (tile.type !== 'city') return null;
  const bonus = monopolyBonusOf(tile), base = currentMatch().board.cityRent(tile);
  return { monopoly: bonus > 0, rents: bonus ? base.map((rent) => Math.round(rent * (1 + bonus))) : base };
}

// ---- The rest of the screen: a cell each, so a change wakes only the parts that show it, not everything that shows the game ----
export interface Button { action: 'rollDice' | 'endTurn'; click(): void; spaceShortcut?: boolean; submitAnswer?(value: Answer): void } // submitAnswer: the question behind the button takes other answers too (the roll question: the dev panel's commands)
export const hudLive = cell(false); // true once the turn order is settled
export const stageOnly = cell(false); // dev: hide the screen's chrome so the 3D board stands alone
export const selectedTile = cell(-1);
export const viewedPlayer = cell(-1);
export const tileOpen = cell(true); // both dock panels start expanded
export const logOpen = cell(true);
export const assetsOpen = cell(false);
export const lastRoll = cell<[number, number] | null>(null);
export const actionBtn = cell<Button | null>(null);
export const waitingFor = cell(-1);
export const paused = cell(false); // dev: the room froze its question clocks (a `paused` event) — gauges and card timers stand still, the game still takes answers
export const countdown = cell<{ player: number; totalMs: number; remainingMs: number; expiresAt: number } | null>(null);

// ---- Preferences: this client's own, kept in localStorage ----
const FOCUS_KEY = 'autoFocus';
export const autoFocus = cell(localStorage.getItem(FOCUS_KEY) !== 'false'); // the view goes to the player whose turn begins (mine too); on unless turned off
autoFocus.sub(() => localStorage.setItem(FOCUS_KEY, String(autoFocus.get())));
const VOLUME_KEY = 'soundVolume', MUTED_KEY = 'soundMuted';
const readVolume = () => {
  const raw = Number(localStorage.getItem(VOLUME_KEY));
  return localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.7;
};
export const soundVolume = cell(readVolume());
soundVolume.sub(() => localStorage.setItem(VOLUME_KEY, String(soundVolume.get())));
export const soundMuted = cell(localStorage.getItem(MUTED_KEY) === 'true');
soundMuted.sub(() => localStorage.setItem(MUTED_KEY, String(soundMuted.get())));
export function setSoundVolume(volume: number) {
  const clamped = Math.min(1, Math.max(0, Math.round(volume * 20) / 20));
  soundVolume.set(clamped);
  soundMuted.set(clamped <= 0);
}
export function toggleSoundMute() {
  if (soundMuted.get()) {
    if (soundVolume.get() <= 0) soundVolume.set(0.5);
    soundMuted.set(false);
  } else {
    soundMuted.set(true);
  }
}

const storedQuality = readStoredQuality();
let qualityManual = storedQuality?.manual ?? false;
let qualityCalibrated = storedQuality?.calibrated ?? false;
let qualityDevOverride = false;
export const graphicsQuality = cell<QualitySettings>(storedQuality ? { ...storedQuality.settings } : { ...QUALITY_PRESETS.high });
export const savedCustomQuality = cell<QualitySettings | null>(storedQuality?.custom ? { ...storedQuality.custom } : null);

function persistQuality() {
  if (qualityDevOverride) return;
  writeStoredQuality({
    version: 1,
    manual: qualityManual,
    calibrated: qualityCalibrated,
    settings: graphicsQuality.get(),
    custom: savedCustomQuality.get(),
  });
}

export const shouldAutoConfigureQuality = () => !qualityManual && !qualityCalibrated && !qualityDevOverride && !navigator.webdriver;
export const isQualityManual = () => qualityManual || qualityDevOverride;

export function setQualityPreset(preset: QualityPreset) {
  qualityManual = true;
  qualityCalibrated = true;
  graphicsQuality.set({ ...QUALITY_PRESETS[preset] });
  persistQuality();
}

export function updateQualitySetting<K extends keyof QualitySettings>(key: K, value: QualitySettings[K]) {
  qualityManual = true;
  qualityCalibrated = true;
  const next: QualitySettings = { ...graphicsQuality.get(), [key]: value };
  if (matchQualityPreset(next) === 'custom') savedCustomQuality.set({ ...next });
  graphicsQuality.set(next);
  persistQuality();
}

export function selectCustomQuality() {
  const custom = savedCustomQuality.get();
  if (!custom) return;
  qualityManual = true;
  qualityCalibrated = true;
  graphicsQuality.set({ ...custom });
  persistQuality();
}

export function applyAutoQuality(preset: QualityPreset, settled: boolean) {
  if (!shouldAutoConfigureQuality()) return;
  qualityCalibrated = settled;
  graphicsQuality.set({ ...QUALITY_PRESETS[preset] });
  persistQuality();
}

export function markQualityCalibrated() {
  if (!shouldAutoConfigureQuality()) return;
  qualityCalibrated = true;
  persistQuality();
}

export function overrideQualitySettings(settings: QualitySettings) {
  qualityDevOverride = true;
  graphicsQuality.set({ ...settings });
}
export const cardHitAt = cell<Record<number, number>>({});
export const triggerCardHit = (player: number) => cardHitAt.set({ ...cardHitAt.get(), [player]: performance.now() });

// ---- Fullscreen: not a preference, the browser's own state. get reads it; set asks for the change, which lands back here through the event ----
export const fullscreen: Cell<boolean> = {
  get: () => !!document.fullscreenElement,
  set: (v) => {
    if (v === fullscreen.get() || !document.fullscreenEnabled) return;
    void Promise.resolve(v ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {});
  },
  sub: (f) => { addEventListener('fullscreenchange', f); return () => removeEventListener('fullscreenchange', f); },
};

// ---- Toasts and floating numbers: they remove themselves ----
export interface Toast { id: number; data: ToastData }
export interface Float { id: number; x: number; y: number; text: string; cls: string }
export const toasts = cell<Toast[]>([]);
export const floats = cell<Float[]>([]);
let seq = 1;
const expire = <T extends { id: number }>(c: Cell<T[]>, item: T, ms: number) => {
  c.set([...c.get(), item]);
  setTimeout(() => c.set(c.get().filter((x) => x.id !== item.id)), ms);
};
export const toast = (data: ToastData) => expire(toasts, { id: seq++, data }, 5000);
export const floatText = (x: number, y: number, text: string, cls = '') => expire(floats, { id: seq++, x: Math.round(x), y: Math.round(y), text, cls }, 1500);
// The cash on each player's card, put here by the card itself (a ref): what floats numbers over a card finds it by player, without knowing the HUD's markup
export const cashEls: (HTMLElement | null)[] = [];

// ---- Cards: modal dialogs. `done` settles when the card is closed with a value ----
export interface Open<T> { key: number; done: Promise<T>; close(v: T): void }
export const cards = cell<{ key: number; node: ReactNode }[]>([]);
export function openCard<T = void>(render: (close: (v: T) => void) => ReactNode): Open<T> {
  const key = seq++;
  let settle!: (v: T) => void;
  const done = new Promise<T>((r) => (settle = r));
  const close = (v: T) => {
    if (!cards.get().some((c) => c.key === key)) return;
    cards.set(cards.get().filter((c) => c.key !== key));
    settle(v);
  };
  cards.set([...cards.get(), { key, node: render(close) }]);
  return { key, done, close };
}
export const clearCards = () => cards.set([]);
export const cardsSetAside = cell(false); // to look at the board and the panels while a question stands (see Card)
cards.sub(() => cardsSetAside.set(false)); // a card that comes or goes brings them back

export const hoveredTileTip = cell<{ tile: number; x: number; y: number } | null>(null);
