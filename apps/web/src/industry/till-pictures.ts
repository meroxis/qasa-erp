import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/**
 * "3D pictures" on the till (Settings → Sales and point of sale, and the till's own More menu): on or off on this PC
 * only, on until somebody turns it off. Kept in this browser, like the other choices of a single till.
 */
export const PICTURES_3D_KEY = 'qasa.pos.pictures3d';

const store = (): Storage | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
const listeners = new Set<() => void>();
/** the choice of this visit where the browser keeps nothing */
let visit: boolean | null = null;

export function pictures3d(from: Pick<Storage, 'getItem'> | null = store()): boolean {
  if (visit !== null) return visit;
  try { return from?.getItem(PICTURES_3D_KEY) !== 'off'; } catch { return true; }
}

export function setPictures3d(on: boolean, to: Pick<Storage, 'setItem'> | null = store()): void {
  visit = null;
  try { if (to) to.setItem(PICTURES_3D_KEY, on ? 'on' : 'off'); else visit = on; } catch { visit = on; }
  listeners.forEach((l) => l());
}

export function usePictures3d(): boolean {
  return useSyncExternalStore((onChange) => {
    // another window of this browser changed it
    const other = (e: StorageEvent) => { if (e.key === PICTURES_3D_KEY) onChange(); };
    listeners.add(onChange);
    window.addEventListener('storage', other);
    return () => { listeners.delete(onChange); window.removeEventListener('storage', other); };
  }, () => pictures3d(), () => true);
}

/* ---------- leaning towards the mouse ---------- */

/** How far a product leans, in degrees, with the pointer at (x, y) of its tile, 0 to 1 each. */
export function leanAt(x: number, y: number): { rx: number; ry: number } {
  const at = (v: number) => Math.min(1, Math.max(0, v)) - 0.5;
  return { rx: Math.round(-at(y) * 220) / 10, ry: Math.round(at(x) * 400) / 10 };
}

interface DesktopGraphics { getGraphics?(): Promise<{ running: boolean }> }

let graphics: Promise<boolean> | null = null;
/**
 * Whether the window is drawn by the graphics card: what the Windows app says (Settings → Display → Use graphics
 * acceleration), else what the browser gives a 3D drawing without a slow one. Asked once.
 */
function graphicsOn(): Promise<boolean> {
  graphics ??= (async () => {
    const desktop = (window as unknown as { qasaDesktop?: DesktopGraphics }).qasaDesktop;
    try {
      if (desktop?.getGraphics) return (await desktop.getGraphics()).running;
      const gl = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true });
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return !!gl;
    } catch {
      return false;
    }
  })();
  return graphics;
}

/**
 * Lets the products of a grid lean towards the mouse: one listener for the whole grid, at most once a frame, and only
 * the tile under the pointer changes. Only with a mouse, with graphics acceleration, and where less motion was not
 * asked for; answers whether they lean (pos-lean on the grid).
 */
export function useLean(grid: RefObject<HTMLElement | null>, on: boolean): boolean {
  const [leans, setLeans] = useState(false);
  useEffect(() => {
    if (!on || !window.matchMedia) { setLeans(false); return; }
    const mouse = window.matchMedia('(hover: hover) and (pointer: fine)');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let live = true;
    const decide = () => {
      if (!mouse.matches || still.matches) { setLeans(false); return; }
      void graphicsOn().then((yes) => { if (live) setLeans(yes && mouse.matches && !still.matches); });
    };
    // after the till has opened: asking the browser for its graphics takes a moment
    const later = window.setTimeout(decide, 1200);
    mouse.addEventListener('change', decide);
    still.addEventListener('change', decide);
    return () => { live = false; window.clearTimeout(later); mouse.removeEventListener('change', decide); still.removeEventListener('change', decide); };
  }, [on]);

  useEffect(() => {
    const el = grid.current;
    if (!leans || !el) return;
    let tile: HTMLElement | null = null;
    let at = { x: 0, y: 0 };
    let frame = 0;
    const straighten = () => { tile?.style.removeProperty('--rx'); tile?.style.removeProperty('--ry'); tile = null; };
    const draw = () => {
      frame = 0;
      if (!tile) return;
      const box = tile.getBoundingClientRect();
      const { rx, ry } = leanAt((at.x - box.left) / box.width, (at.y - box.top) / box.height);
      tile.style.setProperty('--rx', `${rx}deg`);
      tile.style.setProperty('--ry', `${ry}deg`);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const over = (e.target as Element).closest<HTMLElement>('.pos-tile');
      if (over !== tile) { straighten(); tile = over; }
      at = { x: e.clientX, y: e.clientY };
      if (tile && !frame) frame = requestAnimationFrame(draw);
    };
    el.addEventListener('pointermove', move, { passive: true });
    el.addEventListener('pointerleave', straighten);
    return () => { cancelAnimationFrame(frame); straighten(); el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', straighten); };
  }, [leans, grid]);
  return leans;
}
