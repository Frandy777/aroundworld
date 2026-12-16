import * as THREE from 'three';
import type { ShadowObject } from './shadow-batches';
import { texturePixels } from './textures';

// Sample on the dominant projection so narrow vertical walls survive as
// well as roofs. Keep only the shell, including interior and overhanging faces.
export function createRasterizer(
  density: number, cover: (x: number, y: number, z: number) => void,
  rectangle: (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => void,
) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), normal = new THREE.Vector3();
  const fourth = new THREE.Vector3();
  const origin = new THREE.Vector2(), du = new THREE.Vector2(), dv = new THREE.Vector2(), at = new THREE.Vector2();
  const sources = new WeakMap<THREE.Texture, { version: number; pixels: ReturnType<typeof texturePixels> }>();

  function readMask(map: THREE.Texture) {
    const cached = sources.get(map);
    if (cached && cached.version === map.version) return cached.pixels;
    const pixels = texturePixels(map);
    sources.set(map, { version: map.version, pixels });
    return pixels;
  }

  function fill(k: number, l: number, lo: number, w: number, r: number, hi: number) {
    if (k === 0) rectangle(w, l, lo, w, r, hi);
    else if (k === 1) rectangle(lo, w, l, hi, w, r);
    else rectangle(l, lo, w, r, hi, w);
  }

  function draw({ mesh }: ShadowObject, mat: THREE.MeshDepthMaterial, start: number, count: number) {
    if (!mat.visible || (mat.alphaTest && mat.opacity < mat.alphaTest)) return;
    const { attributes: { position, uv }, index, drawRange } = mesh.geometry;
    const map = mat.alphaTest && uv ? mat.map : null;
    const mask = map && readMask(map);
    const end = Math.min(start + count, drawRange.start + drawRange.count, index?.count ?? position.count);
    for (let i = Math.max(start, drawRange.start); i + 2 < end; i += 3) {
      const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, ic = index ? index.getX(i + 2) : i + 2;
      a.fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld).multiplyScalar(density);
      b.fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld).multiplyScalar(density).sub(a);
      c.fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld).multiplyScalar(density).sub(a);
      normal.crossVectors(b, c);
      const nx = Math.abs(normal.x), ny = Math.abs(normal.y), nz = Math.abs(normal.z);
      const k = nx > ny && nx > nz ? 0 : ny > nz ? 1 : 2;
      const d = normal.getComponent(k);
      if (Math.abs(d) < 1e-8) continue;
      const s = (k + 1) % 3, t = (k + 2) % 3;
      const x = a.getComponent(s), y = a.getComponent(t), z = a.getComponent(k);
      const bx = b.getComponent(s), by = b.getComponent(t), bz = b.getComponent(k);
      const cx = c.getComponent(s), cy = c.getComponent(t), cz = c.getComponent(k);
      const l = Math.ceil(x + Math.min(0, bx, cx) - 1e-4), r = Math.floor(x + Math.max(0, bx, cx) + 1e-4);
      const lo = Math.ceil(y + Math.min(0, by, cy) - 1e-4), hi = Math.floor(y + Math.max(0, by, cy) + 1e-4);
      // ABC and ACD cover the projected rectangle, including a face tilted
      // along just one axis. Leave expanded edges to the barycentric test.
      if (!mask && index && (bz === 0 || bz === cz) && ((bx === 0 && by === cy) || (by === 0 && bx === cx))
          && i + 5 < end && index.getX(i + 3) === ia && index.getX(i + 4) === ic
          && l >= Math.min(x, x + cx) && r <= Math.max(x, x + cx)
          && lo >= Math.min(y, y + cy) && hi <= Math.max(y, y + cy)) {
        fourth.fromBufferAttribute(position, index.getX(i + 5)).applyMatrix4(mesh.matrixWorld).multiplyScalar(density).sub(a);
        if (fourth.getComponent(k) === cz - bz && fourth.getComponent(s) === cx - bx && fourth.getComponent(t) === cy - by) {
          if (l > r || lo > hi || cz === 0) {
            if (l <= r && lo <= hi) fill(k, l, lo, Math.round(z), r, hi);
            i += 3;
            continue;
          }
          const across = (bx === 0) === (bz === 0);
          const last = across ? r : hi;
          let j = across ? l : lo;
          for (; j <= last; j++) {
            const depth = z + (across ? (j - x) / cx : (j - y) / cy) * cz;
            const w = Math.round(depth);
            // Near a rounding boundary use both original triangles. Rewriting
            // an earlier row is harmless because coverage is a bitwise union.
            if (Math.abs(depth - w) > 0.5 - 1e-5) break;
            if (across) fill(k, j, lo, w, j, hi);
            else fill(k, l, j, w, r, j);
          }
          if (j > last) { i += 3; continue; }
        }
      }
      if (mask) {
        origin.set(uv.getX(ia), uv.getY(ia));
        du.set(uv.getX(ib), uv.getY(ib)).sub(origin);
        dv.set(uv.getX(ic), uv.getY(ic)).sub(origin);
      }
      for (let v = lo; v <= hi; v++) for (let u = l; u <= r; u++) {
        const p = ((u - x) * cy - (v - y) * cx) / d;
        const q = ((v - y) * bx - (u - x) * by) / d;
        if (p < -1e-5 || q < -1e-5 || p + q > 1.00001) continue;
        if (map && mask) {
          at.copy(origin).addScaledVector(du, p).addScaledVector(dv, q);
          map.transformUv(at);
          const mx = Math.min(mask.width - 1, Math.floor(at.x * mask.width));
          const my = Math.min(mask.height - 1, Math.floor(at.y * mask.height));
          if (mask.data[4 * (my * mask.width + mx) + 3] * mat.opacity < mat.alphaTest * 255) continue;
        }
        const w = Math.round(z + p * bz + q * cz);
        if (k === 0) cover(w, u, v);
        else if (k === 1) cover(v, w, u);
        else cover(u, v, w);
      }
    }
  }

  return (object: ShadowObject) => {
    const { material, geometry } = object.mesh;
    if (Array.isArray(material)) {
      for (const { start, count, materialIndex = 0 } of geometry.groups) draw(object, material[materialIndex], start, count);
    } else draw(object, material, 0, Infinity);
  };
}
