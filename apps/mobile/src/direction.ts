/**
 * Which way a line reads. Android lays a line out by its first letter, whatever the app's language: a dish's note in
 * Arabic before its price turned the whole line round in English ("IQD 24,000 · بدون بصل"), and a line that begins with a
 * Latin name read from the left in Arabic. What a screen puts together of several parts ("note · price") goes in the
 * app's own direction, each part keeping its own. A name or a text on its own keeps the direction it begins with, except
 * that an Arabic or Kurdish screen reads a text of both scripts from the right.
 */
const RIGHT = /[\u200F\u0590-\u065F\u066E-\u06EF\u06FA-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
// (× and ÷ stand among the Latin letters and are none)
const LEFT = /[\u200EA-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u0370-\u058F]/;
/** What stands in marks of its own already (ltr() in i18n.ts): it says nothing about the line. */
const ISOLATED = /[\u2066-\u2068][^\u2069]*\u2069/g;
const BETWEEN = ' · ';

/** The side a text begins from: by its first letter, or null when it has none. */
function sideOf(text: string): 'right' | 'left' | null {
  const plain = text.replace(ISOLATED, '');
  const r = plain.search(RIGHT);
  const l = plain.search(LEFT);
  return r < 0 ? (l < 0 ? null : 'left') : l < 0 || r < l ? 'right' : 'left';
}

/** "Main → Shop" as the app's language reads it: an arrow isn't turned round by the text it stands in, whatever the names are in. */
export const fromTo = (from: string, to: string, rtl: boolean): string => (rtl ? `\u2067${from} ← ${to}\u2069` : `\u2066${from} → ${to}\u2069`);

/** The text with the marks (they aren't drawn) that lay each of its lines out as an app in this direction reads it. */
export function directed(text: string, rtl: boolean): string {
  const app = rtl ? 'right' : 'left';
  const mark = rtl ? '\u200F' : '\u200E';
  const alone = (part: string) => `${rtl ? '\u2066' : '\u2067'}${part}\u2069`;
  const lines = text.split('\n');
  return lines.map((line) => {
    const parts = line.split(BETWEEN);
    if (parts.length > 1) {
      // (a part of nothing but digits reads from the left in every language; one of both scripts from the right in an app
      // that does, as it does on its own below)
      const turned = (part: string) => !(rtl && RIGHT.test(part)) && (sideOf(part) ?? 'left') !== app;
      return (sideOf(line) ?? app) !== app || parts.some((part) => sideOf(part) !== null && turned(part)) ? mark + parts.map((part) => (turned(part) ? alone(part) : part)).join(BETWEEN) : line;
    }
    const side = sideOf(line);
    if ((side ?? 'left') === app || !line.trim()) return line;
    if (rtl && side && RIGHT.test(line)) return mark + line;
    // several lines start on one side, whatever each begins with
    return lines.length > 1 ? mark + alone(line) : line;
  }).join('\n');
}
