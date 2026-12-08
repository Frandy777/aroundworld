import { filler, hex, lum, outline, shade, type Fill } from './art';
import type { InvestmentTileKind, Tile, TileId } from '../../shared/data';

type Ctx = CanvasRenderingContext2D;

export const CARD_SIZE: [number, number][] = [[12, 9], [24, 18], [48, 36]];

const CODE: Record<TileId, string> = {
  'start': 'GO', 'casino': 'CAS', 'nightclub': 'CLB', 'hkex': 'HKX', 'news-agency': 'NWS', 'jail': 'JAL', 'tax-bureau': 'TAX', 'bank': 'BNK', 'lse': 'LSE', 'go-to-jail': 'GTJ', 'nasdaq': 'NAS',
  'wellington': 'WLG', 'canberra': 'CBR', 'sydney': 'SYD', 'jakarta': 'JKT', 'singapore': 'SIN', 'strait-of-malacca': 'MAL', 'kuala-lumpur': 'KUL', 'bangkok': 'BKK', 'hanoi': 'HAN',
  'hong-kong': 'HKG', 'shenzhen': 'SZX', 'cscec': 'CSC', 'taipei': 'TPE', 'shanghai': 'SHA', 'china-railway': 'CRH', 'beijing': 'BJS', 'tokyo': 'TYO', 'osaka': 'OSA', 'seoul': 'SEL',
  'west-sea-base': 'WSB', 'pyongyang': 'FNJ', 'vladivostok': 'VVO', 'yekaterinburg': 'SVX', 'moscow': 'MOW', 'saint-petersburg': 'LED', 'warsaw': 'WAW', 'prague': 'PRG', 'vienna': 'VIE',
  'budapest': 'BUD', 'berlin': 'BER', 'zurich': 'ZRH', 'vinci': 'VIN', 'paris': 'PAR', 'madrid': 'MAD', 'bbc': 'BBC', 'london': 'LON', 'maersk': 'MSK', 'copenhagen': 'CPH', 'oslo': 'OSL',
  'bering-strait': 'BRG', 'ottawa': 'YOW', 'new-york': 'NYC', 'washington': 'WAS', 'united-airlines': 'UAL', 'chicago': 'CHI', 'devils-island': 'DEV', 'san-francisco': 'SFO',
  'las-vegas': 'LAS', 'white-sands-base': 'WHS', 'area-51': 'UFO', 'mexico-city': 'MEX', 'havana': 'HAV', 'san-jose': 'SJO', 'panama-canal': 'PAN', 'bogota': 'BOG', pdvsa: 'PDV',
  'buenos-aires': 'BUE', 'rio': 'RIO', 'brasilia': 'BSB', 'pretoria': 'PRY', 'tunis': 'TUN', 'djibouti': 'JIB', 'cairo': 'CAI', 'jerusalem': 'JRS', 'damascus-base': 'DAM', 'abu-dhabi': 'AUH',
  'saudi-aramco': 'ARA', 'dubai': 'DXB', 'strait-of-hormuz': 'HRZ', 'tehran': 'THR', 'islamabad': 'ISB', 'new-delhi': 'DEL', 'mumbai': 'BOM',
};
const ACCENT: Record<InvestmentTileKind, number> = { 'transport-company': 0x4da3ff, 'construction-company': 0xf0a020, 'military-base': 0x6a8a4a, chokepoint: 0xe0524e, 'oil-company': 0x4a4f6e, 'media-organization': 0xd9423e, 'prison-island': 0x2fa84f };
const GOLD = ['#fff6b0', '#ffd23f', '#b36a14'];
const cardColor = (t: Tile) => (t.type === 'investment' ? ACCENT[t.kind] : t.color);
const rgbScale = (c: number, k: number) => [16, 8, 0].reduce((a, s) => a | (Math.min(255, Math.round(((c >> s) & 255) * k)) << s), 0);
const toHsv = (c: number): [number, number, number] => {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
  const max = Math.max(r, g, b), span = max - Math.min(r, g, b);
  const hue = span === 0 ? 0 : 60 * (max === r ? ((g - b) / span + 6) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4);
  return [hue, max ? span / max : 0, max];
};
const fromHsv = (hue: number, s: number, v: number) => {
  const ch = (n: number) => { const k = (n + (hue + 360) / 60) % 6; return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return (ch(5) << 16) | (ch(3) << 8) | ch(1);
};
// Gently deepen bright nameplates so lighter tone-on-tone letters stay clearly legible across every tile.
const cardSurface = (t: Tile) => {
  const col = cardColor(t);
  if (t.type === 'public') return rgbScale(col, 0.72);
  const l = lum(col);
  if (l <= 0.58) return col;
  const [h0, s0, v0] = toHsv(col);
  const scale = (0.58 + (l - 0.58) * 0.25) / l;
  // Nudge deepened yellows slightly toward amber so they stay warm gold instead of olive.
  const hue = h0 >= 38 && h0 <= 68 ? h0 - 4 * (1 - Math.abs(h0 - 52) / 16) : h0;
  return fromHsv(hue, Math.min(0.88, s0 * (1 + (1 - scale) * 0.75)), Math.max(0.4, v0 * scale));
};
const lightInk = (surface: number) => {
  const [hue, sat, val] = toHsv(surface);
  const k = Math.max(0, Math.min(1, (lum(surface) - 0.35) / 0.28));
  const lift = 0.68 + 0.16 * k, satKeep = 0.42 - 0.14 * k;
  return fromHsv(hue, sat * satKeep, Math.min(0.98, val + (1 - val) * lift));
};
export const codeOf = (t: Tile): [string, number] => [CODE[t.id], lightInk(cardSurface(t))];
const rim = (surface: string, L: number) => outline(surface) + (L < 2 ? '80' : '');
const edge = (fill: Fill, w: number, h: number, L: number, ring: string) => {
  if (L) {
    fill('rgba(255,255,255,.45)', 1, 1, w - 2, 1); fill('rgba(255,255,255,.45)', 1, 1, 1, h - 2);
    fill('rgba(0,0,0,.25)', 1, h - 2, w - 2, 1); fill('rgba(0,0,0,.25)', w - 2, 1, 1, h - 2);
  }
  for (const [x, y, bw, bh] of [[0, 0, w, 1], [0, h - 1, w, 1], [0, 1, 1, h - 2], [w - 1, 1, 1, h - 2]]) fill(ring, x, y, bw, bh);
};

export function drawCard(g: Ctx, t: Tile, L: number) {
  const [W, H] = CARD_SIZE[L], fill = filler(g);
  const pub = t.type === 'public', sp = t.type === 'special-city', col = cardColor(t), surf = cardSurface(t);
  const [hi, lo] = pub ? [shade(col, 0.9), shade(col, 0.5)] : [shade(surf, 1.3, 14), shade(surf, 0.62)], surface = hex(surf);

  fill(surface, 0, 0, W, H);
  if (L === 2) {
    fill(hi, 0, 0, W, 2); fill(lo, 0, H - 2, W, 2);
    for (let y = 13; y < H - 2; y++) for (let x = y & 1; x < W; x += 2) fill('rgba(255,255,255,.08)', x, y, 1, 1);
  } else {
    fill(hi, 0, 1, W, 1); fill(lo, 0, H - 2, W, 1);
  }

  if (sp && L) {
    const th = L === 2 ? 2 : 1;
    for (const [x, y, w, h] of [[1, 1, W - 2, th], [1, H - 1 - th, W - 2, th], [1, 1, th, H - 2], [W - 1 - th, 1, th, H - 2]]) fill(GOLD[1], x, y, w, h);
    fill(GOLD[0], 1, 1, W - 2, 1); fill(GOLD[2], 1, H - 2, W - 2, 1);
  }
  edge(fill, W, H, L, sp && !L ? GOLD[1] : rim(surface, L));
}
