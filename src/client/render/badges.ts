import type { TileId } from '../../shared/data';
import { BADGE_PAL, frameBadge, shadeCell } from './flags';

export { BADGE_PAL };

// 14x14 inner canvas + 1px 1px-chamfered selout border = 16x16 (matches 24x16 flags' corner radius & height).
// Hard bevel shading (top highlight, clean midtone body, bottom-right shadow) matching the app-badge look.
const BEVEL_SHADE = [
  '00000000000001',
  '00111111111111',
  '01111111111111',
  '11111111111111',
  '11111111111111',
  '11111111111111',
  '11111111111111',
  '11111111111111',
  '11111111111111',
  '11111111111112',
  '11111111111122',
  '21111111111222',
  '22222222222233',
  '22222222223333',
];

// Optional soft drop-shadow on background pixels directly below foreground emblem pixels.
const shadeSquareBadge = (art: string[], bg: string, dropShadow = true) => {
  const filled = art.map((row) =>
    [...row].map((c, x) => (c === '.' ? (x === 0 ? row[1] : row[row.length - 2]) || bg : c)),
  );
  const shaded = filled.map((row, y) =>
    row.map((c, x) => {
      let lv = Number(BEVEL_SHADE[y][x]) as 0 | 1 | 2 | 3;
      if (dropShadow && c === bg && y > 0 && filled[y - 1][x] !== bg) {
        lv = Math.min(3, lv + 1) as 0 | 1 | 2 | 3;
      }
      return shadeCell(c, lv);
    }).join(''),
  );
  return frameBadge(shaded);
};

interface BadgeSpec {
  bg: string;
  shadow?: boolean;
  art: string[];
}

const tileBlock = (art: string[]) => {
  const h = art.length;
  const shaded = art.map((row, y) =>
    [...row].map((c) => shadeCell(c, (y === 0 ? 0 : y === h - 1 ? 2 : 1) as 0 | 1 | 2 | 3)).join(''),
  );
  const edge = 'o'.repeat(art[0].length);
  return ['.' + edge + '.', ...shaded.map((r) => 'o' + r + 'o'), '.' + edge + '.'];
};

const bbcBadge = () => {
  const B = tileBlock(['BBBBBB', 'BwwwBB', 'BwBBwB', 'BwwwBB', 'BwBBwB', 'BwwwBB', 'BBBBBB']);
  const C = tileBlock(['BBBBBB', 'BBwwwB', 'BwBBBB', 'BwBBBB', 'BwBBBB', 'BBwwwB', 'BBBBBB']);
  const mid = B.map((_, y) => `${B[y]}.${B[y]}.${C[y]}`);
  const blank = '.'.repeat(mid[0].length);
  return [blank, blank, blank, ...mid, blank, blank, blank, blank];
};

const CUSTOM_BADGES: Partial<Record<TileId, () => string[]>> = {
  bbc: bbcBadge,
};

// 24x16 (22x14 inner + 1px chamfered selout) dark-navy & gold "SP" emblem for special cities.
const SP_ART = [
  'BBBBBBBBBBBBBBBBBBBBBB',
  'BGBBBBBBBBBBBBBBBBBBGB',
  'BBBBBBBBBBBBBBBBBBBBBB',
  'BBBBBYYYYYBBYYYYYBBBBB',
  'BBBBYYBBBBBBYYBBYYBBBB',
  'BBBBYYBBBBBBYYBBYYBBBB',
  'BBBBBYYYYBBBYYYYYBBBBB',
  'BBBBBBBBYYBBYYBBBBBBBB',
  'BBBBBBBBYYBBYYBBBBBBBB',
  'BBBBYYYYYBBBYYBBBBBBBB',
  'BBBBBBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBBBBBBB',
  'BGBBBBBBBBBBBBBBBBBBGB',
  'BBBBBBBBBBBBBBBBBBBBBB',
];

export const spBadgeRows = (): string[] => {
  const shaded = SP_ART.map((row, y) =>
    [...row].map((c, x) => {
      let lv: 0 | 1 | 2 | 3 = y === 0 ? 0 : y === 13 ? 3 : y === 12 ? 2 : 1;
      if (c === 'Y') lv = y <= 4 ? 0 : y >= 9 ? 2 : 1;
      else if (c === 'B' && y > 0 && SP_ART[y - 1][x] === 'Y') lv = 3;
      return shadeCell(c, lv);
    }).join(''),
  );
  return frameBadge(shaded);
};

const INVEST_BADGES: Partial<Record<TileId, BadgeSpec>> = {
  // United Airlines: blue square with sweeping white gridded globe from lower-left.
  'united-airlines': {
    bg: 'u',
    shadow: false,
    art: [
      '.uuuuuuuuuuuu.',
      'uuuuuuuuuuuuuu',
      'wwwwuuuuuuuuuu',
      'uuuwwwuuuuuuuu',
      'wwuwuwwuuuuuuu',
      'uuwuuwuwuuuuuu',
      'wwwwuwuuwwuuuu',
      'uuwuuwuwuwuuuu',
      'wuuwwwuuwuwuuu',
      'uwuuwuuwuuwuuu',
      'wuuwuuwwwuuwuu',
      'uuwuuwuuwuuwuu',
      'uwuuwuuwuuwuuu',
      '.wuuwuuwuuwuu.',
    ],
  },
  // Maersk: sky-blue rounded square with centered white seven-pointed star.
  maersk: {
    bg: 'L',
    art: [
      '.LLLLLLLLLLLL.',
      'LLLLLLwLLLLLLL',
      'LLLLLLwLLLLLLL',
      'LLwLLLwLLLwLLL',
      'LLLwwLwLwwLLLL',
      'LLLLwwwwwLLLLL',
      'LLLwwwwwwwLLLL',
      'LwwwwwwwwwwwLL',
      'LLLLwwwwwLLLLL',
      'LLLLwwLwwLLLLL',
      'LLLwwLLLwwLLLL',
      'LLLwLLLLLwLLLL',
      'LLwLLLLLLLwLLL',
      '.LLLLLLLLLLLL.',
    ],
  },
  // China Railway: white rounded square with classic red rail-and-ring emblem.
  'china-railway': {
    bg: 'w',
    art: [
      '.wwwwwwwwwwww.',
      'wwwwwRRRRwwwww',
      'wwwRRRRRRRRwww',
      'wwRRwwwwwwRRww',
      'wRRwwwwwwwwRRw',
      'wRwwwRRRRwwwRw',
      'wRwwwRRRRwwwRw',
      'wRwwwwRRwwwwRw',
      'wRwwwwRRwwwwRw',
      'wRRwwwRRwwwRRw',
      'wwRRwwRRwwRRww',
      'wwwwwRRRRwwwww',
      'wwwRRRRRRRRwww',
      '.wwwwwwwwwwww.',
    ],
  },
  // CSCEC: bright engineering-blue square with five-tower "cSCEc" silhouette.
  cscec: {
    bg: 'L',
    shadow: false,
    art: [
      '.LLLLLLLLLLLL.',
      'LLLwwLwwLwwLLL',
      'LLLwLLwLLwLLLL',
      'LLLwLLwLLwLLLL',
      'LLLwLLwLLwLLLL',
      'LLLwLLwLLwLLLL',
      'LLLwwLwLLwwLLL',
      'wwLLwLwLLwLLww',
      'wLLLwLwLLwLLwL',
      'wLLLwLwLLwLLwL',
      'wLLLwLwLLwLLwL',
      'wLLLwLwLLwLLwL',
      'wwLwwLwwLwwLww',
      '.LLLLLLLLLLLL.',
    ],
  },
  // Vinci: white rounded square with twin diagonal red linked geometric shapes.
  vinci: {
    bg: 'w',
    art: [
      '.wwwwwwwwwwww.',
      'wwwwwRRRwwwwww',
      'wwwwwRRRwwwwww',
      'wwwwwRRRwwwwww',
      'wwwwRRwwwwwwww',
      'wRRRRwwwwwRRww',
      'wRRRwwwwwRRRRw',
      'wRRRwwwwwRRRRw',
      'wwwwwwwwRRRRww',
      'wwwwwwwRRwwwww',
      'wwwwwRRRwwwwww',
      'wwwwwRRRwwwwww',
      'wwwwwRRRwwwwww',
      '.wwwwwwwwwwww.',
    ],
  },
  // Venezuela Oil (PDVSA): red rounded square with white four-way chevron circular emblem.
  'venezuela-oil': {
    bg: 'R',
    shadow: false,
    art: [
      '.RRRRRRRRRRRR.',
      'RRRRwwRRwwRRRR',
      'RRRwwRwwRwwRRR',
      'RRwRwwRRwwRwRR',
      'RRwwRwwwwRwwRR',
      'RwRwwRwwRwwRwR',
      'RwwRwwRRwwRwwR',
      'RwwRwwRRwwRwwR',
      'RwRwwRwwRwwRwR',
      'RRwwRwwwwRwwRR',
      'RRwRwwRRwwRwRR',
      'RRRwwRwwRwwRRR',
      'RRRRwwRRwwRRRR',
      '.RRRRRRRRRRRR.',
    ],
  },
  // Saudi Aramco: green-to-blue diagonal gradient with radiating white dotted starburst.
  'saudi-aramco': {
    bg: 'm',
    shadow: false,
    art: [
      '.muuuuuuuLLLL.',
      'mmwuuwuwuuLLLL',
      'mmmwuuwuwuLLLL',
      'mwmmwwuwwuwLLL',
      'mmwmmwwwwuuwLL',
      'mmmmmwwwwwwuLL',
      'mmmwwmwwwwuwwL',
      'mmwmwmmwwwwwuL',
      'mwmwmmmwmmwuwu',
      'NmmmNmmwmwmmuu',
      'NNmNNmmwmmwmuu',
      'NNNNNNwmmmwmum',
      'NNNNNNNNmmmwwu',
      '.NNNNNNNNmmmw.',
    ],
  },
  // Strait of Malacca: tropical green shores framing a diagonal blue shipping lane.
  'strait-of-malacca': {
    bg: 'm',
    shadow: false,
    art: [
      '.uuLmmmmmmmmm.',
      'uuuLmmNmmmmmmm',
      'uuuuLmmmmmmmmm',
      'muuuLmmNmmmmmm',
      'mmuuuLmmmmmmmm',
      'mNmuuuLmmmmmmm',
      'mmmuuwLLmmmmmm',
      'mmmmuwwLLmmNmm',
      'mNmmmuuuLLmmmm',
      'mmmmmmuuuLmmmm',
      'mmmmmmuuuLmmmN',
      'mmmNmmmuuuLmmm',
      'mmmmmmmmuuuLmm',
      '.mmmmmmmmuuuL.',
    ],
  },
  // Panama Canal: green banks, concrete walls, blue channel with twin miter lock gates.
  'panama-canal': {
    bg: 'm',
    shadow: false,
    art: [
      '.mmBuuuuuuBmm.',
      'mmNBuuLLuuBmmm',
      'mmmBwwuuwwBmmm',
      'mmmBuwwwwuBmmm',
      'mmmBuuLLuuBmNm',
      'mmNBuuuuuuBmmm',
      'mmmBuuwwuuBmmm',
      'mmmBuuwwuuBmmm',
      'mmmBuuuuuuBmNm',
      'mmmBwwuuwwBmmm',
      'mmmBuwwwwuBmmm',
      'mmNBuuuuuuBmmm',
      'mmmBuuLLuuBmmm',
      '.mmBuuuuuuBmm.',
    ],
  },
  // Strait of Hormuz: desert shores and hooked peninsula framing a deep blue sea lane.
  'strait-of-hormuz': {
    bg: 'x',
    shadow: false,
    art: [
      '.xxxxxxxxxxxx.',
      'xxxxxxxxxxxxxx',
      'xxxxxxxxxxxxxx',
      'xxxxxxxxUUUUxx',
      'xxxxxUUUUUUUUL',
      'xxxUUUUUUULLUU',
      'xxUUUUUwwUUUUU',
      'UUUUUxxxUUUUUU',
      'UUUUxxxxxUUUUU',
      'UUUxxxxxxxUUUU',
      'xxxxxxxxxxxUUU',
      'xxxxxxxxxxxxxU',
      'xxxxxxxxxxxxxx',
      '.xxxxxxxxxxxx.',
    ],
  },
  // Bering Strait: icy white shores framing a frigid polar blue strait with drift ice.
  'bering-strait': {
    bg: 'U',
    shadow: false,
    art: [
      '.wwwwUUUUwwww.',
      'wwwwUUUUUUwwww',
      'wwwwLUUUULwwww',
      'wwwwUUwwUUwwww',
      'wwwLUUUUUULwww',
      'wwwUUUUUUUULww',
      'wwwwLUUUULwwww',
      'wwwwUUUUUUwwww',
      'wwwwwLUUULwwww',
      'wwwwLUUUULwwww',
      'wwwUUUwwUUwwww',
      'wwwLUUUUUULwww',
      'wwwwUUUUUUwwww',
      '.wwwUUUUUwwww.',
    ],
  },
  // West Sea Base: night-sky launchpad with a vertical red-and-white missile lifting off.
  'west-sea-base': {
    bg: 'U',
    shadow: false,
    art: [
      '.UUUUUUUUUUUU.',
      'UUUUUURRUUUUUU',
      'UUUUUURRUUUUUU',
      'UUUUUUwwUUUUUU',
      'UUUUUUwwUUUUUU',
      'UUUUUUwwUUUUUU',
      'UUUUUURRUUUUUU',
      'UUUUUUwwUUUUUU',
      'UUUUURwwRUUUUU',
      'UUUURRwwRRUUUU',
      'UUUUUgYYgUUUUU',
      'BBBBBgYYgBBBBB',
      'BBBBBBggBBBBBB',
      '.BBBBBBBBBBBB.',
    ],
  },
  // White Sands Base: bright desert sky and white dunes with an angled test missile.
  'white-sands-base': {
    bg: 'L',
    shadow: false,
    art: [
      '.LLLLLLLLLLLL.',
      'LLLLLLLLLLLRRL',
      'LLLLLLLLLLwRRL',
      'LLLLLLLLLwwRLL',
      'LLLLLLLLwwLLLL',
      'LLLLLLLwwLLLLL',
      'LLLLLLwwLLLLLL',
      'LLLLLYYLLLLLLL',
      'LLLLggLLLLLLLL',
      'xxLggLLLLLLxxx',
      'xxxxLLLLxxxxxx',
      'xxxxxxxxxxxxxx',
      'xxxxxxxxxxxxxx',
      '.xxxxxxxxxxxx.',
    ],
  },
  // Damascus Base: military-green tactical radar crosshair with red target lock.
  'damascus-base': {
    bg: 'm',
    shadow: false,
    art: [
      '.mmmmmmmmmmmm.',
      'mmmmNNNNNNmmmm',
      'mmNNmmNNmmNNmm',
      'mNmmmmNNmmmmNm',
      'mNmmNNmmNNmmNm',
      'mNmmNmmmmNmmNm',
      'mNNNNmRRmNNNNm',
      'mNNNNmRRmNNNNm',
      'mNmmNmmmmNmmNm',
      'mNmmNNmmNNmmNm',
      'mNmmmmNNmmmmNm',
      'mmNNmmNNmmNNmm',
      'mmmmNNNNNNmmmm',
      '.mmmmmmmmmmmm.',
    ],
  },
  // Devil's Island: dark-purple badge with curved-horn demonic skull.
  'devils-island': {
    bg: 'P',
    shadow: false,
    art: [
      '.PPPPPPPPPPPP.',
      'PPPRRPPPPRRPPP',
      'PPRRPPPPPPRRPP',
      'PPRRwwwwwwRRPP',
      'PPPRwwwwwwRPPP',
      'PPwwwwwwwwwwPP',
      'PPwBRwwwwRBwPP',
      'PPwBBwwwwBBwPP',
      'PPPwwwBBwwwPPP',
      'PPPPwwwwwwPPPP',
      'PPPPwBwwBwPPPP',
      'PPPPwBwwBwPPPP',
      'PPPPPPPPPPPPPP',
      '.PPPPPPPPPPPP.',
    ],
  },
};

export const badgeRows = (tile: TileId): string[] | null => {
  const custom = CUSTOM_BADGES[tile];
  if (custom) return custom();
  const spec = INVEST_BADGES[tile];
  return spec ? shadeSquareBadge(spec.art, spec.bg, spec.shadow ?? true) : null;
};
