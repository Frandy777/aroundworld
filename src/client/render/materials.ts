import * as THREE from 'three';
import { MATERIALS, type AwMaterialMeta } from '../../shared/materials';
import { getRampTexture } from './textures';

// Global lighting/atmosphere uniforms updated each frame from sky.ts via scene.ts.
export const SURFACE_UNIFORMS = {
  uLightDirection: { value: new THREE.Vector3() },
  uLamp: { value: 1 },
  uSkyHorizon: { value: new THREE.Color(0xadc8f1) },
  uSkyZenith: { value: new THREE.Color(0x5981bf) },
  uSkyK: { value: 1 },
};

const BLACK = new THREE.Color(0);

export interface SurfaceUniformSet {
  uDiffuseWrap: THREE.IUniform<number>;
  uMetallic: THREE.IUniform<number>;
  uAmbientScale: THREE.IUniform<number>;
  uShadowTint: THREE.IUniform<THREE.Vector3>;
  uHighlightTint: THREE.IUniform<THREE.Vector3>;
  uSpecIntensity: THREE.IUniform<number>;
  uSpecPower: THREE.IUniform<number>;
  uSpecSteps: THREE.IUniform<number>;
  uFresnelIntensity: THREE.IUniform<number>;
  uFresnelPower: THREE.IUniform<number>;
  uFresnelSkyTint: THREE.IUniform<number>;
  uBacklit: THREE.IUniform<number>;
  uNight: THREE.IUniform<THREE.Color>;
  uBloom: THREE.IUniform<number>;
  uEmitFloor: THREE.IUniform<number>;
  uSwitch: THREE.IUniform<number>;
  uFlat: THREE.IUniform<number>;
}

export interface SurfaceRecord {
  meta: AwMaterialMeta;
  baseColor: THREE.Color;
  baseEmissive: THREE.Color;
  uniforms: SurfaceUniformSet;
  dynamic: boolean;
  owned: boolean;
}

export function isDynamicMeta(meta: AwMaterialMeta): boolean {
  return !!meta.tint || meta.emission?.gate === 'owner';
}

export function surfaceOf(mat: THREE.Material): SurfaceRecord | undefined {
  return mat.userData.awSurface as SurfaceRecord | undefined;
}

function createUniformSet(meta: AwMaterialMeta, nightColor?: THREE.Color): SurfaceUniformSet {
  const spec = MATERIALS[meta.id];
  const emitFloor = meta.emission?.mode === 'always' ? (meta.emission.floor ?? 0.55) : 0;
  const initialSwitch = meta.emission?.gate === 'owner' ? 0 : 1;
  return {
    uDiffuseWrap: { value: spec.diffuseWrap },
    uMetallic: { value: spec.metallic },
    uAmbientScale: { value: spec.ambientScale },
    uShadowTint: { value: new THREE.Vector3(...spec.shadowTint) },
    uHighlightTint: { value: new THREE.Vector3(...spec.highlightTint) },
    uSpecIntensity: { value: spec.specular.intensity },
    uSpecPower: { value: spec.specular.power },
    uSpecSteps: { value: spec.specular.steps },
    uFresnelIntensity: { value: spec.fresnel.intensity },
    uFresnelPower: { value: spec.fresnel.power },
    uFresnelSkyTint: { value: spec.fresnel.skyTint },
    uBacklit: { value: meta.backlit ?? 0 },
    uNight: { value: nightColor ? nightColor.clone() : BLACK.clone() },
    uBloom: { value: meta.id === 'lamp' ? 1 : 0.04 },
    uEmitFloor: { value: emitFloor },
    uSwitch: { value: initialSwitch },
    uFlat: { value: meta.flat ?? -1 },
  };
}

const COMMON_UNIFORMS_GLSL = /* glsl */`
uniform float uLamp, uSkyK;
uniform vec3 uLightDirection, uSkyHorizon, uSkyZenith;
uniform float uDiffuseWrap, uMetallic, uAmbientScale;
uniform vec3 uShadowTint, uHighlightTint;
uniform float uSpecIntensity, uSpecPower, uSpecSteps;
uniform float uFresnelIntensity, uFresnelPower, uFresnelSkyTint;
uniform float uBacklit, uEmitFloor, uSwitch, uFlat, uBloom;
uniform vec3 uNight;
`;

const GRADIENT_PARS_GLSL = /* glsl */`
#ifdef USE_GRADIENTMAP
  uniform sampler2D gradientMap;
#endif

// A whole sea or facade crosses a band at once. Feather only the boundary to keep the flat tones.
float softFloor( float x, float halfWidth ) {
  float edge = floor( x + 0.5 );
  return edge - 1.0 + smoothstep( -halfWidth, halfWidth, x - edge );
}

float getGradientBand( vec3 normal, vec3 lightDirection ) {
  float dotNL = ( dot( normal, lightDirection ) + uDiffuseWrap ) / ( 1.0 + uDiffuseWrap );
  float coord = clamp( dotNL * 0.5 + 0.5, 0.0, 1.0 );
  #ifdef USE_GRADIENTMAP
    float bands = float( textureSize( gradientMap, 0 ).x );
    float band = softFloor( coord * bands, 0.05 );
    return texture2D( gradientMap, vec2( ( band + 0.5 ) / bands, 0.5 ) ).r;
  #else
    return smoothstep( 0.65, 0.75, coord );
  #endif
}

vec3 getGradientIrradiance( vec3 normal, vec3 lightDirection ) {
  return vec3( getGradientBand( normal, lightDirection ) );
}
`;

const TOON_LIGHTS_PARS_GLSL = /* glsl */`
varying vec3 vViewPosition;

struct ToonMaterial {
  vec3 diffuseColor;
};

void RE_Direct_Toon(
  const in IncidentLight directLight,
  const in vec3 geometryPosition,
  const in vec3 geometryNormal,
  const in vec3 geometryViewDir,
  const in vec3 geometryClearcoatNormal,
  const in ToonMaterial material,
  inout ReflectedLight reflectedLight
) {
  float band = getGradientBand( geometryNormal, directLight.direction );
  // Deepen the midtones without dimming the sunlit tops or losing colour on the sides.
  band *= mix(0.6, 1.0, band);
  vec3 tone = mix( uShadowTint, uHighlightTint, band );
  reflectedLight.directDiffuse += ( band * tone ) * directLight.color * BRDF_Lambert( material.diffuseColor );

  if ( uSpecIntensity > 0.001 ) {
    float ndl = dot( geometryNormal, directLight.direction );
    if ( ndl > 0.0 ) {
      vec3 halfDir = normalize( directLight.direction + geometryViewDir );
      float ndh = max( dot( geometryNormal, halfDir ), 0.0 );
      float rawSpec = pow( ndh, uSpecPower ) * smoothstep( 0.0, 0.18, ndl );
      // The specular power sweeps through a band much faster than diffuse lighting.
      float steppedSpec = softFloor( rawSpec * uSpecSteps + 0.35, 0.15 ) / uSpecSteps;
      vec3 specColor = mix( directLight.color, material.diffuseColor * directLight.color * 1.45, uMetallic );
      reflectedLight.directSpecular += steppedSpec * uSpecIntensity * specColor * RECIPROCAL_PI;
    }
  }
}

void RE_IndirectDiffuse_Toon(
  const in vec3 irradiance,
  const in vec3 geometryPosition,
  const in vec3 geometryNormal,
  const in vec3 geometryViewDir,
  const in vec3 geometryClearcoatNormal,
  const in ToonMaterial material,
  inout ReflectedLight reflectedLight
) {
  vec3 ambTint = mix( vec3( 1.0 ), uShadowTint, 0.45 );
  reflectedLight.indirectDiffuse += irradiance * uAmbientScale * ambTint * BRDF_Lambert( material.diffuseColor );

  if ( uFresnelIntensity > 0.001 ) {
    float ndv = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
    float rawFres = pow( 1.0 - ndv, uFresnelPower );
    float steppedFres = floor( rawFres * 3.0 + 0.25 ) / 3.0;
    float worldNormalY = dot( geometryNormal, viewMatrix[ 1 ].xyz );
    vec3 skyRefl = mix( uSkyHorizon, uSkyZenith, clamp( worldNormalY * 0.5 + 0.5, 0.0, 1.0 ) );
    vec3 fresColor = mix( mix( material.diffuseColor, vec3( 1.0 ), 0.4 ), skyRefl, uFresnelSkyTint );
    fresColor = mix( fresColor, fresColor * material.diffuseColor * 1.4, uMetallic );
    reflectedLight.indirectSpecular += steppedFres * uFresnelIntensity * max( 0.28, uSkyK ) * fresColor;
  }
}

#define RE_Direct RE_Direct_Toon
#define RE_IndirectDiffuse RE_IndirectDiffuse_Toon
`;

const LIGHTS_FRAGMENT_BEGIN_GLSL = THREE.ShaderChunk.lights_fragment_begin
  // Three's light follows the cached shadow map. Surface shading follows the continuous sun or moon.
  .replace('getDirectionalLightInfo( directionalLight, directLight );', '$&\n directLight.direction = mat3( viewMatrix ) * uLightDirection;')
  // The toon ramp stays bright on grazing and back faces, exposing stretched shadow texels.
  .replace('directionalLightShadow.shadowIntensity', 'directionalLightShadow.shadowIntensity * smoothstep(0.0, 0.12, dot(geometryNormal, directLight.direction))');

const NIGHT_EMISSION_GLSL = /* glsl */`
float night = smoothstep( 0.12, 1.0, uLamp );
float emit = mix( uEmitFloor, 1.0, night ) * uSwitch;
#ifdef USE_EMISSIVEMAP
  totalEmissiveRadiance *= emit;
#endif
totalEmissiveRadiance += uNight * emit;
// Reserve alpha above one for bloom. Player/owner fill and the sea's ripple mask stay separate.
float peakEmission = max(totalEmissiveRadiance.r, max(totalEmissiveRadiance.g, totalEmissiveRadiance.b));
float bloom = smoothstep(0.18, 1.1, peakEmission) * uBloom;
totalEmissiveRadiance += diffuseColor.rgb * uBacklit * uLamp;
`;

const OUTGOING_LIGHT_GLSL = /* glsl */`
vec3 litSurface = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular;
float litPeak = max( litSurface.r, max( litSurface.g, litSurface.b ) );
if ( litPeak > 0.94 ) litSurface *= 0.94 / litPeak;
vec3 outgoingLight = litSurface + totalEmissiveRadiance;
`;

export function patchSurfaceShader(this: THREE.Material, shader: THREE.WebGLProgramParametersWithUniforms) {
  const rec = surfaceOf(this);
  if (!rec) return;
  Object.assign(shader.uniforms, SURFACE_UNIFORMS, rec.uniforms);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${COMMON_UNIFORMS_GLSL}`)
    .replace('#include <gradientmap_pars_fragment>', GRADIENT_PARS_GLSL)
    .replace('#include <lights_toon_pars_fragment>', TOON_LIGHTS_PARS_GLSL)
    .replace('#include <lights_fragment_begin>', LIGHTS_FRAGMENT_BEGIN_GLSL)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${NIGHT_EMISSION_GLSL}`)
    .replace(
      'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
      OUTGOING_LIGHT_GLSL,
    )
    .replace(
      '#include <opaque_fragment>',
      `if ( uFlat >= 0.0 ) outgoingLight = diffuseColor.rgb * mix( 1.0, uFlat, uLamp ) * uSkyK;
      #include <opaque_fragment>
      #ifdef OPAQUE
        gl_FragColor.a += bloom;
      #endif`,
    );
}

const SURFACE_CACHE_KEY = () => 'aw-surface-v5';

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

export function createSurfaceMaterial(meta: AwMaterialMeta, params: SurfaceMaterialParams = {}): THREE.MeshToonMaterial {
  const spec = MATERIALS[meta.id];
  const color = new THREE.Color(params.color ?? 0xffffff);
  const hasEmission = !!params.emissiveMap || !!meta.emission;
  const emissiveStrength = meta.emission?.strength
    ?? (params.emissiveIntensity !== undefined && params.emissiveIntensity > 0 ? params.emissiveIntensity : undefined)
    ?? (meta.emission?.mode === 'always' ? 1.35 : 1);

  const usesFactorEmission = hasEmission && !params.emissiveMap;
  const rawEmissive = params.emissive !== undefined ? new THREE.Color(params.emissive) : color.clone();
  const nightColor = usesFactorEmission ? rawEmissive.clone().multiplyScalar(emissiveStrength) : undefined;

  const mat = new THREE.MeshToonMaterial({
    color,
    gradientMap: getRampTexture(spec.ramp),
    map: params.map ?? null,
    ...(params.emissiveMap
      ? {
          emissive: meta.tint?.channel === 'owner' && meta.emission
            ? new THREE.Color(0)
            : new THREE.Color(params.emissive ?? 0xffffff),
          emissiveMap: params.emissiveMap,
          emissiveIntensity: emissiveStrength,
        }
      : {}),
    transparent: params.transparent ?? false,
    opacity: params.opacity ?? 1,
    depthWrite: params.depthWrite ?? !(params.transparent ?? false),
    alphaTest: params.alphaTest ?? 0,
    side: params.side ?? (spec.doubleSided ? THREE.DoubleSide : THREE.FrontSide),
  });

  const uniforms = createUniformSet(meta, nightColor);
  const record: SurfaceRecord = {
    meta,
    baseColor: color.clone(),
    baseEmissive: mat.emissive.clone(),
    uniforms,
    dynamic: isDynamicMeta(meta),
    owned: false,
  };
  mat.userData.awSurface = record;
  mat.onBeforeCompile = patchSurfaceShader;
  mat.customProgramCacheKey = SURFACE_CACHE_KEY;
  if (params.name) mat.name = params.name;
  return mat;
}

export function cloneSurfaceMaterial(src: THREE.MeshToonMaterial): THREE.MeshToonMaterial {
  const rec = surfaceOf(src);
  const clone = src.clone();
  clone.onBeforeCompile = patchSurfaceShader;
  clone.customProgramCacheKey = SURFACE_CACHE_KEY;
  if (rec) {
    const u = rec.uniforms;
    const clonedUniforms: SurfaceUniformSet = {
      uDiffuseWrap: { value: u.uDiffuseWrap.value },
      uMetallic: { value: u.uMetallic.value },
      uAmbientScale: { value: u.uAmbientScale.value },
      uShadowTint: { value: u.uShadowTint.value.clone() },
      uHighlightTint: { value: u.uHighlightTint.value.clone() },
      uSpecIntensity: { value: u.uSpecIntensity.value },
      uSpecPower: { value: u.uSpecPower.value },
      uSpecSteps: { value: u.uSpecSteps.value },
      uFresnelIntensity: { value: u.uFresnelIntensity.value },
      uFresnelPower: { value: u.uFresnelPower.value },
      uFresnelSkyTint: { value: u.uFresnelSkyTint.value },
      uBacklit: { value: u.uBacklit.value },
      uNight: { value: u.uNight.value.clone() },
      uBloom: { value: u.uBloom.value },
      uEmitFloor: { value: u.uEmitFloor.value },
      uSwitch: { value: u.uSwitch.value },
      uFlat: { value: u.uFlat.value },
    };
    const clonedRec: SurfaceRecord = {
      meta: rec.meta,
      baseColor: rec.baseColor.clone(),
      baseEmissive: rec.baseEmissive.clone(),
      uniforms: clonedUniforms,
      dynamic: rec.dynamic,
      owned: true,
    };
    clone.userData = { ...src.userData, awSurface: clonedRec };
  }
  return clone;
}
