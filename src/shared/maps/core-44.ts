import { city, investment, pub } from '../catalog.ts';
import type { MapDef } from '../match.ts';

const entries = [
  pub('start'), city('russia', 'yekaterinburg'), investment('chokepoint', 'bering-strait'), city('russia', 'moscow'),
  city('russia', 'saint-petersburg'), investment('transport-company', 'maersk'), city('eastern-europe', 'warsaw'),
  pub('tax-bureau', { taxVariant: 'flat' }), city('eastern-europe', 'prague'), city('eastern-europe', 'vienna'),
  pub('jail'), city('western-europe', 'berlin'), pub('luck'),
  city('western-europe', 'paris'), city('western-europe', 'london'), pub('lse'),
  city('united-states', 'washington'), city('united-states', 'chicago'), pub('casino', { casinoVariant: 'stakes' }),
  city('united-states', 'san-francisco'), investment('transport-company', 'united-airlines'),
  city('south-america', 'bogota'), pub('tax-bureau', { taxVariant: 'percentage' }), city('south-america', 'buenos-aires'),
  city('south-america', 'brasilia'), pub('go-to-jail'), city('africa', 'pretoria'),
  pub('luck'), city('africa', 'tunis'), city('africa', 'cairo'), pub('nightclub'),
  city('southeast-asia', 'kuala-lumpur'), investment('chokepoint', 'strait-of-malacca'), city('southeast-asia', 'bangkok'),
  investment('transport-company', 'china-railway'), city('china', 'shenzhen'),
  investment('construction-company', 'cscec'), city('china', 'shanghai'), city('china', 'beijing'), pub('area-51'),
  city('japan-korea', 'tokyo'), pub('luck'), city('japan-korea', 'osaka'), city('japan-korea', 'seoul'),
];

export const CORE_44_MAP: MapDef = {
  id: 'core-44',
  tags: ['core'],
  allowedModes: ['endless', 'limited'],
  layout: { moves: 'N3 W1 N3 E1 N3 W3 S1 W3 N1 W3 S3 E1 S3 W1 S3 E3 N1 E3 S1 E3' },
  balance: { economy: { startCash: 15000, startPassBonus: 1500, startLandBonus: 2000 } },
  slots: entries.map((base) => ({ base })),
  demo: {
    lots: {
      1: [0, 1], 3: [0, 2], 4: [0, 1], 5: [1, 0], 6: [1, 2], 9: [1, 1], 11: [2, 2], 13: [2, 3],
      14: [0, 3], 16: [3, 2], 19: [3, 3], 20: [1, 0], 21: [0, 1], 24: [0, 2], 26: [3, 1], 29: [3, 2],
      31: [1, 2], 33: [1, 1], 34: [2, 0], 35: [0, 3], 37: [1, 2], 38: [2, 1], 40: [2, 3], 43: [2, 2],
    },
    tokenTiles: [0, 11, 22, 33],
  },
};
