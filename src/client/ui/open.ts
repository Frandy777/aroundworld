import { createElement as h } from 'react';
import type { Answer, CasinoView, NewsCard as News, Notice, OrderPass, Player, Prompt, RankRow } from '../../shared/types';
import { reply } from '../asks';
import { playCardDeal } from '../audio';
import { cell, openCard, type Open } from '../store';
import { AlertCard, CasinoCard, ConfirmCard, DeedCard, DepositCard, MenuCard, NewsCard, NoticeCard, OrderCard, PickCard, ResultsCard, RulesCard } from './dialogs';

export const openRules = () => openCard<string>((close) => h(RulesCard, { close })).done;
export const openAlert = (title: string, text: string) => openCard((close) => h(AlertCard, { title, text, close })).done;
export const openNotice = (n: Notice) => openCard((close) => h(NoticeCard, { n, close }));
export const openNews = (c: News) => openCard((close) => h(NewsCard, { c, close }));

export function openAsk(id: number, player: number, p: Prompt, onAnswer?: (v: Answer) => void): Open<void> | null {
  if (p.k !== 'news' && p.k !== 'roll' && p.k !== 'casino') playCardDeal();
  switch (p.k) {
    case 'deed': return openCard(() => h(DeedCard, { id, p }));
    case 'pick': return openCard(() => h(PickCard, { id, player, p }));
    case 'confirm': return openCard(() => h(ConfirmCard, { id, player, p }));
    case 'deposit': return openCard(() => h(DepositCard, { id, p }));
    case 'news': return openCard((close) => h(NewsCard, { c: p.card, close, redraw: (again) => { onAnswer?.(again); reply(id, again); } }));
    default: return null;
  }
}

export const openOrder = (players: Player[], passes: OrderPass[], order: number[]) =>
  openCard((close) => h(OrderCard, { players, passes, order, close }));

export const openResults = (rank: RankRow[]) =>
  openCard<'menu' | 'again'>((close) => h(ResultsCard, { rank, close })).done;

export const openMenu = (quit: () => void, bankrupt?: () => void) =>
  openCard((close) => h(MenuCard, { quit, bankrupt, close, openRules, confirm: (action) => openCard<boolean>((close) => h(AlertCard, { action, close })).done }));

export function openCasino(view: CasinoView, ask: { id: number; mine: boolean } | null) {
  const ctl = { view: cell(view), ask: cell(ask) };
  return { ...ctl, card: openCard((close) => h(CasinoCard, { ctl, close })) };
}
