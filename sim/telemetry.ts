import type { InvestmentTileKind } from '../src/shared/balance.ts';
import type { Tile } from '../src/shared/catalog.ts';
import { boardLapRounds, type BoardRuntime, type MatchRuntime } from '../src/shared/match.ts';
import { apply, cityRentQuote, hasMonopoly, lotValue, mortgagedBuyoutPrice, ranking } from '../src/shared/state.ts';
import type { Answer, Deposit, Ev, GameState, NewsCard, RankRow } from '../src/shared/types.ts';
import type { TelemetryEntry } from '../src/worker/game.ts';
import { actionKind } from './actions.ts';
import { boardPacing, tilePhaseFor, type BoardPacing } from './measures.ts';
import { addSubsystems, emptyDecisions, emptyLedger, emptySubsystems, type AgentSpec, type DecisionProbe, type GameTelemetry, type Ledger, type LedgerCategory, type LedgerFlow, type OpenAsk, type PlayerExperience, type RateCounts, type RoundSlice, type Subsystems, type TilePhaseTotals, type TileTotals } from './types.ts';
import { lotYieldPerRound, remainingRounds, valueBoard } from './valuation.ts';
import type { VisitProbabilities } from './visits.ts';

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const emptyTilePhase = (): TilePhaseTotals => ({ buyOpportunities: 0, buys: 0, revenue: 0, indirectValue: 0, buyers: [] });
const tileTotals = (): TileTotals => ({
  passes: 0, lands: 0, buyOpportunities: 0, buys: 0, upgradeOpportunities: 0, upgrades: 0,
  peakLevel: 0, revenue: 0, indirectValue: 0, endingAssetValue: 0, capitalInvested: 0, earlyBuyers: [],
  firstBuyRound: null, phase: { early: emptyTilePhase(), mid: emptyTilePhase(), late: emptyTilePhase() },
});

type CashEvent = Extract<Ev, { t: 'cash' }>;
type CashTelemetry = Extract<TelemetryEntry, { t: 'cash' }>;
type TransferTelemetry = Extract<TelemetryEntry, { t: 'transfer' }>;

class CashLedger {
  readonly totals = emptyLedger();
  private readonly pending: CashEvent[] = [];
  private readonly balances: number[];

  constructor(initialCash: number[], private tiles: TileTotals[], private subsystemsByPlayer: Subsystems[], private match: MatchRuntime, private pacing: BoardPacing) {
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

  private addTileRevenue(tile: number, amount: number, round: number): void {
    this.tiles[tile].revenue += amount;
    this.tiles[tile].phase[tilePhaseFor(round, this.pacing)].revenue += amount;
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
      case 'oilCompanyPass': case 'zurichBonus': case 'rioBonus': case 'newYorkBonus': case 'mediaOrganizationBonus': case 'prisonIslandBonus':
        category = meta.source;
        this.addTileRevenue(meta.tile, delta, state.round);
        break;
      case 'propertyBuy': case 'propertyBuyout': case 'propertyUpgrade':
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
        const value = sum(meta.tiles.map((tile) => Math.floor(lotValue(this.match.board.tiles[tile], state.ownedByTile[tile]) * meta.rate)));
        if (delta !== value) throw new Error(`Mortgage amount ${delta} disagrees with lot value ${value}`);
        if (meta.mortgageKind === 'voluntary') {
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

  transfer({ payer, recipient, amount, cashPaid, meta }: TransferTelemetry, round: number): void {
    const credit = this.pending[cashPaid ? 1 : 0], debit = this.pending[0];
    if (amount <= 0 || this.pending.length !== (cashPaid ? 2 : 1) || credit?.player !== recipient || credit.delta !== amount
      || (cashPaid && (cashPaid !== amount || debit.player !== payer || debit.delta !== -cashPaid))) {
      throw new Error(`Transfer telemetry disagrees with cash events: ${meta.source}`);
    }
    this.pending.length = 0;

    switch (meta.source) {
      case 'cityRent': case 'transportCompanyRent': case 'chokepointToll': case 'hongKongLevy': case 'lasVegas': case 'militaryStrikeLoot': case 'news':
        this.balances[payer] -= cashPaid;
        this.post(meta.source === 'news' ? 'newsTransfer' : meta.source, cashPaid ? 'playerTransfers' : 'estateLiquidationIn', amount, recipient, amount);
        if (meta.tile !== undefined && this.match.board.tiles[meta.tile].type !== 'public') this.addTileRevenue(meta.tile, amount, round);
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

interface StrikeLayer {
  baseTile: number;
  striker: number;
  sign: 1 | -1;
}

interface StrikeCredit {
  baseTile: number;
  value: number;
}

interface CityRentAttribution {
  tileIndex: number;
  fullRent: number;
  singaporeBonus: number;
  pendingPyongyangSavings: number;
  strikeCredits: StrikeCredit[];
}

function estimateNewsCardValue(state: GameState, playerIndex: number, card: NewsCard, match: MatchRuntime, visits: VisitProbabilities): number {
  const { board, balance } = match;
  const effect = card.effect;
  const player = state.players[playerIndex];
  const opponents = state.players.length - state.bankruptOrder.length - 1;
  const ownsActive = (kinds: readonly InvestmentTileKind[]) => kinds.some((kind) => board.tilesOfKind(kind).some((tile) => {
    const owned = state.ownedByTile[tile];
    return owned?.owner === playerIndex && !owned.mortgaged;
  }));
  switch (effect.k) {
    case 'cash': return effect.amount;
    case 'assetCash': return ownsActive(effect.kinds) ? effect.amount : 0;
    case 'collectAll': return effect.amount * opponents;
    case 'payAll': return -effect.amount * opponents;
    case 'passedPlayers': return effect.amount * effect.count;
    case 'payNearestBehind': return effect.hasTarget ? -effect.amount : 0;
    case 'tileFee': {
      const ownsTile = state.ownedByTile[effect.tile]?.owner === playerIndex;
      if (player.tile === effect.tile && (!effect.toOwner || !ownsTile)) return -effect.amount;
      if (!effect.toOwner || !ownsTile) return 0;
      const opponentsOnTile = state.players.filter((other, index) =>
        index !== playerIndex && !other.bankruptRound && other.tile === effect.tile).length;
      return effect.amount * opponentsOnTile;
    }
    case 'regionFee': return board.tileRegion(player.tile) === effect.region ? -effect.amount : 0;
    case 'homecoming': return ownsActive(effect.kinds) ? balance.economy.startLandBonus - effect.fee : 0;
    case 'shoddyConstruction': {
      if (!ownsActive(effect.kinds)) return 0;
      const yieldRounds = Math.min(boardLapRounds(board.count), remainingRounds(state, match));
      let cheapestLoss = Infinity;
      for (const tile of board.tiles) {
        const owned = state.ownedByTile[tile.i];
        if (tile.type !== 'city' || owned?.owner !== playerIndex || owned.level <= 0) continue;
        const lostYield = owned.mortgaged ? 0 : lotYieldPerRound(state, tile.i, owned.level, visits, match)
          - lotYieldPerRound(state, tile.i, owned.level - 1, visits, match);
        cheapestLoss = Math.min(cheapestLoss, tile.upgradeCost + lostYield * yieldRounds);
      }
      return cheapestLoss === Infinity ? 0 : -cheapestLoss;
    }
    case 'jailOwners': {
      if (!ownsActive(effect.kinds)) return 0;
      const { netFlowPerRound } = valueBoard(state, visits, match).forecasts[playerIndex];
      return ownsActive(['prison-island']) ? Math.max(0, balance.investment.prisonIslandJailBonus - netFlowPerRound) : -netFlowPerRound;
    }
    case 'stayOwners':
    case 'extraTurn': {
      if (effect.k === 'stayOwners' && !ownsActive(effect.kinds)) return 0;
      const startExpectedBonus = sum(board.tilesOfKind('start').map((tile) =>
        visits.passProb[tile] * balance.economy.startPassBonus + visits.landProb[tile] * balance.economy.startLandBonus));
      const turnFlow = startExpectedBonus - valueBoard(state, visits, match).forecasts[playerIndex].outgoingRentHazard;
      return effect.k === 'extraTurn' ? turnFlow : -turnFlow;
    }
    case 'jumpPlace': {
      const tile = board.tiles[effect.tile], owned = state.ownedByTile[effect.tile];
      if (!owned || owned.mortgaged) return 0;
      if (owned.owner === playerIndex) return 0;
      if (state.players[owned.owner].jail) return 0;
      if (tile.type === 'city') return -(cityRentQuote(state, tile, playerIndex, match)?.fullRent ?? 0);
      if (tile.id === 'hong-kong') return -Math.round(player.cash * balance.specialCity.hongKongRates[owned.level] / 10) * 10;
      if (tile.id === 'las-vegas') return -7 * balance.specialCity.lasVegasPerPip[owned.level];
      return 0;
    }
    case 'backward': case 'extraStepsOwners': case 'shiftOwners': case 'bodySwap':
    case 'waitForMe': case 'blindDate': case 'runningMan': case 'weather': return 0;
  }
}

function netWorth(state: GameState, board: BoardRuntime): number[] {
  const values = state.players.map((player) => player.bankruptRound ? 0 : player.cash + (player.deposit?.principal ?? 0));
  for (const [index, owned] of Object.entries(state.ownedByTile)) {
    if (!owned.mortgaged && !state.players[owned.owner].bankruptRound) values[owned.owner] += lotValue(board.tiles[Number(index)], owned);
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
  private readonly pacing: BoardPacing;
  private readonly tiles: TileTotals[];
  private readonly bigSwingMinCash: number;
  private readonly singaporeTile: number;
  private readonly pyongyangTile: number;
  private readonly jerusalemTile: number;
  private readonly bbcTile: number;
  private readonly devilsIslandTile: number;
  private readonly subsystemsByPlayer: Subsystems[];
  private readonly rounds: RoundSlice[] = [];
  private readonly decisions: GameTelemetry['decisions'] = {};
  private readonly players: PlayerExperience[];
  private readonly helplessRounds: number[];
  private readonly roundChoices = new Set<number>();
  private readonly roundMovers = new Set<number>();
  private readonly landed = new Map<number, Tile>();
  private readonly rentByPayer = new Map<number, CityRentAttribution>();
  private readonly activeStrikes = new Map<number, StrikeLayer[]>();
  private readonly pendingBail = new Map<number, { phase: 'waitingTurn' | 'awaitingStep' | 'inRescuedTurn'; turnStartNetWorth: number }>();
  private readonly removedDeposits = new Map<number, Deposit>();
  private turn: TurnSlice | undefined;
  private pendingHop: { playerIndex: number; tileIndex: number } | undefined;
  private pendingBbcRedraw: { playerIndex: number; discardedCard: NewsCard } | undefined;
  private casinoVisitor: { playerIndex: number; visitId: number } | undefined;
  private casinoJail: { playerIndex: number; variant: keyof Subsystems['casino'] } | undefined;
  private rank: RankRow[] | undefined;
  private bigSwings = 0;
  capped = false;

  constructor(
    private gameIndex: number, private seed: number, private agentsBySeat: AgentSpec[], private roundCap: number,
    private readonly match: MatchRuntime, private readonly visits: VisitProbabilities,
  ) {
    this.pacing = boardPacing(match.board);
    this.tiles = match.board.tiles.map(tileTotals);
    this.bigSwingMinCash = Math.round(match.balance.economy.startCash * 0.1);
    this.singaporeTile = match.board.tileAt('singapore');
    this.pyongyangTile = match.board.tileAt('pyongyang');
    this.jerusalemTile = match.board.tileAt('jerusalem');
    this.bbcTile = match.board.tileAt('bbc');
    this.devilsIslandTile = match.board.tileAt('devils-island');
    this.subsystemsByPlayer = agentsBySeat.map(emptySubsystems);
    this.players = agentsBySeat.map(() => ({
      turns: 0, passiveTurns: 0, activeTurns: 0, activePassiveTurns: 0,
      skips: { jail: 0, party: 0, stay: 0 }, maxConsecutiveHelplessRounds: 0,
    }));
    this.helplessRounds = agentsBySeat.map(() => 0);
  }

  private addIndirectValue(tile: number, amount: number): void {
    if (tile < 0) return;
    this.tiles[tile].indirectValue += amount;
    this.tiles[tile].phase[tilePhaseFor(this.state.round, this.pacing)].indirectValue += amount;
  }

  emit(event: Ev): void {
    if (this.capped) return;
    if (event.t === 'start') {
      this.state = event.state;
      this.ledger = new CashLedger(this.state.players.map((player) => player.cash), this.tiles, this.subsystemsByPlayer, this.match, this.pacing);
      return;
    }
    const state = this.state;
    switch (event.t) {
      case 'turn': {
        this.finishTurn();
        this.pendingBbcRedraw = undefined;
        if (event.round > state.round) this.finishRound();
        if (event.round > this.roundCap) { this.capped = true; return; }
        const playerIndex = state.turnOrder[event.turnIndex];
        const bail = this.pendingBail.get(playerIndex);
        if (bail?.phase === 'waitingTurn') bail.phase = 'awaitingStep';
        this.turn = { playerIndex, netWorth: netWorth(state, this.match.board), choices: 0, skipped: false };
        this.players[playerIndex].turns++;
        this.roundMovers.add(playerIndex);
        this.landed.clear();
        this.rentByPayer.clear();
        this.casinoVisitor = undefined;
        this.casinoJail = undefined;
        break;
      }
      case 'step': {
        if (event.step !== 'redeem' || !this.turn) break;
        const { playerIndex } = this.turn;
        const bail = this.pendingBail.get(playerIndex);
        if (bail?.phase === 'awaitingStep') {
          bail.phase = 'inRescuedTurn';
          bail.turnStartNetWorth = netWorth(state, this.match.board)[playerIndex];
        }
        break;
      }
      case 'news': {
        if (!this.pendingBbcRedraw) break;
        const { playerIndex, discardedCard } = this.pendingBbcRedraw;
        this.pendingBbcRedraw = undefined;
        if (this.bbcTile < 0) break;
        const estimate = (card: NewsCard) => estimateNewsCardValue(state, playerIndex, card, this.match, this.visits);
        this.addIndirectValue(this.bbcTile, estimate(event.card) - estimate(discardedCard));
        break;
      }
      case 'move':
        this.flushHop();
        if (event.how === 'hop' && event.to === (state.players[event.player].tile + 1) % this.match.board.count) {
          this.pendingHop = { playerIndex: event.player, tileIndex: event.to };
        }
        break;
      case 'cash': this.ledger.observe(event); break;
      case 'deposit': {
        const previous = state.players[event.player].deposit;
        if (!event.deposit && previous) this.removedDeposits.set(event.player, previous);
        break;
      }
      case 'bankrupt': {
        const bail = this.pendingBail.get(event.player);
        if (bail?.phase === 'inRescuedTurn') this.addIndirectValue(this.devilsIslandTile, -bail.turnStartNetWorth);
        this.pendingBail.delete(event.player);
        this.ledger.bankruptcy(event.player, state.players[event.player].cash);
        if (this.removedDeposits.delete(event.player)) this.subsystemsByPlayer[event.player].deposits.forfeited++;
        break;
      }
      case 'militaryStrike': {
        const { from, to } = event;
        const striker = state.ownedByTile[from]?.owner, before = state.ownedByTile[to];
        if (striker === undefined || !before || before.level <= 0) break;
        const { upgradeCost } = this.match.board.tiles[to];
        const sign = before.owner === striker ? -1 : 1;
        this.addIndirectValue(from, sign * upgradeCost);
        const strikes = this.activeStrikes.get(to) ?? [];
        strikes.push({ baseTile: from, striker, sign });
        this.activeStrikes.set(to, strikes);
        break;
      }
      case 'own': {
        const { owned, tile: tileIndex } = event;
        const previous = state.ownedByTile[tileIndex];
        if (!owned || !previous || owned.owner !== previous.owner) {
          this.activeStrikes.delete(tileIndex);
        } else if (owned.level > previous.level) {
          const strikes = this.activeStrikes.get(tileIndex);
          if (strikes) {
            strikes.length = Math.max(0, strikes.length - (owned.level - previous.level));
            if (!strikes.length) this.activeStrikes.delete(tileIndex);
          }
        }
        if (!owned) break;
        const totals = this.tiles[tileIndex], tile = this.match.board.tiles[tileIndex];
        totals.peakLevel = Math.max(totals.peakLevel, owned.level);
        if (!previous) {
          totals.firstBuyRound ??= state.round;
          const phaseBuyers = totals.phase[tilePhaseFor(state.round, this.pacing)].buyers;
          if (!phaseBuyers.includes(owned.owner)) phaseBuyers.push(owned.owner);
          if (state.round <= this.pacing.earlyEndRound && !totals.earlyBuyers.includes(owned.owner)) totals.earlyBuyers.push(owned.owner);
        }
        if ((tile.type === 'city' || tile.type === 'special-city') && owned.level === 1
          && previous?.owner === owned.owner && previous.level === 0) {
          const constructionCompanyTiles = this.match.board.tilesOfKind('construction-company').filter((index) => {
            const constructionCompany = state.ownedByTile[index];
            return constructionCompany?.owner === owned.owner && !constructionCompany.mortgaged;
          });
          for (const index of constructionCompanyTiles) this.addIndirectValue(index, tile.upgradeCost / constructionCompanyTiles.length);
        }
        break;
      }
      case 'skip': {
        this.pendingBail.delete(event.player);
        this.players[event.player].skips[event.reason]++;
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
        if (event.active && event.flag === 'jail') {
          this.pendingBail.delete(event.player);
          if (this.casinoJail?.playerIndex === event.player) {
            this.subsystemsByPlayer[this.casinoJail.playerIndex].casino[this.casinoJail.variant].jailed++;
            this.casinoJail = undefined;
          }
        }
        break;
      case 'over': this.rank = event.rank; break;
    }
    apply(state, event);
  }

  onTelemetry(entry: TelemetryEntry): void {
    if (this.capped) return;
    const state = this.state;
    const { specialCity, economy } = this.match.balance;
    switch (entry.t) {
      case 'land': {
        const { player, tile } = entry, landedTile = this.match.board.tiles[tile];
        if (this.pendingHop?.playerIndex === player && this.pendingHop.tileIndex === tile) this.pendingHop = undefined;
        this.landed.set(player, landedTile);
        // Snapshot rent modifiers and strike credits before any forced mortgage during payment.
        const rent = cityRentQuote(state, landedTile, player, this.match);
        this.rentByPayer.delete(player);
        if (rent) {
          const { fullRent, singaporeBonus, pyongyangSavings } = rent;
          const strikeCredits = this.cityStrikeCredits(landedTile, player);
          if (singaporeBonus || pyongyangSavings || strikeCredits.length) {
            this.rentByPayer.set(player, { tileIndex: tile, fullRent, singaporeBonus, pendingPyongyangSavings: pyongyangSavings, strikeCredits });
          }
        }
        if (landedTile.kind === 'casino') this.subsystemsByPlayer[player].casino[landedTile.casinoVariant ?? 'lucky'].visits++;
        this.tiles[tile].lands++;
        break;
      }
      case 'cash': {
        this.ledger.cash(entry, state, this.removedDeposits);
        const { meta, player, delta } = entry;
        switch (meta.source) {
          case 'zurichBonus': this.creditStrikeLayers(meta.tile, specialCity.zurichBonuses, delta); break;
          case 'rioBonus': this.creditStrikeLayers(meta.tile, specialCity.rioBonuses, delta); break;
          case 'newYorkBonus': this.creditStrikeLayers(meta.tile, specialCity.newYorkBonuses, delta); break;
          case 'propertyBuy': {
            const savings = this.match.board.tiles[meta.tile].price + delta;
            if (savings > 0) {
              this.addIndirectValue(this.jerusalemTile, savings);
              this.creditStrikeLayers(this.jerusalemTile, specialCity.jerusalemDiscounts, savings);
            }
            break;
          }
          case 'propertyBuyout': {
            const prevOwned = state.ownedByTile[meta.tile];
            const savings = prevOwned ? mortgagedBuyoutPrice(this.match.board.tiles[meta.tile], prevOwned, this.match) + delta : 0;
            if (savings > 0) {
              this.addIndirectValue(this.jerusalemTile, savings);
              this.creditStrikeLayers(this.jerusalemTile, specialCity.jerusalemDiscounts, savings);
            }
            break;
          }
          case 'redeem': {
            const full = meta.tiles.reduce((total, tileIndex) => total + lotValue(this.match.board.tiles[tileIndex], state.ownedByTile[tileIndex]), 0);
            const savings = full + delta;
            if (savings > 0) {
              this.addIndirectValue(this.jerusalemTile, savings);
              this.creditStrikeLayers(this.jerusalemTile, specialCity.jerusalemDiscounts, savings);
            }
            break;
          }
          case 'militaryStrikeFee':
            this.addIndirectValue(meta.tile, delta);
            break;
        }
        const { source } = meta;
        if (delta > 0 && this.bailProtectsCollections(player) && (source === 'zurichBonus' || source === 'rioBonus'
          || source === 'newYorkBonus' || source === 'mediaOrganizationBonus' || source === 'prisonIslandBonus' || source === 'news')) {
          this.addIndirectValue(this.devilsIslandTile, delta);
        }
        if (source === 'stockExchangeDividend') {
          for (const [index, owned] of Object.entries(state.ownedByTile)) {
            const tile = Number(index);
            if (owned.owner === player && this.match.board.tiles[tile].type === 'investment') this.addIndirectValue(tile, economy.stockExchangeDividend);
          }
        }
        break;
      }
      case 'transfer': {
        this.ledger.transfer(entry, state.round);
        const { meta, recipient, amount } = entry;
        const { source } = meta;
        if (this.bailProtectsCollections(recipient) && (source === 'cityRent' || source === 'transportCompanyRent'
          || source === 'chokepointToll' || source === 'hongKongLevy' || source === 'lasVegas'
          || (source === 'news' && meta.tile !== undefined))) {
          this.addIndirectValue(this.devilsIslandTile, amount);
        }
        switch (meta.source) {
          case 'hongKongLevy': this.creditStrikeLayers(meta.tile, specialCity.hongKongRates, amount); break;
          case 'lasVegas': this.creditStrikeLayers(meta.tile, specialCity.lasVegasPerPip, amount); break;
          case 'cityRent': {
            const rent = this.rentByPayer.get(entry.payer);
            if (rent?.tileIndex !== meta.tile) break;
            const paidShare = amount / rent.fullRent;
            this.addIndirectValue(this.singaporeTile, rent.singaporeBonus * paidShare);
            // One rent can post multiple cash transfers, but the discount applies once.
            this.addIndirectValue(this.pyongyangTile, rent.pendingPyongyangSavings);
            rent.pendingPyongyangSavings = 0;
            for (const { baseTile, value } of rent.strikeCredits) this.addIndirectValue(baseTile, value * paidShare);
            break;
          }
        }
        break;
      }
      case 'bail':
        pickRate(this.subsystemsByPlayer[entry.player].bail, entry.accepted);
        if (entry.accepted) {
          if (this.casinoJail?.playerIndex === entry.player) this.casinoJail = undefined;
          this.settleRescuedTurn(entry.player);
          this.pendingBail.set(entry.player, { phase: 'waitingTurn', turnStartNetWorth: 0 });
        }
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
          const phase = tile.phase[tilePhaseFor(this.state.round, this.pacing)];
          phase.buyOpportunities++;
          if (answer === true) { tile.buys++; phase.buys++; }
        } else if (prompt.mode === 'upgrade') {
          tile.upgradeOpportunities++;
          if (answer === true) tile.upgrades++;
        } else {
          pickRate(subsystems.mortgagedBuyout, answer === true);
        }
        break;
      }
      case 'pick':
        if (prompt.rule.k === 'any' && this.landed.get(playerIndex)?.kind === 'bank') pickRate(subsystems.voluntaryMortgage, answer !== null);
        if (prompt.rule.k === 'redeem') pickRate(subsystems.redeem, answer !== null);
        if (prompt.context.reason === 'militaryStrike') {
          pickRate(subsystems.militaryStrike, Array.isArray(answer) && answer.length > 0);
          if (Array.isArray(answer) && answer.length > 0) {
            const leader = ranking(this.state, this.match).find((row) => row.player !== playerIndex)?.player;
            if (answer.some((tile) => this.state.ownedByTile[tile]?.owner === playerIndex)) subsystems.militaryStrike.selfTargets++;
            if (leader !== undefined && answer.some((tile) => this.state.ownedByTile[tile]?.owner === leader)) subsystems.militaryStrike.leaderTargets++;
          }
        }
        break;
      case 'deposit': {
        const placed = !!answer && typeof answer === 'object' && 'principal' in answer;
        pickRate(subsystems.deposits, placed);
        if (placed) {
          subsystems.deposits.totalPrincipal += answer.principal;
          subsystems.deposits.totalTermRounds += answer.termRounds;
        }
        break;
      }
      case 'news':
        pickRate(subsystems.redraw, answer === true);
        if (answer === true) this.pendingBbcRedraw = { playerIndex, discardedCard: prompt.card };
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

  private forEachStrikeLayer(tileIndex: number, level: number, levelCount: number, credit: (strike: StrikeLayer, higherLevel: number) => void): void {
    const strikes = this.activeStrikes.get(tileIndex);
    if (!strikes) return;
    // The most recent strike accounts for the first missing level.
    for (let index = strikes.length - 1, higherLevel = level + 1; index >= 0 && higherLevel < levelCount; index--, higherLevel++) {
      const strike = strikes[index];
      if (!this.state.players[strike.striker].bankruptRound) credit(strike, higherLevel);
    }
  }

  private creditStrikeLayers(tileIndex: number, rates: readonly number[], actualAmount: number): void {
    if (tileIndex < 0) return;
    const owned = this.state.ownedByTile[tileIndex];
    if (!owned) return;
    const actualRate = rates[owned.level];
    if (!actualRate) return;
    this.forEachStrikeLayer(tileIndex, owned.level, rates.length, (strike, higherLevel) => {
      this.addIndirectValue(strike.baseTile, strike.sign * actualAmount * (rates[higherLevel] - rates[higherLevel - 1]) / actualRate);
    });
  }

  private cityStrikeCredits(landedTile: Tile, payer: number): StrikeCredit[] {
    const credits: StrikeCredit[] = [];
    const state = this.state, owned = state.ownedByTile[landedTile.i];
    if (!owned || !(this.activeStrikes.has(landedTile.i) || this.activeStrikes.has(this.singaporeTile) || this.activeStrikes.has(this.pyongyangTile))) return credits;
    const { singaporeRentBonuses, pyongyangRentDiscounts } = this.match.balance.specialCity;
    const singapore = this.singaporeTile >= 0 ? state.ownedByTile[this.singaporeTile] : undefined;
    const pyongyang = this.pyongyangTile >= 0 ? state.ownedByTile[this.pyongyangTile] : undefined;
    const singaporeActive = singapore?.owner === owned.owner && !singapore.mortgaged;
    const pyongyangActive = pyongyang?.owner === payer && !pyongyang.mortgaged;
    const boost = singaporeActive ? singaporeRentBonuses[singapore.level] : 0;
    const discount = pyongyangActive ? pyongyangRentDiscounts[pyongyang.level] : 0;
    const rents = this.match.board.cityRent(landedTile);
    const monopolyBoost = hasMonopoly(state, landedTile, this.match) ? this.match.balance.city.monopolyRentBonus : 0;
    const rentAt = (cityLevel: number, sgBoost: number, pyDiscount: number) =>
      Math.round(rents[cityLevel] * (1 + (monopolyBoost + sgBoost)) * (1 - pyDiscount));
    const addCredit = (strike: StrikeLayer, difference: number) => credits.push({ baseTile: strike.baseTile, value: strike.sign * difference });

    this.forEachStrikeLayer(landedTile.i, owned.level, rents.length, (strike, higherLevel) => {
      addCredit(strike, rentAt(higherLevel, boost, discount) - rentAt(higherLevel - 1, boost, discount));
    });
    if (singaporeActive) {
      this.forEachStrikeLayer(this.singaporeTile, singapore.level, singaporeRentBonuses.length, (strike, higherLevel) => {
        addCredit(strike, rentAt(owned.level, singaporeRentBonuses[higherLevel], discount)
          - rentAt(owned.level, singaporeRentBonuses[higherLevel - 1], discount));
      });
    }
    if (pyongyangActive) {
      this.forEachStrikeLayer(this.pyongyangTile, pyongyang.level, pyongyangRentDiscounts.length, (strike, higherLevel) => {
        addCredit(strike, rentAt(owned.level, boost, pyongyangRentDiscounts[higherLevel - 1])
          - rentAt(owned.level, boost, pyongyangRentDiscounts[higherLevel]));
      });
    }
    return credits;
  }

  private bailProtectsCollections(playerIndex: number): boolean {
    return this.pendingBail.get(playerIndex)?.phase === 'waitingTurn' && this.turn?.playerIndex !== playerIndex;
  }

  private settleRescuedTurn(playerIndex: number): void {
    const bail = this.pendingBail.get(playerIndex);
    if (bail?.phase !== 'inRescuedTurn') return;
    this.addIndirectValue(this.devilsIslandTile, netWorth(this.state, this.match.board)[playerIndex] - bail.turnStartNetWorth);
    this.pendingBail.delete(playerIndex);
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
    this.settleRescuedTurn(turn.playerIndex);
    this.turn = undefined;
    const experience = this.players[turn.playerIndex];
    if (!turn.skipped) experience.activeTurns++;
    if (!turn.choices) {
      experience.passiveTurns++;
      if (!turn.skipped) experience.activePassiveTurns++;
    }
    const values = netWorth(this.state, this.match.board);
    for (let playerIndex = 0; playerIndex < values.length; playerIndex++) {
      const before = turn.netWorth[playerIndex];
      const swing = Math.abs(values[playerIndex] - before);
      if (before > 0 && swing >= before * 0.2 && swing >= this.bigSwingMinCash) this.bigSwings++;
    }
  }

  private finishRound(completed = true): void {
    const state = this.state;
    const values = netWorth(state, this.match.board);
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
    const finalRank = this.rank ?? ranking(state, this.match), winner = finalRank[0].player;
    const partialRound = outcome === 'lastSurvivor' && state.turnOrder.indexOf(winner) > state.turnIndex;
    if (!this.capped) {
      this.finishTurn();
      this.finishRound(!partialRound);
    }
    for (const [index, owned] of Object.entries(state.ownedByTile)) {
      if (owned.mortgaged || state.players[owned.owner].bankruptRound) continue;
      const tileIndex = Number(index);
      this.tiles[tileIndex].endingAssetValue += lotValue(this.match.board.tiles[tileIndex], owned);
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
