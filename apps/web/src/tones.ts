import type { Key } from './i18n.ts';

/**
 * The quiet colours an icon may have. What each one says is the same on every screen; the colours themselves, for the
 * light and the dark theme, are in styles.css (--tone-green …), each at least 3:1 on every surface it is used on.
 *
 * In a button or a menu entry: green adds or confirms, blue opens or changes, teal takes out (prints, exports, sends),
 * amber is money paid out, a wait or a credit, violet is a tool or a setting, orange buys, and grey says nothing. Red is
 * kept for removing, for returning and for what is wrong.
 */
export type Tone = 'green' | 'blue' | 'teal' | 'red' | 'amber' | 'orange' | 'violet' | 'rose' | 'grey';

/**
 * What an icon's name says (components.tsx Icon). A picture of a thing (a customer, a truck, a box) has the tone of its
 * group in the menu. An icon that is not here (the chevrons, the logo's coins) has no tone and stays as quiet as the text.
 */
export const ICON_TONES: Readonly<Record<string, Tone>> = {
  plus: 'green', check: 'green', trend: 'green', contact: 'green', bell: 'green',
  edit: 'blue', doc: 'blue', invoice: 'blue', receipt: 'blue', book: 'blue', search: 'blue', globe: 'blue', cal: 'blue', home: 'blue', clipboard: 'blue', inbox: 'blue', circle: 'blue', picture: 'blue',
  printer: 'teal', download: 'teal', upload: 'teal', mail: 'teal', phone: 'teal', chart: 'teal', scale: 'teal', sun: 'teal',
  x: 'red', undo: 'red', trash: 'red',
  redo: 'grey', copy: 'grey', line: 'grey', arrowUp: 'grey', arrowDown: 'grey', alignLeft: 'grey', alignCenter: 'grey', alignRight: 'grey',
  wallet: 'amber', dollar: 'amber', clock: 'amber', star: 'amber', tag: 'amber', box: 'amber', gem: 'amber', zap: 'amber',
  cart: 'orange', truck: 'orange', fuel: 'orange',
  users: 'rose', idcard: 'rose',
  rows: 'violet', rowsDense: 'violet', sliders: 'violet', gear: 'violet', tool: 'violet', layers: 'violet', swap: 'violet', panel: 'violet', branch: 'violet', key: 'violet',
  building: 'violet', logout: 'violet', moon: 'violet', contrast: 'violet', hash: 'violet', shirt: 'violet', pill: 'violet', cup: 'violet', chef: 'violet', bank: 'violet', tree: 'violet', camera: 'violet', barcode: 'violet'
};

/** The tone of each group of the menu (nav.ts): on its icons in the menu, wide or narrow, and on its tiles on Home. */
export const GROUP_TONES = {
  gOverview: 'blue', gSales: 'green', gPurchases: 'orange', gStock: 'amber', gIndustry: 'blue', gAccounting: 'violet', gPeople: 'rose', gReports: 'teal', gSystem: 'grey'
} as const satisfies Partial<Record<Key, Tone>>;

export const groupTone = (group: string | undefined): Tone => (GROUP_TONES as Readonly<Record<string, Tone>>)[group ?? ''] ?? 'grey';
