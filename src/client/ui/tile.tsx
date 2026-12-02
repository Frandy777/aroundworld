import type { CSSProperties } from 'react';
import { CASINO_EFFECTS, INVEST, LEVEL_NAMES, MONOPOLY_RENT_BONUS, PUBLIC, SPECIAL, TILES, cityRent, maxLevel, percent, type InvestKind, type PublicKind, type Tile } from '../../shared/data';
import { hasMonopoly, lotValue } from '../../shared/state';
import { useGame } from '../store';
import { Face, Pips, Rows, hex, money } from './bits';

const effectText = (t: Tile) => (t.type === 'special' ? SPECIAL[t.name].effect : t.type === 'invest' ? INVEST[t.kind as InvestKind].effect : t.kind === 'casino' ? CASINO_EFFECTS[t.variant!] : PUBLIC[t.kind as PublicKind].effect);

export function TileBody({ t, bare = false }: { t: Tile; bare?: boolean }) {
  const S = useGame(), o = S.ownedByTile[t.i], p = o && S.players[o.owner];
  const mono = hasMonopoly(S, t);
  return (
    <>
      {t.type === 'city' && (
        <>
          <Rows a={[['Price', money(t.price)], ['Upgrade', money(t.upgradeCost)], ['Lot value', money(lotValue(t, o))]]} />
          <table className="tbl"><tbody>
            <tr><th>LEVEL</th><th>RENT</th></tr>
            {cityRent(t).map((v, i) => <tr key={i} className={o?.level === i ? 'cur' : ''}><td>{LEVEL_NAMES[i]}</td><td>{money(v)}</td></tr>)}
          </tbody></table>
          {mono && <div className="note">Region monopoly achieved: <b className="gold">+{percent(MONOPOLY_RENT_BONUS)} rent</b>.</div>}
        </>
      )}
      {t.type === 'special' && (
        <>
          <Rows a={[['Price', money(t.price)], ['Upgrade', t.upgradeCost ? money(t.upgradeCost) : 'Not upgradable'], ['Lot value', money(lotValue(t, o))]]} />
          <div className="note">{effectText(t)}</div>
          <table className="tbl"><tbody>
            <tr><th>LEVEL</th><th>X</th></tr>
            {SPECIAL[t.name].levels.map((v, i) => <tr key={i} className={o?.level === i ? 'cur' : ''}><td>{LEVEL_NAMES[i]}</td><td>{v}</td></tr>)}
          </tbody></table>
        </>
      )}
      {t.type === 'invest' && (() => {
        const group = TILES.filter((x) => x.kind === t.kind), mine = o ? group.filter((x) => S.ownedByTile[x.i]?.owner === o.owner).length : 0;
        return (
          <>
            <Rows a={[['Price', money(t.price)], ['Group', `${group.length} tiles`]]} />
            <div className="note">{effectText(t)}</div>
            {o && <><div className="row"><span>{p!.name} owns</span><b>{mine} / {group.length}</b></div><div className="bar"><i style={{ width: `${(mine / group.length) * 100}%` }} /></div></>}
          </>
        );
      })()}
      {t.type === 'public' && <div className="note">{effectText(t)}</div>}
      {!bare && t.type !== 'public' && (
        <div className="owner">
          {p ? <><Face color={p.color} /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b></> : <span className="dim">Unowned</span>}
          <span style={{ flex: 1 }} />
          {o && <Pips n={o.level} max={maxLevel(t) || 1} />}
          {o?.mortgaged && <span className="pill red">MORTGAGED</span>}
        </div>
      )}
    </>
  );
}
