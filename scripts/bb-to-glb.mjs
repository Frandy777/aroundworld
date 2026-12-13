#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import {
  MATERIALS,
  TEXEL_DENSITY,
  TEXEL_DENSITY_BOUNDS,
  isMaterialId,
  parseAwMaterialMeta,
} from '../src/shared/materials.ts';

const sourceRoot = fileURLToPath(new URL('../assets/models-src/', import.meta.url));
const outputRoot = fileURLToPath(new URL('../public/models/', import.meta.url));
const sharedTextureRoot = fileURLToPath(new URL('../public/textures/shared/', import.meta.url));
const unitsPerWorld = TEXEL_DENSITY;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const zero = [0, 0, 0];
const one = [1, 1, 1];

// Blockbench's cube UV corners run top-left, top-right, bottom-left, bottom-right.
const cubeFaces = {
  east: [7, 3, 5, 1],
  west: [2, 6, 0, 4],
  up: [2, 3, 6, 7],
  down: [4, 5, 0, 1],
  south: [6, 7, 4, 5],
  north: [3, 2, 1, 0],
};
const channelPaths = { position: 'translation', rotation: 'rotation', scale: 'scale' };

function vector(values, size, label) {
  if (!Array.isArray(values) || values.length !== size || !values.every(Number.isFinite)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(values)}`);
  }
  return values;
}

const add = (a, b) => a.map((value, i) => value + b[i]);
const subtract = (a, b) => a.map((value, i) => value - b[i]);
const world = (v) => v.map((value) => value / unitsPerWorld);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const srgbByteToLinear = (byte) => {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

function quaternion(degrees) {
  const angles = degrees.map((angle) => angle * Math.PI / 360);
  const [x, y, z] = angles.map(Math.sin);
  const [a, b, c] = angles.map(Math.cos);
  return [x * b * c + a * y * z, a * y * c - x * b * z, a * b * z + x * y * c, a * b * c - x * y * z];
}

function rotate(point, rotation) {
  const axis = rotation.slice(0, 3);
  const twice = cross(axis, point).map((value) => 2 * value);
  return add(add(point, twice.map((value) => rotation[3] * value)), cross(axis, twice));
}

function boxUV(element, size) {
  const [x, y, z] = size.map((value) => Math.abs(value));
  const [u, v] = element.uv_offset ?? [0, 0];
  const layout = {
    east: [0, z, z, y], west: [z + x, z, z, y],
    up: [z + x, z, -x, -z], down: [z + x * 2, 0, -x, z],
    south: [z * 2 + x, z, x, y], north: [z, z, x, y],
  };
  if (element.mirror_uv) [layout.east, layout.west] = [layout.west, layout.east];
  return Object.fromEntries(Object.entries(layout).map(([face, [left, top, width, height]]) => {
    const u1 = left + u;
    const u2 = u1 + width;
    return [face, [element.mirror_uv ? u2 : u1, top + v, element.mirror_uv ? u1 : u2, top + v + height]];
  }));
}

function* cubePolygons(element, defaultBoxUV) {
  const from = vector(element.from, 3, 'cube from');
  const to = vector(element.to, 3, 'cube to');
  const size = subtract(to, from);
  const stretch = vector(element.stretch ?? one, 3, 'cube stretch');
  const inflate = element.inflate ?? 0;
  if (!Number.isFinite(inflate)) throw new Error('Invalid cube inflation');
  const center = add(from, to).map((value) => value / 2);
  const radius = size.map((value, i) => (value / 2 + inflate) * stretch[i]);
  const low = subtract(center, radius);
  const high = add(center, radius);
  const corners = Array.from({ length: 8 }, (_, mask) => low.map((value, axis) => mask & (1 << axis) ? high[axis] : value));
  const layout = (element.box_uv ?? defaultBoxUV) ? boxUV(element, size) : undefined;
  for (const [direction, cornersInUVOrder] of Object.entries(cubeFaces)) {
    const face = element.faces?.[direction];
    if (!face || face.texture === null) continue;
    const [u1, v1, u2, v2] = vector(layout?.[direction] ?? face.uv ?? [0, 0, 0, 0], 4, 'cube face UV');
    const uv = [[u1, v1], [u2, v1], [u1, v2], [u2, v2]];
    const turns = (face.rotation ?? 0) / 90;
    if (!Number.isInteger(turns)) throw new Error('Cube UV rotation must be in 90° increments');
    for (let i = 0; i < (turns % 4 + 4) % 4; i++) uv.splice(0, 4, uv[2], uv[0], uv[3], uv[1]);
    // The four corners share UV order with Blockbench, but geometry needs an outward winding.
    const order = [0, 2, 3, 1];
    yield { face, points: order.map((i) => corners[cornersInUVOrder[i]]), uv: order.map((i) => uv[i]) };
  }
}

function* meshPolygons(element) {
  for (const face of Object.values(element.faces ?? {})) {
    if (face.texture === null || face.vertices.length < 3) continue;
    if (face.vertices.length > 4) throw new Error('Blockbench mesh faces must be triangles or quads');
    let points = face.vertices.map((key) => vector(element.vertices[key], 3, 'mesh vertex'));
    let uv = face.vertices.map((key) => vector(face.uv?.[key] ?? [0, 0], 2, 'mesh face UV'));
    if (points.length === 4) {
      // Blockbench can save a quad with a folded vertex order after a mesh edit.
      const [a, b, c, d] = points;
      const oppositeSides = (p, q, r, s) => {
        const edge = subtract(q, p);
        return dot(cross(edge, subtract(r, p)), cross(edge, subtract(s, p))) < 0;
      };
      const order = oppositeSides(b, c, a, d) ? [2, 0, 1, 3] : oppositeSides(a, b, c, d) ? [0, 2, 1, 3] : undefined;
      if (order) {
        points = order.map((i) => points[i]);
        uv = order.map((i) => uv[i]);
      }
    }
    yield { face, points, uv };
  }
}

function chunk(type, data, fill = 0) {
  const size = Math.ceil(data.length / 4) * 4;
  const bytes = Buffer.alloc(8 + size, fill);
  bytes.writeUInt32LE(size);
  bytes.write(type, 4, 'ascii');
  data.copy(bytes, 8);
  return bytes;
}

function packGLB(gltf, binary) {
  const json = chunk('JSON', Buffer.from(JSON.stringify(gltf)), 0x20);
  const bin = binary.length ? chunk('BIN\0', binary) : Buffer.alloc(0);
  const header = Buffer.alloc(12);
  header.write('glTF', 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length + json.length + bin.length, 8);
  return Buffer.concat([header, json, bin]);
}

function validateGLB(glb) {
  if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2 || glb.readUInt32LE(8) !== glb.length) {
    throw new Error('Invalid GLB header');
  }
  let cursor = 12;
  const readChunk = (type) => {
    const length = glb.readUInt32LE(cursor);
    const start = cursor + 8;
    cursor = start + length;
    if (length % 4 || cursor > glb.length || glb.toString('ascii', start - 4, start) !== type) {
      throw new Error(`Invalid GLB ${type} chunk`);
    }
    return glb.subarray(start, cursor);
  };
  const json = JSON.parse(readChunk('JSON').toString('utf8'));
  if (json.asset.version !== '2.0') throw new Error('Invalid glTF asset version');
  if (json.buffers) {
    const binary = readChunk('BIN\0');
    if (binary.length < json.buffers[0].byteLength || binary.length - json.buffers[0].byteLength > 3) {
      throw new Error('Invalid GLB binary buffer length');
    }
  }
  if (cursor !== glb.length) throw new Error('Unexpected GLB data after the last chunk');
}

function decodePngBuffer(source, label) {
  const data = source?.match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i)?.[1];
  const png = data ? Buffer.from(data, 'base64') : Buffer.alloc(0);
  if (png.length < 33 || !png.subarray(0, 8).equals(pngSignature) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`Texture "${label}" needs an embedded PNG source`);
  }
  return png;
}

function inspectPng(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const colorType = png[25];
  let solid = false;
  let rgba = [255, 255, 255, 255];
  let alphaKind = 'opaque';
  try {
    const idats = [];
    for (let p = 8; p < png.length;) {
      const len = png.readUInt32BE(p);
      const type = png.toString('ascii', p + 4, p + 8);
      if (type === 'IDAT') idats.push(png.subarray(p + 8, p + 8 + len));
      p += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idats));
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
    const stride = width * bpp;
    if (raw.length === height * (stride + 1)) {
      const px = Buffer.alloc(height * stride);
      for (let y = 0; y < height; y++) {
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
      solid = true;
      let hasZeroAlpha = false;
      let hasPartialAlpha = false;
      for (let i = 0; i < px.length; i += bpp) {
        if (i > 0 && solid) {
          for (let k = 0; k < bpp; k++) if (px[i + k] !== px[k]) { solid = false; break; }
        }
        const alpha = bpp === 4 ? px[i + 3] : bpp === 2 ? px[i + 1] : 255;
        if (alpha === 0) hasZeroAlpha = true;
        else if (alpha < 255) hasPartialAlpha = true;
      }
      if (hasPartialAlpha) alphaKind = 'blend';
      else if (hasZeroAlpha) alphaKind = 'mask';
      if (bpp === 4) rgba = [px[0], px[1], px[2], px[3]];
      else if (bpp === 3) rgba = [px[0], px[1], px[2], 255];
      else if (bpp === 2) rgba = [px[0], px[0], px[0], px[1]];
      else rgba = [px[0], px[0], px[0], 255];
    }
  } catch { /* non-fatal: treat as opaque patterned */ }
  return { width, height, solid, rgba, alphaKind };
}

function normalizeLayerSpec(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    if (!isMaterialId(raw)) throw new Error(`Unknown material ID "${raw}"`);
    return { id: raw };
  }
  if (typeof raw === 'object') return raw;
  throw new Error(`Invalid aw_material spec: ${JSON.stringify(raw)}`);
}

function mergeMaterialSpecs(...layers) {
  const merged = {};
  for (const raw of layers) {
    const layer = normalizeLayerSpec(raw);
    if (!layer) continue;
    if (layer.id !== undefined) merged.id = layer.id;
    if (layer.tint !== undefined) merged.tint = layer.tint ? { ...layer.tint } : undefined;
    if (layer.emission !== undefined) {
      merged.emission = layer.emission ? { ...(merged.emission ?? {}), ...layer.emission } : undefined;
    }
    if (layer.alpha !== undefined) merged.alpha = layer.alpha;
    if (layer.flat !== undefined) merged.flat = layer.flat;
    if (layer.backlit !== undefined) merged.backlit = layer.backlit;
    if (layer.shared_texture !== undefined) merged.sharedTexture = layer.shared_texture;
    if (layer.sharedTexture !== undefined) merged.sharedTexture = layer.sharedTexture;
    if (layer.emissive_texture !== undefined) merged.emissiveTexture = layer.emissive_texture;
  }
  return merged;
}

function compile(model, modelName, targetGlbPath, sharedOutputs) {
  const gltf = { asset: { version: '2.0', generator: 'AroundWorld Blockbench compiler v2' }, scene: 0, scenes: [{ name: modelName }] };
  const chunks = [];
  let byteLength = 0;
  let vertexCount = 0;
  let triangleCount = 0;
  let solidFoldedCount = 0;
  const materialIdCounts = new Map();
  const sharedKeysUsed = new Set();

  function append(collection, value) {
    const entries = gltf[collection] ??= [];
    return entries.push(value) - 1;
  }

  function bufferView(bytes, target) {
    const padding = (4 - byteLength % 4) % 4;
    if (padding) chunks.push(Buffer.alloc(padding));
    const view = { buffer: 0, byteOffset: byteLength + padding, byteLength: bytes.length };
    if (target) view.target = target;
    chunks.push(bytes);
    byteLength += padding + bytes.length;
    return append('bufferViews', view);
  }

  function accessor(values, size, componentType, target, bounds = false) {
    const width = componentType === 5123 ? 2 : 4;
    const bytes = Buffer.alloc(values.length * width);
    const min = Array(size).fill(Infinity);
    const max = Array(size).fill(-Infinity);
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (componentType === 5126) {
        const float = Math.fround(value);
        if (!Number.isFinite(float)) throw new Error('Non-finite float in accessor');
        bytes.writeFloatLE(float, i * width);
        if (bounds) {
          const axis = i % size;
          min[axis] = Math.min(min[axis], float);
          max[axis] = Math.max(max[axis], float);
        }
      } else if (width === 2) {
        bytes.writeUInt16LE(value, i * width);
      } else {
        bytes.writeUInt32LE(value, i * width);
      }
    }
    return append('accessors', {
      bufferView: bufferView(bytes, target), componentType, count: values.length / size,
      type: size === 1 ? 'SCALAR' : `VEC${size}`,
      ...(bounds && { min, max }),
    });
  }

  const textures = (model.textures ?? []).map((texture, index) => ({
    ...texture,
    name: (texture.name || `texture_${index}`).replace(/\.png$/i, ''),
  }));
  const textureIndices = new Map();
  const materials = new Map();
  const gltfTextureCache = new Map();
  const samplerCache = new Map();
  const pngCache = new Map();

  const normalizeUV = ([u, v], texture) => {
    const width = texture?.uv_width ?? model.resolution?.width ?? unitsPerWorld;
    const height = texture?.uv_height ?? model.resolution?.height ?? unitsPerWorld;
    if (!(width > 0 && height > 0)) throw new Error('Invalid UV resolution');
    return [u / width, v / height];
  };

  textures.forEach((texture, index) => {
    textureIndices.set(index, index);
    if (texture.uuid) textureIndices.set(texture.uuid, index);
    textureIndices.set(texture.name, index);
    if (texture.id !== undefined) textureIndices.set(`#${texture.id}`, index);
  });

  function getPng(index) {
    if (pngCache.has(index)) return pngCache.get(index);
    const texture = textures[index];
    if (!texture) return null;
    const png = decodePngBuffer(texture.source, texture.name);
    const meta = inspectPng(png);
    const entry = { png, meta };
    pngCache.set(index, entry);
    return entry;
  }

  function samplerFor(wrapMode) {
    const repeat = wrapMode === 'repeat';
    const key = repeat ? 'repeat' : 'clamp';
    if (samplerCache.has(key)) return samplerCache.get(key);
    const wrap = repeat ? 10497 : 33071;
    // Align glTF sampler with runtime pixel-art filtering (NEAREST mag, LINEAR_MIPMAP_LINEAR min).
    const idx = append('samplers', { magFilter: 9728, minFilter: 9987, wrapS: wrap, wrapT: wrap });
    samplerCache.set(key, idx);
    return idx;
  }

  function gltfTextureFor(index, sharedKey) {
    const cacheKey = sharedKey ? `shared:${sharedKey}` : `local:${index}`;
    if (gltfTextureCache.has(cacheKey)) return gltfTextureCache.get(cacheKey);
    const texture = textures[index];
    const { png } = getPng(index);
    const sampler = samplerFor(texture.wrap_mode);
    let source;
    if (sharedKey) {
      const targetShared = join(sharedTextureRoot, `${sharedKey}.png`);
      const existing = sharedOutputs.get(sharedKey);
      if (existing && !existing.equals(png)) {
        throw new Error(`Shared texture "${sharedKey}" has conflicting PNG contents in "${modelName}"`);
      }
      sharedOutputs.set(sharedKey, png);
      sharedKeysUsed.add(sharedKey);
      const relUri = posix.normalize(relative(dirname(targetGlbPath), targetShared).split('\\').join('/'));
      source = append('images', { name: sharedKey, mimeType: 'image/png', uri: relUri });
    } else {
      source = append('images', { name: texture.name, mimeType: 'image/png', bufferView: bufferView(png) });
    }
    const value = append('textures', { name: sharedKey ?? texture.name, source, sampler });
    gltfTextureCache.set(cacheKey, value);
    return value;
  }

  function resolveEmissiveIndex(albedoIndex, spec) {
    if (spec.emissiveTexture !== undefined && spec.emissiveTexture !== null) {
      const hit = textureIndices.get(spec.emissiveTexture);
      if (hit === undefined) {
        throw new Error(`Unknown emissive_texture "${spec.emissiveTexture}" in "${modelName}"`);
      }
      return hit;
    }
    if (spec.emission?.mode === 'always') return albedoIndex;
    return -1;
  }

  function materialFor(textureIndex, resolvedSpec, elementLabel) {
    const texture = textureIndex !== undefined ? textures[textureIndex] : undefined;
    const baseName = texture?.name ?? 'untextured';
    const meta = parseAwMaterialMeta(resolvedSpec, `${modelName}:${baseName}:${elementLabel}`);
    const spec = MATERIALS[meta.id];
    const emIndex = resolveEmissiveIndex(textureIndex, resolvedSpec);
    const texInfo = textureIndex !== undefined ? getPng(textureIndex) : null;
    const emInfo = emIndex >= 0 ? getPng(emIndex) : null;

    // Solid single-color textures fold into pure glTF baseColorFactor/emissiveFactor (zero PNG overhead).
    const useBaseTexture = !!(texture && (!texInfo.meta.solid || meta.sharedTexture));
    const useEmissiveTexture = !!(emIndex >= 0 && (!emInfo.meta.solid || (emIndex === textureIndex && meta.sharedTexture)));

    const solidAlphaMode = !useBaseTexture && texInfo && texInfo.meta.rgba[3] < 255 ? 'blend' : 'opaque';
    const alphaMode = resolvedSpec.alpha ?? solidAlphaMode;
    const key = JSON.stringify([textureIndex ?? -1, emIndex, meta, alphaMode, useBaseTexture, useEmissiveTexture]);
    if (materials.has(key)) return materials.get(key);

    const pbrMetallicRoughness = {
      metallicFactor: spec.metallic,
      roughnessFactor: spec.roughness,
    };

    if (useBaseTexture) {
      pbrMetallicRoughness.baseColorTexture = { index: gltfTextureFor(textureIndex, meta.sharedTexture) };
    } else if (texInfo) {
      solidFoldedCount++;
      const [r, g, b, a] = texInfo.meta.rgba;
      if (r !== 255 || g !== 255 || b !== 255 || a !== 255) {
        pbrMetallicRoughness.baseColorFactor = [
          +srgbByteToLinear(r).toFixed(5),
          +srgbByteToLinear(g).toFixed(5),
          +srgbByteToLinear(b).toFixed(5),
          +(a / 255).toFixed(5),
        ];
      }
    }

    const matName = `${baseName}__${meta.id}`;
    const material = {
      name: matName,
      pbrMetallicRoughness,
      extras: { awMaterial: meta },
    };

    if (meta.emission || emIndex >= 0) {
      if (useEmissiveTexture) {
        material.emissiveTexture = { index: gltfTextureFor(emIndex, emIndex === textureIndex ? meta.sharedTexture : undefined) };
        material.emissiveFactor = [1, 1, 1];
      } else if (emInfo) {
        if (emIndex !== textureIndex) solidFoldedCount++;
        const [r, g, b] = emInfo.meta.rgba;
        material.emissiveFactor = [
          +srgbByteToLinear(r).toFixed(5),
          +srgbByteToLinear(g).toFixed(5),
          +srgbByteToLinear(b).toFixed(5),
        ];
      } else if (texInfo) {
        const [r, g, b] = texInfo.meta.rgba;
        material.emissiveFactor = [
          +srgbByteToLinear(r).toFixed(5),
          +srgbByteToLinear(g).toFixed(5),
          +srgbByteToLinear(b).toFixed(5),
        ];
      }

      const strength = meta.emission?.strength ?? (emIndex >= 0 ? textures[emIndex]?.emissive_strength : undefined);
      if (Number.isFinite(strength) && strength > 0 && strength !== 1) {
        material.extensions = { KHR_materials_emissive_strength: { emissiveStrength: strength } };
        gltf.extensionsUsed ??= [];
        if (!gltf.extensionsUsed.includes('KHR_materials_emissive_strength')) {
          gltf.extensionsUsed.push('KHR_materials_emissive_strength');
        }
      }
    }

    if (alphaMode === 'blend') {
      material.alphaMode = 'BLEND';
      material.doubleSided = true;
    } else if (alphaMode === 'mask') {
      material.alphaMode = 'MASK';
      material.alphaCutoff = 0.5;
      material.doubleSided = true;
    } else if (spec.doubleSided) {
      material.doubleSided = true;
    }

    const value = append('materials', material);
    materials.set(key, value);
    materialIdCounts.set(meta.id, (materialIdCounts.get(meta.id) ?? 0) + 1);
    return value;
  }

  const tdSamples = [];
  let stretchedFaces = 0;
  let patternedFaces = 0;
  const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;
  const npotTextures = new Set();

  function measureFaceTd(locations, uv, textureIndex) {
    if (textureIndex === undefined || locations.length < 3) return;
    const tex = textures[textureIndex];
    const info = getPng(textureIndex);
    if (!tex || !info) return;
    const { width, height, solid } = info.meta;
    if (!solid && (!isPow2(width) || !isPow2(height))) npotTextures.add(`${tex.name}(${width}x${height})`);
    if (solid) return;
    const uvw = tex.uv_width ?? model.resolution?.width ?? unitsPerWorld;
    const uvh = tex.uv_height ?? model.resolution?.height ?? unitsPerWorld;
    const px = uv.map(([u, v]) => [u * (width / uvw), v * (height / uvh)]);
    const w0 = Math.hypot(...subtract(locations[1], locations[0]));
    const w1 = Math.hypot(...subtract(locations[locations.length - 1], locations[0]));
    const p0 = Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]);
    const p1 = Math.hypot(px[px.length - 1][0] - px[0][0], px[px.length - 1][1] - px[0][1]);
    if (w0 < 1e-4 || w1 < 1e-4 || (p0 < 1.5 && p1 < 1.5)) return;
    const td0 = p0 / w0;
    const td1 = p1 / w1;
    patternedFaces++;
    tdSamples.push(td0, td1);
    const ratio = Math.max(td0, td1) / Math.max(1e-4, Math.min(td0, td1));
    if (ratio > TEXEL_DENSITY_BOUNDS.maxStretchRatio) stretchedFaces++;
  }

  function collect(batches, element, parentOrigin, elementOrigin, elementRotation, inheritedMaterial) {
    const mesh = element.type === 'mesh';
    if (!mesh && element.type !== 'cube' && !(element.from && element.to)) return;
    const position = subtract(elementOrigin, parentOrigin);
    const rotation = quaternion(elementRotation);
    const polygons = mesh ? meshPolygons(element) : cubePolygons(element, model.meta?.box_uv);
    for (const { face, points, uv } of polygons) {
      const locations = points.map((point) => world(add(position, rotate(mesh ? point : subtract(point, elementOrigin), rotation))));
      const perpendicular = cross(subtract(locations[1], locations[0]), subtract(locations[2], locations[0]));
      const length = Math.hypot(...perpendicular);
      if (length === 0) continue;
      const normal = perpendicular.map((value) => value / length);
      const textureIndex = textureIndices.get(face.texture);
      if (textureIndex === undefined && face.texture !== undefined && face.texture !== false) {
        throw new Error(`Unknown texture "${face.texture}" on "${element.name}"`);
      }
      if (!/^ref_/.test(element.name ?? '')) measureFaceTd(locations, uv, textureIndex);
      const texture = textureIndex !== undefined ? textures[textureIndex] : undefined;
      const resolvedSpec = mergeMaterialSpecs(
        texture?.aw_material,
        inheritedMaterial,
        element.aw_material,
        face.aw_material,
      );
      const material = materialFor(textureIndex, resolvedSpec, element.name ?? '(unnamed)');
      if (!batches.has(material)) batches.set(material, { positions: [], normals: [], uvs: [], indices: [] });
      const batch = batches.get(material);
      const start = batch.positions.length / 3;
      locations.forEach((location, i) => {
        batch.positions.push(...location);
        batch.normals.push(...normal);
        batch.uvs.push(...normalizeUV(uv[i], texture));
      });
      batch.indices.push(start, start + 1, start + 2);
      if (locations.length === 4) batch.indices.push(start, start + 2, start + 3);
    }
  }

  function attachMesh(node, batches) {
    if (!batches.size) return;
    const primitives = [];
    for (const [material, { positions, normals, uvs, indices }] of batches) {
      const vertices = positions.length / 3;
      const indexType = vertices <= 65535 ? 5123 : 5125;
      primitives.push({
        attributes: {
          POSITION: accessor(positions, 3, 5126, 34962, true),
          NORMAL: accessor(normals, 3, 5126, 34962),
          TEXCOORD_0: accessor(uvs, 2, 5126, 34962),
        },
        indices: accessor(indices, 1, indexType, 34963), material,
      });
      vertexCount += vertices;
      triangleCount += indices.length / 3;
    }
    node.mesh = append('meshes', { name: node.name, primitives });
  }

  const elements = new Map((model.elements ?? []).map((item) => [item.uuid, item]));
  const groups = new Map((model.groups ?? []).map((item) => [item.uuid, item]));
  const animated = new Set((model.animations ?? []).flatMap((clip) => Object.keys(clip.animators ?? {})));
  const nodeTargets = new Map();
  const visited = new Set();

  function createNode(item, parentOrigin, origin, rotation) {
    const name = item.name ?? modelName;
    const node = { name };
    const translation = world(subtract(origin, parentOrigin));
    if (translation.some(Boolean)) node.translation = translation;
    if (rotation.some(Boolean)) node.rotation = quaternion(rotation);
    const index = append('nodes', node);
    nodeTargets.set(item.uuid, { index, translation, rotation });
    return { node, index };
  }

  // Keep lights in their animated/level group even when the surrounding geometry is batched.
  function lightNode(light, origin) {
    const { position, end, color, radius, strength, direction, angle = 80, gate } = light;
    const start = vector(position, 3, 'light position');
    const halfSegment = end === undefined ? undefined : subtract(vector(end, 3, 'light end'), start).map((value) => value / 2);
    const ownerTint = color === 'owner';
    if (typeof color !== 'string' || (!ownerTint && !/^#[0-9a-f]{6}$/i.test(color)) || !Number.isFinite(radius) || radius <= 0 ||
        (halfSegment && (direction !== undefined || !Math.hypot(...halfSegment))) ||
        !Number.isFinite(angle) || angle <= 0 || angle > 90 || (light.angle !== undefined && !direction) ||
        !Number.isFinite(strength) || strength <= 0 || (gate !== undefined && gate !== 'owner')) {
      throw new Error(`Invalid aw_lights entry in "${modelName}": ${JSON.stringify(light)}`);
    }
    if (direction !== undefined && !Math.hypot(...vector(direction, 3, 'light direction'))) throw new Error('Empty light direction');
    const center = halfSegment ? add(start, halfSegment) : start;
    const rgb = ownerTint ? [0, 0, 0] : color.slice(1).match(/../g).map((c) => srgbByteToLinear(parseInt(c, 16)) * strength);
    return append('nodes', {
      name: 'keep_light', translation: world(subtract(center, origin)),
      extras: { awLight: {
        rgb, radius: radius / unitsPerWorld, halfSegment: halfSegment && world(halfSegment),
        direction, cutoff: direction && Math.cos(angle * Math.PI / 180),
        gate: ownerTint ? 'owner' : gate, ownerStrength: ownerTint ? strength : undefined,
      } },
    });
  }

  function walk(entries, parentOrigin, batches, inheritedMaterial) {
    const children = [];
    for (const entry of entries) {
      const uuid = typeof entry === 'string' ? entry : entry.uuid;
      if (visited.has(uuid)) throw new Error(`Repeated outliner entry "${uuid}"`);
      visited.add(uuid);
      const element = elements.get(uuid);
      const item = element ?? (typeof entry === 'string' ? groups.get(uuid) : { ...groups.get(uuid), ...entry });
      if (!item) throw new Error(`Missing outliner entry "${uuid}"`);
      if (item.export === false) continue;
      // Skip guide/reference elements from compilation (they never render in-game).
      if (/^ref_/.test(item.name ?? '')) continue;
      const origin = vector(item.origin ?? zero, 3, 'outliner origin');
      const rotation = vector(item.rotation ?? zero, 3, 'outliner rotation');
      if (element) {
        if (element.type && element.type !== 'cube' && element.type !== 'mesh') continue;
        if (batches && !animated.has(uuid) && !/^(keep|anim|fx)_/.test(item.name ?? '')) {
          collect(batches, element, parentOrigin, origin, rotation, inheritedMaterial);
        } else {
          const { node, index } = createNode(item, parentOrigin, origin, rotation);
          const geometry = new Map();
          collect(geometry, element, origin, origin, zero, inheritedMaterial);
          attachMesh(node, geometry);
          children.push(index);
        }
      } else {
        const nextMaterial = item.aw_material ? mergeMaterialSpecs(inheritedMaterial, item.aw_material) : inheritedMaterial;
        const { node, index } = createNode(item, parentOrigin, origin, rotation);
        const geometry = new Map();
        const nested = walk(item.children ?? [], origin, geometry, nextMaterial);
        for (const light of item.aw_lights ?? []) nested.push(lightNode(light, origin));
        attachMesh(node, geometry);
        if (nested.length) node.children = nested;
        children.push(index);
      }
    }
    return children;
  }

  const sceneNodes = walk(model.outliner ?? [...elements.keys()], zero, undefined, null);
  if (sceneNodes.length) gltf.scenes[0].nodes = sceneNodes;

  function animationValues(key, channel) {
    const axes = key.data_points?.[0];
    if (!axes) throw new Error('Animation keyframe needs a data point');
    const values = ['x', 'y', 'z'].map((axis) => {
      const value = axes[axis] ?? (channel === 'scale' ? 1 : 0);
      return (typeof value === 'number' || typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    });
    vector(values, 3, 'animation keyframe (numeric XYZ required)');
    // Blockbench 5 converted legacy Bedrock-sign animation axes to world axes.
    if (model.meta?.format_version && Number.parseInt(model.meta.format_version, 10) < 5) {
      if (channel === 'position' || channel === 'rotation') values[0] *= -1;
      if (channel === 'rotation') values[1] *= -1;
    }
    return values;
  }

  for (const clip of model.animations ?? []) {
    const animation = { name: clip.name, samplers: [], channels: [], extras: { loop: clip.loop === 'loop' } };
    for (const [uuid, animator] of Object.entries(clip.animators ?? {})) {
      const target = nodeTargets.get(uuid);
      if (!target) continue;
      for (const [channel, path] of Object.entries(channelPaths)) {
        const keyframes = (animator.keyframes ?? []).filter((key) => key.channel === channel).sort((a, b) => a.time - b.time);
        if (!keyframes.length) continue;
        const times = [];
        const values = [];
        let previous;
        for (const key of keyframes) {
          const time = Math.fround(key.time);
          if (!Number.isFinite(time) || time < 0 || time <= (times.at(-1) ?? -1)) {
            throw new Error(`Invalid ${channel} keyframe time in "${clip.name}"`);
          }
          const axes = animationValues(key, channel);
          if (channel === 'rotation') {
            if (previous) {
              const change = subtract(axes, previous);
              const steps = 1 + Math.floor(Math.max(...change.map(Math.abs)) / 180);
              const start = times.at(-1);
              for (let i = 1; i < steps; i++) {
                const between = Math.fround(start + (time - start) * i / steps);
                if (between <= times.at(-1) || between >= time) continue;
                times.push(between);
                values.push(...quaternion(add(target.rotation, add(previous, change.map((value) => value * i / steps)))));
              }
            }
            values.push(...quaternion(add(target.rotation, axes)));
            previous = axes;
          } else {
            values.push(...(channel === 'position' ? add(target.translation, world(axes)) : axes));
          }
          times.push(time);
        }
        const size = channel === 'rotation' ? 4 : 3;
        const duration = Math.fround(clip.length);
        if (Number.isFinite(duration) && duration > times.at(-1)) {
          times.push(duration);
          values.push(...values.slice(-size));
        }
        const sampler = animation.samplers.push({
          input: accessor(times, 1, 5126, undefined, true),
          output: accessor(values, size, 5126),
          interpolation: 'LINEAR',
        }) - 1;
        animation.channels.push({ sampler, target: { node: target.index, path } });
      }
    }
    if (animation.channels.length) append('animations', animation);
  }

  const binary = Buffer.concat(chunks, byteLength);
  if (byteLength) gltf.buffers = [{ byteLength }];
  const glb = packGLB(gltf, binary);
  validateGLB(glb);
  tdSamples.sort((a, b) => a - b);
  const pick = (p) => tdSamples.length ? tdSamples[Math.min(tdSamples.length - 1, Math.floor(tdSamples.length * p))] : null;
  const td = tdSamples.length ? { min: pick(0), med: pick(0.5), p95: pick(0.95), max: pick(1), stretchedFaces, patternedFaces } : null;
  return {
    glb,
    vertexCount,
    triangleCount,
    materialCount: gltf.materials?.length ?? 0,
    materialIds: [...materialIdCounts.keys()].sort(),
    solidFoldedCount,
    sharedCount: sharedKeysUsed.size,
    td,
    npotTextures: [...npotTextures],
  };
}

async function discover(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return discover(path);
    return entry.isFile() && entry.name.endsWith('.bbmodel') && !/^_template_/.test(entry.name) ? [path] : [];
  }));
  return paths.flat().sort();
}

async function explicitSource(path) {
  const absolute = resolve(path);
  const isInside = (file) => !/^\.\.(?:[/\\]|$)/.test(relative(sourceRoot, file));
  const source = await realpath(isInside(absolute) ? absolute : resolve(sourceRoot, path));
  if (!isInside(source)) throw new Error(`Source must be under ${sourceRoot}`);
  return source;
}

async function writeAtomic(target, data) {
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/bb-to-glb.mjs [path/to/model.bbmodel ...]');
    console.log('With no paths, compiles assets/models-src/**/*.bbmodel into public/models/, excluding _template_ files.');
    return;
  }
  const sources = args.length ? await Promise.all(args.map(explicitSource)) : await discover(sourceRoot);
  const sharedOutputs = new Map();
  for (const source of sources) {
    if (!source.endsWith('.bbmodel')) throw new Error(`Expected a .bbmodel path: ${source}`);
    const path = relative(sourceRoot, source);
    try {
      const model = JSON.parse(await readFile(source, 'utf8'));
      const target = join(outputRoot, path.replace(/\.bbmodel$/, '.glb'));
      const { glb, vertexCount, triangleCount, materialCount, materialIds, solidFoldedCount, sharedCount, td, npotTextures } = compile(
        model,
        model.name || basename(source, '.bbmodel'),
        target,
        sharedOutputs,
      );
      await writeAtomic(target, glb);
      const tdSummary = td ? ` | td med=${td.med.toFixed(1)} (${td.min.toFixed(1)}..${td.max.toFixed(1)}) stretched=${td.stretchedFaces}/${td.patternedFaces}` : '';
      const npotSummary = npotTextures.length ? ` | npot=${npotTextures.length}` : '';
      const optSummary = `${solidFoldedCount ? ` | folded=${solidFoldedCount}` : ''}${sharedCount ? ` | shared=${sharedCount}` : ''}`;
      console.log(`${relative(process.cwd(), target)}  ${vertexCount}v ${triangleCount}t ${materialCount}m [${materialIds.join(',')}] ${(glb.length / 1024).toFixed(1)} KiB${tdSummary}${npotSummary}${optSummary}`);
    } catch (error) {
      throw new Error(`${path}: ${error.message}`, { cause: error });
    }
  }
  for (const [key, png] of sharedOutputs) {
    const outPath = join(sharedTextureRoot, `${key}.png`);
    await writeAtomic(outPath, png);
    console.log(`shared texture: ${relative(process.cwd(), outPath)} (${(png.length / 1024).toFixed(1)} KiB)`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
