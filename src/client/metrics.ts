import type { ClientMetric } from '../shared/metrics';

// Delivery is best effort. A lost connection can leave the entire tab offline.
export function reportMetric(event: ClientMetric, durationMs?: number) {
  if (!import.meta.env.PROD) return;
  const send = () => {
    void fetch(`/api/metrics/${event}`, {
      method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'origin',
      headers: durationMs === undefined ? {} : { 'X-AW-Duration-Ms': String(Math.round(durationMs)) },
    }).catch(() => {});
  };
  if (navigator.onLine) send();
  else window.addEventListener('online', send, { once: true });
}
