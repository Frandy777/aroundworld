import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import {
  BALANCE, CASINO_BET_STEP, CASINO_MIN_BET, DEPOSIT_MAX_ROUNDS, DEPOSIT_MIN_ROUNDS, DEPOSIT_STEP, EXCHANGE_DIVIDEND,
  FORCED_MORTGAGE_RATE, MONOPOLY_RENT_BONUS, NIGHTCLUB_FEE, START_BONUS, START_CASH, TAX_FLAT_CITY_RATE, TAX_FLAT_INVEST_RATE,
  TAX_PERCENT_CASH_RATE, TAX_PERCENT_DEPOSIT_RATE, TILES, VOLUNTARY_MORTGAGE_RATE, depositInterest, depositRate,
  luckyCasinoPayout, maxLevel, percent, stakesCasinoPayout, type Tile,
} from '../../shared/data';
import { AUTO_CLOSE_MS } from '../../shared/protocol';
import { canPick } from '../../shared/state';
import type { CasinoView, NewsCard as News, Notice, OrderPass, Player, Prompt, RankRow } from '../../shared/types';
import { reply } from '../asks';
import { playCasinoResult, playCasinoTick, playGameOver, playNewsSpin, playOrderReady, playOrderTick, playUiStep } from '../audio';
import { outlineVar } from '../render/art';
import { pace } from '../render/scene';
import { G, cardsSetAside, paused, state, useCell, type Cell } from '../store';
import { Blocks, Die, Face, Flag, Icon, Pips, Rich, hex, money, tileHead } from './bits';
import { TileBody } from './tile';

const d6 = () => 1 + Math.floor(Math.random() * 6);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms / pace.speed));

export function Card({ title, sub = '', tone = 0x333b66, ink = '#fff', cls = '', dismiss, peek = !dismiss, foot, auto, children }: {
  title: ReactNode; sub?: ReactNode; tone?: number; ink?: string; cls?: string; dismiss?: string; peek?: boolean; foot?: ReactNode; auto?: ReturnType<typeof useAuto>; children?: ReactNode;
}) {
  return (
    <div className="modal" data-dismiss={dismiss}>
      <div className={`card box ${cls}`} onPointerEnter={auto?.hold} onPointerLeave={auto?.free}>
        <div className="hd" style={{ '--tone': hex(tone), color: ink } as CSSProperties}><span>{title}</span><small>{sub}</small></div>
        <div className="bd">{children}</div>
        <div className="ft">{peek && <Btn id="peek" cls="peek" onClick={() => { auto?.free(); cardsSetAside.set(true); }}>VIEW BOARD</Btn>}{foot}</div>
        {auto && <div className="bar fuse"><i style={{ width: `${auto.left}%` }} /></div>}
      </div>
    </div>
  );
}
export const Btn = ({ id, cls = '', disabled, onClick, children }: { id: string; cls?: string; disabled?: boolean; onClick(): void; children: ReactNode }) => (
  <button className={`btn ${cls}`} data-id={id} disabled={disabled} onClick={onClick}>{children}</button>
);
export function Check({ label, on }: { label: string; on: Cell<boolean> }) {
  const v = useCell(on);
  return <div className={`item ${v ? 'sel' : ''}`} onClick={() => on.set(!v)}><span className="check" /><span className="grow">{label}</span></div>;
}
const TICKS = 20;
function useAuto(ms: number, fn: () => void) {
  const f = useRef(fn);
  f.current = fn;
  const [ticks, setTicks] = useState(TICKS);
  const held = useRef(false);
  useEffect(() => {
    if (!ms) return;
    let last = performance.now(), gone = 0;
    const t = setInterval(() => {
      const now = performance.now(), dt = now - last;
      last = now;
      if (held.current || cardsSetAside.get() || paused.get() || document.hidden) return;
      gone += (dt * pace.speed) / ms;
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
function useHold(step: () => void) {
  const stepRef = useRef(step), timer = useRef<ReturnType<typeof setTimeout>>(undefined), gapMs = useRef(0);
  stepRef.current = step;
  const stop = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => stop, []);
  const repeat = () => { stepRef.current(); timer.current = setTimeout(repeat, gapMs.current = Math.max(HOLD_FASTEST_REPEAT_MS, gapMs.current * 0.8)); };
  return {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => { if (!e.button) { stop(); stepRef.current(); timer.current = setTimeout(repeat, gapMs.current = HOLD_FIRST_REPEAT_MS); } },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClick: (e: MouseEvent<HTMLButtonElement>) => { if (!e.detail) stepRef.current(); },
  };
}

const RULES: Record<string, ReactNode> = {
  GOAL: <>
    <h4>THE GOAL</h4><p>Buy cities and investments, collect rent, and push everyone else into bankruptcy. Everyone starts on START with {money(START_CASH)}.</p>
    <h4>TURN ORDER</h4><p>Each player rolls two dice. The <b>lower</b> total goes first. Ties re-roll.</p>
    <h4>HOW IT ENDS</h4><ul><li><b>Limited rounds:</b> ranked by total assets (cash + deposits + lot value of unmortgaged properties). If only one player is left, they win early.</li><li><b>Endless:</b> last player standing wins. Rank follows bankruptcy order.</li></ul>
  </>,
  TURN: <>
    <h4>YOUR TURN</h4><ul><li><b>1. Redeem</b> (optional): pay a mortgaged property's full lot value to restore it.</li><li><b>2. Roll</b> two dice.</li><li><b>3. Move</b> tile by tile. Passing START or a chokepoint can trigger effects.</li><li><b>4. Stop</b> on the target tile and resolve it.</li></ul>
    <p><b>Doubles:</b> rolling the same number on both dice lets you roll again after resolving the tile, within the same turn. Three doubles in a row send you straight to jail.</p>
    <p><b>Normal moves</b> pass every tile on the way. <b>Event moves</b> (news, jail, Area 51) jump straight to the target.</p>
  </>,
  CITIES: <>
    <h4>REGULAR CITIES</h4><ul><li>Rent: {BALANCE.city.rentRatios.map(percent).join(' / ')} of price (empty, Lv 1, Lv 2, Lv 3).</li><li>Upgrade cost: {percent(BALANCE.city.upgradeCostRatio)} of price. Lot value: price + paid upgrade costs.</li><li>Own a whole region: <b>+{percent(MONOPOLY_RENT_BONUS)} rent</b>. Special cities do not count.</li></ul>
    <h4>SPECIAL CITIES</h4><p>Eight landmark cities with unique passive effects such as taxing passers-by, boosting rent or paying out on dice doubles.</p>
  </>,
  DEBT: <>
    <h4>MORTGAGE</h4><p>You cannot mortgage by choice — only when you can't pay (each property pays {percent(FORCED_MORTGAGE_RATE)} of its lot value), or at the Bank ({percent(VOLUNTARY_MORTGAGE_RATE)} of lot value). Mortgaged properties stop working: no rent, no upgrades, no effects. Redeeming one costs its full lot value.</p>
    <h4>FIXED DEPOSIT</h4><p>At the Bank, lock cash away in {money(DEPOSIT_STEP)} increments for {DEPOSIT_MIN_ROUNDS}–{DEPOSIT_MAX_ROUNDS} rounds: the rate per round is term × {percent(BALANCE.deposit.rateSlopeBps / 10000)} + {percent(depositRate(0))}. One deposit at a time, no auto-renew. Only a settlement you can't pay withdraws it early — principal back, no interest.</p>
    <h4>BANKRUPTCY</h4><p>If cash + deposit + what mortgaging raises cannot cover a debt, you are out. The creditor only receives what you could raise.</p>
    <h4>JAIL</h4><p>Jailed players skip their next turn and collect no fees. Stopping on the Jail tile does not jail you.</p>
  </>,
  TILES: <>
    <h4>INVESTMENTS</h4><p>Transport, Construction, Military, Chokepoints, Oil, Media and Prison Island. Own more of a group to make it stronger.</p>
    <h4>PUBLIC TILES</h4><ul><li><b>START:</b> collect {money(START_BONUS)} passing or stopping.</li><li><b>Exchanges:</b> investments owned {'\u00D7'} {money(EXCHANGE_DIVIDEND)}.</li><li><b>Tax Bureau:</b> properties {'\u00D7'} {money(TAX_FLAT_CITY_RATE)} + investments {'\u00D7'} {money(TAX_FLAT_INVEST_RATE)} (1st); {percent(TAX_PERCENT_CASH_RATE)} of cash + {percent(TAX_PERCENT_DEPOSIT_RATE)} of deposit (2nd).</li><li><b>Casino:</b> gamble on the dice — certain rolls can send you to jail.</li><li><b>Nightclub:</b> pay {money(NIGHTCLUB_FEE)}, stay one turn.</li><li><b>Bank:</b> mortgage at {percent(VOLUNTARY_MORTGAGE_RATE)} of lot value, or place a fixed deposit.</li><li><b>News Agency:</b> draw a random news event.</li><li><b>Area 51:</b> get teleported to a random other tile, and its effect applies.</li></ul>
  </>,
  CONTROLS: <>
    <h4>CAMERA</h4><ul><li>Left-drag pans the board; right-drag rotates, and Ctrl / Cmd / Shift + left-drag does too (for trackpads). The wheel or a pinch zooms; W A S D or the arrow keys pan.</li><li>Touch: one finger pans, two fingers pinch to zoom and twist to rotate.</li><li>Camera buttons at the bottom right: + and - zoom, the target jumps to the current player, the globe shows the whole board.</li></ul>
    <h4>KEYBOARD</h4><ul><li>Space / Enter presses the green button of the top card (or the action bar): roll, end turn, OK. BUY and UPGRADE always need a click.</li><li>Esc closes menus and dialogs; on a game card it hides the card to show the board (same as VIEW BOARD) — Esc again brings it back. F toggles fullscreen.</li></ul>
    <h4>MENU</h4><p>The ? button in the top bar opens this guide; the menu button next to it holds auto-focus on the current player, HD-2D lighting and fullscreen.</p>
  </>,
};
export function RulesCard({ close }: { close(v: string): void }) {
  const [k, setK] = useState('GOAL');
  return (
    <Card title="HOW TO PLAY" sub="AroundWorld rules" cls="wide rules" dismiss="ok" foot={<Btn id="ok" cls="primary" onClick={() => close('ok')}>GOT IT</Btn>}>
      <nav className="seg">{Object.keys(RULES).map((x) => <button key={x} className={x === k ? 'on' : ''} onClick={() => setK(x)}>{x}</button>)}</nav>
      <div>{RULES[k]}</div>
    </Card>
  );
}

export function NoticeCard({ n, close }: { n: Notice; close(): void }) {
  const auto = useAuto(AUTO_CLOSE_MS, close);
  return <Card title={n.title} sub={<Rich m={n.sub} />} tone={n.tone} auto={auto} foot={<Btn id="ok" cls={`primary ${n.danger ? 'danger' : ''}`} onClick={close}>{n.label}</Btn>}><Blocks blocks={n.body} /></Card>;
}

export function NewsCard({ c, close, redraw }: { c: News; close(): void; redraw?: (again: boolean) => void }) {
  useEffect(() => { playNewsSpin(); }, []);
  const auto = useAuto(redraw ? 0 : AUTO_CLOSE_MS, close);
  const foot = redraw
    ? <><Btn id="again" onClick={() => redraw(true)}>DRAW AGAIN</Btn><Btn id="keep" cls="primary" onClick={() => redraw(false)}>KEEP</Btn></>
    : <Btn id="ok" cls="primary" onClick={close}>GOT IT</Btn>;
  return (
    <Card title="NEWS" tone={0xf1e8cf} ink="#1a1c2c" cls="news" auto={auto} foot={foot}>
      <span className="pill" style={{ alignSelf: 'flex-start' }}>{c.category.toUpperCase()}</span>
      <h3>{c.title}</h3>
      <p>{c.text}</p>
      {!!c.amount && <div className={`amt ${c.amount > 0 ? 'good' : 'bad'}`}>{c.amount > 0 ? '+' : ''}{money(c.amount)}</div>}
      {redraw && <div className="note">You own the Media group: keep this story, or throw it away and draw again.</div>}
    </Card>
  );
}

type Of<K extends Prompt['k']> = Extract<Prompt, { k: K }>;

export function DeedCard({ id, p }: { id: number; p: Of<'deed'> }) {
  const t = TILES[p.tile], hd = tileHead(t);
  return (
    <Card {...hd} foot={<>
      <Btn id="skip" onClick={() => reply(id, false)}>SKIP</Btn>
      <Btn id={p.mode} cls="primary spend" onClick={() => reply(id, true)}>{p.mode === 'buy' ? 'BUY' : 'UPGRADE'} {money(p.price)}</Btn>
    </>}>
      <TileBody t={t} bare={p.mode === 'buy'} />
    </Card>
  );
}

export function PickCard({ id, p }: { id: number; p: Of<'pick'> }) {
  const S = state(), r = p.rule;
  const [sel, setSel] = useState<number[]>([]);
  const sum = sel.reduce((s, i) => s + (p.items.find((x) => x.index === i)?.amount ?? 0), 0);
  const ok = canPick(r, sel.length, sum);
  const toggle = (i: number) => setSel(sel.includes(i) ? sel.filter((x) => x !== i) : r.k === 'one' ? [i] : [...sel, i]);
  const priced = p.items.some((x) => x.amount !== undefined);
  const short = r.k === 'raise' ? r.need - r.cash - sum : 0;
  const tally = r.k === 'raise' ? (
    <div className="rows">
      <div className="row"><span>Selected raises</span><b className={sum ? 'good' : ''}>+{money(sum)}</b></div>
      <div className="row sum"><span>{short > 0 ? 'Still to pay' : 'Covered'}</span><b className={short > 0 ? 'bad' : 'good'}>{short > 0 ? money(short) : `+${money(-short)}`}</b></div>
    </div>
  ) : r.k === 'redeem' ? (
    <div className="rows">
      <div className="row"><span>Cost</span><b>{money(sum)}</b></div>
      <div className="row sum"><span>Cash left</span><b className={sum > r.cash ? 'bad' : ''}>{money(r.cash - sum)}</b></div>
    </div>
  ) : (
    <div className="row sum"><span>{r.k === 'one' ? r.msg : 'You receive'}</span>{priced && <b>{money(sum)}</b>}</div>
  );
  return (
    <Card title={p.title} sub={<Rich m={p.sub} />} tone={p.tone} foot={<>
      {p.skip && <Btn id="skip" onClick={() => reply(id, null)}>{p.skip}</Btn>}
      <Btn id="ok" cls="primary" disabled={!ok} onClick={() => reply(id, sel)}>{p.label}</Btn>
    </>}>
      <div className="note">{p.hint}</div>
      <div className="list">{p.items.map((x) => {
        const t: Tile | null = p.of === 'tile' ? TILES[x.index] : null, who: Player | null = p.of === 'player' ? S.players[x.index] : null;
        return (
          <div className={`item ${sel.includes(x.index) ? 'sel' : ''}`} key={x.index} onClick={() => toggle(x.index)}>
            <span className={`check${r.k === 'one' ? ' radio' : ''}`} />
            {t && <><span className="sw" style={{ background: hex(t.color), ...outlineVar(t.color) }} /><Flag name={t.name} /><span className="grow">{t.name}</span></>}
            {who && <><Face color={who.color} /><span className="grow">{who.name}</span></>}
            {x.level !== undefined && <Pips n={x.level} max={maxLevel(TILES[x.index])} />}
            {x.owned ? <><Rich m={[{ player: x.owned.owner }]} /><Pips n={x.owned.level} max={maxLevel(TILES[x.index])} /></> : <b>{x.amount !== undefined ? money(x.amount) : x.note}</b>}
          </div>
        );
      })}</div>
      {tally}
    </Card>
  );
}

export function ConfirmCard({ id, p }: { id: number; p: Of<'confirm'> }) {
  return (
    <Card title={p.title} sub={<Rich m={p.sub} />} tone={p.tone} foot={<>
      <Btn id="no" onClick={() => reply(id, false)}>{p.no}</Btn>
      <Btn id="yes" cls="primary spend" onClick={() => reply(id, true)}>{p.yes}</Btn>
    </>}><Blocks blocks={p.body} /></Card>
  );
}

export function DepCard({ id, p }: { id: number; p: Of<'dep'> }) {
  const [principal, setPrincipal] = useState(Math.min(5 * DEPOSIT_STEP, p.maxPrincipal));
  const [termRounds, setTermRounds] = useState(Math.floor((DEPOSIT_MIN_ROUNDS + DEPOSIT_MAX_ROUNDS) / 2));
  const interest = depositInterest(principal, termRounds);
  return (
    <Card title="FIXED DEPOSIT" sub={p.step ? `Bank · ${p.step}` : 'Bank'} tone={0x3b7bd9} foot={<>
      <Btn id="leave" onClick={() => reply(id, null)}>LEAVE</Btn>
      <Btn id="dep" cls="primary" onClick={() => reply(id, { principal, termRounds })}>DEPOSIT {money(principal)}</Btn>
    </>}>
      <div className="note">Lock cash away for {DEPOSIT_MIN_ROUNDS}–{DEPOSIT_MAX_ROUNDS} rounds: it cannot be spent until it matures. A settlement you cannot pay withdraws the principal early, without interest.</div>
      <div className="stepper dep">
        <button className="btn sm" onClick={() => setPrincipal(Math.max(DEPOSIT_STEP, principal - DEPOSIT_STEP))}><Icon n="minus" /></button>
        <b>{money(principal)}</b>
        <button className="btn sm" onClick={() => setPrincipal(Math.min(p.maxPrincipal, principal + DEPOSIT_STEP))}><Icon n="plus" /></button>
        <button className="btn sm gold max" onClick={() => setPrincipal(p.maxPrincipal)}>MAX</button>
      </div>
      <div className="stepper dep">
        <button className="btn sm" onClick={() => setTermRounds(Math.max(DEPOSIT_MIN_ROUNDS, termRounds - 1))}><Icon n="minus" /></button>
        <b>{termRounds} ROUNDS</b>
        <button className="btn sm" onClick={() => setTermRounds(Math.min(DEPOSIT_MAX_ROUNDS, termRounds + 1))}><Icon n="plus" /></button>
      </div>
      <div className="rows">
        <div className="row"><span>Rate per round</span><b>{(depositRate(termRounds) * 100).toFixed(1)}%</b></div>
        <div className="row"><span>Interest at maturity</span><b className="good">+{money(interest)}</b></div>
        <div className="row sum"><span>Payout after {termRounds} rounds</span><b>{money(principal + interest)}</b></div>
      </div>
    </Card>
  );
}

export function OrderCard({ players, passes, order, close }: { players: Player[]; passes: OrderPass[]; order: number[]; close(): void }) {
  const [rolls, setRolls] = useState<[number, number][]>(players.map(() => [0, 0]));
  const [tie, setTie] = useState<number[]>([]);
  const [rank, setRank] = useState<Record<number, string>>({});
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let dead = false;
    const put = (i: number, r: [number, number]) => setRolls((all) => all.map((x, k) => (k === i ? r : x)));
    (async () => {
      await sleep(500);
      for (const [k, pass] of passes.entries()) {
        if (k) { setTie(pass.group); await sleep(1000); }
        for (const [n, i] of pass.group.entries()) {
          setTie([]);
          for (let s = 0; s < 7; s++) { put(i, s < 6 ? [d6(), d6()] : pass.rolls[n]); playOrderTick(s === 6); await sleep(70); if (dead) return; }
          await sleep(250);
        }
      }
      setRank(Object.fromEntries(order.map((p, k) => [p, ['1ST', '2ND', '3RD', '4TH'][k]])));
      setReady(true);
      playOrderReady();
    })();
    return () => { dead = true; };
  }, []);
  const auto = useAuto(ready ? AUTO_CLOSE_MS : 0, close);
  return (
    <Card title="WHO GOES FIRST?" sub="Lowest total moves first" peek={false} auto={auto} foot={<Btn id="go" cls="primary" disabled={!ready} onClick={close}>LET{'\u2019'}S GO</Btn>}>
      <div className="list" id="ord">{players.map((p, i) => (
        <div className={`order-row ${tie.includes(i) ? 'tie' : ''}`} key={i}>
          <Face color={p.color} /><span className="nm" style={{ color: hex(p.color) }}>{p.name}</span>
          <Die v={rolls[i][0]} /><Die v={rolls[i][1]} /><b>{rolls[i][0] + rolls[i][1] || ''}</b>
          {rank[i] && <span className="pill gold">{rank[i]}</span>}
        </div>
      ))}</div>
      <div className="note">Everyone rolls two dice. The LOWEST total goes first. Ties re-roll automatically.</div>
    </Card>
  );
}

const MEDALS = [0xffd23f, 0xc9d3f5, 0xcd7f32];
export function ResultsCard({ rank, close }: { rank: RankRow[]; close(v: 'menu' | 'again'): void }) {
  const S = state(), rows = rank.map((r) => ({ ...S.players[r.player], netWorth: r.netWorth }));
  const pod = [1, 0, 2].filter((k) => rows[k]).map((k) => ({ r: rows[k], k }));
  const myRank = rank.findIndex((r) => r.player === G.myPlayer), mine = rows[myRank];
  useEffect(() => { playGameOver(myRank === 0); }, [myRank]);
  const sub = !mine ? `${rows.length} players` : mine.bankruptRound ? `You went out in round ${mine.bankruptRound}` : `You finished ${['1ST', '2ND', '3RD', '4TH'][myRank]} of ${rows.length}`;
  return (
    <Card title={myRank === 0 ? 'YOU WIN!' : 'GAME OVER'} sub={sub} cls="wide" tone={0xb8860b} foot={<>
      <Btn id="menu" onClick={() => close('menu')}>MAIN MENU</Btn>
      <Btn id="again" cls="primary" onClick={() => close('again')}>PLAY AGAIN</Btn>
    </>}>
      <div className="podium">{pod.map(({ r, k }) => (
        <div className="pod" key={k}>
          {k === 0 && <span className="gold"><Icon n="crown" /></span>}
          <Face color={r.color} /><b style={{ color: hex(r.color) }}>{r.name}</b>
          <div className="blk" style={{ '--c': hex(MEDALS[k]), ...outlineVar(MEDALS[k]), height: [130, 96, 70][k] } as CSSProperties}>{k + 1}</div>
        </div>
      ))}</div>
      <div className="list">{rows.map((r, k) => (
        <div className={`item${k === myRank ? ' sel' : ''}`} style={{ cursor: 'default' }} key={k}>
          <b>#{k + 1}</b><Face color={r.color} /><span className="grow">{r.name}{k === myRank && <span className="badge gold">YOU</span>}</span>
          {r.bankruptRound ? <span className="pill red">BANKRUPT R{r.bankruptRound}</span> : <b className="gold">{money(r.netWorth)}</b>}
        </div>
      ))}</div>
    </Card>
  );
}

export interface Ctl { view: Cell<CasinoView>; ask: Cell<{ id: number; mine: boolean } | null> }

export function CasinoCard({ ctl, close }: { ctl: Ctl; close(): void }) {
  const v = useCell(ctl.view), ask = useCell(ctl.ask), lucky = v.variant === 'lucky';
  const minimumBet = CASINO_MIN_BET[v.variant];
  const [bet, setBet] = useState(v.bet);
  useEffect(() => setBet(v.bet), [v.bet]);
  const minus = useHold(() => { setBet((b) => Math.max(minimumBet, b - CASINO_BET_STEP)); playUiStep(false); });
  const plus = useHold(() => { setBet((b) => Math.min(v.maxBet, b + CASINO_BET_STEP)); playUiStep(true); });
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
    let n = 0;
    const t = setInterval(() => {
      const r = nextRef.current;
      if (++n >= 8 && r) {
        clearInterval(t);
        setDice([r[0], r[1]]);
        setShown((s) => s + 1);
        setRolling(false);
        const cur = viewRef.current, isLast = shownRef.current + 1 === cur.rolls.length && cur.stage === 'end';
        if (isLast && cur.jailed) playCasinoResult('jail');
        else if (cur.variant === 'lucky') {
          const h = (r[0] === r[4] ? 1 : 0) + (r[1] === r[4] ? 1 : 0);
          playCasinoResult(h === 2 ? 'jackpot' : h === 1 ? 'hit' : 'miss');
        } else {
          playCasinoResult(r[0] + r[1] === 12 ? 'jackpot' : r[2] > r[3] ? 'hit' : 'miss');
        }
      } else {
        setDice([d6(), d6()]);
        playCasinoTick();
      }
    }, 70);
    return () => clearInterval(t);
  }, [rolling]);

  const done = !rolling && shown === v.rolls.length;
  const last = shown ? v.rolls[shown - 1] : null, won = v.rolls.slice(0, shown).reduce((s, r) => s + r[2], 0), stake = v.stage === 'bet' || v.stage === 'again' ? bet : v.bet;
  const hits = last ? (last[0] === last[4] ? 1 : 0) + (last[1] === last[4] ? 1 : 0) : 0;
  const rollNet = last ? last[2] - last[3] : 0;
  const betting = (v.stage === 'bet' && !shown) || (v.stage === 'again' && done);
  const finished = done && v.stage === 'end', me = state().turnOrder[state().turnIndex] === G.myPlayer;
  const auto = useAuto(finished ? AUTO_CLOSE_MS : 0, close);
  useEffect(() => { if (done && v.stage === 'cash') close(); }, [done, v.stage]);

  const go = () => { setSent(true); setRolling(true); reply(ask!.id, { act: 'roll', bet: betting ? bet : v.bet, pickedNumber: num }); };
  const cash = () => { setSent(true); reply(ask!.id, { act: 'cash' }); };
  const sgn = (n: number) => (n > 0 ? '+' : '') + money(n);
  const staked = v.rolls.slice(0, shown).reduce((s, r) => s + r[3], 0);
  const tally: [string, number][] = [['Bets', -staked], ['Won', won], ['Net', won - staked]];

  return (
    <Card title={lucky ? 'LUCKY CASINO' : 'HIGH STAKES CASINO'} sub={lucky ? 'Bet on a number' : 'Bet, roll, cash out'} cls="casino" peek={false} auto={auto} foot={
      !rolling && (
        v.stage === 'bet' && mine ? <Btn id="roll" cls="primary" onClick={go}>{`ROLL ${money(bet)}`}</Btn>
        : v.stage === 'again' && done && mine ? <><Btn id="roll" cls="primary" onClick={go}>{`ROLL AGAIN ${money(bet)}`}</Btn><Btn id="cash" cls="gold" onClick={cash}>CASH OUT</Btn></>
        : finished ? <Btn id="done" cls={`primary ${v.jailed ? 'danger' : ''}`} onClick={close}>{me ? (v.jailed ? 'GO TO JAIL' : 'COLLECT') : 'OK'}</Btn>
        : null
      )
    }>
      <div className="note" style={{ background: '#2b1a47' }}>
        {lucky ? `Pick a number 1\u20136 and bet on it (min ${money(minimumBet)}): one die on it pays ${money(luckyCasinoPayout(stake, 1))}, both pay ${money(luckyCasinoPayout(stake, 2))}. Up to 2 plays. Two jackpots = JAIL.`
          : `Place a bet (min ${money(minimumBet)}, in multiples of ${money(CASINO_BET_STEP)}). Each roll costs your bet and pays based on the total: a 7 pays ${money(stakesCasinoPayout(stake, 7))}, a 12 pays ${money(stakesCasinoPayout(stake, 12))}. Up to 2 rolls. Same pair twice with a total above 7 = JAIL.`}
      </div>
      {lucky && betting && mine && (
        <div className="seg">{[1, 2, 3, 4, 5, 6].map((n) => <button key={n} className={n === num ? 'on' : ''} onClick={() => setNum(n)}>{n}</button>)}</div>
      )}
      {betting && mine && (
        <div className="stepper">
          <button className="btn sm" data-audio="none" {...minus}><Icon n="minus" /></button>
          <b>BET {money(bet)}</b>
          <button className="btn sm" data-audio="none" {...plus}><Icon n="plus" /></button>
          <button className="btn sm gold" onClick={() => setBet(v.maxBet)}>ALL IN</button>
        </div>
      )}
      <div className="dice-row"><Die v={dice[0]} cls={rolling ? 'roll' : ''} n={32} /><Die v={dice[1]} cls={rolling ? 'roll' : ''} n={32} /></div>
      <div className="big-msg">
        {!last ? (lucky ? 'Pick your number!' : 'Feeling lucky?')
          : lucky ? (finished && v.jailed ? <span className="bad">Two jackpots! Off to jail!</span>
            : hits === 2 ? <span className="good">JACKPOT! Double {last[4]} = +{money(last[2])}</span>
            : hits === 1 ? <>One {last[4]}: <span className="good">+{money(last[2])}</span></>
            : <span className="bad">No {last[4]}!</span>)
          : finished && v.jailed ? <span className="bad">Same pair twice! Straight to jail!</span>
          : <>Total {last[0] + last[1]}: <span className={rollNet > 0 ? 'good' : rollNet < 0 ? 'bad' : ''}>{sgn(rollNet)}</span></>}
      </div>
      {(sent || shown > 0 || v.stage !== 'bet') && (
        <div className="rows">{tally.map(([k, n]) => <div className={`row${k === 'Net' ? ' sum' : ''}`} key={k}><span>{k}</span><b className={n > 0 ? 'good' : n < 0 ? 'bad' : ''}>{sgn(n)}</b></div>)}</div>
      )}
    </Card>
  );
}
