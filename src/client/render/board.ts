import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { scene, camera, controls, lod, lodMap, pixelTexture, dirtyShadow, pxUnit, fitZoom, ELEV, DENSITY, artH } from './scene';
import { createSurfaceMaterial } from './materials';
import { mortgageHex } from './tinting';
import { TILES, type Tile } from '../../shared/data';
import { canvas, codePixels } from './art';
import { CARD_SIZE, codeOf, drawCard } from './labels';
import { CARD, LOT, PAD, POS, S, TOP } from './layout';
import { bake, freeBaked, memo } from './builder';
import {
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
  setModelHandler,
  sign,
  updateLotPadState,
  updateTerrainState,
} from './models';
import { MISSILE_NAME } from './models/missile';

const THROUGH = { card: 0.18, ink: 0.31 };
const MORTGAGE_WHITE = mortgageHex(0xffffff);

const cardTex = (t: Tile, L: number) => pixelTexture(canvas(...CARD_SIZE[L], (g) => drawCard(g, t, L)));
const CARD_GEO = new THREE.PlaneGeometry(CARD.w, CARD.d).rotateX(-Math.PI / 2);
const codeGeo = memo((code: string) => mergeGeometries(codePixels(code).map(([x, y]) => new THREE.BoxGeometry().translate(x - 5, 0.5, y - 2))));
const inkMat = memo((fg: number, dim: boolean) =>
  createSurfaceMaterial({ version: 1, id: 'paint', backlit: THROUGH.ink }, { color: dim ? mortgageHex(fg) : fg, name: 'card_ink' }),
);
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]], ARM = 30 / DENSITY, BAR = 6 / DENSITY;
const BRACKET_Y = PAD.h + BAR / 2;
const BRACKET = new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(0, 0).lineTo(ARM, 0).lineTo(ARM, BAR).lineTo(BAR, BAR).lineTo(BAR, ARM).lineTo(0, ARM), { depth: BAR, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, BAR, 0);

export function createBoard() {
  const root = new THREE.Group();
  scene.add(root);
  const cursor = (color: number) => {
    const g = new THREE.Group();
    const m = createSurfaceMaterial({ version: 1, id: 'paint' }, { color, name: 'cursor' });
    CORNERS.forEach((_, k) => { const b = new THREE.Mesh(BRACKET, m); b.rotation.y = [0, -Math.PI / 2, Math.PI, Math.PI / 2][k]; g.add(b); });
    g.visible = false; scene.add(g); return g;
  };
  const hoverCursor = cursor(0xffffff), selCursor = cursor(0xffe066);

  const tiles = TILES.map((t) => {
    const g = new THREE.Group();
    g.position.set(POS[t.i].x, 0, POS[t.i].z);
    g.userData = { lift: 0 };

    const terrain = new THREE.Group();
    terrain.position.y = TOP;
    if (buildTerrain(terrain, t)) bake(terrain);

    const [code, fg] = codeOf(t), letters = new THREE.Mesh(codeGeo(code), inkMat(fg, false));
    letters.userData.noNormal = true;
    const card = new THREE.Mesh(
      CARD_GEO,
      lodMap(createSurfaceMaterial({ version: 1, id: 'paint', backlit: THROUGH.card }, { color: 0xffffff, name: 'tile_card' }), (L) => cardTex(t, L)),
    );
    card.receiveShadow = true;
    card.position.set(CARD.x, TOP + 0.03, CARD.z);
    letters.position.copy(card.position);

    const pad = t.type === 'public' ? null : new THREE.Group();
    if (pad) {
      pad.position.set(PAD.x, TOP, PAD.z);
      if (buildLotPad(pad, null, false)) bake(pad);
    }

    const props = new THREE.Group(), bld = new THREE.Group();
    props.position.set(LOT.x, TOP + (pad ? PAD.h : 0), LOT.z); bld.position.copy(props.position);
    buildProps(props, t);
    bake(props);
    const rocket = props.getObjectByName(MISSILE_NAME) as THREE.Group | undefined;
    if (rocket) bake(rocket);

    g.add(terrain, card, letters, props, bld);
    if (pad) g.add(pad);
    root.add(g);
    if (pad) { sign(bld); bake(bld); }
    return {
      g, terrain, card, letters, props, rocket, pad, bld,
      key: '', ownerColor: null as number | null, mortgaged: false, pop: 1, redo: () => {},
    };
  });
  const liveOf = (g: THREE.Group) => { const l: THREE.Object3D[] = []; g.traverse((c) => c.userData.tick && l.push(c)); return l; };
  const live = tiles.map((o) => liveOf(o.g));
  type Plot = (typeof tiles)[number];
  const squash = (o: Plot) => { const e = 1 + 2.70158 * (o.pop - 1) ** 3 + 1.70158 * (o.pop - 1) ** 2; o.bld.scale.set(1 + (1 - e) * 0.3, Math.max(e, 0.01), 1 + (1 - e) * 0.3); };

  let hov = -1, sel = -1;
  const syncTerrain = (i: number) => {
    const o = tiles[i];
    updateTerrainState(o.terrain, TILES[i], { selected: sel === i, mortgaged: o.mortgaged });
  };
  const hydrateTerrain = (i: number) => {
    const o = tiles[i];
    freeBaked(o.terrain);
    o.terrain.clear();
    if (buildTerrain(o.terrain, TILES[i], { selected: sel === i, mortgaged: o.mortgaged })) bake(o.terrain);
    if (o.pad) {
      freeBaked(o.pad);
      o.pad.clear();
      if (buildLotPad(o.pad, o.ownerColor, o.mortgaged)) bake(o.pad);
    }
    live[i] = liveOf(o.g);
  };

  function setOwner(i: number, st: { color: number; level: number; mortgaged: boolean } | null, opts?: { sign?: boolean }) {
    const t = TILES[i], o = tiles[i];
    if (t.type === 'public') return;
    o.redo = () => setOwner(i, st, opts);
    const key = st ? `${st.color}|${st.level}` : '';
    if (st && key !== o.key) { o.pop = 0; squash(o); }
    o.key = key;
    o.ownerColor = st ? st.color : null;
    o.mortgaged = !!st?.mortgaged;
    syncTerrain(i);
    if (o.pad) updateLotPadState(o.pad, o.ownerColor, o.mortgaged);
    freeBaked(o.bld);
    o.bld.clear();
    o.card.material.color.setHex(o.mortgaged ? MORTGAGE_WHITE : 0xffffff);
    o.letters.material = inkMat(codeOf(t)[1], o.mortgaged);
    modelOwner(t, o.ownerColor, o.mortgaged, o.props);
    if (!st) {
      if (opts?.sign !== false) sign(o.bld);
    } else if (t.type === 'special-city') {
      buildLevels(o.bld, t, st.level, o.mortgaged, o.ownerColor);
    } else if (t.type === 'city') {
      if (st.level) building(o.bld, st.level, t.color, st.color, o.mortgaged);
      else flag(o.bld, st.color, o.mortgaged);
    }
    bake(o.bld); live[i] = liveOf(o.g);
    dirtyShadow();
  }

  const rebuild = (i: number) => {
    const o = tiles[i];
    freeBaked(o.props);
    o.props.clear();
    buildProps(o.props, TILES[i]);
    bake(o.props);
    const rocket = o.props.getObjectByName(MISSILE_NAME) as THREE.Group | undefined;
    if (rocket) bake(rocket);
    o.rocket = rocket;
    live[i] = liveOf(o.g);
    o.redo();
    dirtyShadow();
  };
  setModelHandler((keys) => {
    const cityChanged = keys.includes('__city__');
    const terrainChanged = keys.includes('__terrain__');
    tiles.forEach((o, i) => {
      if (terrainChanged) hydrateTerrain(i);
      if (keys.includes(modelKey(TILES[i]) ?? '')) rebuild(i);
      else if (cityChanged && TILES[i].type === 'city') o.redo();
    });
    if (terrainChanged) dirtyShadow();
  });
  void preloadModels().then(() => {
    tiles.forEach((o, i) => {
      hydrateTerrain(i);
      if (defOf(TILES[i])?.glb) rebuild(i);
      else if (TILES[i].type === 'city') o.redo();
    });
    dirtyShadow();
  });

  let bounds: THREE.Object3D | null = null;
  const isolate = (i: number | null) => {
    tiles.forEach((o, k) => (o.g.visible = i === null || k === i));
    if (i === null) { bounds?.removeFromParent(); bounds = null; }
    else {
      bounds ??= new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(PAD.w, 0.02, PAD.d)), new THREE.LineBasicMaterial({ color: 0xff3b3b }));
      bounds.position.set(PAD.x, TOP + PAD.h + 0.02, PAD.z);
      tiles[i].g.add(bounds);
    }
    dirtyShadow();
  };

  const place = (r: THREE.Group, i: number, hop: number) => {
    r.visible = i >= 0;
    if (i < 0) return;
    r.position.set(POS[i].x, tiles[i].g.position.y + TOP + BRACKET_Y + hop, POS[i].z);
    r.children.forEach((b, k) => b.position.set((CORNERS[k][0] * S) / 2, 0, (CORNERS[k][1] * S) / 2));
  };
  return {
    terrains: tiles.map((o) => o.terrain), setOwner, rebuild, isolate,
    launcher(i: number, visible: boolean) {
      const rocket = tiles[i].rocket;
      if (!rocket) return undefined;
      rocket.updateWorldMatrix(true, false);
      const point = rocket.getWorldPosition(new THREE.Vector3());
      rocket.visible = visible; dirtyShadow();
      return point;
    },
    impact(i: number) {
      const g = tiles[i].g; g.updateWorldMatrix(true, false);
      return g.localToWorld(new THREE.Vector3(LOT.x, TOP + PAD.h + 0.35, LOT.z));
    },
    labels() {
      const u = Math.min(2 * pxUnit(fitZoom), CARD.w / 11), p = pxUnit(), s = Math.sin(ELEV), c = Math.cos(ELEV);
      // At grazing angles tall glyph sides fill the pixel gaps between strokes.
      const h = lod.n ? u / 2 * Math.min(1, Math.cos(controls.getPolarAngle()) / s) ** 2 : u / 25;
      const odd = (n: number) => 2 * Math.round((n - 1) / 2) + 1, w = odd(CARD.w / p), d = odd((CARD.d * s) / p);
      tiles.forEach((o) => {
        const { x, y, z } = o.g.position, g = (y + TOP + 0.03) * c;
        const mx = (Math.floor((x + CARD.x) / p) + 0.5) * p, my = (Math.floor((g - (z + CARD.z) * s) / p) + 0.5) * p;
        o.card.scale.set((w * p) / CARD.w, 1, (d * p) / (s * CARD.d));
        o.card.position.set(mx - x, TOP + 0.03, (g - my) / s - z);
        o.letters.visible = p <= 1.01 * u;
        o.letters.scale.set(u, h, u / s);
        o.letters.position.set(mx - x, TOP + 0.03, (g + h * c - my) / s - z);
      });
    },
    hover(i: number) { if (hov >= 0 && hov !== sel) tiles[hov].g.userData.lift = 0; hov = i; if (i >= 0) tiles[i].g.userData.lift = Math.max(tiles[i].g.userData.lift, 0.3); },
    select(i: number) {
      const prev = sel;
      sel = i;
      if (prev >= 0) { tiles[prev].g.userData.lift = 0; syncTerrain(prev); }
      if (i >= 0) { tiles[i].g.userData.lift = 0.6; syncTerrain(i); }
    },
    update(t: number, dt: number) {
      live.forEach((l) => l.forEach((m) => m.userData.tick(t)));
      tiles.forEach((o) => {
        const rise = o.g.userData.lift - o.g.position.y, popping = o.pop < 1;
        o.g.position.y += rise * Math.min(1, dt * 14);
        if (popping) { o.pop = Math.min(1, o.pop + dt / 0.45); squash(o); }
        if (popping || Math.abs(rise) > 1e-3) dirtyShadow();
      });
      const px = (camera.top - camera.bottom) / (camera.zoom * artH() * Math.sin(controls.getPolarAngle()));
      const hop = [0, 2, 4, 2][Math.floor(t * 3) % 4] * px;
      place(hoverCursor, hov === sel ? -1 : hov, hop); place(selCursor, sel, hop);
    },
  };
}
