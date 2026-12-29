import type { Vector3 } from 'three';
import { hasMonopoly } from '../shared/state';
import type { LogEntry } from '../shared/types';
import { audible, engine, initMixer, mix, render, silence, unlock, type Cue, type Hit } from './audio/mixer';
import { currentLayout } from './render/layout';
import { toScreen } from './render/scene';
import { loop } from './stage';
import { G, currentMatch } from './store';

const shake: Hit = { sample: 'shake', gain: 0.85 };
const bounces: Hit[] = [{ sample: 'throw', gain: 0.89 }, { sample: 'bounce', gain: 0.79 }, { sample: 'settle', gain: 0.8 }];
const steps = ['step1', 'step2', 'step3', 'step4'] as const;
const footfall = (index: number): Hit => ({ sample: steps[index % steps.length], gain: 0.26, rate: 0.96 + Math.min(index, 7) * 0.022 });
const pawn: Hit = { sample: 'pawn', gain: 0.41 };
const landing = { sample: 'pawn', gain: 0.3, delayMs: 12 } satisfies Hit;
const whoosh: Hit = { sample: 'whoosh', gain: 0.39 };
const tractorBeam: Hit = { sample: 'tractorBeam', gain: 0.34 };
const drawer: Hit = { sample: 'expense', gain: 0.46, rate: 1.12 };
const hammerDelayMs = 735;
const build: Cue = [
  { sample: 'hoist', gain: 0.95 },
  { sample: 'hammerFinish', gain: 0.95, delayMs: hammerDelayMs },
];
const register = {
  CHANGE: { sample: 'change', gain: 0.64 },
  GAIN: { sample: 'income', gain: 0.88 },
} satisfies Record<string, Hit>;
const cues = {
  'STEP+': [{ sample: 'switchOn', gain: 0.48 }],
  'STEP-': [{ sample: 'switchOff', gain: 0.48 }],
  SELECT: [{ sample: 'brush', gain: 0.46 }],
  'CARD+': [{ sample: 'deal', gain: 0.32, delayMs: 60 }],
  VOL: [{ sample: 'switchOn', gain: 0.9 }],
  PRESS: [{ sample: 'press', gain: 0.66 }],
  DICE: bounces.map((hit, i) => ({ ...hit, delayMs: 260 + i * 520 })),
  DOUBLES: [{ sample: 'again', gain: 0.7 }],
  HOP: [...steps.map((_, i) => ({ ...footfall(i), delayMs: i * 220 })), { ...landing, delayMs: (steps.length - 1) * 220 + landing.delayMs }],
  TELE: [tractorBeam, { ...pawn, delayMs: 500 }],
  BUY: [drawer, { sample: 'stamp', gain: 0.95, delayMs: 26 }],
  UPGRADE: build,
  FREE: build,
  ROOF: build,
  COMPLETE: [drawer, { sample: 'seal', gain: 0.95, delayMs: 26 }],
  MORT: [{ sample: 'lock' }, { ...register.CHANGE, delayMs: 124 }],
  FORCED: [{ sample: 'lock' }, { ...drawer, delayMs: 160 }],
  REDEEM: [drawer, { sample: 'unlock', delayMs: 124 }],
  CHANGE: [register.CHANGE, { sample: 'changeBell', gain: 0.21, delayMs: 54 }],
  GAIN: [register.GAIN, { sample: 'registerBell', gain: 0.4, delayMs: 157 }],
  LOSS: [{ sample: 'expense', gain: 0.8 }],
  TURN: [{ sample: 'turn', gain: 0.72 }],
  WARN: [{ sample: 'clock', gain: 0.65 }],
  NEWS: [{ sample: 'news', gain: 0.8 }],
  BET: [{ sample: 'chips', gain: 0.74 }],
  HIT: [{ sample: 'payout', gain: 0.78 }],
  JACKPOT: [{ sample: 'jackpot', gain: 0.86 }],
  JAIL: [{ sample: 'gate', gain: 0.85 }],
  OUT: [{ sample: 'gavel' }],
  WIN: [
    { sample: 'ledger', gain: 0.82 },
    { sample: 'xylophone', gain: 0.8, delayMs: 360 },
    { sample: 'applause', gain: 0.86, delayMs: 850 },
  ],
  END: [{ sample: 'ledger', gain: 0.82 }],
  IMPACT: [{ sample: 'impact' }],
} satisfies Record<string, Cue>;
type Label = keyof typeof cues;
export const AUDIO_AUDITIONS = Object.keys(cues) as Label[];

function panOf(at?: Vector3 | number) {
  const pos = typeof at === 'number' ? currentLayout().pos[at] : at;
  if (!pos) return undefined;
  const [x] = toScreen(pos);
  return Number.isFinite(x) ? Math.max(-0.48, Math.min(0.48, x - 0.5)) : 0;
}

const lastPlayedAt = new Map<string, number>();
const recent = (key: string, gapMs: number) => performance.now() - (lastPlayedAt.get(key) ?? -Infinity) < gapMs;
function cooled(key: string, gapMs: number) {
  if (recent(key, gapMs)) return false;
  lastPlayedAt.set(key, performance.now());
  return true;
}

export function playUiStep(up: boolean, autoRepeat = false) {
  if (autoRepeat || !cooled('step', 110)) return;
  mix(up ? cues['STEP+'] : cues['STEP-']);
}

export function playPress() { mix(cues.PRESS); }

export function playVolumePreview() {
  unlock();
  if (cooled('volume', 170)) mix(cues.VOL);
}

export function playTileSelect(tile: number) {
  mix(cues.SELECT, panOf(tile));
}

export function playCardDeal() {
  if (!pending) mix(cues['CARD+']);
}

export function playClockWarn(secondsLeft: number) {
  if (cooled('clock', 650)) mix(secondsLeft === 1 ? cues.WARN : quieter(cues.WARN, 0.8));
}

export function playTurnMine() {
  if (!loop.paused) mix(cues.TURN, undefined, 'turn');
}

export function playExtraRoll() {
  const label = pending?.label;
  if (loop.paused || label === 'COMPLETE' || label === 'ROOF' || label === 'GAIN') return;
  // Let the hammer strike decay before picking up the dice.
  const delayMs = label === 'UPGRADE' || label === 'FREE' ? hammerDelayMs + 550 : pending ? 210 : 0;
  mix([{ ...cues.DOUBLES[0], delayMs }], undefined, 'turn');
}

function quieter(cue: Cue, gain: number) {
  return cue.map((hit) => ({ ...hit, gain: (hit.gain ?? 1) * gain }));
}

// Only the board recedes on another player's turn. Cards and money coming to me stay close.
function playBoard(cue: Cue, at?: Vector3) {
  if (loop.paused) return;
  const S = G.S;
  const distant = at && S && G.myPlayer >= 0 && S.turnOrder[S.turnIndex] !== G.myPlayer;
  mix(distant ? quieter(cue, 0.56) : cue, panOf(at));
}

export function playDiceShake() {
  if (loop.paused) return;
  // A fast reroll can start while the previous purchase is still being stamped.
  const overlap = pending?.personal || recent('receipt', 170);
  mix([overlap ? { ...shake, gain: 0.37 } : shake], undefined, 'turn');
}

export function playDiceBounce(index: number, at?: Vector3) {
  if (loop.paused || !cooled('bounce', 55)) return;
  playBoard([{ ...bounces[index], rate: 0.98 + Math.random() * 0.04 }], at);
}

export function playTokenLand(at: Vector3, how: 'hop' | 'stop' | 'jump' | 'jail', hopIndex = 0) {
  if (loop.paused) return;
  if (how === 'jail') mix(cues.JAIL, panOf(at));
  else if (how === 'jump') playBoard([pawn], at);
  else if (how === 'stop') playBoard([landing], at);
  else if (cooled('pawn', 68)) playBoard([footfall(hopIndex)], at);
}

export function playTokenLift(at: Vector3, fromTile: number) {
  playBoard([currentMatch().board.tiles[fromTile].kind === 'area-51' ? tractorBeam : whoosh], at);
}

// The typed ledger describes a transfer once, while the cash events animate both balances.
// Settle adjacent entries together so a mortgage, its repayment and passive bonuses don't all ring.
type Transaction = { label: Label; personal: boolean; bonus?: boolean; tile?: number };
let pending: Transaction | null = null;
let settleTimer: ReturnType<typeof setTimeout> | undefined;

function settle() {
  const tx = pending;
  pending = null;
  if (!tx || loop.paused) return;
  if (tx.personal) {
    lastPlayedAt.set('receipt', performance.now());
    mix(cues[tx.label]);
  } else {
    // The bell means money reached this player's balance.
    const cue = tx.label === 'GAIN' || tx.label === 'CHANGE' ? [register[tx.label]] : cues[tx.label];
    mix(quieter(cue, 0.46), panOf(tx.tile));
  }
}

function queueTransaction(tx: Transaction) {
  if (pending?.personal && !tx.personal) return;
  if (pending?.personal === tx.personal) {
    if (!pending.bonus && tx.bonus) return;
    if (pending.label === 'MORT' && tx.label === 'LOSS') tx.label = 'FORCED';
  }
  if (!pending) settleTimer = setTimeout(settle, 55);
  pending = tx;
}

// The purchase notice follows the change of owner. The debit can arrive in an earlier packet.
export function playPurchase(player: number, tile: number) {
  if (loop.paused || !audible()) return;
  const personal = player === G.myPlayer;
  const match = currentMatch(), lot = match.board.tiles[tile];
  const complete = personal && G.S && lot.type === 'city' && hasMonopoly(G.S, lot, match);
  queueTransaction({ label: complete ? 'COMPLETE' : 'BUY', personal, tile });
}

const income = (amount: number) => amount < 500 ? 'CHANGE' : 'GAIN';

export function playTransaction(entry: LogEntry) {
  if (loop.paused || !audible()) return;
  const me = G.myPlayer;
  let tx: Transaction;
  if (entry.k === 'freeUpgrade') {
    tx = { label: 'FREE', personal: entry.player === me, tile: entry.tile };
  } else if (entry.k === 'transfer') {
    if (entry.mode === 'bankrupt') return; // The estate pays this part. Let the gavel mark the liquidation.
    const received = entry.recipient === me;
    tx = { label: received ? income(entry.amount) : 'LOSS', personal: received || entry.payer === me, tile: 'tile' in entry.reason ? entry.reason.tile : undefined };
  } else if (entry.k === 'cash') {
    const reason = entry.reason;
    const personal = entry.player === me;
    let label: Label = entry.delta > 0 ? income(entry.delta) : 'LOSS';
    switch (reason.k) {
      case 'propertyBuy': case 'propertyBuyout': return;
      case 'propertyUpgrade': {
        const { board } = currentMatch();
        label = reason.level === board.maxLevel(board.tiles[reason.tile]) ? 'ROOF' : 'UPGRADE';
        break;
      }
      case 'bonus': case 'depositEarly': label = 'CHANGE'; break;
      case 'mortgage': label = 'MORT'; break;
      case 'redeem': label = 'REDEEM'; break;
      case 'casinoBet': case 'casinoLuckyWin': case 'casinoStakesWin': return; // revealed by the dice on the card
    }
    tx = { label, personal, tile: 'tile' in reason ? reason.tile : undefined, bonus: reason.k === 'bonus' };
  } else return;
  queueTransaction(tx);
}

export function playNewsSpin() { mix(cues.NEWS); }
export function playCasinoBet() { mix(cues.BET, undefined, 'casino'); }
export function playCasinoResult(outcome: 'miss' | 'hit' | 'jackpot') {
  if (outcome === 'miss') playDiceBounce(2);
  else mix(outcome === 'hit' ? cues.HIT : cues.JACKPOT, undefined, 'casino');
}

export function startStrikeFlight() {
  let flight: ReturnType<typeof engine> | undefined;
  const stop = () => { flight?.stop(); flight = undefined; };
  return {
    update(pos: Vector3, ignition: number, sustain: number, dive: number) {
      if (loop.paused || !loop.scale || !audible()) return stop();
      const pan = panOf(pos) ?? 0;
      flight ??= engine(pan);
      flight.update(pan, ignition, sustain, dive);
    },
    stop,
  };
}

export function playStrikeImpact(at: Vector3) {
  if (!loop.paused) mix(cues.IMPACT, panOf(at));
}

export function playBankruptOut(at?: Vector3) {
  if (!loop.paused) mix(cues.OUT, panOf(at));
}

export function playGameOver() { mix(G.myPlayer >= 0 ? cues.WIN : cues.END); }

export function stopActiveSounds() {
  clearTimeout(settleTimer);
  pending = null;
  lastPlayedAt.clear();
  silence();
}

function previewCue(label: string): Cue | null {
  if (!Object.hasOwn(cues, label)) return null;
  const cue: Cue = cues[label as Label];
  // Preview a whole button gesture without waiting for a live room to confirm the purchase.
  if (['BUY', 'UPGRADE', 'FREE', 'ROOF', 'COMPLETE', 'MORT', 'REDEEM'].includes(label)) {
    return [...cues.PRESS, ...cue.map((hit) => ({ ...hit, delayMs: 95 + (hit.delayMs ?? 0) }))];
  }
  return cue;
}

export function auditionSound(label: string) {
  const cue = previewCue(label);
  if (!cue) return;
  unlock();
  mix(cue, undefined, 'preview');
}

export async function renderAuditionPcm(label: string, sampleRate = 44100) {
  const cue = previewCue(label);
  return cue ? render(cue, sampleRate) : null;
}

export function initAudio() {
  const dispose = initMixer(stopActiveSounds);
  return () => {
    stopActiveSounds();
    dispose();
  };
}
