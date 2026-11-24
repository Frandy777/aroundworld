// Opt-in model measurements, without a browser or GL context. No test assertions or full-scene sweep.
// Usage: npm run inspect -- las-vegas hong-kong city/lv1
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const queries = process.argv.slice(2);
if (!queries.length || queries.includes('--help')) {
  console.log('Usage: npm run inspect -- <model...>\nExample: npm run inspect -- las-vegas hong-kong city/lv1');
  process.exit(0);
}

// Resolve extensionless TypeScript imports (`./data` -> `./data.ts`) so Node runs `src/` modules directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !path.extname(specifier) && context.parentURL) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
      for (const suffix of ['.ts', '.tsx', '/index.ts']) {
        if (fs.existsSync(base + suffix)) return nextResolve(pathToFileURL(base + suffix).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (ent.isFile() && /\.(ts|tsx)$/.test(ent.name)) out.push(full);
  }
  return out;
}

const { TILES } = await import('../src/shared/data.ts');
const { bake, drawProps, freeBaked, PK } = await import('../src/client/render/builder.ts');
const { LOT, PAD } = await import('../src/client/render/layout.ts');
const defs = {}, files = {};
for (const dir of ['special', 'invest', 'public']) {
  for (const f of walk(path.join(root, 'src/client/render/models', dir))) {
    const { default: def } = await import(pathToFileURL(f).href);
    defs[def.key] = def; files[def.key] = path.relative(root, f);
  }
}
const defOf = (t) => defs[t.name] ?? defs[t.kind];

// Bounds use the plot footprint relative to the props origin; a mast or funnel may poke out on purpose.
const BX = [PAD.x - LOT.x - PAD.w / 2, PAD.x - LOT.x + PAD.w / 2], BZ = [PAD.z - LOT.z - PAD.d / 2, PAD.z - LOT.z + PAD.d / 2];

const SEMANTIC_RE = /(_neon|_emissive|_night|_owner_light|_tint_owner|_tint_roof|_tint_wall|_tint_player(?:_dark|_light)?|_tint_accent|_trans)\b/gi;

function parseGlbChunks(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a valid GLB file (bad magic)');
  let offset = 12, json = null, bin = null;
  while (offset < buf.length) {
    const len = buf.readUInt32LE(offset), type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = data;
    offset += 8 + len;
  }
  return { json, bin };
}

function buildGeometryOnlyGlb(json, bin) {
  const clean = structuredClone(json);
  delete clean.images;
  delete clean.textures;
  delete clean.samplers;
  for (const m of clean.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture;
    delete m.occlusionTexture;
    delete m.emissiveTexture;
  }
  let jsonBytes = Buffer.from(JSON.stringify(clean), 'utf8');
  const pad = (4 - (jsonBytes.length % 4)) % 4;
  if (pad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)]);
  const binPad = bin ? (4 - (bin.length % 4)) % 4 : 0;
  const binLen = bin ? bin.length + binPad : 0;
  const total = 12 + 8 + jsonBytes.length + (bin ? 8 + binLen : 0);
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  if (bin) {
    const o = 20 + jsonBytes.length;
    out.writeUInt32LE(binLen, o);
    out.writeUInt32LE(0x004e4942, o + 4);
    bin.copy(out, o + 8);
  }
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

function isSolidPng(slice, w, h) {
  try {
    const colorType = slice[25];
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
    const idats = [];
    for (let p = 8; p < slice.length;) {
      const len = slice.readUInt32BE(p), type = slice.toString('ascii', p + 4, p + 8);
      if (type === 'IDAT') idats.push(slice.subarray(p + 8, p + 8 + len));
      p += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idats));
    const stride = w * bpp;
    if (raw.length !== h * (stride + 1)) return false;
    const px = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)];
      for (let x = 0; x < stride; x++) {
        const v = raw[y * (stride + 1) + 1 + x];
        const a = x >= bpp ? px[y * stride + x - bpp] : 0;
        const b = y > 0 ? px[(y - 1) * stride + x] : 0;
        const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
        let o = v;
        if (f === 1) o = (v + a) & 255;
        else if (f === 2) o = (v + b) & 255;
        else if (f === 3) o = (v + ((a + b) >> 1)) & 255;
        else if (f === 4) {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          o = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        }
        px[y * stride + x] = o;
      }
    }
    for (let i = bpp; i < px.length; i += bpp) {
      for (let k = 0; k < bpp; k++) if (px[i + k] !== px[k]) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function readAccessor(json, bin, idx) {
  const acc = json.accessors[idx], bv = json.bufferViews[acc.bufferView];
  const offset = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const comp = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : 1;
  const len = acc.count * comp;
  if (acc.componentType === 5126) return new Float32Array(bin.buffer, bin.byteOffset + offset, len);
  if (acc.componentType === 5123) return new Uint16Array(bin.buffer, bin.byteOffset + offset, len);
  if (acc.componentType === 5125) return new Uint32Array(bin.buffer, bin.byteOffset + offset, len);
  return null;
}

function measureGlbTexelDensity(json, bin, imageMeta) {
  const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;
  const npot = imageMeta.filter((m) => m.w > 0 && (!isPow2(m.w) || !isPow2(m.h))).map((m) => `${m.name}(${m.w}x${m.h})`);
  const samples = [];
  let stretched = 0, triangles = 0;
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined || /^(ref|fx)_/.test(node.name || '')) continue;
    const mesh = json.meshes[node.mesh];
    for (const prim of mesh.primitives ?? []) {
      if (prim.attributes?.POSITION === undefined || prim.attributes?.TEXCOORD_0 === undefined || prim.material === undefined) continue;
      const mat = json.materials?.[prim.material];
      const texIdx = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
      if (texIdx === undefined) continue;
      const imgIdx = json.textures?.[texIdx]?.source;
      const meta = imageMeta[imgIdx];
      if (!meta || meta.solid || !meta.w || !meta.h) continue;
      const pos = readAccessor(json, bin, prim.attributes.POSITION);
      const uv = readAccessor(json, bin, prim.attributes.TEXCOORD_0);
      const ind = prim.indices !== undefined ? readAccessor(json, bin, prim.indices) : null;
      if (!pos || !uv) continue;
      const count = ind ? ind.length : pos.length / 3;
      for (let t = 0; t + 2 < count; t += 3) {
        const i0 = ind ? ind[t] : t, i1 = ind ? ind[t + 1] : t + 1, i2 = ind ? ind[t + 2] : t + 2;
        const ax = pos[i1 * 3] - pos[i0 * 3], ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1], az = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
        const bx = pos[i2 * 3] - pos[i0 * 3], by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1], bz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
        const w1 = Math.hypot(ax, ay, az), w2 = Math.hypot(bx, by, bz);
        const du1 = (uv[i1 * 2] - uv[i0 * 2]) * meta.w, dv1 = (uv[i1 * 2 + 1] - uv[i0 * 2 + 1]) * meta.h;
        const du2 = (uv[i2 * 2] - uv[i0 * 2]) * meta.w, dv2 = (uv[i2 * 2 + 1] - uv[i0 * 2 + 1]) * meta.h;
        const p1 = Math.hypot(du1, dv1), p2 = Math.hypot(du2, dv2);
        if (w1 < 1e-4 || w2 < 1e-4 || (p1 < 1.5 && p2 < 1.5)) continue;
        // Compare world-space triangle area vs texel-space area and edge ratios
        const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        const worldArea = 0.5 * Math.hypot(cx, cy, cz);
        const texArea = 0.5 * Math.abs(du1 * dv2 - dv1 * du2);
        if (worldArea < 1e-6 || texArea < 0.25) continue;
        triangles++;
        const td = Math.sqrt(texArea / worldArea);
        samples.push(td);
        const r1 = p1 / w1, r2 = p2 / w2;
        if (Math.max(r1, r2) / Math.max(1e-4, Math.min(r1, r2)) > 1.35) stretched++;
      }
    }
  }
  samples.sort((a, b) => a - b);
  const pick = (p) => samples.length ? samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] : null;
  return {
    td: samples.length ? { min: pick(0), med: pick(0.5), p95: pick(0.95), max: pick(1), stretched, triangles } : null,
    npot,
  };
}

async function loadGlbFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const { json, bin } = parseGlbChunks(buf);
  const imageMeta = (json.images ?? []).map((img, i) => {
    let w = 0, h = 0, solid = false;
    if (img.bufferView !== undefined && bin) {
      const bv = json.bufferViews[img.bufferView];
      const slice = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
      if (slice.length >= 24 && slice[0] === 0x89 && slice[1] === 0x50) {
        w = slice.readUInt32BE(16);
        h = slice.readUInt32BE(20);
        solid = isSolidPng(slice, w, h);
      }
    }
    return { name: img.name || `img_${i}`, w, h, solid };
  });
  const textures = imageMeta.map((m) => `${m.name}(${m.w}x${m.h})`);
  const texelStats = measureGlbTexelDensity(json, bin, imageMeta);
  const refNodes = (json.nodes ?? []).map((n) => n.name).filter((n) => n && n.startsWith('ref_'));
  const materials = (json.materials ?? []).map((m) => {
    const name = m.name || '(unnamed)';
    const tags = [...new Set((name.match(SEMANTIC_RE) ?? []).map((s) => s.toLowerCase()))];
    return tags.length ? `${name} [${tags.join(', ')}]` : name;
  });

  const loader = new GLTFLoader();
  const gltf = await new Promise((resolve, reject) => loader.parse(buildGeometryOnlyGlb(json, bin), '', resolve, reject));
  const animated = new Set();
  for (const clip of gltf.animations ?? []) {
    for (const track of clip.tracks) animated.add(track.name.split('.')[0]);
  }
  const base = new THREE.Group(), levels = [];
  const cleanNode = (node, top) => {
    const n = node.name || '';
    if (n.startsWith('ref_') || n.startsWith('fx_')) return false;
    for (const c of [...node.children]) if (!cleanNode(c, false)) c.removeFromParent();
    if (!top) {
      if (n.startsWith('keep_')) node.name = n.slice(5);
      else if (!n.startsWith('anim_') && !animated.has(n)) node.name = '';
    }
    return true;
  };
  for (const child of [...gltf.scene.children]) {
    const n = child.name || '';
    if (!cleanNode(child, true)) { child.removeFromParent(); continue; }
    const m = /^lv([1-9]\d*)$/i.exec(n);
    if (m) {
      child.name = '';
      const idx = Number(m[1]) - 1;
      (levels[idx] ??= new THREE.Group()).add(child);
    } else {
      if (n.startsWith('keep_')) child.name = n.slice(5);
      else if (!n.startsWith('anim_') && !animated.has(n)) child.name = '';
      base.add(child);
    }
  }
  return { sizeKB: (buf.length / 1024).toFixed(1), base, levels, clips: gltf.animations?.length ?? 0, textures, texelStats, refNodes, materials };
}

const buildModel = (def, lv) => {
  const g = new THREE.Group();
  drawProps(g, def.props ?? [], def.scale ?? PK);
  const named = new Set();
  g.traverse((o) => o.name && named.add(o.name));
  bake(g);
  named.forEach((n) => g.getObjectByName(n) instanceof THREE.Group && bake(g.getObjectByName(n))); // the board bakes kept subtrees on their own (the missile)
  if (lv) { const h = new THREE.Group(); drawProps(h, def.levels.slice(0, lv).flat(), def.scale ?? PK); bake(h); g.add(h); }
  return g;
};
const measure = (g) => {
  let meshes = 0, tris = 0, movers = 0;
  g.traverse((o) => {
    if (o.userData.tick) movers++;
    if (!o.isMesh) return;
    meshes++;
    tris += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
  });
  return { meshes, tris, movers, box: new THREE.Box3().setFromObject(g) };
};
const margins = (box) => [box.min.x - BX[0], BX[1] - box.max.x, box.min.z - BZ[0], BZ[1] - box.max.z]; // left, right, back, front clearance (negative = poking out)
const fmtBox = (b) => `x[${b.min.x.toFixed(2)}, ${b.max.x.toFixed(2)}] y[${b.min.y.toFixed(2)}, ${b.max.y.toFixed(2)}] z[${b.min.z.toFixed(2)}, ${b.max.z.toFixed(2)}]`;
const slug = (s) => String(s).toLowerCase().replace(/[\s\-_.'’]+/g, '');
const fail = (msg) => { console.error(msg); process.exit(1); };

async function reportGlb(label, filePath) {
  const asset = await loadGlbFile(filePath);
  console.log(`\n${label} (${path.relative(root, filePath)}, ${asset.sizeKB} KB) — ${asset.levels.length} upgrade level(s), ${asset.clips} clip(s)`);
  console.log(`  textures: ${asset.textures.join(', ') || 'none'}`);
  if (asset.texelStats.td) {
    const { min, med, p95, max, stretched, triangles } = asset.texelStats.td;
    console.log(`  texel density: med ${med.toFixed(1)} px/u (min ${min.toFixed(1)}, p95 ${p95.toFixed(1)}, max ${max.toFixed(1)}) — stretched ${stretched}/${triangles} patterned tris`);
  }
  if (asset.texelStats.npot.length) console.log(`  npot textures: ${asset.texelStats.npot.join(', ')}`);
  console.log(`  materials: ${asset.materials.join(', ') || 'none'}`);
  if (asset.refNodes.length) console.log(`  hygiene: ${asset.refNodes.length} ref_* node(s) stripped at runtime (${asset.refNodes.join(', ')})`);
  for (let lv = 0; lv <= asset.levels.length; lv++) {
    const g = asset.base.clone(true);
    if (asset.clips) g.userData.tick = () => {};
    bake(g);
    for (let k = 0; k < lv; k++) {
      if (asset.levels[k]) { const h = asset.levels[k].clone(true); bake(h); g.add(h); }
    }
    const s = measure(g), [lx, rx, bz, fz] = margins(s.box);
    console.log(`  Lv ${lv}  ${s.meshes} meshes  ${Math.round(s.tris)} tris  ${s.movers} mover(s)`);
    console.log(`       box ${fmtBox(s.box)}`);
    console.log(`       margins vs plot x${JSON.stringify(BX)} z${JSON.stringify(BZ)}: left ${lx.toFixed(2)} right ${rx.toFixed(2)} back ${bz.toFixed(2)} front ${fz.toFixed(2)}${margins(s.box).some((m) => m < -0.03) ? ' — overhangs the plot' : ' — inside the plot'}`);
    if (lv && asset.levels[lv - 1]) {
      const h = asset.levels[lv - 1].clone(true); bake(h);
      console.log(`       +lv${lv} alone  box ${fmtBox(new THREE.Box3().setFromObject(h))}`);
      freeBaked(h);
    }
    freeBaked(g);
  }
}

for (const q of queries) {
  // Direct GLB path or public/models/<q>.glb shorthand (e.g. `city/lv1` or `public/casino`)
  const directGlb = [path.resolve(root, q), path.join(root, 'public/models', q.endsWith('.glb') ? q : `${q}.glb`)].find((p) => fs.existsSync(p) && p.endsWith('.glb'));
  if (directGlb) {
    await reportGlb(q, directGlb);
    continue;
  }

  const s = slug(q);
  const direct = Object.keys(defs).filter((k) => slug(k) === s || slug(path.basename(files[k], '.ts')) === s);
  let key = direct[0];
  if (direct.length > 1) fail(`"${q}" matches several models: ${direct.map((k) => files[k]).join(', ')}`);
  if (!key) { // a tile name or kind can resolve to a shared model
    const tiles = TILES.filter((t) => slug(t.name) === s || slug(t.kind) === s);
    const keys = [...new Set(tiles.map((t) => defOf(t)?.key).filter(Boolean))];
    if (keys.length === 1) key = keys[0];
    else if (keys.length > 1) fail(`"${q}" matches tiles of several models: ${keys.join(', ')}`);
    else fail(tiles.length ? `"${q}" is an ordinary city: query e.g. city/lv1 for GLB city models` : `no model, file, tile name or kind matching "${q}"`);
  }
  const def = defs[key];
  if (def.glb) {
    const glbPath = path.join(root, 'public', def.glb.replace(/^\//, ''));
    if (fs.existsSync(glbPath)) {
      await reportGlb(`${files[key]} — key "${key}"`, glbPath);
      continue;
    }
  }
  console.log(`\n${files[key]} — key "${key}", scale ${def.scale ?? PK}${def.levels ? `, ${def.levels.length} upgrade level(s)` : ''}${def.owner ? ', owner()' : ''}${def.lamps?.length ? `, ${def.lamps.length} lamp(s)` : ''}`);
  for (let lv = 0; lv <= (def.levels?.length ?? 0); lv++) {
    const g = buildModel(def, lv), s = measure(g);
    const [lx, rx, bz, fz] = margins(s.box);
    console.log(`  Lv ${lv}  ${s.meshes} meshes  ${Math.round(s.tris)} tris  ${s.movers} mover(s)`);
    console.log(`       box ${fmtBox(s.box)}`);
    console.log(`       margins vs plot x${JSON.stringify(BX)} z${JSON.stringify(BZ)}: left ${lx.toFixed(2)} right ${rx.toFixed(2)} back ${bz.toFixed(2)} front ${fz.toFixed(2)}${margins(s.box).some((m) => m < -0.03) ? ' — overhangs the plot' : ' — inside the plot'}`);
    if (lv) {
      const h = new THREE.Group(); drawProps(h, def.levels[lv - 1], def.scale ?? PK); bake(h);
      console.log(`       +levels[${lv - 1}] alone  box ${fmtBox(new THREE.Box3().setFromObject(h))}`);
      freeBaked(h);
    }
    freeBaked(g);
  }
}
