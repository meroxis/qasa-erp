import type { SamplePictures } from '@qasa/server/browser';

/**
 * The demo talks to nobody, so "Items without a picture" shows pictures it draws itself in place of found ones: a plain
 * box, bottle and bag with the item's name on the label (own drawing, no real product, nobody's trade mark). The same
 * name gives the same pictures.
 */
const SIZE = 400;
const COLOURS = ['#1D5FD1', '#0B6B45', '#A1271A', '#8A5800', '#6A3FA0', '#0F7C8A'] as const;

type Shape = (c: CanvasRenderingContext2D) => { x: number; y: number; w: number; h: number };
/** Each draws the pack in the colour set, and says where its label is. */
const SHAPES: readonly Shape[] = [
  (c) => {
    c.beginPath(); c.roundRect(95, 90, 210, 230, 10); c.fill();
    c.globalAlpha = 0.55; c.beginPath(); c.moveTo(95, 100); c.lineTo(135, 60); c.lineTo(335, 60); c.lineTo(305, 100); c.fill();
    c.beginPath(); c.moveTo(305, 100); c.lineTo(335, 60); c.lineTo(335, 280); c.lineTo(305, 318); c.fill();
    c.globalAlpha = 1;
    return { x: 112, y: 150, w: 176, h: 110 };
  },
  (c) => {
    c.beginPath(); c.roundRect(172, 45, 56, 34, 6); c.fill();
    c.globalAlpha = 0.75; c.beginPath(); c.moveTo(178, 84); c.lineTo(222, 84); c.lineTo(226, 128); c.quadraticCurveTo(278, 150, 278, 200); c.lineTo(278, 330); c.quadraticCurveTo(278, 350, 258, 350);
    c.lineTo(142, 350); c.quadraticCurveTo(122, 350, 122, 330); c.lineTo(122, 200); c.quadraticCurveTo(122, 150, 174, 128); c.closePath(); c.fill();
    c.globalAlpha = 1;
    return { x: 124, y: 205, w: 152, h: 92 };
  },
  (c) => {
    c.beginPath(); c.moveTo(110, 80); c.lineTo(290, 80); c.quadraticCurveTo(276, 200, 306, 330); c.quadraticCurveTo(200, 352, 94, 330); c.quadraticCurveTo(124, 200, 110, 80); c.fill();
    c.globalAlpha = 0.6; c.fillRect(104, 66, 192, 18); c.globalAlpha = 1;
    return { x: 122, y: 160, w: 156, h: 108 };
  }
];

function label(c: CanvasRenderingContext2D, text: string, at: { x: number; y: number; w: number; h: number }): void {
  c.fillStyle = '#fff';
  c.beginPath(); c.roundRect(at.x, at.y, at.w, at.h, 8); c.fill();
  c.fillStyle = '#141B2D';
  c.font = '600 22px "IBM Plex Sans", "Noto Sans Arabic", sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
    if (lines.length && c.measureText(joined).width <= at.w - 16) lines[lines.length - 1] = joined; else lines.push(word);
  }
  const shown = lines.slice(0, 3);
  shown.forEach((line, i) => c.fillText(line, at.x + at.w / 2, at.y + at.h / 2 + (i - (shown.length - 1) / 2) * 27, at.w - 12));
}

export const drawSamplePictures: SamplePictures = async (name, count) => {
  // the one for a barcode and the ones for a name are not the same drawing twice
  let hash = count > 1 ? 1 : 0;
  for (const ch of name) hash = (hash + ch.codePointAt(0)!) >>> 0;
  return Array.from({ length: count }, (_, i) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, SIZE, SIZE);
    c.fillStyle = COLOURS[(hash + i) % COLOURS.length]!;
    label(c, name, SHAPES[(hash + i) % SHAPES.length]!(c));
    return { data: canvas.toDataURL('image/png').split(',')[1]! };
  });
};
