/**
 * Where a text written in the Arabic font has something that font lacks: Noto Sans Arabic has no Latin letter, digit or
 * ASCII sign at all, so Android draws them in its own regular font, thin beside bold Arabic. The text is cut into
 * stretches for Txt (ui.tsx), which draws the Latin ones in the app's Latin font of the same weight.
 */
export interface Run {
  text: string;
  latin: boolean;
}

/** What the Arabic font draws: the script's letters, marks, digits and signs. */
export const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u0870-\u08FF\uFB50-\uFDFF\uFE70-\uFEFE]/;
/** Nothing to draw: spaces, joiners and the direction marks (ltr() in i18n.ts puts them round a number). */
const UNSEEN = '[\\s\\u00A0\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u2069\\uFEFF]*';
const EDGES = new RegExp(`^(${UNSEEN})(.*?)(${UNSEEN})$`, 's');

/**
 * The stretches of a text, in its own order; put together again they are the text, character for character. What stands
 * between two Latin parts stays with them ("0750 445 1290", "INV-2026-0005", "146,500"), and the spaces and marks at the
 * edges stay outside.
 */
export function latinRuns(text: string): Run[] {
  const runs: Run[] = [];
  const add = (part: string, latin: boolean) => {
    if (!part) return;
    const last = runs[runs.length - 1];
    if (last && last.latin === latin) last.text += part;
    else runs.push({ text: part, latin });
  };
  let from = 0;
  const other = (to: number) => {
    const [, before = '', inner = '', after = ''] = EDGES.exec(text.slice(from, to)) ?? [];
    add(before, false);
    add(inner, true);
    add(after, false);
  };
  for (let i = 0; i < text.length; i++) {
    if (!ARABIC.test(text[i]!)) continue;
    other(i);
    add(text[i]!, false);
    from = i + 1;
  }
  other(text.length);
  return runs;
}
