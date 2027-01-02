import type { CasinoVariant, InvestmentTileKind } from './balance.ts';
import type { RegionKey } from './catalog.ts';
import type { EconomyAction, EconomyEv, EconomyState } from './economy/index.ts';
import type { DlcId, MapId } from './match.ts';

// ---- State: what the server decides and every client mirrors (see `apply` in state.ts) ----
export type Mode = 'limited' | 'endless';
export interface Settings { mode: Mode; rounds: number; mapId?: MapId; dlcs?: readonly DlcId[] }
export type ResolvedSettings = Required<Settings>;
export type Step = 'redeem' | 'roll' | 'move' | 'resolve';
export type Flag = 'jail' | 'party' | 'stay';

export interface Player { name: string; color: number; cash: number; deposit: Deposit | null; tile: number; jail: boolean; party: boolean; stay: boolean; bankruptRound: number }
export interface Deposit { principal: number; termRounds: number; placedRound: number } // matures at placedRound + termRounds
export interface Owned { owner: number; level: number; mortgaged: boolean; earnedCash?: number } // earnedCash: what the tile has paid this owner so far, absent: nothing
export interface LogLine { id: number; round: number; entry: LogEntry } // id: counts up from 1, so a line keeps its React key as newer ones are added above it
export interface GameState {
  settings: Settings;
  economy?: EconomyState;
  players: Player[];
  ownedByTile: Record<number, Owned>;
  turnOrder: number[];
  turnIndex: number;
  round: number;
  step: Step | null;
  bankruptOrder: number[];
  over: boolean;
  log: LogLine[]; // newest first
}

// ---- Cards ----
export type Notice = { k: 'bankrupt'; player: number; owed: number; raised: number; creditor: number | null };
export type NewsCategory = 'money' | 'asset' | 'players' | 'position' | 'action' | 'weather';
export type NewsId =
  | 'lostWallet' | 'scratchCard' | 'investmentIncentive' | 'distantWill' | 'insuranceAdjustment' | 'luxuryScam' | 'hushMoney' | 'homeRepairs'
  | 'oilDiscovery' | 'greenEnergy' | 'touristSeason' | 'offSeason' | 'cargoPeak' | 'piracy' | 'buildingBoom' | 'housingBubble' | 'armsRace' | 'tensions' | 'laborStrike'
  | 'weddingBells' | 'grandBanquet' | 'pickpocket' | 'hustler' | 'findersKeepers'
  | 'olympicFever' | 'visaCrackdown' | 'studyTour'
  | 'buyOneGetOne' | 'worldTour' | 'hotDestination' | 'homecoming' | 'shoddyConstruction' | 'courtMartial' | 'straitStandoff' | 'fuelSurplus'
  | 'windsOfChange' | 'bodySwap' | 'waitForMe' | 'blindDate' | 'runningMan'
  | 'severeCold' | 'heatWave' | 'gale' | 'heavyRain';
export type NewsEffect =
  | { k: 'cash'; amount: number }
  | { k: 'assetCash'; kinds: readonly InvestmentTileKind[]; amount: number }
  | { k: 'collectAll'; amount: number }
  | { k: 'payAll'; amount: number }
  | { k: 'passedPlayers'; amount: number; count: number }
  | { k: 'payNearestBehind'; amount: number; hasTarget: boolean }
  | { k: 'tileFee'; tile: number; amount: number; toOwner: boolean }
  | { k: 'regionFee'; region: RegionKey; amount: number }
  | { k: 'extraTurn' }
  | { k: 'backward' }
  | { k: 'jumpPlace'; tile: number }
  | { k: 'homecoming'; kinds: readonly InvestmentTileKind[]; fee: number }
  | { k: 'shoddyConstruction'; kinds: readonly InvestmentTileKind[] }
  | { k: 'jailOwners'; kinds: readonly InvestmentTileKind[] }
  | { k: 'stayOwners'; kinds: readonly InvestmentTileKind[] }
  | { k: 'extraStepsOwners'; kinds: readonly InvestmentTileKind[] }
  | { k: 'shiftOwners'; kinds: readonly InvestmentTileKind[] }
  | { k: 'bodySwap' }
  | { k: 'waitForMe' }
  | { k: 'blindDate' }
  | { k: 'runningMan' }
  | { k: 'weather'; regions: readonly RegionKey[] };
export interface NewsCard { id: NewsId; deck?: 'news' | 'luck'; category: NewsCategory; amount?: number; effect: NewsEffect }

export type BonusTrigger =
  | { k: 'bankMoney' | 'doubles' | 'news' | 'jail'; player: number }
  | { k: 'upgrade'; player: number; tile: number };

export type CashReason =
  | { k: 'economyAction'; category: string }
  | { k: 'startPass' | 'startLand' | 'devCash' }
  | { k: 'oilCompanyPass' | 'chokepointToll' | 'hongKongLevy' | 'cityRent' | 'transportCompanyRent' | 'nightclub' | 'casinoBet'; tile: number }
  | { k: 'propertyBuy' | 'propertyBuyout' | 'militaryStrikeLoot' | 'stockExchangeDividend' | 'taxFlat' | 'taxPercentage'; tile: number }
  | { k: 'propertyUpgrade'; tile: number; level: number }
  | { k: 'lasVegas' | 'casinoStakesWin'; tile: number; diceSum: number }
  | { k: 'casinoLuckyWin'; tile: number; dieA: number; dieB: number; pickedNumber: number }
  | { k: 'mortgage' | 'redeem' | 'militaryStrikeFee'; tiles: readonly number[] }
  | { k: 'depositPlacement' | 'depositEarly'; termRounds: number }
  | { k: 'depositMature'; termRounds: number; principal: number; interest: number }
  | { k: 'bonus'; tile: number; trigger: BonusTrigger }
  | { k: 'news'; id: NewsId };

export type LogEntry =
  | { k: 'cash'; player: number; delta: number; reason: CashReason; mode?: 'partial' }
  | { k: 'transfer'; payer: number; recipient: number; amount: number; reason: CashReason; mode?: 'partial' | 'bankrupt' }
  | { k: 'gameStart' }
  | { k: 'turnStart' | 'bankrupt' | 'tripleDoubles' | 'sentToJail' | 'straitStandoff' | 'fuelSurplus' | 'weatherSlow'; player: number }
  | { k: 'lowered'; tile: number; level: number }
  | { k: 'stopAt'; player: number; tile: number }
  | { k: 'freeUpgrade'; player: number; tile: number; level: number }
  | { k: 'freeMilitaryStrike'; player: number; tiles: readonly number[] }
  | { k: 'lasVegasRoll'; player: number; tile: number; diceSum: number }
  | { k: 'newsDrawn'; id: NewsId; deck?: 'news' | 'luck' }
  | { k: 'bodySwap'; player: number; other: number }
  | { k: 'waitForMe'; player: number; other: number; met: boolean };

export type ToastData =
  | { k: 'conceded' | 'depositEarly' | 'forfeited' | 'tripleDoubles' | 'doubles' | 'jailedOwner' | 'bail' | 'sentToJail'; player: number }
  | { k: 'bonus'; player: number; tile: number; amount: number }
  | { k: 'forcedMortgage' | 'depositMature' | 'startPass'; player: number; amount: number }
  | { k: 'depositPlacement'; player: number; principal: number; termRounds: number }
  | { k: 'devDraw'; draws: readonly number[] }
  | { k: 'blindDate'; player: number; other: number }
  | { k: 'oilCompanyPass' | 'chokepointToll' | 'hongKongLevy' | 'stockExchangeDividend' | 'taxFlat' | 'taxPercentage' | 'nightclub'; tile: number; amount: number }
  | { k: 'buy'; player: number; tile: number }
  | { k: 'buyout'; player: number; tile: number; from: number }
  | { k: 'upgrade'; tile: number; level: number }
  | { k: 'mortgagedLot'; tile: number }
  | { k: 'militaryStrike'; player: number; tile: number; fee: number }
  | { k: 'lasVegasRoll'; tile: number; diceSum: number; fee: number }
  | { k: 'startLand'; amount: number }
  | { k: 'teleport'; tile: number; to: number }
  | { k: 'skip'; player: number; reason: Flag };

export interface OrderPass { group: number[]; rolls: [number, number][] } // one round of rolls for `group`, aligned
export interface RankRow { player: number; netWorth: number }

// The casino card is one card across several steps; every step carries all of it.
export type CasinoRoll = [dieA: number, dieB: number, gain: number, stake: number, pickedNumber?: number];
export interface CasinoView {
  visitId: number; variant: CasinoVariant;
  stage: 'bet' | 'again' | 'end' | 'cash'; // 'again': a further wager on offer (it may be declined); 'end': the result stays up a moment; 'cash': the player cashed out, the card just closes
  bet: number; maxBet: number;
  rolls: CasinoRoll[]; won: number; jailed: boolean;
}

// ---- Prompts: a decision asked of one player ----
export interface PickItem { index: number; level?: number; amount?: number; owned?: Owned; tile?: number }
export type PickRule =
  | { k: 'redeem'; cash: number } // pay for what you pick, from `cash`
  | { k: 'raise'; cash: number; need: number } // raise enough to cover `need`
  | { k: 'any' } // at least one
  | { k: 'one' } // exactly one
  | { k: 'upTo'; max: number }; // 1..max items
export type PickContext =
  | { reason: 'forcedMortgage' }
  | { reason: 'redeem' }
  | { reason: 'bankMortgage'; hasDepositStep: boolean }
  | { reason: 'militaryStrike'; tile: number; fee: number; maxTargets: number; lootRate: number }
  | { reason: 'shoddyConstruction' }
  | { reason: 'bodySwap' };
export type ConfirmContext = { reason: 'bail'; tile: number; bonus: number };
export type Prompt =
  | { k: 'roll'; economyActionsUsed?: number }
  | { k: 'deed'; tile: number; mode: 'buy' | 'upgrade' | 'buyout'; price: number }
  | { k: 'pick'; of: 'tile' | 'player'; context: PickContext; items: PickItem[]; rule: PickRule; optional?: boolean }
  | { k: 'confirm'; context: ConfirmContext }
  | { k: 'news'; card: NewsCard }
  | { k: 'deposit'; maxPrincipal: number; step?: [current: number, total: number] }
  | { k: 'casino'; view: CasinoView };
// What the roll question of a dev room takes besides the roll (see `Game.debug`).
export type Cmd =
  | { c: 'draw'; draws: number[] } // the next random draws (dice, news card, coin flip) come out as these, in order; none: back to chance
  | { c: 'cash'; player: number; cash: number }
  | { c: 'own'; tile: number; owned: Owned | null }
  | { c: 'goto'; player: number; tile: number; resolveLanding: boolean }; // and stop there, which is the turn (it takes the roll's place)
export type Answer = boolean | number[] | null | { act: 'roll'; bet: number; pickedNumber?: number } | { act: 'cash' } | { principal: number; termRounds: number } | Cmd | EconomyAction;

// ---- Events: the one stream the game is told in ----
export type Ev =
  | { t: 'economy'; ev: EconomyEv }
  | { t: 'start'; state: GameState }
  | { t: 'order'; passes: OrderPass[]; order: number[] }
  | { t: 'turn'; turnIndex: number; round: number }
  | { t: 'step'; step: Step | null }
  | { t: 'dice'; dieA: number; dieB: number }
  | { t: 'move'; player: number; to: number; how: 'hop' | 'jump' }
  | { t: 'militaryStrike'; from: number; to: number } // a military launch: the impact precedes the target's `own` downgrade
  | { t: 'cash'; player: number; delta: number }
  | { t: 'deposit'; player: number; deposit: Deposit | null } // a fixed deposit placed or gone (matured, withdrawn early, lost to bankruptcy): the money side is told by `cash`
  | { t: 'own'; tile: number; owned: Owned | null }
  | { t: 'earn'; tile: number; amount: number } // the tile paid its owner `amount` (the money side is told by `cash`)
  | { t: 'flag'; player: number; flag: Flag; active: boolean }
  | { t: 'bankrupt'; player: number }
  | { t: 'toast'; toast: ToastData }
  | { t: 'log'; entry: LogEntry }
  | { t: 'selectTile'; player: number; tile: number } // show the tile in the player's side panel
  | { t: 'skip'; player: number; reason: Flag } // a skipped turn
  | { t: 'notice'; notice: Notice }
  | { t: 'news'; card: NewsCard }
  | { t: 'casino'; view: CasinoView }
  | { t: 'sync'; id: number }
  | { t: 'ask'; id: number; player: number; prompt: Prompt }
  | { t: 'clock'; remainingMs: number; totalMs?: number } // the open prompt takes its default answer in `remainingMs` if nobody answers first (set again when somebody connects or leaves; 0: no clock — the game waits, or the player is a bot)
  | { t: 'paused'; paused: boolean } // a dev room froze or unfroze its question clocks: no prompt times out while frozen, answers are still taken
  | { t: 'close'; id: number } // the prompt `id` was answered (or timed out)
  | { t: 'over'; rank: RankRow[] };
