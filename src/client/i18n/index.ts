import { SPECIAL_CITY_SPEC, TILES, type SpecialCityTileId, type Tile, type TileId } from '../../shared/data';
import { useSyncExternalStore } from 'react';
import { cell } from '../cell';
import { en } from './en';
import { money, percent } from './format';
import type { ConnectionError, Locale, LocaleCatalog } from './types';
import { zhCN } from './zh-CN';

export { fixedPercent, money, percent, shortMoney, signedMoney } from './format';
export type { ConnectionError, DisconnectReason, Locale, RichPart, RichText, RuleSection, Tone } from './types';

export const LOCALES: readonly { id: Locale; label: string; short: string }[] = [
  { id: 'en', label: 'English', short: 'EN' },
  { id: 'zh-CN', label: '简体中文', short: '中文' },
];

const LANG_KEY = 'lang';
const catalogs: Record<Locale, LocaleCatalog> = { en, 'zh-CN': zhCN };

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
  document.title = catalogs[next].ui.pageTitle;
}

export const locale = cell<Locale>(initialLocale());
syncDocumentLocale(locale.get());
locale.sub(() => syncDocumentLocale(locale.get()));

export function setLocale(next: Locale) {
  locale.set(next);
  try { localStorage.setItem(LANG_KEY, next); } catch { /* ignore private-mode storage errors */ }
}

export const catalog = () => catalogs[locale.get()];
export const useLocale = () => catalogs[useSyncExternalStore(locale.sub, locale.get)];

export function tileName(id: TileId | number, copy = catalog()): string {
  return copy.tiles[typeof id === 'number' ? TILES[id].id : id];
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

export function specialValue(id: SpecialCityTileId, level: number): string {
  const { unit, values } = SPECIAL_CITY_SPEC[id];
  return (unit === 'percent' ? percent : money)(values[level]);
}

export const connectionMessage = (reason: ConnectionError) => catalog().connection[reason];
