import * as THREE from 'three';

export const SHARED_TEXTURE_ROOT = '/textures/shared/';

const sharedTexturePromises = new Map<string, Promise<THREE.Texture>>();
const sharedTextureCache = new Map<string, THREE.Texture>();
const linearMipmapCache = new Map<string, THREE.Texture>();

export function isSharedTexture(tex: THREE.Texture): boolean {
  return !!tex.userData.shared;
}

// Each view retains its own previous projection. Only the active prefix is
// sampled, but leave the tail intact for comparisons if the view grows again.
export function updateRgbaRows(texture: THREE.DataTexture, source: Float32Array | Uint16Array, end: number) {
  const data = texture.image.data!;
  let start = 0;
  while (start < end && data[start] === source[start]) start++;
  if (start === end) return;
  while (end > start + 1 && data[end - 1] === source[end - 1]) end--;
  data.set(source.subarray(start, end), start);
  // Glass can be absent for several frames. Preserve pending changes until
  // Three actually binds the texture and clears its upload ranges.
  const pending = texture.updateRanges;
  if (pending.length) {
    const last = pending[pending.length - 1];
    start = Math.min(start, pending[0].start);
    end = Math.max(end, last.start + last.count);
    texture.clearUpdateRanges();
  }
  // Three accepts component offsets but uploads one contiguous RGBA row per range.
  const row = 4 * texture.image.width;
  for (let offset = start & ~3; offset < end;) {
    const length = Math.min(row - offset % row, end - offset);
    texture.addUpdateRange(offset, length);
    offset += length;
  }
  texture.needsUpdate = true;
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

const inlinedSharedTextures: Record<string, string> = import.meta.env?.AW_SHARED_TEXTURES ?? {};

export function sharedTextureUrl(key: string): string {
  return inlinedSharedTextures[key] ?? `${SHARED_TEXTURE_ROOT}${key}.png`;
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

export const SRGB_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const linToSrgb = (v: number) => {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return Math.round(c * 255);
};

export function texturePixels(tex: THREE.Texture) {
  const img = tex.image as { width?: number; height?: number; data?: Uint8Array } | undefined;
  const width = img?.width ?? 0;
  const height = img?.height ?? 0;
  if (!width || !height) return null;
  if (img?.data) return { data: img.data, width, height };
  if (typeof document === 'undefined') return null;

  const cv = document.createElement('canvas');
  cv.width = width;
  cv.height = height;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img as CanvasImageSource, 0, 0);

  return { data: new Uint8Array(ctx.getImageData(0, 0, width, height).data), width, height };
}

// Standard GPU mipmap generation averages sRGB bytes directly, which destroys sparse emissive
// energy at distance (gamma-incorrect). Averaging in linear space with premultiplied alpha
// preserves light energy without dilating windows into solid blobs at grazing angles.
export function buildLinearMipmapTexture(tex: THREE.Texture, cacheKey?: string): THREE.Texture {
  if (cacheKey) {
    const cached = linearMipmapCache.get(cacheKey);
    if (cached) return cached;
  }
  const pixels = texturePixels(tex);
  if (!pixels || (pixels.width <= 1 && pixels.height <= 1)) return tex;
  const { data: raw0, width: w0, height: h0 } = pixels;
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
