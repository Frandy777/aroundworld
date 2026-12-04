import type { Pal } from './art';

// Shared 4-tone hue-shifted badge palette ([highlight, base, shadow, deep]) for flags and future 16px badges.
export type Ramp = readonly [string, string, string, string];
export const BADGE_RAMPS: Record<string, Ramp> = {
  w: ['#ffffff', '#e8eef8', '#c0cce0', '#92a2be'],
  R: ['#f55d4c', '#dc383b', '#ad2434', '#7e1a2e'],
  U: ['#346ac2', '#224c9e', '#173678', '#112659'],
  u: ['#4a90e8', '#2d6ed6', '#1e4fa8', '#16387c'],
  L: ['#8fd8ff', '#58b4f8', '#388dd6', '#2669ad'],
  Y: ['#ffec70', '#f5c736', '#d69222', '#ad6718'],
  g: ['#ffae42', '#ee8422', '#c45b18', '#963e14'],
  m: ['#4dc268', '#2a9c54', '#1c7344', '#135236'],
  B: ['#464e6b', '#31374f', '#22273b', '#171a2b'],
  G: ['#d48a28', '#b06818', '#874b12', '#63340d'],
  H: ['#94562a', '#6e3a18', '#522812', '#3a1b0d'],
  k: ['#ad6e42', '#8a5230', '#693b22', '#4a2818'],
  K: ['#73442a', '#522f1d', '#3b2014', '#29150d'],
  N: ['#8ae68c', '#55c96e', '#359c56', '#227342'],
  x: ['#fff8e6', '#ebe0c4', '#c9baa0', '#a3937c'],
  P: ['#bd86f0', '#965cd6', '#723fa8', '#522b7d'],
};

const PAL_KEYS = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+,-/:;<=>?@[]^_`{|}~'].filter((k) => k !== 'o');
const TONE_KEY: Record<string, string[]> = {};
export const BADGE_PAL: Pal = { O: '#161c4a' };
let nextKey = 0;
for (const [base, ramp] of Object.entries(BADGE_RAMPS)) {
  TONE_KEY[base] = ramp.map((hex) => {
    const k = PAL_KEYS[nextKey++];
    BADGE_PAL[k] = hex;
    return k;
  });
}
export const FLAG_PAL = BADGE_PAL;

export const shadeCell = (base: string, level: 0 | 1 | 2 | 3) => TONE_KEY[base]?.[level] ?? base;
export const frameBadge = (rows: string[]) => {
  const edge = 'o'.repeat(rows[0].length);
  return ['.' + edge + '.', ...rows.map((r) => 'o' + r + 'o'), '.' + edge + '.'];
};

// 22x14 inner canvas + 1px selout border = 24x16 (matches 16px icon height).
const [W, H] = [22, 14];
// Shared cloth-fold shading mask (0=highlight, 1=base, 2=shadow, 3=deep).
const SHADE_MAP = [
  '0000000000000000001111',
  '0000111111100011111112',
  '0011111111111111111112',
  '0111111111111111111122',
  '1111111111111111111222',
  '1111111111111111112222',
  '1111111111111111122222',
  '1111111111111111222222',
  '1111111111111112222222',
  '2111111111111122222222',
  '2211111111111222222233',
  '2221111111112222222333',
  '2222211111122222223333',
  '2222222222222222333333',
];

type Op = (g: string[][]) => void;
const paint = (f: (x: number, y: number) => string | false | undefined): Op => (g) => g.forEach((r, y) => r.forEach((_, x) => (r[x] = f(x + 0.5, y + 0.5) || r[x])));
const fill = (c: string) => paint(() => c);
const rect = (c: string, x: number, y: number, w: number, h: number) => paint((px, py) => px > x && px < x + w && py > y && py < y + h && c);
const dots = (c: string, ...p: [number, number][]) => paint((x, y) => p.some(([i, j]) => i === Math.floor(x) && j === Math.floor(y)) && c);
const disc = (c: string, cx: number, cy: number, r: number) => paint((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r && c);
const crescent = (c: string, cx: number, cy: number, r: number, d: number, a = 0) => paint((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r && (x - cx - d * Math.cos(a)) ** 2 + (y - cy - d * Math.sin(a)) ** 2 > (r - 0.4) ** 2 && c);
const art = (rows: string[], x: number, y: number, ink = 'w') => paint((px, py) => { const c = rows[Math.floor(py) - y]?.[Math.floor(px) - x]; return c && c !== '.' && (c === '#' ? ink : c); });
const arts = (rows: string[], ink: string, ...at: [number, number][]): Op => (g) => at.forEach(([x, y]) => art(rows, x, y, ink)(g));
const bands = (cs: string, ws: number[] = [...cs].map(() => 1), vert = false) => {
  const n = vert ? W : H, sum = ws.reduce((a, b) => a + b);
  return paint((x, y) => { let t = ((vert ? x : y) / n) * sum, k = 0; while (t > ws[k]) t -= ws[k++]; return cs[k]; });
};
const tri = (c: string, a: number) => paint((x, y) => x < a * (1 - Math.abs(y - H / 2) / (H / 2)) && c);
const jack = (x0: number, y0: number, w: number, h: number, [cr, ce, sw, sr]: number[]) => paint((px, py) => {
  const u = px - x0, v = py - y0;
  if (u < 0 || v < 0 || u >= w || v >= h) return;
  const n = Math.hypot(w, h), a = (u * h - v * w) / n, b = (u * h + v * w - w * h) / n, s = u < w / 2 ? -0.5 : 0.5;
  const dx = Math.abs(u - w / 2), dy = Math.abs(v - h / 2);
  return dx < cr || dy < cr ? 'R' : dx < ce || dy < ce ? 'w' : Math.abs(a - s) < sr || Math.abs(b + s) < sr ? 'R' : Math.abs(a) < sw || Math.abs(b) < sw ? 'w' : 'U';
});
const trigram = (bars: number[], fx = 0, fy = 0) => dots('B', ...bars.flatMap((solid, k) => ([[2, 0], [1, 1], [0, 2]] as [number, number][]).filter((_, n) => solid || n !== 1).map(([i, j]): [number, number] => [fx ? W - 2 - 2 * k - i : 1 + 2 * k + i, fy ? H - 2 - k - j : 1 + k + j])));

const SMALL = [0.5, 1.5, 0.75, 0], BIG = [1.2, 2.2, 1.45, 0.62];
const STAR = ['..#..', '..#..', '#####', '.###.', '.#.#.'];
const STAR3 = ['.#.', '###', '#.#'];
const STAR7 = ['...#...', '...#...', '..###..', '#######', '.#####.', '..###..', '.##.##.'];
const STAR9 = ['....#....', '....#....', '...###...', '#########', '.#######.', '..#####..', '..#####..', '.###.###.', '.##...##.'];
const PLUS = ['.#.', '###', '.#.'];
const SUN = ['#.#.#', '.###.', '#####', '.###.', '#.#.#'];
const LEAF = ['....#....', '...###...', '.#.###.#.', '.##.#.##.', '#########', '.#######.', '..#####..', '...###...', '....#....', '....#....'];
const DAVID = ['...#...', '#######', '.#...#.', '.#...#.', '#######', '...#...'];
const ARMS = ['..g.g.g..', '..GgGgG..', 'x.HHHHH.x', 'x.HRYwH.x', 'R.HwPRH.R', 'x..HRH..x', 'x...H...x'];
const EAGLE_MX = ['..kk..', '.kKkk.', 'kkkkkk', '.kkkk.', 'mNNNNm', '.mmmm.'];
const EAGLE_EG = ['.YY.', 'YYYY', 'YggY', 'Y..Y'];
const EMBLEM_IR = ['R..R', 'RRRR', '.RR.', '.RR.'];
const SOL = ['.YY.', 'YggY', 'YggY', '.YY.'];
const CHAKRA = ['.##.', '#..#', '#..#', '.##.'];
const FLOWER = ['..#####..', '.R##R##R.', '##R###R##', '#R#####R#', '#########', 'RR#####RR', '##R###R##', '.###R###.', '..##R##..'];
const GLOBE = ['.uuuu.', 'uuuwuu', 'uwwwuu', 'wwwuuu', 'uuuuuu', '.uuuu.'];

const FLAGS: Record<string, Op[]> = {
  nz: [fill('U'), jack(0, 0, 11, 7, SMALL), arts(['.w.', 'wRw', '.w.'], 'w', [15, 2], [12, 6], [18, 5], [15, 10])],
  au: [fill('U'), jack(0, 0, 11, 7, SMALL), art(STAR, 3, 8), arts(PLUS, 'w', [15, 2], [12, 6], [18, 5], [15, 10]), dots('w', [18, 8])],
  id: [bands('Rw')],
  sg: [bands('Rw'), crescent('w', 5, 3.5, 2.8, 1.4), dots('w', [10, 1], [12, 2], [12, 5], [9, 5], [8, 2])],
  my: [bands('RwRwRwRwRwRwRw'), rect('U', 0, 0, 11, 8), crescent('Y', 4.5, 4, 2.8, 1.3), art(PLUS, 7, 2, 'Y')],
  th: [bands('RwUwR', [3, 2, 4, 2, 3])],
  vn: [fill('R'), art(STAR9, 6, 2, 'Y')],
  hk: [fill('R'), art(FLOWER, 6, 2)],
  cn: [fill('R'), art(STAR7, 1, 1, 'Y'), dots('Y', [8, 1], [9, 3], [9, 5], [8, 7])],
  tw: [fill('R'), rect('U', 0, 0, 11, 7), art(SUN, 3, 1)],
  jp: [disc('R', 11, 7, 4.2)],
  kr: [paint((x, y) => {
    const [dx, dy] = [x - 11, y - 7], u = dx * 0.832 + dy * 0.555, v = dy * 0.832 - dx * 0.555, q = 2;
    return u * u + v * v <= 16 && ((u + q) ** 2 + v * v <= q * q || ((u - q) ** 2 + v * v > q * q && v < 0) ? 'R' : 'u');
  }), trigram([1, 1, 1]), trigram([0, 1, 0], 1), trigram([1, 0, 1], 0, 1), trigram([0, 0, 0], 1, 1)],
  kp: [bands('uwRwu', [2, 1, 8, 1, 2]), disc('w', 7.5, 7, 3.2), art(STAR, 5, 4, 'R')],
  ru: [bands('wuR', [5, 4, 5])],
  pl: [bands('wR')],
  cz: [bands('wR'), tri('U', 11)],
  at: [bands('RwR', [5, 4, 5])],
  hu: [bands('Rwm', [5, 4, 5])],
  de: [bands('BRY', [5, 4, 5])],
  ch: [fill('R'), rect('w', 10, 3, 2, 8), rect('w', 7, 6, 8, 2)],
  fr: [bands('uwR', [7, 8, 7], true)],
  es: [bands('RYR', [3, 8, 3]), art(ARMS, 4, 3)],
  gb: [jack(0, 0, W, H, BIG)],
  dk: [fill('R'), rect('w', 7, 0, 2, 14), rect('w', 0, 6, 22, 2)],
  no: [fill('R'), rect('w', 6, 0, 4, 14), rect('w', 0, 5, 22, 4), rect('U', 7, 0, 2, 14), rect('U', 0, 6, 22, 2)],
  ca: [bands('RwR', [5, 12, 5], true), art(LEAF, 6, 2, 'R')],
  us: [bands('RwRwRwRwRwRwR'), rect('U', 0, 0, 9, 7), dots('w', ...[1, 5].flatMap((y) => [1, 3, 5, 7].map((x): [number, number] => [x, y])), ...[2, 4, 6].map((x): [number, number] => [x, 3]))],
  mx: [bands('mwR', [7, 8, 7], true), art(EAGLE_MX, 8, 4)],
  cu: [bands('UwUwU', [3, 3, 2, 3, 3]), tri('R', 11), art(STAR, 1, 4)],
  cr: [bands('UwRwU', [3, 2, 4, 2, 3])],
  co: [bands('YuR', [6, 4, 4])],
  ar: [bands('LwL', [4, 6, 4]), art(SOL, 9, 5)],
  br: [fill('m'), paint((x, y) => Math.abs(x - 11) / 9 + Math.abs(y - 7) / 5.4 <= 1 && 'Y'), art(GLOBE, 8, 4)],
  za: [bands('RU'), paint((x, y) => {
    const ym = Math.min(y, H - y), t = ym - 0.92 * x;
    if (x >= 8.5) return ym > 5.5 ? 'm' : ym > 4.5 && 'w';
    return Math.abs(t) < 1.8 ? 'm' : t > -3.1 && t <= -1.8 ? 'w' : t >= 1.8 && t < 3.1 ? 'Y' : t >= 3.1 && 'B';
  })],
  tn: [fill('R'), disc('w', 11, 7, 4.2), crescent('R', 10.2, 7, 2.8, 1.4), art(STAR3, 12, 6, 'R')],
  dj: [bands('Lm'), tri('w', 11), art(STAR, 1, 4, 'R')],
  eg: [bands('RwB', [4, 6, 4]), art(EAGLE_EG, 9, 5)],
  il: [fill('w'), rect('u', 0, 1, 22, 2), rect('u', 0, 11, 22, 2), art(DAVID, 7, 4, 'u')],
  ae: [bands('mwB', [5, 4, 5]), rect('R', 0, 0, 6, 14)],
  ir: [bands('mwR', [4, 6, 4]), art(EMBLEM_IR, 9, 5), paint((x, y) => (Math.floor(y) === 3 || Math.floor(y) === 10) && Math.floor(x) % 2 === 1 && x < 21 && 'w')],
  pk: [fill('m'), rect('w', 0, 0, 6, 14), crescent('w', 13.5, 7, 3.8, 1.7, -0.6), art(STAR, 14, 3)],
  in: [bands('gwm', [4, 6, 4]), art(CHAKRA, 9, 5, 'U')],
};

export const flagRows = (code: string) => {
  const g = [...Array(H)].map(() => Array(W).fill('w'));
  FLAGS[code].forEach((op) => op(g));
  const shaded = g.map((r, y) => r.map((c, x) => shadeCell(c, Number(SHADE_MAP[y][x]) as 0 | 1 | 2 | 3)).join(''));
  return frameBadge(shaded);
};
