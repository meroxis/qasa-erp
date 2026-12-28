/* Reading CSV: files and text pasted from Excel (the import, a bank statement, a count sheet). */

/** Splits CSV text, with quotes, and a comma, semicolon or tab between cells (whichever the header uses most): every line, blank ones too. */
export function csvRows(textIn: string): string[][] {
  const text = textIn.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 50).find((l) => l.trim() !== '') ?? '';
  const delimiter = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export const isBlankRow = (row: readonly string[]): boolean => !row.some((v) => v.trim() !== '');

/** The rows of a CSV text that hold something (csvRows). */
export const parseCsv = (text: string): string[][] => csvRows(text).filter((r) => !isBlankRow(r));
