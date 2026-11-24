#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const sourceRoot = fileURLToPath(new URL('../assets/models-src/', import.meta.url));
const outputRoot = fileURLToPath(new URL('../public/models/', import.meta.url));
const unitsPerWorld = 16;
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

function compile(model, modelName) {
  const gltf = { asset: { version: '2.0', generator: 'AroundWorld Blockbench compiler' }, scene: 0, scenes: [{ name: modelName }] };
  const chunks = [];
  let byteLength = 0;
  let vertexCount = 0;
  let triangleCount = 0;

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
    ...texture, name: (texture.name || `texture_${index}`).replace(/\.png$/i, ''),
  }));
  const textureIndices = new Map();
  const materials = new Map();
  const pngTextures = new Map();
  const normalizeUV = ([u, v], texture) => {
    const width = texture?.uv_width ?? model.resolution?.width ?? 16;
    const height = texture?.uv_height ?? model.resolution?.height ?? 16;
    if (!(width > 0 && height > 0)) throw new Error('Invalid UV resolution');
    return [u / width, v / height];
  };

  textures.forEach((texture, index) => {
    textureIndices.set(index, index);
    if (texture.uuid) textureIndices.set(texture.uuid, index);
    textureIndices.set(texture.name, index);
    if (texture.id !== undefined) textureIndices.set(`#${texture.id}`, index);
  });

  function pngTexture(index) {
    if (pngTextures.has(index)) return pngTextures.get(index);
    const texture = textures[index];
    const data = texture.source?.match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i)?.[1];
    const png = data ? Buffer.from(data, 'base64') : Buffer.alloc(0);
    if (png.length < 33 || !png.subarray(0, 8).equals(pngSignature) || png.toString('ascii', 12, 16) !== 'IHDR') {
      throw new Error(`Texture "${texture.name}" needs an embedded PNG source`);
    }
    if (!gltf.samplers) append('samplers', { magFilter: 9728, minFilter: 9984, wrapS: 33071, wrapT: 33071 });
    const source = append('images', { name: texture.name, mimeType: 'image/png', bufferView: bufferView(png) });
    const value = append('textures', { name: texture.name, source, sampler: 0 });
    pngTextures.set(index, value);
    return value;
  }

  function materialFor(index) {
    if (materials.has(index)) return materials.get(index);
    const texture = textures[index];
    const name = texture?.name ?? 'untextured';
    const pbrMetallicRoughness = { metallicFactor: 0, roughnessFactor: 0.9 };
    const material = { name, pbrMetallicRoughness };
    if (texture) {
      pbrMetallicRoughness.baseColorTexture = { index: pngTexture(index) };
      const emission = textures.findIndex((candidate) => candidate.name === `${name}_emissive`);
      const isNeon = /(?:^|_)neon(?:_|$)/.test(name);
      if (emission >= 0 || isNeon) {
        const emTexture = textures[emission < 0 ? index : emission];
        material.emissiveTexture = { index: pngTexture(emission < 0 ? index : emission) };
        material.emissiveFactor = [1, 1, 1];
        const strength = emTexture?.emissive_strength ?? texture.emissive_strength;
        if (Number.isFinite(strength) && strength > 0 && strength !== 1) {
          material.extensions = { KHR_materials_emissive_strength: { emissiveStrength: strength } };
          gltf.extensionsUsed ??= [];
          if (!gltf.extensionsUsed.includes('KHR_materials_emissive_strength')) {
            gltf.extensionsUsed.push('KHR_materials_emissive_strength');
          }
        }
      }
      if (/(?:^|_)trans(?:_|$)/.test(name)) {
        material.alphaMode = 'BLEND';
        material.doubleSided = true;
      }
    }
    const value = append('materials', material);
    materials.set(index, value);
    return value;
  }

  function pngMeta(index) {
    const texture = textures[index];
    if (!texture || texture._meta !== undefined) return texture?._meta ?? null;
    const data = texture.source?.match(/^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i)?.[1];
    const png = data ? Buffer.from(data, 'base64') : Buffer.alloc(0);
    if (png.length < 33 || !png.subarray(0, 8).equals(pngSignature) || png.toString('ascii', 12, 16) !== 'IHDR') {
      return (texture._meta = null);
    }
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20), colorType = png[25];
    let solid = false;
    try {
      const idats = [];
      for (let p = 8; p < png.length;) {
        const len = png.readUInt32BE(p), type = png.toString('ascii', p + 4, p + 8);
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
        for (let i = bpp; i < px.length && solid; i += bpp) {
          for (let k = 0; k < bpp; k++) if (px[i + k] !== px[k]) { solid = false; break; }
        }
      }
    } catch { /* non-fatal: treat as patterned */ }
    return (texture._meta = { width, height, solid });
  }

  const tdSamples = [];
  let stretchedFaces = 0, patternedFaces = 0;
  const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;
  const npotTextures = new Set();

  function measureFaceTd(locations, uv, textureIndex) {
    if (textureIndex === undefined || locations.length < 3) return;
    const tex = textures[textureIndex], meta = pngMeta(textureIndex);
    if (!tex || !meta) return;
    if (!isPow2(meta.width) || !isPow2(meta.height)) npotTextures.add(`${tex.name}(${meta.width}x${meta.height})`);
    if (meta.solid) return;
    const uvw = tex.uv_width ?? model.resolution?.width ?? 16;
    const uvh = tex.uv_height ?? model.resolution?.height ?? 16;
    const px = uv.map(([u, v]) => [u * (meta.width / uvw), v * (meta.height / uvh)]);
    const w0 = Math.hypot(...subtract(locations[1], locations[0]));
    const w1 = Math.hypot(...subtract(locations[locations.length - 1], locations[0]));
    const p0 = Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]);
    const p1 = Math.hypot(px[px.length - 1][0] - px[0][0], px[px.length - 1][1] - px[0][1]);
    if (w0 < 1e-4 || w1 < 1e-4 || (p0 < 1.5 && p1 < 1.5)) return;
    const td0 = p0 / w0, td1 = p1 / w1;
    patternedFaces++;
    tdSamples.push(td0, td1);
    const ratio = Math.max(td0, td1) / Math.max(1e-4, Math.min(td0, td1));
    if (ratio > 1.25) stretchedFaces++;
  }

  function collect(batches, element, parentOrigin, elementOrigin, elementRotation) {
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
      const material = materialFor(textureIndex);
      if (!batches.has(material)) batches.set(material, { positions: [], normals: [], uvs: [], indices: [] });
      const batch = batches.get(material);
      const start = batch.positions.length / 3;
      locations.forEach((location, i) => {
        batch.positions.push(...location);
        batch.normals.push(...normal);
        batch.uvs.push(...normalizeUV(uv[i], textures[textureIndex]));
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

  function walk(entries, parentOrigin, batches) {
    const children = [];
    for (const entry of entries) {
      const uuid = typeof entry === 'string' ? entry : entry.uuid;
      if (visited.has(uuid)) throw new Error(`Repeated outliner entry "${uuid}"`);
      visited.add(uuid);
      const element = elements.get(uuid);
      const item = element ?? (typeof entry === 'string' ? groups.get(uuid) : { ...groups.get(uuid), ...entry });
      if (!item) throw new Error(`Missing outliner entry "${uuid}"`);
      if (item.export === false) continue;
      const origin = vector(item.origin ?? zero, 3, 'outliner origin');
      const rotation = vector(item.rotation ?? zero, 3, 'outliner rotation');
      if (element) {
        if (element.type && element.type !== 'cube' && element.type !== 'mesh') continue;
        if (batches && !animated.has(uuid) && !/^(ref|keep|anim|fx)_/.test(item.name ?? '')) {
          collect(batches, element, parentOrigin, origin, rotation);
        } else {
          const { node, index } = createNode(item, parentOrigin, origin, rotation);
          const geometry = new Map();
          collect(geometry, element, origin, origin, zero);
          attachMesh(node, geometry);
          children.push(index);
        }
      } else {
        const { node, index } = createNode(item, parentOrigin, origin, rotation);
        const geometry = new Map();
        const nested = walk(item.children ?? [], origin, geometry);
        attachMesh(node, geometry);
        if (nested.length) node.children = nested;
        children.push(index);
      }
    }
    return children;
  }

  const sceneNodes = walk(model.outliner ?? [...elements.keys()], zero);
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
            // A single quaternion arc cannot represent Euler turns of 180° or more.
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
  return { glb, vertexCount, triangleCount, materialCount: gltf.materials?.length ?? 0, td, npotTextures: [...npotTextures] };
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

async function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/bb-to-glb.mjs [path/to/model.bbmodel ...]');
    console.log('With no paths, compiles assets/models-src/**/*.bbmodel into public/models/, excluding _template_ files.');
    return;
  }
  const sources = args.length ? await Promise.all(args.map(explicitSource)) : await discover(sourceRoot);
  for (const source of sources) {
    if (!source.endsWith('.bbmodel')) throw new Error(`Expected a .bbmodel path: ${source}`);
    const path = relative(sourceRoot, source);
    try {
      const model = JSON.parse(await readFile(source, 'utf8'));
      const { glb, vertexCount, triangleCount, materialCount, td, npotTextures } = compile(model, model.name || basename(source, '.bbmodel'));
      const target = join(outputRoot, path.replace(/\.bbmodel$/, '.glb'));
      await mkdir(dirname(target), { recursive: true });
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, glb);
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
      const tdSummary = td ? ` | td med=${td.med.toFixed(1)} (${td.min.toFixed(1)}..${td.max.toFixed(1)}) stretched=${td.stretchedFaces}/${td.patternedFaces}` : '';
      const npotSummary = npotTextures.length ? ` | npot=${npotTextures.length}` : '';
      console.log(`${relative(process.cwd(), target)}  ${vertexCount} vertices, ${triangleCount} triangles, ${materialCount} materials, ${(glb.length / 1024).toFixed(1)} KiB${tdSummary}${npotSummary}`);
    } catch (error) {
      throw new Error(`${path}: ${error.message}`, { cause: error });
    }
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
