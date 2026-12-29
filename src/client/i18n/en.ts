import { depositRateFor, luckyCasinoPayoutFor, stakesCasinoPayoutFor } from '../../shared/balance';
import { PUBLIC_COLORS } from '../../shared/catalog';
import type { MatchRuntime } from '../../shared/match';
import type { BonusTrigger, CashReason, NewsEffect } from '../../shared/types';
import { money, percent } from './format';
import type { LocaleCatalog, RichPart, RichText, RuleBlock, Tone } from './types';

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

const tiles: LocaleCatalog['tiles'] = {
  start: 'START', wellington: 'Wellington', canberra: 'Canberra', sydney: 'Sydney',
  jakarta: 'Jakarta', singapore: 'Singapore', 'strait-of-malacca': 'Strait of Malacca', 'kuala-lumpur': 'Kuala Lumpur',
  casino: 'Casino', bangkok: 'Bangkok', nightclub: 'Nightclub', hanoi: 'Hanoi',
  hkex: 'HKEX', 'hong-kong': 'Hong Kong', shenzhen: 'Shenzhen', cscec: 'CSCEC',
  luck: 'Luck', taipei: 'Taipei', 'news-agency': 'News Agency', shanghai: 'Shanghai', 'china-railway': 'China Railway',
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

export function createEn({ board, balance }: MatchRuntime): LocaleCatalog {
  const { casino, city, deposit, economy, investment } = balance;
  const hasBank = board.kindAt('bank') >= 0;
  const hasSpecial = board.kindAt('special-city') >= 0;
  const hasLuck = board.kindAt('luck') >= 0;
  const tileName = (tile: number) => tiles[board.tiles[tile].id];
  const { lucky, stakes } = casino;
  const counts = (fees: readonly number[]) => fees.map((_, i) => i + 1).join(' / ');

  const investments: LocaleCatalog['investments'] = {
    'transport-company': { label: 'Transport Co.', effect: `Landing fee: ${investment.transportCompanyRents.map(dollars).join(' / ')} for ${counts(investment.transportCompanyRents)} owned.` },
    'construction-company': { label: 'Construction Co.', effect: 'Upgrade any empty city to Lv 1 for free.' },
    'military-base': { label: 'Military Base', effect: `On landing, pay ${dollars(investment.militaryStrikeFee)} to lower up to ${investment.militaryStrikeTargetsByCount.join('/')} cities by 1 level (matching bases owned) and collect ${percent(investment.militaryStrikeLootRate)} of their cumulative earnings. Free strike on purchase.` },
    chokepoint: { label: 'Chokepoint', effect: `Pass or land toll: ${investment.chokepointTolls.map(dollars).join(' / ')} for ${counts(investment.chokepointTolls)} owned.` },
    'oil-company': { label: 'Oil Co.', effect: `Owner earns ${dollars(investment.oilCompanyPassBonus)} on passing.` },
    'media-organization': { label: 'Media Organization', effect: `Earn ${dollars(investment.mediaOrganizationNewsBonus)} on any News; owner may redraw once.` },
    'prison-island': { label: 'Prison Island', effect: `Earn ${dollars(investment.prisonIslandJailBonus)} when others go to jail; owner may waive jail or serve for ${dollars(investment.prisonIslandJailBonus)}.` },
  };

  const casinoEffects: LocaleCatalog['casinoEffects'] = {
    lucky: `Pick 1–6 (min ${dollars(casino.minBet.lucky)}): 1 hit pays bet × ${lucky.singleHitMultiplier} − ${dollars(lucky.singleHitFee)}, 2 hits pay bet × ${lucky.doubleHitMultiplier} − ${dollars(lucky.doubleHitFee)}. Up to 2 plays; two jackpots = jail.`,
    stakes: `Min ${dollars(casino.minBet.stakes)} (${dollars(casino.betStep)} steps): pays (total − ${stakes.basePips}) ÷ ${stakes.divisor} × (bet − ${dollars(stakes.fee)}), rounded. Up to 2 rolls; same pair twice above 7 = jail.`,
  };

  const taxEffects: LocaleCatalog['taxEffects'] = {
    flat: `Pay bank: cities × ${dollars(economy.taxFlatCityRate)} + investments × ${dollars(economy.taxFlatInvestmentRate)}.`,
    percentage: `Pay bank: ${percent(economy.taxPercentageCashRate)} of cash${hasBank ? ` + ${percent(economy.taxPercentageDepositRate)} of deposit` : ''}.`,
  };

  const specialCities: LocaleCatalog['specialCities'] = {
    'hong-kong': 'Charges players passing or stopping here X of their cash.',
    pyongyang: 'Owner pays X less rent on regular cities.',
    zurich: 'Whenever anyone gets money from the bank, owner earns X.',
    'new-york': 'Whenever anyone upgrades a city, owner earns X.',
    'las-vegas': 'Players stopping here roll the dice and pay the owner the total × X.',
    rio: 'Whenever anyone rolls doubles, owner earns X.',
    jerusalem: 'Owner pays X less when buying or redeeming properties (excluding upgrades).',
    singapore: "Owner's rent income from regular cities +X.",
  };

  const publicEffects: LocaleCatalog['publicEffects'] = {
    start: economy.startPassBonus === economy.startLandBonus
      ? `Collect ${dollars(economy.startLandBonus)} on pass or stop.`
      : `Collect ${dollars(economy.startPassBonus)} passing, ${dollars(economy.startLandBonus)} stopping.`,
    jail: 'Jailed players skip next turn and collect no fees. Visiting is safe.',
    'go-to-jail': 'Sent straight to Jail.',
    'stock-exchange': `Dividend: investments owned × ${dollars(economy.stockExchangeDividend)}.`,
    'tax-bureau': 'Pay tax to the bank.',
    casino: 'Try your luck — watch out for jail!',
    nightclub: `Pay ${dollars(economy.nightclubFee)} and stay one turn.`,
    bank: `Mortgage at ${economy.voluntaryMortgageRate === 1 ? 'full lot value' : `${percent(economy.voluntaryMortgageRate)} of lot value`}, or place a deposit.`,
    luck: 'Draw a random Luck card.',
    'news-agency': 'Draw a random news card.',
    'area-51': 'Teleport to a random tile and trigger it.',
  };

  const investmentNames = {
    'transport-company': 'Transport', 'construction-company': 'Construction', 'military-base': 'Military Base',
    chokepoint: 'Chokepoint', 'oil-company': 'Oil', 'media-organization': 'Media', 'prison-island': 'Prison Island',
  };
  const investmentList = (Object.keys(investments) as (keyof typeof investments)[])
    .filter((kind) => board.kindAt(kind) >= 0).map((kind) => investmentNames[kind]).join(', ');
  const rules: LocaleCatalog['rules'] = {
    goal: { label: 'GOAL', blocks: [
      { k: 'heading', text: 'THE GOAL' },
      { k: 'paragraph', parts: [`Buy properties, collect rent, and outlast everyone. Start on START with ${money(economy.startCash)}.`] },
      { k: 'heading', text: 'TURN ORDER' },
      { k: 'paragraph', parts: ['Roll two dice: ', B('lowest'), ' total goes first. Ties re-roll.'] },
      { k: 'heading', text: 'WINNING' },
      { k: 'list', items: [
        [B('Limited rounds:'), ` highest total assets (cash + ${hasBank ? 'deposit + ' : ''}unmortgaged lot value). Last survivor wins early.`],
        [B('Endless:'), ' last player standing wins.'],
      ] },
    ] },
    turn: { label: 'TURN', blocks: [
      { k: 'heading', text: 'YOUR TURN' },
      { k: 'list', items: [
        [B('1. Redeem'), ' (optional): restore mortgaged lots at full lot value.'],
        [B('2. Roll & move'), ': passing START or chokepoints triggers effects.'],
        [B('3. Resolve'), ': trigger the tile you land on.'],
      ] },
      { k: 'paragraph', parts: [B('Doubles:'), ' roll again after resolving. Three doubles in a row = Jail.'] },
      { k: 'paragraph', parts: [B('Teleports:'), ` ${hasLuck ? 'Luck' : 'News'}, Jail, and Area 51 jump straight there with no pass effects.`] },
    ] },
    cities: { label: 'CITIES', blocks: [
      { k: 'heading', text: 'REGULAR CITIES' },
      { k: 'list', items: [
        [`Rent: ${city.rentRatios.map(percent).join(' / ')} of price (empty / Lv 1 / Lv 2 / Lv 3).`],
        [`Upgrade: ${percent(city.upgradeCostRatio)} of price. Lot value = price + level × upgrade cost.`],
        ['Own a full region: ', B(`+${percent(city.monopolyRentBonus)} rent`), hasSpecial ? ' (special cities excluded).' : '.'],
      ] },
      ...(hasSpecial ? [
        { k: 'heading', text: 'SPECIAL CITIES' },
        { k: 'paragraph', parts: ['Eight landmarks with unique passives — click any tile on the board to inspect it.'] },
      ] satisfies RuleBlock[] : []),
    ] },
    debt: { label: 'DEBT', blocks: [
      { k: 'heading', text: 'MORTGAGE' },
      { k: 'list', items: [
        [`Forced when short on cash (${percent(economy.forcedMortgageRate)} of lot value)${hasBank ? `, or voluntary at Bank (${percent(economy.voluntaryMortgageRate)})` : ''}.`],
        [`Mortgaged lots earn nothing and can't upgrade; redeem at full lot value.${economy.mortgagedBuyoutRate > 0 ? ` Others landing there may buy out unmortgaged for ${economy.mortgagedBuyoutRate}× lot value.` : ''}`],
      ] },
      ...(hasBank ? [
        { k: 'heading', text: 'FIXED DEPOSIT' },
        { k: 'list', items: [
          [`At Bank, deposit in ${money(deposit.step)} steps for ${deposit.minRounds}–${deposit.maxRounds} rounds; rate/round = term × ${percent(deposit.rateSlopeBps / 10000)} + ${percent(depositRateFor(balance, 0))}.`],
          ['One deposit at a time, no auto-renew. Auto-withdrawn early (no interest) only to cover a debt.'],
        ] },
      ] satisfies RuleBlock[] : []),
      { k: 'heading', text: 'BANKRUPTCY & JAIL' },
      { k: 'list', items: [
        [B('Bankruptcy:'), ` out if cash + ${hasBank ? 'deposit + ' : ''}max mortgage still falls short; creditor takes all raised.`],
        [B('Jail:'), ' skip next turn and collect no fees. Visiting Jail is safe.'],
      ] },
    ] },
    tiles: { label: 'TILES', blocks: [
      { k: 'heading', text: 'INVESTMENTS' },
      { k: 'paragraph', parts: [`${investmentList}. Chokepoints and Transport scale with count owned.`] },
      { k: 'heading', text: 'PUBLIC TILES' },
      { k: 'list', items: board.id === 'world-92' ? [
        [B('START:'), economy.startPassBonus === economy.startLandBonus
          ? ` collect ${money(economy.startLandBonus)} passing or stopping.`
          : ` collect ${money(economy.startPassBonus)} passing, ${money(economy.startLandBonus)} stopping.`],
        [B('Exchanges:'), ` investments owned × ${money(economy.stockExchangeDividend)}.`],
        [B('Tax Bureau:'), ` cities × ${money(economy.taxFlatCityRate)} + investments × ${money(economy.taxFlatInvestmentRate)} (1st); ${percent(economy.taxPercentageCashRate)} cash + ${percent(economy.taxPercentageDepositRate)} deposit (2nd).`],
        [B('Casino / Nightclub:'), ` gamble on dice (risk jail); Nightclub costs ${money(economy.nightclubFee)} and skips 1 turn.`],
        [B('Bank / News / Area 51:'), ` mortgage (${percent(economy.voluntaryMortgageRate)}) or deposit; draw News; random teleport.`],
      ] : board.tiles.flatMap((tile) => {
        if (tile.type !== 'public' || board.kindAt(tile.kind) !== tile.i) return [];
        const effect = tile.kind === 'tax-bureau' ? `${taxEffects.flat} ${taxEffects.percentage}` : publicEffects[tile.kind];
        return [[B(tiles[tile.id] + ': '), effect]];
      }) },
    ] },
    controls: { label: 'CONTROLS', blocks: [
      { k: 'heading', text: 'CAMERA' },
      { k: 'list', items: [
        ['Left-drag pan · Right-drag (or Ctrl/Cmd/Shift + left-drag) rotate · Wheel zoom · WASD / arrows pan.'],
        ['Touch: 1-finger pan, 2-finger pinch/twist. Top-right buttons zoom, focus active player, or fit board.'],
      ] },
      { k: 'heading', text: 'SHORTCUTS' },
      { k: 'list', items: [
        [B('Space / Enter:'), ' green primary button (BUY and UPGRADE require a click).'],
        [B('Esc:'), ' close dialogs or hide/restore the current card. ', B('F:'), ' fullscreen · ', B('M:'), ' mute.'],
      ] },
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
    worldTour: { title: 'World Tour', text: 'Move backward next turn, no pass effects.' },
    hotDestination: { title: 'Hot Destination', text: storyText('jumpPlace', ({ tile }) => `Move to ${tileName(tile)} and stop there.`) },
    homecoming: { title: 'Homecoming', text: storyText('homecoming', ({ fee }) => `Transport owners return to START and pay ${money(fee)}.`) },
    shoddyConstruction: { title: 'Shoddy Construction', text: 'Construction owners lower one regular city by 1 level.' },
    courtMartial: { title: 'Court Martial', text: 'Military base owners go to jail.' },
    straitStandoff: { title: 'Strait Standoff', text: 'Chokepoint owners stay put for a turn.' },
    fuelSurplus: { title: 'Fuel Surplus', text: 'Oil company owners move 3 extra steps next turn.' },
    windsOfChange: { title: 'Winds of Change', text: 'BBC / Devil’s Island owners move 1–12 tiles forward or back.' },
    bodySwap: { title: 'Body Swap', text: 'Swap places with another player, no landing effect.' },
    waitForMe: { title: 'Wait for Me', text: 'Move up to 3 tiles toward the nearest player as they do the same — stop if you meet.' },
    blindDate: { title: 'Blind Date', text: 'Until you move, anyone passing your tile stops there.' },
    runningMan: { title: 'Running Man', text: 'Jump 1 tile ahead of the nearest player in front of you.' },
    severeCold: { title: 'Severe Cold', text: weatherText },
    heatWave: { title: 'Heat Wave', text: weatherText },
    gale: { title: 'Gale', text: weatherText },
    heavyRain: { title: 'Heavy Rain', text: weatherText },
  };

  const level = (level: number) => `Lv ${level}`;
  const tileList = (tiles: readonly number[]): RichText => tiles.flatMap((tile, index) => index ? [', ', T(tile)] : [T(tile)]);
  const newsDrawn = (id: keyof typeof news, luck = false) => luck ? m`Luck: ${B(news[id].title)}` : m`News: ${B(news[id].title)}`;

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
      case 'militaryStrikeFee': return m`strike on ${tileList(r.tiles)}`;
      case 'militaryStrikeLoot': return m`strike levy on ${T(r.tile, true)}`;
      case 'stockExchangeDividend': return [`${tileName(r.tile)} dividend`];
      case 'taxFlat': case 'taxPercentage': case 'nightclub': return [tileName(r.tile)];
      case 'casinoBet': return [`${tileName(r.tile)} bet`];
      case 'propertyUpgrade': return m`upgraded ${T(r.tile, true)} to ${level(r.level)}`;
      case 'lasVegas': return m`${T(r.tile, true)}: rolled ${String(r.diceSum)}`;
      case 'mortgage': return m`mortgaged ${tileList(r.tiles)}`;
      case 'redeem': return m`redeemed ${tileList(r.tiles)}`;
      case 'depositPlacement': return [`placed a ${r.termRounds}-round fixed deposit`];
      case 'depositEarly': return ['withdrew deposit early (no interest)'];
      case 'depositMature': return [`deposit matured (+${money(r.interest)} interest)`];
      case 'bonus': return m`${T(r.tile, true)}: ${bonusTrigger(r.trigger)}`;
      case 'news': return newsDrawn(r.id, hasLuck);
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
      case 'freeMilitaryStrike': return m`${P(e.player)} launched a free strike on ${tileList(e.tiles)}`;
      case 'lasVegasRoll': return m`${P(e.player)} rolled ${String(e.diceSum)} at ${T(e.tile, true)}`;
      case 'sentToJail': return m`${P(e.player)} was sent to jail`;
      case 'newsDrawn': return newsDrawn(e.id, e.deck === 'luck');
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
      case 'depositEarly': return toast(m`${name(e.player)} withdrew deposit early (no interest)`, 'bad');
      case 'forcedMortgage': return toast(m`${name(e.player)} mortgaged all lots to pay ${money(e.amount)}`, 'bad');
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
      case 'buyout': return toast(m`${name(e.player)} bought out ${name(e.from)}'s ${T(e.tile)}`, 'good');
      case 'upgrade': return toast(m`${T(e.tile)} upgraded to ${level(e.level)}`, 'good');
      case 'mortgagedLot': return toast(m`${T(e.tile)} is mortgaged: no fee`);
      case 'jailedOwner': return toast(m`${name(e.player)} is in jail: no fee`);
      case 'militaryStrike': return toast(m`${name(e.player)} struck ${T(e.tile)}`, 'bad');
      case 'lasVegasRoll': return toast(m`${T(e.tile)} rolled ${String(e.diceSum)}: pays ${money(e.fee)}`, 'bad');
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
        hint: `Each pays ${economy.forcedMortgageRate === 0.5 ? 'half' : percent(economy.forcedMortgageRate)} of lot value.`,
        label: 'MORTGAGE & PAY',
      };
      case 'redeem': return {
        title: 'REDEEM PROPERTIES?', sub, tone: 0x2d7d6f,
        hint: 'Restore mortgaged lots at full lot value.', label: 'REDEEM', skip: 'SKIP',
      };
      case 'bankMortgage': return {
        title: 'BANK', sub: context.hasDepositStep ? [...sub, ' · 1/2'] : sub, tone: PUBLIC_COLORS.bank,
        hint: economy.voluntaryMortgageRate === 1 ? 'Mortgage at full lot value; redeem at the same price.'
          : `Mortgage at ${percent(economy.voluntaryMortgageRate)} of lot value; redeem at full value.`,
        label: 'MORTGAGE', skip: context.hasDepositStep ? 'NEXT' : 'LEAVE', summary: 'You receive',
      };
      case 'militaryStrike': return {
        title: 'MILITARY BASE', sub, tone: board.tiles[context.tile].color,
        hint: context.maxTargets > 1
          ? `Pick up to ${context.maxTargets} built cities to lower by 1 level and collect ${percent(context.lootRate)} of their earnings.`
          : `Pick a built city to lower by 1 level and collect ${percent(context.lootRate)} of its earnings.`,
        label: context.fee > 0 ? `STRIKE FOR ${money(context.fee)}` : 'FREE STRIKE', skip: 'SKIP', summary: 'Estimated levy',
      };
      case 'shoddyConstruction': return {
        title: 'SHODDY CONSTRUCTION', sub: [name(player)], tone: 0xb13e53, hint: 'Pick one of your cities to lower by 1 level.',
        label: 'LOWER IT',
      };
      case 'bodySwap': return {
        title: 'BODY SWAP', sub: [name(player)], tone: 0x9c5fd0, hint: 'Pick a player to swap places with.', label: 'SWAP',
      };
    }
  };

  const confirm: LocaleCatalog['confirm'] = (player, { context }) => ({
    title: "DEVIL'S ISLAND", sub: [name(player)], tone: board.tiles[context.tile].color,
    body: ["Heading to jail — use Devil's Island?"],
    yes: 'WAIVE JAIL', no: `JAIL (+${money(context.bonus)})`,
  });

  const notice: LocaleCatalog['notice'] = ({ player, owed, raised, creditor }) => ({
    title: 'BANKRUPT!', sub: [name(player)], tone: 0xb13e53, label: 'OH NO...',
    body: m`${name(player)} owes ${money(owed)} but can only raise ${money(raised)}. ${creditor === null ? 'The bank takes everything.' : m`${name(creditor)} receives all raised.`}`,
  });

  const ordinals = ['1ST', '2ND', '3RD', '4TH'] as const;
  const ui: LocaleCatalog['ui'] = {
    pageTitle: 'AroundWorld - Pixel Monopoly', language: 'LANGUAGE', switchLanguageTooltip: 'Switch language', settings: 'SETTINGS',
    viewBoard: 'VIEW BOARD', gotIt: 'GOT IT', ok: 'OK',
    skip: 'SKIP', leave: 'LEAVE', cancel: 'CANCEL',
    howToPlay: 'HOW TO PLAY', helpTooltip: 'How to play', rulesSubtitle: 'AroundWorld rules',
    luck: 'LUCK', news: 'NEWS', drawAgain: 'DRAW AGAIN', keep: 'KEEP',
    newsRedraw: 'BBC perk: redraw once for free.', selectedRaises: 'Selected raises', stillToPay: 'Still to pay',
    covered: 'Covered', cost: 'Cost', cashLeft: 'Cash left',
    fixedDeposit: 'FIXED DEPOSIT', max: 'MAX', ratePerRound: 'Rate per round',
    interestAtMaturity: 'Interest at maturity', orderTitle: 'WHO GOES FIRST?', orderSubtitle: 'Lowest total moves first',
    letsGo: 'LET’S GO', youWin: 'YOU WIN!',
    gameOver: 'GAME OVER', mainMenu: 'MAIN MENU', playAgain: 'PLAY AGAIN',
    you: 'YOU', luckyCasino: 'LUCKY CASINO', stakesCasino: 'HIGH STAKES CASINO',
    luckySubtitle: 'Bet on a number', stakesSubtitle: 'Bet, roll, cash out', cashOut: 'CASH OUT',
    goToJail: 'GO TO JAIL', collect: 'COLLECT', allIn: 'ALL IN',
    pickNumber: 'Pick your number!', feelingLucky: 'Feeling lucky?', jackpotJail: 'Two jackpots! Off to jail!',
    repeatPairJail: 'Same pair twice! Straight to jail!', round: 'ROUND', endlessRound: '· ENDLESS',
    paused: 'PAUSED', menuTooltip: 'Menu', inJail: 'In jail',
    out: 'OUT', off: 'OFF', party: 'PARTY',
    stay: 'STAY', netWorth: 'Total net worth',
    cities: 'Cities', investments: 'Investments', mortgagedTooltip: 'Mortgaged',
    chooseTile: 'Click any tile to inspect it.', hoverTile: 'Hover for a quick look.', specialCityTooltip: 'Special city',
    showTile: 'Show Tile Inspector', tile: 'TILE',
    collapseTile: 'Collapse tile panel', showLog: 'Show Log', log: 'LOG',
    collapseLog: 'Collapse log', bot: 'BOT', jail: 'JAIL',
    closePortfolio: 'Close portfolio', cash: 'CASH', deposit: 'DEPOSIT',
    lots: 'LOTS', earned: 'EARNED', noProperties: 'No properties yet.', investmentsHeading: 'INVESTMENTS',
    mortgageBadge: 'MORT', mortgageSuffix: ' · MORT.', space: 'SPACE',
    showCard: 'SHOW CARD', scrollLeft: 'Scroll left', scrollRight: 'Scroll right',
    special: 'SPECIAL', widerScreen: 'WIDER SCREEN NEEDED', widerScreenNote: 'Widen the window or enter fullscreen to play.',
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
    presetsLabel: 'Preset', presets: { 'core-44': 'Core 44', 'world-92': 'World 92' },
    mapLabel: 'Map', maps: { 'core-44': 'Core 44', 'world-92': 'World 92' },
    dlcsLabel: 'DLCs', noDlcs: 'None (Core)', dlcs: { 'legacy-world': 'Legacy World' },
    dlcReasons: {
      missingMapTag: 'This map does not support this DLC.', tooFewTiles: 'This DLC needs a larger map.',
      missingDlc: 'Enable the required DLC first.', conflictingDlcs: 'This DLC conflicts with an active DLC.',
      requiredByMap: 'This map requires this DLC.',
    },
    gameModeLabel: 'Game mode', roundsLabel: 'Rounds', startingCash: 'Starting cash',
    disconnected: 'DISCONNECTED', quitTitle: 'QUIT TO TITLE?', quit: 'QUIT TO TITLE',
    quitNote: 'Forfeit this game. Your properties return to the bank and you cannot rejoin.', menu: 'MENU', resume: 'RESUME',
    autoFocus: 'Auto-focus on current player', fullscreen: 'Fullscreen', forfeit: 'FORFEIT',
    bankruptTitle: 'GO BANKRUPT?', bankrupt: 'GO BANKRUPT', bankruptNote: 'Your properties return to the bank and you are out, but you can keep watching.',
    graphicsQuality: 'GRAPHICS QUALITY', fpsLimit: 'Frame rate', fpsUnlimited: 'AUTO', resolution: 'Resolution',
    shadows: 'Shadows', waterReflection: 'Water reflection', ambientOcclusion: 'Ambient occlusion',
    nightLighting: 'Night lighting', bloom: 'Bloom', optionOn: 'ON', optionOff: 'OFF',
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
    buyoutNote: () => `Mortgaged (no rent). Buy out unmortgaged for ${economy.mortgagedBuyoutRate}× lot value, keeping its level.`,
    depositSubtitle: (step) => step ? `Bank · ${step.join('/')}` : 'Bank',
    depositAction: (principal) => `DEPOSIT ${money(principal)}`,
    depositNote: () => 'Locked until maturity. Auto-withdrawn early (no interest) only to cover a debt.',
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
      ? `1 hit: ${money(luckyCasinoPayoutFor(balance, stake, 1))} · 2 hits: ${money(luckyCasinoPayoutFor(balance, stake, 2))}. Up to 2 plays; two jackpots = JAIL.`
      : `7 pays ${money(stakesCasinoPayoutFor(balance, stake, 7))} · 12 pays ${money(stakesCasinoPayoutFor(balance, stake, 12))}. Up to 2 rolls; same pair twice above 7 = JAIL.`,
    jackpot: (number, gain) => `JACKPOT! Double ${number} = +${money(gain)}`,
    casinoHit: (number, gain) => m`One ${String(number)}: ${M(gain)}`,
    casinoMiss: (number) => `No ${number}!`,
    casinoTotal: (total, net) => m`Total ${String(total)}: ${M(net)}`,
    roundHeading: (round) => `ROUND ${round}`,
    roundLimit: (round) => `/ ${round}`,
    portfolioDeposit: (principal, payout, remainingRounds) => `Fixed deposit ${money(principal)}: pays ${money(payout)} in ${remainingRounds} round${remainingRounds === 1 ? '' : 's'}.`,
    spectating: (round) => `OUT IN ROUND ${round} · WATCHING`,
    spectatorCount: (count) => `${count} WATCHING`,
    waitingFor: (player) => m`WAITING FOR ${P(player)}`,
    deedValue: (value) => `VAL ${money(value)}`,
    monopolyRent: () => m`Region monopoly: ${{ k: 'bold', text: `+${percent(city.monopolyRentBonus)} rent`, tone: 'gold' }}.`,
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
      'STEP+': 'STEP+', 'STEP-': 'STEP-',
      SELECT: 'SELECT', 'CARD+': 'CARD+', VOL: 'VOL', PRESS: 'PRESS', DICE: 'DICE',
      DOUBLES: 'ROLL AGAIN', HOP: 'HOP', TELE: 'TELE', BUY: 'BUY', UPGRADE: 'UPGRADE', FREE: 'FREE UPGRADE', ROOF: 'MAX LEVEL', COMPLETE: 'FULL SET',
      MORT: 'MORT', FORCED: 'FORCED MORT', REDEEM: 'REDEEM', CHANGE: 'CHANGE', GAIN: 'GAIN', LOSS: 'LOSS', TURN: 'TURN', WARN: 'WARN', IMPACT: 'IMPACT',
      NEWS: 'NEWS', BET: 'BET', HIT: 'HIT', JACKPOT: 'JACKPOT', JAIL: 'JAIL', OUT: 'OUT', WIN: 'WIN', END: 'END',
    },
    debugSamples: { notice: 'notice', news: 'news', deed: 'deed', pick: 'pick', confirm: 'confirm', deposit: 'deposit' },
    debugLods: ['far', 'mid', 'near'],
    debugCasino: { lucky: 'lucky', stakes: 'stakes' },
    stepDuration: (seconds) => `+${seconds}s`,
    settingsTabs: { general: 'GENERAL', audio: 'AUDIO', video: 'VIDEO' },
    qualityTiers: { low: 'LOW', medium: 'MEDIUM', high: 'HIGH', custom: 'CUSTOM' },
    qualityLevels: { off: 'OFF', low: 'LOW', medium: 'MED', high: 'HIGH' },
    debugTabs: { scene: 'SCENE', game: 'GAME', audio: 'AUDIO', cards: 'CARDS', perf: 'PERF' },
    debugStatus: {
      none: ['NO GAME', 'Start one with QUICK 4P.'],
      plain: ['NOT DEV', 'This room is not a dev room.'],
      wait: ['WAITING', 'Wait for your ROLL DICE.'],
      go: ['READY', 'Commands run before the roll.'],
    },
  };

  return {
    ui, tiles, regions, investments, specialCities, publicEffects, casinoEffects, taxEffects, levels: ['Empty', 'Lv 1', 'Lv 2', 'Lv 3'], level,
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
}
