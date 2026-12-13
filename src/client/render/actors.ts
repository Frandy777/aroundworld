import * as THREE from 'three';
import { playDiceBounce, playDiceDoubles, playTokenHop, playTokenTeleport } from '../audio';
import { scene, tween, easeInOut, shakeCamera } from './scene';
import { LOT, POS } from './layout';
import { TILES } from '../../shared/data';
import { bake, freeBaked } from './builder';
import { excludeFromMirror } from './gbuffer';
import { applyGlbState, getGlb, instantiateGlb } from './model-loader';

const TOKEN_GLBS = [
  '/models/actors/token_0.glb',
  '/models/actors/token_1.glb',
  '/models/actors/token_2.glb',
  '/models/actors/token_3.glb',
];
const DIE_GLB = '/models/actors/die.glb';
const MARKER_GLB = '/models/actors/marker.glb';
const CURSOR_GLB = '/models/actors/cursor.glb';
export const ACTOR_GLBS = [...TOKEN_GLBS, DIE_GLB, MARKER_GLB, CURSOR_GLB];
export const hoverCursor = new THREE.Group(), selCursor = new THREE.Group();

const SLOT: [number, number][] = [[-2.3, 2.35], [-1.0, 2.35], [-1.65, 0.75], [-0.35, 0.75]];
const CAGE = ([[-0.6, -0.45], [0.6, -0.45], [-0.6, 0.45], [0.6, 0.45]] as [number, number][]).map(([x, z]): [number, number] => [LOT.x + x, LOT.z + z]);
const MARK_Y = 3.3, PIN_Y = 3.2;
const JAIL = TILES.findIndex((t) => t.kind === 'jail');

export interface Token {
  idx: number; color: number; g: THREE.Group; visual: THREE.Group; base: THREE.Object3D | null;
  marker: THREE.Group;
  tile: number; slot: number; active: boolean; jailed: boolean; busy: boolean; ry: number; squash: number;
}
export const tokens: Token[] = [];

const slot = (tok: Token, i: number) => {
  const used = tokens.filter((t) => t && t !== tok && t.tile === i && t.g.parent).map((t) => t.slot);
  return [0, 1, 2, 3].find((s) => !used.includes(s))!;
};
const spot = (tok: Token, i: number) => {
  const [x, z] = (tok.jailed && i === JAIL ? CAGE : SLOT)[tok.slot];
  return new THREE.Vector3(x, 0, z).add(POS[i]);
};
const place = (tok: Token, i: number) => { tok.tile = i; tok.slot = slot(tok, i); tok.g.position.copy(spot(tok, i)); };

function buildIndicator(root: THREE.Group, url: string, accentColor?: number) {
  freeBaked(root);
  root.clear();
  const asset = getGlb(url);
  if (!asset) return;
  root.add(instantiateGlb(asset, { state: { role: 'indicator', accentColor } }));
  root.traverse((o) => {
    o.castShadow = o.receiveShadow = false;
    excludeFromMirror(o);
  });
}

const pin = (t: Token) => {
  applyGlbState(t.marker, { role: 'indicator', playerColor: t.active ? 0xffe066 : t.color });
  t.marker.scale.setScalar(t.active ? 0.85 : 0.55);
};

function buildTokenVisual(tok: Token) {
  buildIndicator(tok.marker, MARKER_GLB);
  pin(tok);
  freeBaked(tok.visual);
  tok.visual.clear();
  tok.base = null;
  const asset = getGlb(TOKEN_GLBS[tok.idx % TOKEN_GLBS.length]);
  if (!asset) return;
  const inst = instantiateGlb(asset, { state: { playerColor: tok.color } });
  tok.base = inst.getObjectByName('base') ?? null;
  if (tok.base) {
    tok.base.userData.awFootprint = 'base';
    tok.base.visible = !(tok.jailed && tok.tile === JAIL);
  }
  tok.visual.add(inst);
}

const dice = [0, 1].map(() => {
  const d = new THREE.Group();
  d.visible = false;
  return d;
});

function buildDice() {
  const asset = getGlb(DIE_GLB);
  for (const d of dice) {
    freeBaked(d);
    d.clear();
    d.userData.awFootprint = asset ? 'die' : null;
    if (!asset) continue;
    d.add(instantiateGlb(asset));
    bake(d);
  }
}

export function hydrateActors() {
  buildIndicator(hoverCursor, CURSOR_GLB);
  buildIndicator(selCursor, CURSOR_GLB, 0xffe066);
  for (const tok of tokens) if (tok) buildTokenVisual(tok);
  buildDice();
}

export function addToken(idx: number, color: number, tile: number) {
  const g = new THREE.Group(), visual = new THREE.Group(), marker = new THREE.Group();
  g.add(visual, marker);
  scene.add(g);
  const tok: Token = (tokens[idx] = { idx, color, g, visual, base: null, marker, tile, slot: 0, active: false, jailed: false, busy: false, ry: 0, squash: 0 });
  buildTokenVisual(tok);
  place(tok, tile);
  return tok;
}

export async function hop(tok: Token, to: number, dur = 0.22) {
  const a = tok.g.position.clone(), from = POS[tok.tile], bounce = a.y - from.y;
  tok.tile = to; tok.slot = slot(tok, to); tok.busy = true;
  const b = spot(tok, to), dir = Math.atan2(b.x - a.x, b.z - a.z);
  tok.g.rotation.y = dir;
  playTokenHop(b);
  await tween(dur, (k) => {
    const s = Math.sin(k * Math.PI);
    a.y = from.y + bounce;
    b.y = POS[to].y;
    tok.g.position.lerpVectors(a, b, k); tok.g.position.y += s * 1.4;
    tok.g.scale.set(1 - 0.1 * s, 1 + 0.2 * s, 1 - 0.1 * s);
  }, easeInOut);
  tok.ry = dir; tok.squash = 1; tok.busy = false;
}

function scaleToken(tok: Token, duration: number, growing: boolean) {
  const at = POS[tok.tile], bounce = tok.g.position.y - at.y;
  return tween(duration, (k) => {
    tok.g.position.y = at.y + bounce;
    tok.g.scale.setScalar(growing ? k : 1 - k);
  });
}

export async function jump(tok: Token, to: number) {
  tok.busy = true;
  playTokenTeleport('out', tok.g.position);
  await scaleToken(tok, 0.25, false);
  place(tok, to);
  playTokenTeleport('in', tok.g.position);
  await scaleToken(tok, 0.25, true);
  tok.busy = false;
}

export const placeAt = place;
function detachToken(tok: Token) {
  freeBaked(tok.g);
  scene.remove(tok.g);
}
export const clearTokens = () => { tokens.forEach((t) => t && detachToken(t)); tokens.length = 0; };
export const setActive = (idx: number) => tokens.forEach((t) => { t.active = t.idx === idx; pin(t); });
export const removeToken = async (tok: Token) => { tok.busy = true; await scaleToken(tok, 0.4, false); detachToken(tok); };

const UP: Record<number, [number, number, number]> = { 1: [0, 0, 0], 6: [Math.PI, 0, 0], 3: [0, 0, Math.PI / 2], 4: [0, 0, -Math.PI / 2], 2: [-Math.PI / 2, 0, 0], 5: [Math.PI / 2, 0, 0] };
export const initActors = () => {
  hoverCursor.visible = selCursor.visible = false;
  scene.add(...dice, hoverCursor, selCursor);
};

const DICE_BOUNCES = [0.2, 0.6, 1.0];
export function rollDice(at: THREE.Vector3, values: number[]) {
  const doubles = values[0] === values[1];
  let doublesPlayed = false;
  return Promise.all(dice.map((d, k) => {
    const target = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * 6.28)
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...UP[values[k]])));
    const axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    const spin = 10 + Math.random() * 6, q = new THREE.Quaternion();
    const land = new THREE.Vector3(k ? -0.35 : -1.65, 0, -0.25);
    const x1 = at.x + land.x, z1 = at.z + land.z, x0 = x1 + (k ? 5 : -5), z0 = z1 + 4;
    d.visible = true; d.scale.setScalar(1);
    let nextBounce = 0;
    return tween(1.3, (t) => {
      d.position.set(x0 + (x1 - x0) * t, at.y + 0.6 + 7 * (1 - t) * Math.abs(Math.cos(t * Math.PI * 2.5)), z0 + (z1 - z0) * t);
      d.quaternion.copy(target).multiply(q.setFromAxisAngle(axis, spin * (1 - t) * (1 - t)));
      while (nextBounce < DICE_BOUNCES.length && t >= DICE_BOUNCES[nextBounce]) {
        const idx = nextBounce++;
        if (k === 0) {
          playDiceBounce(idx, d.position);
          if (idx === 0 || idx === 2) shakeCamera(0.18, 0.08);
        }
        if (idx === 2 && doubles && !doublesPlayed) {
          doublesPlayed = true;
          playDiceDoubles(at);
        }
      }
    });
  }));
}
export const clearDice = () => dice.forEach((d) => (d.visible = false));
export const hideDice = () => tween(0.25, (k) => dice.forEach((d) => { d.scale.setScalar(1 - k); d.visible = k < 1; }));

export function updateActors(t: number, dt: number) {
  for (const tok of tokens) {
    if (!tok || tok.busy) continue;
    const act = tok.active;
    if (tok.base) tok.base.visible = !(tok.jailed && tok.tile === JAIL);
    tok.g.position.copy(spot(tok, tok.tile)).y += Math.abs(Math.sin(t * (act ? 4 : 2) + tok.idx)) * (act ? 0.35 : 0.08);
    tok.ry -= Math.atan2(Math.sin(tok.ry), Math.cos(tok.ry)) * (1 - Math.exp(-dt * 14));
    tok.g.rotation.y = tok.ry;
    tok.squash *= Math.exp(-dt * 10);
    tok.g.scale.set(1 + 0.18 * tok.squash, 1 - 0.28 * tok.squash, 1 + 0.18 * tok.squash);
    tok.marker.position.y = act ? MARK_Y + Math.sin(t * 5) * 0.15 : PIN_Y;
  }
}
