import { SPECIAL_SPEC, TILES, type SpecialTileId, type Tile, type TileId } from '../../shared/data';
import { useSyncExternalStore } from 'react';
import { cell } from '../cell';
import { en } from './en';
import { money, percent } from './format';
import type { ConnectionError, Locale, LocaleCatalog } from './types';

export { fixedPercent, money, percent, signedMoney } from './format';
export type { ConnectionError, DisconnectReason, RichPart, RichText, RuleSection, Tone } from './types';

const catalogs: Record<Locale, LocaleCatalog> = { en };
export const locale = cell<Locale>('en');
export const catalog = () => catalogs[locale.get()];
export const useLocale = () => catalogs[useSyncExternalStore(locale.sub, locale.get)];

export function tileName(id: TileId | number, copy = catalog()): string {
  return copy.tiles[typeof id === 'number' ? TILES[id].id : id];
}

export function tileEffect(tile: Tile, copy = catalog()): string {
  switch (tile.type) {
    case 'city': return '';
    case 'special': return copy.specials[tile.id];
    case 'invest': return copy.investments[tile.kind].effect;
    case 'public': return tile.variant ? copy.casinoEffects[tile.variant] : copy.publicEffects[tile.kind];
  }
}

export function specialValue(id: SpecialTileId, level: number): string {
  const { unit, values } = SPECIAL_SPEC[id];
  return (unit === 'percent' ? percent : money)(values[level]);
}

export const connectionMessage = (reason: ConnectionError) => catalog().connection[reason];
