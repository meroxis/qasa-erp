// A text is broken into lines by the same width it was measured with (1.3).
//
// React Native measures a text first (its TextLayoutManager.kt: by the letters' advances) and gives the text view exactly
// that width; the view then lays the text out again itself. From Android 15 a text view of an app that targets it breaks
// lines by what the letters draw instead (android:useBoundsForWidth). In the app's Arabic font the letters ر ز ڕ draw a
// little past their advance, so a text that ends in one of them was a pixel or two too wide for its own box: its last
// word went to a second line nobody sees, and «الحساب المصرفي — دينار» and «الحساب المصرفي — دولار» looked the same.
// This gives every text view of the app the advance width back, as on Android 14 and older. (No effect on those.)
//
// A local config plugin (no extra package), like the others in this folder.

const APP_THEME = 'AppTheme';
/** The app's text style: AppCompat's own (what the theme uses otherwise), with the one attribute changed. */
const STYLE = { name: 'QasaText', parent: 'Widget.AppCompat.TextView' };
const ITEM = { name: 'android:useBoundsForWidth', value: 'false', targetApi: '35' };
const THEME_ITEM = { name: 'android:textViewStyle', value: `@style/${STYLE.name}` };

/** One item of a style, added or put in the place of the one it has. */
function setItem(style, { name, value, targetApi }) {
  const item = { $: { name, ...(targetApi ? { 'tools:targetApi': targetApi } : {}) }, _: value };
  style.item = [...(style.item || []).filter((i) => i.$.name !== name), item];
}

/** styles.xml (as Expo hands it to a plugin) with the text style, used by the app's theme. */
function measureAsDrawn(xml) {
  const styles = xml && xml.resources && xml.resources.style;
  const theme = Array.isArray(styles) ? styles.find((s) => s.$.name === APP_THEME) : undefined;
  if (!theme) throw new Error(`with-text-width: styles.xml has no ${APP_THEME}`);
  const other = (theme.item || []).find((i) => i.$.name === THEME_ITEM.name && i._ !== THEME_ITEM.value);
  if (other) throw new Error(`with-text-width: ${APP_THEME} has a text style already (${other._}): put ${ITEM.name} in it`);
  xml.resources.$ = { ...xml.resources.$, 'xmlns:tools': 'http://schemas.android.com/tools' };
  let own = styles.find((s) => s.$.name === STYLE.name);
  if (!own) styles.push((own = { $: { ...STYLE } }));
  setItem(own, ITEM);
  setItem(theme, THEME_ITEM);
  return xml;
}

function withTextWidth(config) {
  // (required here, not at the top: the app's tests load this file without Expo installed)
  const { withAndroidStyles } = require('expo/config-plugins');
  return withAndroidStyles(config, (c) => {
    c.modResults = measureAsDrawn(c.modResults);
    return c;
  });
}

module.exports = withTextWidth;
module.exports.measureAsDrawn = measureAsDrawn;
