import type { CSSProperties } from 'react';
import { SPECIAL_CITY_SPEC, TILES, cityRent, maxLevel, type Tile } from '../../shared/data';
import { hasMonopoly, lotValue } from '../../shared/state';
import { useGame } from '../store';
import { money, specialValue, tileEffect, useLocale } from '../i18n';
import { hex } from '../render/art';
import { Face, Pips, RichParts, Rows } from './bits';

export function TileBody({ t, bare = false }: { t: Tile; bare?: boolean }) {
  const locale = useLocale(), { ui: copy, levels } = locale;
  const S = useGame(), o = S.ownedByTile[t.i], p = o && S.players[o.owner];
  const mono = hasMonopoly(S, t);
  return (
    <>
      {t.type === 'city' && (
        <>
          <Rows a={[[copy.price, money(t.price)], [copy.upgrade, money(t.upgradeCost)], [copy.lotValue, money(lotValue(t, o))]]} />
          <table className="tbl"><tbody>
            <tr><th>{copy.levelHeading}</th><th>{copy.rentHeading}</th></tr>
            {cityRent(t).map((v, i) => <tr key={i} className={o?.level === i ? 'cur' : ''}><td>{levels[i]}</td><td>{money(v)}</td></tr>)}
          </tbody></table>
          {mono && <div className="note"><RichParts parts={copy.monopolyRent()} /></div>}
        </>
      )}
      {t.type === 'special-city' && (
        <>
          <Rows a={[[copy.price, money(t.price)], [copy.upgrade, t.upgradeCost ? money(t.upgradeCost) : copy.notUpgradable], [copy.lotValue, money(lotValue(t, o))]]} />
          <div className="note">{tileEffect(t, locale)}</div>
          <table className="tbl"><tbody>
            <tr><th>{copy.levelHeading}</th><th>{copy.specialValue}</th></tr>
            {SPECIAL_CITY_SPEC[t.id].values.map((_, i) => <tr key={i} className={o?.level === i ? 'cur' : ''}><td>{levels[i]}</td><td>{specialValue(t.id, i)}</td></tr>)}
          </tbody></table>
        </>
      )}
      {t.type === 'investment' && (() => {
        const group = TILES.filter((x) => x.kind === t.kind), mine = o ? group.filter((x) => S.ownedByTile[x.i]?.owner === o.owner).length : 0;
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
        <div className="owner">
          {p ? <><Face color={p.color} /><b className="pl-ref" style={{ '--pc': hex(p.color) } as CSSProperties}>{p.name}</b></> : <span className="dim">{copy.unowned}</span>}
          <span style={{ flex: 1 }} />
          {o && <Pips n={o.level} max={maxLevel(t) || 1} />}
          {o?.mortgaged && <span className="pill red">{copy.mortgaged}</span>}
        </div>
      )}
    </>
  );
}
