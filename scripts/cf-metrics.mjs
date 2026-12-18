#!/usr/bin/env node
// Read-only Cloudflare deployment, analytics, Durable Objects, and live HTTP cache probe.
// Loads CF_OBS_TOKEN (or CLOUDFLARE_API_TOKEN), CF_PROD_URL, and optional CF_ACCOUNT_ID / CF_ZONE_ID
// from environment or .env.cf.local. Never prints tokens or mutates Cloudflare resources.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.cloudflare.com/client/v4';

const HELP = `Usage: node scripts/cf-metrics.mjs [options]

Options:
  --window=<dur>   Lookback window: Nh or Nd (default: 24h; Free zone adaptive may cap at 24h)
  --worker=<name>  Worker script name (default: name in wrangler.jsonc)
  --url=<url>      Override CF_PROD_URL for live HTTP cache probe
  --no-probe       Skip live HTTP probe requests
  --out=<dir>      Output directory for metrics.{json,md} (default: /tmp/aw-cf)
  --json           Print raw JSON to stdout instead of Markdown summary
  --help           Show this help

Env (shell or .env.cf.local):
  CF_OBS_TOKEN     Read-only Cloudflare API token (fallback: CLOUDFLARE_API_TOKEN)
  CF_PROD_URL      Production origin to probe (e.g. https://aroundworld.frandy.xyz)
  CF_ACCOUNT_ID    Optional; auto-discovered if omitted
  CF_ZONE_ID       Optional; auto-discovered from CF_PROD_URL hostname if omitted
`;

function loadLocalEnv() {
  const envPath = path.join(ROOT, '.env.cf.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}

function readWorkerName() {
  const cfgPath = path.join(ROOT, 'wrangler.jsonc');
  if (!fs.existsSync(cfgPath)) return 'aroundworld';
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const m = raw.match(/"name"\s*:\s*"([^"]+)"/);
  return m ? m[1] : 'aroundworld';
}

function parseArgs(argv) {
  const opts = {
    window: '24h',
    worker: readWorkerName(),
    url: '',
    probe: true,
    out: '/tmp/aw-cf',
    json: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--no-probe') opts.probe = false;
    else if (arg === '--probe') opts.probe = true;
    else if (arg.startsWith('--window=')) opts.window = arg.slice(9);
    else if (arg.startsWith('--worker=')) opts.worker = arg.slice(9);
    else if (arg.startsWith('--url=')) opts.url = arg.slice(6);
    else if (arg.startsWith('--out=')) opts.out = arg.slice(6);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function parseWindowMs(spec) {
  const m = /^(\d+)([hd])$/i.exec(spec);
  if (!m) throw new Error(`Invalid --window "${spec}" (expected e.g. 6h, 24h, 7d)`);
  const n = Number(m[1]);
  const unit = m[2].toLowerCase() === 'd' ? 86_400_000 : 3_600_000;
  return n * unit;
}

function fmtBytes(n) {
  if (n == null || Number.isNaN(n)) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function fmtNum(n) {
  return n == null || Number.isNaN(n) ? '-' : Number(n).toLocaleString('en-US');
}

function fmtPct(num, den) {
  if (!den) return '-';
  return `${((num / den) * 100).toFixed(2)}%`;
}

function fmtUs(us) {
  if (us == null || Number.isNaN(us)) return '-';
  if (us < 1000) return `${Math.round(us)} us`;
  return `${(us / 1000).toFixed(2)} ms`;
}

async function cfRest(token, endpoint) {
  const res = await fetch(`${API}${endpoint}`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  const body = await res.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${res.status}` }] }));
  if (!res.ok || body.success === false) {
    const msg = (body.errors || []).map((e) => `${e.code ?? ''} ${e.message}`.trim()).join('; ') || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg };
  }
  return { ok: true, result: body.result };
}

async function cfGraphQL(token, query, variables) {
  const res = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({ errors: [{ message: `HTTP ${res.status}` }] }));
  if (!res.ok || (body.errors && body.errors.length)) {
    const msg = (body.errors || []).map((e) => e.message).join('; ') || `HTTP ${res.status}`;
    return { ok: false, error: msg, data: body.data ?? null };
  }
  return { ok: true, data: body.data };
}

function findLocalPublicSamples() {
  const pubDir = path.join(ROOT, 'public');
  if (!fs.existsSync(pubDir)) return [];
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && !ent.name.startsWith('.')) {
        const rel = '/' + path.relative(pubDir, full).split(path.sep).join('/');
        const ext = path.extname(ent.name).toLowerCase();
        if (!ext || ext === '.woff2') continue; // Font fingerprints come from deployed CSS, not the local build.
        const size = fs.statSync(full).size;
        files.push({ rel, ext, size });
      }
    }
  };
  walk(pubDir);
  // Sample the largest public asset of each remaining type.
  const byExt = new Map();
  for (const f of files) {
    const prev = byExt.get(f.ext);
    if (!prev || f.size > prev.size) byExt.set(f.ext, f);
  }
  return [...byExt.values()].sort((a, b) => b.size - a.size).map((f) => f.rel);
}

async function probeUrl(url) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'Accept-Encoding': 'br, gzip', 'User-Agent': 'aroundworld-cf-metrics/1.0' },
  });
  const ttfbMs = Math.round(performance.now() - t0);
  const buf = await res.arrayBuffer();
  const totalMs = Math.round(performance.now() - t0);
  const contentType = (res.headers.get('content-type') ?? '-').split(';')[0].trim().toLowerCase();
  const pathname = new URL(url).pathname;
  // SPA fallback can return the cached index with status 200 even for fingerprinted asset URLs.
  let error;
  if (!res.ok) error = `HTTP ${res.status}`;
  else if (pathname !== '/' && contentType === 'text/html') error = 'Unexpected HTML (possible SPA fallback)';
  else if (pathname.endsWith('.woff2') && !['font/woff2', 'application/font-woff2'].includes(contentType)) error = 'Expected WOFF2';
  return {
    url,
    path: pathname,
    error,
    status: res.status,
    cfCacheStatus: res.headers.get('cf-cache-status') ?? '-',
    cacheControl: res.headers.get('cache-control') ?? '-',
    contentEncoding: res.headers.get('content-encoding') ?? '-',
    contentType,
    contentLengthHeader: res.headers.get('content-length') ? Number(res.headers.get('content-length')) : null,
    decodedBytes: buf.byteLength,
    etag: res.headers.get('etag') ?? '-',
    age: res.headers.get('age') ?? '-',
    ttfbMs,
    totalMs,
    text: !error && /text\/html|javascript|text\/css/.test(contentType) ? new TextDecoder().decode(buf) : null,
  };
}

async function runLiveProbe(prodUrl) {
  const origin = prodUrl.replace(/\/+$/, '');
  const results = [];
  async function probe(p) {
    const url = origin + p;
    try {
      const { text, ...result } = await probeUrl(url);
      results.push(result);
      return text;
    } catch (err) {
      results.push({ url, path: p, error: err.message });
      return null;
    }
  }

  const html = await probe('/') ?? '';
  const extraPaths = new Set();
  for (const m of html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)) {
    extraPaths.add(m[1]);
  }
  // Iterating the set also visits lazy stylesheets and packs discovered in the deployed JS.
  const packedModels = new Map();
  const maxAssetProbes = 16;
  for (const p of extraPaths) {
    if (results.length > maxAssetProbes) break;
    const text = await probe(p);
    if (!text) continue;
    if (p.endsWith('.js')) {
      for (const [, asset] of text.matchAll(/["']\/?(assets\/(?:fonts-[\w-]+\.css|models-[\w-]+\.bin\.gz))["']/g)) {
        extraPaths.add('/' + asset);
      }
      for (const [packed, model] of text.matchAll(/\/assets(\/models\/[\w/-]+)-[a-f0-9]{16}\.glb\.gz/g)) {
        packedModels.set(`${model}.glb`, packed);
      }
    } else if (p.endsWith('.css')) {
      // Sample one font per stylesheet, preferring CJK when older releases bundle both families.
      const fonts = [...text.matchAll(/url\(\s*["']?(\/(?:fonts|assets)\/[\w/-]+\.woff2)["']?\s*\)/g)].map((m) => m[1]);
      const font = fonts.find((url) => url.startsWith('/fonts/')) ?? fonts[0];
      if (font) extraPaths.add(font);
    }
  }
  const hasPack = [...extraPaths].some((p) => p.endsWith('.bin.gz'));
  for (const sample of findLocalPublicSamples()) {
    if (hasPack && sample.endsWith('.glb')) continue;
    const p = packedModels.get(sample) ?? sample;
    if (!extraPaths.has(p)) await probe(p);
  }
  return results;
}

// Cloudflare computes quantiles over each group separately. Only the ungrouped
// query gives the percentiles for the whole Worker.
function timings(quantiles) {
  return {
    cpuTimeP50Us: quantiles?.cpuTimeP50 ?? null,
    cpuTimeP99Us: quantiles?.cpuTimeP99 ?? null,
    wallTimeP50Us: quantiles?.wallTimeP50 ?? null,
    wallTimeP99Us: quantiles?.wallTimeP99 ?? null,
  };
}

function summarizeWorkerInvocations({ totals = [], breakdown = [] } = {}) {
  const { sum = {}, max, quantiles } = totals[0] ?? {};
  const byStatus = {}, byEventType = {};
  for (const { dimensions: { status, eventType }, sum: { requests } } of breakdown) {
    byStatus[status] = (byStatus[status] ?? 0) + requests;
    byEventType[eventType] = (byEventType[eventType] ?? 0) + requests;
  }
  return {
    requests: sum.requests ?? 0,
    errors: sum.errors ?? 0,
    subrequests: sum.subrequests ?? 0,
    cpuTimeUsSum: sum.cpuTimeUs ?? 0,
    wallTimeUsSum: sum.wallTime ?? 0,
    responseBodyBytes: sum.responseBodySize ?? 0,
    clientDisconnects: sum.clientDisconnects ?? 0,
    ...timings(quantiles),
    memoryMaxBytes: max?.memoryUsageBytes ?? 0,
    byStatus, byEventType,
  };
}

function summarizeAssets(rows) {
  const out = { requests: 0, byCacheStatus: {}, byStatusCode: {}, byHostname: {} };
  for (const r of rows) {
    const req = r.sum?.requests ?? 0;
    out.requests += req;
    const cs = (r.dimensions?.cacheStatus || 'unknown').toLowerCase();
    out.byCacheStatus[cs] = (out.byCacheStatus[cs] ?? 0) + req;
    const sc = String(r.dimensions?.statusCode ?? 'unknown');
    out.byStatusCode[sc] = (out.byStatusCode[sc] ?? 0) + req;
    const h = r.dimensions?.hostname || 'unknown';
    out.byHostname[h] = (out.byHostname[h] ?? 0) + req;
  }
  const hits = (out.byCacheStatus.hit ?? 0) + (out.byCacheStatus.revalidated ?? 0) + (out.byCacheStatus.stale ?? 0);
  out.hitRatePct = out.requests ? Number(((hits / out.requests) * 100).toFixed(2)) : null;
  return out;
}

function summarizeDO(invRows, timingRows, periodicRows, sqlRows) {
  const inv = { requests: 0, errors: 0, wallTimeUsSum: 0, responseBodyBytes: 0, byType: {}, byStatus: {}, errorsByStatus: {}, timingsByType: {} };
  for (const { dimensions, quantiles } of timingRows) inv.timingsByType[dimensions.type] = timings(quantiles);
  for (const r of invRows) {
    const req = r.sum?.requests ?? 0;
    inv.requests += req;
    inv.errors += r.sum?.errors ?? 0;
    inv.wallTimeUsSum += r.sum?.wallTime ?? 0;
    inv.responseBodyBytes += r.sum?.responseBodySize ?? 0;
    const ty = r.dimensions?.type ?? 'unknown';
    inv.byType[ty] = (inv.byType[ty] ?? 0) + req;
    const st = r.dimensions?.status ?? 'unknown';
    inv.byStatus[st] = (inv.byStatus[st] ?? 0) + req;
    if (r.sum?.errors) inv.errorsByStatus[st] = (inv.errorsByStatus[st] ?? 0) + r.sum.errors;
  }
  const per = {
    activeTimeUs: 0,
    cpuTimeUs: 0,
    durationGbSeconds: 0,
    inboundWebsocketMsgs: 0,
    outboundWebsocketMsgs: 0,
    rowsRead: 0,
    rowsWritten: 0,
    storageReadUnits: 0,
    storageWriteUnits: 0,
    storageDeletes: 0,
    subrequests: 0,
    exceededCpuErrors: 0,
    exceededMemoryErrors: 0,
    fatalInternalErrors: 0,
    maxActiveWebsocketConnections: 0,
    maxMemoryUsageBytes: 0,
  };
  for (const r of periodicRows) {
    const s = r.sum ?? {};
    per.activeTimeUs += s.activeTime ?? 0;
    per.cpuTimeUs += s.cpuTime ?? 0;
    per.durationGbSeconds += s.duration ?? 0;
    per.inboundWebsocketMsgs += s.inboundWebsocketMsgCount ?? 0;
    per.outboundWebsocketMsgs += s.outboundWebsocketMsgCount ?? 0;
    per.rowsRead += s.rowsRead ?? 0;
    per.rowsWritten += s.rowsWritten ?? 0;
    per.storageReadUnits += s.storageReadUnits ?? 0;
    per.storageWriteUnits += s.storageWriteUnits ?? 0;
    per.storageDeletes += s.storageDeletes ?? 0;
    per.subrequests += s.subrequests ?? 0;
    per.exceededCpuErrors += s.exceededCpuErrors ?? 0;
    per.exceededMemoryErrors += s.exceededMemoryErrors ?? 0;
    per.fatalInternalErrors += s.fatalInternalErrors ?? 0;
    per.maxActiveWebsocketConnections = Math.max(per.maxActiveWebsocketConnections, r.max?.activeWebsocketConnections ?? 0);
    per.maxMemoryUsageBytes = Math.max(per.maxMemoryUsageBytes, r.max?.memoryUsageBytes ?? 0);
  }
  per.durationGbSeconds = Number(per.durationGbSeconds.toFixed(3));
  let sqlStoredBytesMax = 0;
  for (const r of sqlRows) sqlStoredBytesMax = Math.max(sqlStoredBytesMax, r.max?.storedBytes ?? 0);
  return { invocations: inv, periodic: per, sqlStoredBytesMax };
}

function summarizeZoneHttp(rows, metricRows) {
  const out = { requests: 0, responseBytes: 0, byCacheStatus: {}, byStatus: {} };
  for (const r of rows) {
    const cnt = r.count ?? 0;
    out.requests += cnt;
    out.responseBytes += r.sum?.edgeResponseBytes ?? 0;
    const cs = (r.dimensions?.cacheStatus || 'unknown').toLowerCase();
    out.byCacheStatus[cs] = (out.byCacheStatus[cs] ?? 0) + cnt;
    const st = String(r.dimensions?.edgeResponseStatus ?? 'unknown');
    out.byStatus[st] = (out.byStatus[st] ?? 0) + cnt;
  }
  const hits = (out.byCacheStatus.hit ?? 0) + (out.byCacheStatus.revalidated ?? 0) + (out.byCacheStatus.stale ?? 0);
  out.hitRatePct = out.requests ? Number(((hits / out.requests) * 100).toFixed(2)) : null;
  const events = Object.fromEntries(metricRows.map(r => [r.dimensions.clientRequestPath.slice('/api/metrics/'.length), r.count]));
  const recovered = events.reconnected ?? 0;
  out.clientMetrics = { events, reconnectSuccessRate: fmtPct(recovered, recovered + (events['reconnect-failed'] ?? 0)) };
  return out;
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# Cloudflare Metrics — ${report.worker} (${report.window})`);
  lines.push(`- **Generated**: ${report.generatedAt}`);
  lines.push(`- **Window**: ${report.start} → ${report.end}`);
  if (report.account) lines.push(`- **Account**: ${report.account.name} (\`${report.account.id}\`)`);
  if (report.zone) lines.push(`- **Zone**: ${report.zone.name} (\`${report.zone.id}\`, ${report.zone.plan})`);
  if (report.prodUrl) lines.push(`- **Origin**: ${report.prodUrl}`);
  lines.push('');

  lines.push('## 1. Deployment & Runtime Settings');
  if (report.deployment.error) {
    lines.push(`- Error: ${report.deployment.error}`);
  } else {
    const s = report.deployment.settings ?? {};
    lines.push(`- **Compatibility date**: \`${s.compatibility_date ?? '-'}\``);
    lines.push(`- **Observability**: \`${JSON.stringify(s.observability ?? null)}\``);
    lines.push(`- **Placement**: \`${JSON.stringify(s.placement ?? null)}\``);
    if (report.deployment.latest) {
      const d = report.deployment.latest;
      lines.push(`- **Latest deployment**: \`${d.id ?? '-'}\` at ${d.created_on ?? '-'} (source: ${d.source ?? '-'})`);
    }
    if (report.deployment.doNamespaces?.length) {
      lines.push(`- **DO namespaces**: ${report.deployment.doNamespaces.map((n) => `\`${n.class}\` (sqlite=${n.use_sqlite}, id=\`${n.id}\`)`).join(', ')}`);
    }
  }
  lines.push('');

  lines.push('## 2. Worker Invocations');
  if (report.workerAnalytics.error) {
    lines.push(`- Error: ${report.workerAnalytics.error}`);
  } else {
    const w = report.workerAnalytics;
    lines.push(`- **Requests**: ${fmtNum(w.requests)} | **Errors**: ${fmtNum(w.errors)} | **Subrequests**: ${fmtNum(w.subrequests)} | **Client disconnects**: ${fmtNum(w.clientDisconnects)}`);
    lines.push(`- **CPU time**: P50 ${fmtUs(w.cpuTimeP50Us)} / P99 ${fmtUs(w.cpuTimeP99Us)} (sum ${fmtUs(w.cpuTimeUsSum)})`);
    lines.push(`- **Wall time (includes open WebSockets)**: P50 ${fmtUs(w.wallTimeP50Us)} / P99 ${fmtUs(w.wallTimeP99Us)} | **Max memory**: ${fmtBytes(w.memoryMaxBytes)}`);
    lines.push(`- **By status**: \`${JSON.stringify(w.byStatus)}\` | **By event**: \`${JSON.stringify(w.byEventType)}\``);
  }
  lines.push('');

  lines.push('## 3. Worker Static Assets');
  if (report.assetsAnalytics.error) {
    lines.push(`- Error: ${report.assetsAnalytics.error}`);
  } else {
    const a = report.assetsAnalytics;
    lines.push(`- **Asset requests**: ${fmtNum(a.requests)} | **Cache hit rate**: ${a.hitRatePct != null ? `${a.hitRatePct}%` : '-'}`);
    lines.push(`- **By cacheStatus**: \`${JSON.stringify(a.byCacheStatus)}\``);
    lines.push(`- **By statusCode**: \`${JSON.stringify(a.byStatusCode)}\` | **By hostname**: \`${JSON.stringify(a.byHostname)}\``);
  }
  lines.push('');

  lines.push('## 4. Durable Objects & SQLite');
  if (report.durableObjects.error) {
    lines.push(`- Error: ${report.durableObjects.error}`);
  } else {
    const { invocations: di, periodic: dp, sqlStoredBytesMax } = report.durableObjects;
    lines.push(`- **DO invocations**: ${fmtNum(di.requests)} (errors: ${fmtNum(di.errors)}) | **By type**: \`${JSON.stringify(di.byType)}\` | **By status**: \`${JSON.stringify(di.byStatus)}\``);
    if (di.errors) lines.push(`- **Errors by status**: \`${JSON.stringify(di.errorsByStatus)}\``);
    for (const [type, t] of Object.entries(di.timingsByType)) {
      const label = type === 'http' ? 'HTTP (includes open WebSockets)' : type;
      lines.push(`- **${label}**: CPU P50 / P99 ${fmtUs(t.cpuTimeP50Us)} / ${fmtUs(t.cpuTimeP99Us)} | Wall P50 / P99 ${fmtUs(t.wallTimeP50Us)} / ${fmtUs(t.wallTimeP99Us)}`);
    }
    lines.push(`- **Duration**: ${dp.durationGbSeconds} GB-s | **Active time**: ${(dp.activeTimeUs / 1e6).toFixed(2)} s | **CPU sum**: ${fmtUs(dp.cpuTimeUs)}`);
    lines.push(`- **WebSockets**: in ${fmtNum(dp.inboundWebsocketMsgs)} / out ${fmtNum(dp.outboundWebsocketMsgs)} msgs | **Max concurrent**: ${fmtNum(dp.maxActiveWebsocketConnections)} | **Max mem**: ${fmtBytes(dp.maxMemoryUsageBytes)}`);
    if (!dp.inboundWebsocketMsgs && di.byType.hibernation) lines.push('- Inbound count is zero despite hibernation events. Player message volume is unknown.');
    lines.push(`- **SQLite**: rowsRead ${fmtNum(dp.rowsRead)} | rowsWritten ${fmtNum(dp.rowsWritten)} | maxStored ${fmtBytes(sqlStoredBytesMax)}`);
    lines.push(`- **KV/Storage units**: read ${fmtNum(dp.storageReadUnits)} | write ${fmtNum(dp.storageWriteUnits)} | deletes ${fmtNum(dp.storageDeletes)} | subrequests ${fmtNum(dp.subrequests)}`);
    if (dp.exceededCpuErrors || dp.exceededMemoryErrors || dp.fatalInternalErrors) {
      lines.push(`- **Fatal/Limit errors**: CPU=${dp.exceededCpuErrors}, Mem=${dp.exceededMemoryErrors}, Fatal=${dp.fatalInternalErrors}`);
    }
  }
  lines.push('');

  lines.push('## 5. Zone HTTP & Cache Config');
  if (report.zoneAnalytics?.error) {
    lines.push(`- HTTP analytics error: ${report.zoneAnalytics.error}`);
  } else if (report.zoneAnalytics) {
    const z = report.zoneAnalytics;
    lines.push(`- **Zone requests (${report.zoneHost})**: ${fmtNum(z.requests)} | **Edge bytes**: ${fmtBytes(z.responseBytes)} | **Hit rate**: ${z.hitRatePct != null ? `${z.hitRatePct}%` : '-'}`);
    lines.push(`- **Client reports (best effort)**: \`${JSON.stringify(z.clientMetrics.events)}\` | **Reconnect success among reported outcomes**: ${z.clientMetrics.reconnectSuccessRate}`);
    lines.push(`- **By cacheStatus**: \`${JSON.stringify(z.byCacheStatus)}\` | **By status**: \`${JSON.stringify(z.byStatus)}\``);
  }
  if (report.zoneConfig) {
    if (report.zoneConfig.settings) {
      lines.push(`- **Zone settings**: \`${JSON.stringify(report.zoneConfig.settings)}\``);
    }
    if (report.zoneConfig.cacheRules) {
      lines.push(`- **Cache rules**: ${report.zoneConfig.cacheRules.length ? report.zoneConfig.cacheRules.map((r) => `${r.description || r.id} (${r.enabled ? 'on' : 'off'})`).join(', ') : 'none'}`);
    }
  }
  lines.push('');

  if (report.webVitals) {
    const { error, count, quantiles } = report.webVitals;
    lines.push('## 6. Browser Web Vitals');
    if (error) lines.push(`- Query failed: ${error}`);
    else if (!count) lines.push(`- No Web Vitals samples for ${report.zoneHost} in this window.`);
    else {
      const { lcpUs, inpUs, cls } = quantiles ?? {};
      lines.push(`- **Events**: ${fmtNum(count)} | **P75**: LCP ${fmtUs(lcpUs < 0 ? null : lcpUs)} / INP ${fmtUs(inpUs < 0 ? null : inpUs)} / CLS ${cls == null || cls < 0 ? '-' : cls}`);
    }
    lines.push('');
  }

  if (report.probe?.length) {
    lines.push('## 7. Live HTTP Cache Probe');
    lines.push('| Path | Status | MIME | CF-Cache | Cache-Control | Encoding | Wire / Decoded | TTFB |');
    lines.push('| --- | ---: | --- | --- | --- | --- | --- | ---: |');
    for (const p of report.probe) {
      if (p.error) {
        lines.push(`| \`${p.path}\` | ERR | ${p.contentType ?? '-'} | - | ${p.error} | - | - | - |`);
      } else {
        const wire = p.contentLengthHeader != null ? fmtBytes(p.contentLengthHeader) : '-';
        lines.push(`| \`${p.path}\` | ${p.status} | \`${p.contentType}\` | \`${p.cfCacheStatus}\` | \`${p.cacheControl}\` | \`${p.contentEncoding}\` | ${wire} / ${fmtBytes(p.decodedBytes)} | ${p.ttfbMs} ms |`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function main() {
  loadLocalEnv();
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const token = process.env.CF_OBS_TOKEN || process.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    console.error('Missing CF_OBS_TOKEN (or CLOUDFLARE_API_TOKEN) in environment or .env.cf.local.');
    process.exit(1);
  }

  const prodUrl = opts.url || process.env.CF_PROD_URL || '';
  const prodHost = prodUrl ? new URL(prodUrl).hostname : null;
  const windowMs = parseWindowMs(opts.window);
  const now = new Date();
  const start = new Date(now.getTime() - windowMs).toISOString();
  const end = now.toISOString();

  // Resolve Account ID
  let account = null;
  const acctRes = await cfRest(token, '/accounts');
  if (acctRes.ok && acctRes.result?.length) {
    const wantedId = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
    account = (wantedId ? acctRes.result.find((a) => a.id === wantedId) : acctRes.result[0]) ?? acctRes.result[0];
    account = { id: account.id, name: account.name };
  } else if (process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID) {
    account = { id: process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID, name: '(from env)' };
  }
  if (!account) {
    console.error(`Failed to resolve Cloudflare account: ${acctRes.error ?? 'no accounts returned'}`);
    process.exit(1);
  }

  // Resolve Zone ID
  let zone = null;
  const zonesRes = await cfRest(token, '/zones');
  if (zonesRes.ok && zonesRes.result?.length) {
    const wantedZoneId = process.env.CF_ZONE_ID;
    const matched = wantedZoneId
      ? zonesRes.result.find((z) => z.id === wantedZoneId)
      : prodHost
        ? zonesRes.result.find((z) => prodHost === z.name || prodHost.endsWith(`.${z.name}`))
        : zonesRes.result[0];
    if (matched) zone = { id: matched.id, name: matched.name, plan: matched.plan?.name ?? '-' };
  } else if (process.env.CF_ZONE_ID) {
    zone = { id: process.env.CF_ZONE_ID, name: prodHost ?? '(from env)', plan: '-' };
  }

  // Fetch deployment settings, recent deployments, DO namespaces
  const [settingsRes, deploymentsRes, doNsRes] = await Promise.all([
    cfRest(token, `/accounts/${account.id}/workers/scripts/${opts.worker}/settings`),
    cfRest(token, `/accounts/${account.id}/workers/scripts/${opts.worker}/deployments`),
    cfRest(token, `/accounts/${account.id}/workers/durable_objects/namespaces`),
  ]);

  const workerDoNamespaces = (doNsRes.ok ? doNsRes.result : [])
    .filter((n) => n.script === opts.worker)
    .map((n) => ({ id: n.id, class: n.class, name: n.name, use_sqlite: Boolean(n.use_sqlite) }));
  const primaryDoNsId = workerDoNamespaces[0]?.id ?? null;

  const deployment = settingsRes.ok
    ? {
        settings: {
          compatibility_date: settingsRes.result?.compatibility_date,
          observability: settingsRes.result?.observability,
          placement: settingsRes.result?.placement,
          bindings: (settingsRes.result?.bindings ?? []).map((b) => ({ name: b.name, type: b.type })),
        },
        latest: deploymentsRes.ok ? (deploymentsRes.result?.deployments?.[0] ?? deploymentsRes.result?.[0] ?? null) : null,
        doNamespaces: workerDoNamespaces,
      }
    : { error: settingsRes.error };

  // GraphQL analytics queries (run independently so partial permission/plan limits don't block other metrics)
  const workerQ = `query($acct: String!, $script: String!, $start: Time!, $end: Time!) {
    viewer {
      accounts(filter: { accountTag: $acct }) {
        breakdown: workersInvocationsAdaptive(
          filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          dimensions { status eventType }
          sum { requests }
        }
        totals: workersInvocationsAdaptive(
          filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }
          limit: 1
        ) {
          sum { requests errors subrequests cpuTimeUs wallTime responseBodySize clientDisconnects }
          max { memoryUsageBytes }
          quantiles { cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99 }
        }
      }
    }
  }`;

  const assetsQ = `query($acct: String!, $script: String!, $start: Time!, $end: Time!) {
    viewer {
      accounts(filter: { accountTag: $acct }) {
        workersAssetsRequestsAdaptiveGroups(
          filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          dimensions { cacheStatus statusCode hostname }
          sum { requests }
        }
      }
    }
  }`;

  const doQ = `query($acct: String!, $script: String!, $ns: String, $start: Time!, $end: Time!) {
    viewer {
      accounts(filter: { accountTag: $acct }) {
        inv: durableObjectsInvocationsAdaptiveGroups(
          filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          dimensions { type status }
          sum { requests errors wallTime responseBodySize }
        }
        timings: durableObjectsInvocationsAdaptiveGroups(
          filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          dimensions { type }
          quantiles { cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99 }
        }
        per: durableObjectsPeriodicGroups(
          filter: { ${primaryDoNsId ? 'namespaceId: $ns, ' : ''}datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          sum {
            activeTime cpuTime duration
            inboundWebsocketMsgCount outboundWebsocketMsgCount
            rowsRead rowsWritten storageReadUnits storageWriteUnits storageDeletes subrequests
            exceededCpuErrors exceededMemoryErrors fatalInternalErrors
          }
          max { activeWebsocketConnections memoryUsageBytes }
        }
        sql: durableObjectsSqlStorageGroups(
          filter: { ${primaryDoNsId ? 'namespaceId: $ns, ' : ''}datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          max { storedBytes }
        }
      }
    }
  }`;

  const zoneHttpQ = `query($zone: String!, $host: String!, $start: Time!, $end: Time!) {
    viewer {
      zones(filter: { zoneTag: $zone }) {
        httpRequestsAdaptiveGroups(
          filter: { clientRequestHTTPHost: $host, datetime_geq: $start, datetime_leq: $end }
          limit: 500
        ) {
          count
          dimensions { cacheStatus edgeResponseStatus }
          sum { edgeResponseBytes }
        }
        clientMetrics: httpRequestsAdaptiveGroups(
          filter: { clientRequestHTTPHost: $host, clientRequestPath_like: "/api/metrics/%", edgeResponseStatus: 204, datetime_geq: $start, datetime_leq: $end }
          limit: 50
        ) {
          count
          dimensions { clientRequestPath }
        }
      }
    }
  }`;

  const vitalsQ = `query($acct: String!, $host: String!, $start: Time!, $end: Time!) {
    viewer {
      accounts(filter: { accountTag: $acct }) {
        vitals: rumWebVitalsEventsAdaptiveGroups(
          filter: { requestHost: $host, datetime_geq: $start, datetime_leq: $end }
          limit: 1
        ) {
          count
          quantiles { lcpUs: largestContentfulPaintP75 inpUs: interactionToNextPaintP75 cls: cumulativeLayoutShiftP75 }
        }
      }
    }
  }`;

  const zoneSettingsKeys = ['brotli', 'browser_cache_ttl', 'cache_level', 'early_hints', 'http3'];

  const [workerGql, assetsGql, doGql, zoneHttpGql, vitalsGql, zoneRulesRes, zoneSettingsList, probe] = await Promise.all([
    cfGraphQL(token, workerQ, { acct: account.id, script: opts.worker, start, end }),
    cfGraphQL(token, assetsQ, { acct: account.id, script: opts.worker, start, end }),
    cfGraphQL(token, doQ, { acct: account.id, script: opts.worker, ns: primaryDoNsId, start, end }),
    zone && prodHost ? cfGraphQL(token, zoneHttpQ, { zone: zone.id, host: prodHost, start, end }) : Promise.resolve(null),
    prodHost ? cfGraphQL(token, vitalsQ, { acct: account.id, host: prodHost, start, end }) : null,
    zone ? cfRest(token, `/zones/${zone.id}/rulesets/phases/http_request_cache_settings/entrypoint`) : Promise.resolve(null),
    zone
      ? Promise.all(zoneSettingsKeys.map((k) => cfRest(token, `/zones/${zone.id}/settings/${k}`).then((r) => [k, r.ok ? r.result?.value : null])))
      : Promise.resolve(null),
    opts.probe && prodUrl ? runLiveProbe(prodUrl) : Promise.resolve([]),
  ]);

  const workerAnalytics = workerGql.ok
    ? summarizeWorkerInvocations(workerGql.data?.viewer?.accounts?.[0])
    : { error: workerGql.error };

  const assetsAnalytics = assetsGql.ok
    ? summarizeAssets(assetsGql.data?.viewer?.accounts?.[0]?.workersAssetsRequestsAdaptiveGroups ?? [])
    : { error: assetsGql.error };

  const durableObjects = doGql.ok
    ? summarizeDO(
        doGql.data?.viewer?.accounts?.[0]?.inv ?? [],
        doGql.data?.viewer?.accounts?.[0]?.timings ?? [],
        doGql.data?.viewer?.accounts?.[0]?.per ?? [],
        doGql.data?.viewer?.accounts?.[0]?.sql ?? [],
      )
    : { error: doGql.error };

  const zoneAnalytics = zoneHttpGql
    ? zoneHttpGql.ok
      ? summarizeZoneHttp(zoneHttpGql.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups ?? [], zoneHttpGql.data?.viewer?.zones?.[0]?.clientMetrics ?? [])
      : { error: zoneHttpGql.error }
    : null;

  const zoneConfig = zone
    ? {
        settings: zoneSettingsList ? Object.fromEntries(zoneSettingsList.filter(([, v]) => v !== null)) : null,
        cacheRules: zoneRulesRes?.ok ? (zoneRulesRes.result?.rules ?? []).map((r) => ({ id: r.id, description: r.description, enabled: r.enabled })) : [],
      }
    : null;

  const report = {
    generatedAt: now.toISOString(),
    worker: opts.worker,
    window: opts.window,
    start,
    end,
    account,
    zone,
    zoneHost: prodHost,
    prodUrl,
    deployment,
    workerAnalytics,
    assetsAnalytics,
    durableObjects,
    zoneAnalytics,
    webVitals: !vitalsGql ? null : vitalsGql.ok
      ? vitalsGql.data.viewer.accounts[0]?.vitals[0] ?? { count: 0 }
      : { error: vitalsGql.error },
    zoneConfig,
    probe,
  };

  const md = renderMarkdown(report);
  fs.mkdirSync(opts.out, { recursive: true });
  fs.writeFileSync(path.join(opts.out, 'metrics.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(opts.out, 'metrics.md'), md);

  console.log(opts.json ? JSON.stringify(report, null, 2) : md);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
