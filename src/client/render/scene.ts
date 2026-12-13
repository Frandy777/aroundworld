import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TEXEL_DENSITY } from '../../shared/materials';
import { SURFACE_UNIFORMS } from './materials';
import { createNightLights } from './night-lights';
import { isSharedTexture } from './textures';
import { OUTLINE_GLSL } from './art';
import { sky, updateSky } from './sky';

export const BOARD_K = 2;

export const DENSITY = TEXEL_DENSITY;

export const lod = { n: -1 };

const PX = 1;
const VIEW_H = 50;
export const artH = () => rt.height;
export const pxUnit = (zoom = camera.zoom) => VIEW_H / (zoom * artH());
const levelNow = () => {
  // Ground detail compresses along the view direction as the camera drops to player height.
  const t = Math.cos(controls.getPolarAngle()) / (pxUnit() * DENSITY), step = [0.5, 1];
  let L = 0;
  while (L < step.length && t >= step[L] * (L < lod.n ? 0.92 : 1)) L++;
  return L;
};

const kept = import.meta.hot?.data ?? {};
export let renderer!: THREE.WebGLRenderer;
export const dirtyShadow = () => { if (renderer) renderer.shadowMap.needsUpdate = true; };

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14213d);

export const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -600, 600);
export const ELEV = THREE.MathUtils.degToRad(52);
const ORBIT = 150;
camera.position.set(0, Math.sin(ELEV) * ORBIT, Math.cos(ELEV) * ORBIT);

export const controls = new OrbitControls(camera);
Object.assign(controls, {
  enableDamping: true, dampingFactor: 0.12, screenSpacePanning: false, minDistance: ORBIT, maxDistance: ORBIT,
  maxZoom: 3, minPolarAngle: THREE.MathUtils.degToRad(20), maxPolarAngle: THREE.MathUtils.degToRad(70),
});
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };

const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1) });
rt.texture.minFilter = rt.texture.magFilter = THREE.NearestFilter;
const normRt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, stencilBuffer: false });
normRt.texture.minFilter = normRt.texture.magFilter = THREE.NearestFilter;
const normalMat = new THREE.ShaderMaterial({
  vertexShader: 'varying vec3 vN; void main() { vN = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: 'varying vec3 vN; void main() { vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n; gl_FragColor = vec4(n, 1.); }',
});
const hiddenForNormals: THREE.Object3D[] = [];
const prevClear = new THREE.Color();
function renderNormalsAndLights() {
  const night = sky.lampK > 0.12;
  lights.begin();
  hiddenForNormals.length = 0;
  scene.traverseVisible((o) => {
    if (night && o.userData.awLight) lights.collect(o);
    if (o.userData.noNormal || o instanceof THREE.Line || o instanceof THREE.Points || o instanceof THREE.Sprite) {
      hiddenForNormals.push(o);
      return;
    }
    if (o instanceof THREE.Mesh) {
      const m = o.material;
      const skip = Array.isArray(m) ? m.every((x) => x.transparent || !x.depthWrite) : (m.transparent || !m.depthWrite);
      if (skip) hiddenForNormals.push(o);
    }
  });
  for (const o of hiddenForNormals) o.visible = false;
  const prevBg = scene.background;
  const prevOverride = scene.overrideMaterial;
  renderer.getClearColor(prevClear);
  const prevAlpha = renderer.getClearAlpha();
  scene.background = null;
  scene.overrideMaterial = normalMat;
  renderer.setRenderTarget(normRt);
  renderer.setClearColor(0x000000, 0);
  renderer.render(scene, camera);
  scene.overrideMaterial = prevOverride;
  scene.background = prevBg;
  if (night) lights.render(renderer);
  renderer.setClearColor(prevClear, prevAlpha);
  for (const o of hiddenForNormals) o.visible = true;
  hiddenForNormals.length = 0;
}

const texel = new THREE.Vector2(), unit = { value: 0.07 }, depthLim = { value: 0.22 };
const lights = createNightLights(rt, normRt.texture, camera, unit, texel);
const post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: {
    tc: { value: rt.texture }, td: { value: rt.depthTexture }, tn: { value: normRt.texture }, texel: { value: texel }, unit, depthLim,
    span: { value: camera.far - camera.near }, uLamp: SURFACE_UNIFORMS.uLamp,
    irradiance: { value: lights.irradiance }, bloom: { value: lights.bloom },
  },
  vertexShader: 'varying vec2 v; void main() { v = uv; gl_Position = vec4(position.xy, 0., 1.); }',
  fragmentShader: `
    uniform sampler2D tc, td, tn, irradiance, bloom; uniform vec2 texel; uniform float unit, depthLim, span, uLamp; varying vec2 v;
    ${OUTLINE_GLSL}
    const vec3 CREASE_BIAS = normalize(vec3(-0.37, 0.91, 0.18));
    vec3 glowSource(vec2 uv) {
      vec4 s = texture2D(tc, uv);
      float m = max(s.r, max(s.g, s.b));
      float threshold = s.a > 1. ? mix(1., 0.73, smoothstep(0.12, 1., uLamp)) : 1.;
      return m > threshold ? s.rgb * ((m - threshold) / m) : vec3(0.);
    }
    vec3 softTone(vec3 x) {
      float m = max(x.r, max(x.g, x.b));
      if (m <= 0.85) return x;
      float d = (m - 0.85) / 0.35;
      return x * ((0.85 + 0.15 * (d / (1.0 + d))) / m);
    }
    vec3 waterLight(float depth, vec2 up, float ripple) {
      // In orthographic view a light h above water projects 2h*cos(elevation) above its reflection.
      // shortcut: only visible lights reflect. Use a mirrored pass if offscreen lights become important.
      vec3 light = vec3(0.);
      float slope = 1. / up.y - 2. * up.y;
      float shift = (floor(ripple * 8.) + 0.5) / 8. - 0.5;
      for (int i = 0; i < 5; i++) {
        float h = 0.65 + float(i) * 1.1 + shift;
        vec2 uv = v + vec2(shift * 0.85, 2. * h * up.x) * texel / unit;
        if (uv.y >= 1. || uv.x < 0. || uv.x >= 1.) break;
        float gap = texture2D(td, uv).x * span - depth - h * slope;
        float hit = 1. - smoothstep(0.2, 0.9, abs(gap) * up.y);
        vec3 colour = max(texture2D(tc, uv).rgb - 0.25, 0.);
        light = max(light, colour * hit);
      }
      return light * ripple * 0.2;
    }
    void main() {
      vec2 n[4] = vec2[4](vec2(1, 0), vec2(-1, 0), vec2(0, 1), vec2(0, -1));
      vec4 surface = texture2D(tc, v);
      vec3 base = surface.rgb;
      float night = smoothstep(0.12, 1., uLamp);
      vec4 lighting = night > 0. ? texture2D(irradiance, v) : vec4(0.);
      // Alpha holds the RGB sum of direct emission. Add that share after outlining so ink cannot widen the strip.
      vec3 core = lighting.rgb * min(1., lighting.a / max(0.0001, dot(lighting.rgb, vec3(1.))));
      if (night > 0. && surface.a >= 1.) {
        vec3 light = lighting.rgb - core;
        float peak = max(base.r, max(base.g, base.b));
        // Recover some of the surface colour lost to blue ambient light without relighting lamp cores.
        vec3 bounce = 0.04 + sqrt(max(base, 0.) * vec3(1.8, 1.45, 1.));
        base += bounce * light / (1. + 0.6 * light) * night * (1. - smoothstep(0.32, 0.93, peak));
      }
      float z0 = texture2D(td, v).x * span;
      vec4 n0Raw = texture2D(tn, v);
      bool has0 = n0Raw.a > 0.5;
      vec3 n0 = has0 ? normalize(n0Raw.xyz) : vec3(0.0, 0.0, 1.0);

      float bestJump = depthLim;
      vec2 nearest = v;
      float convexAmt = 0.0;
      float concaveAmt = 0.0;

      for (int i = 0; i < 4; i++) {
        vec2 o = n[i];
        vec2 u = v + o * texel;
        float zi = texture2D(td, u).x * span;
        vec4 niRaw = texture2D(tn, u);
        bool hasI = niRaw.a > 0.5;
        vec3 ni = hasI ? normalize(niRaw.xyz) : vec3(0.0, 0.0, 1.0);
        float dz = zi - z0;

        float slope0 = has0 ? (dot(n0.xy, o) / max(n0.z, 0.22)) * unit : 0.0;
        float slopeI = hasI ? (dot(ni.xy, o) / max(ni.z, 0.22)) * unit : slope0;
        float minExp = has0 && hasI ? min(slope0, slopeI) : slope0;
        float maxExp = has0 && hasI ? max(slope0, slopeI) : slope0;
        float stepCloser = minExp - dz;

        if (hasI && stepCloser > bestJump) {
          bestJump = stepCloser;
          nearest = u;
        }

        if (has0 && hasI) {
          float gap = max(0.0, max(minExp - dz, dz - maxExp));
          if (gap < depthLim) {
            float nDiff = 1.0 - dot(n0, ni);
            if (nDiff > 0.16) {
              float div = dot(ni.xy - n0.xy, o);
              float biasDiff = dot(n0 - ni, CREASE_BIAS);
              bool mySide = biasDiff > 1e-4 || (abs(biasDiff) <= 1e-4 && (o.x + o.y) > 0.0);
              if (mySide) {
                if (div > 0.18) convexAmt = max(convexAmt, smoothstep(0.16, 0.55, nDiff));
                else if (div < -0.18) concaveAmt = max(concaveAmt, smoothstep(0.16, 0.55, nDiff));
              }
            }
          }
        }
      }

      vec3 shaded = base;
      if (bestJump > depthLim) {
        vec3 front = texture2D(tc, nearest).rgb;
        float peak = max(front.r, max(front.g, front.b));
        // A shallow return in a facade needs less ink than a silhouette against the sea.
        float stroke = smoothstep(depthLim, depthLim + max(0.68, 8. * unit), bestJump);
        float ink = mix(0.28, 0.96, stroke) * (1. - smoothstep(0.65, 1.24, peak));
        shaded = mix(mix(base, front, stroke), outlineOf(front), ink);
      } else {
        float selfPeak = max(base.r, max(base.g, base.b));
        float edgeMask = (1. - smoothstep(0.65, 1.24, selfPeak)) * (1. - smoothstep(0.04, 0.14, unit));
        if (concaveAmt > 0.0) {
          float aoStrength = mix(0.38, 0.28, uLamp) * concaveAmt * edgeMask;
          shaded = mix(base, outlineOf(base), aoStrength);
        } else if (convexAmt > 0.0) {
          shaded += (base * 0.12 + 0.008) * convexAmt * edgeMask;
        }
      }
      // Only the sea writes a ripple mask into alpha. Its normal gives cos/sin of camera elevation.
      if (surface.a < 1. && n0.z > 0.2) {
        if (night > 0.) shaded += waterLight(z0, n0.yz, 1. - surface.a) * night;
      } else {
        // At night allow ordinary lit windows, as well as HDR signs, to spill onto adjacent pixels.
        vec3 glow = vec3(0.0);
        for (int i = 0; i < 4; i++) {
          glow += glowSource(v + n[i] * texel) * 0.16;
          glow += glowSource(v + n[i] * texel * 2.0) * 0.06;
        }
        vec2 diag[4] = vec2[4](vec2(1, 1), vec2(-1, 1), vec2(1, -1), vec2(-1, -1));
        for (int i = 0; i < 4; i++) glow += glowSource(v + diag[i] * texel) * 0.09;
        shaded += glow * 0.55;
      }
      if (night > 0.) {
        shaded += core * night;
        // Compress broad signs more than pin lights so lettering survives at board scale.
        vec3 halo = texture2D(bloom, v).rgb;
        float peak = max(halo.r, max(halo.g, halo.b));
        shaded += halo * (night * 0.42 / (1. + 2.4 * peak));
      }
      gl_FragColor = vec4(softTone(shaded), 1.);
      #include <colorspace_fragment>
    }`,
  depthTest: false, depthWrite: false,
}));
const postScene = new THREE.Scene().add(post), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

const snapped = new THREE.Vector3();
const shake = { mag: 0, dur: 0, left: 0, sx: 0, sy: 0, tick: 0 };
const SHAKE_ART_PX = 14;

export function shakeCamera(intensity: number, durationSec: number) {
  if (intensity <= 0 || durationSec <= 0 || document.hidden || navigator.webdriver) return;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (intensity < shake.mag && shake.left > 0.05) return;
  shake.mag = intensity;
  shake.dur = durationSec;
  shake.left = durationSec;
  shake.tick = 0;
}

function snap() {
  camera.updateMatrixWorld();
  const m = camera.matrixWorld.elements, p = camera.position, u = pxUnit();
  const a = p.x * m[0] + p.y * m[1] + p.z * m[2], b = p.x * m[4] + p.y * m[5] + p.z * m[6];
  const ox = (rt.width & 1) / 2, oy = (rt.height & 1) / 2;
  const qx = shake.sx ? Math.round(shake.sx * SHAKE_ART_PX) * u : 0;
  const qy = shake.sy ? Math.round(shake.sy * SHAKE_ART_PX) * u : 0;
  const da = (Math.round(a / u - ox + 1e-6) + ox) * u - a + qx, db = (Math.round(b / u - oy + 1e-6) + oy) * u - b + qy;
  camera.position.add(snapped.set(m[0] * da + m[4] * db, m[1] * da + m[5] * db, m[2] * da + m[6] * db));
  camera.updateMatrixWorld();
  unit.value = u;
  depthLim.value = Math.max(0.22, 2.2 * u);
}
export function render() {
  snap();
  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderNormalsAndLights();
  renderer.setRenderTarget(null);
  renderer.render(postScene, postCam);
  camera.position.sub(snapped);
  camera.updateMatrixWorld();
}

let framed = false;
export let fitZoom = 0.5;
export const frame = (on: boolean) => { if (on !== framed) { framed = on; resize(); } };

function resize() {
  const cv = renderer.domElement, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  renderer.setPixelRatio(1 / PX);
  renderer.setSize(w, h, false);
  const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
  rt.setSize(buf.x, buf.y);
  normRt.setSize(buf.x, buf.y);
  lights.resize(buf.x, buf.y);
  texel.set(1 / buf.x, 1 / buf.y);
  const a = buf.x / buf.y;
  Object.assign(camera, { left: -VIEW_H * a / 2, right: VIEW_H * a / 2, top: VIEW_H / 2, bottom: -VIEW_H / 2 });
  const cr = framed ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cr')) || 0 : 0;
  const freeW = 1 - cr / w;
  camera.setViewOffset(buf.x, buf.y, Math.round(cr / 2 / PX), 0, buf.x, buf.y);
  fitZoom = cr ? (VIEW_H / (52 * BOARD_K)) * Math.min(a * freeW, 1 / Math.sin(ELEV)) : Math.min(1, (a * VIEW_H) / 52) / BOARD_K;
  controls.minZoom = fitZoom;
}

let goal: { x: number; z: number; zoom?: number | 'fit'; view?: { az: number; elev: number } } | null = null;
controls.addEventListener('start', () => (goal = null));
export const focus = (x: number, z: number, zoom?: number | 'fit', view?: { az: number; elev: number }) =>
  (goal = { x, z, zoom: zoom ?? goal?.zoom, view: view ?? goal?.view });
export const pan = { x: 0, y: 0 };

export function updateCamera(dt: number) {
  const t = controls.target;
  if (pan.x || pan.y) {
    goal = null;
    const a = Math.atan2(camera.position.x - t.x, camera.position.z - t.z), n = Math.hypot(pan.x, pan.y), v = (0.9 * dt * VIEW_H) / (camera.zoom * n);
    const dx = (pan.x * Math.cos(a) - pan.y * Math.sin(a)) * v, dz = -(pan.x * Math.sin(a) + pan.y * Math.cos(a)) * v;
    t.x += dx; t.z += dz; camera.position.x += dx; camera.position.z += dz;
  }
  const cx = THREE.MathUtils.clamp(t.x, -45 * BOARD_K, 45 * BOARD_K), cz = THREE.MathUtils.clamp(t.z, -30 * BOARD_K, 30 * BOARD_K);
  if (cx !== t.x || cz !== t.z) { camera.position.x += cx - t.x; camera.position.z += cz - t.z; t.set(cx, t.y, cz); }
  if (goal) {
    const k = 1 - Math.pow(0.003, dt), dx = (goal.x - t.x) * k, dy = -t.y * k, dz = (goal.z - t.z) * k;
    t.x += dx; t.y += dy; t.z += dz; camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
    if (goal.zoom) { camera.zoom += ((goal.zoom === 'fit' ? fitZoom : goal.zoom) - camera.zoom) * k; camera.updateProjectionMatrix(); }
    if (goal.view) {
      const off = camera.position.clone().sub(t), L = off.length(), a0 = Math.atan2(off.x, off.z), e0 = Math.atan2(off.y, Math.hypot(off.x, off.z));
      const a1 = THREE.MathUtils.degToRad(goal.view.az), e1 = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(goal.view.elev, 20, 70));
      const a = a0 + Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0)) * k, e = e0 + (e1 - e0) * k;
      camera.position.set(t.x + Math.sin(a) * Math.cos(e) * L, t.y + Math.sin(e) * L, t.z + Math.cos(a) * Math.cos(e) * L);
    }
  }
  controls.update();
  lod.n = levelNow();
  daylight();
  fitShadow();
}

export function overview(lift: number) {
  goal = null;
  controls.target.set(0, lift, 0);
  camera.position.set(0, Math.sin(ELEV) * ORBIT + lift, Math.cos(ELEV) * ORBIT);
  camera.zoom = 1.1;
  camera.updateProjectionMatrix();
}

export function viewAngles() {
  const off = camera.position.clone().sub(controls.target), r = Math.hypot(off.x, off.z);
  return { elev: THREE.MathUtils.radToDeg(Math.atan2(off.y, r)), az: THREE.MathUtils.radToDeg(Math.atan2(off.x, off.z)) };
}

export function jumpTo(x: number, z: number, zoom: number | 'fit' = camera.zoom, elev = THREE.MathUtils.radToDeg(ELEV), az = 0, lift = 0) {
  goal = null;
  const el = THREE.MathUtils.degToRad(elev), a = THREE.MathUtils.degToRad(az), h = Math.cos(el) * ORBIT;
  controls.target.set(x, lift, z);
  camera.position.set(x + Math.sin(a) * h, lift + Math.sin(el) * ORBIT, z + Math.cos(a) * h);
  camera.zoom = THREE.MathUtils.clamp(zoom === 'fit' ? fitZoom : zoom, controls.minZoom, controls.maxZoom);
  camera.updateProjectionMatrix();
  const damp = controls.enableDamping;
  controls.enableDamping = false;
  updateCamera(0);
  controls.enableDamping = damp;
  dirtyShadow();
}

const Q = Math.PI / 2;
function orbitTo(pickAngle: (a: number) => number, pickY: (r: number, y: number) => number = (_r, y) => y) {
  if (goal) goal.view = undefined;
  const t = controls.target, off = camera.position.clone().sub(t);
  const a0 = Math.atan2(off.x, off.z), a1 = pickAngle(a0), r = Math.hypot(off.x, off.z);
  const y0 = off.y, y1 = pickY(r, y0);
  return scheduleTween(0.5, (k) => {
    const a = a0 + (a1 - a0) * k;
    camera.position.set(t.x + Math.sin(a) * r, t.y + y0 + (y1 - y0) * k, t.z + Math.cos(a) * r);
  }, easeInOut);
}
export const rotateView = (dir: number) => orbitTo((a: number) => Math.round(a / Q) * Q + dir * Q);
export const resetView = () => orbitTo(() => 0, (r) => r * Math.tan(ELEV));

export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
interface Tween { t: number; dur: number; fn: (k: number) => void; ease: (t: number) => number; res: () => void }
const tweens = new Set<Tween>();
let lastFrame = performance.now(), guard: ReturnType<typeof setInterval> | null = null;
function watch() {
  guard ??= setInterval(() => {
    if (!tweens.size) { clearInterval(guard!); guard = null; }
    else if (!document.hidden && performance.now() - lastFrame > 1000) finishTweens();
  }, 500);
}
const scheduleTween = (dur: number, fn: Tween['fn'], ease = (t: number) => t) =>
  document.hidden ? (fn(ease(1)), Promise.resolve()) : new Promise<void>((res) => { tweens.add({ t: 0, dur, fn, ease, res }); watch(); });
// Only moving casters invalidate shadows here. fitShadow handles camera-dependent coverage.
export const tween = (dur: number, fn: Tween['fn'], ease?: Tween['ease']) =>
  scheduleTween(dur, (k) => { fn(k); dirtyShadow(); }, ease);
export const wait = (s: number) => scheduleTween(s, () => {});
export function updateTweens(dt: number) {
  lastFrame = performance.now();
  if (shake.left > 0 && dt > 0) {
    shake.left = Math.max(0, shake.left - dt);
    if (shake.left <= 0) {
      shake.sx = shake.sy = 0;
    } else {
      const frac = shake.dur > 0 ? shake.left / shake.dur : 0;
      const amp = shake.mag * frac * Math.exp(-2.8 * (1 - frac));
      shake.tick += dt;
      const step = Math.floor(shake.tick * 42);
      const a = Math.sin(step * 12.9898 + 1.3) * 43758.5453;
      const b = Math.sin(step * 78.233 + 4.7) * 43758.5453;
      shake.sx = ((a - Math.floor(a)) * 2 - 1) * amp;
      shake.sy = ((b - Math.floor(b)) * 2 - 1) * amp;
    }
  } else if (shake.left <= 0 && (shake.sx || shake.sy)) {
    shake.sx = shake.sy = 0;
  }
  for (const tw of tweens) {
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    tw.fn(tw.ease(tw.t));
    if (tw.t >= 1) { tweens.delete(tw); tw.res(); }
  }
}

export function finishTweens() {
  for (const tw of tweens) { tw.fn(tw.ease(1)); tw.res(); }
  tweens.clear();
  shake.left = shake.sx = shake.sy = 0;
}

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
export function pick(x: number, y: number, objects: THREE.Object3D[]) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(objects, true)[0]?.object;
  for (let cur: THREE.Object3D | null = hit ?? null; cur; cur = cur.parent) {
    const idx = objects.indexOf(cur);
    if (idx >= 0) return idx;
  }
  return -1;
}
export function toScreen(v: THREE.Vector3): [number, number] {
  const p = v.clone().project(camera);
  return [(p.x + 1) / 2, (1 - p.y) / 2];
}

const hemi = new THREE.HemisphereLight();
const DAYLIGHT = [0xd8ecff, 0x56648a, 1.6, 0xfff0d0, 2.4] as const;
const SUN_AT = 100 * BOARD_K;
const sun = new THREE.DirectionalLight();
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { near: 1, far: 220 * BOARD_K });
sun.shadow.bias = -0.0006 / BOARD_K;
sun.shadow.normalBias = 0.04;

const LOW = 0.3;
const SUN_X = new THREE.Vector3(), SUN_Y = new THREE.Vector3(), drawn = new THREE.Vector3();
let shadowScale = 0, shadowX = 0, shadowY = 0, shadowH = 1;
function fitShadow() {
  const L = sky.shadowDirection, turned = !L.equals(drawn);
  if (turned) {
    drawn.copy(L);
    SUN_X.set(L.z, 0, -L.x).normalize(); SUN_Y.crossVectors(L, SUN_X);
    shadowH = Math.max(L.y, LOW);
  }
  const t = controls.target, off = camera.position.clone().sub(t), half = 2048 / DENSITY;
  const reach = Math.hypot(camera.right - camera.left, ((camera.top - camera.bottom) * off.length()) / off.y) / (2 * camera.zoom);
  const s = reach > half ? 2 : 1, tx = s / DENSITY, ty = tx * shadowH, x = t.dot(SUN_X), y = t.dot(SUN_Y), i = Math.round(x / tx), j = Math.round(y / ty);
  if (turned || s !== shadowScale || i !== shadowX || j !== shadowY) {
    if (turned || s !== shadowScale) {
      Object.assign(sun.shadow.camera, { left: -half * s, right: half * s, top: half * s * shadowH, bottom: -half * s * shadowH });
      sun.shadow.camera.updateProjectionMatrix();
    }
    [shadowScale, shadowX, shadowY] = [s, i, j];
    dirtyShadow();
  }
  sun.target.position.copy(t).addScaledVector(SUN_X, i * tx - x).addScaledVector(SUN_Y, j * ty - y);
  sun.position.copy(sun.target.position).addScaledVector(L, SUN_AT);
}

function daylight() {
  updateSky();
  const [skyC, groundC, skyI, sunC, sunI] = DAYLIGHT;
  hemi.color.set(skyC).multiply(sky.skyC); hemi.groundColor.set(groundC).multiply(sky.skyC);
  hemi.intensity = skyI * sky.skyK * (1 - 0.12 * THREE.MathUtils.smoothstep(-sky.sun.y, 0, 0.2));
  sun.color.set(sunC).multiply(sky.lightC); sun.intensity = sunI * sky.lightK;
  SURFACE_UNIFORMS.uLightDirection.value.copy(sky.light);
  SURFACE_UNIFORMS.uLamp.value = sky.lampK;
  SURFACE_UNIFORMS.uSkyHorizon.value.copy(sky.horizon);
  SURFACE_UNIFORMS.uSkyZenith.value.copy(sky.zenith);
  SURFACE_UNIFORMS.uSkyK.value = sky.skyK;
  (scene.background as THREE.Color).copy(sky.horizon);
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    for (const m of [o.material].flat()) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture && !isSharedTexture(v)) v.dispose();
      }
    }
  });
}
export function initScene() {
  renderer = kept.renderer ??= new THREE.WebGLRenderer({ canvas: document.getElementById('gl') as HTMLCanvasElement, antialias: false });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap;
  renderer.shadowMap.autoUpdate = false;
  controls.connect(renderer.domElement);
  scene.add(hemi, sun, sun.target);
  daylight();
  renderer.domElement.style.width = renderer.domElement.style.height = '';
  const fit = new ResizeObserver(() => { resize(); render(); });
  fit.observe(renderer.domElement);
  resize();
  return () => {
    fit.disconnect();
    controls.disconnect();
    finishTweens();
    goal = null;
    disposeTree(scene);
    scene.clear();
    lights.dispose();
    for (const o of [rt, normRt, normalMat, post.geometry, post.material, sun.shadow]) o.dispose();
  };
}
