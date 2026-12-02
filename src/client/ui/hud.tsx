import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import { INVEST, LEVEL_NAMES, REGIONS, SPECIAL, TILES, cityRent, depositInterest, maxLevel, type InvestKind } from '../../shared/data';
import { hasMonopoly, lotValue, maxRounds } from '../../shared/state';
import type { LogLine, Msg } from '../../shared/types';
import { leaveRoom } from '../controller';
import { playCashTick, playClockWarn } from '../audio';
import { send } from '../net';
import { outlineVar } from '../render/art';
import { CAM, focusTok, lookAtTile } from '../stage';
import { G, actionBtn, assetsOpen, cardHitAt, cards, cardsSetAside, cashEls, countdown, floats, fullscreen, hoveredTileTip, hudLive, lastRoll, logOpen, paused, selectedTile, session, statsOf, tileOpen, toasts, useCell, useGame, viewedPlayer, waitingFor } from '../store';
import { Die, Face, Flag, FullBtn, Icon, Named, Pips, Rich, SoundBtn, hex, inkOn, money, tileHead } from './bits';
import { openMenu, openRules } from './open';
import { TileBody } from './tile';

function Topbar() {
  const S = useGame(), last = maxRounds(S), p = useCell(paused);
  return (
    <header id="topbar" className="box">
      <div id="round">
        <span className="lbl">ROUND</span>
        <b>{S.round}</b>
        <span className="of">{last === Infinity ? '· ENDLESS' : `/ ${last}`}</span>
        {p && <span className="badge blue">PAUSED</span>}
      </div>
    </header>
  );
}

function Sysbar() {
  const S = useGame(), room = useCell(session).room, open = useCell(logOpen), me = G.myPlayer >= 0 ? S.players[G.myPlayer] : null;
  return (
    <div id="sysbar" className="box">
      <div id="camctl">
        {CAMS.map(([c, ic, title]) => <button key={c} className="btn sm ghost" data-cam={c} title={title} onClick={CAM[c]}><Icon n={ic} /></button>)}
      </div>
      <i className="dock-sep" />
      <div className="tools">
        <button className={`btn sm ghost${open ? ' lit' : ''}`} id="btn-log" title="Toggle Log" onClick={() => logOpen.set(!open)}><Icon n="log" /></button>
        <button className="btn sm ghost" id="btn-help" title="How to play" onClick={() => void openRules()}><Icon n="help" /></button>
        <button className="btn sm ghost" id="btn-menu" title="Menu" onClick={() => void openMenu(room!.code, leaveRoom, me && !me.bankruptRound && !S.over ? () => send({ t: 'bankrupt' }) : undefined)}><Icon n="menu" /></button>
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
      if (Math.abs(cash - at.current) >= 20) playCashTick();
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
    if (c?.player !== i || p) return;
    let lastSec = -1;
    const check = () => {
      const sec = Math.ceil((c.expiresAt - performance.now()) / 1000);
      if (sec >= 1 && sec <= 10 && sec !== lastSec) {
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
  const S = useGame(), p = S.players[i], s = statsOf(i), v = useRoll(p.cash), room = useCell(session).room;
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
      <div className="face-wrap">
        <Face color={p.color} />
        {p.jail && <i className="jail-bars" title="In jail" />}
        {!!p.bankruptRound && <span className="out-stamp">OUT</span>}
      </div>
      <div className="p-main">
        <div className="nm">
          <span className="pl-title">{p.name}</span>
          <span className="tags">
            {i === G.myPlayer && <span className="badge gold">YOU</span>}
            {seat?.bot && <span className="tag-dim" title={`AI bot (${seat.botStrategy ?? 'rational'})`}>BOT</span>}
            {offline && <span className="badge dim">OFF</span>}
            {p.party && <span className="badge blue">PARTY</span>}
            {p.stay && <span className="badge blue">STAY</span>}
            {p.deposit && <span className="badge green" title={`Fixed deposit ${money(p.deposit.principal)} · ${p.deposit.termRounds} rounds`}>DEP</span>}
          </span>
        </div>
        <div className="cash" ref={(c) => { cashEls[i] = c; }}>{money(v)}</div>
      </div>
      <div className="p-stats">
        <div className="worth" title="Total net worth"><Icon n="star" />{money(s.netWorth)}</div>
        <div className="sub">
          <span title="Cities"><Icon n="city" />{s.cities}</span>
          <span title="Investments"><Icon n="brief" />{s.investments}</span>
          {s.mortgaged > 0 && <span title="Mortgaged"><Icon n="lock" />{s.mortgaged}</span>}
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
  const sel = useCell(selectedTile);
  if (sel < 0) return <div className="empty">Click any tile to inspect it.<br />Hover for a quick look.</div>;
  const t = TILES[sel], hd = tileHead(t);
  return (
    <>
      <div className="hd" style={{ '--tone': hex(hd.tone), color: hd.ink, margin: '-10px -10px 10px' } as CSSProperties}><span>{hd.title}</span><small>{hd.sub}</small></div>
      <div className="bd" style={{ padding: 0, overflow: 'visible' }}><TileBody t={t} /></div>
    </>
  );
}

function TilePanel() {
  const open = useCell(tileOpen), sel = useCell(selectedTile);
  if (!open) {
    const t = sel >= 0 ? TILES[sel] : null;
    return (
      <button type="button" id="tile-tab" className="fold-tab box" title="Show Tile Inspector" onClick={() => tileOpen.set(true)}>
        {t ? <><Flag name={t.name} z={1} /><span>{t.name}</span></> : <><Icon n="city" /><span>TILE</span></>}
        <Icon n="right" />
      </button>
    );
  }
  return (
    <aside id="tile-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="city" />TILE</span>
        <button type="button" className="panel-fold" title="Collapse tile panel" onClick={() => tileOpen.set(false)}><Icon n="left" /></button>
      </div>
      <div id="pane-tile" className="pane"><TilePane /></div>
    </aside>
  );
}

// Only the signed amounts of a cash line are tinted: the unsigned ones ("paid … $500", "($1,000 + $50 interest)") have no single direction.
const SIGNED_MONEY = /([+-]\$[\d,]+)/;
const LogText = ({ m }: { m: Msg }) => <>{m.map((seg, k) => typeof seg !== 'string' ? <Rich key={k} m={[seg]} z={1} /> : seg.split(SIGNED_MONEY).map((part, j) => j % 2 ? <b key={`${k}.${j}`} className={part[0] === '+' ? 'good' : 'bad'}>{part}</b> : part))}</>;

// Newest first, as `S.log` is, with a heading per round.
function Log() {
  const rounds: { round: number; lines: LogLine[] }[] = [];
  for (const line of useGame().log) {
    const last = rounds[rounds.length - 1];
    if (last?.round === line.round) last.lines.push(line); else rounds.push({ round: line.round, lines: [line] });
  }
  return (
    <div id="pane-log" className="pane">
      {rounds.map((r) => (
        <div className="log-round" key={r.round}>
          <div className="log-hd">ROUND {r.round}</div>
          {r.lines.map((l) => <div className="logline" key={l.id}><LogText m={l.message} /></div>)}
        </div>
      ))}
    </div>
  );
}

function LogPanel() {
  const open = useCell(logOpen);
  if (!open) {
    return (
      <button type="button" id="log-tab" className="fold-tab box" title="Show Log" onClick={() => logOpen.set(true)}>
        <Icon n="left" /><Icon n="log" /><span>LOG</span>
      </button>
    );
  }
  return (
    <aside id="log-panel" className="dock-panel box">
      <div className="panel-hd">
        <span className="panel-title"><Icon n="log" />LOG</span>
        <button type="button" className="panel-fold" title="Collapse log" onClick={() => logOpen.set(false)}><Icon n="right" /></button>
      </div>
      <Log />
    </aside>
  );
}

function AssetsSheet() {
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
  const mine = Object.entries(S.ownedByTile).filter(([, o]) => o.owner === pi).map(([k, o]) => [TILES[+k], o] as const);
  const keys = [...new Set(mine.map(([t]) => t.region || 'inv'))];
  const total = Math.max(1, p.cash + st.deposit + st.propertyValue);
  const cashPct = (Math.max(0, p.cash) / total) * 100;
  const depPct = (st.deposit / total) * 100;
  const lotPct = (st.propertyValue / total) * 100;
  return (
    <>
      <div id="assets-backdrop" onClick={() => assetsOpen.set(false)} />
      <section id="assets-sheet" className="box" style={{ '--pc': hex(p.color) } as CSSProperties}>
        <div className="as-hd">
          <div className="as-who">
            <div className="face-wrap"><Face color={p.color} />{p.jail && <i className="jail-bars" />}{!!p.bankruptRound && <span className="out-stamp">OUT</span>}</div>
            <div className="as-title">
              <b>{p.name}</b>
              <span className="tags">
                {pi === G.myPlayer && <span className="badge gold">YOU</span>}
                {seat?.bot && <span className="tag-dim">BOT</span>}
                {p.jail && <span className="badge">JAIL</span>}
              </span>
            </div>
          </div>
          <div className="as-worth"><Icon n="star" /><b>{money(st.netWorth)}</b></div>
          <button type="button" className="panel-fold" title="Close portfolio" onClick={() => assetsOpen.set(false)}><Icon n="close" /></button>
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
            <span><i className="dot b-cash" />CASH <b className="gold">{money(p.cash)}</b></span>
            <span><i className="dot b-dep" />DEPOSIT <b className="good">{money(st.deposit)}</b></span>
            <span><i className="dot b-lot" />LOTS <b>{money(st.propertyValue)}</b></span>
          </div>
          {p.deposit && <div className="note">Fixed deposit {money(p.deposit.principal)}: pays {money(p.deposit.principal + depositInterest(p.deposit.principal, p.deposit.termRounds))} in {p.deposit.placedRound + p.deposit.termRounds - S.round} round{p.deposit.placedRound + p.deposit.termRounds - S.round === 1 ? '' : 's'}.</div>}
        </div>
        <div className="as-body">
          {!mine.length ? <div className="empty">No properties yet.</div> : (
            <div className="as-grid">
              {keys.map((k) => {
                const items = mine.filter(([t]) => (t.region || 'inv') === k);
                const mono = k !== 'inv' && items.some(([t]) => hasMonopoly(S, t));
                return (
                  <div className="as-grp" key={k}>
                    <div className="as-grp-hd">
                      <span>{(k === 'inv' ? 'INVESTMENTS' : REGIONS[k][0]).toUpperCase()}</span>
                      {mono && <span className="deed-mono">×1.3</span>}
                    </div>
                    <div className="as-list">
                      {items.map(([t, o]) => (
                        <div className="item" key={t.i} data-tile={t.i} onClick={() => { lookAtTile(t.i); assetsOpen.set(false); }}>
                          <span className="sw" style={{ background: hex(t.color), ...outlineVar(t.color) }} />
                          <Flag name={t.name} />
                          <span className="grow">{t.name}</span>
                          {o.mortgaged && <span className="pill red">MORT</span>}
                          {t.type !== 'invest' && <Pips n={o.level} max={maxLevel(t) || 1} />}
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
  const S = useGame();
  const chip = useCell(lastRoll), btn = useCell(actionBtn), aside = useCell(cardsSetAside), waiting = useCell(waitingFor), who = waiting >= 0 ? S.players[waiting] : null;
  const me = G.myPlayer, spectating = me >= 0 && !S.over && !!S.players[me].bankruptRound;
  return (
    <footer id="actions">
      {chip && <div className="dice-chip box"><Die v={chip[0]} /><Die v={chip[1]} /><span>= {chip[0] + chip[1]}</span></div>}
      {btn && <button className="btn big primary" onClick={btn.click}>{btn.label}{btn.spaceShortcut && <> <kbd>SPACE</kbd></>}</button>}
      {aside && <button className="btn big primary" onClick={() => cardsSetAside.set(false)}>SHOW CARD <kbd>SPACE</kbd></button>}
      {(spectating || who) && (
        <div className="status-row">
          {spectating && <div className="status-chip box">OUT IN ROUND {S.players[me].bankruptRound} · WATCHING</div>}
          {who && <div className="status-chip box">WAITING FOR <b className="pl-ref" style={{ '--pc': hex(who.color) } as CSSProperties}>{who.name}</b></div>}
        </div>
      )}
    </footer>
  );
}

function DeedHand() {
  const S = useGame(), sel = useCell(selectedTile), view = useCell(viewedPlayer);
  const trackRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const meLive = G.myPlayer >= 0 && !S.players[G.myPlayer]?.bankruptRound;
  const owner = meLive ? G.myPlayer : (view >= 0 && !S.players[view]?.bankruptRound ? view : S.turnOrder[S.turnIndex]);
  const mine = Object.entries(S.ownedByTile)
    .filter(([, o]) => o.owner === owner)
    .map(([k, o]) => [TILES[+k], o] as const)
    .sort(([a], [b]) => {
      const rank = (t: typeof a) => (t.type === 'invest' ? 1 : 0);
      return rank(a) - rank(b) || a.i - b.i;
    });
  const n = mine.length;
  // Minimum 52px visible per card (108 - 56) so flag + at least 2 letters always remain legible.
  const overlap = n <= 6 ? 6 : Math.max(-56, Math.round(6 - (n - 6) * 10));
  const push = Math.max(10, -overlap + 6);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const sync = () => setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 2) return;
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
    <div id="hand" style={{ '--overlap': `${overlap}px`, '--push': `${push}px` } as CSSProperties}>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.left} title="Scroll left" onClick={() => nudge(-1)}><Icon n="left" /></button>}
      <div className="hand-track" ref={trackRef}>
        <div className="hand-row">
          {mine.map(([t, o]) => {
            const mono = t.type === 'city' && hasMonopoly(S, t);
            const rent = t.type === 'city' ? cityRent(t)[o.level] : null;
            const spVal = t.type === 'special' ? SPECIAL[t.name].levels[o.level] : null;
            const invGroup = t.type === 'invest' ? TILES.filter((x) => x.kind === t.kind) : null;
            const invOwned = invGroup ? invGroup.filter((x) => S.ownedByTile[x.i]?.owner === owner).length : 0;
            return (
              <button
                key={t.i}
                type="button"
                className={`deed${o.mortgaged ? ' mort' : ''}${mono ? ' mono' : ''}${sel === t.i ? ' sel' : ''}`}
                style={{ '--tone': hex(t.color), '--hd-ink': inkOn(t.color) } as CSSProperties}
                onClick={() => lookAtTile(t.i)}
              >
                <div className="deed-hd">
                  <Flag name={t.name} z={1} />
                  <span>{t.name}</span>
                </div>
                <div className="deed-bd">
                  {t.type === 'city' && (
                    <>
                      <div className="deed-k">{REGIONS[t.region!][0]}</div>
                      <div className="deed-v">{money(rent!)}</div>
                      <div className="deed-pips"><Pips n={o.level} max={maxLevel(t) || 1} />{mono && <span className="deed-mono">×1.3</span>}</div>
                      <div className="deed-val">VAL {money(lotValue(t, o))}</div>
                    </>
                  )}
                  {t.type === 'special' && (
                    <>
                      <div className="deed-k"><Icon n="star" /> SPECIAL</div>
                      <div className="deed-v">{spVal}</div>
                      <div className="deed-pips"><Pips n={o.level} max={maxLevel(t) || 1} /></div>
                      <div className="deed-val">VAL {money(lotValue(t, o))}</div>
                    </>
                  )}
                  {t.type === 'invest' && (
                    <>
                      <div className="deed-k">{INVEST[t.kind as InvestKind].label}</div>
                      <div className="deed-v">{invOwned}/{invGroup!.length}</div>
                      <div className="deed-bar"><i style={{ width: `${(invOwned / invGroup!.length) * 100}%` }} /></div>
                      <div className="deed-val">{money(t.price)}</div>
                    </>
                  )}
                </div>
                {o.mortgaged && <div className="deed-mort">MORT</div>}
              </button>
            );
          })}
        </div>
      </div>
      {overflow && <button type="button" className="hand-arrow" disabled={!edges.right} title="Scroll right" onClick={() => nudge(1)}><Icon n="right" /></button>}
    </div>
  );
}

const CAMS = [['in', 'plus', 'Zoom in (or mouse wheel)'], ['out', 'minus', 'Zoom out (or mouse wheel)'], ['follow', 'focus', 'Focus on current player'], ['map', 'globe', 'Whole board']] as const;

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
  const t = useCell(hoveredTileTip);
  if (!t || !G.S) return null;
  const S = G.S, tile = TILES[t.tile], o = S.ownedByTile[t.tile], p = o && S.players[o.owner];
  const left = Math.round(Math.min(t.x + 18, innerWidth - 282)), top = Math.round(Math.min(t.y + 18, innerHeight - 140));
  return (
    <div id="tip" className="box" style={{ left, top }}>
      <b><Named name={tile.name} /></b>{tile.type !== 'public' && <span className="tip-price">{money(tile.price)}</span>}
      {p && <><br /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b> {'\u00B7'} {LEVEL_NAMES[o.level]}{o.mortgaged && ` \u00B7 MORT.`}</>}
    </div>
  );
}

export function Overlays() {
  const ts = useCell(toasts), fs = useCell(floats), cs = useCell(cards), aside = useCell(cardsSetAside);
  return (
    <>
      <div id="toasts">{ts.map((t) => <div key={t.id} className={`toast box ${t.tone}`}><Rich m={t.message} z={1} /></div>)}</div>
      <div id="floats">{fs.map((f) => <div key={f.id} className={`float ${f.cls}`} style={{ left: f.x, top: f.y }}>{f.text}</div>)}</div>
      <div id="modals" hidden={aside}>{cs.map((c) => <Fragment key={c.key}>{c.node}</Fragment>)}</div>
    </>
  );
}

export function Narrow() {
  const fs = useCell(fullscreen);
  return (
    <div id="narrow">
      <div className="card box">
        <div className="hd"><span>WIDER SCREEN NEEDED</span></div>
        <div className="bd"><div className="note">AroundWorld is made for a wide screen. Widen the window or go fullscreen, or play on a wider display.</div></div>
        <div className="ft">{!fs && document.fullscreenEnabled && <button className="btn primary" onClick={() => fullscreen.set(true)}>FULLSCREEN <kbd>F</kbd></button>}</div>
      </div>
    </div>
  );
}
