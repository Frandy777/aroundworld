# Cloudflare metrics

Run `npm run cf:metrics -- --window=24h` with `CF_OBS_TOKEN` and `CF_PROD_URL` in the shell or the ignored `.env.cf.local`. Reports go to `/tmp/aw-cf/`. Use `--no-probe` to skip public GETs, which contribute to the next traffic window.

## Reading the report

Worker and Room HTTP wall times include the lifetime of open sockets. Use the Room hibernation and alarm rows for event processing. Check the error statuses separately from disconnects. Room logs record `ws-close` with the close code and spectator flag.

Production clients send same-origin POSTs to fixed paths under `/api/metrics/`. These calls add Worker requests but never open a room. The report counts HTTP 204 responses in zone analytics. Offline tabs can close before delivery. Treat the counts as estimates.

- `joined` and `join-failed` describe the initial attempt. A room snapshot confirms entry.
- `heartbeat-timeout` records a missed response. `leave` records an explicit exit.
- Reconnect success divides `reconnected` by the sum of `reconnected` and `reconnect-failed`. Multiple attempts before one outcome count once.
- `board-ready` measures navigation through model loading and board rebuild. `board-incomplete` means some models were unavailable. `model-fallback` counts each page once when it starts fetching missing raw GLBs after pack loading, including unsupported streams and individual parse failures. A successful pack retry alone does not count.

In Workers Logs, group the structured events by `event` and inspect `durationMs` for board loads, joins and reconnect outcomes. These events contain no player or room identifiers. Keep query string redaction on.

## Browser and asset data

The Web Vitals section reads Cloudflare Web Analytics for the production hostname. It requires [Web Analytics](https://developers.cloudflare.com/web-analytics/get-started/) with the browser beacon enabled for that hostname. Automatic injection on a proxied hostname avoids embedding a site token in the build. The game reports above work independently.

Production builds ship GLB models in four domain-grouped, content-addressed `.bin.gz` packs under `/assets/` and inline the small shared PNG textures. The browser preloads, streams, and decompresses the packs with `DecompressionStream`, so an empty HTTP Content-Encoding is expected. Only immutable files belong under `/assets/` and `/fonts/alimama-fangyuan/`. Give modified font shards new names and update the matching CSS URLs.

The live probe discovers model packs and lazy font stylesheets from deployed HTML and JavaScript. It samples one WOFF2 per stylesheet, preferring CJK, and flags HTTP errors, unexpected HTML responses and incorrect WOFF2 MIME types as `ERR`. A missing asset can otherwise look like a successful cache hit when the site serves the SPA index.
