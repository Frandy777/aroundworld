import * as THREE from 'three';
import { TILES, type InvestmentTileKind, type Tile, type TileId } from '../../shared/data';
import { TEXEL_DENSITY } from '../../shared/materials';
import { lum } from './art';
import { bake, freeBaked, memo } from './builder';
import { excludeFromMirror } from './gbuffer';
import { registerTileSurface } from './tile-batches';
import { applyGlbState, getGlb, instantiateGlb } from './model-loader';

const ALPHABET = '/models/labels/alphabet.glb';
const STANDARD = '/models/labels/plate-standard.glb';
const SPECIAL = '/models/labels/plate-special.glb';
export const LABEL_GLBS = [ALPHABET, STANDARD, SPECIAL];
export const LETTER_UNIT = 3.5 / TEXEL_DENSITY;
const LETTER_ADVANCE = 4 * LETTER_UNIT;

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
const plateColor = (t: Tile) => {
  const col = t.type === 'investment' ? ACCENT[t.kind] : t.color;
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

interface LabelPlot {
  plate: THREE.Group;
  letters: THREE.Group;
  mortgaged: boolean;
}

export function updateLabel({ plate, letters, mortgaged }: LabelPlot, t: Tile) {
  const surface = plateColor(t);
  applyGlbState(plate, { accentColor: surface, mortgaged });
  applyGlbState(letters, { accentColor: lightInk(surface), role: 'letter', mortgaged });
}

export function hydrateLabels(plots: LabelPlot[]) {
  const alphabet = getGlb(ALPHABET);
  // Cache only for this atlas revision so hot reloads pick up edited strokes.
  const word = memo((code: string) => {
    const group = new THREE.Group();
    for (const [i, ch] of [...code].entries()) {
      const glyph = alphabet?.base.getObjectByName(ch)?.clone();
      if (!glyph) continue;
      // Each keep_ pivot is the glyph's centre, independent of its place on the Blockbench sheet.
      glyph.name = '';
      glyph.position.set((i - (code.length - 1) / 2) * LETTER_ADVANCE, 0, 0);
      group.add(glyph);
    }
    bake(group);
    // Sub-pixel strokes can leave stray shadows when hidden at board zoom.
    group.traverse((o) => {
      o.castShadow = false;
      excludeFromMirror(o);
    });
    return group;
  });

  plots.forEach((plot, i) => {
    const t = TILES[i], { plate, letters } = plot;
    const asset = getGlb(t.type === 'special-city' ? SPECIAL : STANDARD);
    if (!asset) return;
    freeBaked(plate);
    plate.clear().add(instantiateGlb(asset));
    plate.traverse(registerTileSurface);
    freeBaked(letters);
    letters.clear();
    if (asset.fx.ink && alphabet) {
      letters.position.copy(plate.position).add(asset.fx.ink);
      letters.updateMatrix();
      letters.add(word(CODE[t.id]).clone());
    }
    updateLabel(plot, t);
  });
}
