import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { depositInterestFor, depositRateFor } from '../../shared/balance';
import { PLAYER_DEFS, PUBLIC_COLORS, type Tile } from '../../shared/catalog';
import { AUTO_CLOSE_MS, type RoomInfo } from '../../shared/protocol';
import { canPick } from '../../shared/state';
import type { CasinoView, NewsCard as News, Notice, OrderPass, Player, Prompt, RankRow } from '../../shared/types';
import { reply } from '../asks';
import { playCasinoBet, playCasinoResult, playDiceBounce, playDiceShake, playGameOver, playNewsSpin, playPress, playUiStep } from '../audio';
import { send } from '../net';
import { INK_LIGHT, hex, inkOn, inkShadowOn, outlineVar } from '../render/art';
import { G, autoFocus, cardsSetAside, fullscreen, paused, session, state, useCell, useMatch, type Cell } from '../store';
import { fixedPercent, money, signedMoney, tileName, useLocale, type RuleSection } from '../i18n';
import { Die, Face, Flag, Icon, LangRow, Named, Pips, RichParts, TileSubtitle, VolumeRow } from './bits';
import { TileBody } from './tile';
import { GraphicsSettings } from './video';

const d6 = () => 1 + Math.floor(Math.random() * 6);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function Card({ title, sub = '', tone = 0x333b66, ink = INK_LIGHT, cls = '', dismiss, peek = !dismiss, foot, auto, children }: {
  title: ReactNode; sub?: ReactNode; tone?: number; ink?: string; cls?: string; dismiss?: string; peek?: boolean; foot?: ReactNode; auto?: ReturnType<typeof useAuto>; children?: ReactNode;
}) {
  const { ui: copy } = useLocale();
  return (
    <div className="modal" data-dismiss={dismiss}>
      <div className={`card box ${cls}`} onPointerEnter={auto?.hold} onPointerLeave={auto?.free}>
        <div className="hd" style={{ '--tone': hex(tone), color: ink, '--hd-sh': inkShadowOn(ink) } as CSSProperties}><span>{title}</span><small>{sub}</small></div>
        <div className="bd">{children}</div>
        <div className="ft">{peek && <Btn id="peek" cls="peek" onClick={() => { auto?.free(); cardsSetAside.set(true); }}>{copy.viewBoard}</Btn>}{foot}</div>
        {auto && <div className="bar fuse"><i style={{ transform: `scaleX(${auto.left / 100})` }} /></div>}
      </div>
    </div>
  );
}
export const Btn = ({ id, cls = '', disabled, press, onClick, children }: { id: string; cls?: string; disabled?: boolean; press?: boolean; onClick(): void; children: ReactNode }) => (
  <button className={`btn ${cls}`} data-id={id} disabled={disabled} onClick={press ? () => { playPress(); onClick(); } : onClick}>{children}</button>
);
export function CopyBtn({ id, text, disabled, children }: { id: string; text: string; disabled?: boolean; children: string }) {
  const { ui: copy } = useLocale();
  const [done, setDone] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copyToClipboard = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), 1500);
  };
  return (
    <Btn id={id} cls="sm copy-btn" disabled={disabled} onClick={() => void copyToClipboard()}>
      <span aria-hidden={done} className={done ? 'off' : undefined}>{children}</span>
      <span aria-hidden={!done} className={done ? undefined : 'off'}>{copy.copied}</span>
    </Btn>
  );
}
export function CopySpectateLink({ code, disabled }: { code: string; disabled?: boolean }) {
  const { ui: copy } = useLocale();
  return <CopyBtn id="spectate-link" text={`${location.origin}/?room=${code}&spectate=1`} disabled={disabled}>{copy.copySpectateLink}</CopyBtn>;
}
export function SpectatorsRow({ room, host }: { room: RoomInfo; host: boolean }) {
  const { ui: copy } = useLocale(), { allowSpectators, spectatorCount } = room;
  return (
    <div className="row opt">
      <span>{copy.spectators}{spectatorCount > 0 && <small className="badge dim">{copy.spectatorCount(spectatorCount)}</small>}</span>
      {host
        ? <div className="seg" role="group" aria-label={copy.spectators}>
          <button className={allowSpectators ? 'on' : ''} aria-pressed={allowSpectators} onClick={() => send({ t: 'allowSpectators', allow: true })}>{copy.allow}</button>
          <button className={allowSpectators ? '' : 'on'} aria-pressed={!allowSpectators} onClick={() => send({ t: 'allowSpectators', allow: false })}>{copy.spectatorsOff}</button>
        </div>
        : <b>{allowSpectators ? copy.allow : copy.spectatorsOff}</b>}
    </div>
  );
}
export function Check({ label, on }: { label: string; on: Cell<boolean> }) {
  const v = useCell(on);
  return <button aria-pressed={v} className={`item ${v ? 'sel' : ''}`} onClick={() => { playUiStep(!v); on.set(!v); }}><span className="check" /><span className="grow">{label}</span></button>;
}
const TICKS = 20;
function useAuto(ms: number, fn: () => void) {
  const f = useRef(fn);
  f.current = fn;
  const [ticks, setTicks] = useState(TICKS);
  const held = useRef(false);
  useEffect(() => {
    setTicks(TICKS);
    if (!ms) return;
    let last = performance.now(), gone = 0;
    const t = setInterval(() => {
      const now = performance.now(), dt = now - last;
      last = now;
      if (held.current || cardsSetAside.get() || paused.get() || document.hidden) return;
      gone += dt / ms;
      setTicks(Math.max(0, Math.ceil((1 - gone) * TICKS)));
    }, 50);
    const wake = () => { last = performance.now(); };
    document.addEventListener('visibilitychange', wake);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', wake); };
  }, [ms]);
  useEffect(() => { if (!ticks) f.current(); }, [ticks]);
  return ms ? { left: (ticks * 100) / TICKS, hold: () => (held.current = true), free: () => (held.current = false) } : undefined;
}

const HOLD_FIRST_REPEAT_MS = 400, HOLD_FASTEST_REPEAT_MS = 30;
// Press-and-hold auto-repeat for stepper buttons: the first step fires on pointerdown, so the click
// that follows it is ignored — a keyboard click (detail 0) still steps.
function useHold(step: (autoRepeat: boolean) => void, disabled = false) {
  const stepRef = useRef(step), timer = useRef<ReturnType<typeof setTimeout>>(undefined), gapMs = useRef(0);
  stepRef.current = step;
  const stop = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  useEffect(() => stop, []);
  const repeat = () => { stepRef.current(true); timer.current = setTimeout(repeat, gapMs.current = Math.max(HOLD_FASTEST_REPEAT_MS, gapMs.current * 0.8)); };
  return {
    disabled,
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => { if (!e.button && !disabled) { stop(); stepRef.current(false); timer.current = setTimeout(repeat, gapMs.current = HOLD_FIRST_REPEAT_MS); } },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClick: (e: MouseEvent<HTMLButtonElement>) => { if (!e.detail && !disabled) stepRef.current(false); },
  };
}

export function RulesCard({ close }: { close(v: string): void }) {
  const { ui: copy, rules } = useLocale();
  const [section, setSection] = useState<RuleSection>('goal');
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [section]);
  return (
    <Card title={copy.howToPlay} sub={copy.rulesSubtitle} cls="wide rules" dismiss="ok" foot={<Btn id="ok" cls="primary" onClick={() => close('ok')}>{copy.gotIt}</Btn>}>
      <nav className="seg">{(Object.keys(rules) as RuleSection[]).map((key) => <button key={key} className={key === section ? 'on' : ''} onClick={() => setSection(key)}>{rules[key].label}</button>)}</nav>
      <div className="rules-body" ref={bodyRef}>{rules[section].blocks.map((block, index) => {
        switch (block.k) {
          case 'heading': return <h4 key={index}>{block.text}</h4>;
          case 'paragraph': return <p key={index}><RichParts parts={block.parts} /></p>;
          case 'list': return <ul key={index}>{block.items.map((parts, item) => <li key={item}><RichParts parts={parts} /></li>)}</ul>;
        }
      })}</div>
    </Card>
  );
}

export function NoticeCard({ n, close }: { n: Notice; close(): void }) {
  const auto = useAuto(AUTO_CLOSE_MS, close);
  const view = useLocale().notice(n);
  return (
    <Card title={view.title} sub={<RichParts parts={view.sub} />} tone={view.tone} auto={auto} foot={<Btn id="ok" cls="primary danger" onClick={close}>{view.label}</Btn>}>
      <div style={{ display: 'flex', justifyContent: 'center' }}><Face color={(G.S?.players[n.player] ?? PLAYER_DEFS[n.player]).color} /></div>
      <div className="note"><RichParts parts={view.body} /></div>
    </Card>
  );
}

export function NewsCard({ c, close, redraw }: { c: News; close(): void; redraw?: (again: boolean) => void }) {
  const { ui: copy, news, newsCategories, newsText } = useLocale();
  const luck = c.deck === 'luck';
  useEffect(() => { playNewsSpin(); }, []);
  const auto = useAuto(redraw ? 0 : AUTO_CLOSE_MS, close);
  const foot = redraw
    ? <><Btn id="again" onClick={() => redraw(true)}>{copy.drawAgain}</Btn><Btn id="keep" cls="primary" onClick={() => redraw(false)}>{copy.keep}</Btn></>
    : <Btn id="ok" cls="primary" onClick={close}>{copy.gotIt}</Btn>;
  return (
    <Card title={luck ? copy.luck : copy.news} tone={luck ? PUBLIC_COLORS.luck : 0xf1e8cf} ink="#1a1c2c" cls={luck ? 'news luck' : 'news'} auto={auto} foot={foot}>
      <span className="pill" style={{ alignSelf: 'flex-start' }}>{newsCategories[c.category]}</span>
      <h3>{news[c.id].title}</h3>
      <p>{newsText(c)}</p>
      {!!c.amount && <div className={`amt ${c.amount > 0 ? 'good' : 'bad'}`}>{signedMoney(c.amount)}</div>}
      {redraw && <div className="note">{copy.newsRedraw}</div>}
    </Card>
  );
}

type Of<K extends Prompt['k']> = Extract<Prompt, { k: K }>;

export function DeedCard({ id, p }: { id: number; p: Of<'deed'> }) {
  const { ui: copy } = useLocale();
  const t = useMatch().board.tiles[p.tile];
  return (
    <Card title={<Named tile={t.id} z={2} />} sub={<TileSubtitle tile={t} />} tone={t.color} ink={inkOn(t.color)} foot={<>
      <Btn id="skip" onClick={() => reply(id, false)}>{copy.skip}</Btn>
      <Btn id={p.mode} press cls="primary spend" onClick={() => reply(id, true)}>{copy.priceAction(p.mode, p.price)}</Btn>
    </>}>
      {p.mode === 'buyout' && <div className="note">{copy.buyoutNote()}</div>}
      <TileBody t={t} bare={p.mode === 'buy'} />
    </Card>
  );
}

export function PickCard({ id, player, p }: { id: number; player: number; p: Of<'pick'> }) {
  const locale = useLocale(), { ui: copy } = locale, view = locale.pick(player, p);
  const { tiles, maxLevel } = useMatch().board;
  const S = G.S, r = p.rule;
  const [sel, setSel] = useState<number[]>([]);
  const sum = sel.reduce((s, i) => s + (p.items.find((x) => x.index === i)?.amount ?? 0), 0);
  const ok = canPick(r, sel.length, sum);
  const singlePick = r.k === 'one' || (r.k === 'upTo' && r.max === 1);
  const toggle = (i: number) => {
    const selected = sel.includes(i);
    if (!selected && r.k === 'upTo' && sel.length >= r.max && !singlePick) return;
    playUiStep(!selected);
    setSel(selected ? sel.filter((x) => x !== i) : singlePick ? [i] : [...sel, i]);
  };
  const priced = p.items.some((x) => x.amount !== undefined);
  const short = r.k === 'raise' ? r.need - r.cash - sum : 0;
  const tally = r.k === 'raise' ? (
    <div className="rows">
      <div className="row"><span>{copy.selectedRaises}</span><b className={sum ? 'good' : ''}>+{money(sum)}</b></div>
      <div className="row sum"><span>{short > 0 ? copy.stillToPay : copy.covered}</span><b className={short > 0 ? 'bad' : 'good'}>{short > 0 ? money(short) : `+${money(-short)}`}</b></div>
    </div>
  ) : r.k === 'redeem' ? (
    <div className="rows">
      <div className="row"><span>{copy.cost}</span><b>{money(sum)}</b></div>
      <div className="row sum"><span>{copy.cashLeft}</span><b className={sum > r.cash ? 'bad' : ''}>{money(r.cash - sum)}</b></div>
    </div>
  ) : priced ? (
    <div className="row sum"><span>{view.summary}</span><b>{money(sum)}</b></div>
  ) : null;
  return (
    <Card title={view.title} sub={<RichParts parts={view.sub} />} tone={view.tone} foot={<>
      {p.optional && <Btn id="skip" onClick={() => reply(id, null)}>{view.skip}</Btn>}
      <Btn id="ok" press={priced} cls="primary" disabled={!ok} onClick={() => reply(id, sel)}>{view.label}</Btn>
    </>}>
      <div className="note">{view.hint}</div>
      <div className="list">{p.items.map((x) => {
        const t: Tile | null = p.of === 'tile' ? tiles[x.index] : null, who = p.of === 'player' ? S?.players[x.index] ?? PLAYER_DEFS[x.index] : null;
        return (
          <div className={`item ${sel.includes(x.index) ? 'sel' : ''}`} key={x.index} onClick={() => toggle(x.index)}>
            <span className={`check${singlePick ? ' radio' : ''}`} />
            {t && <><span className="sw" style={{ background: hex(t.color), ...outlineVar(t.color) }} /><Flag tile={t.id} /><span className="grow">{tileName(t.id, locale)}</span></>}
            {who && <><Face color={who.color} /><span className="grow">{who.name}</span></>}
            {x.level !== undefined && p.context.reason !== 'shoddyConstruction' && <Pips n={x.level} max={maxLevel(tiles[x.index])} />}
            {x.owned ? <><RichParts parts={[{ k: 'player', player: x.owned.owner }]} /><Pips n={x.owned.level} max={maxLevel(tiles[x.index])} /></> : <b>{x.amount !== undefined ? money(x.amount) : x.tile !== undefined ? tileName(x.tile, locale) : x.level === undefined ? undefined : locale.level(x.level)}</b>}
          </div>
        );
      })}</div>
      {tally}
    </Card>
  );
}

export function ConfirmCard({ id, player, p }: { id: number; player: number; p: Of<'confirm'> }) {
  const view = useLocale().confirm(player, p);
  return (
    <Card title={view.title} sub={<RichParts parts={view.sub} />} tone={view.tone} foot={<>
      <Btn id="no" onClick={() => reply(id, false)}>{view.no}</Btn>
      <Btn id="yes" cls="primary" onClick={() => reply(id, true)}>{view.yes}</Btn>
    </>}><div className="note"><RichParts parts={view.body} /></div></Card>
  );
}

function stepButton(value: number, next: number, setValue: (value: number) => void) {
  return {
    onClick: () => {
      if (value === next) return;
      playUiStep(next > value);
      setValue(next);
    },
  };
}

export function DepositCard({ id, p }: { id: number; p: Of<'deposit'> }) {
  const { ui: copy } = useLocale();
  const { balance } = useMatch(), { step, minRounds, maxRounds } = balance.deposit;
  const [principal, setPrincipal] = useState(Math.min(5 * step, p.maxPrincipal));
  const [termRounds, setTermRounds] = useState(Math.floor((minRounds + maxRounds) / 2));
  const interest = depositInterestFor(balance, principal, termRounds);
  return (
    <Card title={copy.fixedDeposit} sub={copy.depositSubtitle(p.step)} tone={PUBLIC_COLORS.bank} foot={<>
      <Btn id="leave" onClick={() => reply(id, null)}>{copy.leave}</Btn>
      <Btn id="dep" press cls="primary" onClick={() => reply(id, { principal, termRounds })}>{copy.depositAction(principal)}</Btn>
    </>}>
      <div className="note">{copy.depositNote()}</div>
      <div className="stepper dep">
        <button className="btn sm" {...stepButton(principal, Math.max(step, principal - step), setPrincipal)}><Icon n="minus" /></button>
        <b>{money(principal)}</b>
        <button className="btn sm" {...stepButton(principal, Math.min(p.maxPrincipal, principal + step), setPrincipal)}><Icon n="plus" /></button>
        <button className="btn sm max" {...stepButton(principal, p.maxPrincipal, setPrincipal)}>{copy.max}</button>
      </div>
      <div className="stepper dep">
        <button className="btn sm" {...stepButton(termRounds, Math.max(minRounds, termRounds - 1), setTermRounds)}><Icon n="minus" /></button>
        <b>{copy.roundCount(termRounds)}</b>
        <button className="btn sm" {...stepButton(termRounds, Math.min(maxRounds, termRounds + 1), setTermRounds)}><Icon n="plus" /></button>
      </div>
      <div className="rows">
        <div className="row"><span>{copy.ratePerRound}</span><b>{fixedPercent(depositRateFor(balance, termRounds), 1)}</b></div>
        <div className="row"><span>{copy.interestAtMaturity}</span><b className="good">+{money(interest)}</b></div>
        <div className="row sum"><span>{copy.depositPayout(termRounds)}</span><b>{money(principal + interest)}</b></div>
      </div>
    </Card>
  );
}

export function OrderCard({ players, passes, order, close }: { players: Player[]; passes: OrderPass[]; order: number[]; close(): void }) {
  const { ui: copy } = useLocale();
  const [rolls, setRolls] = useState<[number, number][]>(players.map(() => [0, 0]));
  const [tie, setTie] = useState<number[]>([]);
  const [rank, setRank] = useState<Record<number, number>>({});
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let dead = false;
    const put = (i: number, r: [number, number]) => setRolls((all) => all.map((x, k) => (k === i ? r : x)));
    (async () => {
      await sleep(500);
      for (const [k, pass] of passes.entries()) {
        if (k) { setTie(pass.group); await sleep(1000); }
        for (const [n, i] of pass.group.entries()) {
          if (dead) return;
          setTie([]);
          playDiceShake();
          for (let s = 0; s < 7; s++) {
            put(i, s < 6 ? [d6(), d6()] : pass.rolls[n]);
            if (s === 6) playDiceBounce(1);
            await sleep(70); if (dead) return;
          }
          await sleep(250);
        }
      }
      setRank(Object.fromEntries(order.map((p, k) => [p, k])));
      setReady(true);
    })();
    return () => { dead = true; };
  }, []);
  const auto = useAuto(ready ? AUTO_CLOSE_MS : 0, close);
  return (
    <Card title={copy.orderTitle} sub={copy.orderSubtitle} peek={false} auto={auto} foot={<Btn id="go" cls="primary" disabled={!ready} onClick={close}>{copy.letsGo}</Btn>}>
      <div className="list" id="ord">{players.map((p, i) => (
        <div className={`order-row ${tie.includes(i) ? 'tie' : ''}`} key={i}>
          <Face color={p.color} /><span className="nm" style={{ color: hex(p.color) }}>{p.name}</span>
          <Die v={rolls[i][0]} /><Die v={rolls[i][1]} /><b>{rolls[i][0] + rolls[i][1] || ''}</b>
          <span className="order-rank">{rank[i] !== undefined && <span className={`pill${rank[i] === 0 ? ' cyan' : ''}`}>{copy.ordinals[rank[i]]}</span>}</span>
        </div>
      ))}</div>
    </Card>
  );
}

const MEDALS = [0xffd23f, 0xc9d3f5, 0xcd7f32];
export function ResultsCard({ rank, close }: { rank: RankRow[]; close(v: 'menu' | 'again'): void }) {
  const { ui: copy } = useLocale();
  const S = state(), rows = rank.map((r) => ({ ...S.players[r.player], netWorth: r.netWorth }));
  const pod = [1, 0, 2].filter((k) => rows[k]).map((k) => ({ r: rows[k], k }));
  const myRank = rank.findIndex((r) => r.player === G.myPlayer), mine = rows[myRank];
  useEffect(() => { playGameOver(); }, []);
  const sub = !mine ? copy.resultPlayers(rows.length) : mine.bankruptRound ? copy.resultOut(mine.bankruptRound) : copy.resultRank(myRank, rows.length);
  return (
    <Card title={myRank === 0 ? copy.youWin : copy.gameOver} sub={sub} cls="wide" tone={0xb8860b} foot={<>
      <Btn id="menu" onClick={() => close('menu')}>{copy.mainMenu}</Btn>
      {G.myPlayer >= 0 && <Btn id="again" cls="primary" onClick={() => close('again')}>{copy.playAgain}</Btn>}
    </>}>
      <div className="podium">{pod.map(({ r, k }) => (
        <div className="pod" key={k}>
          {k === 0 && <span className="gold"><Icon n="crown" z={2} /></span>}
          <Face color={r.color} /><b style={{ color: hex(r.color) }}>{r.name}</b>
          <div className="blk" style={{ '--c': hex(MEDALS[k]), ...outlineVar(MEDALS[k]), height: [130, 96, 70][k] } as CSSProperties}>{k + 1}</div>
        </div>
      ))}</div>
      <div className="list">{rows.map((r, k) => (
        <div className={`item${k === myRank ? ' sel' : ''}`} style={{ cursor: 'default' }} key={k}>
          <b>#{k + 1}</b><Face color={r.color} /><span className="grow">{r.name}{k === myRank && <span className="badge cyan">{copy.you}</span>}</span>
          {r.bankruptRound ? <span className="pill red">{copy.bankruptRound(r.bankruptRound)}</span> : <b className={k === 0 ? 'gold' : undefined}>{money(r.netWorth)}</b>}
        </div>
      ))}</div>
    </Card>
  );
}

interface CasinoControls { view: Cell<CasinoView>; ask: Cell<{ id: number; mine: boolean } | null> }

export function CasinoCard({ ctl, close }: { ctl: CasinoControls; close(): void }) {
  const { ui: copy } = useLocale();
  const v = useCell(ctl.view), ask = useCell(ctl.ask), lucky = v.variant === 'lucky';
  const { minBet, betStep } = useMatch().balance.casino;
  const minimumBet = minBet[v.variant];
  const [bet, setBet] = useState(v.bet);
  useEffect(() => setBet(v.bet), [v.bet]);
  const [num, setNum] = useState(d6);
  const [shown, setShown] = useState(0);
  const [rolling, setRolling] = useState(false);
  const [dice, setDice] = useState<[number, number]>([0, 0]);
  const [sent, setSent] = useState(false);
  const next = v.rolls[shown];
  const nextRef = useRef(next);
  nextRef.current = next;
  const viewRef = useRef(v);
  viewRef.current = v;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const mine = !!ask?.mine && !sent;

  useEffect(() => setSent(false), [ask?.id]);
  useEffect(() => {
    if (rolling || !next) return;
    const t = setTimeout(() => setRolling(true), 0);
    return () => clearTimeout(t);
  }, [rolling, next]);
  useEffect(() => {
    if (!rolling) return;
    playCasinoBet();
    let n = 0;
    const t = setInterval(() => {
      const r = nextRef.current;
      if (++n >= 8 && r) {
        clearInterval(t);
        setDice([r[0], r[1]]);
        setShown((s) => s + 1);
        setRolling(false);
        const cur = viewRef.current, isLast = shownRef.current + 1 === cur.rolls.length && cur.stage === 'end';
        if (isLast && cur.jailed) playDiceBounce(2);
        else if (cur.variant === 'lucky') {
          const h = (r[0] === r[4] ? 1 : 0) + (r[1] === r[4] ? 1 : 0);
          playCasinoResult(h === 2 ? 'jackpot' : h === 1 ? 'hit' : 'miss');
        } else {
          playCasinoResult(r[0] + r[1] === 12 ? 'jackpot' : r[2] > r[3] ? 'hit' : 'miss');
        }
      } else {
        setDice([d6(), d6()]);
        if (n === 4) playDiceShake();
      }
    }, 70);
    return () => clearInterval(t);
  }, [rolling]);

  const done = !rolling && shown === v.rolls.length;
  const last = shown ? v.rolls[shown - 1] : null, won = v.rolls.slice(0, shown).reduce((s, r) => s + r[2], 0), stake = v.stage === 'bet' || v.stage === 'again' ? bet : v.bet;
  const hits = last ? (last[0] === last[4] ? 1 : 0) + (last[1] === last[4] ? 1 : 0) : 0;
  const rollNet = last ? last[2] - last[3] : 0;
  const betting = (v.stage === 'bet' && !shown) || (v.stage === 'again' && done);
  const canBet = betting && mine && !rolling;
  const finished = done && v.stage === 'end', me = state().turnOrder[state().turnIndex] === G.myPlayer;
  const minus = useHold((autoRepeat) => { if (bet <= minimumBet) return; setBet((b) => Math.max(minimumBet, b - betStep)); playUiStep(false, autoRepeat); }, !canBet || bet <= minimumBet);
  const plus = useHold((autoRepeat) => { if (bet >= v.maxBet) return; setBet((b) => Math.min(v.maxBet, b + betStep)); playUiStep(true, autoRepeat); }, !canBet || bet >= v.maxBet);
  const auto = useAuto(finished ? AUTO_CLOSE_MS : 0, close);
  useEffect(() => { if (done && v.stage === 'cash') close(); }, [done, v.stage]);

  const go = () => { setSent(true); setRolling(true); reply(ask!.id, { act: 'roll', bet: betting ? bet : v.bet, pickedNumber: num }); };
  const cash = () => { setSent(true); reply(ask!.id, { act: 'cash' }); };
  const staked = v.rolls.slice(0, shown).reduce((s, r) => s + r[3], 0);
  const tally = [['bets', -staked], ['won', won], ['net', won - staked]] as const;
  const foot = finished
    ? <Btn id="done" cls={`primary ${v.jailed ? 'danger' : ''}`} onClick={close}>{me ? (v.jailed ? copy.goToJail : copy.collect) : copy.ok}</Btn>
    : me ? (
      shown > 0
        ? <><Btn id="roll" cls="primary" disabled={!canBet} onClick={go}>{copy.casinoRollAgain(bet)}</Btn><Btn id="cash" cls="gold" disabled={!canBet} onClick={cash}>{copy.cashOut}</Btn></>
        : <Btn id="roll" cls="primary" disabled={!canBet} onClick={go}>{copy.casinoRoll(bet)}</Btn>
    ) : null;

  return (
    <Card title={lucky ? copy.luckyCasino : copy.stakesCasino} sub={lucky ? copy.luckySubtitle : copy.stakesSubtitle} cls="casino" peek={false} auto={auto} foot={foot}>
      <div className="note">
        {copy.casinoNote(v.variant, stake)}
      </div>
      {lucky && me && (
        <div className="seg">{[1, 2, 3, 4, 5, 6].map((n) => <button key={n} className={n === num ? 'on' : ''} disabled={!canBet} onClick={() => setNum(n)}>{n}</button>)}</div>
      )}
      {me && (
        <div className="stepper">
          <button className="btn sm" {...minus}><Icon n="minus" /></button>
          <b>{copy.casinoBet(bet)}</b>
          <button className="btn sm" {...plus}><Icon n="plus" /></button>
          <button className="btn sm" disabled={!canBet || bet >= v.maxBet} {...stepButton(bet, v.maxBet, setBet)}>{copy.allIn}</button>
        </div>
      )}
      <div className="dice-row"><Die v={dice[0]} cls={rolling ? 'roll' : ''} n={32} /><Die v={dice[1]} cls={rolling ? 'roll' : ''} n={32} /></div>
      <div className="big-msg">
        {!last ? (lucky ? copy.pickNumber : copy.feelingLucky)
          : lucky ? (finished && v.jailed ? <span className="bad">{copy.jackpotJail}</span>
            : hits === 2 ? <span className="good">{copy.jackpot(last[4]!, last[2])}</span>
            : hits === 1 ? <RichParts parts={copy.casinoHit(last[4]!, last[2])} MoneyTag="span" />
            : <span className="bad">{copy.casinoMiss(last[4]!)}</span>)
          : finished && v.jailed ? <span className="bad">{copy.repeatPairJail}</span>
          : <RichParts parts={copy.casinoTotal(last[0] + last[1], rollNet)} MoneyTag="span" />}
      </div>
      <div className="rows">{tally.map(([k, n]) => <div className={`row${k === 'net' ? ' sum' : ''}`} key={k}><span>{copy.casinoTally[k]}</span><b className={n > 0 ? 'good' : n < 0 ? 'bad' : ''}>{signedMoney(n)}</b></div>)}</div>
    </Card>
  );
}

type MenuAction = 'quit' | 'bankrupt';

export function AlertCard(props: { title: string; text: string; close(): void } | { action: MenuAction; close(yes: boolean): void }) {
  const { ui: copy } = useLocale();
  if ('action' in props) {
    const { action, close } = props;
    return (
      <Card title={action === 'quit' ? copy.quitTitle : copy.bankruptTitle} tone={0xb13e53} dismiss="no" foot={<>
        <Btn id="no" cls="primary" onClick={() => close(false)}>{copy.cancel}</Btn>
        <Btn id="yes" cls="danger" onClick={() => close(true)}>{action === 'quit' ? copy.quit : copy.bankrupt}</Btn>
      </>}><div className="note">{action === 'quit' ? copy.quitNote : copy.bankruptNote}</div></Card>
    );
  }
  return (
    <Card title={props.title} tone={0xb13e53} dismiss="ok" foot={<Btn id="ok" cls="primary" onClick={props.close}>{copy.ok}</Btn>}>
      <div className="note">{props.text}</div>
    </Card>
  );
}

function RoomPanel({ room }: { room: RoomInfo }) {
  const { ui: copy } = useLocale();
  const { mapId, mode, rounds, dlcs } = useMatch().settings;
  const host = room.seats.some((s) => s.seat === room.mySeat && s.host);
  return (
    <>
      <div className="grp">{copy.roomNumber}</div>
      <div className="invite">
        <b className="code">{room.code}</b>
        <CopyBtn id="code" text={room.code} disabled={!room.allowSpectators}>{copy.copyCode}</CopyBtn>
        <CopySpectateLink code={room.code} disabled={!room.allowSpectators} />
      </div>
      <SpectatorsRow room={room} host={host} />
      <div className="grp">{copy.gameSetup}</div>
      <div className="rows">
        <div className="row opt"><span>{copy.mapLabel}</span><b>{copy.maps[mapId]}</b></div>
        <div className="row opt"><span>{copy.roundsLabel}</span><b>{mode === 'endless' ? copy.endless : copy.roundCount(rounds)}</b></div>
        <div className="row opt"><span>{copy.dlcsLabel}</span><b>{dlcs.map((id) => copy.dlcs[id]).join(', ') || copy.noDlcs}</b></div>
      </div>
    </>
  );
}

type MenuTab = 'general' | 'video' | 'room';

export function MenuCard({ quit, bankrupt, close, confirm }: {
  quit(): void; bankrupt?(): void; close(): void; confirm(action: MenuAction): Promise<boolean>;
}) {
  const { ui: copy } = useLocale();
  const room = useCell(session).room;
  const [tab, setTab] = useState<MenuTab>('general');
  const tabs: [MenuTab, string, string][] = [
    ['general', 'menu', copy.generalSettings],
    ['video', 'pixel', copy.videoSettings],
  ];
  if (room) tabs.push(['room', 'globe', copy.roomSettings]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (tabs.findIndex(([id]) => id === tab) + step + tabs.length) % tabs.length;
    setTab(tabs[next][0]);
    (e.currentTarget.children[next] as HTMLElement).focus();
  };
  const leave = async (action: MenuAction) => {
    if (bankrupt && !await confirm(action)) return;
    close();
    if (action === 'quit') quit();
    else bankrupt?.();
  };
  return (
    <Card cls="game-menu" title={copy.menu} sub={room && copy.room(room.code)} dismiss="resume" foot={<>
      {bankrupt && <Btn id="bankrupt" cls="danger" onClick={() => void leave('bankrupt')}>{copy.bankrupt}</Btn>}
      <Btn id="quit" cls="danger" onClick={() => void leave('quit')}>{copy.quit}</Btn>
      <Btn id="resume" cls="primary" onClick={close}>{copy.resume}<kbd>Esc</kbd></Btn>
    </>}>
      <div className="menu-rail" role="tablist" aria-label={copy.menu} aria-orientation="vertical" onKeyDown={onKey}>
        {tabs.map(([id, icon, label]) => (
          <button key={id} id={`menu-${id}`} role="tab" aria-controls="menu-panel" aria-selected={tab === id}
            autoFocus={id === 'general'} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>
            <Icon n={icon} />{label}
          </button>
        ))}
      </div>
      <div id="menu-panel" role="tabpanel" aria-labelledby={`menu-${tab}`}>
        {tab === 'general' && <>
          <div className="field"><label>{copy.soundVolume}</label><VolumeRow /></div>
          <LangRow />
          <div className="field">
            <label>{copy.cameraDisplay}</label>
            <Check label={copy.autoFocus} on={autoFocus} />
            {document.fullscreenEnabled && <Check label={copy.fullscreen} on={fullscreen} />}
          </div>
        </>}
        {tab === 'video' && <GraphicsSettings />}
        {tab === 'room' && room && <RoomPanel room={room} />}
      </div>
    </Card>
  );
}
