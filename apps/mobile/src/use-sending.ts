import { useEffect, useRef, useState } from 'react';

/** One way to the office: whether something is on it, which button sent it, and the screens to draw when that changes. */
interface Way { going: boolean; doing: string | null; screens: Set<() => void> }
const newWay = (): Way => ({ going: false, doing: null, screens: new Set() });
/** The ways of the lists the app keeps while it runs (the cart, the count, the transfer): the same one on every visit. */
const listWays = new Map<string, Way>();
function wayOf(list: string): Way {
  const way = listWays.get(list) ?? newWay();
  listWays.set(list, way);
  return way;
}

/**
 * What a screen sends to the office, one at a time. The busy state reaches the buttons only when the screen is drawn
 * again, so two taps a few milliseconds apart both got through and each made a change with a key of its own (two draft
 * sales, a piece counted twice). Here the first tap closes the way at once, and whatever is tapped until it is done is
 * dropped. The way opens again once the screen is drawn with what the sending changed, so a tap in between never sends
 * a list again that has just gone. A try that got no answer keeps its key for the next one, where each screen holds it.
 *
 * `list` names a list that outlives its screen: a screen left while its list is on the way and opened again is still
 * busy, and doesn't send the same list a second time.
 *
 * `busy` is for the button; `doing` says which one, on a screen with several.
 */
export function useSending<W extends string = 'send'>(list?: string): {
  busy: boolean; doing: W | 'send' | null; sending(work: () => Promise<void>, what?: W): Promise<void>;
} {
  const own = useRef<Way | null>(null);
  const way = list ? wayOf(list) : (own.current ??= newWay());
  const doing = way.doing as W | 'send' | null;
  const [drawn, setDrawn] = useState<object | null>(null);
  useEffect(() => {
    const draw = () => setDrawn({});
    way.screens.add(draw);
    // (done between this drawing and now)
    if (way.doing !== doing) draw();
    return () => { way.screens.delete(draw); };
  }, [way]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!way.doing) way.going = false; }, [way, drawn]);
  const now = (what: string | null) => { way.doing = what; for (const draw of way.screens) draw(); };
  return {
    busy: !!doing,
    doing,
    async sending(work, what) {
      if (way.going) return;
      way.going = true;
      now(what ?? 'send');
      try {
        await work();
      } finally {
        now(null);
      }
    }
  };
}
