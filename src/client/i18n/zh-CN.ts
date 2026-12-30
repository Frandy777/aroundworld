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
  start: '起点', wellington: '惠灵顿', canberra: '堪培拉', sydney: '悉尼',
  jakarta: '雅加达', singapore: '新加坡', 'strait-of-malacca': '马六甲海峡', 'kuala-lumpur': '吉隆坡',
  casino: '赌场', bangkok: '曼谷', nightclub: '夜总会', hanoi: '河内',
  hkex: '港交所', 'hong-kong': '香港', shenzhen: '深圳', cscec: '中国建筑',
  luck: '运气', taipei: '台北', 'news-agency': '新闻社', shanghai: '上海', 'china-railway': '中国铁路',
  beijing: '北京', tokyo: '东京', osaka: '大阪', seoul: '首尔',
  'west-sea-base': '西海基地', pyongyang: '平壤', jail: '监狱', vladivostok: '海参崴',
  yekaterinburg: '叶卡捷琳堡', moscow: '莫斯科', 'saint-petersburg': '圣彼得堡', warsaw: '华沙',
  prague: '布拉格', vienna: '维也纳', budapest: '布达佩斯', bank: '银行',
  berlin: '柏林', zurich: '苏黎世', vinci: '万喜集团', paris: '巴黎',
  'tax-bureau': '税务局', madrid: '马德里', bbc: 'BBC 传媒', london: '伦敦',
  lse: '伦交所', maersk: '马士基航运', copenhagen: '哥本哈根', oslo: '奥斯陆',
  'go-to-jail': '进监狱', 'bering-strait': '白令海峡', ottawa: '渥太华', nasdaq: '纳斯达克',
  'new-york': '纽约', washington: '华盛顿', 'united-airlines': '美联航', chicago: '芝加哥',
  'devils-island': '魔鬼岛', 'san-francisco': '旧金山', 'las-vegas': '拉斯维加斯', 'white-sands-base': '白沙基地',
  'area-51': '51区', 'mexico-city': '墨西哥城', havana: '哈瓦那', 'san-jose': '圣何塞',
  'panama-canal': '巴拿马运河', bogota: '波哥大', pdvsa: '委内瑞拉石油公司', 'buenos-aires': '布宜诺斯艾利斯',
  rio: '里约', brasilia: '巴西利亚', pretoria: '比勒陀利亚', tunis: '突尼斯',
  djibouti: '吉布提', cairo: '开罗', jerusalem: '耶路撒冷', 'damascus-base': '大马士革基地',
  'abu-dhabi': '阿布扎比', 'saudi-aramco': '沙特阿美', dubai: '迪拜', 'strait-of-hormuz': '霍尔木兹海峡',
  tehran: '德黑兰', islamabad: '伊斯兰堡', 'new-delhi': '新德里', mumbai: '孟买',
};

const regions: LocaleCatalog['regions'] = {
  oceania: '大洋洲', 'southeast-asia': '东南亚', china: '中国',
  'japan-korea': '日韩', russia: '俄罗斯', 'eastern-europe': '东欧',
  'western-europe': '西欧', 'north-atlantic': '北大西洋', 'united-states': '美国',
  'central-america': '中美洲', 'south-america': '南美洲', africa: '非洲',
  'middle-east': '中东', 'south-asia': '南亚',
};

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format;

export function createZhCN({ board, balance }: MatchRuntime): LocaleCatalog {
  const { casino, city, deposit, economy, investment } = balance;
  const hasBank = board.kindAt('bank') >= 0;
  const hasSpecial = board.kindAt('special-city') >= 0;
  const hasLuck = board.kindAt('luck') >= 0;
  const tileName = (tile: number) => tiles[board.tiles[tile].id];
  const { lucky, stakes } = casino;
  const counts = (fees: readonly number[]) => fees.map((_, i) => i + 1).join(' / ');

  const investments: LocaleCatalog['investments'] = {
    'transport-company': { label: '运输公司', effect: `停留收费：拥有 ${counts(investment.transportCompanyRents)} 家收 ${investment.transportCompanyRents.map(dollars).join(' / ')}。` },
    'construction-company': { label: '建筑公司', effect: '可免费将任意空地城市升至 1 级。' },
    'military-base': { label: '军事基地', effect: `停留时可花 ${dollars(investment.militaryStrikeFee)} 将任意 ${investment.militaryStrikeTargetsByCount.join('/')} 处常规/特殊地段降 1 级（按基地数），并收取该地段累计收益的 ${percent(investment.militaryStrikeLootRate)}；购买后立即免费使用一次。` },
    chokepoint: { label: '关口', effect: `经过或停留收费：拥有 ${counts(investment.chokepointTolls)} 处收 ${investment.chokepointTolls.map(dollars).join(' / ')}。` },
    'oil-company': { label: '石油公司', effect: `拥有者经过时获 ${dollars(investment.oilCompanyPassBonus)}。` },
    'media-organization': { label: '传媒机构', effect: `任意玩家触发新闻获 ${dollars(investment.mediaOrganizationNewsBonus)}；自己触发可重抽一次。` },
    'prison-island': { label: '监狱岛', effect: `他人入狱获 ${dollars(investment.prisonIslandJailBonus)}；自己入狱时可选免除，或照常入狱领 ${dollars(investment.prisonIslandJailBonus)}。` },
  };

  const casinoEffects: LocaleCatalog['casinoEffects'] = {
    lucky: `选 1–6 点下注（最低 ${dollars(casino.minBet.lucky)}）：中 1 颗返 本金 × ${lucky.singleHitMultiplier} − ${dollars(lucky.singleHitFee)}，中 2 颗返 本金 × ${lucky.doubleHitMultiplier} − ${dollars(lucky.doubleHitFee)}。最多 2 次，连中两次头奖进监狱。`,
    stakes: `最低下注 ${dollars(casino.minBet.stakes)}（${dollars(casino.betStep)} 倍数），返还 (总和 − ${stakes.basePips}) ÷ ${stakes.divisor} × (本金 − ${dollars(stakes.fee)})（四舍五入）。最多 2 次，连掷同对子且和 > 7 进监狱。`,
  };

  const taxEffects: LocaleCatalog['taxEffects'] = {
    flat: `向银行缴税：城市数 × ${dollars(economy.taxFlatCityRate)} + 投资数 × ${dollars(economy.taxFlatInvestmentRate)}。`,
    percentage: `向银行缴税：现金 × ${percent(economy.taxPercentageCashRate)}${hasBank ? ` + 定期存款 × ${percent(economy.taxPercentageDepositRate)}` : ''}。`,
  };

  const specialCities: LocaleCatalog['specialCities'] = {
    'hong-kong': '经过或停留于此的玩家按当前现金的 X 缴税。',
    pyongyang: '拥有者在普通城市支付的租金减免 X。',
    zurich: '任意玩家从银行获得资金时，拥有者获得 X。',
    'new-york': '任意玩家升级城市时，拥有者获得 X。',
    'las-vegas': '停留于此的玩家掷骰并向拥有者支付点数总和 × X。',
    rio: '任意玩家掷出对子时，拥有者获得 X。',
    jerusalem: '拥有者购买或赎回地产的费用减免 X（不包括升级地产）。',
    singapore: '拥有者的普通城市租金收入提高 X。',
  };

  const publicEffects: LocaleCatalog['publicEffects'] = {
    start: economy.startPassBonus === economy.startLandBonus
      ? `经过或停留领 ${dollars(economy.startLandBonus)}。`
      : `经过领 ${dollars(economy.startPassBonus)}，停留领 ${dollars(economy.startLandBonus)}。`,
    jail: '入狱玩家跳过下回合且不收租；正常停留无事。',
    'go-to-jail': '停留立即入狱。',
    'stock-exchange': `领取股息：持有投资数 × ${dollars(economy.stockExchangeDividend)}。`,
    'tax-bureau': '向银行缴税。',
    casino: '掷骰博手气，小心进监狱！',
    nightclub: `付 ${dollars(economy.nightclubFee)}，在此停留一回合。`,
    bank: `按${economy.voluntaryMortgageRate === 1 ? '全额估值' : `估值的 ${percent(economy.voluntaryMortgageRate)}`}抵押房产，或存定期。`,
    luck: '抽一张随机运气卡。',
    'news-agency': '抽一条随机新闻。',
    'area-51': '随机传送至另一格并触发其效果。',
  };

  const investmentList = (Object.keys(investments) as (keyof typeof investments)[])
    .filter((kind) => board.kindAt(kind) >= 0).map((kind) => investments[kind].label).join('、');
  const rules: LocaleCatalog['rules'] = {
    goal: { label: '目标', blocks: [
      { k: 'heading', text: '目标' },
      { k: 'paragraph', parts: [`买地收租，熬到对手破产。起点出发，初始现金 ${money(economy.startCash)}。`] },
      { k: 'heading', text: '先手' },
      { k: 'paragraph', parts: ['各掷两颗骰子，总点数', B('最小'), '者先手，平局重掷。'] },
      { k: 'heading', text: '胜负' },
      { k: 'list', items: [
        [B('限回合：'), `按总资产排名（现金 + ${hasBank ? '定期 + ' : ''}未抵押地产估值）；仅剩一人时提前获胜。`],
        [B('无尽：'), '最后存活者获胜。'],
      ] },
    ] },
    turn: { label: '回合', blocks: [
      { k: 'heading', text: '回合流程' },
      { k: 'list', items: [
        [B('1. 赎回'), '（可选）：按全额估值赎回抵押房产。'],
        [B('2. 掷骰移动'), '：经过起点、关口等触发沿途效果。'],
        [B('3. 结算落点'), '：触发所在格效果。'],
      ] },
      { k: 'paragraph', parts: [B('对子：'), '掷出对子可再掷一次；连掷三次直接入狱。'] },
      { k: 'paragraph', parts: [B('传送：'), `${hasLuck ? '运气卡' : '新闻'}、入狱、51区直接落点，不触发沿途效果。`] },
    ] },
    cities: { label: '城市', blocks: [
      { k: 'heading', text: '普通城市' },
      { k: 'list', items: [
        [`租金：地价的 ${city.rentRatios.map(percent).join(' / ')}（空地 / 1级 / 2级 / 3级）。`],
        [`升级费：地价的 ${percent(city.upgradeCostRatio)}；地产估值 = 地价 + 等级 × 升级费。`],
        ['垄断同地区全部普通城市：', B(`租金 +${percent(city.monopolyRentBonus)}`), hasSpecial ? '（不含特殊地标）。' : '。'],
      ] },
      ...(hasSpecial ? [
        { k: 'heading', text: '特殊地标城市' },
        { k: 'paragraph', parts: ['共 8 座，各自拥有独特被动效果，点击棋盘地块可查看详情。'] },
      ] satisfies RuleBlock[] : []),
    ] },
    debt: { label: '财务', blocks: [
      { k: 'heading', text: '抵押与赎回' },
      { k: 'list', items: [
        [`无力支付时强制抵押（按估值的 ${percent(economy.forcedMortgageRate)} 折现）${hasBank ? `；银行主动抵押按 ${percent(economy.voluntaryMortgageRate)} 折现` : ''}。`],
        [`抵押期间不收租、不可升级、被动失效；按全额估值赎回。${economy.mortgagedBuyoutRate > 0 ? `他人停留可付估值的 ${economy.mortgagedBuyoutRate} 倍强买并解押。` : ''}`],
      ] },
      ...(hasBank ? [
        { k: 'heading', text: '定期存款' },
        { k: 'list', items: [
          [`银行存 ${deposit.minRounds}–${deposit.maxRounds} 回合（${money(deposit.step)} 起），每回合利率 = 存期 × ${percent(deposit.rateSlopeBps / 10000)} + ${percent(depositRateFor(balance, 0))}。`],
          ['同时限存一笔，到期不续存；无力支付时自动提前取回本金（无息）。'],
        ] },
      ] satisfies RuleBlock[] : []),
      { k: 'heading', text: '破产与监狱' },
      { k: 'list', items: [
        [B('破产：'), `现金 + ${hasBank ? '定期 + ' : ''}全部抵押折现仍不够偿债即出局，债权人拿走全部可变现金额。`],
        [B('监狱：'), '跳过下回合且期间不收租；正常停在监狱格无事。'],
      ] },
    ] },
    tiles: { label: '地块', blocks: [
      { k: 'heading', text: '投资项目' },
      { k: 'paragraph', parts: [`${investmentList}；同类越多，关口和运输公司收费越高。`] },
      { k: 'heading', text: '公共地块' },
      { k: 'list', items: board.id === 'world-92' ? [
        [B('起点：'), economy.startPassBonus === economy.startLandBonus
          ? `经过或停留领 ${money(economy.startLandBonus)}。`
          : `经过领 ${money(economy.startPassBonus)}，停留领 ${money(economy.startLandBonus)}。`],
        [B('交易所：'), `持有投资数 × ${money(economy.stockExchangeDividend)}。`],
        [B('税务局：'), `第一处 城市数 × ${money(economy.taxFlatCityRate)} + 投资数 × ${money(economy.taxFlatInvestmentRate)}；第二处 现金 ${percent(economy.taxPercentageCashRate)} + 定期 ${percent(economy.taxPercentageDepositRate)}。`],
        [B('赌场 / 夜总会：'), `赌场博手气（可能进监狱）；夜总会付 ${money(economy.nightclubFee)} 停一回合。`],
        [B('银行 / 新闻社 / 51区：'), `银行抵押（${percent(economy.voluntaryMortgageRate)}）或存定期；新闻社抽新闻；51区随机传送。`],
      ] : board.tiles.flatMap((tile) => {
        if (tile.type !== 'public' || board.kindAt(tile.kind) !== tile.i) return [];
        const effect = tile.kind === 'tax-bureau' ? taxEffects.flat + taxEffects.percentage : publicEffects[tile.kind];
        return [[B(tiles[tile.id] + '：'), effect]];
      }) },
    ] },
    controls: { label: '操作', blocks: [
      { k: 'heading', text: '视角' },
      { k: 'list', items: [
        ['左键拖拽平移 · 右键（或 Ctrl/Cmd/Shift + 左键）旋转 · 滚轮缩放 · WASD / 方向键平移。'],
        ['触屏：单指平移，双指缩放与旋转。右上角按钮可缩放、聚焦当前玩家或看全图。'],
      ] },
      { k: 'heading', text: '快捷键' },
      { k: 'list', items: [
        [B('Space / Enter：'), '触发绿色主按钮（买地与升级需手动点）。'],
        [B('Esc：'), '关闭弹窗，或收起 / 恢复当前卡片。', B('F：'), '全屏 · ', B('M：'), '静音。'],
      ] },
    ] },
  };

  function storyText<K extends NewsEffect['k']>(kind: K, render: (effect: Extract<NewsEffect, { k: K }>) => string) {
    const matches = (effect: NewsEffect): effect is Extract<NewsEffect, { k: K }> => effect.k === kind;
    return (effect: NewsEffect) => matches(effect) ? render(effect) : '';
  }

  const assetText = (event: string, owners: string) =>
    storyText('assetCash', ({ amount }) => `${event}${owners}${amount > 0 ? '获得' : '损失'} ${money(Math.abs(amount))}。`);
  const weatherText = storyText('weather', (effect) => `身处 ${effect.regions.map((region) => regions[region]).join(' / ')} 的玩家下回合步数减半。`);
  const nobodyPassed = '本回合途中没有经过任何其他玩家。';

  const news: LocaleCatalog['news'] = {
    lostWallet: { title: '路边捡到钱包', text: '你在街头捡到一个无人认领的钱包。' },
    scratchCard: { title: '刮刮乐中大奖', text: '随手买的刮刮乐居然刮出了头奖！' },
    investmentIncentive: { title: '投资补贴政策', text: '新政出台：获得 $50 × 持有投资数量。' },
    distantWill: { title: '远亲遗嘱继承', text: '一位久未联系的远房亲戚留给你一笔遗产。' },
    insuranceAdjustment: { title: '保费上调通知', text: '今年的保险费率全面上调了。' },
    luxuryScam: { title: '奢侈品买到假货', text: '那只名牌包竟然是高仿货，血亏。' },
    hushMoney: { title: '公关封口费', text: '把丑闻压下去可不便宜。' },
    homeRepairs: { title: '房屋修缮账单', text: '支付 $10 × 名下所有城市建筑等级总和。' },
    oilDiscovery: { title: '发现新油田', text: assetText('海上勘探出高产油田，', '石油公司拥有者') },
    greenEnergy: { title: '新能源冲击', text: assetText('清洁能源转型冲击传统油气，', '石油公司拥有者') },
    touristSeason: { title: '旅游旺季爆满', text: assetText('全球游客蜂拥而至，', '运输公司拥有者') },
    offSeason: { title: '出行淡季遇冷', text: assetText('跨国客流大幅下滑，', '运输公司拥有者') },
    cargoPeak: { title: '航运货运高峰', text: assetText('国际海运运力供不应求，', '关口拥有者') },
    piracy: { title: '海盗袭扰航道', text: assetText('海盗频频出没关口，', '关口拥有者') },
    buildingBoom: { title: '基建大潮来袭', text: assetText('各地塔吊林立、工程不断，', '建筑公司拥有者') },
    housingBubble: { title: '地产泡沫破裂', text: assetText('楼市泡沫突然破灭，', '建筑公司拥有者') },
    armsRace: { title: '军备竞赛升温', text: assetText('各国防务预算大幅攀升，', '军事基地拥有者') },
    tensions: { title: '局势紧张对峙', text: assetText('一场代价高昂的军事对峙爆发，', '军事基地拥有者') },
    laborStrike: { title: '行业联合大罢工', text: storyText('assetCash', ({ amount }) => `罢工波及关口、运输、建筑与石油行业，相关拥有者各损失 ${money(-amount)}。`) },
    weddingBells: { title: '喜结良缘收礼', text: storyText('collectAll', ({ amount }) => `向其余每位玩家各收取 ${money(amount)} 份子钱。`) },
    grandBanquet: { title: '大摆宴席请客', text: storyText('payAll', ({ amount }) => `向其余每位玩家各支付 ${money(amount)}。`) },
    pickpocket: { title: '顺手牵羊', text: storyText('passedPlayers', ({ amount, count }) => count ? `沿途与对手擦肩而过，向每位经过的玩家收取 ${money(amount)}。` : nobodyPassed) },
    hustler: { title: '街头被宰', text: storyText('passedPlayers', ({ amount, count }) => count ? `半路遇到老千，向每位经过的玩家支付 ${money(-amount)}。` : nobodyPassed) },
    findersKeepers: { title: '见者有份', text: storyText('payNearestBehind', ({ amount, hasTarget }) => hasTarget ? `向身后距离最近的玩家支付 ${money(amount)}。` : '你身后暂时没有其他玩家。') },
    olympicFever: { title: '奥运热潮溢价', text: storyText('tileFee', ({ tile, amount }) => `停留在 ${tileName(tile)} 的玩家损失 ${money(amount)}。`) },
    visaCrackdown: { title: '签证收紧风波', text: storyText('regionFee', ({ region, amount }) => `身处 ${regions[region]} 的玩家损失 ${money(amount)}。`) },
    studyTour: { title: '名城游学考察', text: storyText('tileFee', ({ tile, amount }) => `停留在 ${tileName(tile)} 的玩家向地主支付 ${money(amount)}。`) },
    buyOneGetOne: { title: '买一送一', text: '立即额外获得一次完整回合。' },
    worldTour: { title: '反向环球游', text: '下次移动倒退行进，不触发沿途效果。' },
    hotDestination: { title: '热门打卡地', text: storyText('jumpPlace', ({ tile }) => `立即前往 ${tileName(tile)} 并停留在那里。`) },
    homecoming: { title: '荣归故里', text: storyText('homecoming', ({ fee }) => `运输公司拥有者返回起点并支付 ${money(fee)}。`) },
    shoddyConstruction: { title: '豆腐渣工程', text: '建筑公司拥有者需将一座普通城市降 1 级。' },
    courtMartial: { title: '军事法庭传唤', text: '军事基地拥有者立即入狱。' },
    straitStandoff: { title: '海峡封锁滞留', text: '关口拥有者原地停留一回合。' },
    fuelSurplus: { title: '燃油过剩降价', text: '石油公司拥有者下回合多走 3 步。' },
    windsOfChange: { title: '风云变幻', text: 'BBC 传媒 / 魔鬼岛拥有者可前后移动 1–12 格。' },
    bodySwap: { title: '移形换位', text: '与另一名玩家互换位置，不触发落点效果。' },
    waitForMe: { title: '等等我！', text: '与最近玩家相向各走最多 3 格，相遇即停。' },
    blindDate: { title: '街头相亲角', text: '下次移动前，经过你所在格的玩家会被拦停。' },
    runningMan: { title: '奔跑吧', text: '跳到前方最近玩家身前 1 格。' },
    severeCold: { title: '寒潮来袭', text: weatherText },
    heatWave: { title: '极端热浪', text: weatherText },
    gale: { title: '强风预警', text: weatherText },
    heavyRain: { title: '特大暴雨', text: weatherText },
  };

  const level = (lv: number) => `${lv}级`;
  const tileList = (ts: readonly number[]): RichText => ts.flatMap((tile, index) => index ? ['、', T(tile)] : [T(tile)]);
  const newsDrawn = (id: keyof typeof news, luck = false) => luck ? m`运气：${B(news[id].title)}` : m`新闻：${B(news[id].title)}`;

  function bonusTrigger(trigger: BonusTrigger): RichText {
    switch (trigger.k) {
      case 'bankMoney': return m`${P(trigger.player)} 从银行收款`;
      case 'doubles': return m`${P(trigger.player)} 掷出对子`;
      case 'news': return m`${P(trigger.player)} 触发新闻`;
      case 'jail': return m`${P(trigger.player)} 入狱`;
      case 'upgrade': return m`${P(trigger.player)} 升级了 ${T(trigger.tile, true)}`;
    }
  }

  function cashReason(r: CashReason): RichText {
    switch (r.k) {
      case 'startPass': return ['经过起点'];
      case 'startLand': return ['停留起点'];
      case 'devCash': return ['DEV：调整现金'];
      case 'oilCompanyPass': return m`经过 ${T(r.tile, true)}`;
      case 'chokepointToll': return m`${T(r.tile, true)} 过路费`;
      case 'hongKongLevy': return m`${T(r.tile, true)} 征费`;
      case 'propertyBuy': return m`购买 ${T(r.tile, true)}`;
      case 'propertyBuyout': return m`强制买下 ${T(r.tile, true)}`;
      case 'cityRent': case 'transportCompanyRent': return m`${T(r.tile, true)} 租金`;
      case 'militaryStrikeFee': return m`空袭 ${tileList(r.tiles)}`;
      case 'militaryStrikeLoot': return m`空袭征收 ${T(r.tile, true)}`;
      case 'stockExchangeDividend': return [`${tileName(r.tile)} 股息`];
      case 'taxFlat': case 'taxPercentage': case 'nightclub': return [tileName(r.tile)];
      case 'casinoBet': return [`${tileName(r.tile)} 下注`];
      case 'propertyUpgrade': return m`升级 ${T(r.tile, true)} 至 ${level(r.level)}`;
      case 'lasVegas': return m`${T(r.tile, true)}：掷出 ${String(r.diceSum)} 点`;
      case 'mortgage': return m`抵押 ${tileList(r.tiles)}`;
      case 'redeem': return m`赎回 ${tileList(r.tiles)}`;
      case 'depositPlacement': return [`存入 ${r.termRounds} 回合定期`];
      case 'depositEarly': return ['提前支取定期（无息）'];
      case 'depositMature': return [`定期到期（含息 ${money(r.interest)}）`];
      case 'bonus': return m`${T(r.tile, true)}：${bonusTrigger(r.trigger)}`;
      case 'news': return newsDrawn(r.id, hasLuck);
      case 'casinoLuckyWin': return [`${tileName(r.tile)}：掷出 ${r.dieA} & ${r.dieB}（押 ${r.pickedNumber}）`];
      case 'casinoStakesWin': return [`${tileName(r.tile)}：掷出 ${r.diceSum} 点`];
    }
  }

  const settlementSuffix = { partial: '（部分）', bankrupt: '（破产）' };

  const log: LocaleCatalog['log'] = (e) => {
    switch (e.k) {
      case 'cash': return m`${P(e.player)} ${M(e.delta)} · ${cashReason(e.reason)}${e.mode ? settlementSuffix[e.mode] : ''}`;
      case 'transfer': return m`${P(e.payer)} 向 ${P(e.recipient)} 支付 ${money(e.amount)} · ${cashReason(e.reason)}${e.mode ? settlementSuffix[e.mode] : ''}`;
      case 'gameStart': return ['游戏开始，祝你好运！'];
      case 'turnStart': return m`轮到 ${P(e.player)} 行动`;
      case 'bankrupt': return m`${P(e.player)} 宣告破产`;
      case 'lowered': return m`${T(e.tile, true)} 降至 ${level(e.level)}`;
      case 'tripleDoubles': return m`${P(e.player)} 连续 3 次掷出对子`;
      case 'stopAt': return m`${P(e.player)} 停留在 ${T(e.tile, true)}`;
      case 'freeUpgrade': return m`${P(e.player)} 免费升级 ${T(e.tile, true)} 至 ${level(e.level)}`;
      case 'freeMilitaryStrike': return m`${P(e.player)} 免费空袭了 ${tileList(e.tiles)}`;
      case 'lasVegasRoll': return m`${P(e.player)} 在 ${T(e.tile, true)} 掷出 ${String(e.diceSum)} 点`;
      case 'sentToJail': return m`${P(e.player)} 被送进监狱`;
      case 'newsDrawn': return newsDrawn(e.id, e.deck === 'luck');
      case 'straitStandoff': return m`${P(e.player)} 在海峡受阻`;
      case 'fuelSurplus': return m`${P(e.player)} 下回合多走 3 步`;
      case 'bodySwap': return m`${P(e.player)} 与 ${P(e.other)} 互换了位置`;
      case 'waitForMe': return m`${P(e.player)} 与 ${P(e.other)} ${e.met ? '相遇了' : '相向移动'}`;
      case 'weatherSlow': return m`${P(e.player)} 下回合步数减半`;
    }
  };

  const toast = (parts: RichText, tone: Tone = '') => ({ parts, tone });
  const skipped = { jail: '正在服刑', party: '正在派对', stay: '原地滞留' };
  const toastCopy: LocaleCatalog['toast'] = (e) => {
    switch (e.k) {
      case 'conceded': return toast(m`${name(e.player)} 宣告破产`, 'bad');
      case 'bonus': return toast(m`${T(e.tile)}：${name(e.player)} 获得 ${money(e.amount)}`, 'good');
      case 'depositEarly': return toast(m`${name(e.player)} 提前支取定期（无息）`, 'bad');
      case 'forcedMortgage': return toast(m`${name(e.player)} 抵押全部房产支付 ${money(e.amount)}`, 'bad');
      case 'depositPlacement': return toast(m`${P(e.player)} 存入 ${money(e.principal)}（${String(e.termRounds)} 回合）`, 'good');
      case 'forfeited': return toast(m`${name(e.player)} 退出了游戏`, 'bad');
      case 'depositMature': return toast(m`${P(e.player)} 的定期存款到期：+${money(e.amount)}`, 'good');
      case 'skip': return toast(m`${name(e.player)} ${skipped[e.reason]}：跳过本回合`, 'bad');
      case 'tripleDoubles': return toast(m`${name(e.player)} 连续 3 次掷出对子！`, 'bad');
      case 'doubles': return toast(m`${name(e.player)} 掷出对子：再掷一次！`, 'good');
      case 'devDraw': return toast([`DEV：后续抽牌 ${e.draws.join(', ') || '随机'}`]);
      case 'blindDate': return toast(m`${name(e.player)} 停下与 ${name(e.other)} 相遇`);
      case 'startPass': return toast(m`${name(e.player)} 经过起点：+${money(e.amount)}`, 'good');
      case 'oilCompanyPass': return toast(m`${T(e.tile)}：+${money(e.amount)}`, 'good');
      case 'chokepointToll': return toast(m`${T(e.tile)} 过路费：-${money(e.amount)}`, 'bad');
      case 'hongKongLevy': return toast(m`${T(e.tile)} 征费：-${money(e.amount)}`, 'bad');
      case 'buy': return toast(m`${name(e.player)} 买下了 ${T(e.tile)}`, 'good');
      case 'buyout': return toast(m`${name(e.player)} 强买了 ${name(e.from)} 的 ${T(e.tile)}`, 'good');
      case 'upgrade': return toast(m`${T(e.tile)} 升级至 ${level(e.level)}`, 'good');
      case 'mortgagedLot': return toast(m`${T(e.tile)} 已抵押：免收费用`);
      case 'jailedOwner': return toast(m`${name(e.player)} 正在服刑：免收费用`);
      case 'militaryStrike': return toast(m`${name(e.player)} 空袭了 ${T(e.tile)}`, 'bad');
      case 'lasVegasRoll': return toast(m`${T(e.tile)} 掷出 ${String(e.diceSum)} 点：付 ${money(e.fee)}`, 'bad');
      case 'bail': return toast(m`${name(e.player)} 免除了入狱效果`);
      case 'sentToJail': return toast(m`${name(e.player)} 被送进监狱！`, 'bad');
      case 'startLand': return toast([`停留起点：+${money(e.amount)}`], 'good');
      case 'stockExchangeDividend': return toast([`${tileName(e.tile)}：+${money(e.amount)}`], 'good');
      case 'taxFlat': case 'taxPercentage': return toast([`${tileName(e.tile)}：-${money(e.amount)}`], 'bad');
      case 'nightclub': return toast([`${tileName(e.tile)}：-${money(e.amount)} 并停留一回合`], 'bad');
      case 'teleport': return toast(m`${tileName(e.tile)}：传送至 ${T(e.to)}`);
    }
  };

  const pick: LocaleCatalog['pick'] = (player, { context, rule }) => {
    const sub = m`${name(player)} · 可选`;
    switch (context.reason) {
      case 'forcedMortgage': return {
        title: '抵押筹款', sub: m`${name(player)} 需支付 ${money(rule.k === 'raise' ? rule.need : 0)}`, tone: 0x3b7bd9,
        hint: `每处按估值的 ${economy.forcedMortgageRate === 0.5 ? '一半' : percent(economy.forcedMortgageRate)} 折现，凑足即可支付。`,
        label: '抵押并支付',
      };
      case 'redeem': return {
        title: '赎回房产？', sub, tone: 0x2d7d6f,
        hint: '按全额估值赎回，恢复收租与被动效果。', label: '赎回', skip: '跳过',
      };
      case 'bankMortgage': return {
        title: '银行抵押', sub: context.hasDepositStep ? [...sub, ' · 1/2'] : sub, tone: PUBLIC_COLORS.bank,
        hint: economy.voluntaryMortgageRate === 1 ? '按全额估值抵押，赎回同价。'
          : `按估值的 ${percent(economy.voluntaryMortgageRate)} 抵押，全额赎回。`,
        label: '抵押', skip: context.hasDepositStep ? '下一步' : '离开', summary: '筹得金额',
      };
      case 'militaryStrike': return {
        title: '军事基地', sub, tone: board.tiles[context.tile].color,
        hint: context.maxTargets > 1
          ? `最多选 ${context.maxTargets} 处已建城市降 1 级，并收取其累计收益的 ${percent(context.lootRate)}。`
          : `选 1 处已建城市降 1 级，并收取其累计收益的 ${percent(context.lootRate)}。`,
        label: context.fee > 0 ? `支付 ${money(context.fee)} 空袭` : '免费空袭', skip: '跳过', summary: '预计征收',
      };
      case 'shoddyConstruction': return {
        title: '豆腐渣工程', sub: [name(player)], tone: 0xb13e53, hint: '选名下一座城市降 1 级。',
        label: '确认降级',
      };
      case 'bodySwap': return {
        title: '移形换位', sub: [name(player)], tone: 0x9c5fd0, hint: '选一名玩家互换位置。', label: '互换位置',
      };
    }
  };

  const confirm: LocaleCatalog['confirm'] = (player, { context }) => ({
    title: '魔鬼岛', sub: [name(player)], tone: board.tiles[context.tile].color,
    body: ['即将入狱，是否发动魔鬼岛特权？'],
    yes: '免除入狱', no: `入狱并领 ${money(context.bonus)}`,
  });

  const notice: LocaleCatalog['notice'] = ({ player, owed, raised, creditor }) => ({
    title: '宣告破产！', sub: [name(player)], tone: 0xb13e53, label: '哎呀……',
    body: m`${name(player)} 欠款 ${money(owed)}，全部可变现资产仅 ${money(raised)}。${creditor === null ? '资产归还银行。' : m`${name(creditor)} 获得全部金额。`}`,
  });

  const ordinals = ['第1位', '第2位', '第3位', '第4位'] as const;
  const ui: LocaleCatalog['ui'] = {
    pageTitle: 'AroundWorld - 像素大富翁', language: '界面语言', switchLanguageTooltip: '切换语言', settings: '设置',
    viewBoard: '查看棋盘', gotIt: '知道了', ok: '确定',
    skip: '跳过', leave: '离开', cancel: '取消',
    howToPlay: '玩法说明', helpTooltip: '玩法说明', rulesSubtitle: 'AroundWorld 规则手册',
    luck: '运气', news: '环球新闻', drawAgain: '重抽新闻', keep: '保留',
    newsRedraw: 'BBC 特权：可免费重抽一次。', selectedRaises: '已选筹款', stillToPay: '仍需支付',
    covered: '已凑齐', cost: '费用', cashLeft: '剩余现金',
    fixedDeposit: '定期存款', max: '最大', ratePerRound: '每回合利率',
    interestAtMaturity: '到期利息', orderTitle: '行动顺序', orderSubtitle: '点数最小先手',
    letsGo: '出发！', youWin: '你赢了！',
    gameOver: '游戏结束', mainMenu: '返回主菜单', playAgain: '再来一局',
    you: '你', luckyCasino: '幸运赌场', stakesCasino: '豪赌赌场',
    luckySubtitle: '猜中点数赢大奖', stakesSubtitle: '下注、掷骰、见好就收', cashOut: '见好就收',
    goToJail: '进监狱', collect: '领奖', allIn: '全押',
    pickNumber: '请选择幸运点数！', feelingLucky: '准备好了吗？', jackpotJail: '连中两次大奖，直接进监狱！',
    repeatPairJail: '连续两次相同对子，直接进监狱！', round: '回合', endlessRound: '· 无尽',
    paused: '已暂停', menuTooltip: '菜单', inJail: '服刑中',
    out: '出局', off: '离线', party: '派对',
    stay: '滞留', netWorth: '总净资产',
    cities: '城市', investments: '投资', mortgagedTooltip: '已抵押',
    chooseTile: '点击任意地块查看详情。', hoverTile: '悬停快速预览。', specialCityTooltip: '特殊地标城市',
    showTile: '展开地块面板', tile: '地块详情',
    collapseTile: '收起地块面板', showLog: '展开日志', log: '对局日志',
    collapseLog: '收起日志', bot: 'AI', jail: '监狱',
    closePortfolio: '关闭资产面板', cash: '现金', deposit: '存款',
    lots: '地产', earned: '收益', noProperties: '暂无资产。', investmentsHeading: '投资资产',
    mortgageBadge: '抵押', mortgageSuffix: ' · 抵押', space: '空格',
    showCard: '显示卡片', scrollLeft: '向左滚动', scrollRight: '向右滚动',
    special: '特殊地标', widerScreen: '需要更宽的窗口', widerScreenNote: '请拉宽窗口或进入全屏游玩。',
    fullscreenButton: '进入全屏', fullscreenKey: 'F', rollDice: '掷骰子',
    endTurn: '结束回合', exitFullscreenTooltip: '退出全屏 (F)', fullscreenTooltip: '全屏显示 (F)',
    muteSound: '静音 (M)', unmuteSound: '取消静音 (M)', soundVolume: '音效音量',
    mute: '静音', publicTile: '公共地块', price: '地价',
    upgrade: '升级费', lotValue: '地产估值', levelHeading: '等级',
    rentHeading: '租金', specialValue: 'X', notUpgradable: '不可升级',
    group: '所属组合', unowned: '无主空地', mortgaged: '已抵押',
    joinRoom: '加入房间', createRoom: '创建房间', enterRoomCode: '输入 6 位房间号',
    roomCapacity: '最多支持 4 名玩家', back: '返回', join: '加入', spectate: '观战',
    create: '创建', roomNumber: '房间号', roomPlaceholder: '000000',
    yourName: '你的昵称', defaultName: '留空使用默认昵称', gameName: 'AroundWorld',
    // Keep English pixel logo unchanged.
    logoAround: 'AROUND', logoWorld: 'WORLD',
    titleHint: '左键拖拽平移 \u00a0|\u00a0 右键拖拽旋转 \u00a0|\u00a0 滚轮缩放', version: 'AROUNDWORLD v0.1', waitingPlayer: '等待玩家加入……',
    addBot: '+ 电脑', host: '房主', offline: '离线',
    remove: '移除', copied: '已复制！', lobby: '房间大厅',
    extraPlayerNeeded: '至少需要 2 名玩家', startGame: '开始游戏', waitingHost: '等待房主开始',
    copyCode: '复制房间号', copyLink: '复制链接', gameSetup: '对局设置',
    copySpectateLink: '复制观战链接', spectators: '观战', allow: '允许', spectatorsOff: '关闭',
    spectatingLobby: '以观众身份加入', spectatingMode: '观战中',
    presetsLabel: '预设', presets: { 'core-44': '经典街机', 'world-92': '环球 92' },
    mapLabel: '地图', maps: { 'core-44': '精简世界 44', 'world-92': '环球地图 92' },
    dlcsLabel: '扩展包', noDlcs: '无（纯 Core）', dlcs: { 'legacy-world': '现行整合包' },
    dlcReasons: {
      missingMapTag: '当前地图不支持此扩展包。', tooFewTiles: '当前地图的格数不足。',
      missingDlc: '请先启用所需的前置扩展包。', conflictingDlcs: '与已启用的扩展包冲突。',
      requiredByMap: '当前地图必须启用此扩展包。',
    },
    gameModeLabel: '游戏模式', roundsLabel: '总回合数', startingCash: '初始现金',
    disconnected: '连接已断开', quitTitle: '返回主菜单？', quit: '退出对局',
    quitNote: '放弃本局，资产归还银行且无法重连。', menu: '菜单', resume: '继续游戏',
    autoFocus: '自动聚焦当前行动玩家', fullscreen: '全屏显示', forfeit: '认输 / 退出',
    bankruptTitle: '主动破产？', bankrupt: '宣告破产', bankruptNote: '资产归还银行并出局，仍可留在房间观战。',
    graphicsQuality: '画质档位', fpsLimit: '帧率上限', fpsUnlimited: '不限', resolution: '渲染分辨率',
    shadows: '阴影质量', waterReflection: '水面反射', ambientOcclusion: '环境光遮蔽',
    nightLighting: '夜间间接光', bloom: '夜间泛光', optionOn: '开', optionOff: '关',
    preview: '预览', previewInvalid: '无效的卡片预览 JSON', devFocus: '聚焦',
    devStrike: '空袭', devLook: '查看', devStageOnly: '纯舞台',
    devCamera: '视角', devFit: '全图', devReset: '重置',
    devOrbit: '环绕', devTime: '时间', devPause: '暂停',
    devLive: '实时', devAnimation: '动画', devAudio: '音效',
    devTarget: '目标', devTeleport: '瞬移', devMove: '移动',
    devLand: '停留', devDeed: '地契', devGive: '赋予',
    devClear: '清空', devSet: '设定', devRoom: '房间',
    devPauseGame: '暂停对局', devDraws: '后续抽牌（骰子、新闻编号…）', devSample: '示例',
    devShow: '显示', devJson: 'JSON', dev: 'DEV',
    devQuick: '快速 4 人',
    priceAction: (mode, price) => `${mode === 'buy' ? '购买' : mode === 'upgrade' ? '升级' : '强制买下'} ${money(price)}`,
    buyoutNote: () => `已抵押（免租）。可付估值的 ${economy.mortgagedBuyoutRate} 倍强买并解押，保留原等级。`,
    depositSubtitle: (step) => step ? `银行 · ${step.join('/')}` : '银行',
    depositAction: (principal) => `存入 ${money(principal)}`,
    depositNote: () => '到期前锁定；无力支付时自动提前取回本金（无息）。',
    roundCount: (rounds) => `${rounds} 回合`,
    depositPayout: (rounds) => `${rounds} 回合后到期本息`,
    resultPlayers: (count) => `${count} 名玩家`,
    resultOut: (round) => `你在第 ${round} 回合出局`,
    resultRank: (rank, count) => `你在 ${count} 名玩家中位列第 ${rank + 1} 名`,
    bankruptRound: (round) => `第 ${round} 回合破产`,
    casinoRoll: (bet) => `下注掷骰 ${money(bet)}`,
    casinoRollAgain: (bet) => `再掷一次 ${money(bet)}`,
    casinoBet: (bet) => `下注 ${money(bet)}`,
    casinoNote: (variant, stake) => variant === 'lucky'
      ? `中 1 颗返 ${money(luckyCasinoPayoutFor(balance, stake, 1))} · 中 2 颗返 ${money(luckyCasinoPayoutFor(balance, stake, 2))}。最多 2 次，连中两次头奖进监狱。`
      : `7 点返 ${money(stakesCasinoPayoutFor(balance, stake, 7))} · 12 点返 ${money(stakesCasinoPayoutFor(balance, stake, 12))}。最多 2 次，连掷同对子且和 > 7 进监狱。`,
    jackpot: (number, gain) => `头奖！双 ${number} = +${money(gain)}`,
    casinoHit: (number, gain) => m`命中一个 ${String(number)}：${M(gain)}`,
    casinoMiss: (number) => `未掷出 ${number}！`,
    casinoTotal: (total, net) => m`总点数 ${String(total)}：${M(net)}`,
    roundHeading: (round) => `第 ${round} 回合`,
    roundLimit: (round) => `/ ${round}`,
    portfolioDeposit: (principal, payout, remainingRounds) => `定期存款 ${money(principal)}：${remainingRounds} 回合后到期返还 ${money(payout)}。`,
    spectating: (round) => `第 ${round} 回合出局 · 观战中`,
    spectatorCount: (count) => `${count} 人观战`,
    waitingFor: (player) => m`等待 ${P(player)} 行动`,
    deedValue: (value) => `估值 ${money(value)}`,
    monopolyRent: () => m`同地区垄断：${{ k: 'bold', text: `租金 +${percent(city.monopolyRentBonus)}`, tone: 'gold' }}。`,
    tileCount: (count) => `共 ${count} 处`,
    owns: (player) => `${player} 持有`,
    joiningRoom: (code) => `正在加入房间 ${code}`,
    switchBot: (hint) => `${hint} — 点击切换策略`,
    lobbyPlayers: (count, max) => `玩家 ${count} / ${max}`,
    room: (code) => `房间 ${code}`,
    debugTile: (index, name, variant) => `${index} ${name}${variant ? ` (${ui.debugCasino[variant]})` : ''}`,
    debugCameraReadout: (zoom, fit, lod, elevation) => `z ${zoom.toFixed(2)} · fit ${fit.toFixed(2)} · ${lod} · ${Math.round(elevation)}°`,
    stepSpeed: (speed) => `${speed}x`,
    casinoTally: { bets: '总下注', won: '总返还', net: '净盈亏' },
    ordinals,
    camera: { in: '放大（或滚轮）', out: '缩小（或滚轮）', follow: '聚焦当前玩家', map: '总览全图' },
    debugAudio: {
      'STEP+': '加档', 'STEP-': '减档',
      SELECT: '选中', 'CARD+': '开卡', VOL: '音量', PRESS: '按下', DICE: '掷骰',
      DOUBLES: '再掷', HOP: '跳步', TELE: '传送', BUY: '购买', UPGRADE: '升级', FREE: '免费升级', ROOF: '封顶', COMPLETE: '集齐',
      MORT: '抵押', FORCED: '抵押还款', REDEEM: '赎回', CHANGE: '零星入账', GAIN: '入账', LOSS: '扣款', TURN: '轮次', WARN: '警告', IMPACT: '打击',
      NEWS: '新闻', BET: '下注', HIT: '中奖', JACKPOT: '头奖', JAIL: '入狱', OUT: '出局', WIN: '胜利', END: '结束',
    },
    debugSamples: { notice: '公告', news: '新闻', deed: '地契', pick: '选择', confirm: '确认', deposit: '定期' },
    debugLods: ['远', '中', '近'],
    debugCasino: { lucky: '幸运', stakes: '豪赌' },
    stepDuration: (seconds) => `+${seconds}s`,
    settingsTabs: { general: '通用', audio: '音频', video: '视频' },
    qualityTiers: { low: '低', medium: '中', high: '高', custom: '自定义' },
    qualityLevels: { off: '关', low: '低', medium: '中', high: '高' },
    debugTabs: { scene: '场景', game: '对局', audio: '音效', cards: '卡片', perf: '性能' },
    debugStatus: {
      none: ['无对局', '点击「快速 4 人」开始。'],
      plain: ['非调试房', '当前房间不是调试房间。'],
      wait: ['等待中', '等待轮到你掷骰子。'],
      go: ['就绪', '指令会在掷骰前执行。'],
    },
  };

  return {
    ui, tiles, regions, investments, specialCities, publicEffects, casinoEffects, taxEffects, levels: ['空地', '1级', '2级', '3级'], level,
    news, newsCategories: { money: '财富', asset: '资产', players: '玩家', position: '位移', action: '行动', weather: '天气' },
    newsText(card) {
      const { text } = news[card.id];
      return typeof text === 'string' ? text : text(card.effect);
    },
    log, toast: toastCopy, pick, confirm, notice, rules,
    connection: {
      'no-room': '未找到该房间', full: '房间已满', started: '游戏已经开始', busy: '暂无可用房间',
      'spectators-disabled': '房主已关闭观战', 'spectators-full': '观战人数已满',
      cancelled: '已取消', replaced: '你已在其他标签页加入了该房间', closed: '房间已关闭',
      unreachable: '无法连接到服务器', lost: '连接已断开',
    },
    bots: {
      rational: { label: '理性型', hint: '稳健均衡，注重性价比' },
      averse: { label: '保守型', hint: '偏好保留充足现金储备' },
      gambler: { label: '赌徒型', hint: '激进下注，偏好高风险高回报' },
      shark: { label: '鲨鱼型', hint: '主动针对领先者施压' },
    },
    modes: { limited: '限回合模式', endless: '无尽模式' },
  };
}
