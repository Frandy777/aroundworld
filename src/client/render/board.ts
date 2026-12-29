import * as THREE from 'three';
import { UnlitMaterial } from './unlit';
import { scene, camera, controls, pxUnit, artH } from './scene';
import { hoverCursor, selCursor, tokens } from './actors';
import type { BoardRuntime } from '../../shared/match';
import { reportMetric } from '../metrics';
import { setLoading } from '../loading';
import { hydrateLabels, LETTER_UNIT, updateLabel } from './labels';
import { DENSITY, LOT, PAD, PLATE, TOP, type BoardGeometry } from './layout';
import { setTileShore } from './shore';
import { PlotGroup } from './plot-group';
import { bake, freeBaked } from './builder';
import {
  allGlbUrls,
  buildLevels,
  buildLotPad,
  buildProps,
  buildTerrain,
  building,
  defOf,
  flag,
  modelKey,
  modelOwner,
  preloadModels,
  preparePlots,
  setBoardReady,
  setModelHandler,
  sign,
  updateLotPadState,
  updateTerrainState,
} from './models';
import { applyGlbState, getGlb } from './model-loader';
import { MISSILE_NAME } from './models/missile';

export function createBoard(boardRuntime: BoardRuntime, layout: BoardGeometry) {
  const { tiles: boardTiles } = boardRuntime;
  const { pos } = layout;
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;
  scene.add(root);

  const tiles = boardTiles.map((t) => {
    const g = new PlotGroup();
    g.position.set(pos[t.i].x, 0, pos[t.i].z);
    pos[t.i].y = TOP;

    const terrain = new THREE.Group();
    terrain.position.y = TOP;
    buildTerrain(terrain, t);

    const plate = new THREE.Group(), letters = new THREE.Group();
    plate.position.set(PLATE.x, TOP, PLATE.z);

    const pad = t.type === 'public' ? null : new THREE.Group();
    if (pad) {
      pad.position.set(PAD.x, TOP, PAD.z);
      buildLotPad(pad, null, false);
    }

    const props = new THREE.Group(), bld = new THREE.Group();
    props.position.set(LOT.x, TOP + (pad ? PAD.h : 0), LOT.z); bld.position.copy(props.position);
    buildProps(props, t);
    bake(props);
    const rocket = props.getObjectByName(MISSILE_NAME) as THREE.Group | undefined;
    if (rocket) bake(rocket);

    g.add(terrain, plate, letters, props, bld);
    if (pad) g.add(pad);
    g.updateMatrix();
    for (const child of g.children) {
      child.updateMatrix();
      child.matrixAutoUpdate = false;
    }
    root.add(g);
    if (pad) sign(bld);
    g.refresh();
    return {
      g, terrain, plate, letters, props, rocket, pad, bld,
      level: null as number | null, ownerColor: null as number | null, mortgaged: false, pop: 1, redo: () => {},
    };
  });
  type Plot = (typeof tiles)[number];
  const squash = (o: Plot) => {
    const e = 1 + 2.70158 * (o.pop - 1) ** 3 + 1.70158 * (o.pop - 1) ** 2;
    o.bld.scale.set(1 + (1 - e) * 0.3, Math.max(e, 0.01), 1 + (1 - e) * 0.3);
    o.bld.updateMatrix();
  };

  let hov = -1, sel = -1;
  const syncTerrain = (i: number) => {
    const o = tiles[i];
    o.g.dirty = true;
    updateTerrainState(o.terrain, boardTiles[i], { selected: sel === i, mortgaged: o.mortgaged });
  };
  const hydrateTerrain = (i: number) => {
    const o = tiles[i];
    freeBaked(o.terrain);
    o.terrain.clear();
    buildTerrain(o.terrain, boardTiles[i], { selected: sel === i, mortgaged: o.mortgaged });
    if (o.pad) {
      freeBaked(o.pad);
      o.pad.clear();
      buildLotPad(o.pad, o.ownerColor, o.mortgaged);
    }
    o.g.refresh();
  };

  function setOwner(i: number, st: { color: number; level: number; mortgaged: boolean } | null, opts?: { sign?: boolean }, reload = false) {
    const t = boardTiles[i], o = tiles[i];
    if (t.type === 'public') return;
    o.redo = () => setOwner(i, st, opts, true);
    const sameLevel = st && st.level === o.level;
    if (st && (!sameLevel || st.color !== o.ownerColor)) { o.pop = 0; squash(o); }
    o.level = st?.level ?? null;
    o.ownerColor = st ? st.color : null;
    o.mortgaged = !!st?.mortgaged;
    syncTerrain(i);
    if (o.pad) updateLotPadState(o.pad, o.ownerColor, o.mortgaged);
    updateLabel(o, t);
    modelOwner(t, o.ownerColor, o.mortgaged, o.props);
    // A mortgage only retints existing geometry. Retain its shadow and animation pose.
    if (sameLevel && !reload) {
      applyGlbState(o.bld, { regionColor: t.color, ownerColor: o.ownerColor, mortgaged: o.mortgaged });
      return;
    }
    freeBaked(o.bld);
    o.bld.clear();
    if (!st) {
      if (opts?.sign !== false) sign(o.bld);
    } else if (t.type === 'special-city') {
      buildLevels(o.bld, t, st.level, o.mortgaged, o.ownerColor);
      bake(o.bld);
    } else if (t.type === 'city') {
      if (st.level) building(o.bld, st.level, t.color, st.color, o.mortgaged);
      else flag(o.bld, st.color, o.mortgaged);
    }
    o.g.refresh();
  }

  const rebuild = (i: number) => {
    const o = tiles[i];
    freeBaked(o.props);
    o.props.clear();
    buildProps(o.props, boardTiles[i]);
    bake(o.props);
    const rocket = o.props.getObjectByName(MISSILE_NAME) as THREE.Group | undefined;
    if (rocket) bake(rocket);
    o.rocket = rocket;
    o.g.refresh();
    o.redo();
  };
  const unsubscribe = setModelHandler((keys) => {
    const plotsChanged = keys.includes('__labels__') || keys.includes('__terrain__') || keys.includes('__city__');
    if (keys.includes('__labels__')) hydrateLabels(tiles, boardTiles);
    if (plotsChanged) preparePlots();
    tiles.forEach((o, i) => {
      if (plotsChanged) hydrateTerrain(i);
      if (keys.includes(modelKey(boardTiles[i]) ?? '')) rebuild(i);
      else if (plotsChanged && (boardTiles[i].type === 'city' || (o.pad && o.level === null))) o.redo();
    });
  });
  // Slice board hydration across frames so low-end CPUs keep painting the loading bar instead of stalling.
  const yieldSlice = () => new Promise<void>((resolve) => {
    if (document.hidden) setTimeout(resolve, 0);
    else requestAnimationFrame(() => resolve());
  });
  const HYDRATE_BUDGET_MS = 8;
  setBoardReady((async () => {
    await preloadModels();
    if (root.parent !== scene) return;
    let sliceStart = performance.now();
    hydrateLabels(tiles, boardTiles);
    preparePlots();
    setLoading(0.91);
    if (performance.now() - sliceStart >= HYDRATE_BUDGET_MS) {
      await yieldSlice();
      sliceStart = performance.now();
    }
    for (let i = 0; i < tiles.length; i++) {
      if (root.parent !== scene) return;
      hydrateTerrain(i);
      if (defOf(boardTiles[i])?.glb) rebuild(i);
      else if (boardTiles[i].type === 'city') tiles[i].redo();
      if (i + 1 < tiles.length && performance.now() - sliceStart >= HYDRATE_BUDGET_MS) {
        setLoading(0.91 + ((i + 1) / tiles.length) * 0.09);
        await yieldSlice();
        sliceStart = performance.now();
      }
    }
    setLoading(1);
    if (import.meta.env.PROD) reportMetric(allGlbUrls().every(getGlb) ? 'board-ready' : 'board-incomplete', performance.now());
  })());

  let bounds: THREE.LineSegments<THREE.EdgesGeometry, UnlitMaterial> | null = null;
  const isolate = (i: number | null) => {
    tiles.forEach(({ g }, k) => {
      if (bounds?.parent === g || k === i) g.dirty = true;
      g.visible = i === null || k === i;
    });
    if (i === null) {
      bounds?.removeFromParent();
      bounds?.geometry.dispose();
      bounds?.material.dispose();
      bounds = null;
    }
    else {
      bounds ??= new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(PAD.w, 0.02, PAD.d)), new UnlitMaterial(0xff3b3b));
      bounds.position.set(PAD.x, TOP + PAD.h + 0.02, PAD.z);
      tiles[i].g.add(bounds);
    }
  };

  const place = (r: THREE.Group, i: number, hop: number) => {
    r.visible = i >= 0;
    if (i < 0) return;
    // The corner seats overlap the floating brackets. Keep just one texel above the deck there.
    const occupied = tokens.some((tok) => tok.g.parent && tok.tile === i);
    r.position.copy(pos[i]).y += occupied ? -8 / DENSITY : PAD.h + hop;
  };
  return {
    terrains: tiles.map((o) => o.terrain), setOwner, rebuild, isolate,
    dispose() {
      unsubscribe();
      isolate(null);
      root.removeFromParent();
      freeBaked(root);
      root.clear();
    },
    launcher(i: number, visible: boolean) {
      const rocket = tiles[i].rocket;
      if (!rocket) return undefined;
      rocket.updateWorldMatrix(true, false);
      const point = rocket.getWorldPosition(new THREE.Vector3());
      rocket.visible = visible;
      tiles[i].g.dirty = true;
      return point;
    },
    impact(i: number) {
      const g = tiles[i].g; g.updateWorldMatrix(true, false);
      return g.localToWorld(new THREE.Vector3(LOT.x, TOP + PAD.h + 0.35, LOT.z));
    },
    prepareDraw() {
      const visible = pxUnit() <= LETTER_UNIT;
      tiles.forEach(({ g, terrain, letters }, i) => {
        if (letters.visible !== visible) {
          letters.visible = visible;
          g.dirty = true;
        }
        // The lift eases back asymptotically. Treat a gap smaller than one texel as contact.
        setTileShore(i, g.visible && terrain.visible && terrain.children.length > 0 && g.position.y < 1 / DENSITY);
      });
    },
    hover(i: number) { hov = i; },
    select(i: number) {
      const prev = sel;
      sel = i;
      if (prev >= 0) syncTerrain(prev);
      if (i >= 0) syncTerrain(i);
    },
    update(t: number, dt: number) {
      tiles.forEach((o, i) => {
        for (const clip of o.g.clips) clip.userData.tick(t);
        const y = o.g.position.y, popping = o.pop < 1;
        const rise = (i === sel ? 0.6 : i === hov ? 0.3 : 0) - y;
        o.g.position.y += rise * Math.min(1, dt * 14);
        pos[i].y = TOP + o.g.position.y;
        // Once the deck is back at TOP even in double precision, a residual
        // lift would keep every plot ever hovered on the moving path.
        if (pos[i].y === TOP) o.g.position.y = 0;
        o.g.matrixAutoUpdate = y !== o.g.position.y || popping;
        if (popping) { o.pop = Math.min(1, o.pop + dt / 0.45); squash(o); }
      });
      const px = (camera.top - camera.bottom) / (camera.zoom * artH() * Math.sin(controls.getPolarAngle()));
      const hop = [0, 2, 4, 2][Math.floor(t * 3) % 4] * px;
      place(hoverCursor, hov === sel ? -1 : hov, hop); place(selCursor, sel, hop);
    },
  };
}
