/**
 * What is pressed with Enter answers like a click. The browser gives a button :active while the mouse or Space holds it
 * down, but not for Enter (and a link never for a key), so for a moment it carries data-pressed, which the style sheet
 * draws as the same ring and press-in (styles.css, press feedback).
 */
const PRESSED = 'data-pressed';
export const PRESS_MS = 160;

export function pressOnEnter(root: Pick<Document, 'addEventListener'>): void {
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.repeat || e.isComposing) return;
    // only what has the keyboard: Enter in a field that saves the form presses no button
    const el = e.target instanceof Element && e.target.matches('button, a[href]') ? e.target : null;
    if (!el) return;
    el.setAttribute(PRESSED, '');
    setTimeout(() => el.removeAttribute(PRESSED), PRESS_MS);
  }, { capture: true, passive: true });
}
