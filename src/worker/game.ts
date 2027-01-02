import { depositInterestFor, luckyCasinoPayoutFor, stakesCasinoPayoutFor, type BalanceConfig, type BalanceOverride, type CasinoVariant, type InvestmentTileKind } from '../shared/balance';
import type { Tile, TileId, TileType } from '../shared/catalog';
import {
  accountsForCashSource, cloneEconomy, createEconomy, executeEconomyAction, legalEconomyActions, playerAccount,
  quoteEconomy, recordBoardSignal, stepEconomyRound, validateEconomyAction,
  type BoardSignal, type EconomyActionContext, type EconomyTransition,
} from '../shared/economy';
import { DEFAULT_MATCH, normalizeSettings, resolveMatch, type BoardRuntime, type MatchRuntime } from '../shared/match';
import { apply, canMortgage, canPick, cityRentQuote, command, lotValue, propertyBuyPrice, propertyBuyoutPrice, propertyRedeemPrice, ranking, stats } from '../shared/state';
import type { Answer, BonusTrigger, CashReason, CasinoRoll, Cmd, Ev, GameState, LogEntry, Notice, OrderPass, Owned, PickItem, Prompt, Settings, ToastData } from '../shared/types';
import { buildLuckDeck, buildNewsDeck, type Def as NewsDef } from './news';

const PROMPT_TIMEOUT_MS = 60_000;
const OFFLINE_PROMPT_TIMEOUT_MS = 8_000; // long enough to reload the page
const BOT_REPLY_DELAY_MS = 300;
const MAX_CONSECUTIVE_TIMEOUTS = 20; // nobody is playing (an open tab alone keeps the room up), so the game ends

const BONUS_SOURCES = {
  zurich: 'zurichBonus', rio: 'rioBonus', 'new-york': 'newYorkBonus',
  bbc: 'mediaOrganizationBonus', 'devils-island': 'prisonIslandBonus',
} as const satisfies Partial<Record<TileId, string>>;
type BonusTile = keyof typeof BONUS_SOURCES;
type BonusSource = (typeof BONUS_SOURCES)[BonusTile];

type MortgageKind = 'forced' | 'voluntary';

type CashMeta =
  | { source: 'economyAction' }
  | { source: 'startPass' | 'startLand' | 'stockExchangeDividend' | 'depositPlacement' | 'taxFlat' | 'taxPercentage' | 'nightclub' | 'devCash' }
  | { source: BonusSource | 'oilCompanyPass' | 'cityRent' | 'transportCompanyRent' | 'chokepointToll' | 'hongKongLevy' | 'lasVegas' | 'propertyBuy' | 'propertyBuyout' | 'propertyUpgrade' | 'militaryStrikeFee' | 'militaryStrikeLoot'; tile: number }
  | { source: 'news'; tile?: number }
  | { source: 'depositEarlyPrincipal' | 'depositMaturityPrincipal'; principal: number }
  | { source: 'mortgage'; rate: number; mortgageKind: MortgageKind; tiles: readonly number[] }
  | { source: 'redeem'; tiles: readonly number[] }
  | { source: 'casinoStake' | 'casinoPayout'; variant: CasinoVariant };

export type TelemetryEntry =
  | { t: 'land'; player: number; tile: number }
  | { t: 'cash'; player: number; delta: number; meta: CashMeta }
  | { t: 'transfer'; payer: number; recipient: number; amount: number; cashPaid: number; meta: CashMeta }
  | { t: 'bail'; player: number; accepted: boolean };

export interface Host {
  emit(ev: Ev): void; // tell every client
  online(player: number): boolean;
  bot(player: number): boolean; // a bot is not waited for: it answers after BOT_REPLY_DELAY_MS
  botAnswer?(ask: Extract<Ev, { t: 'ask' }>, game: Game): Promise<Answer> | Answer;
  anyOnline(): boolean;
  sync?(replaying: boolean): Promise<boolean> | boolean;
  save(): void; // the game waits: write down where it stands
  readonly dev: boolean; // a dev room: its roll question also takes the commands of the dev panel
  onAsk?(ask: Extract<Ev, { t: 'ask' }>): void; // a replay can open a question without broadcasting it
  onTelemetry?(entry: TelemetryEntry): void;
  stopAtTurn?(round: number, turnIndex: number): boolean;
}
interface Pending { id: number; player: number; prompt: Prompt; askEvent: Extract<Ev, { t: 'ask' }>; resolve(answer: Answer): void; deadlineAt: number; durationMs: number; emitted: boolean }
// What the next move of a player is bent by (news events). They never show: the news card said it.
export interface MoveMods { extraSteps: boolean; halfSteps: boolean; backward: boolean; blindDate: boolean }
const emptyMoveMods = (): MoveMods => ({ extraSteps: false, halfSteps: false, backward: false, blindDate: false });

// What a restart keeps of a game: how a turn began (a checkpoint), and what that turn has taken from outside since (the tape: its dice, and the answers it was given).
interface TapeEntry { kind: string; value: unknown } // kind: 'rnd' or the kind of prompt answered
export interface TurnCheckpoint { S: GameState; moveMods: MoveMods[]; nextAskId: number; forfeitedPlayers: number[]; turnIndex: number; round: number; riggedDraws: number[] }
export interface Saved { checkpoint: TurnCheckpoint; tape: readonly TapeEntry[]; deadlineAt: number; consecutiveTimeouts: number; pausedAt: number; concededPlayers?: number[] } // concededPlayers: a mid-turn bankruptcy is not on the tape: it was no input the game asked for

function cloneLogEntry(entry: LogEntry): LogEntry {
  if (entry.k === 'freeMilitaryStrike') return { ...entry, tiles: entry.tiles.slice() };
  if (entry.k !== 'cash' && entry.k !== 'transfer') return { ...entry };
  const reason = { ...entry.reason };
  if ('tiles' in reason) reason.tiles = reason.tiles.slice();
  if (reason.k === 'bonus') reason.trigger = { ...reason.trigger };
  return { ...entry, reason };
}

function cloneGameState(state: GameState, includeLog = true): GameState {
  const ownedByTile: GameState['ownedByTile'] = {};
  for (const key of Object.keys(state.ownedByTile)) {
    const tile = +key;
    ownedByTile[tile] = { ...state.ownedByTile[tile] };
  }
  return {
    ...state,
    ...(state.economy ? { economy: cloneEconomy(state.economy) } : {}),
    settings: { ...state.settings },
    players: state.players.map((player) => ({ ...player, deposit: player.deposit && { ...player.deposit } })),
    ownedByTile,
    turnOrder: state.turnOrder.slice(),
    bankruptOrder: state.bankruptOrder.slice(),
    log: includeLog ? state.log.map((line) => ({ ...line, entry: cloneLogEntry(line.entry) })) : [],
  };
}

const cloneMoveMods = (moveMods: MoveMods[]): MoveMods[] => moveMods.map((mods) => ({ ...mods }));

function cloneTurnCheckpoint(checkpoint: Omit<TurnCheckpoint, 'forfeitedPlayers'> & { forfeitedPlayers: Iterable<number> }): TurnCheckpoint {
  return {
    ...checkpoint,
    S: cloneGameState(checkpoint.S),
    moveMods: cloneMoveMods(checkpoint.moveMods),
    forfeitedPlayers: [...checkpoint.forfeitedPlayers],
    riggedDraws: checkpoint.riggedDraws.slice(),
  };
}

/** The game before its first turn. */
export const fresh = (players: { name: string; color: number }[], settings: Settings, extraBalanceOverride?: BalanceOverride): TurnCheckpoint => {
  const normalized = normalizeSettings(settings);
  const match = resolveMatch(normalized, extraBalanceOverride);
  const economy = createEconomy(match.economy, players.map(() => match.balance.economy.startCash));
  const startTile = Math.max(0, match.board.kindAt('start'));
  return {
    S: {
      ...(economy ? { economy } : {}),
      settings: normalized, ownedByTile: {}, turnOrder: players.map((_, i) => i), turnIndex: 0, round: 1, step: null, bankruptOrder: [], over: false, log: [],
      players: players.map((p) => ({ ...p, cash: match.balance.economy.startCash, deposit: null, tile: startTile, jail: false, party: false, stay: false, bankruptRound: 0 })),
    },
    moveMods: players.map(emptyMoveMods), nextAskId: 1, forfeitedPlayers: [], turnIndex: 0, round: 1, riggedDraws: [],
  };
};

// What a player who does not answer in time gets.
function fallback(p: Prompt): Answer {
  switch (p.k) {
    case 'roll': return true;
    case 'pick': {
      if (p.optional) return null;
      if (p.rule.k !== 'raise') return p.items.slice(0, 1).map((x) => x.index);
      let need = p.rule.need - p.rule.cash; // the fewest properties that raise enough
      const sel: number[] = [];
      for (const x of [...p.items].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))) { if (need <= 0) break; sel.push(x.index); need -= x.amount ?? 0; }
      return sel;
    }
    case 'deposit': return null; // the offer lapses: no deposit is placed
    case 'casino': return p.view.stage === 'bet' ? { act: 'roll', bet: p.view.bet, pickedNumber: 6 } : { act: 'cash' };
    default: return false; // deed, confirm, news
  }
}

// An answer from a client is only taken if it fits the question.
export function validateAnswer(p: Prompt, v: unknown, balance = DEFAULT_MATCH.balance): Answer | undefined {
  switch (p.k) {
    case 'roll': return v === true ? true : undefined;
    case 'deed': case 'confirm': case 'news': return typeof v === 'boolean' ? v : undefined;
    case 'pick': {
      if (v === null) return p.optional ? null : undefined;
      if (!Array.isArray(v) || new Set(v).size !== v.length) return undefined;
      const by = new Map(p.items.map((x) => [x.index, x.amount ?? 0]));
      if (!v.every((i) => by.has(i))) return undefined;
      const sum = v.reduce((s: number, i: number) => s + (by.get(i) ?? 0), 0), r = p.rule;
      return canPick(r, v.length, sum) ? (v as number[]) : undefined;
    }
    case 'deposit': {
      if (v === null) return null;
      const d = v as { principal?: unknown; termRounds?: unknown } | null;
      if (!d || typeof d !== 'object') return undefined;
      const ok = Number.isInteger(d.principal) && (d.principal as number) % balance.deposit.step === 0 && (d.principal as number) >= balance.deposit.step && (d.principal as number) <= p.maxPrincipal && Number.isInteger(d.termRounds) && (d.termRounds as number) >= balance.deposit.minRounds && (d.termRounds as number) <= balance.deposit.maxRounds;
      return ok ? { principal: d.principal as number, termRounds: d.termRounds as number } : undefined;
    }
    case 'casino': {
      const a = v as { act?: unknown; bet?: unknown; pickedNumber?: unknown } | null;
      if (!a || typeof a !== 'object') return undefined;
      if (a.act === 'cash') return p.view.stage === 'again' ? { act: 'cash' } : undefined;
      if (a.act !== 'roll') return undefined;
      const bet = a.bet, lucky = p.view.variant === 'lucky', pickedNumber = a.pickedNumber;
      if (typeof bet !== 'number' || !Number.isInteger(bet) || bet % balance.casino.betStep !== 0 || bet < balance.casino.minBet[p.view.variant] || bet > p.view.maxBet) return undefined;
      return lucky ? (typeof pickedNumber === 'number' && Number.isInteger(pickedNumber) && pickedNumber >= 1 && pickedNumber <= 6 ? { act: 'roll', bet, pickedNumber } : undefined) : { act: 'roll', bet };
    }
  }
}

export { fallback as defaultAnswer };

export function preRollContext(state: GameState, player: number): EconomyActionContext {
  return { phase: 'preRoll', player, cash: state.players[player].cash, round: state.round };
}

interface GameOptions {
  checkpointing?: boolean;
  silent?: boolean;
  rng?: () => number;
  match?: MatchRuntime;
  balanceOverride?: BalanceOverride;
}

export class Game {
  readonly match: MatchRuntime;
  readonly board: BoardRuntime;
  readonly balance: BalanceConfig;
  readonly luckDeck: readonly NewsDef[];
  readonly newsDeck: readonly NewsDef[];
  readonly S: GameState;
  readonly silent: boolean;
  moveMods: MoveMods[];
  extraTurn = false;
  passedPlayers = new Set<number>();
  private readonly rng: () => number;
  private riggedDraws: number[] = [];
  private nextAskId: number;
  private pending: Pending | null = null;
  private disposed = false;
  private forfeitedPlayers: Set<number>;
  private concededPlayers = new Set<number>();
  private turnTape: TapeEntry[] | null;
  private replayTape: readonly TapeEntry[] | null = null; // null once the game is live
  private replayIndex = 0;
  private restoredDeadlineAt = 0;
  private consecutiveTimeouts = 0;
  pausedAt = 0; // a dev room's pause: the epoch ms the game froze at. While set, no question's clock runs (answers are still taken) and a pending `deadlineAt` keeps its frozen deadline
  private onReplayCaughtUp?: () => void;

  /** A game standing at a checkpoint: a new one (`fresh`), or the one a restart found.
   * Disable checkpointing for throwaway games that can discard prior log history. */
  constructor(private host: Host, private checkpoint: TurnCheckpoint, { checkpointing = true, silent = false, rng = Math.random, match, balanceOverride }: GameOptions = {}) {
    this.match = match ?? resolveMatch(checkpoint.S.settings, balanceOverride);
    this.board = this.match.board;
    this.balance = this.match.balance;
    this.luckDeck = buildLuckDeck(this.board);
    this.newsDeck = buildNewsDeck(this.board);
    this.silent = silent;
    this.rng = rng;
    this.turnTape = checkpointing ? [] : null;
    this.S = cloneGameState(checkpoint.S, checkpointing && !silent);
    this.moveMods = cloneMoveMods(checkpoint.moveMods);
    this.nextAskId = checkpoint.nextAskId;
    this.forfeitedPlayers = new Set(checkpoint.forfeitedPlayers);
    this.riggedDraws = [...(checkpoint.riggedDraws ?? [])]; // a game saved before the dev panel has none
  }

  /** The ask a reconnecting client still has to see. */
  get openAskEvent() { return this.pending?.emitted ? this.pending.askEvent : null; }
  get openClockEvent(): Extract<Ev, { t: 'clock' }> | null {
    const pend = this.pending;
    if (!pend?.emitted || !pend.deadlineAt || !Number.isFinite(pend.deadlineAt) || this.host.bot(pend.player)) return null;
    const remainingMs = Math.max(0, pend.deadlineAt - (this.pausedAt || Date.now()));
    // A restored question keeps its deadline, but its original duration was not stored.
    const totalMs = pend.durationMs || (this.host.online(pend.player) ? PROMPT_TIMEOUT_MS : OFFLINE_PROMPT_TIMEOUT_MS);
    return { t: 'clock', remainingMs, totalMs };
  }
  get deadlineAt() { return this.pending?.emitted ? this.pending.deadlineAt : 0; }
  /** What a restart needs to bring the game back. */
  get saved(): Saved {
    if (!this.turnTape) throw new Error('checkpoint-disabled');
    return { checkpoint: this.checkpoint, tape: this.turnTape, deadlineAt: this.deadlineAt, consecutiveTimeouts: this.consecutiveTimeouts, pausedAt: this.pausedAt, concededPlayers: [...this.concededPlayers] };
  }

  // ---- Chance and the tape ----
  // The game is a chain of awaits, which a restart cannot carry over. A turn can be played again though: from its checkpoint, fed from the tape instead of the dice and the
  // players, it ends up where it stood. That holds while everything a turn takes from outside comes through `rnd` and `ask`, and while the clients hear nothing of the replay.
  private next(kind: string): TapeEntry | undefined {
    const e = this.replayTape?.[this.replayIndex];
    if (e) {
      this.replayIndex++;
      if (e.kind !== kind) throw new Error(`tape-kind-mismatch:${e.kind}:${kind}`);
      this.turnTape?.push(e);
      return e;
    }
    if (this.replayTape) { this.replayTape = null; this.onReplayCaughtUp?.(); } // the tape is spent: live from here
  }
  /** 1..max */
  rnd(max: number): number {
    const e = this.next('rnd'), rigged = this.riggedDraws.shift(); // a draw of the replay takes its turn in the queue too, so the queue stands where it stood
    if (e) return e.value as number;
    const v = Math.min(max, rigged ?? 1 + Math.floor(this.rng() * max));
    this.turnTape?.push({ kind: 'rnd', value: v });
    return v;
  }
  d6() { return this.rnd(6); }
  pick<T>(a: readonly T[]): T { return a[this.rnd(a.length) - 1]; }
  coin() { return this.rnd(2) === 1; }

  // ---- Events ----
  emit(ev: Ev) {
    if (this.silent && (ev.t === 'log' || ev.t === 'toast' || ev.t === 'notice')) return;
    apply(this.S, ev);
    if (!this.replayTape) this.host.emit(ev); // an event of the replay is no news to the clients
  }
  log(entry: LogEntry) { this.emit({ t: 'log', entry }); }
  toast(toast: ToastData) { this.emit({ t: 'toast', toast }); }
  notice(notice: Notice) { this.emit({ t: 'notice', notice }); }
  private applyEconomyTransition({ events, cashTransfers }: EconomyTransition) {
    for (const ev of events) this.emit({ t: 'economy', ev });
    for (const { player, delta, category } of cashTransfers) {
      this.cash(player, delta, { k: 'economyAction', category }, { source: 'economyAction' });
    }
  }

  private boardSignal(signal: BoardSignal) {
    if (this.S.economy) this.applyEconomyTransition(recordBoardSignal(this.S.economy, signal));
  }

  private recordCash(player: number, delta: number, reason: CashReason, meta: CashMeta) {
    const round = this.S.round, tile = 'tile' in meta ? meta.tile : 'tile' in reason ? reason.tile : undefined;
    const post = (category: string, change: number) => {
      const [from, to] = accountsForCashSource(category, player, change);
      this.boardSignal({ k: 'cashFlow', posting: { from, to, amount: Math.abs(change), category, round, ...(tile !== undefined && { tile }) } });
    };
    if (meta.source === 'depositMaturityPrincipal') {
      post(meta.source, meta.principal);
      if (delta !== meta.principal) post('depositInterest', delta - meta.principal);
    } else post(meta.source, delta);
    if (reason.k === 'taxFlat' || reason.k === 'taxPercentage') {
      this.boardSignal({ k: 'taxPaid', player, tile: reason.tile, amount: -delta, round });
    }
  }

  /** The one place a player's cash changes: the log says by how much, and what for. */
  cash(player: number, delta: number, reason: CashReason, meta: CashMeta, mode?: 'partial') {
    if (!delta) return;
    this.emit({ t: 'cash', player, delta });
    // Economy-initiated payments already carry their posting in the transition.
    if (this.S.economy && meta.source !== 'economyAction') this.recordCash(player, delta, reason, meta);
    if (delta > 0) this.earnFromTile(player, meta, delta);
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'cash', player, delta, meta });
    if (!this.silent) this.log({ k: 'cash', player, delta, reason, mode });
  }
  /** What a tile pays its owner (rent, toll, bonus) goes on the tile's own tally as well. */
  private earnFromTile(recipient: number, meta: CashMeta, amount: number) {
    const tile = 'tile' in meta ? meta.tile : undefined;
    if (tile !== undefined && this.S.ownedByTile[tile]?.owner === recipient) this.emit({ t: 'earn', tile, amount });
  }
  /** The upgrade a construction company makes free is `saved` to its owner, no cash moves: it counts as the company's earnings, shared among the owner's companies (the first takes the odd rest). */
  private earnFreeUpgrade(player: number, saved: number) {
    const constructionCompanyTiles = this.board.tilesOfKind('construction-company').filter((tile) => { const o = this.S.ownedByTile[tile]; return o?.owner === player && !o.mortgaged; });
    const share = Math.floor(saved / constructionCompanyTiles.length);
    constructionCompanyTiles.forEach((tile, n) => this.emit({ t: 'earn', tile, amount: share + (n ? 0 : saved - share * constructionCompanyTiles.length) }));
  }
  /** Estate liquidation credits the recipient directly because the estate value is outside the payer's cash balance. */
  private xfer(payer: number, recipient: number, amount: number, reason: CashReason, meta: CashMeta, cashPaid = amount, mode?: 'partial' | 'bankrupt') {
    if (cashPaid) this.emit({ t: 'cash', player: payer, delta: -cashPaid });
    this.emit({ t: 'cash', player: recipient, delta: amount });
    if (this.S.economy) {
      const round = this.S.round, tile = 'tile' in meta ? meta.tile : undefined;
      const to = playerAccount(recipient);
      if (cashPaid) this.boardSignal({ k: 'cashFlow', posting: {
        from: playerAccount(payer), to, amount: cashPaid, category: meta.source, round, ...(tile !== undefined && { tile }),
      } });
      if (amount > cashPaid) this.boardSignal({ k: 'cashFlow', posting: {
        from: 'bank', to, amount: amount - cashPaid, category: 'estateLiquidation', round, ...(tile !== undefined && { tile }),
      } });
      if (meta.source === 'cityRent' || meta.source === 'transportCompanyRent') {
        this.boardSignal({ k: 'rentPaid', payer, recipient, tile: meta.tile, amount, round });
      }
    }
    this.earnFromTile(recipient, meta, amount);
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'transfer', payer, recipient, amount, cashPaid, meta });
    if (!this.silent) this.log({ k: 'transfer', payer, recipient, amount, reason, mode });
  }
  own(tile: number, owned: Owned | null) { this.emit({ t: 'own', tile, owned }); }
  move(player: number, to: number, how: 'hop' | 'jump') { this.emit({ t: 'move', player, to, how }); }

  // ---- Prompts ----
  private cannotAnswer(player: number) { return this.forfeitedPlayers.has(player) || !!this.S.players[player].bankruptRound; }
  async ask(player: number, prompt: Prompt): Promise<Answer> {
    const id = this.nextAskId++, replaying = !!this.replayTape;
    const past = this.next(prompt.k);
    if (past) return past.value as Answer;
    const synced = !this.disposed && !this.S.over && !this.cannotAnswer(player) && this.host.sync
      ? await this.host.sync(replaying) : false;
    return new Promise((resolve) => {
      if (this.disposed) return;
      if (this.S.over) return resolve(fallback(prompt));
      const askEvent = { t: 'ask', id, player, prompt } as const;
      const pend: Pending = { id, player, prompt, askEvent, resolve, deadlineAt: 0, durationMs: 0, emitted: false };
      this.pending = pend;
      const restoringAsk = replaying && !synced;
      if (restoringAsk) {
        pend.emitted = true;
        pend.deadlineAt = this.restoredDeadlineAt; // the clients already saw the ask, and its clock runs on
      } else {
        // After sync releases, resolve non-casino bot prompts in the same wakeup instead of scheduling a 300 ms alarm and intermediate room save.
        if (!this.cannotAnswer(player) && !this.pausedAt && this.host.anyOnline() && this.host.bot(player) && prompt.k !== 'casino') {
          void this.resolveBotAnswer(pend).then((answer) => {
            if (this.disposed || this.pending !== pend) return;
            if (this.pausedAt || !this.host.anyOnline()) {
              pend.emitted = true;
              this.emit(askEvent);
              this.arm(pend);
              if (this.turnTape) this.host.save();
              this.host.onAsk?.(askEvent);
              return;
            }
            this.settle(pend, answer);
          });
          return;
        }
        pend.emitted = true;
        this.emit(askEvent);
      }
      if (this.cannotAnswer(player)) return this.settle(pend, fallback(prompt));
      if (!restoringAsk) {
        this.arm(pend);
        if (this.turnTape) this.host.save();
      }
      this.host.onAsk?.(askEvent);
    });
  }
  private validatePending({ player, prompt }: Pending, value: unknown): Answer | undefined {
    if (prompt.k !== 'roll' || value === true) return validateAnswer(prompt, value, this.balance);
    const { economy } = this.S;
    if (economy && this.S.step === 'roll' && (prompt.economyActionsUsed ?? 0) < economy.config.maxTurnActions) {
      return validateEconomyAction(economy, preRollContext(this.S, player), value);
    }
  }
  private async resolveBotAnswer(pend: Pending): Promise<Answer> {
    let answer = fallback(pend.prompt);
    if (this.host.botAnswer) {
      try {
        const chosen = this.validatePending(pend, await this.host.botAnswer(pend.askEvent, this));
        if (chosen !== undefined) answer = chosen;
      } catch (err) {
        console.error('bot-fallback', err);
      }
    }
    return answer;
  }
  private settle(pend: Pending, answer: Answer) {
    if (this.pending !== pend) return;
    this.pending = null;
    this.turnTape?.push({ kind: pend.prompt.k, value: answer });
    if (pend.emitted) this.emit({ t: 'close', id: pend.id });
    pend.resolve(answer);
  }
  private arm(pend: Pending) {
    if (this.pausedAt) { this.emit({ t: 'clock', remainingMs: 0 }); return; } // frozen: whatever `deadlineAt` the question has (0 if it was asked in the freeze) is kept, to be moved forward on resume
    const bot = this.host.bot(pend.player), durationMs = this.host.anyOnline() ? (bot ? BOT_REPLY_DELAY_MS : this.host.online(pend.player) ? PROMPT_TIMEOUT_MS : OFFLINE_PROMPT_TIMEOUT_MS) : 0; // nobody is watching: the game waits
    pend.durationMs = durationMs;
    pend.deadlineAt = durationMs && Date.now() + durationMs;
    this.emit({ t: 'clock', remainingMs: bot ? 0 : durationMs }); // everybody sees the time left (a bot's beat is not worth a gauge)
  }
  answer(player: number, id: number, value: unknown) {
    const pend = this.pending;
    if (!pend?.emitted || pend.id !== id || pend.player !== player) return;
    // A dev room's roll question also takes the panel's commands. One that makes no sense is an answer of nothing (false): the question is asked again, and the panel never ends up without it.
    let a = this.validatePending(pend, value);
    if (a === undefined && this.host.dev && pend.prompt.k === 'roll') a = command(this.S, value, this.match) ?? false;
    if (a === undefined) return;
    this.consecutiveTimeouts = 0;
    this.settle(pend, a);
  }
  /** Somebody connected or left: the clock on the open question runs differently now. */
  presence() { if (this.pending?.emitted) this.arm(this.pending); }
  /** A dev room's pause: no question's clock runs and none is counted a lapse, but answers are still taken. On resume the pending deadline moves forward by the freeze; a question asked in the freeze gets its clock now. */
  setPaused(paused: boolean, now = Date.now()) {
    if (paused === !!this.pausedAt) return;
    if (paused) this.pausedAt = now;
    else {
      const shift = now - this.pausedAt, pend = this.pending?.emitted ? this.pending : null;
      this.pausedAt = 0;
      if (pend?.deadlineAt) { pend.deadlineAt += shift; this.emit({ t: 'clock', remainingMs: pend.deadlineAt - now, totalMs: pend.durationMs || undefined }); } // its clock picks up where it stood
      else if (pend) this.arm(pend); // asked in the freeze: it gets the clock its presence allows
    }
    this.emit({ t: 'paused', paused });
    if (this.turnTape) this.host.save();
  }
  /** The clock of the open question may have run out: a bot picks its move, otherwise the default answer is taken (true). */
  async tick(now: number) {
    const pend = this.pending;
    if (this.pausedAt || !pend?.emitted || !pend.deadlineAt || pend.deadlineAt > now) return false;
    const isBot = this.host.bot(pend.player);
    const answer = isBot ? await this.resolveBotAnswer(pend) : fallback(pend.prompt);
    if (isBot && (this.pending !== pend || this.pausedAt)) return false;
    if (!isBot) this.consecutiveTimeouts++;
    this.settle(pend, answer);
    return true;
  }
  forfeit(player: number) {
    this.forfeitedPlayers.add(player);
    if (this.pending?.player === player) this.settle(this.pending, fallback(this.pending.prompt));
  }
  /** A player still in the room declares bankruptcy (`forfeit` covers leaving). `concededPlayers` goes with the
   * save so a restart mid-turn puts them out again: the tape holds only what a turn took from outside, and this was no input the game asked for. */
  concede(player: number) {
    const p = this.S.players[player];
    if (p.bankruptRound || this.S.over) return;
    if (this.replayTape) { // the state is still being rebuilt from the tape and nothing outside it may change it: go out the moment it is caught up
      const up = this.onReplayCaughtUp;
      this.onReplayCaughtUp = () => { up?.(); this.concede(player); };
      return;
    }
    this.concededPlayers.add(player);
    if (!this.silent) this.toast({ k: 'conceded', player });
    this.goBankrupt(player);
    if (this.pending?.player === player) this.settle(this.pending, fallback(this.pending.prompt));
    if (this.turnTape) this.host.save();
  }
  dispose() { this.disposed = true; this.pending = null; }

  // ---- Who is who ----
  alive() { return this.S.turnOrder.filter((i) => !this.S.players[i].bankruptRound); }
  over() { return this.match.victory.isOver(this.S); }
  collects(player: number) { return !this.S.players[player].jail; }
  /** Working (not mortgaged) tiles of a kind that a player owns. */
  count(player: number, kind: InvestmentTileKind) {
    let count = 0;
    for (const tile of this.board.tilesOfKind(kind)) {
      const owned = this.S.ownedByTile[tile];
      if (owned?.owner === player && !owned.mortgaged) count++;
    }
    return count;
  }
  owned(player: number, type: TileType, otherType?: TileType) {
    let count = 0;
    const { ownedByTile } = this.S;
    for (const key in ownedByTile) {
      const tile = this.board.tiles[+key];
      if (ownedByTile[key].owner === player && (tile.type === type || tile.type === otherType)) count++;
    }
    return count;
  }
  /** Players with a working tile of any of these kinds, in turn order. */
  owners(kinds: readonly InvestmentTileKind[]) { return this.alive().filter((player) => kinds.some((k) => this.count(player, k))); }
  private activeLot(id: TileId) {
    const tileIndex = this.board.tileAt(id);
    const owned = tileIndex >= 0 ? this.S.ownedByTile[tileIndex] : null;
    return owned && !owned.mortgaged ? owned : null;
  }
  activeLotOwnedBy(player: number, id: TileId) { const o = this.activeLot(id); return o?.owner === player ? o : null; }
  /** The player nearest to `player` ahead (dir 1) or behind (dir -1) on the loop; a shared tile counts as a full lap. -1 for nobody. */
  nearest(player: number, dir: 1 | -1) {
    const at = this.S.players[player].tile, gap = (o: number) => ((((this.S.players[o].tile - at) * dir) % this.board.count) + this.board.count) % this.board.count || this.board.count;
    return this.alive().filter((o) => o !== player).sort((a, b) => gap(a) - gap(b))[0] ?? -1;
  }
  /** The tiles a player may mortgage (regular and special cities, none already mortgaged), each with what it pays at `rate`. */
  private mortgageable(player: number, rate: number): PickItem[] {
    return Object.keys(this.S.ownedByTile).map(Number)
      .filter((i) => this.S.ownedByTile[i].owner === player && !this.S.ownedByTile[i].mortgaged && canMortgage(this.board.tiles[i]))
      .map((i) => ({ index: i, level: this.S.ownedByTile[i].level, amount: Math.floor(lotValue(this.board.tiles[i], this.S.ownedByTile[i]) * rate) }));
  }

  // ---- Money ----
  /** Money from the bank: Zurich takes its cut. */
  give(player: number, amount: number, reason: CashReason, meta: CashMeta, bank = true) {
    if (amount <= 0 || this.S.players[player].bankruptRound) return;
    this.cash(player, amount, reason, meta);
    if (bank) this.bonus('zurich', this.balance.specialCity.zurichBonuses, { k: 'bankMoney', player }, false);
  }
  /** A special tile pays its owner by level, for what somebody did. */
  private bonus(id: BonusTile, vals: readonly number[], trigger: BonusTrigger, bank = true, ignoreJail = false) {
    const o = this.activeLot(id);
    if (!o || (!ignoreJail && !this.collects(o.owner))) return;
    const tile = this.board.tileAt(id), amount = vals[o.level];
    if (!this.silent) this.toast({ k: 'bonus', tile, player: o.owner, amount });
    this.give(o.owner, amount, { k: 'bonus', tile, trigger }, { source: BONUS_SOURCES[id], tile }, bank);
  }
  private liquidateFromEconomy(player: number, shortfall: number) {
    const { economy, round, players } = this.S;
    if (!economy) return;
    const context: EconomyActionContext = { phase: 'liquidation', player, cash: players[player].cash, round, shortfall };
    const [action] = legalEconomyActions(economy, context);
    if (action) this.applyEconomyTransition(executeEconomyAction(economy, context, action, () => this.rnd(1_000_000) / 1_000_000));
  }

  /** Take `amount` from a player for the bank or for `to`. False when they went bankrupt instead. */
  async pay(player: number, amount: number, reason: CashReason, meta: CashMeta, to: number | null = null): Promise<boolean> {
    const S = this.S, p = S.players[player];
    if (amount <= 0) return true;
    if (p.bankruptRound) return false; // declared bankruptcy while a question stood: the estate already went to the bank
    if (p.cash < amount && p.deposit) {
      const d = p.deposit;
      this.emit({ t: 'deposit', player, deposit: null });
      this.give(player, d.principal, { k: 'depositEarly', termRounds: d.termRounds },
        { source: 'depositEarlyPrincipal', principal: d.principal });
      if (!this.silent) this.toast({ k: 'depositEarly', player });
    }
    if (S.economy && p.cash < amount) this.liquidateFromEconomy(player, amount - p.cash);
    if (p.cash < amount) {
      const had = p.cash, rest = amount - had, items = this.mortgageable(player, this.balance.economy.forcedMortgageRate), raised = items.reduce((s, x) => s + (x.amount ?? 0), 0);
      if (had) {
        if (to === null || S.players[to].bankruptRound) this.cash(player, -had, reason, meta, 'partial');
        else this.xfer(player, to, had, reason, meta, had, 'partial');
      }
      if (raised < rest) {
        if (!this.silent) this.notice({ k: 'bankrupt', player, owed: amount, raised: had + raised, creditor: to });
        if (to !== null && raised) this.xfer(player, to, raised, reason, meta, 0, 'bankrupt');
        this.goBankrupt(player);
        return false;
      }
      const forced = raised - Math.min(...items.map((x) => x.amount ?? 0)) < rest;
      if (forced && !this.silent) this.toast({ k: 'forcedMortgage', player, amount: rest });
      const sel = forced ? items.map((x) => x.index) : (await this.ask(player, { k: 'pick', of: 'tile', context: { reason: 'forcedMortgage' },
        items, rule: { k: 'raise', cash: 0, need: rest } })) as number[];
      if (p.bankruptRound) return false;
      this.mortgage(player, sel, 'forced');
      amount = rest;
    }
    if (to === null || S.players[to].bankruptRound) this.cash(player, -amount, reason, meta);
    else this.xfer(player, to, amount, reason, meta);
    return true;
  }
  private mortgage(player: number, sel: number[], mortgageKind: MortgageKind) {
    const rate = mortgageKind === 'forced' ? this.balance.economy.forcedMortgageRate : this.balance.economy.voluntaryMortgageRate;
    let sum = 0;
    for (const i of sel) { sum += Math.floor(lotValue(this.board.tiles[i], this.S.ownedByTile[i]) * rate); this.own(i, { ...this.S.ownedByTile[i], mortgaged: true }); }
    this.cash(player, sum, { k: 'mortgage', tiles: sel }, { source: 'mortgage', rate, mortgageKind, tiles: sel });
  }
  private canDeposit(player: number) { const p = this.S.players[player]; return !p.deposit && p.cash >= this.balance.deposit.step; }
  private async deposit(player: number, step?: [current: number, total: number]) {
    const S = this.S;
    if (!this.canDeposit(player)) return;
    const maxPrincipal = Math.floor(S.players[player].cash / this.balance.deposit.step) * this.balance.deposit.step;
    const d = (await this.ask(player, { k: 'deposit', maxPrincipal, step })) as { principal: number; termRounds: number } | null;
    if (!d) return;
    this.emit({ t: 'deposit', player, deposit: { principal: d.principal, termRounds: d.termRounds, placedRound: S.round } });
    this.cash(player, -d.principal, { k: 'depositPlacement', termRounds: d.termRounds }, { source: 'depositPlacement' });
    if (!this.silent) this.toast({ k: 'depositPlacement', player, principal: d.principal, termRounds: d.termRounds });
  }
  private goBankrupt(player: number) {
    for (const k of Object.keys(this.S.ownedByTile).map(Number)) if (this.S.ownedByTile[k].owner === player) this.own(k, null);
    if (this.S.players[player].deposit) this.emit({ t: 'deposit', player, deposit: null });
    if (this.S.economy) this.boardSignal({ k: 'playerBankrupt', player, remainingCash: this.S.players[player].cash, round: this.S.round });
    this.emit({ t: 'bankrupt', player });
    if (!this.silent) this.log({ k: 'bankrupt', player });
  }
  lower(i: number) {
    const o = this.S.ownedByTile[i];
    if (!o || !o.level) return; // the lot left hands (its owner went bankrupt) since the choice was made
    this.own(i, { ...o, level: o.level - 1 });
    if (!this.silent) this.log({ k: 'lowered', tile: i, level: o.level - 1 });
  }

  // ---- The game ----
  /** A turn begins: this is where a restart comes back to. */
  private mark(turnIndex: number, round: number) {
    if (!this.turnTape) return;
    this.checkpoint = cloneTurnCheckpoint({ S: this.S, moveMods: this.moveMods, nextAskId: this.nextAskId, forfeitedPlayers: this.forfeitedPlayers, turnIndex, round, riggedDraws: this.riggedDraws });
    this.turnTape = [];
  }

  /** After a restart: play the turn in progress again from its checkpoint, fed from the tape. Resolves once it stands where it stood; rejects when the code no longer plays it the same way. */
  resume(saved: Omit<Saved, 'checkpoint'>) {
    if (this.S.over) return Promise.resolve();
    return new Promise<void>((caughtUp, fail) => {
      // Let an immediately resolved sync restore the open question before the room reapplies presence and forfeits.
      this.replay(saved, () => queueMicrotask(caughtUp)).then(caughtUp, (err) => { if (this.replayTape) fail(err); else console.error('game-crash', err); });
    });
  }

  /** Drive a saved turn and report completion or failure for the full run. */
  replay({ tape, deadlineAt, consecutiveTimeouts, pausedAt, concededPlayers }: Omit<Saved, 'checkpoint'>, caughtUp?: () => void) {
    if (this.S.over) return Promise.resolve();
    this.replayIndex = 0;
    this.replayTape = tape; this.restoredDeadlineAt = deadlineAt ?? 0; this.consecutiveTimeouts = consecutiveTimeouts ?? 0; this.pausedAt = pausedAt ?? 0; this.concededPlayers = new Set(concededPlayers ?? []); this.onReplayCaughtUp = caughtUp; // a game saved before the count (or before pausing, or before conceding) has none
    return this.run(true);
  }

  private settleCompletedRound(round: number) {
    const S = this.S;
    const completedRound = round - 1;
    if (!S.economy || completedRound <= S.economy.round) return;
    this.applyEconomyTransition(stepEconomyRound(S.economy, {
      round: completedRound, playerCash: S.players.map((p) => p.cash), alivePlayers: this.alive(),
      playerNetWorth: S.players.map((_, player) => stats(S, player, this.match).netWorth),
    }, () => this.rnd(1_000_000) / 1_000_000));
  }

  async run(resumed = false) {
    const S = this.S;
    if (!resumed) {
      this.emit({ t: 'start', state: cloneGameState(S) });
      this.rollOrder();
      if (!this.silent) this.log({ k: 'gameStart' });
    }
    let { turnIndex, round } = this.checkpoint;
    for (;;) {
      const player = S.turnOrder[turnIndex];
      do {
        this.extraTurn = false;
        if (resumed) resumed = false; else this.mark(turnIndex, round); // a resumed run begins in a turn that is marked already
        this.emit({ t: 'turn', turnIndex, round });
        if (this.host.stopAtTurn?.(round, turnIndex)) return;
        this.settleCompletedRound(round);
        await this.play(player);
        if (this.replayTape) throw new Error('tape-incomplete'); // the code plays it differently than it was played
      } while (this.extraTurn && !this.over() && !S.players[player].bankruptRound);
      if (this.over() || this.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) break;
      do { if (++turnIndex >= S.turnOrder.length) { turnIndex = 0; round++; } } while (S.players[S.turnOrder[turnIndex]].bankruptRound);
      if (this.match.victory.isRoundLimitReached(round)) break;
    }
    if (S.economy && this.match.victory.isRoundLimitReached(round)) this.settleCompletedRound(round);
    this.emit({ t: 'over', rank: ranking(S, this.match) });
    this.mark(turnIndex, round); // the finished game is what a restart finds
    if (this.turnTape) this.host.save();
  }

  private rollOrder() {
    const passes: OrderPass[] = [], order: number[] = [];
    const settle = (group: number[]) => {
      const rolls = group.map((): [number, number] => [this.d6(), this.d6()]), by = new Map<number, number[]>();
      passes.push({ group, rolls });
      group.forEach((p, k) => { const t = rolls[k][0] + rolls[k][1]; by.set(t, [...(by.get(t) ?? []), p]); });
      for (const t of [...by.keys()].sort((a, b) => a - b)) { const g = by.get(t) ?? []; if (g.length === 1) order.push(g[0]); else settle(g); }
    };
    settle(this.alive());
    this.emit({ t: 'order', passes, order });
  }

  private async play(player: number) {
    const S = this.S, p = S.players[player];
    if (!this.silent) this.log({ k: 'turnStart', player });
    if (this.forfeitedPlayers.has(player)) { if (!this.silent) this.toast({ k: 'forfeited', player }); this.goBankrupt(player); return; }
    if (p.deposit && S.round >= p.deposit.placedRound + p.deposit.termRounds) { // a fixed deposit that ran its term pays out even on a skipped turn
      const d = p.deposit, interest = depositInterestFor(this.balance, d.principal, d.termRounds);
      this.emit({ t: 'deposit', player, deposit: null });
      this.give(player, d.principal + interest, { k: 'depositMature', termRounds: d.termRounds, principal: d.principal, interest },
        { source: 'depositMaturityPrincipal', principal: d.principal });
      if (!this.silent) this.toast({ k: 'depositMature', player, amount: d.principal + interest });
    }
    if (p.jail || p.party || p.stay) {
      this.emit({ t: 'skip', player, reason: p.jail ? 'jail' : p.party ? 'party' : 'stay' });
      for (const flag of ['jail', 'party', 'stay'] as const) if (p[flag]) this.emit({ t: 'flag', player, flag, active: false });
      return;
    }
    // 1. Redeem
    this.emit({ t: 'step', step: 'redeem' });
    let redeemItems: PickItem[] | undefined, canRedeem = false;
    for (const key in S.ownedByTile) {
      const owned = S.ownedByTile[key];
      if (owned.owner !== player || !owned.mortgaged) continue;
      const index = +key, amount = propertyRedeemPrice(S, this.board.tiles[index], owned, player, this.match);
      (redeemItems ??= []).push({ index, amount });
      if (p.cash >= amount) canRedeem = true;
    }
    if (redeemItems && canRedeem) {
      const sel = (await this.ask(player, { k: 'pick', of: 'tile', context: { reason: 'redeem' },
        items: redeemItems, rule: { k: 'redeem', cash: p.cash }, optional: true })) as number[] | null;
      if (sel?.length) {
        // Compute redeem total before unmortgaging so a mortgaged Jerusalem cannot discount its own redemption.
        const total = sel.reduce((s, i) => s + propertyRedeemPrice(S, this.board.tiles[i], S.ownedByTile[i], player, this.match), 0);
        for (const i of sel) this.own(i, { ...S.ownedByTile[i], mortgaged: false });
        this.cash(player, -total, { k: 'redeem', tiles: sel }, { source: 'redeem', tiles: sel });
      }
    }
    // Replaying roll answers rebuilds this budget across doubles without adding checkpoint state.
    let economyActionsUsed = 0;
    for (let doubles = 0; ;) {
      this.emit({ t: 'step', step: 'roll' });
      for (;;) {
        const go = await this.ask(player, S.economy ? { k: 'roll', economyActionsUsed } : { k: 'roll' });
        if (go === true) break;
        if (!go || typeof go !== 'object') continue;
        if ('a' in go && S.economy) {
          if (economyActionsUsed >= S.economy.config.maxTurnActions) throw new Error('economy-action-limit');
          economyActionsUsed++;
          this.applyEconomyTransition(executeEconomyAction(S.economy, preRollContext(S, player), go, () => this.rnd(1_000_000) / 1_000_000));
        } else if ('c' in go && await this.debug(go)) return;
      }
      if (p.bankruptRound) return; // declared bankruptcy while the question stood
      const dieA = this.d6(), dieB = this.d6(), isDoubles = dieA === dieB;
      this.emit({ t: 'dice', dieA, dieB });
      if (isDoubles) {
        this.bonus('rio', this.balance.specialCity.rioBonuses, { k: 'doubles', player });
        if (++doubles === 3) {
          if (!this.silent) {
            this.toast({ k: 'tripleDoubles', player });
            this.log({ k: 'tripleDoubles', player });
          }
          this.emit({ t: 'step', step: 'resolve' });
          await this.sendToJail(player);
          return;
        }
      }
      // 3. Move and 4. resolve the tile
      this.emit({ t: 'step', step: 'move' });
      await this.walk(player, dieA + dieB);
      if (p.bankruptRound || this.over()) return;
      this.emit({ t: 'step', step: 'resolve' });
      await this.landOn(player, p.tile);
      if (!isDoubles || p.bankruptRound || this.over() || p.jail || p.party || p.stay) return;
      if (!this.silent) this.toast({ k: 'doubles', player });
    }
  }

  /** A command of the dev panel, which came as the answer to the roll question. It is an input like the dice and the answers: it is on the tape and plays again after a restart, and the clients hear it in order, so neither needs anything of its own. True when it played the turn out, in the roll's place. */
  private async debug(c: Cmd): Promise<boolean> {
    switch (c.c) {
      case 'draw': this.riggedDraws = [...c.draws]; if (!this.silent) this.toast({ k: 'devDraw', draws: c.draws }); break; // a copy: the tape keeps the command as it came
      case 'cash': this.cash(c.player, c.cash - this.S.players[c.player].cash, { k: 'devCash' }, { source: 'devCash' }); break;
      case 'own': this.own(c.tile, c.owned); break;
      case 'goto':
        if (c.resolveLanding) this.emit({ t: 'step', step: 'resolve' });
        this.move(c.player, c.tile, 'jump');
        if (c.resolveLanding) await this.landOn(c.player, c.tile);
        return c.resolveLanding;
    }
    return false;
  }

  private async walk(player: number, total: number) {
    const S = this.S, p = S.players[player], moveMods = this.moveMods[player], backward = moveMods.backward;
    const steps = Math.ceil((total + (moveMods.extraSteps ? 3 : 0)) / (moveMods.halfSteps ? 2 : 1));
    this.moveMods[player] = emptyMoveMods(); // used up
    this.passedPlayers.clear();
    for (let k = 1; k <= steps; k++) {
      const to = (p.tile + (backward ? this.board.count - 1 : 1)) % this.board.count;
      this.move(player, to, 'hop');
      if (backward || k === steps) continue;
      let encounters = false, date: number | undefined;
      for (const other of S.turnOrder) {
        if (other === player || S.players[other].bankruptRound || S.players[other].tile !== to) continue;
        if (this.moveMods[other].blindDate) { date = other; break; }
        encounters = true;
      }
      if (date !== undefined) {
        if (!this.silent) this.toast({ k: 'blindDate', player, other: date });
        break;
      }
      // A Blind Date turns the hop into a landing, so record passes only after checking for it.
      if (encounters) for (const other of S.turnOrder) {
        if (other !== player && !S.players[other].bankruptRound && S.players[other].tile === to) this.passedPlayers.add(other);
      }
      await this.passEffect(player, to);
      if (p.bankruptRound || this.over()) return;
    }
  }

  private async passEffect(player: number, i: number) {
    const S = this.S, t = this.board.tiles[i], o = S.ownedByTile[i];
    if (t.kind === 'start') {
      this.give(player, this.balance.economy.startPassBonus, { k: 'startPass' }, { source: 'startPass' });
      if (!this.silent) this.toast({ k: 'startPass', player, amount: this.balance.economy.startPassBonus });
      return;
    }
    if (!o || o.mortgaged) return;
    if (o.owner === player) {
      if (t.kind === 'oil-company') {
        this.give(player, this.balance.investment.oilCompanyPassBonus, { k: 'oilCompanyPass', tile: i }, { source: 'oilCompanyPass', tile: i });
        if (!this.silent) this.toast({ k: 'oilCompanyPass', tile: i, amount: this.balance.investment.oilCompanyPassBonus });
      }
      return;
    }
    if (!this.collects(o.owner)) return;
    await this.toll(player, i);
  }

  private async toll(player: number, i: number) {
    const S = this.S, t = this.board.tiles[i], o = S.ownedByTile[i], p = S.players[player];
    if (t.kind === 'chokepoint') {
      const fee = this.balance.investment.chokepointTolls[this.count(o.owner, 'chokepoint') - 1];
      if (!this.silent) this.toast({ k: 'chokepointToll', tile: i, amount: fee });
      await this.pay(player, fee, { k: 'chokepointToll', tile: i }, { source: 'chokepointToll', tile: i }, o.owner);
    } else if (t.id === 'hong-kong') {
      const fee = Math.round((p.cash * this.balance.specialCity.hongKongRates[o.level]) / 10) * 10;
      if (!this.silent) this.toast({ k: 'hongKongLevy', tile: i, amount: fee });
      await this.pay(player, fee, { k: 'hongKongLevy', tile: i }, { source: 'hongKongLevy', tile: i }, o.owner);
    }
  }

  // ---- Landing ----
  async landOn(player: number, i: number) {
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'land', player, tile: i });
    const S = this.S, t = this.board.tiles[i], o = S.ownedByTile[i];
    if (!this.silent) this.log({ k: 'stopAt', player, tile: i });
    if (t.type === 'public') return this.publicTile(player, t);
    if (!o) {
      const price = propertyBuyPrice(S, t, player, this.match);
      if (!(await this.offer(player, i, 'buy', price)) || !(await this.pay(player, price, { k: 'propertyBuy', tile: i }, { source: 'propertyBuy', tile: i }))) return;
      this.own(i, { owner: player, level: 0, mortgaged: false });
      if (S.economy) this.boardSignal({ k: 'propertyBought', player, tile: i, tileType: t.type, cost: price, round: S.round });
      if (!this.silent) this.toast({ k: 'buy', player, tile: i });
      if (t.kind === 'military-base') await this.strike(player, i, true);
      return;
    }
    if (o.owner === player) {
      if (o.mortgaged) return;
      if (t.kind === 'military-base') return this.strike(player, i);
      const buildCost = S.economy ? Math.round(t.upgradeCost * quoteEconomy(S.economy, { player, tile: i, region: t.region }).cityBuildCostMultiplier) : t.upgradeCost;
      const price = o.level === 0 && this.count(player, 'construction-company') ? 0 : buildCost;
      if (o.level >= this.board.maxLevel(t) || !(await this.offer(player, i, 'upgrade', price))) return;
      const level = o.level + 1;
      if (!(await this.pay(player, price, { k: 'propertyUpgrade', tile: i, level }, { source: 'propertyUpgrade', tile: i }))) return;
      if (!price && !this.silent) this.log({ k: 'freeUpgrade', player, tile: i, level }); // a free one has no payment to log it
      if (!price) this.earnFreeUpgrade(player, buildCost);
      this.own(i, { ...o, level });
      if (S.economy) this.boardSignal({ k: 'propertyUpgraded', player, tile: i, region: t.region, cost: price, level, round: S.round });
      if (!this.silent) this.toast({ k: 'upgrade', tile: i, level });
      this.bonus('new-york', this.balance.specialCity.newYorkBonuses, { k: 'upgrade', player, tile: i });
      return;
    }
    if (o.mortgaged) {
      const price = propertyBuyoutPrice(S, t, o, player, this.match);
      if (price > 0) {
        if (await this.offer(player, i, 'buyout', price)) {
          if (await this.pay(player, price, { k: 'propertyBuyout', tile: i }, { source: 'propertyBuyout', tile: i })) {
            this.own(i, { owner: player, level: o.level, mortgaged: false });
            if (S.economy) this.boardSignal({ k: 'propertyBought', player, tile: i, tileType: t.type, cost: price, round: S.round });
            if (!this.silent) this.toast({ k: 'buyout', player, tile: i, from: o.owner });
          }
        } else if (S.players[player].cash < price && !this.silent) {
          this.toast({ k: 'mortgagedLot', tile: i });
        }
        return;
      }
      if (!this.silent) this.toast({ k: 'mortgagedLot', tile: i });
      return;
    }
    if (!this.collects(o.owner)) { if (!this.silent) this.toast({ k: 'jailedOwner', player: o.owner }); return; }
    if (t.id === 'las-vegas') return this.vegas(player, i, o);
    const fee = this.rent(player, t, o);
    if (!fee) {
      if (t.kind === 'chokepoint' || t.id === 'hong-kong') return this.toll(player, i);
      return;
    }
    const source = t.kind === 'transport-company' ? 'transportCompanyRent' : 'cityRent';
    await this.pay(player, fee, { k: source, tile: i }, { source, tile: i }, o.owner);
  }

  private async strike(player: number, i: number, free = false) {
    const S = this.S, p = S.players[player];
    const fee = free ? 0 : this.balance.investment.militaryStrikeFee;
    const baseCount = Math.max(1, Math.min(this.count(player, 'military-base'), this.balance.investment.militaryStrikeTargetsByCount.length));
    const maxTargets = this.balance.investment.militaryStrikeTargetsByCount[baseCount - 1];
    const items = Object.keys(S.ownedByTile).map(Number)
      .filter((k) => S.ownedByTile[k].level > 0)
      .map((k) => {
        const owned = S.ownedByTile[k];
        const amount = owned.owner !== player && this.balance.investment.militaryStrikeLootRate > 0
          ? Math.round((owned.earnedCash ?? 0) * this.balance.investment.militaryStrikeLootRate) : 0;
        return { index: k, owned, ...(amount > 0 ? { amount } : {}) };
      });
    if (p.cash < fee || maxTargets < 1 || !items.length) return;
    const sel = (await this.ask(player, {
      k: 'pick', of: 'tile',
      context: { reason: 'militaryStrike', tile: i, fee, maxTargets, lootRate: this.balance.investment.militaryStrikeLootRate },
      items, rule: { k: 'upTo', max: maxTargets }, optional: true,
    })) as number[] | null;
    if (!sel?.length) return;
    if (fee > 0) {
      if (!(await this.pay(player, fee, { k: 'militaryStrikeFee', tiles: sel }, { source: 'militaryStrikeFee', tile: i }))) return;
    } else if (!this.silent) {
      this.log({ k: 'freeMilitaryStrike', player, tiles: sel }); // a free strike has no payment log to say who launched it
    }
    for (const target of sel) {
      const o = S.ownedByTile[target];
      if (!o || !o.level) continue;
      const victim = o.owner;
      const loot = victim !== player && this.balance.investment.militaryStrikeLootRate > 0
        ? Math.round((o.earnedCash ?? 0) * this.balance.investment.militaryStrikeLootRate) : 0;
      if (!this.silent) this.toast({ k: 'militaryStrike', player, tile: target, fee });
      this.emit({ t: 'militaryStrike', from: i, to: target });
      this.lower(target);
      if (loot > 0) {
        await this.pay(victim, loot, { k: 'militaryStrikeLoot', tile: target }, { source: 'militaryStrikeLoot', tile: i }, player);
        if (p.bankruptRound || this.over()) return;
      }
    }
  }

  private async vegas(player: number, tile: number, o: Owned) {
    const dieA = this.d6(), dieB = this.d6(), fee = (dieA + dieB) * this.balance.specialCity.lasVegasPerPip[o.level];
    this.emit({ t: 'dice', dieA, dieB });
    if (!this.silent) {
      this.toast({ k: 'lasVegasRoll', tile, diceSum: dieA + dieB, fee });
      this.log({ k: 'lasVegasRoll', player, tile, diceSum: dieA + dieB });
    }
    await this.pay(player, fee, { k: 'lasVegas', tile, diceSum: dieA + dieB }, { source: 'lasVegas', tile }, o.owner);
  }

  // BUY / UPGRADE / BUYOUT card; `sel` shows the tile in the side panel.
  private async offer(player: number, i: number, mode: 'buy' | 'upgrade' | 'buyout', price: number) {
    const p = this.S.players[player];
    if (p.cash >= price) return (await this.ask(player, { k: 'deed', tile: i, mode, price })) === true;
    this.emit({ t: 'selectTile', player, tile: i });
    return false;
  }

  private rent(player: number, t: Tile, o: Owned): number {
    if (t.type === 'city') return cityRentQuote(this.S, t, player, this.match)?.fullRent ?? 0;
    if (t.kind === 'transport-company') return this.balance.investment.transportCompanyRents[this.count(o.owner, 'transport-company') - 1];
    return 0;
  }

  async sendToJail(player: number) {
    const jailTile = this.board.kindAt('jail');
    if (jailTile < 0) return;
    const p = this.S.players[player];
    if (p.jail || p.bankruptRound) return;
    const isOwner = !!this.activeLotOwnedBy(player, 'devils-island');
    if (isOwner) {
      const tile = this.board.tileAt('devils-island');
      const accepted = (await this.ask(player, { k: 'confirm', context: { reason: 'bail', tile, bonus: this.balance.investment.prisonIslandJailBonus } })) === true;
      if (p.bankruptRound) return;
      if (!this.replayTape) this.host.onTelemetry?.({ t: 'bail', player, accepted });
      if (accepted) {
        if (!this.silent) this.toast({ k: 'bail', player });
        return;
      }
    }
    this.emit({ t: 'flag', player, flag: 'jail', active: true });
    if (!this.silent) {
      this.toast({ k: 'sentToJail', player });
      this.log({ k: 'sentToJail', player });
    }
    this.move(player, jailTile, 'jump');
    this.bonus('devils-island', [this.balance.investment.prisonIslandJailBonus], { k: 'jail', player }, true, isOwner);
  }

  // ---- Public tiles ----
  private async publicTile(player: number, t: Tile) {
    const p = this.S.players[player];
    switch (t.kind) {
      case 'start':
        this.give(player, this.balance.economy.startLandBonus, { k: 'startLand' }, { source: 'startLand' });
        if (!this.silent) this.toast({ k: 'startLand', amount: this.balance.economy.startLandBonus });
        break;
      case 'go-to-jail':
        await this.sendToJail(player);
        break;
      case 'stock-exchange': {
        const investments = this.owned(player, 'investment');
        if (!investments) break;
        if (!this.silent) this.toast({ k: 'stockExchangeDividend', tile: t.i, amount: investments * this.balance.economy.stockExchangeDividend });
        this.give(player, investments * this.balance.economy.stockExchangeDividend, { k: 'stockExchangeDividend', tile: t.i }, { source: 'stockExchangeDividend' });
        if (this.balance.economy.stockExchangeDividend > 0) for (const k in this.S.ownedByTile) if (this.S.ownedByTile[k].owner === player && this.board.tiles[+k].type === 'investment') this.emit({ t: 'earn', tile: +k, amount: this.balance.economy.stockExchangeDividend });
        break;
      }
      case 'tax-bureau': {
        const percentage = t.taxVariant === 'percentage';
        let amount = percentage
          ? Math.round((p.cash * this.balance.economy.taxPercentageCashRate + (p.deposit?.principal ?? 0) * this.balance.economy.taxPercentageDepositRate) / 10) * 10
          : this.owned(player, 'city', 'special-city') * this.balance.economy.taxFlatCityRate + this.owned(player, 'investment') * this.balance.economy.taxFlatInvestmentRate;
        if (this.S.economy) amount = Math.round(amount * quoteEconomy(this.S.economy, { player, tile: t.i }).taxRateMultiplier);
        if (!amount) break;
        const source = percentage ? 'taxPercentage' : 'taxFlat';
        if (!this.silent) this.toast({ k: source, tile: t.i, amount });
        await this.pay(player, amount, { k: source, tile: t.i }, { source });
        break;
      }
      case 'casino': await this.casino(player, t); break;
      case 'nightclub':
        if (!this.silent) this.toast({ k: 'nightclub', tile: t.i, amount: this.balance.economy.nightclubFee });
        if (await this.pay(player, this.balance.economy.nightclubFee, { k: 'nightclub', tile: t.i }, { source: 'nightclub' })) this.emit({ t: 'flag', player, flag: 'party', active: true });
        break;
      case 'bank': {
        const items = this.mortgageable(player, this.balance.economy.voluntaryMortgageRate), canDep = this.canDeposit(player);
        if (!items.length) { // nothing to mortgage: the deposit is the only offer, if any
          if (canDep) await this.deposit(player);
          break;
        }
        const sel = (await this.ask(player, { k: 'pick', of: 'tile', context: { reason: 'bankMortgage', hasDepositStep: canDep },
          items, rule: { k: 'any' }, optional: true })) as number[] | null;
        if (sel?.length) this.mortgage(player, sel, 'voluntary');
        await this.deposit(player, canDep ? [2, 2] : undefined);
        break;
      }
      case 'luck': await this.luck(player); break;
      case 'news-agency': await this.news(player); break;
      case 'area-51': {
        if (this.board.count <= 1) break;
        const draw = this.rnd(this.board.count - 1) - 1, to = draw < t.i ? draw : draw + 1;
        if (!this.silent) this.toast({ k: 'teleport', tile: t.i, to });
        this.move(player, to, 'jump');
        await this.landOn(player, to);
        break;
      }
    }
  }

  private async luck(player: number) {
    if (!this.luckDeck.length) return;
    const story = this.pick(this.luckDeck)(this, player);
    this.emit({ t: 'news', card: story.card });
    if (!this.silent) this.log({ k: 'newsDrawn', id: story.card.id, deck: 'luck' });
    await story.run({ k: 'news', id: story.card.id });
  }

  private async news(player: number) {
    if (!this.newsDeck.length) return;
    this.bonus('bbc', [this.balance.investment.mediaOrganizationNewsBonus], { k: 'news', player });
    let story = this.pick(this.newsDeck)(this, player);
    if (this.activeLotOwnedBy(player, 'bbc') && (await this.ask(player, { k: 'news', card: story.card })) === true) story = this.pick(this.newsDeck)(this, player);
    this.emit({ t: 'news', card: story.card }); // kept or drawn again, the story is read by everyone (the ask only decided which)
    if (!this.silent) this.log({ k: 'newsDrawn', id: story.card.id });
    await story.run({ k: 'news', id: story.card.id });
  }

  private async casino(player: number, t: Tile) {
    const p = this.S.players[player], variant = t.casinoVariant ?? 'lucky', visitId = this.nextAskId++;
    const minimumBet = this.balance.casino.minBet[variant];
    const stake = { source: 'casinoStake', variant } as const, payout = { source: 'casinoPayout', variant } as const;
    const view = { visitId, variant, bet: 0, maxBet: 0, rolls: [] as CasinoRoll[], won: 0, jailed: false };
    let jailed = false;
    if (variant === 'lucky') {
      const rolls: CasinoRoll[] = [];
      let won = 0, maxBet = Math.floor(p.cash / this.balance.casino.betStep) * this.balance.casino.betStep, jackpots = 0;
      if (maxBet < minimumBet) return;
      let w = (await this.ask(player, { k: 'casino', view: { ...view, stage: 'bet', bet: Math.min(this.balance.casino.defaultBet, maxBet), maxBet } })) as { bet: number; pickedNumber: number };
      for (let n = 1; n <= 2; n++) {
        if (!(await this.pay(player, w.bet, { k: 'casinoBet', tile: t.i }, stake))) { this.emit({ t: 'casino', view: { ...view, stage: 'cash' } }); return; } // the wager busted them: the visit is over
        const dieA = this.d6(), dieB = this.d6(), hits = (dieA === w.pickedNumber ? 1 : 0) + (dieB === w.pickedNumber ? 1 : 0);
        const gain = luckyCasinoPayoutFor(this.balance, w.bet, hits);
        const reason: CashReason = { k: 'casinoLuckyWin', tile: t.i, dieA, dieB, pickedNumber: w.pickedNumber };
        jackpots += hits === 2 ? 1 : 0;
        rolls.push([dieA, dieB, gain, w.bet, w.pickedNumber]);
        won += gain;
        jailed = jackpots === 2;
        maxBet = Math.floor((p.cash + gain) / this.balance.casino.betStep) * this.balance.casino.betStep; // what the next wager may be, once this round pays out
        const now = { ...view, bet: w.bet, maxBet, rolls: [...rolls], won, jailed };
        if (n === 2 || maxBet < minimumBet) { this.emit({ t: 'casino', view: { ...now, stage: 'end' } }); this.give(player, gain, reason, payout); break; } // cannot cover the smallest stake again: the table closes
        const next = (await this.ask(player, { k: 'casino', view: { ...now, stage: 'again', bet: Math.min(this.balance.casino.defaultBet, maxBet) } })) as { act: 'roll'; bet: number; pickedNumber: number } | { act: 'cash' };
        this.give(player, gain, reason, payout);
        if (next.act === 'cash') { this.emit({ t: 'casino', view: { ...now, stage: 'cash' } }); break; }
        w = next;
      }
    } else {
      const rolls: CasinoRoll[] = [];
      let won = 0, maxBet = Math.max(minimumBet, Math.floor(p.cash / this.balance.casino.betStep) * this.balance.casino.betStep);
      let bet = ((await this.ask(player, { k: 'casino', view: { ...view, stage: 'bet', bet: Math.min(this.balance.casino.defaultBet, maxBet), maxBet } })) as { bet: number }).bet;
      for (let n = 1; n <= 2; n++) {
        if (!(await this.pay(player, bet, { k: 'casinoBet', tile: t.i }, stake))) { this.emit({ t: 'casino', view: { ...view, stage: 'cash' } }); return; } // the wager busted them: the visit is over
        const dieA = this.d6(), dieB = this.d6(), sum = dieA + dieB, gain = stakesCasinoPayoutFor(this.balance, bet, sum), prev = rolls.at(-1);
        const reason: CashReason = { k: 'casinoStakesWin', tile: t.i, diceSum: sum };
        rolls.push([dieA, dieB, gain, bet]);
        won += gain;
        jailed = !!prev && sum > 7 && ((prev[0] === dieA && prev[1] === dieB) || (prev[0] === dieB && prev[1] === dieA));
        maxBet = Math.floor((p.cash + gain) / this.balance.casino.betStep) * this.balance.casino.betStep; // what the next wager may be, once this round pays out
        const now = { ...view, bet, maxBet, rolls: [...rolls], won, jailed };
        if (jailed || n === 2 || maxBet < minimumBet) { this.emit({ t: 'casino', view: { ...now, stage: 'end' } }); this.give(player, gain, reason, payout); break; } // not the smallest stake for another round: the table closes
        const next = (await this.ask(player, { k: 'casino', view: { ...now, stage: 'again', bet: Math.min(this.balance.casino.defaultBet, maxBet) } })) as { act: 'roll'; bet: number } | { act: 'cash' };
        this.give(player, gain, reason, payout);
        if (next.act === 'cash') { this.emit({ t: 'casino', view: { ...now, stage: 'cash' } }); break; }
        bet = next.bet;
      }
    }
    if (jailed && !p.bankruptRound) await this.sendToJail(player);
  }
}
