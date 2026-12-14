import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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

// Cloudflare's default compression skips model/gltf-binary. Keep the original
// public files for HMR and browsers without streaming decompression.
function packedModels(): Plugin {
  const files = new Map<string, Buffer>();
  return {
    name: 'aw-packed-models',
    apply: 'build',
    applyToEnvironment: (env) => env.name === 'client',
    config() {
      const urls: Record<string, string> = {};
      const root = path.resolve('public/models');
      for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
        if (!file.endsWith('.glb')) continue;
        const source = gzipSync(readFileSync(path.join(root, file)), { level: 9 });
        const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
        const url = '/models/' + file.split(path.sep).join('/');
        const fileName = 'assets' + url.replace(/\.glb$/, `-${hash}.glb.gz`);
        files.set(fileName, source);
        urls[url] = '/' + fileName;
      }
      return { define: { 'import.meta.env.AW_PACKED_MODELS': JSON.stringify(urls) } };
    },
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}

export default defineConfig({
  plugins: [devId(), modelHmr(), packedModels(), react(), cloudflare()],
});
