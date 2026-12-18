import { CODE_RE, PLAYER_ID_RE } from '../shared/protocol';
import { CLIENT_METRICS } from '../shared/metrics';
import { CREATE_ROOM_CODE_HEADER, CREATE_ROOM_DEV_HEADER, type Env } from './room';

export { Room } from './room';

const randomCode = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));

function forwardRoomRequest(req: Request, create?: { code: string; dev: boolean }) {
  const headers = new Headers(req.headers);
  headers.delete(CREATE_ROOM_CODE_HEADER);
  headers.delete(CREATE_ROOM_DEV_HEADER);
  if (create) {
    headers.set(CREATE_ROOM_CODE_HEADER, create.code);
    if (create.dev) headers.set(CREATE_ROOM_DEV_HEADER, '1');
  }
  return new Request(req.url, { method: req.method, headers });
}

export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    if (req.method === 'POST' && CLIENT_METRICS.some((event) => url.pathname === `/api/metrics/${event}`)) {
      if (req.headers.get('Origin') !== url.origin) return new Response(null, { status: 403 });
      const { success } = await env.LIMITER.limit({ key: 'metrics:' + (req.headers.get('CF-Connecting-IP') ?? '') });
      if (!success) return new Response(null, { status: 429 });
      const duration = req.headers.get('X-AW-Duration-Ms');
      if (duration && /^\d{1,8}$/.test(duration)) console.info({ event: url.pathname, durationMs: Number(duration) });
      return new Response(null, { status: 204 });
    }
    if (url.pathname !== '/api/ws') return new Response('not-found', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket-required', { status: 426 });

    // A browser always names the page that opens a socket: only this site's own page may (the page and this API are one Worker), not another site's, nor a script that names none.
    if (req.headers.get('Origin') !== url.origin) return new Response('forbidden', { status: 403 });

    // Past here an object is woken, and billed for it (requests, writes, an alarm): a bad id is turned away before that, and one address may open only so many sockets a minute (to create, to join, or to probe a code: all alike).
    if (!PLAYER_ID_RE.test(url.searchParams.get('pid') ?? '')) return new Response('invalid-player-id', { status: 400 });
    const { success } = await env.LIMITER.limit({ key: req.headers.get('CF-Connecting-IP') ?? '' });
    if (!success) return new Response('rate-limited', { status: 429 });

    // Joining: the room is its code. Creating: draw codes until a free object claims it and upgrades in one fetch.
    const code = url.searchParams.get('code');
    if (code || url.searchParams.get('spectate') === '1') {
      return code && CODE_RE.test(code) ? env.ROOM.getByName(code).fetch(forwardRoomRequest(req)) : new Response('invalid-room-code', { status: 400 });
    }
    const dev = url.searchParams.get('dev') === '1';
    for (let k = 0; k < 8; k++) {
      const fresh = randomCode(), room = env.ROOM.getByName(fresh);
      const res = await room.fetch(forwardRoomRequest(req, { code: fresh, dev }));
      if (res.status !== 409) return res;
    }
    return new Response('busy', { status: 503 });
  },
} satisfies ExportedHandler<Env>;
