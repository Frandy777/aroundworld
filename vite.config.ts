import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, runnerImport, type Plugin } from 'vite';
import { packedSounds } from './scripts/sound-banks.ts';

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

const MODEL_PACK_GROUPS = ['core', 'special', 'venues', 'scenery'] as const;
type ModelPackGroup = (typeof MODEL_PACK_GROUPS)[number];

function modelPackGroupOf(relPath: string): ModelPackGroup {
  if (relPath.startsWith('special/')) return 'special';
  if (relPath.startsWith('invest/') || relPath.startsWith('public/')) return 'venues';
  if (relPath.startsWith('scenery/')) return 'scenery';
  return 'core';
}

// Cloudflare's default compression skips model/gltf-binary, and fetching 66 separate files
// hurts high-RTT links. Bundle GLBs into four domain-grouped fingerprinted gzip packs so
// partial model edits only invalidate their own group, and inline the tiny shared PNG textures
// so they never cost extra round-trips. Raw public files remain for dev HMR and fallback.
function packedModels(): Plugin {
  const packs: { group: ModelPackGroup; fileName: string; source: Buffer; count: number }[] = [];
  return {
    name: 'aw-packed-models',
    apply: 'build',
    applyToEnvironment: (env) => env.name === 'client',
    config() {
      packs.length = 0;
      const modelsRoot = path.resolve('public/models');
      const modelFiles = readdirSync(modelsRoot, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.glb'))
        .map((file) => file.split(path.sep).join('/'))
        .sort();

      const byGroup: Record<ModelPackGroup, string[]> = { core: [], special: [], venues: [], scenery: [] };
      for (const file of modelFiles) byGroup[modelPackGroupOf(file)].push(file);

      for (const group of MODEL_PACK_GROUPS) {
        const files = byGroup[group];
        if (!files.length) continue;
        const header = Buffer.alloc(12);
        header.write('AWPK', 0, 'ascii');
        header.writeUInt32LE(1, 4);
        header.writeUInt32LE(files.length, 8);
        const chunks: Buffer[] = [header];

        for (const file of files) {
          const url = '/models/' + file;
          const nameBytes = Buffer.from(url, 'utf8');
          const glbBytes = readFileSync(path.join(modelsRoot, file));
          const entryHeader = Buffer.alloc(6);
          entryHeader.writeUInt16LE(nameBytes.length, 0);
          entryHeader.writeUInt32LE(glbBytes.length, 2);
          chunks.push(entryHeader, nameBytes, glbBytes);
        }

        const source = gzipSync(Buffer.concat(chunks), { level: 9 });
        const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
        packs.push({ group, fileName: `assets/models-${group}-${hash}.bin.gz`, source, count: files.length });
      }

      const sharedTextures: Record<string, string> = {};
      const texturesRoot = path.resolve('public/textures/shared');
      for (const file of readdirSync(texturesRoot, { recursive: true, encoding: 'utf8' }).sort()) {
        if (!file.endsWith('.png')) continue;
        const key = file.split(path.sep).join('/').replace(/\.png$/, '');
        sharedTextures[key] = `data:image/png;base64,${readFileSync(path.join(texturesRoot, file)).toString('base64')}`;
      }

      return {
        define: {
          'import.meta.env.AW_MODEL_PACKS': JSON.stringify(
            packs.map(({ group, fileName, source, count }) => ({
              group,
              url: '/' + fileName,
              compressedBytes: source.byteLength,
              count,
            })),
          ),
          'import.meta.env.AW_SHARED_TEXTURES': JSON.stringify(sharedTextures),
        },
      };
    },
    transformIndexHtml() {
      return packs.map(({ fileName }) => ({
        tag: 'link',
        attrs: { rel: 'preload', href: '/' + fileName, as: 'fetch', crossorigin: 'anonymous' },
        injectTo: 'head' as const,
      }));
    },
    generateBundle() {
      for (const { fileName, source } of packs) {
        this.emitFile({ type: 'asset', fileName, source });
      }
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
  plugins: [devId(), modelHmr(), packedModels(), packedSounds(), precomputedVisits(), react(), cloudflare()],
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
