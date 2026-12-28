import { useEffect, useState } from 'react';

/**
 * Something a screen reads from the office: loading (for the skeleton), the answer, or the error (for the retry), and
 * reload() for pull to refresh. set() is for an answer to a change that already holds the whole thing. `deps` are plain
 * values (ids, a period); a change loads again (the last answer stays until then). An answer that arrives after the
 * screen has gone, or after a newer request, is dropped. `last`: what was read before (office-cache.ts), shown
 * at once while it is read again, and as long as the office can't be reached.
 */
export function useLoad<T>(load: () => Promise<T>, deps: readonly (string | number | boolean | null | undefined)[], last?: T): {
  data: T | undefined; error: unknown; loading: boolean; refreshing: boolean; reload(): void; set(value: T): void;
} {
  const [data, setData] = useState<T | undefined>(last);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(last === undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const key = JSON.stringify(deps);
  useEffect(() => {
    let live = true;
    load().then(
      (value) => { if (live) { setData(value); setError(null); } },
      (e: unknown) => { if (live) setError(e); }
    ).finally(() => {
      if (!live) return;
      setLoading(false);
      setRefreshing(false);
    });
    return () => { live = false; };
    // loaded again when the values it depends on change (key) or on reload (tick), not for a new function each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return { data, error, loading, refreshing, reload: () => { setRefreshing(true); setTick((n) => n + 1); }, set: (value) => { setData(value); setError(null); } };
}
