import { city, investment, pub } from '../catalog.ts';
import type { MapDef } from '../match.ts';

const entries = [
  pub('start'), city('africa', 'pretoria'), city('africa', 'tunis'), pub('casino', { casinoVariant: 'stakes' }),
  city('africa', 'cairo'), investment('chokepoint', 'strait-of-malacca'), city('china', 'shenzhen'),
  investment('transport-company', 'china-railway'), city('china', 'shanghai'), investment('construction-company', 'cscec'),
  city('china', 'beijing'), pub('luck'), city('japan-korea', 'tokyo'), city('japan-korea', 'osaka'),
  investment('military-base', 'west-sea-base'), city('japan-korea', 'seoul'), pub('jail'),
  city('russia', 'yekaterinburg'), pub('nightclub'), city('russia', 'moscow'),
  pub('tax-bureau', { taxVariant: 'flat' }), city('russia', 'saint-petersburg'),
  investment('transport-company', 'maersk'), city('eastern-europe', 'warsaw'), city('eastern-europe', 'prague'),
  city('eastern-europe', 'vienna'), pub('luck'), city('western-europe', 'berlin'), pub('go-to-jail'),
  city('western-europe', 'paris'), pub('lse'), city('western-europe', 'london'),
  investment('chokepoint', 'bering-strait'), city('united-states', 'washington'),
  investment('military-base', 'white-sands-base'), city('united-states', 'chicago'),
  investment('transport-company', 'united-airlines'), city('united-states', 'san-francisco'), pub('area-51'),
  city('south-america', 'bogota'), pub('luck'), city('south-america', 'buenos-aires'),
  pub('tax-bureau', { taxVariant: 'percentage' }), city('south-america', 'brasilia'),
];

export const CORE_44_MAP: MapDef = {
  id: 'core-44',
  tags: ['core'],
  allowedModes: ['endless', 'limited'],
  layout: { moves: 'N3 W1 N3 E1 N3 W3 S1 W3 N1 W3 S3 E1 S3 W1 S3 E3 N1 E3 S1 E3' },
  balance: { economy: { startCash: 15000 } },
  slots: entries.map((base) => ({ base })),
  demo: {
    lots: {
      1: [0, 1], 4: [0, 2], 6: [0, 3], 7: [1, 0], 8: [1, 2], 10: [2, 1], 12: [1, 3],
      15: [2, 2], 19: [3, 2], 21: [3, 1], 22: [1, 0], 24: [2, 1], 27: [2, 2], 29: [2, 3],
      31: [0, 3], 33: [3, 2], 36: [1, 0], 37: [3, 3], 41: [0, 1], 43: [0, 2],
    },
    tokenTiles: [0, 11, 22, 33],
  },
};
