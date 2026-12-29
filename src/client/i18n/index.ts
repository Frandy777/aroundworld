import { specialCitySpecFor, type SpecialCityTileId } from '../../shared/balance';
import type { Tile, TileId } from '../../shared/catalog';
import type { MatchRuntime } from '../../shared/match';
import { cell, useCell } from '../cell';
import { activeMatch, currentMatch, useMatch } from '../store';
import { createEn } from './en';
import { money, percent } from './format';
import type { ConnectionError, Locale, LocaleCatalog } from './types';
import { createZhCN } from './zh-CN';

export { fixedPercent, money, percent, shortMoney, signedMoney } from './format';
export type { ConnectionError, DisconnectReason, Locale, RichPart, RichText, RuleSection, Tone } from './types';

export const LOCALES: readonly { id: Locale; label: string; short: string }[] = [
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'zh-CN', label: '简体中文', short: '中文' },
];

const LANG_KEY = 'lang';
const catalogs = new Map<string, LocaleCatalog>();

function compile(locale: Locale, match: MatchRuntime) {
  const key = locale + match.cacheKey;
  let copy = catalogs.get(key);
  if (!copy) {
    copy = locale === 'en' ? createEn(match) : createZhCN(match);
    catalogs.set(key, copy);
  }
  return copy;
}

function parseLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh-CN';
  return null;
}

function initialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  const fromUrl = parseLocale(new URLSearchParams(location.search).get('lang'));
  if (fromUrl) return fromUrl;
  const saved = parseLocale(localStorage.getItem(LANG_KEY));
  if (saved) return saved;
  return parseLocale(navigator.language) ?? 'en';
}

function syncDocumentLocale(next: Locale) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = next;
  document.title = compile(next, currentMatch()).ui.pageTitle;
}

export const locale = cell<Locale>(initialLocale());
syncDocumentLocale(locale.get());
locale.sub(() => syncDocumentLocale(locale.get()));
activeMatch.sub(() => syncDocumentLocale(locale.get()));

export function setLocale(next: Locale) {
  locale.set(next);
  try { localStorage.setItem(LANG_KEY, next); } catch { /* ignore private-mode storage errors */ }
}

export const catalog = (match = currentMatch()) => compile(locale.get(), match);
export const useLocale = () => compile(useCell(locale), useMatch());

export function tileName(id: TileId | number, copy?: LocaleCatalog, match = currentMatch()): string {
  return (copy ?? catalog(match)).tiles[typeof id === 'number' ? match.board.tiles[id].id : id];
}

export function tileEffect(tile: Tile, copy = catalog()): string {
  switch (tile.type) {
    case 'city': return '';
    case 'special-city': return copy.specialCities[tile.id];
    case 'investment': return copy.investments[tile.kind].effect;
    case 'public': return tile.casinoVariant
      ? copy.casinoEffects[tile.casinoVariant]
      : tile.taxVariant
        ? copy.taxEffects[tile.taxVariant]
        : copy.publicEffects[tile.kind];
  }
}

export function specialValue(id: SpecialCityTileId, level: number, match = currentMatch()): string {
  const { unit, values } = specialCitySpecFor(match.balance)[id];
  return (unit === 'percent' ? percent : money)(values[level]);
}

export const connectionMessage = (reason: ConnectionError) => catalog().connection[reason];
