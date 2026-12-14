export const CLIENT_METRICS = ['joined', 'join-failed', 'leave', 'heartbeat-timeout', 'reconnected', 'reconnect-failed'] as const;
export type ClientMetric = typeof CLIENT_METRICS[number];
