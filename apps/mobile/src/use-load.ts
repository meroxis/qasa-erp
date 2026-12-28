import { useEffect, useRef, useState } from 'react';
import { LinkError } from './link';
import { useApp } from './ui';

/**
 * How often the link came back while something was `missing` (it could not be read): among the values a reading depends
 * on, it is asked for again by itself, and "Not connected" doesn't stay on a page that is connected.
 */
export function useBackOnline(missing: boolean): number {
  const { state } = useApp();
  const [times, setTimes] = useState(0);
  useEffect(() => {
    if (missing && state === 'online') setTimes((n) => n + 1);
    // (when the link changes: what the office itself refuses is not asked for again and again)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  return times;
}

/**
 * Something a screen reads from the office: loading (for the skeleton), the answer, or the error (for the retry), and
 * reload() for pull to refresh, or to try again (loading, when nothing was read yet). set() is for an answer to a change
 * that already holds the whole thing. `deps` are plain values (ids, a period); a change loads again (the last answer
 * stays until then). An answer that arrives after the screen has gone, or after a newer request, is dropped. `last`:
 * what was read before (office-cache.ts), shown at once while it is read again, and as long as the office can't be
 * reached. What couldn't be read is read again when the link is back; but an answer that took too long closed the link
 * itself, so after the second of those it waits for the person.
 */
export function useLoad<T>(load: () => Promise<T>, deps: readonly (string | number | boolean | null | undefined)[], last?: T): {
  data: T | undefined; error: unknown; loading: boolean; refreshing: boolean; reload(): void; set(value: T): void;
} {
  const [data, setData] = useState<T | undefined>(last);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(last === undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const { state } = useApp();
  const key = JSON.stringify(deps);
  const slow = useRef({ key, times: 0 });
  // (reload() may be an old drawing's: a page that reads itself again every ten seconds keeps the first one)
  const read = useRef(false);
  read.current = data !== undefined;
  const back = useBackOnline(!!error && slow.current.times < 2);
  useEffect(() => {
    let live = true;
    if (slow.current.key !== key) slow.current = { key, times: 0 };
    // (an office that couldn't be found ends in the same word: that is no slow answer)
    const linked = state === 'online';
    load().then(
      (value) => { if (live) { slow.current.times = 0; setData(value); setError(null); } },
      (e: unknown) => { if (live) { if (linked && e instanceof LinkError && e.code === 'timeout') slow.current.times++; setError(e); } }
    ).finally(() => {
      if (!live) return;
      setLoading(false);
      setRefreshing(false);
    });
    return () => { live = false; };
    // loaded again when the values it depends on change (key), on reload (tick) or when the link is back, not for a new
    // function each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, back]);
  return { data, error, loading, refreshing, reload: () => { slow.current.times = 0; if (read.current) setRefreshing(true); else setLoading(true); setTick((n) => n + 1); }, set: (value) => { setData(value); setError(null); } };
}
