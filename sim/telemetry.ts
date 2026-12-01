import { TILES, TILE_COUNT, cityRent, tileAt, tilesOfKind, type Tile } from '../src/shared/data.ts';
import { apply, hasMonopoly, lotValue, ranking } from '../src/shared/state.ts';
import type { Answer, Deposit, Ev, GameState, RankRow } from '../src/shared/types.ts';
import type { TelemetryEntry } from '../src/worker/game.ts';
import { actionKind } from './actions.ts';
import { addSubsystems, emptyDecisions, emptyLedger, emptySubsystems, type AgentSpec, type DecisionProbe, type GameTelemetry, type Ledger, type LedgerCategory, type LedgerFlow, type OpenAsk, type PlayerExperience, type RateCounts, type RoundSlice, type Subsystems, type TileTotals } from './types.ts';

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const tileTotals = (): TileTotals => ({
  passes: 0, lands: 0, buyOpportunities: 0, buys: 0, upgradeOpportunities: 0, upgrades: 0,
  peakLevel: 0, revenue: 0, indirectValue: 0, endingAssetValue: 0, capitalInvested: 0, earlyBuyers: [],
});

type CashEvent = Extract<Ev, { t: 'cash' }>;
type CashTelemetry = Extract<TelemetryEntry, { t: 'cash' }>;
type TransferTelemetry = Extract<TelemetryEntry, { t: 'transfer' }>;

class CashLedger {
  readonly totals = emptyLedger();
  private readonly pending: CashEvent[] = [];
  private readonly balances: number[];

  constructor(initialCash: number[], private tiles: TileTotals[], private subsystemsByPlayer: Subsystems[]) {
    this.balances = [...initialCash];
    this.totals.initialCash = sum(initialCash);
  }

  observe(event: CashEvent): void {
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

  cash({ player, delta, meta }: CashTelemetry, state: GameState, removedDeposits: Map<number, Deposit>): void {
    if (this.pending.length !== 1 || this.pending[0].player !== player || this.pending[0].delta !== delta) {
      throw new Error(`Cash telemetry disagrees with events for player ${player}: ${meta.source}`);
    }
    this.pending.length = 0;

    const subsystems = this.subsystemsByPlayer[player];
    let category: LedgerCategory;
    switch (meta.source) {
      case 'news': category = delta > 0 ? 'newsGain' : 'newsLoss'; break;
      case 'oilPass': case 'zurichBonus': case 'rioBonus': case 'newYorkBonus': case 'bbcBonus': case 'devilsIslandBonus':
        category = meta.source;
        this.tiles[meta.tile].revenue += delta;
        break;
      case 'propertyBuy': case 'upgrade':
        category = meta.source;
        this.tiles[meta.tile].capitalInvested -= delta;
        break;
      case 'casinoStake':
        category = 'casino';
        subsystems.casino[meta.variant].totalStakes -= delta;
        break;
      case 'casinoPayout':
        category = 'casino';
        subsystems.casino[meta.variant].totalPayouts += delta;
        break;
      case 'mortgage': {
        const value = sum(meta.tiles.map((tile) => Math.floor(lotValue(TILES[tile], state.ownedByTile[tile]) * meta.rate)));
        if (delta !== value) throw new Error(`Mortgage amount ${delta} disagrees with lot value ${value}`);
        if (meta.rate === 1) {
          category = 'voluntaryMortgage';
          subsystems.voluntaryMortgagedLots += meta.tiles.length;
        } else {
          category = 'forcedMortgage';
          subsystems.forcedMortgagedLots += meta.tiles.length;
        }
        break;
      }
      case 'redeem':
        category = meta.source;
        subsystems.redeemedLots += meta.tiles.length;
        break;
      case 'depositPlacement':
        if (state.players[player].deposit?.principal !== -delta) throw new Error(`Deposit placement disagrees with cash for player ${player}`);
        category = meta.source;
        break;
      case 'depositEarlyPrincipal': case 'depositMaturityPrincipal': {
        const { principal, source } = meta;
        if (removedDeposits.get(player)?.principal !== principal || delta < principal) {
          throw new Error(`Deposit return disagrees with principal for player ${player}`);
        }
        removedDeposits.delete(player);
        if (source === 'depositEarlyPrincipal') {
          if (delta !== principal) throw new Error('Early deposit return included interest');
          subsystems.deposits.earlyWithdrawals++;
        } else {
          subsystems.deposits.matured++;
          this.post('depositInterest', 'bankIn', delta - principal, player, delta - principal);
        }
        this.post(source, 'bankIn', principal, player, principal);
        return;
      }
      case 'devCash': throw new Error('Unexpected developer cash adjustment in simulation');
      default: category = meta.source;
    }
    this.post(category, delta < 0 ? 'bankOut' : 'bankIn', Math.abs(delta), player, delta);
  }

  transfer({ payer, recipient, amount, cashPaid, meta }: TransferTelemetry): void {
    const credit = this.pending[cashPaid ? 1 : 0], debit = this.pending[0];
    if (amount <= 0 || this.pending.length !== (cashPaid ? 2 : 1) || credit?.player !== recipient || credit.delta !== amount
      || (cashPaid && (cashPaid !== amount || debit.player !== payer || debit.delta !== -cashPaid))) {
      throw new Error(`Transfer telemetry disagrees with cash events: ${meta.source}`);
    }
    this.pending.length = 0;

    switch (meta.source) {
      case 'cityRent': case 'transportRent': case 'chokepointToll': case 'hongKongLevy': case 'lasVegas': case 'jerusalem': case 'news':
        this.balances[payer] -= cashPaid;
        this.post(meta.source === 'news' ? 'newsTransfer' : meta.source, cashPaid ? 'playerTransfers' : 'estateLiquidationIn', amount, recipient, amount);
        if (meta.tile !== undefined && TILES[meta.tile].type !== 'public') this.tiles[meta.tile].revenue += amount;
        break;
      default: throw new Error(`Unexpected transfer source: ${meta.source}`);
    }
  }

  assertSettled(): void {
    if (this.pending.length) throw new Error(`Cash events without telemetry: ${JSON.stringify(this.pending)}`);
  }

  finish(state: GameState): Ledger {
    this.assertSettled();
    const totals = this.totals;
    totals.finalCash = sum(state.players.map((player) => player.cash));
    totals.maxPlayerResidual = Math.max(...state.players.map((player, index) => Math.abs(player.cash - this.balances[index])));
    totals.residual = totals.finalCash - (totals.initialCash + totals.bankIn - totals.bankOut + totals.estateLiquidationIn);
    const rawResidual = totals.finalCash - (totals.initialCash + totals.cashEventDelta - totals.bankruptcyCashReset);
    if (totals.residual !== 0 || rawResidual !== 0 || totals.maxPlayerResidual !== 0) {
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
  skipped: boolean;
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
    this.players = agentsBySeat.map(() => ({
      turns: 0, passiveTurns: 0, activeTurns: 0, activePassiveTurns: 0,
      skips: { jail: 0, party: 0, stay: 0 }, maxConsecutiveHelplessRounds: 0,
    }));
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
        this.turn = { playerIndex, netWorth: netWorth(state), choices: 0, skipped: false };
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
      case 'cash': this.ledger.observe(event); break;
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
        if ((tile.type === 'city' || tile.type === 'special') && owned.level === 1 && owned.upgradePaid === 0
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
        if (this.turn?.playerIndex === event.player) this.turn.skipped = true;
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

  onTelemetry(entry: TelemetryEntry): void {
    if (this.capped) return;
    const state = this.state;
    switch (entry.t) {
      case 'land': {
        const { player, tile } = entry, landedTile = TILES[tile];
        if (this.pendingHop?.playerIndex === player && this.pendingHop.tileIndex === tile) this.pendingHop = undefined;
        this.landed.set(player, landedTile);
        // A forced mortgage can deactivate Pyongyang after the rent has been set.
        const rent = cityRentAttribution(state, landedTile, player);
        if (rent) this.rentByPayer.set(player, rent);
        else this.rentByPayer.delete(player);
        if (landedTile.kind === 'casino') this.subsystemsByPlayer[player].casino[landedTile.variant ?? 'lucky'].visits++;
        this.tiles[tile].lands++;
        break;
      }
      case 'cash':
        this.ledger.cash(entry, state, this.removedDeposits);
        if (entry.meta.source === 'exchangeDividend') {
          for (const [index, owned] of Object.entries(state.ownedByTile)) {
            const tile = Number(index);
            if (owned.owner === entry.player && TILES[tile].type === 'invest') this.tiles[tile].indirectValue += 500;
          }
        }
        break;
      case 'transfer': {
        this.ledger.transfer(entry);
        if (entry.meta.source !== 'cityRent') break;
        const rent = this.rentByPayer.get(entry.payer);
        if (rent?.tileIndex !== entry.meta.tile) break;
        this.tiles[singaporeTile].indirectValue += rent.singaporeBonus * (entry.amount / rent.fullRent);
        // One rent can post multiple cash transfers, but the discount applies once.
        this.tiles[pyongyangTile].indirectValue += rent.pendingPyongyangSavings;
        rent.pendingPyongyangSavings = 0;
        break;
      }
      case 'bail':
        pickRate(this.subsystemsByPlayer[entry.player].bail, entry.accepted);
        if (entry.accepted && this.casinoJail?.playerIndex === entry.player) this.casinoJail = undefined;
        break;
    }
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
    const experience = this.players[turn.playerIndex];
    if (!turn.skipped) experience.activeTurns++;
    if (!turn.choices) {
      experience.passiveTurns++;
      if (!turn.skipped) experience.activePassiveTurns++;
    }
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
