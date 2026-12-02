import {
  BBC_NEWS_BONUS, CASINO_BET_STEP, CASINO_DEFAULT_BET, CASINO_MIN_BET, CHOKE_TOLLS,
  DEPOSIT_MAX_ROUNDS, DEPOSIT_MIN_ROUNDS, DEPOSIT_STEP, DEVILS_ISLAND_BAIL_FEE, DEVILS_ISLAND_JAIL_BONUS,
  EXCHANGE_DIVIDEND, FORCED_MORTGAGE_RATE, HONG_KONG_RATES, JERUSALEM_PER_PIP, LAS_VEGAS_PER_PIP,
  MILITARY_STRIKE_FEE, NEW_YORK_BONUSES, NIGHTCLUB_FEE, OIL_PASS_BONUS, RIO_BONUSES, START_BONUS, START_CASH,
  TAX_FLAT_CITY_RATE, TAX_FLAT_INVEST_RATE, TAX_PERCENT_CASH_RATE, TAX_PERCENT_DEPOSIT_RATE, TILES, TILE_COUNT,
  TRANSPORT_RENTS, VOLUNTARY_MORTGAGE_RATE, ZURICH_BONUSES, depositInterest, kindAt, luckyCasinoPayout, maxLevel, percent, stakesCasinoPayout, tileAt, tilesOfKind,
  type CasinoVariant, type Tile, type TileType,
} from '../shared/data';
import { B, P, T, m, money } from '../shared/msg';
import { apply, canMortgage, canPick, cityRentQuote, command, lotValue, maxRounds, ranking } from '../shared/state';
import type { Answer, Block, CasinoRoll, Cmd, Ev, GameState, Msg, Notice, OrderPass, Owned, PickItem, Prompt, Settings, Tone } from '../shared/types';
import { NEWS } from './news';

const JAIL = kindAt('jail');
const TAXES = tilesOfKind('tax');
const JERU = tileAt('Jerusalem');
const VEGAS = tileAt('Las Vegas');
const PROMPT_TIMEOUT_MS = 60_000;
const OFFLINE_PROMPT_TIMEOUT_MS = 8_000; // long enough to reload the page
const BOT_REPLY_DELAY_MS = 300;
const MAX_CONSECUTIVE_TIMEOUTS = 20; // nobody is playing (an open tab alone keeps the room up), so the game ends

const BONUS_SOURCES = {
  Zurich: 'zurichBonus', Rio: 'rioBonus', 'New York': 'newYorkBonus', BBC: 'bbcBonus', "Devil's Island": 'devilsIslandBonus',
} as const;
type BonusTile = keyof typeof BONUS_SOURCES;
type BonusSource = (typeof BONUS_SOURCES)[BonusTile];

type MortgageKind = 'forced' | 'voluntary';

type CashMeta =
  | { source: 'startPass' | 'startLand' | 'exchangeDividend' | 'depositPlacement' | 'taxFlat' | 'taxPercentage' | 'nightclub' | 'bail' | 'devCash' }
  | { source: BonusSource | 'oilPass' | 'cityRent' | 'transportRent' | 'chokepointToll' | 'hongKongLevy' | 'lasVegas' | 'jerusalem' | 'propertyBuy' | 'upgrade' | 'strikeFee'; tile: number }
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
interface Pending { id: number; player: number; prompt: Prompt; askEvent: Extract<Ev, { t: 'ask' }>; resolve(answer: Answer): void; deadlineAt: number; durationMs: number }
// What the next move of a player is bent by (news events). They never show: the news card said it.
export interface MoveMods { extraSteps: boolean; halfSteps: boolean; backward: boolean; blindDate: boolean }
const emptyMoveMods = (): MoveMods => ({ extraSteps: false, halfSteps: false, backward: false, blindDate: false });

// What a restart keeps of a game: how a turn began (a checkpoint), and what that turn has taken from outside since (the tape: its dice, and the answers it was given).
interface TapeEntry { kind: string; value: unknown } // kind: 'rnd' or the kind of prompt answered
export interface TurnCheckpoint { S: GameState; moveMods: MoveMods[]; nextAskId: number; forfeitedPlayers: number[]; turnIndex: number; round: number; riggedDraws: number[] }
export interface Saved { checkpoint: TurnCheckpoint; tape: readonly TapeEntry[]; deadlineAt: number; consecutiveTimeouts: number; pausedAt: number; concededPlayers?: number[] } // concededPlayers: a mid-turn bankruptcy is not on the tape: it was no input the game asked for

function cloneGameState(state: GameState, includeLog = true): GameState {
  const ownedByTile: GameState['ownedByTile'] = {};
  for (const key of Object.keys(state.ownedByTile)) {
    const tile = +key;
    ownedByTile[tile] = { ...state.ownedByTile[tile] };
  }
  return {
    ...state,
    settings: { ...state.settings },
    players: state.players.map((player) => ({ ...player, deposit: player.deposit && { ...player.deposit } })),
    ownedByTile,
    turnOrder: state.turnOrder.slice(),
    bankruptOrder: state.bankruptOrder.slice(),
    log: includeLog ? state.log.map((line) => ({ ...line, message: line.message.map((segment) => typeof segment === 'string' ? segment : { ...segment }) })) : [],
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
export const fresh = (players: { name: string; color: number }[], settings: Settings): TurnCheckpoint => ({
  S: {
    settings, ownedByTile: {}, turnOrder: players.map((_, i) => i), turnIndex: 0, round: 1, step: null, bankruptOrder: [], over: false, log: [],
    players: players.map((p) => ({ ...p, cash: START_CASH, deposit: null, tile: 0, jail: false, party: false, stay: false, bankruptRound: 0 })),
  },
  moveMods: players.map(emptyMoveMods), nextAskId: 1, forfeitedPlayers: [], turnIndex: 0, round: 1, riggedDraws: [],
});

const note = (...a: Msg): Block => ({ k: 'note', message: a });
const tiles = (sel: number[]): Msg => sel.flatMap((i, k) => (k ? [', ', T(i)] : [T(i)]));

// What a player who does not answer in time gets.
function fallback(p: Prompt): Answer {
  switch (p.k) {
    case 'roll': return true;
    case 'pick': {
      if (p.skip) return null;
      if (p.rule.k !== 'raise') return p.items.slice(0, 1).map((x) => x.index);
      let need = p.rule.need - p.rule.cash; // the fewest properties that raise enough
      const sel: number[] = [];
      for (const x of [...p.items].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))) { if (need <= 0) break; sel.push(x.index); need -= x.amount ?? 0; }
      return sel;
    }
    case 'dep': return null; // the offer lapses: no deposit is placed
    case 'casino': return p.view.stage === 'bet' ? { act: 'roll', bet: p.view.bet, pickedNumber: 6 } : { act: 'cash' };
    default: return false; // deed, confirm, news
  }
}

// An answer from a client is only taken if it fits the question.
function check(p: Prompt, v: unknown): Answer | undefined {
  switch (p.k) {
    case 'roll': return v === true ? true : undefined;
    case 'deed': case 'confirm': case 'news': return typeof v === 'boolean' ? v : undefined;
    case 'pick': {
      if (v === null) return p.skip ? null : undefined;
      if (!Array.isArray(v) || new Set(v).size !== v.length) return undefined;
      const by = new Map(p.items.map((x) => [x.index, x.amount ?? 0]));
      if (!v.every((i) => by.has(i))) return undefined;
      const sum = v.reduce((s: number, i: number) => s + (by.get(i) ?? 0), 0), r = p.rule;
      return canPick(r, v.length, sum) ? (v as number[]) : undefined;
    }
    case 'dep': {
      if (v === null) return null;
      const d = v as { principal?: unknown; termRounds?: unknown } | null;
      if (!d || typeof d !== 'object') return undefined;
      const ok = Number.isInteger(d.principal) && (d.principal as number) % DEPOSIT_STEP === 0 && (d.principal as number) >= DEPOSIT_STEP && (d.principal as number) <= p.maxPrincipal && Number.isInteger(d.termRounds) && (d.termRounds as number) >= DEPOSIT_MIN_ROUNDS && (d.termRounds as number) <= DEPOSIT_MAX_ROUNDS;
      return ok ? { principal: d.principal as number, termRounds: d.termRounds as number } : undefined;
    }
    case 'casino': {
      const a = v as { act?: unknown; bet?: unknown; pickedNumber?: unknown } | null;
      if (!a || typeof a !== 'object') return undefined;
      if (a.act === 'cash') return p.view.stage === 'again' ? { act: 'cash' } : undefined;
      if (a.act !== 'roll') return undefined;
      const bet = a.bet, lucky = p.view.variant === 'lucky', pickedNumber = a.pickedNumber;
      if (typeof bet !== 'number' || !Number.isInteger(bet) || bet % CASINO_BET_STEP !== 0 || bet < CASINO_MIN_BET[p.view.variant] || bet > p.view.maxBet) return undefined;
      return lucky ? (typeof pickedNumber === 'number' && Number.isInteger(pickedNumber) && pickedNumber >= 1 && pickedNumber <= 6 ? { act: 'roll', bet, pickedNumber } : undefined) : { act: 'roll', bet };
    }
  }
}

export { check as validateAnswer, fallback as defaultAnswer };

export class Game {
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
  constructor(private host: Host, private checkpoint: TurnCheckpoint, { checkpointing = true, silent = false, rng = Math.random } = {}) {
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
  get openAskEvent() { return this.pending?.askEvent ?? null; }
  get deadlineAt() { return this.pending?.deadlineAt ?? 0; }
  /** What a restart needs to bring the game back. */
  get saved(): Saved {
    if (!this.turnTape) throw new Error('Checkpointing is disabled');
    return { checkpoint: this.checkpoint, tape: this.turnTape, deadlineAt: this.deadlineAt, consecutiveTimeouts: this.consecutiveTimeouts, pausedAt: this.pausedAt, concededPlayers: [...this.concededPlayers] };
  }

  // ---- Chance and the tape ----
  // The game is a chain of awaits, which a restart cannot carry over. A turn can be played again though: from its checkpoint, fed from the tape instead of the dice and the
  // players, it ends up where it stood. That holds while everything a turn takes from outside comes through `rnd` and `ask`, and while the clients hear nothing of the replay.
  private next(kind: string): TapeEntry | undefined {
    const e = this.replayTape?.[this.replayIndex];
    if (e) {
      this.replayIndex++;
      if (e.kind !== kind) throw new Error(`the tape has ${e.kind} where the game wants ${kind}`);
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
  log(msg: Msg) { this.emit({ t: 'log', message: msg }); }
  toast(msg: Msg | string, tone: Tone = '') { this.emit({ t: 'toast', message: typeof msg === 'string' ? [msg] : msg, tone }); }
  notice(notice: Notice) { this.emit({ t: 'notice', notice }); }
  /** The one place a player's cash changes: the log says by how much, and what for. */
  cash(player: number, delta: number, reason: Msg | string, meta: CashMeta) {
    if (!delta) return;
    this.emit({ t: 'cash', player, delta });
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'cash', player, delta, meta });
    if (!this.silent) this.log(m`${P(player)} ${(delta > 0 ? '+' : '') + money(delta)} · ${reason}`);
  }
  /** Estate liquidation credits the recipient directly because the estate value is outside the payer's cash balance. */
  private xfer(payer: number, recipient: number, amount: number, reason: Msg | string, meta: CashMeta, cashPaid = amount) {
    if (cashPaid) this.emit({ t: 'cash', player: payer, delta: -cashPaid });
    this.emit({ t: 'cash', player: recipient, delta: amount });
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'transfer', payer, recipient, amount, cashPaid, meta });
    if (!this.silent) this.log(m`${P(payer)} paid ${P(recipient)} ${money(amount)} · ${reason}`);
  }
  own(tile: number, owned: Owned | null) { this.emit({ t: 'own', tile, owned }); }
  move(player: number, to: number, how: 'hop' | 'jump') { this.emit({ t: 'move', player, to, how }); }
  playerName(player: number) { return this.S.players[player].name; }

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
      const pend: Pending = { id, player, prompt, askEvent, resolve, deadlineAt: 0, durationMs: 0 };
      this.pending = pend;
      const restoringAsk = replaying && !synced;
      if (restoringAsk) pend.deadlineAt = this.restoredDeadlineAt; // the clients already saw the ask, and its clock runs on
      else this.emit(askEvent);
      if (this.cannotAnswer(player)) return this.settle(pend, fallback(prompt));
      if (!restoringAsk) {
        this.arm(pend);
        if (this.turnTape) this.host.save();
      }
      this.host.onAsk?.(askEvent);
    });
  }
  private settle(pend: Pending, answer: Answer) {
    if (this.pending !== pend) return;
    this.pending = null;
    this.turnTape?.push({ kind: pend.prompt.k, value: answer });
    this.emit({ t: 'close', id: pend.id });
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
    if (!pend || pend.id !== id || pend.player !== player) return;
    // A dev room's roll question also takes the panel's commands. One that makes no sense is an answer of nothing (false): the question is asked again, and the panel never ends up without it.
    const a = this.host.dev && pend.prompt.k === 'roll' && value !== true ? command(this.S, value) ?? false : check(pend.prompt, value);
    if (a === undefined) return;
    this.consecutiveTimeouts = 0;
    this.settle(pend, a);
  }
  /** Somebody connected or left: the clock on the open question runs differently now. */
  presence() { if (this.pending) this.arm(this.pending); }
  /** A dev room's pause: no question's clock runs and none is counted a lapse, but answers are still taken. On resume the pending deadline moves forward by the freeze; a question asked in the freeze gets its clock now. */
  setPaused(paused: boolean, now = Date.now()) {
    if (paused === !!this.pausedAt) return;
    if (paused) this.pausedAt = now;
    else {
      const shift = now - this.pausedAt, pend = this.pending;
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
    if (this.pausedAt || !pend?.deadlineAt || pend.deadlineAt > now) return false;
    const isBot = this.host.bot(pend.player);
    let answer = fallback(pend.prompt);
    if (isBot && this.host.botAnswer) {
      try {
        const chosen = check(pend.prompt, await this.host.botAnswer(pend.askEvent, this));
        if (chosen !== undefined) answer = chosen;
      } catch (err) {
        console.error('bot decision failed, using fallback', err);
      }
      if (this.pending !== pend || this.pausedAt) return false;
    }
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
    if (!this.silent) this.toast(`${p.name} declared bankruptcy`, 'bad');
    this.goBankrupt(player);
    if (this.pending?.player === player) this.settle(this.pending, fallback(this.pending.prompt));
    if (this.turnTape) this.host.save();
  }
  dispose() { this.disposed = true; this.pending = null; }

  // ---- Who is who ----
  alive() { return this.S.turnOrder.filter((i) => !this.S.players[i].bankruptRound); }
  over() { return this.S.bankruptOrder.length >= this.S.players.length - 1; }
  collects(player: number) { return !this.S.players[player].jail; }
  /** Working (not mortgaged) tiles of a kind that a player owns. */
  count(player: number, kind: string) {
    let count = 0;
    for (const tile of tilesOfKind(kind)) {
      const owned = this.S.ownedByTile[tile];
      if (owned?.owner === player && !owned.mortgaged) count++;
    }
    return count;
  }
  owned(player: number, type: TileType, otherType?: TileType) {
    let count = 0;
    const { ownedByTile } = this.S;
    for (const key in ownedByTile) {
      const tile = TILES[+key];
      if (ownedByTile[key].owner === player && (tile.type === type || tile.type === otherType)) count++;
    }
    return count;
  }
  /** Players with a working tile of any of these kinds, in turn order. */
  owners(kinds: readonly string[]) { return this.alive().filter((player) => kinds.some((k) => this.count(player, k))); }
  private activeLotByName(name: string) { const o = this.S.ownedByTile[tileAt(name)]; return o && !o.mortgaged ? o : null; }
  activeLotOwnedBy(player: number, name: string) { const o = this.activeLotByName(name); return o?.owner === player ? o : null; }
  /** The player nearest to `player` ahead (dir 1) or behind (dir -1) on the loop; a shared tile counts as a full lap. -1 for nobody. */
  nearest(player: number, dir: 1 | -1) {
    const at = this.S.players[player].tile, gap = (o: number) => ((((this.S.players[o].tile - at) * dir) % TILE_COUNT) + TILE_COUNT) % TILE_COUNT || TILE_COUNT;
    return this.alive().filter((o) => o !== player).sort((a, b) => gap(a) - gap(b))[0] ?? -1;
  }
  /** The tiles a player may mortgage (regular and special cities, none already mortgaged), each with what it pays at `rate`. */
  private mortgageable(player: number, rate: number): PickItem[] {
    return Object.keys(this.S.ownedByTile).map(Number)
      .filter((i) => this.S.ownedByTile[i].owner === player && !this.S.ownedByTile[i].mortgaged && canMortgage(TILES[i]))
      .map((i) => ({ index: i, level: this.S.ownedByTile[i].level, amount: Math.floor(lotValue(TILES[i], this.S.ownedByTile[i]) * rate) }));
  }

  // ---- Money ----
  /** Money from the bank: Zurich takes its cut. */
  give(player: number, amount: number, reason: Msg | string, meta: CashMeta, bank = true) {
    if (amount <= 0 || this.S.players[player].bankruptRound) return;
    this.cash(player, amount, reason, meta);
    if (bank) this.bonus('Zurich', ZURICH_BONUSES, this.silent ? '' : m`${P(player)} got money from the bank`, false);
  }
  /** A special tile pays its owner by level, for what `reason` says somebody did. */
  private bonus(name: BonusTile, vals: readonly number[], reason: Msg | string, bank = true) {
    const o = this.activeLotByName(name);
    if (!o || !this.collects(o.owner)) return;
    const i = tileAt(name);
    if (!this.silent) this.toast(m`${T(i)}: ${this.playerName(o.owner)} earns ${money(vals[o.level])}`, 'good');
    this.give(o.owner, vals[o.level], this.silent ? '' : m`${T(i, true)}: ${reason}`, { source: BONUS_SOURCES[name], tile: i }, bank);
  }
  /** Take `amount` from a player for the bank or for `to`. False when they went bankrupt instead. */
  async pay(player: number, amount: number, reason: Msg | string, meta: CashMeta, to: number | null = null): Promise<boolean> {
    const S = this.S, p = S.players[player];
    if (amount <= 0) return true;
    if (p.bankruptRound) return false; // declared bankruptcy while a question stood: the estate already went to the bank
    if (p.cash < amount && p.deposit) {
      const d = p.deposit;
      this.emit({ t: 'dep', player, deposit: null });
      this.give(player, d.principal, this.silent ? '' : m`withdrew a ${String(d.termRounds)}-round deposit early: no interest`,
        { source: 'depositEarlyPrincipal', principal: d.principal });
      if (!this.silent) this.toast(`${p.name} withdrew a deposit early (no interest)`, 'bad');
    }
    if (p.cash < amount) {
      const had = p.cash, rest = amount - had, items = this.mortgageable(player, FORCED_MORTGAGE_RATE), raised = items.reduce((s, x) => s + (x.amount ?? 0), 0);
      if (had) {
        const partialReason = this.silent ? '' : m`${reason} (part)`;
        if (to === null || S.players[to].bankruptRound) this.cash(player, -had, partialReason, meta);
        else this.xfer(player, to, had, partialReason, meta);
      }
      if (raised < rest) {
        if (!this.silent) this.notice({ title: 'BANKRUPT!', sub: [p.name], tone: 0xb13e53, label: 'OH NO...', danger: true, body: [
          { k: 'face', player },
          note(`${p.name} owes ${money(amount)} but can only raise ${money(had + raised)} (cash + deposit + mortgage value). ${to !== null ? S.players[to].name + ' receives what can be raised.' : 'The bank takes everything.'}`)] });
        if (to !== null && raised) this.xfer(player, to, raised, this.silent ? '' : m`${reason} (bankrupt)`, meta, 0);
        this.goBankrupt(player);
        return false;
      }
      const forced = raised - Math.min(...items.map((x) => x.amount ?? 0)) < rest;
      if (forced && !this.silent) this.toast(`${p.name} must mortgage every property to pay ${money(rest)}`, 'bad');
      const sel = forced ? items.map((x) => x.index) : (await this.ask(player, { k: 'pick', of: 'tile', title: 'MORTGAGE TO PAY', sub: [`${p.name} owes ${money(rest)}`], tone: 0x3b7bd9,
        hint: `You can't afford this. Mortgage properties to cover it: each pays ${FORCED_MORTGAGE_RATE === 0.5 ? 'half' : percent(FORCED_MORTGAGE_RATE) + ' of'} its lot value.`, items, rule: { k: 'raise', cash: 0, need: rest }, label: 'MORTGAGE & PAY' })) as number[];
      if (p.bankruptRound) return false;
      this.mortgage(player, sel, 'forced');
      amount = rest;
    }
    if (to === null || S.players[to].bankruptRound) this.cash(player, -amount, reason, meta);
    else this.xfer(player, to, amount, reason, meta);
    return true;
  }
  private mortgage(player: number, sel: number[], mortgageKind: MortgageKind) {
    const rate = mortgageKind === 'forced' ? FORCED_MORTGAGE_RATE : VOLUNTARY_MORTGAGE_RATE;
    let sum = 0;
    for (const i of sel) { sum += Math.floor(lotValue(TILES[i], this.S.ownedByTile[i]) * rate); this.own(i, { ...this.S.ownedByTile[i], mortgaged: true }); }
    this.cash(player, sum, this.silent ? '' : m`mortgaged ${tiles(sel)}`, { source: 'mortgage', rate, mortgageKind, tiles: sel });
  }
  private canDeposit(player: number) { const p = this.S.players[player]; return !p.deposit && p.cash >= DEPOSIT_STEP; }
  private async deposit(player: number, step?: string) {
    const S = this.S;
    if (!this.canDeposit(player)) return;
    const maxPrincipal = Math.floor(S.players[player].cash / DEPOSIT_STEP) * DEPOSIT_STEP;
    const d = (await this.ask(player, { k: 'dep', maxPrincipal, step })) as { principal: number; termRounds: number } | null;
    if (!d) return;
    this.emit({ t: 'dep', player, deposit: { principal: d.principal, termRounds: d.termRounds, placedRound: S.round } });
    this.cash(player, -d.principal, this.silent ? '' : m`placed a ${String(d.termRounds)}-round fixed deposit`, { source: 'depositPlacement' });
    if (!this.silent) this.toast(m`${P(player)} deposited ${money(d.principal)} for ${String(d.termRounds)} rounds`, 'good');
  }
  private goBankrupt(player: number) {
    for (const k of Object.keys(this.S.ownedByTile).map(Number)) if (this.S.ownedByTile[k].owner === player) this.own(k, null);
    if (this.S.players[player].deposit) this.emit({ t: 'dep', player, deposit: null });
    this.emit({ t: 'out', player });
    if (!this.silent) this.log(m`${P(player)} went bankrupt`);
  }
  lower(i: number) {
    const o = this.S.ownedByTile[i];
    if (!o || !o.level) return; // the lot left hands (its owner went bankrupt) since the choice was made
    this.own(i, { ...o, level: o.level - 1, upgradePaid: Math.max(0, (o.upgradePaid ?? o.level * TILES[i].upgradeCost) - TILES[i].upgradeCost) });
    if (!this.silent) this.log(m`${T(i, true)} was lowered to Lv ${String(o.level - 1)}`);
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
      this.replay(saved, () => queueMicrotask(caughtUp)).then(caughtUp, (err) => { if (this.replayTape) fail(err); else console.error('game crashed', err); });
    });
  }

  /** Drive a saved turn and report completion or failure for the full run. */
  replay({ tape, deadlineAt, consecutiveTimeouts, pausedAt, concededPlayers }: Omit<Saved, 'checkpoint'>, caughtUp?: () => void) {
    if (this.S.over) return Promise.resolve();
    this.replayIndex = 0;
    this.replayTape = tape; this.restoredDeadlineAt = deadlineAt ?? 0; this.consecutiveTimeouts = consecutiveTimeouts ?? 0; this.pausedAt = pausedAt ?? 0; this.concededPlayers = new Set(concededPlayers ?? []); this.onReplayCaughtUp = caughtUp; // a game saved before the count (or before pausing, or before conceding) has none
    return this.run(true);
  }

  async run(resumed = false) {
    const S = this.S;
    if (!resumed) {
      this.emit({ t: 'start', state: cloneGameState(S) });
      this.rollOrder();
      if (!this.silent) this.log(['Game started. Good luck!']);
    }
    let { turnIndex, round } = this.checkpoint;
    for (;;) {
      const player = S.turnOrder[turnIndex];
      do {
        this.extraTurn = false;
        if (resumed) resumed = false; else this.mark(turnIndex, round); // a resumed run begins in a turn that is marked already
        this.emit({ t: 'turn', turnIndex, round });
        if (this.host.stopAtTurn?.(round, turnIndex)) return;
        await this.play(player);
        if (this.replayTape) throw new Error('the turn ended before its tape did'); // the code plays it differently than it was played
      } while (this.extraTurn && !this.over() && !S.players[player].bankruptRound);
      if (this.over() || this.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) break;
      do { if (++turnIndex >= S.turnOrder.length) { turnIndex = 0; round++; } } while (S.players[S.turnOrder[turnIndex]].bankruptRound);
      if (round > maxRounds(S)) break;
    }
    this.emit({ t: 'over', rank: ranking(S) });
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
    if (!this.silent) this.log(m`${P(player)}'s turn`);
    if (this.forfeitedPlayers.has(player)) { if (!this.silent) this.toast(`${p.name} left the game`, 'bad'); this.goBankrupt(player); return; }
    if (p.deposit && S.round >= p.deposit.placedRound + p.deposit.termRounds) { // a fixed deposit that ran its term pays out even on a skipped turn
      const d = p.deposit, interest = depositInterest(d.principal, d.termRounds);
      this.emit({ t: 'dep', player, deposit: null });
      this.give(player, d.principal + interest, this.silent ? '' : m`${String(d.termRounds)}-round deposit matured (${money(d.principal)} + ${money(interest)} interest)`,
        { source: 'depositMaturityPrincipal', principal: d.principal });
      if (!this.silent) this.toast(m`${P(player)}'s deposit matured: +${money(d.principal + interest)}`, 'good');
    }
    if (p.jail || p.party || p.stay) {
      this.emit({ t: 'skip', player, message: [`${p.name} ${p.jail ? 'is in jail' : p.party ? 'is partying' : 'is held up'}: turn skipped`] });
      for (const flag of ['jail', 'party', 'stay'] as const) if (p[flag]) this.emit({ t: 'flag', player, flag, active: false });
      return;
    }
    // 1. Redeem
    this.emit({ t: 'step', step: 'redeem' });
    let redeemItems: PickItem[] | undefined, canRedeem = false;
    for (const key in S.ownedByTile) {
      const owned = S.ownedByTile[key];
      if (owned.owner !== player || !owned.mortgaged) continue;
      const index = +key, amount = lotValue(TILES[index], owned);
      (redeemItems ??= []).push({ index, amount });
      if (p.cash >= amount) canRedeem = true;
    }
    if (redeemItems && canRedeem) {
      const sel = (await this.ask(player, { k: 'pick', of: 'tile', title: 'REDEEM PROPERTIES?', sub: [`${p.name} · optional`], tone: 0x2d7d6f,
        hint: 'Pay the full lot value to bring a property back to life. Skipping is fine.', items: redeemItems, rule: { k: 'redeem', cash: p.cash }, label: 'REDEEM', skip: 'SKIP' })) as number[] | null;
      if (sel?.length) {
        for (const i of sel) this.own(i, { ...S.ownedByTile[i], mortgaged: false });
        this.cash(player, -sel.reduce((s, i) => s + lotValue(TILES[i], S.ownedByTile[i]), 0), this.silent ? '' : m`redeemed ${tiles(sel)}`,
          { source: 'redeem', tiles: sel });
      }
    }
    // 2. Roll (in a dev room the question may be answered with a command of the panel instead: it runs, and the question is asked again)
    for (let doubles = 0; ;) {
      this.emit({ t: 'step', step: 'roll' });
      for (let go = await this.ask(player, { k: 'roll' }); go !== true; go = await this.ask(player, { k: 'roll' })) if (go && (await this.debug(go as Cmd))) return;
      if (p.bankruptRound) return; // declared bankruptcy while the question stood
      const dieA = this.d6(), dieB = this.d6(), isDoubles = dieA === dieB;
      this.emit({ t: 'dice', dieA, dieB });
      if (isDoubles) {
        this.bonus('Rio', RIO_BONUSES, this.silent ? '' : m`${P(player)} rolled doubles`);
        if (++doubles === 3) {
          if (!this.silent) {
            this.toast(`${p.name} rolled doubles 3 times!`, 'bad');
            this.log(m`${P(player)} rolled doubles 3 times`);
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
      if (!this.silent) this.toast(`${p.name} rolled doubles: roll again!`, 'good');
    }
  }

  /** A command of the dev panel, which came as the answer to the roll question. It is an input like the dice and the answers: it is on the tape and plays again after a restart, and the clients hear it in order, so neither needs anything of its own. True when it played the turn out, in the roll's place. */
  private async debug(c: Cmd): Promise<boolean> {
    switch (c.c) {
      case 'draw': this.riggedDraws = [...c.draws]; if (!this.silent) this.toast(`DEV: next draws ${c.draws.join(', ') || 'by chance'}`); break; // a copy: the tape keeps the command as it came
      case 'cash': this.cash(c.player, c.cash - this.S.players[c.player].cash, 'DEV: set cash', { source: 'devCash' }); break;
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
      const to = (p.tile + (backward ? TILE_COUNT - 1 : 1)) % TILE_COUNT;
      this.move(player, to, 'hop');
      if (backward || k === steps) continue;
      let encounters = false, date: number | undefined;
      for (const other of S.turnOrder) {
        if (other === player || S.players[other].bankruptRound || S.players[other].tile !== to) continue;
        if (this.moveMods[other].blindDate) { date = other; break; }
        encounters = true;
      }
      if (date !== undefined) {
        if (!this.silent) this.toast(`${p.name} stops to meet ${this.playerName(date)}`);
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
    const S = this.S, t = TILES[i], o = S.ownedByTile[i], p = S.players[player];
    if (t.kind === 'start') {
      this.give(player, START_BONUS, 'passed START', { source: 'startPass' });
      if (!this.silent) this.toast(`${p.name} passed START: +${money(START_BONUS)}`, 'good');
      return;
    }
    if (!o || o.mortgaged) return;
    if (o.owner === player) {
      if (t.kind === 'oil') {
        this.give(player, OIL_PASS_BONUS, this.silent ? '' : m`passed ${T(i, true)}`, { source: 'oilPass', tile: i });
        if (!this.silent) this.toast([T(i), `: +${money(OIL_PASS_BONUS)}`], 'good');
      }
      return;
    }
    if (!this.collects(o.owner)) return;
    await this.toll(player, i);
  }

  private async toll(player: number, i: number) {
    const S = this.S, t = TILES[i], o = S.ownedByTile[i], p = S.players[player];
    if (t.kind === 'choke') {
      const fee = CHOKE_TOLLS[this.count(o.owner, 'choke') - 1];
      if (!this.silent) this.toast(m`Toll at ${T(i)}: -${money(fee)}`, 'bad');
      await this.pay(player, fee, this.silent ? '' : m`toll at ${T(i, true)}`, { source: 'chokepointToll', tile: i }, o.owner);
    } else if (t.name === 'Hong Kong') {
      const fee = Math.round((p.cash * HONG_KONG_RATES[o.level]) / 10) * 10;
      if (!this.silent) this.toast(m`${T(i)} levy: -${money(fee)}`, 'bad');
      await this.pay(player, fee, this.silent ? '' : m`${T(i, true)} levy`, { source: 'hongKongLevy', tile: i }, o.owner);
    }
  }

  // ---- Landing ----
  async landOn(player: number, i: number) {
    if (!this.replayTape) this.host.onTelemetry?.({ t: 'land', player, tile: i });
    const S = this.S, p = S.players[player], t = TILES[i], o = S.ownedByTile[i];
    if (!this.silent) this.log(m`${P(player)} stops at ${T(i, true)}`);
    if (t.type === 'public') return this.publicTile(player, t);
    if (!o) {
      if (!(await this.offer(player, i, 'buy', t.price)) || !(await this.pay(player, t.price, this.silent ? '' : m`bought ${T(i, true)}`, { source: 'propertyBuy', tile: i }))) return;
      this.own(i, { owner: player, level: 0, mortgaged: false, upgradePaid: 0 });
      if (!this.silent) this.toast(m`${p.name} bought ${T(i)}`, 'good');
      return;
    }
    if (o.owner === player) {
      if (o.mortgaged) { if (!this.silent) this.toast(m`${T(i)} is mortgaged`); return; }
      if (t.kind === 'military') return this.strike(player, i);
      if (i === JERU) { await this.jerusalem(player, o); if (this.over()) return; }
      const price = o.level === 0 && this.count(player, 'build') ? 0 : t.upgradeCost;
      if (o.level >= maxLevel(t) || !(await this.offer(player, i, 'upgrade', price))) return;
      const level = o.level + 1, what = this.silent ? '' : m`upgraded ${T(i, true)} to Lv ${String(level)}`;
      if (!(await this.pay(player, price, what, { source: 'upgrade', tile: i }))) return;
      if (!price && !this.silent) this.log(m`${P(player)} ${what}`); // a free one has no payment to say it — and adds nothing to the lot value
      this.own(i, { ...o, level, upgradePaid: (o.upgradePaid ?? o.level * t.upgradeCost) + price });
      if (!this.silent) this.toast(m`${T(i)} upgraded to Lv ${String(level)}`, 'good');
      this.bonus('New York', NEW_YORK_BONUSES, this.silent ? '' : m`${P(player)} upgraded ${T(i, true)}`);
      return;
    }
    const owner = S.players[o.owner];
    if (o.mortgaged) { if (!this.silent) this.toast(m`${T(i)} is mortgaged: no fee`); return; }
    if (!this.collects(o.owner)) { if (!this.silent) this.toast(`${owner.name} is in jail: no fee`); return; }
    if (i === VEGAS) return this.vegas(player, o);
    const fee = this.rent(player, t, o);
    if (!fee) {
      if (t.kind === 'choke' || t.name === 'Hong Kong') return this.toll(player, i);
      if (!this.silent) this.toast(m`${owner.name} owns ${T(i)} (passive effect, no toll)`);
      return;
    }
    await this.pay(player, fee, this.silent ? '' : m`rent at ${T(i, true)}`, { source: t.kind === 'transport' ? 'transportRent' : 'cityRent', tile: i }, o.owner);
  }

  private async strike(player: number, i: number) {
    const S = this.S, p = S.players[player], items = Object.keys(S.ownedByTile).map(Number).filter((k) => S.ownedByTile[k].level > 0).map((k) => ({ index: k, owned: S.ownedByTile[k] }));
    if (p.cash < MILITARY_STRIKE_FEE || !items.length) return;
    const strikeFee = money(MILITARY_STRIKE_FEE);
    const sel = (await this.ask(player, { k: 'pick', of: 'tile', title: 'MILITARY BASE', sub: [`${p.name} · optional`], tone: TILES[i].color,
      hint: `Pay ${strikeFee} to bring any city down by 1 level.`, items, rule: { k: 'one', msg: 'Pick a city' }, label: `LOWER FOR ${strikeFee}`, skip: 'SKIP' })) as number[] | null;
    if (!sel || !(await this.pay(player, MILITARY_STRIKE_FEE, this.silent ? '' : m`strike on ${T(sel[0], true)}`, { source: 'strikeFee', tile: sel[0] }))) return;
    if (!this.silent) this.toast(m`${p.name}${` paid ${strikeFee}: `}${T(sel[0])} is lowered`, 'bad');
    this.emit({ t: 'strike', from: i, to: sel[0] });
    this.lower(sel[0]);
  }

  private async jerusalem(player: number, o: Owned) {
    const dieA = this.d6(), dieB = this.d6(), fee = (dieA + dieB) * JERUSALEM_PER_PIP[o.level];
    this.emit({ t: 'dice', dieA, dieB });
    if (!this.silent) {
      this.toast(m`${T(JERU)}: rolled ${String(dieA + dieB)}, every other player pays ${money(fee)}`, 'good');
      this.log(m`${P(player)} rolled ${String(dieA + dieB)} at ${T(JERU, true)}`);
    }
    for (const q of this.alive()) {
      if (q !== player) await this.pay(q, fee, this.silent ? '' : m`${T(JERU, true)}: rolled ${String(dieA + dieB)}`, { source: 'jerusalem', tile: JERU }, player);
      if (this.S.players[player].bankruptRound || this.over()) return;
    }
  }

  private async vegas(player: number, o: Owned) {
    const dieA = this.d6(), dieB = this.d6(), fee = (dieA + dieB) * LAS_VEGAS_PER_PIP[o.level];
    this.emit({ t: 'dice', dieA, dieB });
    if (!this.silent) {
      this.toast(m`${T(VEGAS)}: rolled ${String(dieA + dieB)}, pays ${money(fee)}`, 'bad');
      this.log(m`${P(player)} rolled ${String(dieA + dieB)} at ${T(VEGAS, true)}`);
    }
    await this.pay(player, fee, this.silent ? '' : m`${T(VEGAS, true)}: rolled ${String(dieA + dieB)}`, { source: 'lasVegas', tile: VEGAS }, o.owner);
  }

  // BUY / UPGRADE card; `sel` shows the tile in the side panel.
  private async offer(player: number, i: number, mode: 'buy' | 'upgrade', price: number) {
    const p = this.S.players[player];
    if (p.cash >= price) return (await this.ask(player, { k: 'deed', tile: i, mode, price })) === true;
    if (!this.silent) this.toast(m`${p.name} can't afford to ${mode} ${T(i)}: ${money(price)}`, 'bad');
    this.emit({ t: 'sel', player, tile: i });
    return false;
  }

  private rent(player: number, t: Tile, o: Owned): number {
    if (t.type === 'city') return cityRentQuote(this.S, t, player)?.fullRent ?? 0;
    if (t.kind === 'transport') return TRANSPORT_RENTS[this.count(o.owner, 'transport') - 1];
    return 0;
  }

  async sendToJail(player: number) {
    const p = this.S.players[player];
    if (p.jail || p.bankruptRound) return;
    if (this.activeLotOwnedBy(player, "Devil's Island") && p.cash >= DEVILS_ISLAND_BAIL_FEE) {
      const tile = tileAt("Devil's Island"), bailFee = money(DEVILS_ISLAND_BAIL_FEE);
      const accepted = (await this.ask(player, { k: 'confirm', title: "DEVIL'S ISLAND", sub: [p.name], tone: TILES[tile].color,
        body: [note(`You own Devil's Island. Pay ${bailFee} bail and only visit the Jail tile, with no stay?`)], yes: `PAY ${bailFee}`, no: 'GO TO JAIL' })) === true;
      if (!this.replayTape) this.host.onTelemetry?.({ t: 'bail', player, accepted });
      if (accepted) {
        await this.pay(player, DEVILS_ISLAND_BAIL_FEE, this.silent ? '' : m`bail at ${T(tile, true)}`, { source: 'bail' });
        if (!this.silent) this.toast(`${p.name} paid bail`);
        this.move(player, JAIL, 'jump');
        return;
      }
    }
    this.emit({ t: 'flag', player, flag: 'jail', active: true });
    if (!this.silent) {
      this.toast(`${p.name} goes to JAIL!`, 'bad');
      this.log(m`${P(player)} was sent to jail`);
    }
    this.move(player, JAIL, 'jump');
    this.bonus("Devil's Island", [DEVILS_ISLAND_JAIL_BONUS], this.silent ? '' : m`${P(player)} went to jail`);
  }

  // ---- Public tiles ----
  private async publicTile(player: number, t: Tile) {
    const p = this.S.players[player];
    switch (t.kind) {
      case 'start':
        this.give(player, START_BONUS, 'landed on START', { source: 'startLand' });
        if (!this.silent) this.toast(`Landed on START: +${money(START_BONUS)}`, 'good');
        break;
      case 'jail': if (!this.silent) this.toast(`${p.name} is just visiting`); break;
      case 'gojail':
        await this.sendToJail(player);
        break;
      case 'exchange': {
        const investments = this.owned(player, 'invest');
        if (!investments) { if (!this.silent) this.toast(`${t.name}: no investments, no dividend`); break; }
        if (!this.silent) this.toast(m`${t.name}: +${money(investments * EXCHANGE_DIVIDEND)}`, 'good');
        this.give(player, investments * EXCHANGE_DIVIDEND, this.silent ? '' : `${t.name} dividend`, { source: 'exchangeDividend' });
        break;
      }
      case 'tax': {
        const percentage = t.i === TAXES[1];
        const amount = percentage
          ? Math.round((p.cash * TAX_PERCENT_CASH_RATE + (p.deposit?.principal ?? 0) * TAX_PERCENT_DEPOSIT_RATE) / 10) * 10
          : this.owned(player, 'city', 'special') * TAX_FLAT_CITY_RATE + this.owned(player, 'invest') * TAX_FLAT_INVEST_RATE;
        if (!amount) { if (!this.silent) this.toast(`${t.name}: nothing to tax`); break; }
        if (!this.silent) this.toast(m`${t.name}: -${money(amount)}`, 'bad');
        await this.pay(player, amount, t.name, { source: percentage ? 'taxPercentage' : 'taxFlat' });
        break;
      }
      case 'casino': await this.casino(player, t); break;
      case 'club':
        if (!this.silent) this.toast(m`${t.name}: -${money(NIGHTCLUB_FEE)} & party`, 'bad');
        if (await this.pay(player, NIGHTCLUB_FEE, t.name, { source: 'nightclub' })) this.emit({ t: 'flag', player, flag: 'party', active: true });
        break;
      case 'bank': {
        const items = this.mortgageable(player, VOLUNTARY_MORTGAGE_RATE), canDep = this.canDeposit(player);
        if (!items.length) { // nothing to mortgage: the deposit is the only offer, if any
          if (canDep) await this.deposit(player);
          else if (!this.silent) this.toast(`${t.name}: nothing to do`);
          break;
        }
        const sel = (await this.ask(player, { k: 'pick', of: 'tile', title: 'BANK', sub: [`${p.name} · optional${canDep ? ' · 1/2' : ''}`], tone: t.color,
          hint: VOLUNTARY_MORTGAGE_RATE === 1 ? 'Mortgage properties for their full lot value. Redeeming costs the same.'
            : `Mortgage properties for ${percent(VOLUNTARY_MORTGAGE_RATE)} of their lot value. Redeeming costs the full lot value.`, items, rule: { k: 'any' }, label: 'MORTGAGE', skip: canDep ? 'NEXT' : 'LEAVE' })) as number[] | null;
        if (sel?.length) this.mortgage(player, sel, 'voluntary');
        await this.deposit(player, canDep ? '2/2' : undefined);
        break;
      }
      case 'news': await this.news(player); break;
      case 'area51': {
        const draw = this.rnd(TILE_COUNT - 1) - 1, to = draw < t.i ? draw : draw + 1;
        if (!this.silent) this.toast(m`${t.name}: teleported to ${T(to)}`);
        this.move(player, to, 'jump');
        await this.landOn(player, to);
        break;
      }
    }
  }

  private async news(player: number) {
    this.bonus('BBC', [BBC_NEWS_BONUS], this.silent ? '' : m`${P(player)} triggered News`);
    let story = this.pick(NEWS)(this, player);
    if (this.activeLotOwnedBy(player, 'BBC') && (await this.ask(player, { k: 'news', card: story.card })) === true) story = this.pick(NEWS)(this, player);
    this.emit({ t: 'news', card: story.card }); // kept or drawn again, the story is read by everyone (the ask only decided which)
    const reason = this.silent ? '' : m`News: ${B(story.card.title)}`;
    if (reason) this.log(reason);
    await story.run(reason);
  }

  private async casino(player: number, t: Tile) {
    const p = this.S.players[player], variant = t.variant ?? 'lucky', visitId = this.nextAskId++;
    const minimumBet = CASINO_MIN_BET[variant];
    const stake = { source: 'casinoStake', variant } as const, payout = { source: 'casinoPayout', variant } as const;
    const view = { visitId, variant, bet: 0, maxBet: 0, rolls: [] as CasinoRoll[], won: 0, jailed: false };
    let jailed = false;
    if (variant === 'lucky') {
      const rolls: CasinoRoll[] = [];
      let won = 0, maxBet = Math.floor(p.cash / CASINO_BET_STEP) * CASINO_BET_STEP, jackpots = 0;
      if (maxBet < minimumBet) { if (!this.silent) this.toast(m`${t.name}: the minimum bet is ${money(minimumBet)}`); return; }
      let w = (await this.ask(player, { k: 'casino', view: { ...view, stage: 'bet', bet: Math.min(CASINO_DEFAULT_BET, maxBet), maxBet } })) as { bet: number; pickedNumber: number };
      for (let n = 1; n <= 2; n++) {
        if (!(await this.pay(player, w.bet, this.silent ? '' : `${t.name} bet`, stake))) { this.emit({ t: 'casino', view: { ...view, stage: 'cash' } }); return; } // the wager busted them: the visit is over
        const dieA = this.d6(), dieB = this.d6(), hits = (dieA === w.pickedNumber ? 1 : 0) + (dieB === w.pickedNumber ? 1 : 0);
        const gain = luckyCasinoPayout(w.bet, hits);
        const reason = this.silent || !gain ? '' : m`${t.name}: rolled ${String(dieA)} & ${String(dieB)} on ${String(w.pickedNumber)}`;
        jackpots += hits === 2 ? 1 : 0;
        rolls.push([dieA, dieB, gain, w.bet, w.pickedNumber]);
        won += gain;
        jailed = jackpots === 2;
        maxBet = Math.floor((p.cash + gain) / CASINO_BET_STEP) * CASINO_BET_STEP; // what the next wager may be, once this round pays out
        const now = { ...view, bet: w.bet, maxBet, rolls: [...rolls], won, jailed };
        if (n === 2 || maxBet < minimumBet) { this.emit({ t: 'casino', view: { ...now, stage: 'end' } }); this.give(player, gain, reason, payout); break; } // cannot cover the smallest stake again: the table closes
        const next = (await this.ask(player, { k: 'casino', view: { ...now, stage: 'again', bet: Math.min(CASINO_DEFAULT_BET, maxBet) } })) as { act: 'roll'; bet: number; pickedNumber: number } | { act: 'cash' };
        this.give(player, gain, reason, payout);
        if (next.act === 'cash') { this.emit({ t: 'casino', view: { ...now, stage: 'cash' } }); break; }
        w = next;
      }
    } else {
      const rolls: CasinoRoll[] = [];
      let won = 0, maxBet = Math.max(minimumBet, Math.floor(p.cash / CASINO_BET_STEP) * CASINO_BET_STEP);
      let bet = ((await this.ask(player, { k: 'casino', view: { ...view, stage: 'bet', bet: Math.min(CASINO_DEFAULT_BET, maxBet), maxBet } })) as { bet: number }).bet;
      for (let n = 1; n <= 2; n++) {
        if (!(await this.pay(player, bet, this.silent ? '' : `${t.name} bet`, stake))) { this.emit({ t: 'casino', view: { ...view, stage: 'cash' } }); return; } // the wager busted them: the visit is over
        const dieA = this.d6(), dieB = this.d6(), sum = dieA + dieB, gain = stakesCasinoPayout(bet, sum), prev = rolls.at(-1);
        const reason = this.silent || !gain ? '' : m`${t.name}: rolled ${String(sum)}`;
        rolls.push([dieA, dieB, gain, bet]);
        won += gain;
        jailed = !!prev && sum > 7 && ((prev[0] === dieA && prev[1] === dieB) || (prev[0] === dieB && prev[1] === dieA));
        maxBet = Math.floor((p.cash + gain) / CASINO_BET_STEP) * CASINO_BET_STEP; // what the next wager may be, once this round pays out
        const now = { ...view, bet, maxBet, rolls: [...rolls], won, jailed };
        if (jailed || n === 2 || maxBet < minimumBet) { this.emit({ t: 'casino', view: { ...now, stage: 'end' } }); this.give(player, gain, reason, payout); break; } // not the smallest stake for another round: the table closes
        const next = (await this.ask(player, { k: 'casino', view: { ...now, stage: 'again', bet: Math.min(CASINO_DEFAULT_BET, maxBet) } })) as { act: 'roll'; bet: number } | { act: 'cash' };
        this.give(player, gain, reason, payout);
        if (next.act === 'cash') { this.emit({ t: 'casino', view: { ...now, stage: 'cash' } }); break; }
        bet = next.bet;
      }
    }
    if (jailed && !p.bankruptRound) await this.sendToJail(player);
  }
}
