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
/**
 * Numbers in groups ("0770 555 0102", "04465 33450") or with a plus before them. They read from the left everywhere, but
 * a line from the right puts the groups the other way round: a customer saved under a phone number showed another one.
 */
const GROUPS = /[\d\u0660-\u0669\u06F0-\u06F9]\S*\s+\S*[\d\u0660-\u0669\u06F0-\u06F9]|\+[\d\u0660-\u0669\u06F0-\u06F9]/;

/** The side a text begins from: by its first letter, or null when it has none. */
function sideOf(text: string): 'right' | 'left' | null {
  const plain = text.replace(ISOLATED, '');
  const r = plain.search(RIGHT);
  const l = plain.search(LEFT);
  return r < 0 ? (l < 0 ? null : 'left') : l < 0 || r < l ? 'right' : 'left';
}

/** Nothing but numbers in groups. */
const isGroups = (text: string) => sideOf(text) === null && GROUPS.test(text.replace(ISOLATED, ''));
/** The digits ٠–٩ count as letters written from the right: a mark before each space holds their groups in order. */
const steady = (text: string) => (isGroups(text) ? text.replace(/([\u0660-\u0669])(?=\s)/g, '$1\u200E') : text);

/**
 * A phone number (or another long one that begins with a nought) in the middle of Arabic words: its groups would go the
 * other way round behind them. Numbers that only stand beside each other ("330 24") stay in the order they are read, and
 * an amount, a date or a time behind the number is no part of it.
 */
const PHONE = /(^|[^\d\u0660-\u0669\u06F0-\u06F9.,])([+0\u0660\u06F0][\d\u0660-\u0669\u06F0-\u06F9]{2,}(?:[ \u00A0-][\d\u0660-\u0669\u06F0-\u06F9]{2,})+)(?![\d\u0660-\u0669\u06F0-\u06F9]|[.,:\u066B\u066C][\d\u0660-\u0669\u06F0-\u06F9]|\/[\d\u0660-\u0669\u06F0-\u06F9]+\/)/g;
const withPhones = (text: string) => (RIGHT.test(text)
  ? text.replace(PHONE, (all, before: string, number: string) => (number.replace(/[ \u00A0+-]/g, '').length < 7 ? all : `${before}\u2066${steady(number)}\u2069`))
  : text);

/** "Main → Shop" as the app's language reads it: an arrow isn't turned round by the text it stands in, whatever the names are in. */
export const fromTo = (from: string, to: string, rtl: boolean): string => (rtl ? `\u2067${from} ← ${to}\u2069` : `\u2066${from} → ${to}\u2069`);

/** The text with the marks (they aren't drawn) that lay each of its lines out as an app in this direction reads it. */
export function directed(text: string, rtl: boolean): string {
  const app = rtl ? 'right' : 'left';
  const mark = rtl ? '\u200F' : '\u200E';
  const alone = (part: string) => `${rtl ? '\u2066' : '\u2067'}${part}\u2069`;
  const lines = text.split('\n');
  return lines.map((written) => {
    const parts = written.split(BETWEEN).map((part) => withPhones(steady(part)));
    const line = parts.join(BETWEEN);
    if (parts.length > 1) {
      // (a part of nothing but digits reads from the left in every language; one of both scripts from the right in an app
      // that does, as it does on its own below)
      const turned = (part: string) => !(rtl && RIGHT.test(part)) && (sideOf(part) ?? 'left') !== app;
      return (sideOf(line) ?? app) !== app || parts.some((part) => (sideOf(part) !== null || isGroups(part)) && turned(part)) ? mark + parts.map((part) => (turned(part) ? alone(part) : part)).join(BETWEEN) : line;
    }
    if (isGroups(written)) return rtl ? mark + alone(line) : line;
    const side = sideOf(line);
    if ((side ?? 'left') === app || !line.trim()) return line;
    if (rtl && side && RIGHT.test(line)) return mark + line;
    // several lines start on one side, whatever each begins with
    return lines.length > 1 ? mark + alone(line) : line;
  }).join('\n');
}
