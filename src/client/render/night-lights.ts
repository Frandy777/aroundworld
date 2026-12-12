import * as THREE from 'three';

// Covers all fixtures even with a full board of four-lamp cottages and all landmarks upgraded.
const MAX_LIGHTS = 512;

export function createNightLights(
  hdr: THREE.WebGLRenderTarget, normals: THREE.Texture, camera: THREE.OrthographicCamera,
  unit: THREE.IUniform<number>, texel: THREE.Vector2,
) {
  const irradiance = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const quad = new THREE.PlaneGeometry(2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.attributes.position);
  const attribute = (name: string, size: number) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LIGHTS * size), size).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  };
  const source = attribute('source', 4), power = attribute('power', 3), axis = attribute('axis', 4);
  const lamps = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    uniforms: {
      depth: { value: hdr.depthTexture }, normals: { value: normals },
      span: { value: camera.far - camera.near }, unit, texel: { value: texel },
    },
    vertexShader: /* glsl */`
      attribute vec4 source, axis;
      attribute vec3 power;
      uniform vec2 texel;
      uniform float unit;
      varying vec4 lamp, beam;
      varying vec3 radiance;
      void main() {
        lamp = source;
        radiance = power;
        beam = axis;
        vec2 uv = source.xy + position.xy * source.w * texel / unit;
        gl_Position = vec4(uv * 2. - 1., 0., 1.);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D depth, normals;
      uniform vec2 texel;
      uniform float span, unit;
      varying vec4 lamp, beam;
      varying vec3 radiance;
      void main() {
        vec2 uv = gl_FragCoord.xy * texel;
        float z = texture2D(depth, uv).r;
        // Orthographic depth is linear. Reconstruct the vector in the normal buffer's view space.
        vec3 delta = vec3((lamp.xy - uv) / texel * unit, (z - lamp.z) * span);
        float d2 = dot(delta, delta), r2 = d2 / (lamp.w * lamp.w);
        if (r2 >= 1.) discard;
        vec3 L = delta * inversesqrt(max(0.00001, d2));
        float facing = dot(texture2D(normals, uv).xyz, L);
        if (facing <= 0.) discard;
        float cone = beam.w < 0. ? 1. : smoothstep(beam.w, mix(beam.w, 1., 0.66), dot(beam.xyz, -L));
        if (cone <= 0.) discard;
        float falloff = (1. - r2) * (1. - r2) / (1. + 3. * r2);
        // Only the nearest surface is available. Ignore distant foreground silhouettes and the lamp housing.
        float visibility = 1.;
        float bias = max(0.035, 1.6 * unit);
        for (int i = 1; i <= 4; i++) {
          float t = float(i) * 0.17;
          vec2 at = mix(uv, lamp.xy, t);
          if (any(notEqual(at, clamp(at, 0., 1.)))) break;
          float gap = (mix(z, lamp.z, t) - texture2D(depth, at).r) * span;
          float block = smoothstep(bias, 2. * bias, gap) * (1. - smoothstep(0.34, 0.62, gap));
          visibility *= 1. - 0.68 * block;
        }
        gl_FragColor = vec4(radiance * (facing * falloff * cone * visibility), 1.);
      }`,
  }));
  lamps.frustumCulled = false;
  const pos = new THREE.Vector3(), dir = new THREE.Vector3(), scale = new THREE.Vector3();
  function collect(node: THREE.Object3D) {
    const i = geometry.instanceCount;
    if (i >= MAX_LIGHTS) return;
    const { rgb, direction, cutoff } = node.userData.awLight;
    // The checkpoint alternates its red and blue lenses by collapsing their height.
    scale.setFromMatrixScale(node.matrixWorld);
    const radius = node.userData.awLight.radius * Math.min(scale.x, scale.y, scale.z);
    if (radius < unit.value) return;
    pos.setFromMatrixPosition(node.matrixWorld).project(camera).multiplyScalar(0.5).addScalar(0.5);
    const reach = radius / unit.value;
    if (Math.abs(pos.x - 0.5) > 0.5 + reach * texel.x || Math.abs(pos.y - 0.5) > 0.5 + reach * texel.y) return;
    if (direction) dir.fromArray(direction).transformDirection(node.matrixWorld).transformDirection(camera.matrixWorldInverse);
    else dir.setScalar(0);
    source.setXYZW(i, pos.x, pos.y, pos.z, radius);
    power.setXYZ(i, rgb[0], rgb[1], rgb[2]);
    axis.setXYZW(i, dir.x, dir.y, dir.z, cutoff ?? -1);
    geometry.instanceCount++;
  }

  const bloom = irradiance.clone();
  const scratch = bloom.clone();
  const screen = `varying vec2 v; void main() { v = uv; gl_Position = vec4(position.xy, 0., 1.); }`;
  const extract = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, vertexShader: screen,
    uniforms: { colorBuffer: { value: hdr.texture }, texel: { value: texel } },
    fragmentShader: /* glsl */`
      uniform sampler2D colorBuffer;
      uniform vec2 texel;
      vec3 emitter(vec2 uv) {
        vec4 s = texture2D(colorBuffer, uv);
        return s.rgb * clamp(s.a - 1., 0., 1.);
      }
      void main() {
        vec2 uv = (gl_FragCoord.xy * 2. - 0.5) * texel;
        vec3 sum = emitter(uv) + emitter(uv + vec2(texel.x, 0.)) + emitter(uv + vec2(0., texel.y)) + emitter(uv + texel);
        gl_FragColor = vec4(sum * 0.25, 1.);
      }`,
  }));
  const blur = new THREE.Mesh(quad, new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, vertexShader: screen,
    uniforms: { image: { value: bloom.texture }, stepUV: { value: new THREE.Vector2() } },
    fragmentShader: /* glsl */`
      uniform sampler2D image;
      uniform vec2 stepUV;
      varying vec2 v;
      void main() {
        vec3 c = texture2D(image, v).rgb * 0.228;
        vec2 a = stepUV * 1.385, b = stepUV * 3.23;
        c += (texture2D(image, v+a).rgb + texture2D(image, v-a).rgb) * 0.316;
        c += (texture2D(image, v+b).rgb + texture2D(image, v-b).rgb) * 0.07;
        gl_FragColor = vec4(c, 1.);
      }`,
  }));
  extract.frustumCulled = blur.frustumCulled = false;
  return {
    irradiance: irradiance.texture, bloom: bloom.texture, collect,
    begin() { geometry.instanceCount = 0; },
    render(renderer: THREE.WebGLRenderer) {
      source.needsUpdate = power.needsUpdate = axis.needsUpdate = true;
      renderer.setRenderTarget(irradiance);
      renderer.render(lamps, camera);
      renderer.setRenderTarget(bloom);
      renderer.render(extract, camera);
      const u = blur.material.uniforms;
      u.image.value = bloom.texture;
      u.stepUV.value.set(1 / bloom.width, 0);
      renderer.setRenderTarget(scratch);
      renderer.render(blur, camera);
      u.image.value = scratch.texture;
      u.stepUV.value.set(0, 1 / bloom.height);
      renderer.setRenderTarget(bloom);
      renderer.render(blur, camera);
    },
    resize(w: number, h: number) {
      irradiance.setSize(w, h);
      for (const target of [bloom, scratch]) target.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    },
    dispose() {
      for (const resource of [irradiance, bloom, scratch, geometry, quad, lamps.material, extract.material, blur.material]) resource.dispose();
    },
  };
}
