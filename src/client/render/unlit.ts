import * as THREE from 'three';
import { WRITE_LIGHT_GLSL } from './gbuffer';

// Smoke and overlays attenuate the scene's lights. Additive particles have no coverage of their own.
export class UnlitMaterial extends THREE.ShaderMaterial {
  readonly color: THREE.Color;

  constructor(color = 0xffffff, side: THREE.Side = THREE.FrontSide, additive = false) {
    const tint = new THREE.Color(color);
    super({
      glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, side, forceSinglePass: false,
      premultipliedAlpha: additive, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { tint: { value: tint }, alpha: { value: 1 } },
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */`
        ${WRITE_LIGHT_GLSL}
        uniform vec3 tint;
        uniform float alpha;
        void main() {
          #ifdef PREMULTIPLIED_ALPHA
            writeLight(tint * alpha, tint * alpha, 0.);
          #else
            writeLight(tint, vec3(0.), alpha);
          #endif
        }`,
    });
    this.color = tint;
  }

  onBeforeRender() {
    this.uniforms.alpha.value = this.opacity;
  }
}
