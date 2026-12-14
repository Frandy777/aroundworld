export const CLIENT_METRICS = [
  'joined', 'join-failed', 'leave', 'heartbeat-timeout', 'reconnected', 'reconnect-failed',
  'board-ready', 'board-incomplete', 'model-fallback',
] as const;
export type ClientMetric = typeof CLIENT_METRICS[number];
