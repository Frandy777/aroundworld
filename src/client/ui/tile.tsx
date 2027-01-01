import type { CSSProperties } from 'react';
import { specialCitySpecFor } from '../../shared/balance';
import type { Tile } from '../../shared/catalog';
import { lotValue } from '../../shared/state';
import { cityRentsOf, useGame, useMatch } from '../store';
import { money, percent, specialValue, tileEffect, useLocale } from '../i18n';
import { hex } from '../render/art';
import { Face, Pips, Rows } from './bits';

export function TileBody({ t, bare = false }: { t: Tile; bare?: boolean }) {
  const locale = useLocale(), { ui: copy, levels } = locale;
  const S = useGame(), o = S.ownedByTile[t.i], p = o && S.players[o.owner];
  const match = useMatch(), { board, balance } = match;
  const rent = cityRentsOf(t);
  return (
    <>
      {rent && (
        <>
          <Rows a={[[copy.price, money(t.price)], [copy.upgrade, money(t.upgradeCost)], [copy.lotValue, money(lotValue(t, o))]]} />
          <table className={rent.monopoly ? 'tbl mono' : 'tbl'}><tbody>
            <tr>
              <th>{copy.levelHeading}</th>
              <th>
                {rent.monopoly && <span className="rent-bonus">+{percent(balance.city.monopolyRentBonus)}</span>}
                {copy.rentHeading}
              </th>
            </tr>
            {rent.rents.map((v, i) => (
              <tr key={i} className={o?.level === i ? 'cur' : ''}>
                <td>{levels[i]}</td>
                <td><span>{money(v)}</span></td>
              </tr>
            ))}
          </tbody></table>
        </>
      )}
      {t.type === 'special-city' && (
        <>
          <Rows a={[[copy.price, money(t.price)], [copy.upgrade, t.upgradeCost ? money(t.upgradeCost) : copy.notUpgradable], [copy.lotValue, money(lotValue(t, o))]]} />
          <div className="note">{tileEffect(t, locale)}</div>
          <table className="tbl"><tbody>
            <tr><th>{copy.levelHeading}</th><th>{copy.specialValue}</th></tr>
            {specialCitySpecFor(balance)[t.id].values.map((_, i) => <tr key={i} className={o?.level === i ? 'cur' : ''}><td>{levels[i]}</td><td><span>{specialValue(t.id, i, match)}</span></td></tr>)}
          </tbody></table>
        </>
      )}
      {t.type === 'investment' && (() => {
        const group = board.tiles.filter((x) => x.kind === t.kind), mine = o ? group.filter((x) => S.ownedByTile[x.i]?.owner === o.owner).length : 0;
        return (
          <>
            <Rows a={[[copy.price, money(t.price)], [copy.group, copy.tileCount(group.length)]]} />
            <div className="note">{tileEffect(t, locale)}</div>
            {o && <><div className="row"><span>{copy.owns(p!.name)}</span><b>{mine} / {group.length}</b></div><div className="bar"><i style={{ width: `${(mine / group.length) * 100}%` }} /></div></>}
          </>
        );
      })()}
      {t.type === 'public' && <div className="note">{tileEffect(t, locale)}</div>}
      {!bare && t.type !== 'public' && (
        <div className={p ? 'owner owned' : 'owner'} style={p ? ({ '--pc': hex(p.color) } as CSSProperties) : undefined}>
          {p ? <><Face color={p.color} /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b></> : <span className="dim">{copy.unowned}</span>}
          <span style={{ flex: 1 }} />
          {o && <Pips n={o.level} max={board.maxLevel(t) || 1} />}
          {o?.mortgaged && <span className="pill red">{copy.mortgaged}</span>}
        </div>
      )}
    </>
  );
}
