import '@fontsource/chakra-petch/latin-600.css';
import '@fontsource/chakra-petch/latin-700.css';
import '@fontsource/jersey-25/latin-400.css';
import './styles/style.css';
import './styles/cards.css';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App';
import { initAudio } from './audio';
import { boot } from './controller';
import { locale } from './i18n';
import { endLoading } from './loading';
import { skin } from './render/art';
import { modelsReady } from './render/models';
import { initStage } from './stage';
import { session } from './store';
import { bindKeys } from './ui/keys';

// A hot update of any module the page is made of stops here: this module runs again on the new code, and as it starts it takes down what its last run started (the
// stage, the keys, the talk with the server). Taking down and starting happen in the same run, never apart: an update may reach a module twice, or fail to load it.
// What belongs to the page itself stays: the GL context (see scene) and the React root.
const hmrData: { started?: Promise<void>; stops?: (() => void)[]; root?: Root } = import.meta.hot?.data ?? {};
const stops = (hmrData.stops ??= []);
const last = hmrData.started;

const FONT_TIMEOUT_MS = 4000;
const CJK_RE = /[\u3000-\u9fff\uff00-\uffef]/;
let cjkCoreLoaded = false;
let cjkFallbackLoaded = false;
function loadCjkCoreFonts() {
  if (cjkCoreLoaded) return;
  cjkCoreLoaded = true;
  void import('./styles/fonts-core.css');
}
function loadCjkFallbackFonts() {
  loadCjkCoreFonts();
  if (cjkFallbackLoaded) return;
  cjkFallbackLoaded = true;
  void import('./styles/fonts.css');
}
const hasSavedCjkName = () => {
  try { return CJK_RE.test(localStorage.getItem('name') ?? ''); } catch { return false; }
};

async function main() {
  await last?.catch(() => {}); // a run still starting finishes first (a failed one has reported itself, and took down what it had made)
  // Load Latin UI/logo fonts in parallel with stage boot and model streaming; cap wait so a stalled font never traps the loading screen.
  const fontsReady = Promise.race([
    Promise.all([
      document.fonts.load('600 14px "Chakra Petch"'),
      document.fonts.load('700 24px "Chakra Petch"'),
      document.fonts.load('41px "Jersey 25"'),
    ]).catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, FONT_TIMEOUT_MS)),
  ]);
  if (locale.get() === 'zh-CN') loadCjkCoreFonts();
  const stopLocale = locale.sub(() => { if (locale.get() === 'zh-CN') loadCjkFallbackFonts(); });
  const stopSessionFonts = session.sub(() => {
    if (session.get().room?.seats.some((seat) => CJK_RE.test(seat.name))) loadCjkFallbackFonts();
  });

  stops.splice(0).reverse().forEach((stop) => stop());
  const dev = import.meta.env.DEV ? await import('./dev') : null;
  dev?.preBoot();
  skin(); // frames, cursors and sprites become CSS variables before the first paint
  stops.push(stopLocale, stopSessionFonts, initStage(), initAudio(), bindKeys());
  // Two frames: the loading screen goes once the board has been drawn with every model, so a shader compile stall never shows as a frozen board.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  void Promise.all([modelsReady(), fontsReady]).then(frame).then(frame).then(() => {
    endLoading();
    if (locale.get() === 'zh-CN' || hasSavedCjkName()) loadCjkFallbackFonts(); // Warm rare-character fallback shards only when CJK text is actually in use.
  });
  (hmrData.root ??= createRoot(document.getElementById('root')!)).render(<App />);
  stops.push(boot());
  if (dev) stops.push(dev.initDev());
}
hmrData.started = main();

if (import.meta.hot) import.meta.hot.accept();
