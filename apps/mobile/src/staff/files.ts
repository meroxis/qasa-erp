import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { FONT_SOURCES } from '../fonts';
import type { PdfFonts } from './pdf';
import { inTime, PDF_LIMIT_MS, shareExpired } from './share';

/**
 * The files the app leaves on the phone for a moment, and where they go: a receipt's photo from the camera, an item's
 * picture from the camera or the gallery (the system's picker leaves this app a copy, which may still say where it was
 * taken), and the smaller copies made of them, deleted as soon as the small one is read and swept at every start and
 * when the phone is unpaired; and the last PDF shared (kept in the app's own cache until the next share, the next start,
 * or SHARE_KEEP_MS after the share, so the app it was handed to can still read it when the user sends it). Nothing is
 * written anywhere else; Android backup is off.
 */

/** Where the camera, the gallery's picker and the image manipulator leave their pictures, and the PDF maker a PDF the app was stopped over (this app's own cache). */
const TEMP_DIRS = ['Camera', 'ImagePicker', 'ImageManipulator', 'Print'];
const shareDir = () => new Directory(Paths.cache, 'share');

let sharedAt: number | null = null;

/** Deletes one file the app made for a moment (a photo before it was made small): ignored when it is gone already. */
export function deleteTemporary(uri: string | null | undefined): void {
  if (!uri || !uri.startsWith('file://')) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch { /* gone already */ }
}

function emptyShareFolder(): void {
  try {
    const dir = shareDir();
    if (dir.exists) dir.delete();
  } catch { /* nothing to remove */ }
  sharedAt = null;
}

/** At start and when unpaired: the camera's, the picker's and the manipulator's leftovers, and the last PDF shared. */
export function cleanTemporaryFiles(): void {
  for (const name of TEMP_DIRS) {
    try {
      const dir = new Directory(Paths.cache, name);
      if (dir.exists) dir.delete();
    } catch { /* nothing to remove */ }
  }
  emptyShareFolder();
}

/** The app is back on the screen: the last PDF shared goes once it was shared long enough ago. */
export function sweepShared(now = Date.now()): void {
  if (shareExpired(sharedAt, now)) emptyShareFolder();
}

let fonts: Promise<PdfFonts | null> | null = null;

/** The app's own fonts for the PDF (read once from the app's assets); null when they can't be read (system fonts then). */
export function pdfFonts(): Promise<PdfFonts | null> {
  if (!fonts) {
    const read = async (source: number) => {
      const asset = await Asset.fromModule(source).downloadAsync();
      return asset.localUri ? new File(asset.localUri).base64() : null;
    };
    fonts = Promise.all([
      read(FONT_SOURCES['NotoSansArabic-Regular']), read(FONT_SOURCES['NotoSansArabic-Bold']),
      read(FONT_SOURCES['IBMPlexSans-Regular']), read(FONT_SOURCES['IBMPlexSans-Bold'])
    ]).then(([arabicRegular, arabicBold, latinRegular, latinBold]) =>
      arabicRegular && arabicBold && latinRegular && latinBold ? { arabicRegular, arabicBold, latinRegular, latinBold } : null
    ).catch(() => null);
  }
  return fonts;
}

/**
 * Makes the PDF of `html` (A4) and hands it to Android's share sheet as `<ref>.pdf`. The previous PDF goes first; this
 * one stays until the next share, the next start, or SHARE_KEEP_MS after now. A PDF not made within PDF_LIMIT_MS is given
 * up (PdfTooLate): one that comes later is deleted, never opened or shared.
 */
export async function sharePdf(html: string, ref: string, dialogTitle: string): Promise<void> {
  emptyShareFolder();
  // A4 in points; the page's own print rules (pdf.ts) set its margins
  const made = await inTime(Print.printToFileAsync({ html, width: 595, height: 842 }), PDF_LIMIT_MS, (late) => deleteTemporary(late.uri));
  const dir = shareDir();
  dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, `${ref}.pdf`);
  try {
    await new File(made.uri).move(target);
  } finally {
    // (moved: nothing left; not moved: the print engine's copy goes, nothing is shared)
    deleteTemporary(made.uri);
  }
  sharedAt = Date.now();
  await Sharing.shareAsync(target.uri, { mimeType: 'application/pdf', dialogTitle, UTI: 'com.adobe.pdf' });
}
