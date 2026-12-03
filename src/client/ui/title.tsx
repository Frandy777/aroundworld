import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_PLAYERS, PLAYER_DEFS, START_CASH } from '../../shared/data';
import { BOT_STRATEGIES, CODE_RE, NAME_MAX, ROUNDS_MAX, ROUNDS_MIN, type SeatInfo } from '../../shared/protocol';
import type { Settings } from '../../shared/types';
import { enter, leaveRoom } from '../controller';
import { send } from '../net';
import { money, useLocale, type ConnectionError } from '../i18n';
import { PAL, hex, logo } from '../render/art';
import { session, useCell } from '../store';
import { Face, FullBtn, Icon, LangBtn, LangRow, SoundBtn, VolumeRow } from './bits';
import { Btn, Card } from './dialogs';
import { openRules } from './open';

const P = PAL;
const RAMPS: [string[], string[]][] = [[[P.w, P.a, P.b, P.c], [P.e, P.O, P.O, P.O]], [[P.y, P.Y, P.g, P.G], [P.H, P.H, P.K, P.K]]];

function Banner({ text, i }: { text: string; i: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const c = logo(text, ...RAMPS[i], '41px "Jersey 25"');
    c.style.setProperty('--w', String(c.width));
    c.style.setProperty('--h', String(c.height));
    ref.current!.replaceChildren(c);
  }, [text, i]);
  return <span ref={ref} />;
}

function takeInvite() {
  const url = new URL(location.href), code = url.searchParams.get('room');
  if (code === null) return '';
  url.searchParams.delete('room');
  history.replaceState(history.state, '', url);
  return CODE_RE.test(code) ? code : '';
}

const NAME_KEY = 'name';

function RoomCard({ join, invite, back }: { join: boolean; invite: string; back(): void }) {
  const { ui: copy, connection } = useLocale();
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? ''), [code, setCode] = useState(invite), [error, setError] = useState<ConnectionError | null>(null), [busy, setBusy] = useState(false);
  const ok = !busy && (!join || CODE_RE.test(code));
  const go = async () => {
    if (!ok) return;
    setBusy(true);
    setError(null);
    localStorage.setItem(NAME_KEY, name);
    const err = await enter(join ? code : '', name);
    setBusy(false);
    if (err) setError(err);
  };
  const enterKey = (e: KeyboardEvent) => { if (e.key === 'Enter') void go(); };
  return (
    <Card title={join ? copy.joinRoom : copy.createRoom} sub={join ? (invite ? copy.joiningRoom(invite) : copy.enterRoomCode) : copy.roomCapacity} dismiss="back" foot={<>
      <Btn id="back" onClick={back}>{copy.back}</Btn>
      <Btn id="go" cls="primary" disabled={!ok} onClick={() => void go()}>{join ? copy.join : copy.create}</Btn>
    </>}>
      {join && (
        <div className="field"><label>{copy.roomNumber}</label>
          <div className="pl-row"><input autoFocus={!invite} inputMode="numeric" maxLength={6} placeholder={copy.roomPlaceholder} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={enterKey} /></div>
        </div>
      )}
      <div className="field"><label>{copy.yourName}</label>
        <div className="pl-row"><input autoFocus={!join || !!invite} maxLength={NAME_MAX} placeholder={copy.defaultName} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={enterKey} /></div>
      </div>
      {error && <div className="note bad">{connection[error]}</div>}
    </Card>
  );
}

export function Title() {
  const { ui: copy } = useLocale();
  const { view } = useCell(session);
  const [invite, setInvite] = useState(takeInvite), [dialog, setDialog] = useState<'create' | 'join' | null>(invite ? 'join' : null);
  const back = () => { setDialog(null); setInvite(''); };
  useEffect(() => { if (view !== 'title') back(); }, [view]);
  return (
    <>
      <section id="title" className="screen">
        <h1 className="logo" aria-label={copy.gameName}><Banner text={copy.logoAround} i={0} /><Banner text={copy.logoWorld} i={1} /></h1>
        <p className="tagline">{copy.tagline}</p>
        {view === 'title' && (
          <nav className="menu">
            <button className="btn primary big" onClick={() => setDialog('create')}>{copy.createRoom}</button>
            <button className="btn big" onClick={() => setDialog('join')}>{copy.joinRoom}</button>
            <button className="btn big" onClick={() => void openRules()}>{copy.howToPlay}</button>
          </nav>
        )}
        <p className="hint">{copy.titleHint}</p>
        <small className="ver">{copy.version}</small>
      </section>
      <div className="corner-tools"><LangBtn /><SoundBtn /><FullBtn /></div>
      {view === 'title' && dialog && <RoomCard join={dialog === 'join'} invite={invite} back={back} />}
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
  if (!s) return <div className="pl-row"><Face color={def.color} /><span className="nm dim">{copy.waitingPlayer}</span>{bots && toggle(copy.addBot)}</div>;
  const strategy = s.botStrategy ?? 'rational';
  const nextStrategy = BOT_STRATEGIES[(BOT_STRATEGIES.indexOf(strategy) + 1) % BOT_STRATEGIES.length];
  const info = botCopy[strategy];
  return (
    <div className="pl-row">
      <Face color={def.color} />
      {me
        ? <NameInput name={s.name} />
        : <span className="nm" style={{ color: hex(def.color) }}>{s.name}</span>}
      {me && <span className="badge cyan">{copy.you}</span>}
      {s.host && <span className="badge blue">{copy.host}</span>}
      {!s.online && <span className="badge dim">{copy.offline}</span>}
      {s.bot && (bots
        ? <button className="btn sm" title={copy.switchBot(info.hint)} onClick={() => send({ t: 'bot', seat: i, strategy: nextStrategy })}>{info.label}</button>
        : <span className="badge blue" title={info.hint}>{info.label}</span>)}
      {bots && s.bot && toggle(copy.remove)}
    </div>
  );
}

function CopyBtn({ id, text, children }: { id: string; text: string; children: string }) {
  const { ui: copy } = useLocale();
  const [done, setDone] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copyToClipboard = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), 1500);
  };
  return <Btn id={id} cls="sm" onClick={() => void copyToClipboard()}>{done ? copy.copied : children}</Btn>;
}

const GAME_MODES = ['limited', 'endless'] as const;

export function Lobby() {
  const { ui: copy, modes } = useLocale();
  const room = useCell(session).room;
  if (!room) return null;
  const { seats, settings } = room, host = !!seats.find((s) => s.seat === room.mySeat)?.host;
  const put = (s: Partial<Settings>) => send({ t: 'settings', settings: { ...settings, ...s } });
  const step = (d: number) => put({ rounds: Math.max(ROUNDS_MIN, Math.min(ROUNDS_MAX, settings.rounds + d)) });
  return (
    <Card title={copy.lobby} cls="wide" peek={false} foot={<>
      <Btn id="rules" cls="peek" onClick={() => void openRules()}>{copy.howToPlay}</Btn>
      <Btn id="leave" onClick={leaveRoom}>{copy.leave}</Btn>
      {host
        ? <Btn id="go" cls="primary" disabled={seats.length < 2} onClick={() => send({ t: 'start' })}>{seats.length < 2 ? copy.extraPlayerNeeded : copy.startGame}</Btn>
        : <Btn id="wait" disabled onClick={() => {}}>{copy.waitingHost}</Btn>}
    </>}>
      <div className="field"><label>{copy.roomNumber}</label>
        <div className="invite">
          <b className="code">{room.code}</b>
          <CopyBtn id="code" text={room.code}>{copy.copyCode}</CopyBtn>
          <CopyBtn id="link" text={`${location.origin}/?room=${room.code}`}>{copy.copyLink}</CopyBtn>
        </div>
      </div>
      <div className="field"><label>{copy.lobbyPlayers(seats.length, MAX_PLAYERS)}</label>
        {PLAYER_DEFS.map((_, i) => <Seat key={i} i={i} s={seats.find((s) => s.seat === i)} me={i === room.mySeat} bots={host} />)}
      </div>
      {host ? (
        <>
          <div className="field"><label>{copy.gameMode}</label>
            <div className="seg">{GAME_MODES.map((m) => <button key={m} className={settings.mode === m ? 'on' : ''} onClick={() => put({ mode: m })}>{modes[m]}</button>)}</div>
          </div>
          {settings.mode === 'limited' && (
            <div className="stepper">
              <button className="btn sm" onClick={() => step(-5)}><Icon n="minus" /></button><b>{copy.roundCount(settings.rounds)}</b><button className="btn sm" onClick={() => step(5)}><Icon n="plus" /></button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="row"><span>{copy.gameModeLabel}</span><b>{modes[settings.mode]}</b></div>
          {settings.mode === 'limited' && <div className="row"><span>{copy.roundsLabel}</span><b>{settings.rounds}</b></div>}
        </>
      )}
      <div className="row"><span>{copy.startingCash}</span><b>{money(START_CASH)}</b></div>
      <VolumeRow />
      <LangRow />
    </Card>
  );
}
