import type { Tile } from './catalog.ts';
import { playerEconomyNetWorth } from './economy/index.ts';
import type { BoardRuntime } from './match.ts';
import type { GameState, Owned } from './types.ts';

export const lotValue = (t: Tile, o?: Owned | null) => t.price + (o ? o.level * t.upgradeCost : 0);

export function statsFor(S: GameState, player: number, board: BoardRuntime) {
  let cities = 0, investments = 0, mortgaged = 0, propertyValue = 0, levels = 0;
  for (const [k, o] of Object.entries(S.ownedByTile)) {
    if (o.owner !== player) continue;
    const t = board.tiles[+k];
    t.type === 'investment' ? investments++ : cities++;
    levels += o.level;
    o.mortgaged ? mortgaged++ : (propertyValue += lotValue(t, o));
  }
  const deposit = S.players[player].deposit?.principal ?? 0;
  const economyNetWorth = playerEconomyNetWorth(S.economy, player);
  return { cities, investments, mortgaged, propertyValue, levels, deposit, netWorth: S.players[player].cash + deposit + propertyValue + economyNetWorth };
}
