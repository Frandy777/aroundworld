import { PAL, filler, hex, lum, outline, shade, type Fill } from './art';
import type { InvestmentTileKind, Tile, TileId } from '../../shared/data';

type Ctx = CanvasRenderingContext2D;
type Scale = (n: number, min?: number) => number;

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

const FLOOR: Record<string, (f: Fill, c: number, x: number, y: number, w: number, h: number, s: Scale) => void> = {
  start: (f, _c, x, y, w, h, s) => {
    const q = s(4), n = Math.floor(w / q), o = (w - n * q) >> 1;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) f((i + j) & 1 ? PAL.o : '#fff', x + o + i * q, y + h - (2 - j) * q, q, q);
  },
  jail: (f, c, x, y, w, h, s) => { const p = s(6, 3); for (let i = Math.round(p / 2); i < w; i += p) { f(shade(c, 0.5), x + i, y, s(2), h); f(shade(c, 1.25), x + i - 1, y, 1, h); } },
  'go-to-jail': (f, _c, x, y, w, h, s) => { const r = s(6, 2), p = s(8, 2); for (let j = 0; j < r; j++) for (let i = -j; i < w; i += p) f('#fff', x + i, y + h - r + j, s(4), 1); },
  'stock-exchange': (f, c, x, y, w, h, s) => { const p = s(8, 3); for (let i = 0; i < w; i += p) f(shade(c, 1.3), x + i, y, 1, h); for (let j = 0; j < h; j += p) f(shade(c, 1.3), x, y + j, w, 1); },
  'tax-bureau': (f, c, x, y, w, h, s) => { for (let j = s(3); j < h; j += s(5, 3)) f(shade(c, 1.3), x, y + j, w, 1); f(shade(c, 0.6), x + s(6), y, 1, h); },
  casino: (f, c, x, y, w, h, s) => { const q = s(8, 2); for (let i = 0; i < w / q; i++) for (let j = 0; j < h / q; j++) f((i + j) & 1 ? shade(c, 0.7) : shade(c, 1.15), x + i * q, y + j * q, q, q); },
  nightclub: (f, c, x, y, w, h, s) => { const q = s(8, 2); for (let i = 0; i < w / q; i++) for (let j = 0; j < h / q; j++) f((i + j) & 1 ? shade(c, 0.65) : shade(c, 1.3), x + i * q, y + j * q, q, q); },
  bank: (f, c, x, y, w, h, s) => { const p = s(14, 4); f(hex(c), x, y, w, h); for (let i = 0; i < w; i += p) for (let j = 0; j < h; j += p) { f(shade(c, 1.35), x + i, y + j, p - 1, p - 1); f(shade(c, 1.55), x + i, y + j, p - 1, 1); } },
  'news-agency': (f, c, x, y, w, h, s) => { for (let j = s(2), k = 0; j < h; j += s(4, 2), k++) f(shade(c, 0.6), x + s(4), y + j, w - 2 * s(4) - (k & 1) * s(7), s(2)); },
  'area-51': (f, c, x, y, w, h, s) => {
    const lit = shade(c, 1.4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const r = Math.hypot(i + 0.5 - w / 2, j + 0.5 - h / 2);
      if ([18, 36, 54].some((n) => Math.abs(r - s(n)) < 0.75)) f(lit, x + i, y + j, 1, 1);
    }
  },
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

export function drawPad(g: Ctx, color: number, w: number, h: number, L: number) {
  const fill = filler(g), lit = shade(color, 1.35, 30), border = shade(color, 0.7), m = Math.max(1, Math.round(3 / 2 ** (2 - L)));
  fill(border, 0, 0, w, h);
  fill(hex(color), m, m, w - 2 * m, h - 2 * m);
  fill(lit, m, m, w - 2 * m, 1); fill(lit, m, m, 1, h - 2 * m);
  if (L === 2) for (let y = 5; y < h - 5; y++) for (let x = 5 + (y & 1); x < w - 5; x += 2) fill('rgba(255,255,255,.08)', x, y, 1, 1);
  edge(fill, w, h, L, rim(border, L));
}

export function drawGround(g: Ctx, type: Tile['type'], kind: Tile['kind'], color: number, L: number, size?: number) {
  const G = size ?? (32 << L), fill = filler(g), s = (n: number, min = 1) => Math.max(min, Math.round((n * G) / 128)), tint = (t: number) => shade(color, 0.38, t);
  const ground = type === 'public' ? hex(color) : type === 'investment' ? '#c3cbe0' : tint(130);
  if (type === 'public') { const m = s(4); fill(ground, 0, 0, G, G); FLOOR[kind]?.(fill, color, m, m, G - 2 * m, G - 2 * m, s); }
  else if (type === 'investment') { fill(ground, 0, 0, G, G); for (let i = -G; i < G; i += s(12, 3)) for (let j = 0; j < G; j++) fill('#b3bdd6', i + j, j, s(4), 1); }
  else {
    const S = G / 4, joint = tint(112);
    fill(ground, 0, 0, G, G);
    for (let i = S; i < G; i += S) { fill(joint, i, 1, 1, G - 2); fill(joint, 1, i, G - 2, 1); }
    if (type === 'special-city') {
      const m = s(7), th = s(3);
      for (const [x, y, w, h] of [[m, m, G - 2 * m, th], [m, G - m - th, G - 2 * m, th], [m, m, th, G - 2 * m], [G - m - th, m, th, G - 2 * m]]) fill(GOLD[1], x, y, w, h);
      fill(GOLD[0], m, m, G - 2 * m, 1); fill(GOLD[2], m, G - m - 1, G - 2 * m, 1);
    }
  }
  edge(fill, G, G, L, rim(ground, L));
}
