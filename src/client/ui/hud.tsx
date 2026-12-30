import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { depositInterestFor } from '../../shared/balance';
import { hasMonopoly, lotValue, maxRounds } from '../../shared/state';
import type { LogLine } from '../../shared/types';
import { leaveRoom } from '../controller';
import { playClockWarn } from '../audio';
import { send } from '../net';
import { hex, inkOn, outlineVar } from '../render/art';
import { CAM, focusTok, lookAtTile } from '../stage';
import { G, actionBtn, assetsOpen, cardHitAt, cards, cardsSetAside, cashEls, countdown, floats, fullscreen, hoveredTileTip, hudLive, lastRoll, logOpen, paused, selectedTile, session, statsOf, tileOpen, toasts, useCell, useGame, useMatch, viewedPlayer, waitingFor } from '../store';
import { money, shortMoney, signedMoney, specialValue, tileName, useLocale } from '../i18n';
import { Die, Face, Flag, FullBtn, Icon, Named, Pips, RichParts, SoundBtn, SpBadge, TileSubtitle } from './bits';
import { openMenu, openRules } from './open';
import { TileBody } from './tile';

function Topbar() {
  const { ui: copy } = useLocale();
  const S = useGame(), last = maxRounds(S, useMatch()), p = useCell(paused), room = useCell(session).room;
  return (
    <header id="topbar" className="box">
      <div id="round">
        <span className="lbl">{copy.round}</span>
        <b>{S.round}</b>
        <span className="of">{last === Infinity ? copy.endlessRound : copy.roundLimit(last)}</span>
        {p && <span className="badge blue">{copy.paused}</span>}
        {room && room.spectatorCount > 0 && <span className="badge dim">{copy.spectatorCount(room.spectatorCount)}</span>}
      </div>
    </header>
  );
}

function Sysbar() {
  const { ui: copy } = useLocale();
  const S = useGame(), me = G.myPlayer >= 0 ? S.players[G.myPlayer] : null;
  return (
    <div id="sysbar" className="box">
      <div id="camctl">
        {CAMS.map(([c, ic]) => <button key={c} className="btn sm ghost" data-cam={c} title={copy.camera[c]} onClick={CAM[c]}><Icon n={ic} /></button>)}
      </div>
      <i className="dock-sep" />
      <div className="tools">
        <button className="btn sm ghost" id="btn-help" title={copy.helpTooltip} onClick={() => void openRules()}><Icon n="help" /></button>
        <button className="btn sm ghost" id="btn-menu" title={copy.menuTooltip} onClick={() => void openMenu(leaveRoom, me && !me.bankruptRound && !S.over ? () => send({ t: 'bankrupt' }) : undefined)}><Icon n="menu" /></button>
        <SoundBtn />
        <FullBtn />
      </div>
    </div>
  );
}

function useRoll(cash: number) {
  const [shown, setShown] = useState(cash);
  const at = useRef(cash);
  useEffect(() => {
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const k = 1 - Math.pow(1e-5, Math.min((now - last) / 1000, 0.1));
      last = now;
      at.current = Math.abs(cash - at.current) < 1 ? cash : at.current + (cash - at.current) * k;
      setShown(at.current);
      if (at.current !== cash) raf = requestAnimationFrame(tick);
    };
    if (at.current !== cash) raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cash]);
  return shown;
}

function Clock({ i }: { i: number }) {
  const c = useCell(countdown), p = useCell(paused);
  useEffect(() => {
    if (c?.player !== i || i !== G.myPlayer || p) return;
    let lastSec = -1;
    const check = () => {
      const sec = Math.ceil((c.expiresAt - performance.now()) / 1000);
      if (sec >= 1 && sec <= 3 && sec !== lastSec) {
        lastSec = sec;
        playClockWarn(sec);
      }
    };
    check();
    const id = setInterval(check, 150);
    return () => clearInterval(id);
  }, [c, i, p]);
  if (c?.player !== i) return null;
  return <div className="clock" key={c.expiresAt}><i style={{ '--w': `${(c.remainingMs * 100) / c.totalMs}%`, '--t': `${c.remainingMs}ms`, animationPlayState: p ? 'paused' : undefined } as CSSProperties} /></div>;
}

function PCard({ i, on, viewing }: { i: number; on: boolean; viewing: boolean }) {
  const { ui: copy } = useLocale();
  const match = useMatch(), S = useGame(), p = S.players[i], s = statsOf(i), v = useRoll(p.cash), room = useCell(session).room;
  const hasInvestments = match.board.tiles.some((t) => t.type === 'investment');
  const hitAt = useCell(cardHitAt)[i];
  const [hit, setHit] = useState(false);
  useEffect(() => {
    if (!hitAt) return;
    setHit(true);
    const id = setTimeout(() => setHit(false), 250);
    return () => clearTimeout(id);
  }, [hitAt]);
  const seat = room?.seats.find((x) => x.playerIndex === i);
  const offline = seat?.online === false;
  return (
    <div className={`pcard box ${on ? 'on' : ''} ${viewing ? 'viewing' : ''} ${p.bankruptRound ? 'out' : ''} ${v < p.cash ? 'gain' : v > p.cash ? 'loss' : ''} ${hit ? 'hit' : ''}`}
      style={{ '--pc': hex(p.color) } as CSSProperties}
      onClick={() => {
        if (assetsOpen.get() && viewedPlayer.get() === i) {
          assetsOpen.set(false);
        } else {
          viewedPlayer.set(i);
          assetsOpen.set(true);
          focusTok(i);
        }
      }}>
      <div className="pcard-in">
        <div className="face-wrap">
          <Face color={p.color} />
          {p.jail && <i className="jail-bars" title={copy.inJail} />}
          {!!p.bankruptRound && <span className="out-stamp">{copy.out}</span>}
        </div>
        <div className="p-main">
          <div className="nm">
            <span className="pl-title" title={p.name}>{p.name}</span>
            <span className="tags">
              {offline && <span className="badge dim">{copy.off}</span>}
              {p.party && <span className="badge blue">{copy.party}</span>}
              {p.stay && <span className="badge blue">{copy.stay}</span>}
            </span>
          </div>
          <div className="cash" ref={(c) => { cashEls[i] = c; }} title={money(p.cash)}>
            <span className="amt-full">{money(v)}</span>
            <span className="amt-short">{shortMoney(v)}</span>
          </div>
        </div>
        <div className="p-stats">
          <div className="worth" title={`${copy.netWorth} ${money(s.netWorth)}`}>
            <Icon n="worth" />
            <span className="amt-full">{money(s.netWorth)}</span>
            <span className="amt-short">{shortMoney(s.netWorth)}</span>
          </div>
          <div className="sub">
            <span title={copy.cities}><Icon n="city" />{s.cities}</span>
            {(hasInvestments || s.investments > 0) && <span title={copy.investments}><Icon n="invest" />{s.investments}</span>}
            {s.mortgaged > 0 && <span title={copy.mortgagedTooltip}><Icon n="lock" />{s.mortgaged}</span>}
          </div>
        </div>
      </div>
      <Clock i={i} />
    </div>
  );
}

function Players() {
  const S = useGame(), act = S.turnOrder[S.turnIndex], view = useCell(viewedPlayer), open = useCell(assetsOpen);
  return <aside id="players">{S.turnOrder.map((i) => <PCard key={i} i={i} on={i === act} viewing={open && view === i} />)}</aside>;
}

function TilePane() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const sel = useCell(selectedTile);
  if (sel < 0) return <div className="empty">{copy.chooseTile}<br />{copy.hoverTile}</div>;
  const t = tiles[sel], name = tileName(t.id, locale);
  return (
    <>
      <div className="hd" style={{ '--tone': hex(t.color), color: inkOn(t.color) } as CSSProperties}>
        <span>
          <Flag tile={t.id} />
          <span className="tile-name" title={name}>{name}</span>
          {t.type === 'special-city' && <SpBadge title={copy.specialCityTooltip} />}
        </span>
        <small><TileSubtitle tile={t} compact /></small>
      </div>
      <div className="bd" style={{ padding: 0, overflow: 'visible' }}><TileBody t={t} /></div>
    </>
  );
}

function TilePanel() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const open = useCell(tileOpen), sel = useCell(selectedTile);
  if (!open) {
    const t = sel >= 0 ? tiles[sel] : null;
    return (
      <button type="button" id="tile-tab" className="fold-tab box" title={copy.showTile} onClick={() => tileOpen.set(true)}>
        {t ? <><Flag tile={t.id} /><span>{tileName(t.id, locale)}</span></> : <><Icon n="city" /><span>{copy.tile}</span></>}
        <Icon n="right" />
      </button>
    );
  }
  return (
    <aside id="tile-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="city" />{copy.tile}</span>
        <button type="button" className="panel-fold" title={copy.collapseTile} onClick={() => tileOpen.set(false)}><Icon n="left" /></button>
      </div>
      <div id="pane-tile" className="pane"><TilePane /></div>
    </aside>
  );
}

// Newest first, as `S.log` is, with a heading per round.
function Log() {
  const locale = useLocale(), { ui: copy } = locale;
  const rounds: { round: number; lines: LogLine[] }[] = [];
  for (const line of useGame().log) {
    const last = rounds[rounds.length - 1];
    if (last?.round === line.round) last.lines.push(line); else rounds.push({ round: line.round, lines: [line] });
  }
  return (
    <div id="pane-log" className="pane">
      {rounds.map((r) => (
        <div className="log-round" key={r.round}>
          <div className="log-hd">{copy.roundHeading(r.round)}</div>
          {r.lines.map((l) => <div className="logline" key={l.id}><RichParts parts={locale.log(l.entry)} /></div>)}
        </div>
      ))}
    </div>
  );
}

function LogPanel() {
  const { ui: copy } = useLocale();
  const open = useCell(logOpen);
  if (!open) {
    return (
      <button type="button" id="log-tab" className="fold-tab box" title={copy.showLog} onClick={() => logOpen.set(true)}>
        <Icon n="left" /><Icon n="log" /><span>{copy.log}</span>
      </button>
    );
  }
  return (
    <aside id="log-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="log" />{copy.log}</span>
        <button type="button" className="panel-fold" title={copy.collapseLog} onClick={() => logOpen.set(false)}><Icon n="right" /></button>
      </div>
      <Log />
    </aside>
  );
}

function AssetsSheet() {
  const match = useMatch(), { tiles, maxLevel } = match.board;
  const hasBank = match.board.kindAt('bank') >= 0;
  const hasMonopolyBonus = match.balance.city.monopolyRentBonus > 0;
  const monopolyRentBadge = `×${1 + match.balance.city.monopolyRentBonus}`;
  const locale = useLocale(), { ui: copy } = locale;
  const S = useGame(), open = useCell(assetsOpen), view = useCell(viewedPlayer), room = useCell(session).room;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') assetsOpen.set(false); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  const pi = view >= 0 && S.players[view] ? view : (G.myPlayer >= 0 ? G.myPlayer : S.turnOrder[0]);
  const p = S.players[pi], st = statsOf(pi);
  const seat = room?.seats.find((x) => x.playerIndex === pi);
  const mine = Object.entries(S.ownedByTile).filter(([, o]) => o.owner === pi).map(([k, o]) => [tiles[+k], o] as const);
  const keys = [...new Set(mine.map(([t]) => t.region || 'inv'))];
  const showDeposit = hasBank || !!p.deposit;
  const depositValue = showDeposit ? st.deposit : 0;
  const total = Math.max(1, p.cash + depositValue + st.propertyValue);
  const cashPct = (Math.max(0, p.cash) / total) * 100;
  const depPct = (depositValue / total) * 100;
  const lotPct = (st.propertyValue / total) * 100;
  return (
    <>
      <div id="assets-backdrop" onClick={() => assetsOpen.set(false)} />
      <section id="assets-sheet" className="box" style={{ '--pc': hex(p.color) } as CSSProperties}>
        <div className="as-hd">
          <div className="as-who">
            <div className="face-wrap"><Face color={p.color} />{p.jail && <i className="jail-bars" />}{!!p.bankruptRound && <span className="out-stamp">{copy.out}</span>}</div>
            <div className="as-title">
              <b>{p.name}</b>
              <span className="tags">
                {pi === G.myPlayer && <span className="badge cyan">{copy.you}</span>}
                {seat?.bot && <span className="tag-dim">{copy.bot}</span>}
                {p.jail && <span className="badge">{copy.jail}</span>}
              </span>
            </div>
          </div>
          <div className="as-worth"><Icon n="worth" /><b>{money(st.netWorth)}</b></div>
          <button type="button" className="panel-fold" title={copy.closePortfolio} onClick={() => assetsOpen.set(false)}><Icon n="close" /></button>
        </div>
        <div className="as-switch">
          {S.turnOrder.map((i) => {
            const pl = S.players[i], ps = statsOf(i);
            return (
              <button key={i} type="button" className={i === pi ? 'on' : ''} style={{ '--pc': hex(pl.color) } as CSSProperties}
                onClick={() => { viewedPlayer.set(i); focusTok(i); }}>
                <span className="pl-ref">{pl.name}</span>
                <small>{money(ps.netWorth)}</small>
              </button>
            );
          })}
        </div>
        <div className="as-summary">
          <div className="as-bar">
            {cashPct > 0 && <i className="b-cash" style={{ width: `${cashPct}%` }} />}
            {depPct > 0 && <i className="b-dep" style={{ width: `${depPct}%` }} />}
            {lotPct > 0 && <i className="b-lot" style={{ width: `${lotPct}%` }} />}
          </div>
          <div className="as-metrics">
            <span><i className="dot b-cash" />{copy.cash} <b>{money(p.cash)}</b></span>
            {showDeposit && <span><i className="dot b-dep" />{copy.deposit} <b className="good">{money(st.deposit)}</b></span>}
            <span><i className="dot b-lot" />{copy.lots} <b>{money(st.propertyValue)}</b></span>
          </div>
          {showDeposit && p.deposit && <div className="note">{copy.portfolioDeposit(p.deposit.principal, p.deposit.principal + depositInterestFor(match.balance, p.deposit.principal, p.deposit.termRounds), p.deposit.placedRound + p.deposit.termRounds - S.round)}</div>}
        </div>
        <div className="as-body">
          {!mine.length ? <div className="empty">{copy.noProperties}</div> : (
            <div className="as-grid">
              {keys.map((k) => {
                const items = mine.filter(([t]) => (t.region || 'inv') === k);
                const mono = hasMonopolyBonus && k !== 'inv' && items.some(([t]) => hasMonopoly(S, t, match));
                return (
                  <div className="as-grp" key={k}>
                    <div className="as-grp-hd">
                      <span>{k === 'inv' ? copy.investmentsHeading : locale.regions[k].toUpperCase()}</span>
                      {mono && <span className="deed-mono">{monopolyRentBadge}</span>}
                      <span className="as-earned-hd">{copy.earned}</span>
                    </div>
                    <div className="as-list">
                      {items.map(([t, o]) => (
                        <div className="item" key={t.i} data-tile={t.i} onClick={() => { lookAtTile(t.i); assetsOpen.set(false); }}>
                          <span className="sw" style={{ background: hex(t.color), ...outlineVar(t.color) }} />
                          <Flag tile={t.id} />
                          <span className="grow">{tileName(t.id, locale)}</span>
                          {o.mortgaged && <span className="pill red">{copy.mortgageBadge}</span>}
                          {t.type !== 'investment' && <Pips n={o.level} max={maxLevel(t) || 1} />}
                          <b className={`as-earned ${o.earnedCash ? 'good' : 'dim'}`}>{signedMoney(o.earnedCash ?? 0)}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </>
  );
}

function Actions() {
  const { ui: copy } = useLocale();
  const S = useGame();
  const chip = useCell(lastRoll), btn = useCell(actionBtn), aside = useCell(cardsSetAside), waiting = useCell(waitingFor), who = waiting >= 0 ? S.players[waiting] : null;
  const me = G.myPlayer, spectating = me < 0 && !S.over, bankrupt = me >= 0 && !S.over && !!S.players[me].bankruptRound;
  return (
    <footer id="actions">
      {chip && <div className="dice-chip box"><Die v={chip[0]} /><Die v={chip[1]} /><span>= {chip[0] + chip[1]}</span></div>}
      {btn && <button className="btn big primary" onClick={btn.click}>{copy[btn.action]}{btn.spaceShortcut && <> <kbd>{copy.space}</kbd></>}</button>}
      {aside && <button className="btn big primary" onClick={() => cardsSetAside.set(false)}>{copy.showCard} <kbd>{copy.space}</kbd></button>}
      {(spectating || bankrupt || who) && (
        <div className="status-row">
          {spectating && <div className="status-chip box">{copy.spectatingMode}</div>}
          {bankrupt && <div className="status-chip box">{copy.spectating(S.players[me].bankruptRound)}</div>}
          {who && <div className="status-chip box"><RichParts parts={copy.waitingFor(waiting)} /></div>}
        </div>
      )}
    </footer>
  );
}

function DeedHand() {
  const match = useMatch(), { tiles, maxLevel } = match.board;
  const monopolyRentBadge = `×${1 + match.balance.city.monopolyRentBonus}`;
  const locale = useLocale(), { ui: copy } = locale;
  const S = useGame(), view = useCell(viewedPlayer);
  const investmentKinds = Object.keys(match.balance.investment.prices);
  const trackRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const meLive = G.myPlayer >= 0 && !S.players[G.myPlayer]?.bankruptRound;
  const owner = meLive ? G.myPlayer : (view >= 0 && !S.players[view]?.bankruptRound ? view : S.turnOrder[S.turnIndex]);
  const mine = Object.entries(S.ownedByTile)
    .filter(([, o]) => o.owner === owner)
    .map(([k, o]) => [tiles[+k], o] as const)
    .sort(([a], [b]) => {
      const rank = (t: typeof a) => (t.type === 'investment' ? 1 : 0);
      const rankDiff = rank(a) - rank(b);
      if (rankDiff) return rankDiff;
      if (a.type === 'investment' && b.type === 'investment') {
        return investmentKinds.indexOf(a.kind) - investmentKinds.indexOf(b.kind) || a.i - b.i;
      }
      return a.i - b.i;
    });
  const n = mine.length;
  // Minimum 52px visible per card (108 - 56) so flag + at least 2 letters always remain legible.
  const overlap = n <= 6 ? 6 : Math.max(-56, Math.round(6 - (n - 6) * 10));
  const push = Math.max(10, -overlap + 6);

  useEffect(() => {
    const el = trackRef.current, row = rowRef.current;
    if (!el || !row) return;
    // Measure row.offsetWidth (+ 16px horizontal track padding) rather than el.scrollWidth so hover translateX never triggers false overflow.
    const contentWidth = () => row.offsetWidth + 16;
    const sync = () => setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < contentWidth() - 2 });
    const onWheel = (e: WheelEvent) => {
      if (contentWidth() <= el.clientWidth + 2) return;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      el.scrollLeft += d;
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', sync); el.removeEventListener('wheel', onWheel); ro.disconnect(); };
  }, [n, overlap]);

  if (!n) return null;
  const nudge = (dir: number) => trackRef.current?.scrollBy({ left: dir * 240, behavior: 'smooth' });
  const overflow = edges.left || edges.right;
  return (
    <div id="hand" className={overflow ? 'overflow' : undefined} style={{ '--overlap': `${overlap}px`, '--push': `${push}px` } as CSSProperties}>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.left} title={copy.scrollLeft} onClick={() => nudge(-1)}><Icon n="left" /></button>}
      <div className="hand-track" ref={trackRef}>
        <div className="hand-row" ref={rowRef}>
          {mine.map(([t, o]) => {
            const mono = t.type === 'city' && hasMonopoly(S, t, match);
            const rent = t.type === 'city' ? match.board.cityRent(t)[o.level] : null;
            const spVal = t.type === 'special-city' ? specialValue(t.id, o.level) : null;
            const invGroup = t.type === 'investment' ? tiles.filter((x) => x.kind === t.kind) : null;
            const invOwned = invGroup ? invGroup.filter((x) => S.ownedByTile[x.i]?.owner === owner).length : 0;
            return (
              <button
                key={t.i}
                type="button"
                className={`deed${o.mortgaged ? ' mort' : ''}${mono ? ' mono' : ''}`}
                style={{ '--tone': hex(t.color), '--hd-ink': inkOn(t.color) } as CSSProperties}
                onClick={() => lookAtTile(t.i)}
              >
                <div className="deed-hd">
                  <Flag tile={t.id} />
                  <span>{tileName(t.id, locale)}</span>
                </div>
                <div className="deed-bd">
                  {t.type === 'city' && (
                    <>
                      <div className="deed-k">{locale.regions[t.region]}</div>
                      <div className="deed-v">{money(rent!)}</div>
                      <div className="deed-pips"><Pips n={o.level} max={maxLevel(t) || 1} />{mono && <span className="deed-mono">{monopolyRentBadge}</span>}</div>
                      <div className="deed-val">{copy.deedValue(lotValue(t, o))}</div>
                    </>
                  )}
                  {t.type === 'special-city' && (
                    <>
                      <div className="deed-k"><Icon n="starSm" /> {copy.special}</div>
                      <div className="deed-v">{spVal}</div>
                      <div className="deed-pips"><Pips n={o.level} max={maxLevel(t) || 1} /></div>
                      <div className="deed-val">{copy.deedValue(lotValue(t, o))}</div>
                    </>
                  )}
                  {t.type === 'investment' && (
                    <>
                      <div className="deed-k">{locale.investments[t.kind].label}</div>
                      <div className="deed-v">{invOwned}/{invGroup!.length}</div>
                      <div className="deed-bar"><i style={{ width: `${(invOwned / invGroup!.length) * 100}%` }} /></div>
                      <div className="deed-val">{money(t.price)}</div>
                    </>
                  )}
                </div>
                {o.mortgaged && <div className="deed-mort">{copy.mortgageBadge}</div>}
              </button>
            );
          })}
        </div>
      </div>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.right} title={copy.scrollRight} onClick={() => nudge(1)}><Icon n="right" /></button>}
    </div>
  );
}

const CAMS = [['in', 'plus'], ['out', 'minus'], ['follow', 'focus'], ['map', 'globe']] as const;

export function Hud() {
  const live = useCell(hudLive);
  if (!live) return null;
  return (
    <div id="hud">
      <div id="top-hud">
        <Topbar />
        <Players />
        <Sysbar />
      </div>
      <TilePanel />
      <LogPanel />
      <AssetsSheet />
      <Actions />
      <DeedHand />
    </div>
  );
}

export function Tip() {
  const { tiles } = useMatch().board;
  const locale = useLocale(), { ui: copy } = locale;
  const t = useCell(hoveredTileTip);
  const tipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!t || !el) return;
    el.style.left = '0px';
    el.style.top = '0px';
    const w = el.offsetWidth, h = el.offsetHeight;
    const pad = 8, aboveGap = 14, sideRight = 56, sideLeft = 32;
    const aboveTop = t.y - h - aboveGap;
    let left: number, top: number;
    if (aboveTop >= pad) {
      // Place above the cursor hotspot (y=0 on our custom cursors) so enlarged OS pointers never cover the label.
      left = Math.max(pad, Math.min(t.x - w / 2, innerWidth - w - pad));
      top = aboveTop;
    } else {
      top = Math.max(pad, Math.min(t.y, innerHeight - h - pad));
      left = t.x + sideRight + w <= innerWidth - pad ? t.x + sideRight : Math.max(pad, t.x - w - sideLeft);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  });
  if (!t || !G.S) return null;
  const S = G.S, tile = tiles[t.tile], o = S.ownedByTile[t.tile], p = o && S.players[o.owner];
  return (
    <div id="tip" ref={tipRef} className="box">
      <b><Named tile={tile.id} /></b>{tile.type !== 'public' && <span className="tip-price">{money(tile.price)}</span>}
      {p && <><br /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b> {'\u00B7'} {locale.levels[o.level]}{o.mortgaged && copy.mortgageSuffix}</>}
    </div>
  );
}

export function Overlays() {
  const { toast } = useLocale();
  const ts = useCell(toasts), fs = useCell(floats), cs = useCell(cards), aside = useCell(cardsSetAside);
  return (
    <>
      <div id="toasts">{ts.map((t) => {
        const { tone, parts } = toast(t.data);
        return <div key={t.id} className={`toast box ${tone}`}><RichParts parts={parts} /></div>;
      })}</div>
      <div id="floats">{fs.map((f) => <div key={f.id} className={`float ${f.cls}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}</div>
      <div id="modals" hidden={aside}>{cs.map((c) => <Fragment key={c.key}>{c.node}</Fragment>)}</div>
    </>
  );
}

export function Narrow() {
  const { ui: copy } = useLocale();
  const fs = useCell(fullscreen);
  return (
    <div id="narrow">
      <div className="card box">
        <div className="hd"><span>{copy.widerScreen}</span></div>
        <div className="bd"><div className="note">{copy.widerScreenNote}</div></div>
        <div className="ft">{!fs && document.fullscreenEnabled && <button className="btn primary" onClick={() => fullscreen.set(true)}>{copy.fullscreenButton} <kbd>{copy.fullscreenKey}</kbd></button>}</div>
      </div>
    </div>
  );
}
