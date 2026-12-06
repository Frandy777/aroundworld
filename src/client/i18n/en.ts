import {
  BALANCE, CASINO_BET_STEP, CASINO_MIN_BET, CHOKEPOINT_TOLLS, DEPOSIT_MAX_ROUNDS, DEPOSIT_MIN_ROUNDS, DEPOSIT_STEP,
  STOCK_EXCHANGE_DIVIDEND, FORCED_MORTGAGE_RATE, MEDIA_ORGANIZATION_NEWS_BONUS, MILITARY_STRIKE_FEE, MONOPOLY_RENT_BONUS,
  MORTGAGED_BUYOUT_RATE,
  NIGHTCLUB_FEE, OIL_COMPANY_PASS_BONUS, PRISON_ISLAND_JAIL_BONUS, PUBLIC_COLORS,
  START_CASH, START_LAND_BONUS, START_PASS_BONUS, TAX_FLAT_CITY_RATE, TAX_FLAT_INVESTMENT_RATE,
  TAX_PERCENTAGE_CASH_RATE, TAX_PERCENTAGE_DEPOSIT_RATE, TILES, TRANSPORT_COMPANY_RENTS, VOLUNTARY_MORTGAGE_RATE, depositRate, luckyCasinoPayout, stakesCasinoPayout,
} from '../../shared/data';
import type { BonusTrigger, CashReason, NewsEffect } from '../../shared/types';
import { money, percent } from './format';
import type { LocaleCatalog, RichPart, RichText, Tone } from './types';

const P = (player: number): RichPart => ({ k: 'player', player });
const name = (player: number): RichPart => ({ k: 'player', player, plain: true });
const T = (tile: number, bold = false): RichPart => ({ k: 'tile', tile, bold });
const B = (text: string): RichPart => ({ k: 'bold', text });
const M = (amount: number): RichPart => ({ k: 'signedMoney', amount });

function m(strings: TemplateStringsArray, ...values: (RichPart | RichText)[]): RichText {
  const parts: RichPart[] = [];
  strings.forEach((text, index) => {
    if (text) parts.push(text);
    const value = values[index];
    if (value === undefined) return;
    if (typeof value === 'string' || 'k' in value) parts.push(value);
    else parts.push(...value);
  });
  return parts;
}

const tileName = (tile: number) => tiles[TILES[tile].id];

const tiles: LocaleCatalog['tiles'] = {
  start: 'START', wellington: 'Wellington', canberra: 'Canberra', sydney: 'Sydney',
  jakarta: 'Jakarta', singapore: 'Singapore', 'strait-of-malacca': 'Strait of Malacca', 'kuala-lumpur': 'Kuala Lumpur',
  casino: 'Casino', bangkok: 'Bangkok', nightclub: 'Nightclub', hanoi: 'Hanoi',
  hkex: 'HKEX', 'hong-kong': 'Hong Kong', shenzhen: 'Shenzhen', cscec: 'CSCEC',
  taipei: 'Taipei', 'news-agency': 'News Agency', shanghai: 'Shanghai', 'china-railway': 'China Railway',
  beijing: 'Beijing', tokyo: 'Tokyo', osaka: 'Osaka', seoul: 'Seoul',
  'west-sea-base': 'West Sea Base', pyongyang: 'Pyongyang', jail: 'Jail', vladivostok: 'Vladivostok',
  yekaterinburg: 'Yekaterinburg', moscow: 'Moscow', 'saint-petersburg': 'Saint Petersburg', warsaw: 'Warsaw',
  prague: 'Prague', vienna: 'Vienna', budapest: 'Budapest', bank: 'Bank',
  berlin: 'Berlin', zurich: 'Zurich', vinci: 'VINCI', paris: 'Paris',
  'tax-bureau': 'Tax Bureau', madrid: 'Madrid', bbc: 'BBC', london: 'London',
  lse: 'LSE', maersk: 'Maersk', copenhagen: 'Copenhagen', oslo: 'Oslo',
  'go-to-jail': 'Go To Jail', 'bering-strait': 'Bering Strait', ottawa: 'Ottawa', nasdaq: 'NASDAQ',
  'new-york': 'New York', washington: 'Washington', 'united-airlines': 'United Airlines', chicago: 'Chicago',
  'devils-island': "Devil's Island", 'san-francisco': 'San Francisco', 'las-vegas': 'Las Vegas', 'white-sands-base': 'White Sands Base',
  'area-51': 'Area 51', 'mexico-city': 'Mexico City', havana: 'Havana', 'san-jose': 'San José',
  'panama-canal': 'Panama Canal', bogota: 'Bogotá', pdvsa: 'PDVSA', 'buenos-aires': 'Buenos Aires',
  rio: 'Rio', brasilia: 'Brasília', pretoria: 'Pretoria', tunis: 'Tunis',
  djibouti: 'Djibouti', cairo: 'Cairo', jerusalem: 'Jerusalem', 'damascus-base': 'Damascus Base',
  'abu-dhabi': 'Abu Dhabi', 'saudi-aramco': 'Saudi Aramco', dubai: 'Dubai', 'strait-of-hormuz': 'Strait of Hormuz',
  tehran: 'Tehran', islamabad: 'Islamabad', 'new-delhi': 'New Delhi', mumbai: 'Mumbai',
};

const regions: LocaleCatalog['regions'] = {
  oceania: 'Oceania', 'southeast-asia': 'Southeast Asia', china: 'China',
  'japan-korea': 'Japan & Korea', russia: 'Russia', 'eastern-europe': 'Eastern Europe',
  'western-europe': 'Western Europe', 'north-atlantic': 'North Atlantic', 'united-states': 'United States',
  'central-america': 'Central America', 'south-america': 'South America', africa: 'Africa',
  'middle-east': 'Middle East', 'south-asia': 'South Asia',
};
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format;
const { lucky, stakes } = BALANCE.casino;

const investments: LocaleCatalog['investments'] = {
  'transport-company': { label: 'Transport Co.', effect: `Players landing here pay ${TRANSPORT_COMPANY_RENTS.map(dollars).join(' / ')} when the owner holds 1 / 2 / 3 transport companies.` },
  'construction-company': { label: 'Construction Co.', effect: 'Owner may upgrade any city from empty land to Lv1 for free.' },
  'military-base': { label: 'Military Base', effect: `When the owner lands here, pay ${dollars(MILITARY_STRIKE_FEE)} to lower any city by 1 building level.` },
  chokepoint: { label: 'Chokepoint', effect: `Players passing or stopping here pay ${CHOKEPOINT_TOLLS.map(dollars).join(' / ')} when the owner holds 1 / 2 / 3 / 4 chokepoints.` },
  'oil-company': { label: 'Oil Co.', effect: `Owner earns ${dollars(OIL_COMPANY_PASS_BONUS)} whenever they pass this tile.` },
  'media-organization': { label: 'Media Organization', effect: `Whenever anyone triggers News, owner earns ${dollars(MEDIA_ORGANIZATION_NEWS_BONUS)}. When the owner triggers News, they may discard it and draw again.` },
  'prison-island': { label: 'Prison Island', effect: `When another player is jailed, owner earns ${dollars(PRISON_ISLAND_JAIL_BONUS)}. When the owner would be jailed, they may go to jail and earn ${dollars(PRISON_ISLAND_JAIL_BONUS)}, or waive jail without moving there.` },
};

const casinoEffects: LocaleCatalog['casinoEffects'] = {
  lucky: `Pick a number 1–6 and stake at least ${dollars(CASINO_MIN_BET.lucky)} on it: one die on the number pays bet × ${lucky.singleHitMultiplier} − ${dollars(lucky.singleHitFee)}, both pay bet × ${lucky.doubleHitMultiplier} − ${dollars(lucky.doubleHitFee)}. Up to 2 plays, each with a fresh bet. Two jackpots send you to jail.`,
  stakes: `Bet at least ${dollars(CASINO_MIN_BET.stakes)} in multiples of ${dollars(CASINO_BET_STEP)}. Each roll costs its bet and pays (total − ${stakes.basePips}) ÷ ${stakes.divisor} × (bet − ${dollars(stakes.fee)}), rounded to the nearest dollar. Up to 2 rolls. If both rolls show the same pair with a total above 7, you go to jail.`,
};

const specialCities: LocaleCatalog['specialCities'] = {
  'hong-kong': 'Charges players passing or stopping here X of their cash.',
  pyongyang: 'Owner pays X less rent on regular cities.',
  zurich: 'Whenever anyone gets money from the bank, owner earns X.',
  'new-york': 'Whenever anyone upgrades a city, owner earns X.',
  'las-vegas': 'Players stopping here roll the dice and pay the owner the total × X.',
  rio: 'Whenever anyone rolls doubles, owner earns X.',
  jerusalem: 'When the owner stops here, they roll the dice: every other player pays the total × X.',
  singapore: "Owner's rent income from regular cities +X.",
};

const publicEffects: LocaleCatalog['publicEffects'] = {
  start: START_PASS_BONUS === START_LAND_BONUS
    ? `Collect ${dollars(START_LAND_BONUS)} when you pass or stop here.`
    : `Collect ${dollars(START_PASS_BONUS)} when passing here, or ${dollars(START_LAND_BONUS)} when stopping here.`,
  jail: 'Jailed players are sent here and skip their next turn. Stopping here does not jail you. Jailed players collect no fees.',
  'go-to-jail': 'Stop here and you are sent to Jail.',
  'stock-exchange': `Stop here to collect (investments owned) × ${dollars(STOCK_EXCHANGE_DIVIDEND)} from the bank.`,
  'tax-bureau': `Pay the bank a tax. The first bureau charges (properties owned × ${dollars(TAX_FLAT_CITY_RATE)}) + (investments owned × ${dollars(TAX_FLAT_INVESTMENT_RATE)}); the second takes ${percent(TAX_PERCENTAGE_CASH_RATE)} of cash + ${percent(TAX_PERCENTAGE_DEPOSIT_RATE)} of any fixed deposit.`,
  casino: 'Try your luck with the dice. Beware of jail!',
  nightclub: `Pay ${dollars(NIGHTCLUB_FEE)} and stay here for one turn (effect does not repeat).`,
  bank: `Stop here to mortgage properties for ${VOLUNTARY_MORTGAGE_RATE === 1 ? 'their full lot value' : `${percent(VOLUNTARY_MORTGAGE_RATE)} of their lot value`}, or to place a fixed deposit.`,
  'news-agency': 'Stop here to trigger a random news event.',
  'area-51': 'Stop here and you are teleported to a random other tile, whose effect then applies. An event move: nothing on the way is passed.',
};

const rules: LocaleCatalog['rules'] = {
  goal: { label: 'GOAL', blocks: [
    { k: 'heading', text: 'THE GOAL' },
    { k: 'paragraph', parts: [`Buy cities and investments, collect rent, and push everyone else into bankruptcy. Everyone starts on START with ${money(START_CASH)}.`] },
    { k: 'heading', text: 'TURN ORDER' },
    { k: 'paragraph', parts: ['Each player rolls two dice. The ', B('lower'), ' total goes first. Ties re-roll.'] },
    { k: 'heading', text: 'HOW IT ENDS' },
    { k: 'list', items: [
      [B('Limited rounds:'), ' ranked by total assets (cash + deposits + lot value of unmortgaged properties). If only one player is left, they win early.'],
      [B('Endless:'), ' last player standing wins. Rank follows bankruptcy order.'],
    ] },
  ] },
  turn: { label: 'TURN', blocks: [
    { k: 'heading', text: 'YOUR TURN' },
    { k: 'list', items: [
      [B('1. Redeem'), " (optional): pay a mortgaged property's full lot value to restore it."],
      [B('2. Roll'), ' two dice.'],
      [B('3. Move'), ' tile by tile. Passing START or a chokepoint can trigger effects.'],
      [B('4. Stop'), ' on the target tile and resolve it.'],
    ] },
    { k: 'paragraph', parts: [B('Doubles:'), ' rolling the same number on both dice lets you roll again after resolving the tile, within the same turn. Three doubles in a row send you straight to jail.'] },
    { k: 'paragraph', parts: [B('Normal moves'), ' pass every tile on the way. ', B('Event moves'), ' (news, jail, Area 51) jump straight to the target.'] },
  ] },
  cities: { label: 'CITIES', blocks: [
    { k: 'heading', text: 'REGULAR CITIES' },
    { k: 'list', items: [
      [`Rent: ${BALANCE.city.rentRatios.map(percent).join(' / ')} of price (empty, Lv 1, Lv 2, Lv 3).`],
      [`Upgrade cost: ${percent(BALANCE.city.upgradeCostRatio)} of price. Lot value: price + paid upgrade costs.`],
      ['Own a whole region: ', B(`+${percent(MONOPOLY_RENT_BONUS)} rent`), '. Special cities do not count.'],
    ] },
    { k: 'heading', text: 'SPECIAL CITIES' },
    { k: 'paragraph', parts: ['Eight landmark cities with unique passive effects such as taxing passers-by, boosting rent or paying out on dice doubles.'] },
  ] },
  debt: { label: 'DEBT', blocks: [
    { k: 'heading', text: 'MORTGAGE' },
    { k: 'paragraph', parts: [`You cannot mortgage by choice — only when you can't pay (each property pays ${percent(FORCED_MORTGAGE_RATE)} of its lot value), or at the Bank (${percent(VOLUNTARY_MORTGAGE_RATE)} of lot value). Mortgaged properties stop working: no rent, no upgrades, no effects. Redeeming one costs its full lot value.${MORTGAGED_BUYOUT_RATE > 0 ? ` Another player landing on it may pay the bank ${MORTGAGED_BUYOUT_RATE}× its lot value to buy it out unmortgaged.` : ''}`] },
    { k: 'heading', text: 'FIXED DEPOSIT' },
    { k: 'paragraph', parts: [`At the Bank, lock cash away in ${money(DEPOSIT_STEP)} increments for ${DEPOSIT_MIN_ROUNDS}–${DEPOSIT_MAX_ROUNDS} rounds: the rate per round is term × ${percent(BALANCE.deposit.rateSlopeBps / 10000)} + ${percent(depositRate(0))}. One deposit at a time, no auto-renew. Only a settlement you can't pay withdraws it early — principal back, no interest.`] },
    { k: 'heading', text: 'BANKRUPTCY' },
    { k: 'paragraph', parts: ['If cash + deposit + what mortgaging raises cannot cover a debt, you are out. The creditor only receives what you could raise.'] },
    { k: 'heading', text: 'JAIL' },
    { k: 'paragraph', parts: ['Jailed players skip their next turn and collect no fees. Stopping on the Jail tile does not jail you.'] },
  ] },
  tiles: { label: 'TILES', blocks: [
    { k: 'heading', text: 'INVESTMENTS' },
    { k: 'paragraph', parts: ['Transport Co., Construction Co., Military Base, Chokepoints, Oil Co., Media Organization and Prison Island. Chokepoint tolls and transport company rents scale with the number of tiles of that kind held by the owner.'] },
    { k: 'heading', text: 'PUBLIC TILES' },
    { k: 'list', items: [
      [B('START:'), START_PASS_BONUS === START_LAND_BONUS
        ? ` collect ${money(START_LAND_BONUS)} passing or stopping.`
        : ` collect ${money(START_PASS_BONUS)} passing or ${money(START_LAND_BONUS)} stopping.`],
      [B('Exchanges:'), ` investments owned × ${money(STOCK_EXCHANGE_DIVIDEND)}.`],
      [B('Tax Bureau:'), ` properties × ${money(TAX_FLAT_CITY_RATE)} + investments × ${money(TAX_FLAT_INVESTMENT_RATE)} (1st); ${percent(TAX_PERCENTAGE_CASH_RATE)} of cash + ${percent(TAX_PERCENTAGE_DEPOSIT_RATE)} of deposit (2nd).`],
      [B('Casino:'), ' gamble on the dice — certain rolls can send you to jail.'],
      [B('Nightclub:'), ` pay ${money(NIGHTCLUB_FEE)}, stay one turn.`],
      [B('Bank:'), ` mortgage at ${percent(VOLUNTARY_MORTGAGE_RATE)} of lot value, or place a fixed deposit.`],
      [B('News Agency:'), ' draw a random news event.'],
      [B('Area 51:'), ' get teleported to a random other tile, and its effect applies.'],
    ] },
  ] },
  controls: { label: 'CONTROLS', blocks: [
    { k: 'heading', text: 'CAMERA' },
    { k: 'list', items: [
      ['Left-drag pans the board; right-drag rotates, and Ctrl / Cmd / Shift + left-drag does too (for trackpads). The wheel or a pinch zooms; W A S D or the arrow keys pan.'],
      ['Touch: one finger pans, two fingers pinch to zoom and twist to rotate.'],
      ['Camera buttons at the bottom right: + and - zoom, the target jumps to the current player, the globe shows the whole board.'],
    ] },
    { k: 'heading', text: 'KEYBOARD' },
    { k: 'list', items: [
      ['Space / Enter presses the green button of the top card (or the action bar): roll, end turn, OK. BUY and UPGRADE always need a click.'],
      ['Esc closes menus and dialogs; on a game card it hides the card to show the board (same as VIEW BOARD) — Esc again brings it back. F toggles fullscreen.'],
    ] },
    { k: 'heading', text: 'MENU' },
    { k: 'paragraph', parts: ['The ? button in the top bar opens this guide; the menu button next to it holds auto-focus on the current player, HD-2D lighting and fullscreen.'] },
  ] },
};

function storyText<K extends NewsEffect['k']>(kind: K, render: (effect: Extract<NewsEffect, { k: K }>) => string) {
  const matches = (effect: NewsEffect): effect is Extract<NewsEffect, { k: K }> => effect.k === kind;
  return (effect: NewsEffect) => matches(effect) ? render(effect) : '';
}

const assetText = (event: string, owners: string) =>
  storyText('assetCash', ({ amount }) => `${event} ${owners} ${amount > 0 ? 'gain' : 'lose'} ${money(Math.abs(amount))}.`);
const weatherText = storyText('weather', (effect) => `Players in ${effect.regions.map((region) => regions[region]).join(' / ')} move half steps next turn.`);
const nobodyPassed = 'Nobody was in your way this turn.';

const news: LocaleCatalog['news'] = {
  lostWallet: { title: 'Lost Wallet', text: 'You found an unclaimed wallet on the street.' },
  scratchCard: { title: 'Scratch Card Win', text: 'Your scratch card just hit the jackpot!' },
  investmentIncentive: { title: 'Investment Incentive', text: 'New policy: gain $50 × investments owned.' },
  distantWill: { title: "Distant Relative's Will", text: 'A long-lost relative left you an inheritance.' },
  insuranceAdjustment: { title: 'Insurance Adjustment', text: 'Insurance premiums went up this year.' },
  luxuryScam: { title: 'Luxury Scam', text: 'That designer bag was a fake. Ouch.' },
  hushMoney: { title: 'Hush Money', text: 'Keeping a scandal quiet is not cheap.' },
  homeRepairs: { title: 'Home Repairs', text: 'Lose $10 × the sum of your building levels.' },
  oilDiscovery: { title: 'Oil Discovery', text: assetText('A new oil field comes in.', 'Oil company owners') },
  greenEnergy: { title: 'Green Energy', text: assetText('The green shift hits oil.', 'Oil company owners') },
  touristSeason: { title: 'Tourist Season', text: assetText('Visitors flood in.', 'Transport company owners') },
  offSeason: { title: 'Off-Season', text: assetText('Travel slumps.', 'Transport company owners') },
  cargoPeak: { title: 'Cargo Peak', text: assetText('Shipping is booming.', 'Chokepoint owners') },
  piracy: { title: 'Piracy', text: assetText('Pirates raid the lanes.', 'Chokepoint owners') },
  buildingBoom: { title: 'Building Boom', text: assetText('Cranes fill the skyline.', 'Construction company owners') },
  housingBubble: { title: 'Housing Bubble', text: assetText('The housing bubble bursts.', 'Construction company owners') },
  armsRace: { title: 'Arms Race', text: assetText('Defence budgets soar.', 'Military base owners') },
  tensions: { title: 'Tensions', text: assetText('A costly standoff.', 'Military base owners') },
  laborStrike: { title: 'Labor Strike', text: storyText('assetCash', ({ amount }) => `Walkouts hit chokepoints, transport, construction and oil. Their owners lose ${money(-amount)}.`) },
  weddingBells: { title: 'Wedding Bells', text: storyText('collectAll', ({ amount }) => `Collect ${money(amount)} from every other player.`) },
  grandBanquet: { title: 'Grand Banquet', text: storyText('payAll', ({ amount }) => `Pay every other player ${money(amount)}.`) },
  pickpocket: { title: 'Pickpocket', text: storyText('passedPlayers', ({ amount, count }) => count ? `You brushed past other players on the way. Collect ${money(amount)} from each.` : nobodyPassed) },
  hustler: { title: 'Hustler', text: storyText('passedPlayers', ({ amount, count }) => count ? `A hustler spotted you. Pay ${money(-amount)} to each player you passed.` : nobodyPassed) },
  findersKeepers: { title: 'Finders Keepers', text: storyText('payNearestBehind', ({ amount, hasTarget }) => hasTarget ? `Pay ${money(amount)} to the nearest player behind you.` : 'There is nobody behind you.') },
  olympicFever: { title: 'Olympic Fever', text: storyText('tileFee', ({ tile, amount }) => `Players standing on ${tileName(tile)} lose ${money(amount)}.`) },
  visaCrackdown: { title: 'Visa Crackdown', text: storyText('regionFee', ({ region, amount }) => `Players standing in ${regions[region]} lose ${money(amount)}.`) },
  studyTour: { title: 'Study Tour', text: storyText('tileFee', ({ tile, amount }) => `Players on ${tileName(tile)} pay ${money(amount)} to its owner.`) },
  buyOneGetOne: { title: 'Buy One, Get One', text: 'Take another turn right away.' },
  worldTour: { title: 'World Tour', text: 'Your next move goes backward (no pass effects).' },
  hotDestination: { title: 'Hot Destination', text: storyText('jumpPlace', ({ tile }) => `Move to ${tileName(tile)} and stop there.`) },
  homecoming: { title: 'Homecoming', text: storyText('homecoming', ({ fee }) => `Transport company owners move to START and stop, then pay ${money(fee)}.`) },
  shoddyConstruction: { title: 'Shoddy Construction', text: 'Construction company owners lower one regular city by 1 level.' },
  courtMartial: { title: 'Court Martial', text: 'Military base owners go to jail.' },
  straitStandoff: { title: 'Strait Standoff', text: 'Chokepoint owners stay put for a turn.' },
  fuelSurplus: { title: 'Fuel Surplus', text: 'Cheap fuel: oil company owners move 3 extra steps next turn.' },
  windsOfChange: { title: 'Winds of Change', text: 'BBC / Devil’s Island owners move 1-12 tiles forward or back.' },
  bodySwap: { title: 'Body Swap', text: 'Swap places with another player (no landing effect).' },
  waitForMe: { title: 'Wait for Me', text: 'Move up to 3 tiles toward the nearest player, then they move up to 3 toward you. If you meet, the moving stops.' },
  blindDate: { title: 'Blind Date', text: 'Before your next move, other players passing your tile stop there instead.' },
  runningMan: { title: 'Running Man', text: 'Move to 1 tile ahead of the nearest player in front of you.' },
  severeCold: { title: 'Severe Cold', text: weatherText },
  heatWave: { title: 'Heat Wave', text: weatherText },
  gale: { title: 'Gale', text: weatherText },
  heavyRain: { title: 'Heavy Rain', text: weatherText },
};

const level = (level: number) => `Lv ${level}`;
const tileList = (tiles: readonly number[]): RichText => tiles.flatMap((tile, index) => index ? [', ', T(tile)] : [T(tile)]);
const newsDrawn = (id: keyof typeof news) => m`News: ${B(news[id].title)}`;

function bonusTrigger(trigger: BonusTrigger): RichText {
  switch (trigger.k) {
    case 'bankMoney': return m`${P(trigger.player)} got money from the bank`;
    case 'doubles': return m`${P(trigger.player)} rolled doubles`;
    case 'news': return m`${P(trigger.player)} triggered News`;
    case 'jail': return m`${P(trigger.player)} went to jail`;
    case 'upgrade': return m`${P(trigger.player)} upgraded ${T(trigger.tile, true)}`;
  }
}

function cashReason(r: CashReason): RichText {
  switch (r.k) {
    case 'startPass': return ['passed START'];
    case 'startLand': return ['landed on START'];
    case 'devCash': return ['DEV: set cash'];
    case 'oilCompanyPass': return m`passed ${T(r.tile, true)}`;
    case 'chokepointToll': return m`toll at ${T(r.tile, true)}`;
    case 'hongKongLevy': return m`${T(r.tile, true)} levy`;
    case 'propertyBuy': return m`bought ${T(r.tile, true)}`;
    case 'propertyBuyout': return m`bought out ${T(r.tile, true)}`;
    case 'cityRent': case 'transportCompanyRent': return m`rent at ${T(r.tile, true)}`;
    case 'militaryStrikeFee': return m`strike on ${T(r.tile, true)}`;
    case 'stockExchangeDividend': return [`${tileName(r.tile)} dividend`];
    case 'taxFlat': case 'taxPercentage': case 'nightclub': return [tileName(r.tile)];
    case 'casinoBet': return [`${tileName(r.tile)} bet`];
    case 'propertyUpgrade': return m`upgraded ${T(r.tile, true)} to ${level(r.level)}`;
    case 'jerusalem': case 'lasVegas': return m`${T(r.tile, true)}: rolled ${String(r.diceSum)}`;
    case 'mortgage': return m`mortgaged ${tileList(r.tiles)}`;
    case 'redeem': return m`redeemed ${tileList(r.tiles)}`;
    case 'depositPlacement': return [`placed a ${r.termRounds}-round fixed deposit`];
    case 'depositEarly': return [`withdrew a ${r.termRounds}-round deposit early: no interest`];
    case 'depositMature': return [`${r.termRounds}-round deposit matured (${money(r.principal)} + ${money(r.interest)} interest)`];
    case 'bonus': return m`${T(r.tile, true)}: ${bonusTrigger(r.trigger)}`;
    case 'news': return newsDrawn(r.id);
    case 'casinoLuckyWin': return [`${tileName(r.tile)}: rolled ${r.dieA} & ${r.dieB} on ${r.pickedNumber}`];
    case 'casinoStakesWin': return [`${tileName(r.tile)}: rolled ${r.diceSum}`];
  }
}

const settlementSuffix = { partial: ' (part)', bankrupt: ' (bankrupt)' };

const log: LocaleCatalog['log'] = (e) => {
  switch (e.k) {
    case 'cash': return m`${P(e.player)} ${M(e.delta)} · ${cashReason(e.reason)}${e.mode ? settlementSuffix[e.mode] : ''}`;
    case 'transfer': return m`${P(e.payer)} paid ${P(e.recipient)} ${money(e.amount)} · ${cashReason(e.reason)}${e.mode ? settlementSuffix[e.mode] : ''}`;
    case 'gameStart': return ['Game started. Good luck!'];
    case 'turnStart': return m`${P(e.player)}'s turn`;
    case 'bankrupt': return m`${P(e.player)} went bankrupt`;
    case 'lowered': return m`${T(e.tile, true)} was lowered to ${level(e.level)}`;
    case 'tripleDoubles': return m`${P(e.player)} rolled doubles 3 times`;
    case 'stopAt': return m`${P(e.player)} stops at ${T(e.tile, true)}`;
    case 'freeUpgrade': return m`${P(e.player)} upgraded ${T(e.tile, true)} to ${level(e.level)}`;
    case 'jerusalemRoll': case 'lasVegasRoll': return m`${P(e.player)} rolled ${String(e.diceSum)} at ${T(e.tile, true)}`;
    case 'sentToJail': return m`${P(e.player)} was sent to jail`;
    case 'newsDrawn': return newsDrawn(e.id);
    case 'straitStandoff': return m`${P(e.player)} is held up at the straits`;
    case 'fuelSurplus': return m`${P(e.player)} will move 3 extra steps next turn`;
    case 'bodySwap': return m`${P(e.player)} swapped places with ${P(e.other)}`;
    case 'waitForMe': return m`${P(e.player)} and ${P(e.other)} ${e.met ? 'met' : 'moved toward each other'}`;
    case 'weatherSlow': return m`${P(e.player)} will move half steps next turn`;
  }
};

const toast = (parts: RichText, tone: Tone = '') => ({ parts, tone });
const skipped = { jail: 'is in jail', party: 'is partying', stay: 'is held up' };
const toastCopy: LocaleCatalog['toast'] = (e) => {
  switch (e.k) {
    case 'conceded': return toast(m`${name(e.player)} declared bankruptcy`, 'bad');
    case 'bonus': return toast(m`${T(e.tile)}: ${name(e.player)} earns ${money(e.amount)}`, 'good');
    case 'depositEarly': return toast(m`${name(e.player)} withdrew a deposit early (no interest)`, 'bad');
    case 'forcedMortgage': return toast(m`${name(e.player)} must mortgage every property to pay ${money(e.amount)}`, 'bad');
    case 'depositPlacement': return toast(m`${P(e.player)} deposited ${money(e.principal)} for ${String(e.termRounds)} rounds`, 'good');
    case 'forfeited': return toast(m`${name(e.player)} left the game`, 'bad');
    case 'depositMature': return toast(m`${P(e.player)}'s deposit matured: +${money(e.amount)}`, 'good');
    case 'skip': return toast(m`${name(e.player)} ${skipped[e.reason]}: turn skipped`, 'bad');
    case 'tripleDoubles': return toast(m`${name(e.player)} rolled doubles 3 times!`, 'bad');
    case 'doubles': return toast(m`${name(e.player)} rolled doubles: roll again!`, 'good');
    case 'devDraw': return toast([`DEV: next draws ${e.draws.join(', ') || 'by chance'}`]);
    case 'blindDate': return toast(m`${name(e.player)} stops to meet ${name(e.other)}`);
    case 'startPass': return toast(m`${name(e.player)} passed START: +${money(e.amount)}`, 'good');
    case 'oilCompanyPass': return toast(m`${T(e.tile)}: +${money(e.amount)}`, 'good');
    case 'chokepointToll': return toast(m`Toll at ${T(e.tile)}: -${money(e.amount)}`, 'bad');
    case 'hongKongLevy': return toast(m`${T(e.tile)} levy: -${money(e.amount)}`, 'bad');
    case 'buy': return toast(m`${name(e.player)} bought ${T(e.tile)}`, 'good');
    case 'buyout': return toast(m`${name(e.player)} bought out ${name(e.from)}'s mortgaged ${T(e.tile)}`, 'good');
    case 'upgrade': return toast(m`${T(e.tile)} upgraded to ${level(e.level)}`, 'good');
    case 'mortgagedLot': return toast(m`${T(e.tile)} is mortgaged: no fee`);
    case 'jailedOwner': return toast(m`${name(e.player)} is in jail: no fee`);
    case 'militaryStrike': return toast(m`${name(e.player)} paid ${money(e.fee)}: ${T(e.tile)} is lowered`, 'bad');
    case 'jerusalemRoll': return toast(m`${T(e.tile)}: rolled ${String(e.diceSum)}, every other player pays ${money(e.fee)}`, 'good');
    case 'lasVegasRoll': return toast(m`${T(e.tile)}: rolled ${String(e.diceSum)}, pays ${money(e.fee)}`, 'bad');
    case 'bail': return toast(m`${name(e.player)} waived jail`);
    case 'sentToJail': return toast(m`${name(e.player)} goes to JAIL!`, 'bad');
    case 'startLand': return toast([`Landed on START: +${money(e.amount)}`], 'good');
    case 'stockExchangeDividend': return toast([`${tileName(e.tile)}: +${money(e.amount)}`], 'good');
    case 'taxFlat': case 'taxPercentage': return toast([`${tileName(e.tile)}: -${money(e.amount)}`], 'bad');
    case 'nightclub': return toast([`${tileName(e.tile)}: -${money(e.amount)} & party`], 'bad');
    case 'teleport': return toast(m`${tileName(e.tile)}: teleported to ${T(e.to)}`);
  }
};

const pick: LocaleCatalog['pick'] = (player, { context, rule }) => {
  const sub = m`${name(player)} · optional`;
  switch (context.reason) {
    case 'forcedMortgage': return {
      title: 'MORTGAGE TO PAY', sub: m`${name(player)} owes ${money(rule.k === 'raise' ? rule.need : 0)}`, tone: 0x3b7bd9,
      hint: `You can't afford this. Mortgage properties to cover it: each pays ${FORCED_MORTGAGE_RATE === 0.5 ? 'half' : percent(FORCED_MORTGAGE_RATE) + ' of'} its lot value.`,
      label: 'MORTGAGE & PAY', summary: 'You receive',
    };
    case 'redeem': return {
      title: 'REDEEM PROPERTIES?', sub, tone: 0x2d7d6f,
      hint: 'Pay the full lot value to bring a property back to life. Skipping is fine.', label: 'REDEEM', skip: 'SKIP', summary: 'You receive',
    };
    case 'bankMortgage': return {
      title: 'BANK', sub: context.hasDepositStep ? [...sub, ' · 1/2'] : sub, tone: PUBLIC_COLORS.bank,
      hint: VOLUNTARY_MORTGAGE_RATE === 1 ? 'Mortgage properties for their full lot value. Redeeming costs the same.'
        : `Mortgage properties for ${percent(VOLUNTARY_MORTGAGE_RATE)} of their lot value. Redeeming costs the full lot value.`,
      label: 'MORTGAGE', skip: context.hasDepositStep ? 'NEXT' : 'LEAVE', summary: 'You receive',
    };
    case 'militaryStrike': return {
      title: 'MILITARY BASE', sub, tone: TILES[context.tile].color, hint: `Pay ${money(context.fee)} to bring any city down by 1 level.`,
      label: `LOWER FOR ${money(context.fee)}`, skip: 'SKIP', summary: 'Pick a city',
    };
    case 'shoddyConstruction': return {
      title: 'SHODDY CONSTRUCTION', sub: [name(player)], tone: 0xb13e53, hint: 'A building fails inspection. Choose one of your cities to lower by 1 level.',
      label: 'LOWER IT', summary: 'Pick a city',
    };
    case 'bodySwap': return {
      title: 'BODY SWAP', sub: [name(player)], tone: 0x9c5fd0, hint: 'Choose a player to trade places with.', label: 'SWAP', summary: 'Pick a player',
    };
  }
};

const confirm: LocaleCatalog['confirm'] = (player, { context }) => ({
  title: "DEVIL'S ISLAND", sub: [name(player)], tone: TILES[context.tile].color,
  body: [`You own Devil's Island. Go to jail and earn ${money(context.bonus)}, or waive jail without moving to the Jail tile?`],
  yes: 'WAIVE JAIL', no: `JAIL (+${money(context.bonus)})`,
});

const notice: LocaleCatalog['notice'] = ({ player, owed, raised, creditor }) => ({
  title: 'BANKRUPT!', sub: [name(player)], tone: 0xb13e53, label: 'OH NO...',
  body: m`${name(player)} owes ${money(owed)} but can only raise ${money(raised)} (cash + deposit + mortgage value). ${creditor === null ? 'The bank takes everything.' : m`${name(creditor)} receives what can be raised.`}`,
});

const ordinals = ['1ST', '2ND', '3RD', '4TH'] as const;
const ui: LocaleCatalog['ui'] = {
  pageTitle: 'AroundWorld - Pixel Monopoly', language: 'LANGUAGE', switchLanguageTooltip: 'Switch language', settings: 'SETTINGS',
  viewBoard: 'VIEW BOARD', gotIt: 'GOT IT', ok: 'OK',
  skip: 'SKIP', leave: 'LEAVE', cancel: 'CANCEL',
  howToPlay: 'HOW TO PLAY', helpTooltip: 'How to play', rulesSubtitle: 'AroundWorld rules',
  news: 'NEWS', drawAgain: 'DRAW AGAIN', keep: 'KEEP',
  newsRedraw: 'You own the BBC tile: keep this story, or throw it away and draw again.', selectedRaises: 'Selected raises', stillToPay: 'Still to pay',
  covered: 'Covered', cost: 'Cost', cashLeft: 'Cash left',
  fixedDeposit: 'FIXED DEPOSIT', max: 'MAX', ratePerRound: 'Rate per round',
  interestAtMaturity: 'Interest at maturity', orderTitle: 'WHO GOES FIRST?', orderSubtitle: 'Lowest total moves first',
  letsGo: 'LET’S GO', orderNote: 'Everyone rolls two dice. The LOWEST total goes first. Ties re-roll automatically.', youWin: 'YOU WIN!',
  gameOver: 'GAME OVER', mainMenu: 'MAIN MENU', playAgain: 'PLAY AGAIN',
  you: 'YOU', luckyCasino: 'LUCKY CASINO', stakesCasino: 'HIGH STAKES CASINO',
  luckySubtitle: 'Bet on a number', stakesSubtitle: 'Bet, roll, cash out', cashOut: 'CASH OUT',
  goToJail: 'GO TO JAIL', collect: 'COLLECT', allIn: 'ALL IN',
  pickNumber: 'Pick your number!', feelingLucky: 'Feeling lucky?', jackpotJail: 'Two jackpots! Off to jail!',
  repeatPairJail: 'Same pair twice! Straight to jail!', round: 'ROUND', endlessRound: '· ENDLESS',
  paused: 'PAUSED', menuTooltip: 'Menu', inJail: 'In jail',
  out: 'OUT', off: 'OFF', party: 'PARTY',
  stay: 'STAY', depositBadge: 'DEP', netWorth: 'Total net worth',
  cities: 'Cities', investments: 'Investments', mortgagedTooltip: 'Mortgaged',
  chooseTile: 'Click any tile to inspect it.', hoverTile: 'Hover for a quick look.', specialCityTooltip: 'Special city',
  showTile: 'Show Tile Inspector', tile: 'TILE',
  collapseTile: 'Collapse tile panel', showLog: 'Show Log', log: 'LOG',
  collapseLog: 'Collapse log', bot: 'BOT', jail: 'JAIL',
  closePortfolio: 'Close portfolio', cash: 'CASH', deposit: 'DEPOSIT',
  lots: 'LOTS', earned: 'EARNED', noProperties: 'No properties yet.', investmentsHeading: 'INVESTMENTS',
  mortgageBadge: 'MORT', mortgageSuffix: ' · MORT.', space: 'SPACE',
  showCard: 'SHOW CARD', scrollLeft: 'Scroll left', scrollRight: 'Scroll right',
  special: 'SPECIAL', widerScreen: 'WIDER SCREEN NEEDED', widerScreenNote: 'AroundWorld is made for a wide screen. Widen the window or go fullscreen, or play on a wider display.',
  fullscreenButton: 'FULLSCREEN', fullscreenKey: 'F', rollDice: 'ROLL DICE',
  endTurn: 'END TURN', exitFullscreenTooltip: 'Exit fullscreen (F)', fullscreenTooltip: 'Fullscreen (F)',
  muteSound: 'Mute sound (M)', unmuteSound: 'Unmute sound (M)', soundVolume: 'SOUND VOLUME',
  mute: 'MUTE', publicTile: 'Public tile', price: 'Price',
  upgrade: 'Upgrade', lotValue: 'Lot value', levelHeading: 'LEVEL',
  rentHeading: 'RENT', specialValue: 'X', notUpgradable: 'Not upgradable',
  group: 'Group', unowned: 'Unowned', mortgaged: 'MORTGAGED',
  joinRoom: 'JOIN ROOM', createRoom: 'CREATE ROOM', enterRoomCode: 'Enter the room number',
  roomCapacity: 'Up to 4 players', back: 'BACK', join: 'JOIN', spectate: 'SPECTATE',
  create: 'CREATE', roomNumber: 'ROOM NUMBER', roomPlaceholder: '000000',
  yourName: 'YOUR NAME', defaultName: 'Leave empty for a default name', gameName: 'AroundWorld',
  logoAround: 'AROUND', logoWorld: 'WORLD',
  titleHint: 'Drag: pan \u00a0|\u00a0 Right-drag: rotate \u00a0|\u00a0 Wheel: zoom', version: 'AROUNDWORLD v0.1', waitingPlayer: 'Waiting for a player...',
  addBot: '+ BOT', host: 'HOST', offline: 'OFFLINE',
  remove: 'REMOVE', copied: 'COPIED!', lobby: 'LOBBY',
  extraPlayerNeeded: 'NEED 1 MORE PLAYER', startGame: 'START GAME', waitingHost: 'WAITING FOR HOST',
  copyCode: 'COPY CODE', copyLink: 'COPY LINK', gameSetup: 'GAME SETUP',
  copySpectateLink: 'COPY SPECTATE LINK', spectators: 'Spectators', allow: 'ALLOW', spectatorsOff: 'OFF',
  spectatingLobby: 'Watching as a spectator', spectatingMode: 'SPECTATING',
  gameModeLabel: 'Game mode', roundsLabel: 'Rounds', startingCash: 'Starting cash',
  disconnected: 'DISCONNECTED', quitTitle: 'QUIT TO TITLE?', quit: 'QUIT TO TITLE',
  quitNote: "You forfeit the game. Everything you own goes back to the bank and you can't come back to this room.", menu: 'MENU', resume: 'RESUME',
  autoFocus: 'Auto-focus on current player', fullscreen: 'Fullscreen', forfeit: 'FORFEIT',
  bankruptTitle: 'GO BANKRUPT?', bankrupt: 'GO BANKRUPT', bankruptNote: 'Everything you own goes back to the bank and you are out of the game. You stay in the room and can keep watching.',
  preview: 'PREVIEW', previewInvalid: 'Invalid card preview', devFocus: 'FOCUS',
  devStrike: 'STRIKE', devLook: 'LOOK', devStageOnly: 'STAGE ONLY',
  devCamera: 'CAMERA', devFit: 'FIT', devReset: 'RESET',
  devOrbit: 'ORBIT', devTime: 'TIME OF DAY', devPause: 'PAUSE',
  devLive: 'LIVE', devAnimation: 'ANIMATION', devAudio: 'AUDIO',
  devTarget: 'TARGET', devTeleport: 'TELEPORT', devMove: 'MOVE',
  devLand: 'LAND', devDeed: 'DEED', devGive: 'GIVE',
  devClear: 'CLEAR', devSet: 'SET', devRoom: 'ROOM',
  devPauseGame: 'PAUSE GAME', devDraws: 'NEXT DRAWS (dice, news card #...)', devSample: 'SAMPLE',
  devShow: 'SHOW', devJson: 'JSON', dev: 'DEV',
  devQuick: 'QUICK 4P',
  priceAction: (mode, price) => `${mode === 'buy' ? 'BUY' : mode === 'upgrade' ? 'UPGRADE' : 'BUYOUT'} ${money(price)}`,
  buyoutNote: () => `This property is mortgaged (no rent). Pay the bank ${MORTGAGED_BUYOUT_RATE}× its lot value to buy it out unmortgaged, keeping its current level.`,
  depositSubtitle: (step) => step ? `Bank · ${step.join('/')}` : 'Bank',
  depositAction: (principal) => `DEPOSIT ${money(principal)}`,
  depositNote: () => `Lock cash away for ${DEPOSIT_MIN_ROUNDS}–${DEPOSIT_MAX_ROUNDS} rounds: it cannot be spent until it matures. A settlement you cannot pay withdraws the principal early, without interest.`,
  roundCount: (rounds) => `${rounds} ROUNDS`,
  depositPayout: (rounds) => `Payout after ${rounds} rounds`,
  resultPlayers: (count) => `${count} players`,
  resultOut: (round) => `You went out in round ${round}`,
  resultRank: (rank, count) => `You finished ${ordinals[rank]} of ${count}`,
  bankruptRound: (round) => `BANKRUPT R${round}`,
  casinoRoll: (bet) => `ROLL ${money(bet)}`,
  casinoRollAgain: (bet) => `ROLL AGAIN ${money(bet)}`,
  casinoBet: (bet) => `BET ${money(bet)}`,
  casinoNote: (variant, stake) => variant === 'lucky'
    ? `Pick a number 1–6 and bet on it (min ${money(CASINO_MIN_BET.lucky)}): one die on it pays ${money(luckyCasinoPayout(stake, 1))}, both pay ${money(luckyCasinoPayout(stake, 2))}. Up to 2 plays. Two jackpots = JAIL.`
    : `Place a bet (min ${money(CASINO_MIN_BET.stakes)}, in multiples of ${money(CASINO_BET_STEP)}). Each roll costs your bet and pays based on the total: a 7 pays ${money(stakesCasinoPayout(stake, 7))}, a 12 pays ${money(stakesCasinoPayout(stake, 12))}. Up to 2 rolls. Same pair twice with a total above 7 = JAIL.`,
  jackpot: (number, gain) => `JACKPOT! Double ${number} = +${money(gain)}`,
  casinoHit: (number, gain) => m`One ${String(number)}: ${M(gain)}`,
  casinoMiss: (number) => `No ${number}!`,
  casinoTotal: (total, net) => m`Total ${String(total)}: ${M(net)}`,
  roundHeading: (round) => `ROUND ${round}`,
  roundLimit: (round) => `/ ${round}`,
  depositTooltip: (principal, rounds) => `Fixed deposit ${money(principal)} · ${rounds} rounds`,
  portfolioDeposit: (principal, payout, remainingRounds) => `Fixed deposit ${money(principal)}: pays ${money(payout)} in ${remainingRounds} round${remainingRounds === 1 ? '' : 's'}.`,
  spectating: (round) => `OUT IN ROUND ${round} · WATCHING`,
  spectatorCount: (count) => `${count} WATCHING`,
  waitingFor: (player) => m`WAITING FOR ${P(player)}`,
  deedValue: (value) => `VAL ${money(value)}`,
  monopolyRent: () => m`Region monopoly achieved: ${{ k: 'bold', text: `+${percent(MONOPOLY_RENT_BONUS)} rent`, tone: 'gold' }}.`,
  tileCount: (count) => `${count} tiles`,
  owns: (player) => `${player} owns`,
  joiningRoom: (code) => `Joining room ${code}`,
  switchBot: (hint) => `${hint} — click to switch`,
  lobbyPlayers: (count, max) => `PLAYERS ${count} / ${max}`,
  room: (code) => `Room ${code}`,
  debugTile: (index, name, variant) => `${index} ${name}${variant ? ` (${ui.debugCasino[variant]})` : ''}`,
  debugCameraReadout: (zoom, fit, lod, elevation) => `z ${zoom.toFixed(2)} · fit ${fit.toFixed(2)} · ${lod} · ${Math.round(elevation)}°`,
  stepSpeed: (speed) => `${speed}x`,
  casinoTally: { bets: 'Bets', won: 'Won', net: 'Net' },
  ordinals,
  camera: { in: 'Zoom in (or mouse wheel)', out: 'Zoom out (or mouse wheel)', follow: 'Focus on current player', map: 'Whole board' },
  debugAudio: {
    CLICK: 'CLICK', PRIMARY: 'PRIMARY', DANGER: 'DANGER', 'STEP+': 'STEP+', 'STEP-': 'STEP-',
    HOVER: 'HOVER', SELECT: 'SELECT', 'CARD+': 'CARD+', 'CARD-': 'CARD-', VOL: 'VOL', DICE: 'DICE',
    DOUBLES: 'DOUBLES', HOP: 'HOP', TELE: 'TELE', BUY: 'BUY', UP1: 'UP1', UP3: 'UP3', MORT: 'MORT',
    REDEEM: 'REDEEM', GAIN: 'GAIN', LOSS: 'LOSS', TURN: 'TURN', WARN: 'WARN', IMPACT: 'IMPACT',
    NEWS: 'NEWS', JACKPOT: 'JACKPOT', JAIL: 'JAIL', OUT: 'OUT', WIN: 'WIN', END: 'END',
  },
  debugSamples: { notice: 'notice', news: 'news', deed: 'deed', pick: 'pick', confirm: 'confirm', deposit: 'deposit' },
  debugLods: ['far', 'mid', 'near'],
  debugCasino: { lucky: 'lucky', stakes: 'stakes' },
  stepDuration: (seconds) => `+${seconds}s`,
  debugTabs: { scene: 'SCENE', game: 'GAME', cards: 'CARDS' },
  debugStatus: {
    none: ['NO GAME', 'Start one with QUICK 4P.'],
    plain: ['NOT DEV', 'This room is not a dev room.'],
    wait: ['WAITING', 'Wait for your ROLL DICE.'],
    go: ['READY', 'Commands run before the roll.'],
  },
};

export const en: LocaleCatalog = {
  ui, tiles, regions, investments, specialCities, publicEffects, casinoEffects, levels: ['Empty', 'Lv 1', 'Lv 2', 'Lv 3'], level,
  news, newsCategories: { money: 'MONEY', asset: 'ASSET', players: 'PLAYERS', position: 'POSITION', action: 'ACTION', weather: 'WEATHER' },
  newsText(card) {
    const { text } = news[card.id];
    return typeof text === 'string' ? text : text(card.effect);
  },
  log, toast: toastCopy, pick, confirm, notice, rules,
  connection: {
    'no-room': 'Room not found', full: 'Room is full', started: 'The game has already started', busy: 'No room available',
    'spectators-disabled': 'The host has turned off spectating', 'spectators-full': 'All spectator spots are taken',
    cancelled: 'Cancelled', replaced: 'You joined this room from another tab', closed: 'The room was closed',
    unreachable: 'Cannot reach the server', lost: 'Connection lost',
  },
  bots: {
    rational: { label: 'RATIONAL', hint: 'Balanced, value-driven play' },
    averse: { label: 'CAUTIOUS', hint: 'Keeps a safe cash reserve' },
    gambler: { label: 'GAMBLER', hint: 'Bold bets and high-risk plays' },
    shark: { label: 'SHARK', hint: 'Targets the leader aggressively' },
  },
  modes: { limited: 'LIMITED ROUNDS', endless: 'ENDLESS' },
};
