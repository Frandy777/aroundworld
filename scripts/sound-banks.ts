import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { banks } from '../assets/sounds/banks.ts';

const sampleRate = 32000;
const bytesPerFrame = 2;
const gap = Buffer.alloc(sampleRate / 100 * bytesPerFrame); // 10 ms outside every playable cut

// Editors can insert metadata chunks, so the PCM need not begin at byte 44.
function readPcm(file: string) {
  const wav = readFileSync(file);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${file}: expected a RIFF WAVE file`);
  }
  let format: Buffer | undefined, data: Buffer | undefined;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString('ascii', at, at + 4), size = wav.readUInt32LE(at + 4);
    const end = at + 8 + size;
    if (end > wav.length) throw new Error(`${file}: truncated ${id} chunk`);
    if (id === 'fmt ') format = wav.subarray(at + 8, end);
    if (id === 'data') data = wav.subarray(at + 8, end);
    at = end + (size % 2);
  }
  if (!format || format.length < 16 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 ||
      format.readUInt32LE(4) !== sampleRate || format.readUInt16LE(14) !== 16) {
    throw new Error(`${file}: export as mono 32 kHz 16-bit PCM WAV`);
  }
  if (!data?.length || data.length % bytesPerFrame) throw new Error(`${file}: invalid PCM data length`);
  return data;
}

function encodeWav(chunks: Buffer[], byteLength: number) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * bytesPerFrame, 28);
  header.writeUInt16LE(bytesPerFrame, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(byteLength, 40);
  return Buffer.concat([header, ...chunks]);
}

// A seekable output lets FFmpeg include the exact frame count in the FLAC header.
function encodeFlac(wav: Buffer) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aw-sounds-'));
  try {
    const output = path.join(dir, 'bank.flac');
    execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-map_metadata', '-1',
      '-compression_level', '8', '-metadata_header_padding', '0', output], { input: wav });
    return readFileSync(output);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function packedSounds(): Plugin {
  const moduleId = 'virtual:aw-sound-banks';
  const devWavs = new Map<string, Buffer>();
  return {
    name: 'aw-sound-banks',
    resolveId(id) { if (id === moduleId) return '\0' + id; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const wav = devWavs.get(req.url ?? '');
        if (!wav) return next();
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Cache-Control', 'no-store');
        res.end(wav);
      });
    },
    load(id) {
      if (id !== '\0' + moduleId) return;
      const build = this.environment.config.command === 'build';
      const samples: Record<string, { bank: string; offsetSeconds: number; durationSeconds: number }> = {};
      const urls: string[] = [];
      const emit = (name: string, source: Buffer) =>
        `import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: 'asset', name, source })}`;
      let compress = build;
      for (const [bank, names] of Object.entries(banks)) {
        const chunks: Buffer[] = [];
        let byteLength = 0;
        for (const name of names) {
          if (Object.hasOwn(samples, name)) throw new Error(`Duplicate sound sample: ${name}`);
          const file = path.resolve('assets/sounds', bank, name + '.wav');
          this.addWatchFile(file);
          const pcm = readPcm(file);
          // Accumulate whole frames so non-millisecond cuts never shift the next sample.
          samples[name] = { bank, offsetSeconds: byteLength / bytesPerFrame / sampleRate, durationSeconds: pcm.length / bytesPerFrame / sampleRate };
          chunks.push(pcm, gap);
          byteLength += pcm.length + gap.length;
        }
        const wav = encodeWav(chunks, byteLength);
        const devUrl = `/__aw-sounds/${bank}.wav`;
        if (!build) devWavs.set(devUrl, wav);
        const wavUrl = build ? emit(bank + '.wav', wav) : JSON.stringify(devUrl);
        let flacUrl = 'undefined';
        if (compress) {
          try {
            flacUrl = emit(bank + '.flac', encodeFlac(wav));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            this.warn('FFmpeg unavailable, serving WAV sound banks.');
            compress = false;
          }
        }
        urls.push(`${bank}: { wav: ${wavUrl}, flac: ${flacUrl} }`);
      }
      return `export const urls = { ${urls.join(', ')} };
        export const samples = ${JSON.stringify(samples)};
        export const sampleRate = ${sampleRate};`;
    },
  };
}
