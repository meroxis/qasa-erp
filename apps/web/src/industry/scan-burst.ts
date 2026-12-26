/**
 * A scanner that types into a box meant for words (2.0.3). A USB scanner is a keyboard: wherever the cursor is, its
 * code goes there, a few milliseconds a key, with Enter right behind it. Nobody types three keys and Enter that fast,
 * so such a run is a scan whatever it looks like: a barcode the shop made itself, a short number, letters and digits.
 */

/** The longest time between two keys of a scanner (a slow one takes some 30 ms; a quick typist rarely less than 60). */
const KEY_MS = 50;
const LEAST_KEYS = 3;

export interface TypedKey { key: string; timeStamp: number; repeat?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }

export class ScanBurst {
  private text = '';
  private last = -Infinity;

  /** Every key pressed in the box, in order. The scanned code when this key is the Enter that ends a scan, else null. */
  key(e: TypedKey): string | null {
    const quick = e.timeStamp - this.last <= KEY_MS;
    if (e.key === 'Enter') {
      const code = quick && !e.repeat && this.text.length >= LEAST_KEYS ? this.text.trim() : '';
      this.text = '';
      this.last = -Infinity;
      return code || null;
    }
    // Shift comes between a scanner's capital letters: it is no key of the code and breaks nothing
    if (e.key === 'Shift') return null;
    if (e.key.length !== 1 || e.repeat || e.ctrlKey || e.altKey || e.metaKey) { this.text = ''; this.last = -Infinity; return null; }
    this.text = quick ? this.text + e.key : e.key;
    this.last = e.timeStamp;
    return null;
  }
}
