import * as THREE from 'three';
import { MATERIALS, type AwMaterialMeta } from '../../shared/materials';
import { mirrorPass, surfaceKey, WRITE_LIGHT_GLSL, WRITE_SURFACE_GLSL, type SurfaceRole } from './gbuffer';
import { SEA_Y } from './layout';
import { SURF_GLSL, SURF_UNIFORMS } from './shore';
import { FORWARD_LAMPS_GLSL, FORWARD_LIGHTS } from './night-lights';
import { SURFACE_UNIFORMS, TOON_GLSL } from './toon';
import { SHADOW_GLSL, SHADOW_UNIFORMS, SHADOW_VERTEX } from './shadow-sampling';

export const SURFACE_VERTEX = /* glsl */`
  ${SHADOW_VERTEX}
  out vec2 vUv, vWorldXZ;
  out vec3 vNormal;
  out float vHeight;
  #ifdef TILE_SURFACE
    uniform highp sampler2D uTileData;
    uniform int uTileStart;
    flat out vec4 vTint;
  #endif
  void main() {
    vUv = uv;
    vec3 transformedNormal = normalMatrix * normal;
    #ifdef FLIP_SIDED
      transformedNormal = -transformedNormal;
    #endif
    vNormal = normalize(transformedNormal);
    #ifdef TILE_SURFACE
      int i = gl_InstanceID + uTileStart;
      ivec2 p = ivec2((i % TILES_PER_ROW) * 3, i / TILES_PER_ROW);
      vec4 worldPosition = vec4(position + texelFetch(uTileData, p, 0).xyz, 1.);
      mat4 mv = modelViewMatrix;
      mv[3].xyz = texelFetch(uTileData, p + ivec2(1, 0), 0).xyz;
      vTint = texelFetch(uTileData, p + ivec2(2, 0), 0);
      vec4 mvPosition = mv * vec4(position, 1.);
    #else
      vec4 worldPosition = modelMatrix * vec4(position, 1.);
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.);
    #endif
    vWorldXZ = worldPosition.xz;
    vHeight = worldPosition.y - (${SEA_Y});
    gl_Position = projectionMatrix * mvPosition;
    #ifdef WORLD_SEA
      // Match the old receiver just above the waterline.
      worldPosition.y += 0.01;
    #endif
    projectShadow(worldPosition.xyz, vNormal);
  }
`;

const SURFACE_FRAGMENT = /* glsl */`
  ${SHADOW_GLSL}
  #ifdef FORWARD
    ${WRITE_LIGHT_GLSL}
    ${TOON_GLSL}
    ${FORWARD_LAMPS_GLSL}
  #else
    ${WRITE_SURFACE_GLSL}
    ${SURF_GLSL}
    in vec2 vWorldXZ;
    uniform float uLamp;
  #endif
  in vec2 vUv;
  in vec3 vNormal;
  in float vHeight;
  uniform bool uMirror;
  uniform highp sampler2D uMap, uEmissiveMap;
  uniform mat3 uMapMatrix, uEmissiveMatrix;
  uniform vec3 uColor, uEmissive;
  uniform float uOpacity, uAlphaTest, uEmissiveIntensity, uBacklit, uFlat, uEmitFloor, uSwitch;
  uniform int uKey;
  #ifdef TILE_SURFACE
    flat in vec4 vTint;
  #endif
  void main() {
    #ifdef TILE_SURFACE
      vec4 base = vec4(vTint.rgb, uOpacity);
      float backlit = vTint.a;
    #else
      vec4 base = vec4(uColor, uOpacity);
      float backlit = uBacklit;
    #endif
    #ifdef USE_MAP
      base *= texture(uMap, (uMapMatrix * vec3(vUv, 1.)).xy);
    #endif
    float visibility = sunVisibility();
    if (uMirror && vHeight < 0.) discard;
    #ifdef USE_ALPHATEST
      if (base.a < uAlphaTest) discard;
    #endif
    vec3 normal = normalize(vNormal);
    #ifdef DOUBLE_SIDED
      if (!gl_FrontFacing) normal = -normal;
    #endif
    float night = smoothstep(0.12, 1., uLamp);
    vec3 emission = uEmissive * uEmissiveIntensity;
    #ifdef USE_EMISSIVEMAP
      emission *= texture(uEmissiveMap, (uEmissiveMatrix * vec3(vUv, 1.)).xy).rgb;
    #endif
    emission *= mix(uEmitFloor, 1., night) * uSwitch;
    float nightFactor = (uKey & FLAT) != 0 ? uFlat : (uMirror ? 0. : backlit);
    #ifdef FORWARD
      Surface surface = Surface(uKey, base.rgb, normal, 1., visibility, nightFactor);
      Toon material = materialOf(uKey);
      vec3 local = forwardLamps(material, base.rgb, normal);
      vec3 lit = shadeSurface(surface, material, emission, local);
      writeLight(lit, emission, base.a);
    #else
      // Use the wall's own depth for the run-up, keeping the foam out of its reflection.
      if (!uMirror && vHeight >= 0. && vHeight < 0.18 && abs(shoreDistance(vWorldXZ)) < 0.18) {
        Surf s = surfAt(vWorldXZ);
        float rise = s.impact * s.strength * (0.14 + 0.04 * s.chop + 0.05 * s.grain);
        float sincePeak = s.age - 0.18;
        float drop = s.strength * (0.18 + 0.18 * s.grain) - 3.8 * sincePeak * sincePeak;
        if (vHeight < rise || (s.grain > 0.41 && drop > rise && abs(vHeight - drop) < 0.021)) {
          float cap = 0.22 + 0.1 * s.grain + 0.22 * smoothstep(-0.05, 0., vHeight - rise);
          writeSurface(WATER | OCEAN, FOAM * cap, vec2(0., 2.), visibility, 0., vec3(0.));
          return;
        }
      }
      // The reflected view needs height for wave distortion, not player readability fill.
      float auxiliary = uMirror && (uKey & FLAT) == 0 ? vHeight : nightFactor;
      writeSurface(uKey, base.rgb, octEncode(normal), visibility, auxiliary, emission);
    #endif
  }
`;

export interface SurfaceMaterialParams {
  color?: THREE.ColorRepresentation;
  map?: THREE.Texture;
  emissive?: THREE.ColorRepresentation;
  emissiveMap?: THREE.Texture;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  alphaTest?: number;
  side?: THREE.Side;
  name?: string;
}

export class SurfaceMaterial extends THREE.ShaderMaterial {
  readonly meta: AwMaterialMeta;
  readonly color: THREE.Color;
  readonly emissive: THREE.Color;
  private readonly baseColor: THREE.Color;
  private readonly baseEmissive: THREE.Color;
  readonly map: THREE.Texture | null;
  readonly emissiveMap: THREE.Texture | null;
  readonly dynamic: boolean;
  owned = false;

  constructor(meta: AwMaterialMeta, params: SurfaceMaterialParams) {
    const color = new THREE.Color(params.color ?? 0xffffff);
    const map = params.map ?? null, emissiveMap = params.emissiveMap ?? null;
    const strength = meta.emission?.strength
      ?? (params.emissiveIntensity !== undefined && params.emissiveIntensity > 0 ? params.emissiveIntensity : undefined)
      ?? (meta.emission?.mode === 'always' ? 1.35 : 1);
    const emissive = new THREE.Color(0);
    if (emissiveMap) {
      if (!(meta.tint?.channel === 'owner' && meta.emission)) emissive.set(params.emissive ?? 0xffffff);
    } else if (meta.emission) emissive.set(params.emissive ?? color);
    const transparent = params.transparent ?? false;
    map?.updateMatrix();
    emissiveMap?.updateMatrix();
    super({
      name: params.name ?? '', glslVersion: THREE.GLSL3,
      vertexShader: SURFACE_VERTEX, fragmentShader: SURFACE_FRAGMENT,
      transparent, depthWrite: params.depthWrite ?? !transparent, forceSinglePass: false,
      side: params.side ?? (MATERIALS[meta.id].doubleSided ? THREE.DoubleSide : THREE.FrontSide),
      opacity: params.opacity ?? 1, alphaTest: params.alphaTest ?? 0,
      defines: transparent ? { FORWARD: 1 } : {},
      uniforms: {
        ...SHADOW_UNIFORMS, ...(transparent ? { ...SURFACE_UNIFORMS, ...FORWARD_LIGHTS } : { ...SURF_UNIFORMS, uLamp: SURFACE_UNIFORMS.uLamp }),
        uMirror: mirrorPass, uKey: { value: surfaceKey(meta.id, meta.flat !== undefined) },
        uMap: { value: map }, uMapMatrix: { value: map?.matrix },
        uColor: { value: color }, uOpacity: { value: params.opacity ?? 1 }, uAlphaTest: { value: params.alphaTest ?? 0 },
        uEmissiveMap: { value: emissiveMap }, uEmissiveMatrix: { value: emissiveMap?.matrix },
        uEmissive: { value: emissive }, uEmissiveIntensity: { value: strength },
        uEmitFloor: { value: meta.emission?.mode === 'always' ? (meta.emission.floor ?? 0.55) : 0 },
        uSwitch: { value: meta.emission?.gate === 'owner' ? 0 : 1 },
        uBacklit: { value: meta.backlit ?? 0 }, uFlat: { value: meta.flat ?? -1 },
      },
    });
    this.meta = meta;
    this.dynamic = !!meta.tint || meta.emission?.gate === 'owner';
    this.color = color;
    this.emissive = emissive;
    this.baseColor = color.clone();
    this.baseEmissive = emissive.clone();
    this.map = map;
    this.emissiveMap = emissiveMap;
  }

  onBeforeRender() {
    this.uniforms.uOpacity.value = this.opacity;
    this.uniforms.uAlphaTest.value = this.alphaTest;
  }

  // Repeated ownership, selection and mortgage changes all start from the authored colours.
  resetTint(ownerLit: boolean, role?: SurfaceRole) {
    this.color.copy(this.baseColor);
    this.emissive.copy(this.baseEmissive);
    this.uniforms.uBacklit.value = this.meta.backlit ?? 0;
    this.uniforms.uSwitch.value = this.meta.emission?.gate === 'owner' && !ownerLit ? 0 : 1;
    this.uniforms.uKey.value = surfaceKey(this.meta.id, this.meta.flat !== undefined, role);
  }

  set backlit(amount: number) { this.uniforms.uBacklit.value = amount; }

  // Share atlas textures and frame uniforms. Only the instance's mutable colours and gates are private.
  clone(): this {
    const mat = new SurfaceMaterial(this.meta, {
      name: this.name, color: this.baseColor, emissive: this.baseEmissive,
      map: this.map ?? undefined, emissiveMap: this.emissiveMap ?? undefined,
      emissiveIntensity: this.uniforms.uEmissiveIntensity.value,
      transparent: this.transparent, opacity: this.opacity, depthWrite: this.depthWrite, alphaTest: this.alphaTest, side: this.side,
    });
    mat.color.copy(this.color);
    mat.emissive.copy(this.emissive);
    mat.uniforms.uSwitch.value = this.uniforms.uSwitch.value;
    mat.uniforms.uBacklit.value = this.uniforms.uBacklit.value;
    mat.uniforms.uKey.value = this.uniforms.uKey.value;
    mat.owned = true;
    return mat as this;
  }
}
