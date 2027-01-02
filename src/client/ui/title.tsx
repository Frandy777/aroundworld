import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { MAX_PLAYERS, PLAYER_DEFS } from '../../shared/catalog';
import { DLCS, MAPS, MATCH_PRESETS, dlcAvailability } from '../../shared/match';
import { BOT_STRATEGIES, CODE_RE, NAME_MAX, ROUNDS_MAX, ROUNDS_MIN, type SeatInfo } from '../../shared/protocol';
import type { Settings } from '../../shared/types';
import { enter, leaveRoom } from '../controller';
import { send } from '../net';
import { money, useLocale, type ConnectionError } from '../i18n';
import { PAL, hex, logo } from '../render/art';
import { fullscreen, session, useCell, useMatch } from '../store';
import { Face, FullBtn, Icon, LangBtn, LangRow, Slider, SoundBtn, VolumeRow } from './bits';
import { Btn, Card, Check, CopyBtn, CopySpectateLink, SpectatorsRow } from './dialogs';
import { openAlert, openRules } from './open';
import { GraphicsSettings } from './video';

const P = PAL;
const RAMPS: [string[], string[]][] = [[[P.w, P.a, P.b, P.c], [P.e, P.O, P.O, P.O]], [[P.y, P.Y, P.g, P.G], [P.H, P.H, P.K, P.K]]];

function Banner({ text, i }: { text: string; i: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let active = true;
    const paint = () => {
      if (!active || !ref.current) return;
      const c = logo(text, ...RAMPS[i], '41px "Jersey 25"');
      c.style.setProperty('--w', String(c.width));
      c.style.setProperty('--h', String(c.height));
      ref.current.replaceChildren(c);
    };
    paint();
    if (!document.fonts.check('41px "Jersey 25"')) {
      void document.fonts.load('41px "Jersey 25"').then(paint).catch(() => {});
    }
    return () => { active = false; };
  }, [text, i]);
  return <span ref={ref} />;
}

function takeInvite() {
  const url = new URL(location.href), code = url.searchParams.get('room'), spectate = url.searchParams.get('spectate');
  if (code === null && spectate === null) return null;
  url.searchParams.delete('room');
  url.searchParams.delete('spectate');
  history.replaceState(history.state, '', url);
  return code && CODE_RE.test(code) ? { code, spectate: spectate === '1' } : null;
}

const NAME_KEY = 'name';

function JoinRoomCard({ invite, initialError, back }: { invite: string; initialError: ConnectionError | null; back(): void }) {
  const { ui: copy, connection } = useLocale();
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? ''), [code, setCode] = useState(invite), [error, setError] = useState(initialError), [busy, setBusy] = useState(false);
  const ok = !busy && CODE_RE.test(code);
  const go = async (spectate = false) => {
    if (!ok) return;
    setBusy(true);
    setError(null);
    if (!spectate) localStorage.setItem(NAME_KEY, name);
    const err = await enter(code, spectate ? '' : name, undefined, spectate);
    setBusy(false);
    if (err) setError(err);
  };
  const enterKey = (e: KeyboardEvent) => { if (e.key === 'Enter') void go(); };
  return (
    <Card title={copy.joinRoom} sub={invite ? copy.joiningRoom(invite) : copy.enterRoomCode} dismiss="back" foot={<>
      <Btn id="back" onClick={back}>{copy.back}</Btn>
      <Btn id="spectate" disabled={!ok} onClick={() => void go(true)}>{copy.spectate}</Btn>
      <Btn id="go" cls="primary" disabled={!ok} onClick={() => void go()}>{copy.join}</Btn>
    </>}>
      <div className="field"><label>{copy.roomNumber}</label>
        <div className="pl-row"><input autoFocus={!invite} inputMode="numeric" maxLength={6} placeholder={copy.roomPlaceholder} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={enterKey} /></div>
      </div>
      <div className="field"><label>{copy.yourName}</label>
        <div className="pl-row"><input autoFocus={!!invite} maxLength={NAME_MAX} placeholder={copy.defaultName} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enterKey} /></div>
      </div>
      <div className={error ? 'note bad' : 'note bad err-empty'} aria-live="polite">{error ? connection[error] : '\u00A0'}</div>
    </Card>
  );
}

const SETTINGS_TABS = ['general', 'audio', 'video'] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number];

function SettingsCard({ back }: { back(): void }) {
  const { ui: copy } = useLocale();
  const [tab, setTab] = useState<SettingsTab>('general');
  // Enter and Space on a focused button are taken by the global primary-button shortcut (keys.ts), so the tabs are also reachable by arrow keys.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (SETTINGS_TABS.indexOf(tab) + step + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    setTab(SETTINGS_TABS[next]);
    (e.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <Card title={copy.settings} cls="settings" dismiss="back" foot={<Btn id="back" cls="primary" onClick={back}>{copy.back}</Btn>}>
      <div className="seg" role="tablist" aria-label={copy.settings} onKeyDown={onKey}>
        {SETTINGS_TABS.map((id) => <button key={id} role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{copy.settingsTabs[id]}</button>)}
      </div>
      <div className="settings-pane" role="tabpanel">
        {tab === 'general' && <LangRow />}
        {tab === 'audio' && <div className="field"><label>{copy.soundVolume}</label><VolumeRow /></div>}
        {tab === 'video' && (
          <>
            <GraphicsSettings />
            {document.fullscreenEnabled && <Check label={copy.fullscreen} on={fullscreen} />}
          </>
        )}
      </div>
    </Card>
  );
}

export function Title() {
  const { ui: copy, connection } = useLocale();
  const { view } = useCell(session);
  const [invite, setInvite] = useState(takeInvite), [dialog, setDialog] = useState<'join' | 'settings' | null>(invite && !invite.spectate ? 'join' : null);
  const [inviteError, setInviteError] = useState<ConnectionError | null>(null);
  const [creating, setCreating] = useState(false);
  const busy = creating || (!!invite?.spectate && !inviteError);
  const createRoom = async () => {
    setCreating(true);
    const err = await enter('', localStorage.getItem(NAME_KEY) ?? '');
    setCreating(false);
    if (err) void openAlert(copy.createRoom, connection[err]);
  };
  const back = () => { setDialog(null); setInvite(null); setInviteError(null); };
  useEffect(() => { if (view !== 'title') back(); }, [view]);
  useEffect(() => {
    if (view !== 'title' || !invite?.spectate) return;
    let active = true;
    void enter(invite.code, '', undefined, true).then((err) => {
      if (!active) return;
      if (err) { setInviteError(err); setDialog('join'); }
      else setInvite(null);
    });
    return () => { active = false; };
  }, [invite, view]);
  return (
    <>
      <section id="title" className="screen">
        <h1 className="logo" aria-label={copy.gameName}><Banner text={copy.logoAround} i={0} /><Banner text={copy.logoWorld} i={1} /></h1>
        {view === 'title' && (
          <nav className="menu">
            <button className="btn primary big" disabled={busy} onClick={() => void createRoom()}>{copy.createRoom}</button>
            <button className="btn big" disabled={busy} onClick={() => setDialog('join')}>{copy.joinRoom}</button>
            <div className="menu-row">
              <button className="btn" onClick={() => void openRules()}>{copy.howToPlay}</button>
              <button className="btn" onClick={() => setDialog('settings')}>{copy.settings}</button>
            </div>
          </nav>
        )}
        <p className="hint">{copy.titleHint}</p>
        <small className="ver">{copy.version}</small>
      </section>
      <div className="corner-tools"><LangBtn /><SoundBtn /><FullBtn /></div>
      {view === 'title' && dialog === 'settings' && <SettingsCard back={back} />}
      {view === 'title' && dialog === 'join' && <JoinRoomCard invite={invite?.code ?? ''} initialError={inviteError} back={back} />}
    </>
  );
}

const NAME_DELAY_MS = 300;

function NameInput({ name }: { name: string }) {
  const [text, setText] = useState(name), focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { if (!focused.current) setText(name); }, [name]); // follow the name the room assigned (it may differ from what was sent), but never while typing
  const put = (v: string) => { clearTimeout(timer.current); timer.current = undefined; localStorage.setItem(NAME_KEY, v); send({ t: 'name', name: v }); };
  return (
    <input maxLength={NAME_MAX} value={text}
      onFocus={() => (focused.current = true)}
      onChange={(e) => { const v = e.target.value; setText(v); clearTimeout(timer.current); timer.current = setTimeout(() => put(v), NAME_DELAY_MS); }}
      onBlur={(e) => { focused.current = false; if (timer.current) put(e.target.value); else setText(name); }} />
  );
}

function Seat({ i, s, me, bots }: { i: number; s?: SeatInfo; me: boolean; bots: boolean }) {
  const { ui: copy, bots: botCopy } = useLocale();
  const def = PLAYER_DEFS[i], toggle = (label: string) => <button className="btn sm" onClick={() => send({ t: 'bot', seat: i })}>{label}</button>;
  const tint = { '--pc': hex(def.color) } as CSSProperties;
  if (!s) return <div className="pl-row seat vacant"><Face color={def.color} /><span className="nm dim">{copy.waitingPlayer}</span>{bots && toggle(copy.addBot)}</div>;
  const strategy = s.botStrategy ?? 'rational';
  const nextStrategy = BOT_STRATEGIES[(BOT_STRATEGIES.indexOf(strategy) + 1) % BOT_STRATEGIES.length];
  const info = botCopy[strategy];
  return (
    <div className="pl-row seat" style={tint}>
      <Face color={def.color} />
      {me
        ? <NameInput name={s.name} />
        : <span className="nm" style={{ color: hex(def.color) }}>{s.name}</span>}
      {me && <span className="badge cyan">{copy.you}</span>}
      {s.host && <span className="badge blue">{copy.host}</span>}
      {!s.online && <span className="badge dim">{copy.offline}</span>}
      {s.bot && (bots
        ? <button className="btn sm bot-strat" title={copy.switchBot(info.hint)} onClick={() => send({ t: 'bot', seat: i, strategy: nextStrategy })}>{info.label}</button>
        : <span className="badge blue" title={info.hint}>{info.label}</span>)}
      {bots && s.bot && toggle(copy.remove)}
    </div>
  );
}

const GAME_MAPS = Object.values(MAPS).sort((a, b) => a.id.localeCompare(b.id));
const ROUNDS_STEP = 5, ROUNDS_DELAY_MS = 300;
const ENDLESS_POSITION = ROUNDS_MAX + ROUNDS_STEP;
const roundsPosition = ({ mode, rounds }: Settings) => mode === 'endless' ? ENDLESS_POSITION : rounds;

// The room is told once the host has stopped changing the value: a drag would otherwise send a `settings` message per pixel, and the room closes a seat that sends them faster than its pace.
// `flushRef` sends a change still waiting at once: START must not outrun it, or the game begins with the old rounds while the host's screen shows the new ones.
function RoundsControl({ rounds, commit, flushRef }: { rounds: number; commit(rounds: number): void; flushRef: { current?: (presetRounds?: number) => void } }) {
  const { ui: copy } = useLocale();
  const [draft, setDraft] = useState(rounds), [typed, setTyped] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined), unsentRounds = useRef<number>(undefined), commitRef = useRef(commit);
  commitRef.current = commit;
  const sendNow = (presetRounds?: number) => {
    clearTimeout(timer.current);
    const next = unsentRounds.current;
    unsentRounds.current = undefined;
    if (presetRounds !== undefined) setDraft(presetRounds);
    else if (next !== undefined) commitRef.current(next);
  };
  flushRef.current = sendNow;
  useEffect(() => { if (unsentRounds.current === undefined) setDraft(rounds); }, [rounds]); // follow the room, but never over a change that is still waiting to be sent
  useEffect(() => () => { clearTimeout(timer.current); flushRef.current = undefined; }, [flushRef]);
  const set = (value: number) => {
    const next = Math.max(ROUNDS_MIN, Math.min(ENDLESS_POSITION, value));
    if (next === draft) return;
    setDraft(next);
    unsentRounds.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(sendNow, ROUNDS_DELAY_MS);
  };
  const endless = draft === ENDLESS_POSITION;
  const finishTyping = () => { if (typed) set(Math.min(ROUNDS_MAX, Number(typed))); setTyped(null); };
  return (
    <div className="pl-row rounds">
      <button className="btn sm" onClick={() => set(draft - ROUNDS_STEP)}><Icon n="minus" /></button>
      <Slider value={draft} min={ROUNDS_MIN} max={ENDLESS_POSITION} valueText={endless ? copy.endless : undefined} step={ROUNDS_STEP} label={copy.roundsLabel} onChange={set} />
      <button className="btn sm" onClick={() => set(draft >= ROUNDS_MAX ? ENDLESS_POSITION : Math.min(ROUNDS_MAX, draft + ROUNDS_STEP))}><Icon n="plus" /></button>
      <input inputMode="numeric" maxLength={String(ROUNDS_MAX).length} aria-label={copy.roundsLabel} value={typed ?? (endless ? copy.endless : String(draft))}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
        onBlur={finishTyping}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </div>
  );
}

export function Lobby() {
  const { settings, balance } = useMatch();
  const { mapId, dlcs, mode, rounds } = settings;
  const { ui: copy } = useLocale();
  const room = useCell(session).room, flushRounds = useRef<(presetRounds?: number) => void>(undefined);
  if (!room) return null;
  const { seats } = room, spectating = room.mySeat < 0, host = !spectating && !!seats.find((s) => s.seat === room.mySeat)?.host;
  const put = (s: Partial<Settings>) => send({ t: 'settings', settings: { ...settings, ...s } });
  const start = () => { flushRounds.current?.(); send({ t: 'start' }); };
  return (
    <Card title={copy.lobby} sub={spectating ? copy.spectatingLobby : undefined} cls="wide lobby" peek={false} foot={<>
      <Btn id="rules" cls="peek" onClick={() => void openRules()}>{copy.howToPlay}</Btn>
      <Btn id="leave" onClick={leaveRoom}>{copy.leave}</Btn>
      {host
        ? <Btn id="go" cls="primary" disabled={seats.length < 2} onClick={start}>{seats.length < 2 ? copy.extraPlayerNeeded : copy.startGame}</Btn>
        : <Btn id="wait" disabled onClick={() => {}}>{copy.waitingHost}</Btn>}
    </>}>
      <div className="grp">{copy.roomNumber}</div>
      <div className="invite">
        <b className="code">{room.code}</b>
        <CopyBtn id="code" text={room.code}>{copy.copyCode}</CopyBtn>
        <CopyBtn id="link" text={`${location.origin}/?room=${room.code}`}>{copy.copyLink}</CopyBtn>
        <CopySpectateLink code={room.code} disabled={!room.allowSpectators} />
      </div>
      <div className="lobby-columns">
        <div className="rows">
          <div className="grp">{copy.lobbyPlayers(seats.length, MAX_PLAYERS)}</div>
          {PLAYER_DEFS.map((_, i) => <Seat key={i} i={i} s={seats.find((s) => s.seat === i)} me={i === room.mySeat} bots={host} />)}
          <SpectatorsRow room={room} host={host} />
        </div>
        <div className="rows">
          <div className="grp">{copy.gameSetup}</div>
          {host && <div className="row opt"><span>{copy.presetsLabel}</span>
            <div className="seg">{MATCH_PRESETS.map(({ id, settings: preset }) => {
              const active = preset.mapId === mapId && preset.mode === mode && (mode === 'endless' || preset.rounds === rounds)
                && preset.dlcs.length === dlcs.length && preset.dlcs.every((id) => dlcs.includes(id));
              return <button key={id} aria-pressed={active} className={active ? 'on' : ''} onClick={() => { flushRounds.current?.(roundsPosition(preset)); put(preset); }}>{copy.presets[id]}</button>;
            })}</div>
          </div>}
          <div className="row opt"><span>{copy.mapLabel}</span>
            {host ? <div className="seg">{GAME_MAPS.map(({ id, requiredDlcs, allowedModes }) => (
              <button key={id} aria-pressed={mapId === id} className={mapId === id ? 'on' : ''}
                onClick={() => put({ mapId: id, dlcs: requiredDlcs ?? [], mode: allowedModes.includes(mode) ? mode : allowedModes[0] })}>{copy.maps[id]}</button>
            ))}</div> : <b>{copy.maps[mapId]}</b>}
          </div>
          <div className="row opt"><span>{copy.roundsLabel}</span>
            {host
              ? <RoundsControl rounds={roundsPosition(settings)} flushRef={flushRounds}
                  commit={(value) => put(value === ENDLESS_POSITION ? { mode: 'endless' } : { mode: 'limited', rounds: value })} />
              : <b>{mode === 'endless' ? copy.endless : copy.roundCount(rounds)}</b>}
          </div>
          <div className="row opt"><span>{copy.dlcsLabel}</span>
            {host ? <div className="seg">{Object.values(DLCS).map(({ id }) => {
              const active = dlcs.includes(id);
              const { required, allowed, reason } = dlcAvailability(mapId, dlcs, id);
              return <button key={id} aria-pressed={active} className={active ? 'on' : ''} disabled={required || !allowed}
                title={required ? copy.dlcReasons.requiredByMap : reason && copy.dlcReasons[reason]}
                onClick={() => put({ dlcs: active ? dlcs.filter((item) => item !== id) : [...dlcs, id] })}>{copy.dlcs[id]}</button>;
            })}</div> : <b>{dlcs.map((id) => copy.dlcs[id]).join(', ') || copy.noDlcs}</b>}
          </div>
          <div className="row opt"><span>{copy.startingCash}</span><b>{money(balance.economy.startCash)}</b></div>
        </div>
      </div>
    </Card>
  );
}
