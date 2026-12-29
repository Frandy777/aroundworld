import { MAX_PLAYERS } from '../shared/catalog';
import { DEFAULT_MATCH, normalizeSettings, resolveMatch } from '../shared/match';
import type { Settings } from '../shared/types';
import { CODE_RE } from '../shared/protocol';
import * as director from './director';
import * as net from './net';
import { catalog, connectionMessage } from './i18n';
import { mountMatch } from './stage';
import { cards, currentMatch, hudLive, session } from './store';
import { openAlert } from './ui/open';

// Where this tab is: the title, a room's lobby, or a game. The room it is in survives a reload (the same seat comes back).
const ROOM_STORAGE_KEY = 'room';
const SPECTATE_STORAGE_KEY = 'spectate';

function forgetRoom() {
  sessionStorage.removeItem(ROOM_STORAGE_KEY);
  sessionStorage.removeItem(SPECTATE_STORAGE_KEY);
}

/** Back to the title's board. */
function toTitle() {
  mountMatch(DEFAULT_MATCH);
  director.exitToDemo();
  session.set({ view: 'title', room: null });
}

/** Create a room (no code) or join one. Resolves null once in, else why not. */
export const enter = (code: string, name: string, dev?: boolean, spectate?: boolean) => net.open(code, name, dev, spectate);

export function leaveRoom() {
  net.leave();
  forgetRoom();
  toTitle();
}

/** Dev: open a fresh dev room, fill `bots` seats and skip the opening order card. */
export async function quickGame(bots = 3, settings?: Partial<Settings>): Promise<string | null> {
  leaveRoom();
  const err = await enter('', '', true);
  if (err) return connectionMessage(err);
  const mySeat = session.get().room?.mySeat ?? 0, cap = Math.max(1, Math.min(MAX_PLAYERS - 1, bots));
  for (let i = 0, n = 0; i < MAX_PLAYERS && n < cap; i++) if (i !== mySeat) { net.send({ t: 'bot', seat: i }); n++; }
  if (settings) net.send({ t: 'settings', settings: normalizeSettings(settings) });
  net.send({ t: 'start' });
  await new Promise<void>((res) => {
    const done = () => { clearTimeout(timer); unCards(); unHud(); res(); };
    const check = () => { queueMicrotask(director.dismissAutoCard); if (hudLive.get()) done(); };
    const unCards = cards.sub(check), unHud = hudLive.sub(check), timer = setTimeout(done, 5000);
    check();
  });
  return null;
}

/** Starts the client's conversation with the server; returns what ends it. */
export function boot() {
  const stopDirector = director.start(leaveRoom);
  net.listen({
    room(r) {
      if (net.devUrl && !r.dev && !r.started && r.mySeat >= 0) return leaveRoom(); // ?dev=1 asked for a dev room, not an old plain lobby from before
      sessionStorage.setItem(ROOM_STORAGE_KEY, r.code);
      if (r.mySeat < 0) sessionStorage.setItem(SPECTATE_STORAGE_KEY, '1');
      else sessionStorage.removeItem(SPECTATE_STORAGE_KEY);
      const { view } = session.get();
      const match = resolveMatch(r.settings);
      const changedBoard = currentMatch().board.key !== match.board.key;
      mountMatch(match);
      if (r.started) return session.set({ view, room: r }); // the game's own messages move the view on
      if (view === 'game' || changedBoard) director.exitToDemo(); // the game is over: everyone back to the lobby
      session.set({ view: 'lobby', room: r });
    },
    game: director.restore,
    ev: director.push,
    end(why) {
      forgetRoom();
      toTitle();
      void openAlert(catalog().ui.disconnected, connectionMessage(why));
    },
  });
  const code = sessionStorage.getItem(ROOM_STORAGE_KEY);
  const query = new URLSearchParams(location.search);
  if (query.get('spectate') === '1' && CODE_RE.test(query.get('room') ?? '')) forgetRoom(); // The new invitation takes precedence over the tab's previous room.
  else if (code) {
    const spectate = sessionStorage.getItem(SPECTATE_STORAGE_KEY) === '1';
    void net.open(code, '', net.devUrl, spectate).then((err) => { if (err) forgetRoom(); });
  }
  return () => { stopDirector(); net.leave(1000); }; // closed as a page is closed, not with WS_CLOSE_LEAVE: the seat (and a game under way) waits for the next boot to take it back
}
