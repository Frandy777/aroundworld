import { TILES, TILE_COUNT, cityRent, tileAt, tilesOfKind, type Tile } from '../src/shared/data.ts';
import { apply, hasMonopoly, lotValue, ranking } from '../src/shared/state.ts';
import type { Answer, Deposit, Ev, GameState, Msg, RankRow } from '../src/shared/types.ts';
import { actionKind } from './actions.ts';
import { addSubsystems, emptyDecisions, emptyLedger, emptySubsystems, type AgentSpec, type DecisionProbe, type GameTelemetry, type Ledger, type LedgerCategory, type LedgerFlow, type OpenAsk, type PlayerExperience, type RateCounts, type RoundSlice, type Subsystems, type TileTotals } from './types.ts';

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const tileTotals = (): TileTotals => ({
  passes: 0, lands: 0, buyOpportunities: 0, buys: 0, upgradeOpportunities: 0, upgrades: 0,
  peakLevel: 0, revenue: 0, indirectValue: 0, endingAssetValue: 0, capitalInvested: 0, earlyBuyers: [],
});

type CashEvent = Extract<Ev, { t: 'cash' }>;
type CashAttribution = { category: 'exchangeDividend'; playerIndex: number }
  | { category: 'cityRent'; payer: number; tileIndex: number; amount: number };

interface CashContext {
  state: GameState;
  landed: Map<number, Tile>;
  removedDeposits: Map<number, Deposit>;
}

const BONUS_CATEGORIES = {
  Zurich: 'zurichBonus', Rio: 'rioBonus', 'New York': 'newYorkBonus', BBC: 'bbcBonus', "Devil's Island": 'devilsIslandBonus',
} as const satisfies Record<string, LedgerCategory>;
const secondTax = TILES.filter((tile) => tile.kind === 'tax')[1]?.i;

class CashLedger {
  readonly totals = emptyLedger();
  private readonly pending: CashEvent[] = [];
  private readonly balances: number[];

  constructor(initialCash: number[], private tiles: TileTotals[], private subsystemsByPlayer: Subsystems[]) {
    this.balances = [...initialCash];
    this.totals.initialCash = sum(initialCash);
  }

  cash(event: CashEvent): void {
    this.pending.push(event);
    this.totals.cashEventDelta += event.delta;
  }

  bankruptcy(playerIndex: number, cash: number): void {
    this.assertSettled();
    this.totals.bankruptcyCashReset += cash;
    this.post('bankruptcyCashReset', 'bankOut', cash, playerIndex, -cash);
  }

  private post(category: LedgerCategory, direction: keyof LedgerFlow, amount: number, playerIndex: number, delta: number): void {
    this.totals.categories[category][direction] += amount;
    this.totals[direction] += amount;
    this.balances[playerIndex] += delta;
  }

  private revenue(tile: Tile | undefined, amount: number): void {
    if (tile && tile.type !== 'public') this.tiles[tile.i].revenue += amount;
  }

  log(message: Msg, context: CashContext): CashAttribution | undefined {
    if (!this.pending.length) return;
    const first = message[0];
    const transfer = message[1] === ' paid ';
    const recipient = transfer ? message[2] : first;
    const delimiterIndex = transfer ? 5 : 3;
    const journalAmount = message[delimiterIndex - 1];
    if (typeof first !== 'object' || !('player' in first) || typeof recipient !== 'object' || !('player' in recipient)
      || message[delimiterIndex] !== ' · ' || typeof journalAmount !== 'string' || !/^[+-]?\$[\d,]+$/.test(journalAmount)) {
      throw new Error(`Cash events lack a matching journal entry: ${JSON.stringify(this.pending)} / ${JSON.stringify(message)}`);
    }
    const reason = message.slice(delimiterIndex + 1);
    const reasonTiles = reason.flatMap((segment) => typeof segment === 'object' && 'tile' in segment ? [TILES[segment.tile]] : []);
    const [namedTile] = reasonTiles;
    const words = reason.map((segment) => typeof segment === 'string' ? segment : '').join('').trim();
    const text = words.replace(/ \((part|bankrupt)\)$/, '');
    const amount = Number(journalAmount.replace(/[$,]/g, ''));
    const playerIndex = recipient.player;
    const landed = context.landed.get(first.player);

    if (transfer) {
      const [credit] = this.pending.slice(-1);
      const debit = this.pending.length === 2 ? this.pending[0] : undefined;
      if (amount <= 0 || credit.player !== playerIndex || credit.delta !== amount || this.pending.length > 2
        || (debit ? debit.player !== first.player || debit.delta !== -amount : !words.endsWith(' (bankrupt)'))) {
        throw new Error(`Cash journal transfer disagrees with events for ${text}`);
      }
      let category: LedgerCategory;
      if (text.startsWith('News:')) category = 'newsTransfer';
      else if (text.startsWith('rent at')) category = namedTile?.kind === 'transport' ? 'transportRent' : 'cityRent';
      else if (text.startsWith('toll at')) category = 'chokepointToll';
      else if (text === 'levy') category = 'hongKongLevy';
      else if (namedTile?.name === 'Las Vegas') category = 'lasVegas';
      else if (namedTile?.name === 'Jerusalem') category = 'jerusalem';
      else throw new Error(`Unclassified transfer: ${JSON.stringify(reason)}`);
      if (debit) this.balances[debit.player] += debit.delta;
      this.post(category, debit ? 'playerTransfers' : 'estateLiquidationIn', amount, playerIndex, amount);
      const studyTour = category === 'newsTransfer' && reason.some((segment) =>
        typeof segment === 'object' && 'bold' in segment && segment.bold === 'Study Tour');
      this.revenue(studyTour ? TILES[context.state.players[first.player].tile] : namedTile, amount);
      this.pending.length = 0;
      if (category === 'cityRent' && namedTile) return { category, payer: first.player, tileIndex: namedTile.i, amount };
      return;
    }

    if (this.pending.length !== 1 || this.pending[0].player !== playerIndex || this.pending[0].delta !== amount) {
      throw new Error(`Cash journal amount disagrees with events for ${text}`);
    }
    this.pending.length = 0;

    let category: LedgerCategory;
    if (text === 'passed START') category = 'startPass';
    else if (text === 'landed on START') category = 'startLand';
    else if (text === 'passed' && namedTile?.kind === 'oil') {
      category = 'oilPass';
      this.revenue(namedTile, amount);
    } else if (namedTile && Object.hasOwn(BONUS_CATEGORIES, namedTile.name) && text.startsWith(':')) {
      category = BONUS_CATEGORIES[namedTile.name as keyof typeof BONUS_CATEGORIES];
      this.revenue(namedTile, amount);
    } else if (text.endsWith(' dividend') && landed?.kind === 'exchange') category = 'exchangeDividend';
    else if (text.startsWith('News:')) category = amount > 0 ? 'newsGain' : 'newsLoss';
    else if (text === 'bought' || text.startsWith('upgraded')) {
      if (!namedTile) throw new Error('Property expense lacks its tile');
      category = text === 'bought' ? 'propertyBuy' : 'upgrade';
      this.tiles[namedTile.i].capitalInvested -= amount;
    } else if (text === landed?.name && landed.kind === 'tax') category = landed.i === secondTax ? 'taxPercentage' : 'taxFlat';
    else if (text === landed?.name && landed.kind === 'club') category = 'nightclub';
    else if (text === 'strike on') category = 'strikeFee';
    else if (text === 'bail at') category = 'bail';
    else if (landed?.kind === 'casino' && text.startsWith(landed.name)) {
      category = 'casino';
      const totals = this.subsystemsByPlayer[playerIndex].casino[landed.variant ?? 'lucky'];
      if (amount < 0) totals.totalStakes -= amount;
      else totals.totalPayouts += amount;
    } else if (text.startsWith('mortgaged')) {
      const fullValue = reasonTiles.reduce((total, tile) => total + lotValue(tile, context.state.ownedByTile[tile.i]), 0);
      const halfValue = reasonTiles.reduce((total, tile) => total + Math.floor(lotValue(tile, context.state.ownedByTile[tile.i]) / 2), 0);
      if (amount === fullValue) {
        category = 'voluntaryMortgage';
        this.subsystemsByPlayer[playerIndex].voluntaryMortgagedLots += reasonTiles.length;
      } else if (amount === halfValue) {
        category = 'forcedMortgage';
        this.subsystemsByPlayer[playerIndex].forcedMortgagedLots += reasonTiles.length;
      } else throw new Error(`Mortgage journal amount ${amount} has no matching lot value`);
    } else if (text.startsWith('redeemed')) {
      category = 'redeem';
      this.subsystemsByPlayer[playerIndex].redeemedLots += reasonTiles.length;
    } else if (text.endsWith('-round fixed deposit')) category = 'depositPlacement';
    else if (text.includes(' deposit matured ') || text.endsWith(' deposit early: no interest')) {
      const deposit = context.removedDeposits.get(playerIndex);
      if (!deposit || deposit.principal > amount) throw new Error('Deposit return lacks its principal');
      context.removedDeposits.delete(playerIndex);
      if (text.endsWith(' deposit early: no interest')) {
        category = 'depositEarlyPrincipal';
        this.subsystemsByPlayer[playerIndex].deposits.earlyWithdrawals++;
      } else {
        category = 'depositMaturityPrincipal';
        this.subsystemsByPlayer[playerIndex].deposits.matured++;
      }
      this.post(category, 'bankIn', deposit.principal, playerIndex, deposit.principal);
      if (amount !== deposit.principal) {
        if (category !== 'depositMaturityPrincipal') throw new Error('Early deposit return included interest');
        this.post('depositInterest', 'bankIn', amount - deposit.principal, playerIndex, amount - deposit.principal);
      }
      return;
    } else {
      throw new Error(`Unclassified cash change for player ${playerIndex}: ${JSON.stringify(reason)}`);
    }
    this.post(category, amount < 0 ? 'bankOut' : 'bankIn', Math.abs(amount), playerIndex, amount);
    if (category === 'exchangeDividend') return { category, playerIndex };
  }

  assertSettled(): void {
    if (this.pending.length) throw new Error(`Cash events without a reason: ${JSON.stringify(this.pending)}`);
  }

  finish(state: GameState): Ledger {
    this.assertSettled();
    const totals = this.totals;
    totals.finalCash = sum(state.players.map((player) => player.cash));
    totals.maxPlayerResidual = Math.max(...state.players.map((player, index) => Math.abs(player.cash - this.balances[index])));
    totals.residual = totals.finalCash - (totals.initialCash + totals.bankIn - totals.bankOut + totals.estateLiquidationIn);
    const rawResidual = totals.finalCash - (totals.initialCash + totals.cashEventDelta - totals.bankruptcyCashReset);
    if (totals.residual || rawResidual || totals.maxPlayerResidual) {
      throw new Error(`Cash ledger does not conserve: classified ${totals.residual}, raw ${rawResidual}, max player ${totals.maxPlayerResidual}`);
    }
    return totals;
  }
}

const singaporeTile = tileAt('Singapore'), pyongyangTile = tileAt('Pyongyang');
const RENT_MODIFIERS = [0.1, 0.15, 0.2];

interface CityRentAttribution {
  tileIndex: number;
  fullRent: number;
  singaporeBonus: number;
  pendingPyongyangSavings: number;
}

function cityRentAttribution(state: GameState, tile: Tile, payer: number): CityRentAttribution | undefined {
  const owned = state.ownedByTile[tile.i];
  if (tile.type !== 'city' || !owned || owned.owner === payer) return;
  const singapore = state.ownedByTile[singaporeTile], pyongyang = state.ownedByTile[pyongyangTile];
  const boost = singapore?.owner === owned.owner && !singapore.mortgaged ? RENT_MODIFIERS[singapore.level] : 0;
  const discount = pyongyang?.owner === payer && !pyongyang.mortgaged ? RENT_MODIFIERS[pyongyang.level] : 0;
  if (!boost && !discount) return;

  const base = cityRent(tile)[owned.level], monopolyBoost = hasMonopoly(state, tile) ? 0.5 : 0;
  const increasedRent = base * (1 + (monopolyBoost + boost));
  const fullRent = Math.round(increasedRent * (1 - discount));
  return {
    tileIndex: tile.i, fullRent,
    singaporeBonus: fullRent - Math.round(base * (1 + monopolyBoost) * (1 - discount)),
    pendingPyongyangSavings: Math.max(0, Math.round(increasedRent) - fullRent),
  };
}

function netWorth(state: GameState): number[] {
  const values = state.players.map((player) => player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0));
  for (const [index, owned] of Object.entries(state.ownedByTile)) {
    if (!owned.mortgaged && !state.players[owned.owner].bankruptRound) values[owned.owner] += lotValue(TILES[Number(index)], owned);
  }
  return values;
}

function gini(values: number[]): number {
  const total = sum(values);
  if (!total) return 0;
  return sum([...values].sort((left, right) => left - right).map((value, index) => (2 * index + 1 - values.length) * value)) / (values.length * total);
}

function pickRate(rate: RateCounts, picked: boolean): void {
  rate.opportunities++;
  if (picked) rate.picks++;
}

interface TurnSlice {
  playerIndex: number;
  netWorth: number[];
  choices: number;
}

export class Collector {
  private state!: GameState;
  private ledger!: CashLedger;
  private readonly tiles = TILES.map(tileTotals);
  private readonly subsystemsByPlayer: Subsystems[];
  private readonly rounds: RoundSlice[] = [];
  private readonly decisions: GameTelemetry['decisions'] = {};
  private readonly players: PlayerExperience[];
  private readonly helplessRounds: number[];
  private readonly roundChoices = new Set<number>();
  private readonly roundMovers = new Set<number>();
  private readonly landed = new Map<number, Tile>();
  private readonly rentByPayer = new Map<number, CityRentAttribution>();
  private readonly removedDeposits = new Map<number, Deposit>();
  private turn: TurnSlice | undefined;
  private pendingHop: { playerIndex: number; tileIndex: number } | undefined;
  private casinoVisitor: { playerIndex: number; visitId: number } | undefined;
  private casinoJail: { playerIndex: number; variant: keyof Subsystems['casino'] } | undefined;
  private rank: RankRow[] | undefined;
  private bigSwings = 0;
  capped = false;

  constructor(private gameIndex: number, private seed: number, private agentsBySeat: AgentSpec[], private roundCap: number) {
    this.subsystemsByPlayer = agentsBySeat.map(emptySubsystems);
    this.players = agentsBySeat.map(() => ({ turns: 0, passiveTurns: 0, skips: { jail: 0, party: 0, stay: 0 }, maxConsecutiveHelplessRounds: 0 }));
    this.helplessRounds = agentsBySeat.map(() => 0);
  }

  emit(event: Ev): void {
    if (this.capped) return;
    if (event.t === 'start') {
      this.state = event.state;
      this.ledger = new CashLedger(this.state.players.map((player) => player.cash), this.tiles, this.subsystemsByPlayer);
      return;
    }
    const state = this.state;
    switch (event.t) {
      case 'turn': {
        this.finishTurn();
        if (event.round > state.round) this.finishRound();
        if (event.round > this.roundCap) { this.capped = true; return; }
        const playerIndex = state.turnOrder[event.turnIndex];
        this.turn = { playerIndex, netWorth: netWorth(state), choices: 0 };
        this.players[playerIndex].turns++;
        this.roundMovers.add(playerIndex);
        this.landed.clear();
        this.rentByPayer.clear();
        this.casinoVisitor = undefined;
        this.casinoJail = undefined;
        break;
      }
      case 'move':
        this.flushHop();
        if (event.how === 'hop' && event.to === (state.players[event.player].tile + 1) % TILE_COUNT) {
          this.pendingHop = { playerIndex: event.player, tileIndex: event.to };
        }
        break;
      case 'log': {
        const attribution = this.ledger.log(event.message, { state, landed: this.landed, removedDeposits: this.removedDeposits });
        if (attribution) this.attributeCash(attribution);
        const [player, action, tile] = event.message;
        if (action === ' stops at ' && typeof player === 'object' && 'player' in player && typeof tile === 'object' && 'tile' in tile) {
          if (this.pendingHop?.playerIndex === player.player && this.pendingHop.tileIndex === tile.tile) this.pendingHop = undefined;
          const landedTile = TILES[tile.tile];
          this.landed.set(player.player, landedTile);
          // A forced mortgage can deactivate Pyongyang after the rent has been set.
          const rent = cityRentAttribution(state, landedTile, player.player);
          if (rent) this.rentByPayer.set(player.player, rent);
          else this.rentByPayer.delete(player.player);
          if (landedTile.kind === 'casino') this.subsystemsByPlayer[player.player].casino[landedTile.variant ?? 'lucky'].visits++;
          this.tiles[tile.tile].lands++;
        }
        return;
      }
      case 'cash': this.ledger.cash(event); break;
      case 'dep': {
        const previous = state.players[event.player].deposit;
        if (!event.deposit && previous) this.removedDeposits.set(event.player, previous);
        break;
      }
      case 'out':
        this.ledger.bankruptcy(event.player, state.players[event.player].cash);
        if (this.removedDeposits.delete(event.player)) this.subsystemsByPlayer[event.player].deposits.forfeited++;
        break;
      case 'own': {
        const { owned, tile: tileIndex } = event;
        if (!owned) break;
        const totals = this.tiles[tileIndex], previous = state.ownedByTile[tileIndex], tile = TILES[tileIndex];
        totals.peakLevel = Math.max(totals.peakLevel, owned.level);
        if (!previous && state.round <= 30 && !totals.earlyBuyers.includes(owned.owner)) totals.earlyBuyers.push(owned.owner);
        if (tile.type === 'city' && owned.level === 1 && owned.upgradePaid === 0
          && previous?.owner === owned.owner && previous.level === 0 && (previous.upgradePaid ?? 0) === 0) {
          const buildTiles = tilesOfKind('build').filter((index) => {
            const build = state.ownedByTile[index];
            return build?.owner === owned.owner && !build.mortgaged;
          });
          for (const index of buildTiles) this.tiles[index].indirectValue += tile.upgradeCost / buildTiles.length;
        }
        break;
      }
      case 'skip': {
        const player = state.players[event.player];
        this.players[event.player].skips[player.jail ? 'jail' : player.party ? 'party' : 'stay']++;
        break;
      }
      case 'casino':
        if (event.view.stage === 'end' && event.view.jailed && this.casinoVisitor?.visitId === event.view.visitId) {
          this.subsystemsByPlayer[this.casinoVisitor.playerIndex].casino[event.view.variant].jailResults++;
          this.casinoJail = { playerIndex: this.casinoVisitor.playerIndex, variant: event.view.variant };
        }
        break;
      case 'flag':
        if (event.active && event.flag === 'jail' && this.casinoJail?.playerIndex === event.player) {
          this.subsystemsByPlayer[this.casinoJail.playerIndex].casino[this.casinoJail.variant].jailed++;
          this.casinoJail = undefined;
        }
        break;
      case 'over': this.rank = event.rank; break;
    }
    apply(state, event);
  }

  private attributeCash(attribution: CashAttribution): void {
    if (attribution.category === 'exchangeDividend') {
      for (const [index, owned] of Object.entries(this.state.ownedByTile)) {
        const tileIndex = Number(index);
        if (owned.owner === attribution.playerIndex && TILES[tileIndex].type === 'invest') this.tiles[tileIndex].indirectValue += 500;
      }
      return;
    }

    const rent = this.rentByPayer.get(attribution.payer);
    if (rent?.tileIndex !== attribution.tileIndex) return;
    this.tiles[singaporeTile].indirectValue += rent.singaporeBonus * (attribution.amount / rent.fullRent);
    // One rent can post multiple cash transfers, but the discount applies once.
    this.tiles[pyongyangTile].indirectValue += rent.pendingPyongyangSavings;
    rent.pendingPyongyangSavings = 0;
  }

  decision(ask: OpenAsk, answer: Answer, actionCount: number, probe?: DecisionProbe): void {
    const { player: playerIndex, prompt } = ask;
    if (actionCount > 1) {
      const kind = actionKind(prompt);
      const totals = this.decisions[kind] ??= emptyDecisions();
      totals.nontrivial++;
      this.roundChoices.add(playerIndex);
      if (this.turn?.playerIndex === playerIndex) this.turn.choices++;
      if (probe) {
        totals.probed++;
        if (new Set(Object.values(probe.personaWinners)).size > 1) totals.disagreements++;
        totals[probe.tension]++;
        totals.normalizedUtilityGap += probe.normalizedUtilityGap;
        totals.pairedDominance += probe.pairedDominance;
        totals.winRateMargin += probe.winRateMargin;
        totals.horizonWinRateMargin += probe.horizonWinRateMargin;
        totals.rollouts += probe.rollouts;
        totals.stepLimitedRollouts += probe.stepLimitedRollouts;
      }
    }

    const subsystems = this.subsystemsByPlayer[playerIndex];
    switch (prompt.k) {
      case 'deed': {
        const tile = this.tiles[prompt.tile];
        if (prompt.mode === 'buy') {
          tile.buyOpportunities++;
          if (answer === true) tile.buys++;
        } else {
          tile.upgradeOpportunities++;
          if (answer === true) tile.upgrades++;
        }
        break;
      }
      case 'pick':
        if (prompt.rule.k === 'any' && this.landed.get(playerIndex)?.kind === 'bank') pickRate(subsystems.voluntaryMortgage, answer !== null);
        if (prompt.rule.k === 'redeem') pickRate(subsystems.redeem, answer !== null);
        if (prompt.rule.k === 'one' && prompt.of === 'tile' && this.landed.get(playerIndex)?.kind === 'military') {
          pickRate(subsystems.military, Array.isArray(answer));
          if (Array.isArray(answer)) {
            const target = this.state.ownedByTile[answer[0]].owner;
            if (target === playerIndex) subsystems.military.selfTargets++;
            const leader = ranking(this.state).find((row) => row.player !== playerIndex)?.player;
            if (target === leader) subsystems.military.leaderTargets++;
          }
        }
        break;
      case 'dep': {
        const placed = !!answer && typeof answer === 'object' && 'principal' in answer;
        pickRate(subsystems.deposits, placed);
        if (placed) {
          subsystems.deposits.totalPrincipal += answer.principal;
          subsystems.deposits.totalTermRounds += answer.termRounds;
        }
        break;
      }
      case 'news': pickRate(subsystems.redraw, answer === true); break;
      case 'confirm':
        if (prompt.title === "DEVIL'S ISLAND") {
          pickRate(subsystems.bail, answer === true);
          if (answer === true && this.casinoJail?.playerIndex === playerIndex) this.casinoJail = undefined;
        }
        break;
      case 'casino': {
        const totals = subsystems.casino[prompt.view.variant];
        if (prompt.view.stage === 'bet') {
          totals.bettingVisits++;
          this.casinoVisitor = { playerIndex, visitId: prompt.view.visitId };
        }
        const wager = !!answer && typeof answer === 'object' && 'act' in answer && answer.act === 'roll';
        if (prompt.view.stage === 'again') pickRate(totals.continue, wager);
        if (wager) {
          totals.bets++;
          totals.totalWagered += answer.bet;
        }
        break;
      }
    }
  }

  private flushHop(): void {
    if (this.pendingHop) {
      this.tiles[this.pendingHop.tileIndex].passes++;
      this.pendingHop = undefined;
    }
  }

  private finishTurn(): void {
    this.flushHop();
    this.ledger.assertSettled();
    if (!this.turn) return;
    const turn = this.turn;
    this.turn = undefined;
    if (!turn.choices) this.players[turn.playerIndex].passiveTurns++;
    const values = netWorth(this.state);
    for (let playerIndex = 0; playerIndex < values.length; playerIndex++) {
      const before = turn.netWorth[playerIndex];
      const swing = Math.abs(values[playerIndex] - before);
      if (before > 0 && swing >= before * 0.2 && swing >= 2_000) this.bigSwings++;
    }
  }

  private finishRound(completed = true): void {
    const state = this.state;
    const values = netWorth(state);
    const rank = state.players.map((_, index) => index).filter((index) => !state.players[index].bankruptRound)
      .sort((left, right) => values[right] - values[left]);
    this.rounds.push({
      round: state.round, completed, cash: state.players.map((player) => player.cash), netWorth: values, alive: rank.length,
      gini: gini(values), rank: [...rank, ...[...state.bankruptOrder].reverse()],
    });
    for (const [playerIndex, player] of this.players.entries()) {
      if (this.roundChoices.has(playerIndex)) this.helplessRounds[playerIndex] = 0;
      else if (this.roundMovers.has(playerIndex)) {
        this.helplessRounds[playerIndex]++;
        player.maxConsecutiveHelplessRounds = Math.max(player.maxConsecutiveHelplessRounds, this.helplessRounds[playerIndex]);
      }
    }
    this.roundChoices.clear();
    this.roundMovers.clear();
  }

  finish(): GameTelemetry {
    const state = this.state;
    const outcome = this.capped ? 'truncated' : state.bankruptOrder.length >= state.players.length - 1 ? 'lastSurvivor' : 'roundLimit';
    if (!this.capped && (!state.over || !this.rank)) throw new Error('Game ended without a rank');
    const finalRank = this.rank ?? ranking(state), winner = finalRank[0].player;
    const partialRound = outcome === 'lastSurvivor' && state.turnOrder.indexOf(winner) > state.turnIndex;
    if (!this.capped) {
      this.finishTurn();
      this.finishRound(!partialRound);
    }
    for (const [index, owned] of Object.entries(state.ownedByTile)) {
      if (owned.mortgaged || state.players[owned.owner].bankruptRound) continue;
      const tileIndex = Number(index);
      this.tiles[tileIndex].endingAssetValue += lotValue(TILES[tileIndex], owned);
    }
    const subsystems = emptySubsystems();
    for (const [playerIndex, player] of state.players.entries()) {
      const playerSubsystems = this.subsystemsByPlayer[playerIndex];
      if (player.deposit) playerSubsystems.deposits.outstanding++;
      const { deposits } = playerSubsystems;
      if (deposits.picks !== deposits.earlyWithdrawals + deposits.matured + deposits.forfeited + deposits.outstanding) {
        throw new Error(`Deposit placements do not reconcile for player ${playerIndex}`);
      }
      addSubsystems(subsystems, playerSubsystems);
    }
    if (this.removedDeposits.size) throw new Error('Removed deposits were not reconciled with outcomes');
    let garbageRounds: number | null = null;
    if (!this.capped) {
      garbageRounds = 0;
      for (const slice of [...this.rounds].reverse()) {
        const winnerWorth = slice.netWorth[winner], runnerUpWorth = Math.max(...slice.netWorth.filter((_, index) => index !== winner));
        const dominantShare = slice.alive > 2 && winnerWorth >= sum(slice.netWorth) * 0.5;
        const dominantLead = winnerWorth >= runnerUpWorth * 1.6;
        if (slice.rank[0] !== winner || winnerWorth <= 0 || (!dominantShare && !dominantLead)) break;
        garbageRounds++;
      }
    }
    return {
      gameIndex: this.gameIndex, seed: this.seed, agentsBySeat: this.agentsBySeat, turnOrder: state.turnOrder,
      outcome, completedRounds: state.round - Number(partialRound), finalRound: state.round,
      firstBankruptcyRound: state.players[state.bankruptOrder[0]]?.bankruptRound ?? null,
      bankruptRounds: state.players.map((player) => player.bankruptRound), finalRank, ledger: this.ledger.finish(state),
      tiles: this.tiles, subsystems, subsystemsByPlayer: this.subsystemsByPlayer, rounds: this.rounds, decisions: this.decisions, bigSwings: this.bigSwings,
      leadChanges: this.rounds.filter((slice, index) => index > 0 && slice.rank[0] !== this.rounds[index - 1].rank[0]).length,
      garbageRounds, players: this.players,
    };
  }
}
