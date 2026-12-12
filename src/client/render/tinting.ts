import * as THREE from 'three';
import type { TintTone } from '../../shared/materials';
import { cloneSurfaceMaterial, surfaceOf } from './materials';

export const VACANT_PAD_COLOR = 0xb9b2a0;
export const UNOWNED_INK_COLOR = 0x23263a;

export interface SurfaceTintState {
  regionColor?: number | null;
  ownerColor?: number | null;
  playerColor?: number;
  accentColor?: number;
  mortgaged?: boolean;
  selected?: boolean;
}

const tmpColor = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);
const tmpHsl = { h: 0, s: 0, l: 0 };

// Unified mortgage transform: strongly desaturated and dimmed while preserving tonal hierarchy.
export function applyMortgageTone(target: THREE.Color): THREE.Color {
  target.getHSL(tmpHsl);
  target.setHSL(tmpHsl.h, tmpHsl.s * 0.2, Math.max(0.14, tmpHsl.l * 0.56));
  return target;
}

// Gentle lift for selected non-region terrain surfaces so every tile responds consistently on click.
export function applySelectedTone(target: THREE.Color): THREE.Color {
  target.getHSL(tmpHsl);
  target.setHSL(tmpHsl.h, Math.min(1, tmpHsl.s * 1.08), Math.min(0.92, tmpHsl.l * 1.18 + 0.05));
  return target;
}

export function mortgageHex(hex: number): number {
  return applyMortgageTone(tmpColor.setHex(hex)).getHex();
}

// Perceptually normalized color tinting so pale colors (yellow/lime) and deep colors (teal/brown)
// stay faithful to each tile's canonical color while keeping top deck and side walls cohesive.
export function resolveRegionColor(
  regionColor: number,
  tone: TintTone = 'wall',
  opts: { selected?: boolean; mortgaged?: boolean } = {},
  out = new THREE.Color(),
): THREE.Color {
  out.setHex(regionColor);
  out.getHSL(tmpHsl);
  if (tone === 'wall') {
    // Lift into a clean architectural stucco band with controlled saturation.
    const sat = Math.min(0.42, tmpHsl.s * 0.55);
    const light = 0.78 + (tmpHsl.l - 0.5) * 0.14;
    out.setHSL(tmpHsl.h, sat, THREE.MathUtils.clamp(light, 0.74, 0.85));
  } else if (tone === 'main') {
    if (opts.selected) {
      out.setHSL(tmpHsl.h, Math.min(1, tmpHsl.s * 1.08), Math.min(0.86, tmpHsl.l * 1.20 + 0.06));
    }
  } else if (tone === 'dark') {
    const light = Math.max(0.16, tmpHsl.l * 0.84);
    out.setHSL(tmpHsl.h, Math.min(1, tmpHsl.s * 1.04), light);
    if (opts.selected) {
      out.setHSL(tmpHsl.h, Math.min(1, tmpHsl.s * 1.10), Math.min(0.80, light * 1.24 + 0.06));
    }
  } else if (tone === 'ground') {
    const sat = THREE.MathUtils.clamp(tmpHsl.s * 0.82, tmpHsl.s * 0.70, 0.78);
    const light = THREE.MathUtils.clamp(tmpHsl.l * 0.55 + 0.34, 0.44, 0.76);
    out.setHSL(tmpHsl.h, sat, light);
    if (opts.selected) {
      out.setHSL(tmpHsl.h, Math.min(1, sat * 1.10), Math.min(0.88, light + 0.08));
    }
  } else if (tone === 'slab') {
    const sat = THREE.MathUtils.clamp(tmpHsl.s * 0.88, tmpHsl.s * 0.75, 0.84);
    const light = THREE.MathUtils.clamp(tmpHsl.l * 0.55 + 0.24, 0.34, 0.66);
    out.setHSL(tmpHsl.h, sat, light);
    if (opts.selected) {
      out.setHSL(tmpHsl.h, Math.min(1, sat * 1.08), Math.min(0.82, light * 1.22 + 0.06));
    }
  }
  if (opts.mortgaged) applyMortgageTone(out);
  return out;
}

export function resolveOwnerColor(
  ownerColor: number | null,
  tone: TintTone = 'main',
  opts: { mortgaged?: boolean } = {},
  out = new THREE.Color(),
): THREE.Color {
  if (ownerColor === null) {
    if (tone === 'pad') out.setHex(VACANT_PAD_COLOR);
    else if (tone === 'dark') {
      out.setHex(VACANT_PAD_COLOR);
      out.multiplyScalar(0.66);
    } else if (tone === 'beacon') out.setHex(0x000000);
    else out.setHex(UNOWNED_INK_COLOR);
    return out;
  }
  out.setHex(ownerColor);
  if (tone === 'beacon' && opts.mortgaged) {
    out.setHex(0x000000);
    return out;
  }
  if (tone === 'dark') out.multiplyScalar(0.66);
  if (opts.mortgaged) applyMortgageTone(out);
  return out;
}

export function resolvePlayerColor(
  playerColor: number,
  tone: TintTone = 'main',
  out = new THREE.Color(),
): THREE.Color {
  out.setHex(playerColor);
  out.getHSL(tmpHsl);
  if (tone === 'dark') {
    // Hue-shift darker shades slightly toward cool indigo rather than muddy linear scaling.
    const coolH = 0.65;
    const dh = (((coolH - tmpHsl.h + 1.5) % 1) - 0.5) * 0.08;
    out.setHSL((tmpHsl.h + dh + 1) % 1, Math.min(1, tmpHsl.s * 1.06), Math.max(0.14, tmpHsl.l * 0.66));
  } else if (tone === 'light') {
    out.setHSL(tmpHsl.h, tmpHsl.s * 0.68, Math.min(0.92, tmpHsl.l + (1 - tmpHsl.l) * 0.38));
  }
  return out;
}

export function applySurfaceState(root: THREE.Object3D, state: SurfaceTintState) {
  const cloned = new Map<THREE.Material, THREE.MeshToonMaterial>();

  const ensureOwned = (mesh: THREE.Mesh, mat: THREE.Material): THREE.MeshToonMaterial | null => {
    if (!(mat instanceof THREE.MeshToonMaterial)) return null;
    const rec = surfaceOf(mat);
    if (!rec) return null;
    if (rec.owned) return mat;
    let copy = cloned.get(mat);
    if (!copy) {
      copy = cloneSurfaceMaterial(mat);
      cloned.set(mat, copy);
    }
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map((m) => (m === mat ? copy! : m));
    } else {
      mesh.material = copy;
    }
    return copy;
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const list = Array.isArray(obj.material) ? [...obj.material] : [obj.material];
    for (const raw of list) {
      const rec0 = surfaceOf(raw);
      if (!rec0) continue;
      const meta = rec0.meta;
      const tinted = rec0.dynamic || state.playerColor !== undefined;
      if (!tinted && state.mortgaged === undefined && state.selected === undefined) continue;

      // Lazy clone-on-write guarantees static GLB materials are never cross-contaminated across tiles.
      const mat = rec0.owned
        ? (raw as THREE.MeshToonMaterial)
        : (state.mortgaged || state.selected || tinted ? ensureOwned(obj, raw) : null);
      if (!mat) continue;
      const rec = surfaceOf(mat)!;

      // Owner-gated emission switch (lights off when unowned or mortgaged).
      if (meta.emission?.gate === 'owner') {
        const litOn = state.ownerColor !== undefined
          ? (state.ownerColor !== null && !state.mortgaged)
          : !state.mortgaged;
        rec.uniforms.uSwitch.value = litOn ? 1 : 0;
      }

      // Reset from immutable baseColor/baseEmissive before applying semantic tinting (idempotent!).
      mat.color.copy(rec.baseColor);
      mat.emissive.copy(rec.baseEmissive);
      // Faces use plain materials and need the same night fill as player-coloured outfits.
      if (state.playerColor !== undefined && !meta.emission) rec.uniforms.uBacklit.value = meta.backlit ?? 0.22;

      if (meta.tint?.channel === 'owner') {
        if (state.ownerColor !== undefined) {
          if (!meta.emission && meta.backlit === undefined) rec.uniforms.uBacklit.value = state.ownerColor !== null && !state.mortgaged ? 0.11 : 0;
          const tint = resolveOwnerColor(state.ownerColor, meta.tint.tone ?? 'main', { mortgaged: state.mortgaged }, tmpColor);
          mat.color.multiply(tint);
          if (meta.emission) {
            const em = resolveOwnerColor(state.ownerColor, 'beacon', { mortgaged: state.mortgaged }, tmpColor);
            if (mat.emissiveMap) {
              mat.emissive.copy(em);
            } else {
              const strength = meta.emission.strength ?? (meta.emission.mode === 'always' ? 1.35 : 1);
              rec.uniforms.uNight.value.copy(em).multiplyScalar(strength);
            }
          }
        }
      } else if (meta.tint?.channel === 'region') {
        if (state.regionColor !== undefined && state.regionColor !== null) {
          const tint = resolveRegionColor(
            state.regionColor,
            meta.tint.tone ?? 'wall',
            { selected: state.selected, mortgaged: state.mortgaged },
            tmpColor,
          );
          mat.color.multiply(tint);
        }
      } else if (meta.tint?.channel === 'player') {
        if (state.playerColor !== undefined) {
          const tint = resolvePlayerColor(state.playerColor, meta.tint.tone ?? 'main', tmpColor);
          mat.color.multiply(tint);
        }
      } else if (meta.tint?.channel === 'accent') {
        if (state.accentColor !== undefined) {
          tmpColor.setHex(state.accentColor);
          if (meta.tint.tone === 'dark') tmpColor.multiplyScalar(0.68);
          else if (meta.tint.tone === 'light') tmpColor.lerp(WHITE, 0.35);
          if (state.selected && meta.emission?.mode !== 'always') applySelectedTone(tmpColor);
          if (state.mortgaged && meta.emission?.mode !== 'always') applyMortgageTone(tmpColor);
          mat.color.multiply(tmpColor);
          if (meta.emission) {
            const em = tmpColor.setHex(state.accentColor);
            if (state.mortgaged && meta.emission.mode !== 'always') em.setHex(0x000000);
            if (mat.emissiveMap) {
              mat.emissive.copy(em);
            } else {
              const strength = meta.emission.strength ?? (meta.emission.mode === 'always' ? 1.35 : 1);
              rec.uniforms.uNight.value.copy(em).multiplyScalar(strength);
            }
          }
        }
      } else {
        if (state.selected && meta.emission?.mode !== 'always') applySelectedTone(mat.color);
        if (state.mortgaged && meta.emission?.mode !== 'always') applyMortgageTone(mat.color);
      }
    }
  });
}
