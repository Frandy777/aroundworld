import * as THREE from 'three';
import { PLAYER_DEFS } from '../shared/catalog';
import type { BoardRuntime, MatchRuntime } from '../shared/match';
import type { GameState, Owned } from '../shared/types';
import { playTileSelect } from './audio';
import { addToken, clearTokens, initActors, placeAt, setActive, setActorsBoard, tokens, updateActors } from './render/actors';
import { createBoard } from './render/board';
import { buildLayout, setActiveLayout, type BoardGeometry } from './render/layout';
import { configureScenery, hydrateScenery } from './render/scenery';
import { resetShore } from './render/shore';
import { modelsReady } from './render/models';
import { QualityCalibrator, matchQualityPreset } from './render/quality';
import { camera, controls, finishTweens, focus, frame, initScene, overview, pan, pick, profiler, refreshCameraBounds, render, renderer, resetView, updateCamera, updateTweens } from './render/scene';
import { strike } from './render/strike';
import { FLOAT, configureWorld, hydrateWorld, initWorld, updateWorld } from './render/world';
import { G, applyAutoQuality, autoFocus, currentMatch, graphicsQuality, hoveredTileTip, hudLive, markQualityCalibrated, selectedTile, setActiveMatch, shouldAutoConfigureQuality, tileOpen } from './store';

let mountedBoardKey: string | null = null;
let boardRuntime: BoardRuntime, layout: BoardGeometry, board: ReturnType<typeof createBoard>;

export function mountMatch(match: MatchRuntime) {
  if (mountedBoardKey === match.board.key) {
    boardRuntime = match.board;
    setActiveMatch(match);
    return;
  }
  const next = buildLayout(match.board.layout);
  if (next.pos.length !== match.board.count) throw new Error('Board layout and tile count disagree');
  if (mountedBoardKey !== null) {
    finishTweens();
    clearTokens();
    board.dispose();
    mountedBoardKey = null;
    cam.follow = -1;
    selectedTile.set(-1);
    hoveredTileTip.set(null);
  }
  boardRuntime = match.board;
  layout = next;
  setActiveLayout(layout);
  resetShore(layout);
  configureScenery(layout);
  configureWorld(layout);
  setActorsBoard(boardRuntime);
  refreshCameraBounds();
  board = createBoard(boardRuntime, layout);
  mountedBoardKey = boardRuntime.key;
  hydrateScenery();
  hydrateWorld();
  setActiveMatch(match);
}

export const cam = { follow: -1 };
export const loop = { paused: false, scale: 1, time: 0, step: (_dt: number) => {}, scrub: (_t: number) => {}, draw: () => {} };

export const setOwner = (i: number, o: Owned | null, S: GameState) => board.setOwner(i, o && { color: S.players[o.owner].color, level: o.level, mortgaged: o.mortgaged });
export const setLot = (i: number, lot: { owner?: number; level?: number; mortgaged?: boolean; sign?: boolean } | null) =>
  board.setOwner(i, lot?.owner === undefined || lot.owner < 0 ? null : { color: PLAYER_DEFS[lot.owner].color, level: lot.level ?? 0, mortgaged: !!lot.mortgaged }, { sign: lot?.sign });
export const rebuildTile = (i: number) => board.rebuild(i);
export const isolateTile = (i: number | null) => board.isolate(i);
export async function playStrike(from: number, to: number) {
  const mounted = board;
  const start = mounted.launcher(from, false);
  try { await strike(from, to, start, mounted.impact(to)); }
  finally { if (board === mounted) mounted.launcher(from, true); }
}
const eachLot = (f: (i: number) => void) => boardRuntime.tiles.forEach((t) => t.type !== 'public' && f(t.i));

export function showState(S: GameState) {
  clearTokens();
  S.players.forEach((p, i) => {
    if (p.bankruptRound) return;
    const t = addToken(i, p.color, p.tile);
    if (p.jail) { t.jailed = true; placeAt(t, p.tile); }
  });
  eachLot((i) => setOwner(i, S.ownedByTile[i] ?? null, S));
  setActive(S.turnOrder[S.turnIndex]);
  board.select(-1);
  board.hover(-1);
}

export function enterDemo() {
  clearTokens();
  const { demo, tiles, maxLevel } = boardRuntime;
  PLAYER_DEFS.forEach((p, i) => addToken(i, p.color, demo?.tokenTiles[i] ?? Math.floor(i * tiles.length / PLAYER_DEFS.length)));
  eachLot((i) => {
    const [owner, level, mortgaged] = demo?.lots[i] ?? [-1, 0];
    board.setOwner(i, owner < 0 ? null : { color: PLAYER_DEFS[owner].color, level: Math.min(level, maxLevel(tiles[i])), mortgaged: !!mortgaged });
  });
  board.select(-1);
  cam.follow = -1;
  Object.assign(controls, { autoRotate: true, autoRotateSpeed: 0.5 });
  frame(false);
  overview(FLOAT);
}

export function enterGame() {
  controls.autoRotate = false;
  cam.follow = -1;
  frame(true);
  const cur = G.S!.turnOrder[G.S!.turnIndex];
  if (autoFocus.get() && tokens[cur]) focusTok(cur);
  else { resetView(); focus(0, 0, 'fit'); }
}

export const FOCUS_VIEW = { az: 45, elev: 20, zoom: 2 } as const;
export const focusTok = (pi: number, zoom: number = FOCUS_VIEW.zoom) => {
  const t = tokens[pi];
  if (!t) return;
  cam.follow = pi;
  focus(t.g.position.x, t.g.position.z, zoom, FOCUS_VIEW);
};
const lookAt = (x: number, z: number, zoom: number | 'fit' = 2) => { cam.follow = -1; focus(x, z, zoom); };
const zoom = (k: number) => lookAt(controls.target.x, controls.target.z, THREE.MathUtils.clamp(camera.zoom * k, controls.minZoom, controls.maxZoom));
export const CAM = {
  in: () => zoom(1.5), out: () => zoom(1 / 1.5),
  follow: () => focusTok(G.S!.turnOrder[G.S!.turnIndex]), map: () => { resetView(); lookAt(0, 0, 'fit'); },
};
function pickTile(i: number) {
  const changed = i !== selectedTile.get() || !tileOpen.get();
  selectTile(i);
  if (i >= 0 && changed) playTileSelect(i);
}
export const lookAtTile = (i: number) => { pickTile(i); lookAt(layout.pos[i].x, layout.pos[i].z); };

export function selectTile(i: number) {
  selectedTile.set(i);
  if (i >= 0) tileOpen.set(true);
  board.select(i);
}

function bindCanvas(signal: AbortSignal) {
  const cv = renderer.domElement;
  let down: [number, number] | null = null, moved: [number, number] | null = null;
  const hover = (i: number, x = 0, y = 0) => {
    board.hover(i); cv.classList.toggle('hot', i >= 0); hoveredTileTip.set(i >= 0 ? { tile: i, x, y } : null);
  };
  cv.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]), { signal });
  cv.addEventListener('pointerup', (e) => {
    if (hudLive.get() && down && e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pickTile(pick(e.clientX, e.clientY, board.terrains));
    down = null;
  }, { signal });
  cv.addEventListener('pointermove', (e) => { if (hudLive.get() && !e.buttons) moved = [e.clientX, e.clientY]; else { moved = null; hover(-1); } }, { signal });
  cv.addEventListener('pointerleave', () => { moved = null; hover(-1); }, { signal });
  return () => {
    if (!moved) return;
    const [x, y] = moved;
    moved = null;
    hover(pick(x, y, board.terrains), x, y);
  };
}

const PAN_KEYS: Record<string, [number, number]> = { KeyW: [0, 1], KeyA: [-1, 0], KeyS: [0, -1], KeyD: [1, 0], ArrowUp: [0, 1], ArrowLeft: [-1, 0], ArrowDown: [0, -1], ArrowRight: [1, 0] };
const held = new Set<string>(), rePan = () => { pan.x = pan.y = 0; for (const k of held) { pan.x += PAN_KEYS[k][0]; pan.y += PAN_KEYS[k][1]; } };
function bindPan(signal: AbortSignal) {
  addEventListener('keydown', (e) => {
    const k = e.code;
    if (e.defaultPrevented || !(k in PAN_KEYS) || controls.autoRotate || (e.target as HTMLElement).matches('input, textarea, select')) return;
    e.preventDefault();
    if (held.has(k)) return;
    held.add(k); rePan();
    controls.dispatchEvent({ type: 'start' });
  }, { signal });
  addEventListener('keyup', (e) => { if (held.delete(e.code)) rePan(); }, { signal });
  addEventListener('blur', () => { held.clear(); rePan(); }, { signal });
}

export function initStage() {
  const undo: (() => void)[] = [], dispose = () => undo.splice(0).reverse().forEach((f) => f());
  try {
    undo.push(initScene());
    initWorld(); initActors();
    mountMatch(currentMatch());
    undo.push(() => { board.dispose(); mountedBoardKey = null; });
    if (G.S) { showState(G.S); enterGame(); } else enterDemo();
    const off = new AbortController(), unfollow = () => (cam.follow = -1), hoverStep = bindCanvas(off.signal);
    bindPan(off.signal);
    controls.addEventListener('start', unfollow);
    let last = 0, nextDrawAt = 0, t = 0, modelsLoaded = false;
    void modelsReady().then(() => { modelsLoaded = true; });
    const calibrator = shouldAutoConfigureQuality() ? new QualityCalibrator() : null;
    const advance = (dt: number) => { t += dt; loop.time = t; board.update(t, dt); updateTweens(dt); updateWorld(t, dt); updateActors(t, dt); };
    const draw = (camDt = 0, now?: number, advanceMs = 0) => {
      const tCam = profiler ? performance.now() : 0;
      if (cam.follow >= 0 && tokens[cam.follow]) { const p = tokens[cam.follow].g.position; focus(p.x, p.z); }
      updateCamera(camDt);
      board.prepareDraw();
      if (profiler && now !== undefined) profiler.recordOuterFrame(now, advanceMs, performance.now() - tCam);
      render();
    };
    loop.draw = () => draw(0);
    loop.step = (dt: number) => { advance(Math.max(0, dt)); draw(0); };
    loop.scrub = (T: number) => { t = T; advance(0); draw(0); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) { finishTweens(); last = nextDrawAt = 0; } }, { signal: off.signal });
    undo.push(() => { off.abort(); controls.removeEventListener('start', unfollow); held.clear(); rePan(); loop.step = loop.draw = () => {}; });
    renderer.setAnimationLoop((now) => {
      const q = graphicsQuality.get();
      if (q.fpsLimit > 0 && last) {
        const interval = 1000 / q.fpsLimit;
        if (now < nextDrawAt - 1.5) return;
        nextDrawAt = Math.max(now, nextDrawAt + interval);
        if (nextDrawAt - now > interval) nextDrawAt = now + interval;
      } else {
        nextDrawAt = now;
      }
      const intervalMs = last ? now - last : 0;
      const raw = last ? Math.min(intervalMs / 1000, 0.1) : 0;
      last = now;
      if (q.fpsLimit > 0 && nextDrawAt === now) nextDrawAt = now + 1000 / q.fpsLimit;
      const tAdv = profiler ? performance.now() : 0;
      profiler?.prepareOuterFrame();
      hoverStep();
      advance(loop.paused ? 0 : raw * loop.scale);
      const advanceMs = profiler ? performance.now() - tAdv : 0;
      draw(raw, now, advanceMs);
      if (calibrator && !calibrator.finished && modelsLoaded && !document.hidden && !loop.paused) {
        if (!shouldAutoConfigureQuality()) {
          calibrator.stop();
        } else {
          const tier = matchQualityPreset(q);
          if (tier !== 'custom') {
            const outcome = calibrator.record(intervalMs, tier);
            if (outcome === 'done') markQualityCalibrated();
            else if (outcome) {
              applyAutoQuality(outcome, outcome === 'low');
              last = nextDrawAt = 0;
            }
          }
        }
      }
    });
    undo.push(() => renderer.setAnimationLoop(null));
    return dispose;
  } catch (e) {
    dispose();
    throw e;
  }
}
