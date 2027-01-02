import { resolveMatch } from '../shared/match';
import { apply, ranking } from '../shared/state';
import type { CasinoView, Ev, GameState, NewsCard, Prompt } from '../shared/types';
import { close, forget, hold, reply, wasClosed } from './asks';
import { playBankruptOut, playExtraRoll, playPurchase, playTokenLand, playTransaction, playTurnMine, stopActiveSounds } from './audio';
import { send } from './net';
import { clearDice, hideDice, hop, jump, placeAt, removeToken, rollDice, setActive, tokens } from './render/actors';
import { currentLayout } from './render/layout';
import { finishTweens, shakeCamera, wait } from './render/scene';
import { enterDemo, enterGame, focusTok, mountMatch, playStrike, selectTile, setOwner, showState } from './stage';
import { G, currentMatch, actionBtn, assetsOpen, autoFocus, bump, bumpAssets, cashEls, clearCards, countdown, floatText, floats, hoveredTileTip, hudLive, lastRoll, paused, selectedTile, session, toast, toasts, triggerCardHit, viewedPlayer, waitingFor, type Button, type Open } from './store';
import { openAsk, openCasino, openNews, openNotice, openOrder, openResults } from './ui/open';
import { signedMoney } from './i18n';

// The director plays server events in order at a steady speed. `G.S` reflects what the screen has played so far, so a payment or a purchase appears with
// its animation. A sync acknowledgement tells the server this client has played through the preceding events, so the next question can open.
const queue: Ev[] = [];
let running = false;
let hopIndex = 0;
let playbackEpoch = 0; // a reset (a snapshot, a new game, leaving) ends whatever was being played
let onLeaveRoom = () => {};

/** Hold on to a promise, but forget what comes after it if the director was reset meanwhile. */
const live = <T>(p: Promise<T>): Promise<T> => { const e = playbackEpoch; return p.then((v) => (e === playbackEpoch ? v : new Promise<T>(() => {}))); };
const pause = (s: number) => live(wait(s));
const isTabHidden = () => document.hidden; // a hidden tab sees nothing: no cards, toasts or numbers, only the state
/** The view goes to the player whose turn it is (mine too), when the preference asks for it. */
const focusTurn = (pi: number) => { if (autoFocus.get()) focusTok(pi); };

let activeAutoCard: Open<void> | null = null;
export const dismissAutoCard = () => activeAutoCard?.close();
/** Is something still being played: events waiting, or one under way (an animation, a card, a question)? */
export const busy = () => running || queue.length > 0;
/** Wait for a card with nothing to decide. A hidden tab throttles the timer that closes it, and nobody sees it there: it comes down as the tab goes hidden. */
const show = (card: Open<void>) => live((activeAutoCard = card).done.then(() => { if (activeAutoCard === card) activeAutoCard = null; }));

let promptClock: { totalMs: number; expiresAt: number } | null = null;
let askedPlayer = -1;
/** Put the clock on the card of whoever is asked. The clock is the server's, not the screen's: the director may be well behind it, so the gauge goes up with what is left. */
function showClock() {
  countdown.set(askedPlayer >= 0 && promptClock ? { player: askedPlayer, totalMs: promptClock.totalMs, expiresAt: promptClock.expiresAt, remainingMs: Math.max(0, promptClock.expiresAt - performance.now()) } : null);
}

let keptRedrawNews: NewsCard | null = null; // the 'news' event that follows this player's Media redraw is the same story: already seen

function sameNews(a: NewsCard, b: NewsCard): boolean {
  if (a.id !== b.id || a.category !== b.category || a.amount !== b.amount) return false;
  const other: Record<string, string | number | boolean | readonly string[]> = { ...b.effect };
  const fields = Object.entries<string | number | boolean | readonly string[]>(a.effect);
  return fields.length === Object.keys(other).length && fields.every(([key, value]) => {
    const match = other[key];
    return Array.isArray(value)
      ? Array.isArray(match) && value.length === match.length && value.every((item, index) => item === match[index])
      : value === match;
  });
}

let openCasinoModal: ReturnType<typeof openCasino> | null = null;
/** Put a view on the casino card (the first one opens it). Settles when the card has closed. */
function showCasino(view: CasinoView, ask: { id: number; mine: boolean } | null) {
  if (openCasinoModal?.view.get().visitId === view.visitId) { openCasinoModal.view.set(view); openCasinoModal.ask.set(ask); return openCasinoModal.card.done; }
  const c = (openCasinoModal = openCasino(view, ask));
  c.card.done.then(() => { if (openCasinoModal === c) openCasinoModal = null; });
  return c.card.done;
}

/** Starts listening to the page; returns what stops it, and ends what is being played. `onLeave` is what leaves the room when a game's results are closed with MAIN MENU. */
export function start(onLeave: () => void) {
  onLeaveRoom = onLeave;
  const off = new AbortController();
  document.addEventListener('visibilitychange', () => document.hidden && activeAutoCard?.close(), { signal: off.signal });
  return () => { off.abort(); reset(); };
}

function reset() {
  playbackEpoch++;
  hopIndex = 0;
  queue.length = 0;
  running = false;
  forget();
  activeAutoCard = null;
  promptClock = null; askedPlayer = -1; showClock();
  paused.set(false);
  keptRedrawNews = null;
  openCasinoModal = null;
  clearCards();
  toasts.set([]); floats.set([]); hoveredTileTip.set(null);
  finishTweens();
  stopActiveSounds();
  clearDice();
  actionBtn.set(null); waitingFor.set(-1); lastRoll.set(null);
}

/** Out of the game, back to the demo board (the title's and the lobby's): what is being played ends, and the screen forgets the game. */
export function exitToDemo() {
  reset();
  G.S = null;
  hudLive.set(false);
  selectedTile.set(-1);
  enterDemo();
}

export function push(evs: Ev[]) {
  for (const ev of evs) {
    if (ev.t === 'close') close(ev.id); // a closed question comes down at once, not when the director gets to it
    else if (ev.t === 'clock') { promptClock = ev.remainingMs ? { totalMs: ev.totalMs ?? ev.remainingMs, expiresAt: performance.now() + ev.remainingMs } : null; showClock(); } // and its clock is counted from the moment it is told: the question it belongs to may be queued behind a long card
    else if (ev.t === 'paused') paused.set(ev.paused); // a dev room's freeze: gauges and card timers stand still (a clock ev on resume re-arms them)
    else queue.push(ev);
  }
  void pump();
}

async function pump() {
  if (running) return;
  running = true;
  const e = playbackEpoch;
  while (queue.length && e === playbackEpoch) {
    try { await play(queue.shift()!); } catch (err) { console.error(err); }
  }
  if (e === playbackEpoch) running = false;
}

/** The screen as a snapshot says the game is now (joining a running game, or coming back to it). */
export function restore(m: { myPlayer: number; state: GameState; openAsk: Ev | null; paused?: boolean }) {
  reset();
  mountMatch(resolveMatch(m.state.settings));
  paused.set(!!m.paused);
  Object.assign(G, { S: m.state, myPlayer: m.myPlayer });
  viewedPlayer.set(m.myPlayer); selectedTile.set(-1); assetsOpen.set(false); hudLive.set(true);
  session.set({ ...session.get(), view: 'game' });
  showState(m.state);
  enterGame();
  focusTurn(m.state.turnOrder[m.state.turnIndex]);
  if (m.openAsk) queue.push(m.openAsk);
  if (m.state.over) queue.push({ t: 'over', rank: ranking(m.state, currentMatch()) });
  bumpAssets();
  void pump();
}

// ---- Floating numbers on a player's card: the token can be anywhere, off screen ----
const activeCardFloats: Record<number, number> = {};
function floatCard(pi: number, text: string, tone: string) {
  const r = cashEls[pi]?.getBoundingClientRect();
  if (!r) return;
  floatText(r.left + r.width / 2, r.bottom + 8 + 32 * (activeCardFloats[pi] ||= 0), text, `${tone} hud`);
  activeCardFloats[pi]++;
  setTimeout(() => activeCardFloats[pi]--, 1500);
}

/** The beat that ends a turn: its player clicks (or presses Space) to go on; for everybody else it is a pause to read the result. */
async function waitTurnEnd(player: number) {
  if (isTabHidden()) return;
  if (player !== G.myPlayer) return pause(1.5);
  const e = playbackEpoch;
  await new Promise<void>((res) => {
    const end = () => { if (e === playbackEpoch && actionBtn.get() === btn) actionBtn.set(null); res(); };
    const btn: Button = { action: 'endTurn', spaceShortcut: true, click: end };
    actionBtn.set(btn);
  });
}

const myPlayerFromRoom = () => { const r = session.get().room; return r?.seats.find((s) => s.seat === r.mySeat)?.playerIndex ?? -1; };

async function play(ev: Ev) {
  if (ev.t === 'start') {
    mountMatch(resolveMatch(ev.state.settings));
    Object.assign(G, { S: ev.state, myPlayer: myPlayerFromRoom() });
    viewedPlayer.set(G.myPlayer); selectedTile.set(-1); assetsOpen.set(false); lastRoll.set(null); hudLive.set(false);
    session.set({ ...session.get(), view: 'game' });
    showState(ev.state);
    enterGame();
    bumpAssets();
    return;
  }
  const S = G.S;
  if (!S) return;
  const cur = S.turnOrder[S.turnIndex];
  switch (ev.t) {
    case 'order':
      if (!isTabHidden()) await show(openOrder(S.players, ev.passes, ev.order));
      apply(S, ev);
      hudLive.set(true);
      bump();
      return;
    case 'turn': {
      if (S.step === 'resolve' && !S.over && !S.players[cur].bankruptRound) await waitTurnEnd(cur); // a turn that was played to its end
      apply(S, ev);
      const player = S.turnOrder[S.turnIndex], p = S.players[player];
      if (player === G.myPlayer && !p.jail && !p.party && !p.stay && !p.bankruptRound) playTurnMine();
      lastRoll.set(null); actionBtn.set(null); waitingFor.set(-1);
      setActive(player);
      focusTurn(player);
      bump();
      await pause(0.6);
      return;
    }
    case 'step':
      if (ev.step === 'move') hopIndex = 0;
      // A walk can end early or run beyond the dice total. Only resolve marks the actual stop.
      if (S.step === 'move' && ev.step === 'resolve' && hopIndex && tokens[cur]) playTokenLand(tokens[cur].g.position, 'stop');
      apply(S, ev); bump(); return;
    case 'log':
      playTransaction(ev.entry);
      apply(S, ev); bump(); return;
    case 'dice': {
      const tok = tokens[cur];
      if (tok) await live(rollDice(currentLayout().pos[tok.tile], [ev.dieA, ev.dieB]));
      lastRoll.set([ev.dieA, ev.dieB]);
      await pause(0.7);
      await live(hideDice());
      return;
    }
    case 'move': {
      const tok = tokens[ev.player];
      if (tok) {
        await live(ev.how === 'hop' ? hop(tok, ev.to) : jump(tok, ev.to));
        if (ev.how === 'hop') playTokenLand(tok.g.position, 'hop', hopIndex++);
        else playTokenLand(tok.g.position, tok.jailed && currentMatch().board.tiles[ev.to].kind === 'jail' ? 'jail' : 'jump');
      }
      apply(S, ev);
      if (ev.how === 'jump' && ev.player === cur) focusTurn(ev.player); // the camera follows a hop by itself; a jump leaves it behind
      bump();
      return;
    }
    case 'militaryStrike': if (!isTabHidden()) await live(playStrike(ev.from, ev.to)); return;
    case 'cash': {
      apply(S, ev);
      if (!isTabHidden()) {
        if (ev.delta <= -500) triggerCardHit(ev.player);
        floatCard(ev.player, signedMoney(ev.delta), ev.delta > 0 ? 'good' : 'bad');
      }
      bumpAssets();
      return;
    }
    case 'own': {
      apply(S, ev);
      setOwner(ev.tile, ev.owned, S);
      bumpAssets();
      return;
    }
    case 'economy': apply(S, ev); bumpAssets(); bump(); return;
    case 'deposit': apply(S, ev); bumpAssets(); return;
    case 'earn': apply(S, ev); bump(); return;
    case 'flag': {
      apply(S, ev);
      const tok = tokens[ev.player];
      if (tok && ev.flag === 'jail') { tok.jailed = ev.active; if (!ev.active) placeAt(tok, tok.tile); } // out of the cage: back to the yard
      if (!isTabHidden() && ev.flag === 'jail' && ev.active) {
        shakeCamera(0.4, 0.18);
        triggerCardHit(ev.player);
      }
      bump();
      return;
    }
    case 'bankrupt': {
      apply(S, ev);
      if (!isTabHidden()) {
        playBankruptOut(tokens[ev.player]?.g.position);
        shakeCamera(0.55, 0.28);
        triggerCardHit(ev.player);
      }
      if (tokens[ev.player]) void removeToken(tokens[ev.player]);
      bumpAssets();
      return;
    }
    case 'toast':
      if (!isTabHidden()) {
        if (ev.toast.k === 'buy' || ev.toast.k === 'buyout') playPurchase(ev.toast.player, ev.toast.tile);
        if (ev.toast.k === 'doubles' && ev.toast.player === G.myPlayer) playExtraRoll();
        toast(ev.toast);
      }
      return;
    case 'selectTile': if (ev.player === G.myPlayer) selectTile(ev.tile); return;
    case 'skip': if (!isTabHidden()) toast({ k: 'skip', player: ev.player, reason: ev.reason }); await pause(1.6); return;
    case 'notice': if (!isTabHidden()) await show(openNotice(ev.notice)); return;
    case 'news': {
      const dupe = !!keptRedrawNews && sameNews(keptRedrawNews, ev.card); // the story `me` kept on the redraw card: already read
      keptRedrawNews = null;
      if (!isTabHidden() && !dupe) await show(openNews(ev.card));
      return;
    }
    case 'casino': if (isTabHidden()) openCasinoModal?.card.close(); else await live(showCasino(ev.view, null)); return;
    case 'sync': if (G.myPlayer >= 0) send({ t: 'sync', id: ev.id }); return;
    case 'ask': return ask(ev.id, ev.player, ev.prompt);
    case 'over': {
      apply(S, ev);
      bump();
      await pause(0.6);
      if ((await live(openResults(ev.rank))) === 'again') send({ t: 'again' }); else onLeaveRoom();
      return;
    }
  }
}

/** A question to `player`: this player gets the card (or the button), the others see who is being waited for. Over when it is answered or closed. */
async function ask(id: number, player: number, prompt: Prompt) {
  const mine = player === G.myPlayer;
  if (wasClosed(id) || (isTabHidden() && !mine)) return;
  const over = new Promise<void>((res) => hold(id, res));
  let card: Open<void> | null = null, btn: Button | null = null;
  if (prompt.k === 'casino') void showCasino(prompt.view, { id, mine });
  else if (prompt.k === 'roll') {
    if (mine) actionBtn.set((btn = {
      action: 'rollDice', spaceShortcut: true,
      click: () => reply(id, true),
      submitAnswer: (v) => reply(id, v),
    }));
  }
  else if (mine) card = openAsk(id, player, prompt, (v) => { if (prompt.k === 'news' && v === false) keptRedrawNews = prompt.card; }); // the others only see who is being waited for
  waitingFor.set(mine ? -1 : player);
  askedPlayer = player; showClock();
  await live(over);
  card?.close();
  if (prompt.k === 'casino' && openCasinoModal?.ask.get()?.id === id) openCasinoModal.ask.set(null);
  if (btn && actionBtn.get() === btn) actionBtn.set(null);
  waitingFor.set(-1);
  askedPlayer = -1; showClock();
}
