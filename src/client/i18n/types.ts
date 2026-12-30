import type { CasinoVariant, InvestmentTileKind, SpecialCityTileId } from '../../shared/balance';
import type { PublicTileKind, RegionKey, TaxVariant, TileId } from '../../shared/catalog';
import type { DlcId, MapId } from '../../shared/match';
import type { BotStrategy, Fail } from '../../shared/protocol';
import type { AUDIO_AUDITIONS } from '../audio';
import type { QualityTier } from '../render/quality';
import type { LogEntry, Mode, NewsCard, NewsCategory, NewsEffect, NewsId, Notice, Prompt, ToastData } from '../../shared/types';

export type Locale = 'en' | 'zh-CN';
export type Tone = '' | 'good' | 'bad';
export type DisconnectReason = 'cancelled' | 'replaced' | 'closed' | 'unreachable' | 'lost';
export type ConnectionError = Fail | DisconnectReason;

export type RichPart =
  | string
  | { k: 'player'; player: number; plain?: boolean }
  | { k: 'tile'; tile: number; bold?: boolean }
  | { k: 'bold'; text: string; tone?: 'gold' }
  | { k: 'signedMoney'; amount: number };
export type RichText = readonly RichPart[];

export type RuleSection = 'goal' | 'turn' | 'cities' | 'debt' | 'tiles' | 'controls';
export type RuleBlock = { k: 'heading'; text: string } | { k: 'paragraph'; parts: RichText } | { k: 'list'; items: RichText[] };
export interface RulePage { label: string; blocks: RuleBlock[] }
interface CardHeading { title: string; sub: RichText; tone: number }
export interface PickPresentation extends CardHeading { hint: string; label: string; skip?: string; summary?: string }
export interface ConfirmPresentation extends CardHeading { body: RichText; yes: string; no: string }
export interface NoticePresentation extends CardHeading { body: RichText; label: string }
export interface ToastPresentation { parts: RichText; tone: Tone }
export interface NewsStory { title: string; text: string | ((effect: NewsEffect) => string) }

type UiLabel =
  | 'pageTitle' | 'language' | 'switchLanguageTooltip' | 'settings'
  | 'viewBoard' | 'gotIt' | 'ok' | 'skip' | 'leave' | 'cancel' | 'howToPlay' | 'helpTooltip'
  | 'rulesSubtitle' | 'luck' | 'news' | 'drawAgain' | 'keep' | 'newsRedraw' | 'selectedRaises' | 'stillToPay' | 'covered'
  | 'cost' | 'cashLeft' | 'fixedDeposit' | 'max' | 'ratePerRound' | 'interestAtMaturity' | 'orderTitle' | 'orderSubtitle'
  | 'letsGo' | 'youWin' | 'gameOver' | 'mainMenu' | 'playAgain' | 'you' | 'luckyCasino'
  | 'stakesCasino' | 'luckySubtitle' | 'stakesSubtitle' | 'cashOut' | 'goToJail' | 'collect' | 'allIn' | 'pickNumber'
  | 'feelingLucky' | 'jackpotJail' | 'repeatPairJail' | 'round' | 'endlessRound' | 'paused' | 'menuTooltip' | 'inJail'
  | 'out' | 'off' | 'party' | 'stay' | 'netWorth' | 'cities' | 'investments'
  | 'mortgagedTooltip' | 'chooseTile' | 'hoverTile' | 'specialCityTooltip' | 'showTile' | 'tile' | 'collapseTile'
  | 'showLog' | 'log' | 'collapseLog' | 'bot' | 'jail' | 'closePortfolio' | 'cash' | 'deposit'
  | 'lots' | 'earned' | 'noProperties' | 'investmentsHeading' | 'mortgageBadge' | 'mortgageSuffix' | 'space' | 'showCard' | 'scrollLeft'
  | 'scrollRight' | 'special' | 'widerScreen' | 'widerScreenNote' | 'fullscreenButton' | 'fullscreenKey' | 'rollDice' | 'endTurn'
  | 'exitFullscreenTooltip' | 'fullscreenTooltip' | 'muteSound' | 'unmuteSound' | 'soundVolume' | 'mute' | 'publicTile' | 'price'
  | 'upgrade' | 'lotValue' | 'levelHeading' | 'rentHeading' | 'specialValue' | 'notUpgradable' | 'group' | 'unowned'
  | 'mortgaged' | 'joinRoom' | 'createRoom' | 'enterRoomCode' | 'roomCapacity' | 'back' | 'join' | 'spectate' | 'create'
  | 'roomNumber' | 'roomPlaceholder' | 'yourName' | 'defaultName' | 'gameName' | 'logoAround' | 'logoWorld'
  | 'titleHint' | 'version' | 'waitingPlayer' | 'addBot' | 'host' | 'offline' | 'remove' | 'copied'
  | 'lobby' | 'extraPlayerNeeded' | 'startGame' | 'waitingHost' | 'copyCode' | 'copyLink' | 'gameSetup' | 'gameModeLabel'
  | 'copySpectateLink' | 'spectators' | 'allow' | 'spectatorsOff' | 'spectatingLobby' | 'spectatingMode'
  | 'presetsLabel' | 'mapLabel' | 'dlcsLabel' | 'noDlcs'
  | 'roundsLabel' | 'startingCash' | 'disconnected' | 'quitTitle' | 'quit' | 'quitNote' | 'menu' | 'resume'
  | 'autoFocus' | 'fullscreen' | 'forfeit' | 'bankruptTitle' | 'bankrupt' | 'bankruptNote' | 'preview' | 'previewInvalid'
  | 'graphicsQuality' | 'fpsLimit' | 'fpsUnlimited' | 'resolution' | 'shadows' | 'waterReflection' | 'ambientOcclusion'
  | 'nightLighting' | 'bloom' | 'optionOn' | 'optionOff'
  | 'devFocus' | 'devStrike' | 'devLook' | 'devStageOnly' | 'devCamera' | 'devFit' | 'devReset' | 'devOrbit'
  | 'devTime' | 'devPause' | 'devLive' | 'devAnimation' | 'devAudio' | 'devTarget' | 'devTeleport' | 'devMove'
  | 'devLand' | 'devDeed' | 'devGive' | 'devClear' | 'devSet' | 'devRoom' | 'devPauseGame' | 'devDraws'
  | 'devSample' | 'devShow' | 'devJson' | 'dev' | 'devQuick';

interface UiMessages extends Record<UiLabel, string> {
  presets: Record<string, string>;
  maps: Record<MapId, string>;
  dlcs: Record<DlcId, string>;
  dlcReasons: Record<string, string>;
  priceAction(mode: 'buy' | 'upgrade' | 'buyout', price: number): string;
  buyoutNote(): string;
  depositSubtitle(step?: [current: number, total: number]): string;
  depositAction(principal: number): string;
  depositNote(): string;
  roundCount(rounds: number): string;
  depositPayout(rounds: number): string;
  resultPlayers(count: number): string;
  resultOut(round: number): string;
  resultRank(rank: number, count: number): string;
  bankruptRound(round: number): string;
  casinoRoll(bet: number): string;
  casinoRollAgain(bet: number): string;
  casinoBet(bet: number): string;
  casinoNote(variant: CasinoVariant, stake: number): string;
  jackpot(number: number, gain: number): string;
  casinoHit(number: number, gain: number): RichText;
  casinoMiss(number: number): string;
  casinoTotal(total: number, net: number): RichText;
  roundHeading(round: number): string;
  roundLimit(round: number): string;
  portfolioDeposit(principal: number, payout: number, remainingRounds: number): string;
  spectating(round: number): string;
  spectatorCount(count: number): string;
  waitingFor(player: number): RichText;
  deedValue(value: number): string;
  monopolyRent(): RichText;
  tileCount(count: number): string;
  owns(player: string): string;
  joiningRoom(code: string): string;
  switchBot(hint: string): string;
  lobbyPlayers(count: number, max: number): string;
  room(code: string): string;
  debugTile(index: number, name: string, variant?: CasinoVariant): string;
  debugCameraReadout(zoom: number, fit: number, lod: string, elevation: number): string;
  stepSpeed(speed: number): string;
  casinoTally: { bets: string; won: string; net: string };
  ordinals: readonly [string, string, string, string];
  camera: Record<'in' | 'out' | 'follow' | 'map', string>;
  debugAudio: Record<typeof AUDIO_AUDITIONS[number], string>;
  debugSamples: Record<'notice' | 'news' | 'deed' | 'pick' | 'confirm' | 'deposit', string>;
  debugLods: readonly [string, string, string];
  debugCasino: Record<CasinoVariant, string>;
  stepDuration(seconds: number): string;
  settingsTabs: Record<'general' | 'audio' | 'video', string>;
  qualityTiers: Record<QualityTier, string>;
  qualityLevels: Record<'off' | 'low' | 'medium' | 'high', string>;
  debugTabs: Record<'scene' | 'game' | 'audio' | 'cards' | 'perf', string>;
  debugStatus: Record<'none' | 'plain' | 'wait' | 'go', readonly [string, string]>;
}

export interface LocaleCatalog {
  ui: UiMessages;
  tiles: Record<TileId, string>;
  regions: Record<RegionKey, string>;
  investments: Record<InvestmentTileKind, { label: string; effect: string }>;
  specialCities: Record<SpecialCityTileId, string>;
  publicEffects: Record<PublicTileKind, string>;
  casinoEffects: Record<CasinoVariant, string>;
  taxEffects: Record<TaxVariant, string>;
  levels: readonly [string, string, string, string];
  level(level: number): string;
  news: Record<NewsId, NewsStory>;
  newsCategories: Record<NewsCategory, string>;
  newsText(card: NewsCard): string;
  log(entry: LogEntry): RichText;
  toast(toast: ToastData): ToastPresentation;
  pick(player: number, prompt: Extract<Prompt, { k: 'pick' }>): PickPresentation;
  confirm(player: number, prompt: Extract<Prompt, { k: 'confirm' }>): ConfirmPresentation;
  notice(notice: Notice): NoticePresentation;
  connection: Record<ConnectionError, string>;
  bots: Record<BotStrategy, { label: string; hint: string }>;
  modes: Record<Mode, string>;
  rules: Record<RuleSection, RulePage>;
}
