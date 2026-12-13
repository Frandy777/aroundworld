import * as THREE from 'three';
import { MATERIAL_IDS, MATERIALS, RAMPS } from '../../shared/materials';
import { materialIndex, SURFACE_GLSL } from './gbuffer';
import { sky } from './sky';

// One row per material, shared by opaque, transparent and local-light shading. Adjacent ramp
// values share a texel so we can feather the band boundaries without float texture filtering.
function makeMaterialTable() {
  const width = 4 + Math.max(...Object.values(RAMPS).map((ramp) => ramp.length));
  const height = MATERIAL_IDS.length + 1;
  const data = new Float32Array(width * height * 4);
  for (const id of MATERIAL_IDS) {
    const spec = MATERIALS[id], ramp = RAMPS[spec.ramp];
    const offset = materialIndex(id) * width * 4;
    data.set([
      spec.diffuseWrap, spec.metallic, spec.ambientScale, ramp.length,
      ...spec.shadowTint, spec.fresnel.intensity,
      ...spec.highlightTint, spec.fresnel.power,
      spec.specular.intensity, spec.specular.power, spec.specular.steps, spec.fresnel.skyTint,
    ], offset);
    const low = ramp[0] / 255, floor = low * (0.6 + 0.4 * low);
    ramp.forEach((step, i) => data.set([step / 255, (ramp[i + 1] ?? step) / 255, floor], offset + (4 + i) * 4));
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.name = 'Toon materials';
  texture.needsUpdate = true;
  return texture;
}

export const SURFACE_UNIFORMS = {
  uMaterials: { value: makeMaterialTable() },
  uLightDirection: { value: sky.light },
  uDirect: { value: sky.direct },
  uHemiSky: { value: sky.hemiSky },
  uHemiGround: { value: sky.hemiGround },
  uHorizonAxis: { value: sky.horizonAxis },
  uToward: { value: sky.toward },
  uAway: { value: sky.away },
  uSkyHorizon: { value: sky.horizon },
  uSkyZenith: { value: sky.zenith },
  uLamp: { value: 1 },
  uSkyK: { value: 1 },
};

export const TOON_GLSL = /* glsl */`
  ${SURFACE_GLSL}
  uniform highp sampler2D uMaterials;
  uniform vec3 uLightDirection, uDirect, uHemiSky, uHemiGround, uSkyHorizon, uSkyZenith;
  uniform vec3 uHorizonAxis, uToward, uAway;
  uniform float uSkyK, uLamp;
  const float INV_PI = 0.3183098861837907;
  const vec3 TO_EYE = vec3(0., 0., 1.);
  struct Toon {
    int id;
    float wrap, metallic, ambient, bands;
    vec3 shadowTint, highlightTint;
    float specIntensity, specPower, specSteps;
    float fresnelIntensity, fresnelPower, fresnelSky;
  };
  Toon materialOf(int key) {
    int id = key & MAT_MASK;
    vec4 params = texelFetch(uMaterials, ivec2(0, id), 0);
    vec4 shadow = texelFetch(uMaterials, ivec2(1, id), 0);
    vec4 highlight = texelFetch(uMaterials, ivec2(2, id), 0);
    vec4 spec = texelFetch(uMaterials, ivec2(3, id), 0);
    return Toon(id, params.x, params.y, params.z, params.w, shadow.rgb, highlight.rgb,
                spec.x, spec.y, spec.z, shadow.a, highlight.a, spec.a);
  }

  // A whole sea or facade crosses a band at once. Feather only the boundary to keep the flat tones.
  float softFloor(float x, float halfWidth) {
    float edge = floor(x + 0.5);
    return edge - 1. + smoothstep(-halfWidth, halfWidth, x - edge);
  }
  vec2 gradientBand(Toon m, float ndl) {
    float wrapped = (ndl + m.wrap) / (1. + m.wrap);
    float coord = clamp(wrapped * 0.5 + 0.5, 0., 1.);
    float band = clamp(softFloor(coord * m.bands, 0.05), 0., m.bands - 1.);
    vec3 steps = texelFetch(uMaterials, ivec2(4 + int(band), m.id), 0).rgb;
    float tone = mix(steps.x, steps.y, fract(band));
    // Deepen the midtones without dimming the sunlit tops or losing colour on the sides.
    return vec2(tone * mix(0.6, 1., tone), steps.b);
  }
  vec3 specular(Toon m, vec3 albedo, vec3 normal, vec3 light, float ndl) {
    if (m.specIntensity <= 0.001 || ndl <= 0.) return vec3(0.);
    vec3 halfDir = light + TO_EYE;
    float ndh = max(dot(normal, halfDir) * inversesqrt(max(dot(halfDir, halfDir), 1e-8)), 0.);
    float raw = pow(ndh, m.specPower) * smoothstep(0., 0.18, ndl);
    // The specular power sweeps through a band much faster than diffuse lighting.
    float stepped = softFloor(raw * m.specSteps + 0.35, 0.15) / m.specSteps;
    return stepped * m.specIntensity * mix(vec3(1.), albedo * 1.45, m.metallic);
  }
  struct Daylight { vec3 ambient, diffuse, specular, fresnel; };
  vec3 bandColor(Toon m, float band) {
    return band * mix(m.shadowTint, m.highlightTint, band);
  }
  Daylight daylight(Surface s, Toon m) {
    vec3 albedo = s.albedo, normal = s.normal;
    vec3 light = mat3(viewMatrix) * uLightDirection;
    float ndl = dot(normal, light), up = dot(normal, viewMatrix[1].xyz);
    float toward = dot(normal, mat3(viewMatrix) * uHorizonAxis);
    vec3 horizon = mix(uAway, uToward, clamp(0.5 + 0.5 * toward, 0., 1.));
    vec3 hemi = mix(uHemiGround, uHemiSky, 0.5 + 0.5 * up) * mix(vec3(1.), m.shadowTint, 0.45);

    // The lowest band belongs to the sky, so back walls retain direction even at handoff.
    vec2 bands = gradientBand(m, ndl);
    vec3 base = (1. - 0.5 * up * up) * bandColor(m, bands.y);
    vec3 ambient = albedo * m.ambient * (hemi + base * horizon);
    vec3 diffuse = albedo * max(bandColor(m, bands.x) - base, vec3(0.)) * smoothstep(0., 0.18, ndl);
    if ((s.key & ROLE_MASK) == OCEAN) {
      // At grazing angles sky dominates the open sea. Model water keeps its authored response.
      float incidence = smoothstep(0., 0.79, ndl);
      ambient += (1. - incidence) * 0.5 * albedo * uHemiSky;
      diffuse *= incidence;
      m.fresnelIntensity = 0.14;
      m.specIntensity = 0.22;
    }
    vec3 direct = s.directVisibility * uDirect * INV_PI;
    Daylight terms = Daylight(ambient * (s.ambientVisibility * INV_PI), diffuse * direct, specular(m, albedo, normal, light, ndl) * direct, vec3(0.));
    if (m.fresnelIntensity > 0.001) {
      float raw = pow(1. - clamp(normal.z, 0., 1.), m.fresnelPower);
      float stepped = floor(raw * 3. + 0.25) / 3.;
      vec3 sky = mix(uSkyHorizon, uSkyZenith, clamp(0.5 * up + 0.5, 0., 1.));
      vec3 fresnel = mix(mix(albedo, vec3(1.), 0.4), sky, m.fresnelSky);
      fresnel = mix(fresnel, fresnel * albedo * 1.4, m.metallic);
      terms.fresnel = stepped * m.fresnelIntensity * max(0.28, uSkyK) * fresnel;
    }
    return terms;
  }
  vec3 sunAndSky(Surface s, Toon m) {
    Daylight terms = daylight(s, m);
    vec3 lit = terms.ambient + terms.diffuse + terms.specular + terms.fresnel;
    float peak = max(lit.r, max(lit.g, lit.b));
    return peak > 0.94 ? lit * (0.94 / peak) : lit;
  }

  vec3 shadeSurface(Surface s, Toon material, vec3 emission, vec3 local) {
    if ((s.key & FLAT) != 0) return s.albedo * mix(1., s.nightFactor, uLamp) * uSkyK;
    vec3 light = sunAndSky(s, material);
    // Compress the sum of all lamp reflections independently of sunlight, windows and player fill.
    float peak = max(local.r, max(local.g, local.b));
    vec3 reflected = smoothstep(0.12, 1., uLamp) * local / (1. + 1.15 * peak);
    return light + reflected + emission + s.albedo * s.nightFactor * uLamp;
  }
`;
