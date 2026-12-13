import * as THREE from 'three';
import { SHADOW_TILES as SIDE } from './shadow-grid';

// R16UI stores the original D16 code without a second attachment. At 4096,
// 48×32 slots of 32×32 texels cost 3 MiB for each independently rotating node.
const COLUMNS = 48, ROWS = 32;
export const BACKGROUND_SLOTS = COLUMNS * ROWS;
export const backgroundSize = (size: number) => [COLUMNS * size / SIDE, ROWS * size / SIDE] as const;

export function backgroundTarget() {
  return new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RedIntegerFormat, type: THREE.UnsignedShortType, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
}

// Batch all texel-aligned copies in a single draw. Hardware blits would require a
// framebuffer switch per patch. A negative source coordinate clears to far depth.
export function createDepthCopy() {
  const offsets = new THREE.InstancedBufferAttribute(new Float32Array(SIDE * SIDE * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
  geometry.setAttribute('offsets', offsets);
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const uniforms = { source: { value: null as THREE.Texture | null }, scale: { value: new THREE.Vector2() }, span: { value: 1 } };
  const vertexShader = /* glsl */`
    in vec4 offsets;
    uniform vec2 scale;
    uniform float span;
    flat out ivec2 delta;
    flat out int resetDepth;
    void main() {
      delta = ivec2((offsets.xy - offsets.zw) * span);
      resetDepth = int(offsets.x < 0.);
      gl_Position = vec4((offsets.zw + position.xy) * scale - 1., 0., 1.);
    }
  `;
  const save = new THREE.ShaderMaterial({
    uniforms, vertexShader, glslVersion: THREE.GLSL3, depthWrite: false, depthTest: false,
    fragmentShader: /* glsl */`
      uniform highp sampler2D source;
      flat in ivec2 delta;
      out highp uint code;
      void main() {
        code = uint(round(texelFetch(source, ivec2(gl_FragCoord.xy) + delta, 0).r * 65535.));
      }
    `,
  });
  const restore = new THREE.ShaderMaterial({
    uniforms, vertexShader, glslVersion: THREE.GLSL3, colorWrite: false, depthFunc: THREE.AlwaysDepth,
    fragmentShader: /* glsl */`
      uniform highp usampler2D source;
      flat in ivec2 delta;
      flat in int resetDepth;
      void main() {
        gl_FragDepth = resetDepth != 0 ? 1. : float(texelFetch(source, ivec2(gl_FragCoord.xy) + delta, 0).r) / 65535.;
      }
    `,
  });
  const quad = new THREE.Mesh(geometry, restore);
  quad.frustumCulled = false;
  const camera = new THREE.Camera();
  let count = 0;
  return {
    restore(tile: number, slot: number) {
      offsets.setXYZW(count++, slot % COLUMNS, Math.floor(slot / COLUMNS), tile % SIDE, Math.floor(tile / SIDE));
    },
    save(tile: number, slot: number) {
      offsets.setXYZW(count++, tile % SIDE, Math.floor(tile / SIDE), slot % COLUMNS, Math.floor(slot / COLUMNS));
    },
    flush(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget) {
      if (!count) return;
      geometry.instanceCount = count;
      offsets.clearUpdateRanges();
      offsets.addUpdateRange(0, count * 4);
      offsets.needsUpdate = true;
      count = 0;
      const span = (target.depthTexture ? target : source).width / SIDE;
      quad.material = target.depthTexture ? restore : save;
      uniforms.source.value = source.depthTexture ?? source.texture;
      uniforms.scale.value.set(2 * span / target.width, 2 * span / target.height);
      uniforms.span.value = span;
      renderer.setRenderTarget(target);
      renderer.render(quad, camera);
    },
    dispose() { geometry.dispose(); restore.dispose(); save.dispose(); },
  };
}

export type DepthCopy = ReturnType<typeof createDepthCopy>;
