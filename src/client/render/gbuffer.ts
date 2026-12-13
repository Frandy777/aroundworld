import * as THREE from 'three';
import { MATERIAL_IDS, type MaterialId } from '../../shared/materials';

export const FORWARD_LAYER = 0, SURFACE_LAYER = 1, MIRROR_SURFACE_LAYER = 2, MIRROR_GLASS_LAYER = 3;
export const mirrorPass = { value: false };

// Keep gameplay markings out of the water independently of shading and shadow casting.
export function excludeFromMirror({ layers }: THREE.Object3D) {
  layers.disable(MIRROR_SURFACE_LAYER);
  layers.disable(MIRROR_GLASS_LAYER);
}

const FLAT = 32, LETTER = 64, OCEAN = 128;
const ROLES = { letter: LETTER, indicator: LETTER | OCEAN };
export type SurfaceRole = keyof typeof ROLES;
// The clear colour encodes sky. Material IDs and presentation flags must never overlap.
export const materialIndex = (id: MaterialId) => MATERIAL_IDS.indexOf(id) + 1;
if (MATERIAL_IDS.length >= FLAT) throw new Error('Surface keys have room for 31 materials plus the sky');
export const surfaceKey = (id: MaterialId, flat: boolean, role?: SurfaceRole) =>
  materialIndex(id) | (flat ? FLAT : 0) | (role ? ROLES[role] : 0);

export const isShadedSurface = (key: number) => key > 0 && key < FLAT;

export const SURFACE_GLSL = /* glsl */`
  const int MAT_MASK = ${FLAT - 1}, FLAT = ${FLAT}, LETTER = ${LETTER}, OCEAN = ${OCEAN};
  // Letters, ocean and player indicators are mutually exclusive. Keep the
  // shading flag independent so an overlay can still use its authored material.
  const int ROLE_MASK = LETTER | OCEAN;
  const int WATER = ${materialIndex('water')}, LAMP = ${materialIndex('lamp')};
  int surfaceKey(vec4 surface) { return int(round(surface.a * 255.)); }
  struct Surface {
    int key;
    vec3 albedo, normal;
    float ambientVisibility, directVisibility, nightFactor;
  };

  // Signed octahedral coordinates keep the front hemisphere centred around zero.
  vec2 signNonZero(vec2 v) { return mix(vec2(-1.), vec2(1.), greaterThanEqual(v, vec2(0.))); }
  vec2 octEncode(vec3 n) {
    n /= dot(abs(n), vec3(1.));
    return n.z >= 0. ? n.xy : (1. - abs(n.yx)) * signNonZero(n.xy);
  }
  vec3 octDecode(vec2 p) {
    vec3 n = vec3(p, 1. - abs(p.x) - abs(p.y));
    n.xy -= signNonZero(n.xy) * max(0., -n.z);
    return normalize(n);
  }
  vec3 surfaceNormal(int key, vec4 geometry) {
    return (key & ROLE_MASK) == OCEAN ? viewMatrix[1].xyz : octDecode(geometry.xy);
  }
  Surface readSurface(vec4 base, vec4 geometry) {
    int key = surfaceKey(base);
    return Surface(key, base.rgb, surfaceNormal(key, geometry), 1., geometry.z, geometry.w);
  }
`;

export const WRITE_SURFACE_GLSL = /* glsl */`
  ${SURFACE_GLSL}
  layout(location = 0) out vec4 surfaceOut;
  layout(location = 1) out vec4 geometryOut;
  layout(location = 2) out vec4 emissionOut;
  void writeSurface(int key, vec3 albedo, vec2 direction, float visibility, float auxiliary, vec3 emission) {
    surfaceOut = vec4(albedo, float(key) / 255.);
    geometryOut = vec4(direction, visibility, auxiliary);
    emissionOut = vec4(emission, 1.);
  }
`;

// Both outputs blend with identical coverage. The accumulated opacity on the first target
// lets post attenuate lamp strips behind glass.
export const WRITE_LIGHT_GLSL = /* glsl */`
  layout(location = 0) out vec4 litOut;
  layout(location = 1) out vec4 opticalOut;
  void writeLight(vec3 color, vec3 emission, float alpha) {
    litOut = vec4(color, alpha);
    opticalOut = vec4(emission, alpha);
  }
`;

export const FULLSCREEN_VERTEX = /* glsl */`
  out vec2 v;
  void main() { v = uv; gl_Position = vec4(position.xy, 0., 1.); }
`;

export function renderTarget(count: number, depthTexture?: THREE.DepthTexture) {
  return new THREE.WebGLRenderTarget(1, 1, {
    count, type: THREE.HalfFloatType, depthBuffer: !!depthTexture, depthTexture: depthTexture ?? null,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
}

export function createGBuffer() {
  const depth = new THREE.DepthTexture(1, 1);
  const target = renderTarget(3, depth);
  const [surface, geometry, emission] = target.textures;
  return { target, depth, surface, geometry, emission };
}

export type GBuffer = ReturnType<typeof createGBuffer>;
