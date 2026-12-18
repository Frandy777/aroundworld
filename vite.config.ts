import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, runnerImport, type Plugin } from 'vite';

// Which checkout this dev server is and which process runs it: shot-matrix probes /__aw-id so a server of another
// worktree (or a stale one from before this endpoint) is never shot as this checkout. Dev only — nothing is served in production.
const devId = (): Plugin => ({
  name: 'aw-dev-id',
  apply: 'serve',
  configureServer(server) {
    const id = JSON.stringify({ root: realpathSync(server.config.root), pid: process.pid, started: Date.now() });
    server.middlewares.use('/__aw-id', (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(id);
    });
  },
});

const modelHmr = (): Plugin => ({
  name: 'aw-model-hmr',
  apply: 'serve',
  configureServer(server) {
    const modelsDir = path.resolve(server.config.root, 'public/models');
    server.watcher.add(modelsDir);
    const notify = (file: string) => {
      const rel = path.relative(modelsDir, file);
      if (rel.startsWith('..') || !rel.endsWith('.glb')) return;
      const url = '/models/' + rel.split(path.sep).join('/');
      server.ws.send({ type: 'custom', event: 'aw:model-reload', data: { url } });
    };
    server.watcher.on('change', notify);
    server.watcher.on('add', notify);
  },
});

// Cloudflare's default compression skips model/gltf-binary, and fetching 66 separate files
// hurts high-RTT links. Bundle every GLB into one fingerprinted gzip stream, and inline the
// tiny shared PNG textures so they never cost extra round-trips. Raw public files remain for
// dev HMR and fallback in browsers without DecompressionStream.
function packedModels(): Plugin {
  let packFileName = '';
  let packSource: Buffer | null = null;
  return {
    name: 'aw-packed-models',
    apply: 'build',
    applyToEnvironment: (env) => env.name === 'client',
    config() {
      const modelsRoot = path.resolve('public/models');
      const modelFiles = readdirSync(modelsRoot, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.glb'))
        .sort();

      const header = Buffer.alloc(12);
      header.write('AWPK', 0, 'ascii');
      header.writeUInt32LE(1, 4);
      header.writeUInt32LE(modelFiles.length, 8);
      const chunks: Buffer[] = [header];

      for (const file of modelFiles) {
        const url = '/models/' + file.split(path.sep).join('/');
        const nameBytes = Buffer.from(url, 'utf8');
        const glbBytes = readFileSync(path.join(modelsRoot, file));
        const entryHeader = Buffer.alloc(6);
        entryHeader.writeUInt16LE(nameBytes.length, 0);
        entryHeader.writeUInt32LE(glbBytes.length, 2);
        chunks.push(entryHeader, nameBytes, glbBytes);
      }

      packSource = gzipSync(Buffer.concat(chunks), { level: 9 });
      const hash = createHash('sha256').update(packSource).digest('hex').slice(0, 16);
      packFileName = `assets/models-pack-${hash}.bin.gz`;

      const sharedTextures: Record<string, string> = {};
      const texturesRoot = path.resolve('public/textures/shared');
      for (const file of readdirSync(texturesRoot, { recursive: true, encoding: 'utf8' }).sort()) {
        if (!file.endsWith('.png')) continue;
        const key = file.split(path.sep).join('/').replace(/\.png$/, '');
        sharedTextures[key] = `data:image/png;base64,${readFileSync(path.join(texturesRoot, file)).toString('base64')}`;
      }

      return {
        define: {
          'import.meta.env.AW_MODEL_PACK': JSON.stringify({
            url: '/' + packFileName,
            compressedBytes: packSource.byteLength,
            count: modelFiles.length,
          }),
          'import.meta.env.AW_SHARED_TEXTURES': JSON.stringify(sharedTextures),
        },
      };
    },
    transformIndexHtml() {
      if (!packFileName) return [];
      return [{
        tag: 'link',
        attrs: { rel: 'preload', href: '/' + packFileName, as: 'fetch', crossorigin: 'anonymous' },
        injectTo: 'head',
      }];
    },
    generateBundle() {
      if (packSource && packFileName) this.emitFile({ type: 'asset', fileName: packFileName, source: packSource });
    },
  };
}

// Precompute the fixed-rule Markov visit table at build time so a fresh Worker isolate
// skips the ~35 ms stationary distribution solve on its first bot evaluation.
function precomputedVisits(): Plugin {
  return {
    name: 'aw-precomputed-visits',
    apply: 'build',
    applyToEnvironment: (env) => env.name !== 'client',
    async configEnvironment(name) {
      if (name === 'client') return;
      const { module } = await runnerImport<{ steadyStateVisits(): { landProb: Float64Array; passProb: Float64Array; jailRate: number } }>(
        '/src/worker/ai/visits.ts',
        { configFile: false },
      );
      const visits = module.steadyStateVisits();
      return {
        define: {
          __AW_PRECOMPUTED_VISITS__: JSON.stringify({
            landProb: Array.from(visits.landProb),
            passProb: Array.from(visits.passProb),
            jailRate: visits.jailRate,
          }),
        },
      };
    },
  };
}

export default defineConfig({
  plugins: [devId(), modelHmr(), packedModels(), precomputedVisits(), react(), cloudflare()],
  environments: {
    client: {
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (id.includes('node_modules/three/')) return 'three';
              if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/')) return 'react';
            },
          },
        },
      },
    },
  },
});
