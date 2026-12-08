import * as THREE from 'three';
import { RAMPS, TEXEL_DENSITY, type RampId } from '../../shared/materials';
import { canvas, filler, type Fill } from './art';

export const SHARED_TEXTURE_ROOT = '/textures/shared/';

const rampCache = new Map<RampId, THREE.DataTexture>();
const sharedTexturePromises = new Map<string, Promise<THREE.Texture>>();
const sharedTextureCache = new Map<string, THREE.Texture>();
const linearMipmapCache = new Map<string, THREE.Texture>();

export function isSharedTexture(tex: THREE.Texture): boolean {
  return !!tex.userData.shared;
}

export function getRampTexture(rampId: RampId): THREE.DataTexture {
  let tex = rampCache.get(rampId);
  if (!tex) {
    const steps = RAMPS[rampId];
    tex = new THREE.DataTexture(new Uint8Array(steps), steps.length, 1, THREE.RedFormat);
    tex.name = `ramp:${rampId}`;
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.userData.shared = true;
    tex.needsUpdate = true;
    rampCache.set(rampId, tex);
  }
  return tex;
}

export interface PixelTextureOptions {
  repeat?: number | [number, number];
  shared?: boolean;
  srgb?: boolean;
}

export function configurePixelTexture<T extends THREE.Texture>(tex: T, opts: PixelTextureOptions = {}): T {
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  tex.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat !== undefined) {
    const [rx, ry] = Array.isArray(opts.repeat) ? opts.repeat : [opts.repeat, opts.repeat];
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, ry);
  }
  if (opts.shared) tex.userData.shared = true;
  tex.needsUpdate = true;
  return tex;
}

export function createCanvasTexture(
  width: number,
  height: number,
  draw: (fill: Fill, w: number, h: number, ctx: CanvasRenderingContext2D) => void,
  opts: PixelTextureOptions = {},
): THREE.CanvasTexture {
  const src = canvas(width, height, (g, W, H) => draw(filler(g), W, H, g));
  return configurePixelTexture(new THREE.CanvasTexture(src), opts);
}

export const texelsForUnits = (units: number, lodLevel = 2) =>
  Math.round((units * TEXEL_DENSITY) / 2 ** (2 - lodLevel));

export function sharedTextureUrl(key: string): string {
  return `${SHARED_TEXTURE_ROOT}${key}.png`;
}

export function sharedTextureKeyFromUri(uri: string | undefined): string | null {
  if (!uri) return null;
  const match = uri.match(/(?:^|\/)textures\/shared\/([A-Za-z0-9_/-]+)\.png$/);
  return match ? match[1] : null;
}

const imageLoader = new THREE.ImageLoader();

export function loadSharedTexture(key: string): Promise<THREE.Texture> {
  const hit = sharedTexturePromises.get(key);
  if (hit) return hit;
  const url = sharedTextureUrl(key);
  const promise = new Promise<THREE.Texture>((resolve, reject) => {
    imageLoader.load(
      url,
      (image) => {
        const tex = new THREE.Texture(image);
        tex.name = `shared:${key}`;
        tex.flipY = false; // glTF UV convention
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        configurePixelTexture(tex, { shared: true });
        sharedTextureCache.set(key, tex);
        resolve(tex);
      },
      undefined,
      reject,
    );
  });
  sharedTexturePromises.set(key, promise);
  return promise;
}

export const getSharedTexture = (key: string) => sharedTextureCache.get(key);

const SRGB_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const linToSrgb = (v: number) => {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return Math.round(c * 255);
};

// Standard GPU mipmap generation averages sRGB bytes directly, which destroys sparse emissive
// energy at distance (gamma-incorrect). Averaging in linear space with premultiplied alpha
// preserves light energy without dilating windows into solid blobs at grazing angles.
export function buildLinearMipmapTexture(tex: THREE.Texture, cacheKey?: string): THREE.Texture {
  if (cacheKey) {
    const cached = linearMipmapCache.get(cacheKey);
    if (cached) return cached;
  }
  if (typeof document === 'undefined') return tex;
  const img = tex.image as { width?: number; height?: number } | undefined;
  const w0 = img?.width ?? 0;
  const h0 = img?.height ?? 0;
  if (w0 <= 1 && h0 <= 1) return tex;

  const cv = document.createElement('canvas');
  cv.width = w0;
  cv.height = h0;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (!ctx) return tex;
  ctx.drawImage(img as CanvasImageSource, 0, 0);

  const raw0 = new Uint8Array(ctx.getImageData(0, 0, w0, h0).data);
  const mipmaps: { data: Uint8Array; width: number; height: number }[] = [{ data: raw0, width: w0, height: h0 }];

  let prev = new Float32Array(w0 * h0 * 4);
  for (let i = 0; i < w0 * h0; i++) {
    const a = raw0[i * 4 + 3] / 255;
    prev[i * 4] = SRGB_TO_LIN[raw0[i * 4]] * a;
    prev[i * 4 + 1] = SRGB_TO_LIN[raw0[i * 4 + 1]] * a;
    prev[i * 4 + 2] = SRGB_TO_LIN[raw0[i * 4 + 2]] * a;
    prev[i * 4 + 3] = a;
  }

  let w = w0;
  let h = h0;
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    const nextLin = new Float32Array(nw * nh * 4);
    const nextBytes = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const y0 = y * 2;
      const y1 = y === nh - 1 ? h : Math.min(h, y0 + 2);
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2;
        const x1 = x === nw - 1 ? w : Math.min(w, x0 + 2);
        let r = 0, g = 0, b = 0, a = 0, count = 0;
        for (let sy = y0; sy < y1; sy++) {
          for (let sx = x0; sx < x1; sx++) {
            const idx = (sy * w + sx) * 4;
            r += prev[idx];
            g += prev[idx + 1];
            b += prev[idx + 2];
            a += prev[idx + 3];
            count++;
          }
        }
        const inv = 1 / count;
        r *= inv; g *= inv; b *= inv; a *= inv;
        const out = (y * nw + x) * 4;
        nextLin[out] = r;
        nextLin[out + 1] = g;
        nextLin[out + 2] = b;
        nextLin[out + 3] = a;
        const unpremul = a > 1e-4 ? 1 / a : 0;
        nextBytes[out] = linToSrgb(r * unpremul);
        nextBytes[out + 1] = linToSrgb(g * unpremul);
        nextBytes[out + 2] = linToSrgb(b * unpremul);
        nextBytes[out + 3] = Math.round(a * 255);
      }
    }
    mipmaps.push({ data: nextBytes, width: nw, height: nh });
    prev = nextLin;
    w = nw;
    h = nh;
  }

  const out = new THREE.DataTexture(mipmaps[0].data, w0, h0, THREE.RGBAFormat);
  out.name = tex.name;
  out.mipmaps = mipmaps as unknown as ImageData[];
  out.generateMipmaps = false;
  out.flipY = tex.flipY;
  out.wrapS = tex.wrapS;
  out.wrapT = tex.wrapT;
  configurePixelTexture(out, { shared: !!cacheKey || isSharedTexture(tex) });
  if (cacheKey) linearMipmapCache.set(cacheKey, out);
  return out;
}

const masonryCache = new Map<string, THREE.CanvasTexture>();
export function getBoardSideTexture(widthUnits: number, heightUnits: number, lodLevel: number): THREE.CanvasTexture {
  const key = `${widthUnits}|${heightUnits}|${lodLevel}`;
  let tex = masonryCache.get(key);
  if (!tex) {
    const course = [3, 4, 8][lodLevel];
    const rows = [2, 3, 3][lodLevel];
    const waterline = [1, 2, 5][lodLevel];
    const jointPitch = [8, 8, 16][lodLevel];
    const top = lodLevel === 2 ? 2 : 1;
    tex = createCanvasTexture(
      texelsForUnits(widthUnits / 2, lodLevel),
      texelsForUnits(heightUnits, lodLevel),
      (f, w, h) => {
        f('#bcbcbc', 0, 0, w, h);
        f('#f2f2f2', 0, 0, w, 1);
        if (lodLevel === 2) f('#dadada', 0, 1, w, 1);
        for (let r = 0; r < rows; r++) {
          const y = top + r * course;
          f('#d2d2d2', 0, y, w, 1);
          f('#7c7c7c', 0, y + course - 1, w, 1);
          for (let x = (r & 1) * (jointPitch / 2); x < w; x += jointPitch) {
            f('#7c7c7c', x, y, 1, course - 1);
          }
        }
        f('#6a6a6a', 0, h - waterline, w, waterline);
      },
      { shared: true },
    );
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = 2;
    masonryCache.set(key, tex);
  }
  return tex;
}
