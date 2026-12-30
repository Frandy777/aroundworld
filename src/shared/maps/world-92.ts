import { city, investment, pub, specialCity } from '../catalog.ts';
import type { MapDef } from '../match.ts';

const entries = [
  pub('start'), city('oceania', 'wellington'), city('oceania', 'canberra'), city('oceania', 'sydney'),
  city('southeast-asia', 'jakarta'), specialCity('southeast-asia', 'singapore'), investment('chokepoint', 'strait-of-malacca'),
  city('southeast-asia', 'kuala-lumpur'), pub('casino', { casinoVariant: 'lucky' }), city('southeast-asia', 'bangkok'),
  pub('nightclub'), city('southeast-asia', 'hanoi'), pub('hkex'), specialCity('china', 'hong-kong'),
  city('china', 'shenzhen'), investment('construction-company', 'cscec'), city('china', 'taipei'), pub('news-agency'),
  city('china', 'shanghai'), investment('transport-company', 'china-railway'), city('china', 'beijing'),
  city('japan-korea', 'tokyo'), city('japan-korea', 'osaka'), city('japan-korea', 'seoul'),
  investment('military-base', 'west-sea-base'), specialCity('japan-korea', 'pyongyang'), pub('jail'),
  city('russia', 'vladivostok'), city('russia', 'yekaterinburg'), pub('news-agency'), city('russia', 'moscow'),
  city('russia', 'saint-petersburg'), city('eastern-europe', 'warsaw'), city('eastern-europe', 'prague'),
  city('eastern-europe', 'vienna'), city('eastern-europe', 'budapest'), pub('bank'), city('western-europe', 'berlin'),
  specialCity('western-europe', 'zurich'), investment('construction-company', 'vinci'), city('western-europe', 'paris'), pub('tax-bureau', { taxVariant: 'flat' }),
  city('western-europe', 'madrid'), investment('media-organization', 'bbc'), city('western-europe', 'london'), pub('lse'),
  investment('transport-company', 'maersk'), city('north-atlantic', 'copenhagen'), pub('news-agency'), city('north-atlantic', 'oslo'),
  pub('go-to-jail'), investment('chokepoint', 'bering-strait'), city('north-atlantic', 'ottawa'), pub('nasdaq'),
  specialCity('united-states', 'new-york'), city('united-states', 'washington'), investment('transport-company', 'united-airlines'),
  city('united-states', 'chicago'), investment('prison-island', 'devils-island'), city('united-states', 'san-francisco'),
  pub('casino', { casinoVariant: 'stakes' }), specialCity('united-states', 'las-vegas'), pub('nightclub'),
  investment('military-base', 'white-sands-base'), pub('area-51'), city('central-america', 'mexico-city'), city('central-america', 'havana'), pub('news-agency'),
  city('central-america', 'san-jose'), investment('chokepoint', 'panama-canal'), city('south-america', 'bogota'),
  investment('oil-company', 'pdvsa'), city('south-america', 'buenos-aires'), specialCity('south-america', 'rio'),
  city('south-america', 'brasilia'), city('africa', 'pretoria'), pub('news-agency'), city('africa', 'tunis'),
  city('africa', 'djibouti'), city('africa', 'cairo'), specialCity('middle-east', 'jerusalem'),
  investment('military-base', 'damascus-base'), city('middle-east', 'abu-dhabi'), investment('oil-company', 'saudi-aramco'),
  city('middle-east', 'dubai'), investment('chokepoint', 'strait-of-hormuz'), city('middle-east', 'tehran'), pub('tax-bureau', { taxVariant: 'percentage' }),
  city('south-asia', 'islamabad'), pub('news-agency'), city('south-asia', 'new-delhi'), city('south-asia', 'mumbai'),
];

const DEMO_LOTS: Record<number, [owner: number, level: number, mortgaged?: number]> = {
  1: [0, 3], 2: [0, 2], 3: [0, 1], 4: [1, 1], 5: [1, 2], 7: [1, 0], 9: [2, 1], 11: [2, 3],
  13: [0, 2], 14: [3, 1], 16: [3, 2], 18: [3, 0], 19: [2, 0], 21: [1, 3], 22: [1, 2, 1], 23: [1, 1],
  30: [0, 2], 37: [2, 2], 40: [2, 1], 44: [0, 3], 46: [0, 0], 54: [3, 3], 55: [3, 2], 56: [1, 0],
  65: [2, 1], 73: [3, 1], 83: [0, 0], 84: [0, 2],
};
const DEMO_TOKEN_TILES = [0, 23, 46, 69];

export const WORLD_92_MAP: MapDef = {
  id: 'world-92',
  tags: ['world-92'],
  requiredDlcs: ['legacy-world'],
  allowedModes: ['limited', 'endless'],
  layout: {
    moves: 'N6 W4 N3 E4 N6 W4 S4 W7 N4 W4 S6 E4 S3 W4 S6 E4 N4 E7 S4 E4',
    scenery: {
      islets: [[-33, -30, 4], [33, -30, 4], [-33, 30, 4], [33, 30, 4], [-82, -8, 7], [82, 10, 7]],
      dais: [0, 0, 3.75], shoreHalfExtent: 100, fitSpan: 104, panBounds: { x: 90, z: 60 },
    },
  },
  slots: entries.map((base) => ({ base })),
  demo: { lots: DEMO_LOTS, tokenTiles: DEMO_TOKEN_TILES },
};
