import { useEffect, useState } from 'react';
const ttl = 120_000;
const cache = new Map<string, { until: number; task: Promise<unknown> }>();
let identity = '';
const channel = 'telefluxo:executive-update';
export function invalidateExecutive() {
  cache.clear();
  window.dispatchEvent(new Event(channel));
}
export function manualUpdated() {
  invalidateExecutive();
  try {
    localStorage.setItem(channel, String(Date.now()));
  } catch {
    /* Navegação privada */
  }
}
window.addEventListener('storage', (e) => {
  if (e.key === channel) invalidateExecutive();
});
export function useExecutiveRevision() {
  const [revision, set] = useState(0);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) set((v) => v + 1);
    };
    const timer = setInterval(update, ttl);
    window.addEventListener(channel, update);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      window.removeEventListener(channel, update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return revision;
}
export function cached<T>(
  user: string,
  key: string,
  load: () => Promise<T>,
  valid: (value: T) => boolean = () => true,
): Promise<T> {
  const scope = JSON.stringify([user, sessionStorage.getItem('telefluxo_metas_token')]);
  if (identity !== scope) {
    cache.clear();
    identity = scope;
  }
  const now = Date.now();
  for (const [id, item] of cache) if (item.until <= now) cache.delete(id);
  const current = cache.get(key);
  if (current) return current.task as Promise<T>;
  while (cache.size >= 12) cache.delete(cache.keys().next().value!);
  const task = load();
  cache.set(key, { task, until: now + ttl });
  const drop = () => {
    if (cache.get(key)?.task === task) cache.delete(key);
  };
  task.then((v) => {
    if (!valid(v)) drop();
  }, drop);
  return task;
}
