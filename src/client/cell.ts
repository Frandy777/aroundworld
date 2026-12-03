import { useSyncExternalStore } from 'react';

// ---- Cells: one observable value, read in components with useCell ----
export interface Cell<T> { get(): T; set(v: T): void; sub(f: () => void): () => void }
export function cell<T>(v: T): Cell<T> {
  const subs = new Set<() => void>();
  return { get: () => v, set(n) { if (n !== v) { v = n; subs.forEach((f) => f()); } }, sub: (f) => (subs.add(f), () => void subs.delete(f)) };
}
export const useCell = <T,>(c: Cell<T>) => useSyncExternalStore(c.sub, c.get);
