import type { CSSProperties } from 'react';
import { barsPath, type Barcode } from '../industry/barcode.ts';

/** The quiet zone each side of the bars, in modules. */
const QUIET = 10;
/** A module on a 58 mm roll: two dots of a receipt printer (203 dpi, 0.125 mm a dot). */
const MODULE_58_MM = 0.25;
/** What a 58 mm roll prints across. */
const ROLL_58_MM = 48;

/**
 * 2.1: how wide the barcode prints on a 58 mm roll, its quiet zones in it, so that every bar is a whole number of dots;
 * null when the bars alone are wider than the roll prints (then only the number prints). The quiet zones are blank and may
 * pass the 48 mm.
 */
export function receipt58BarcodeMm(bars: Pick<Barcode, 'modules'>): number | null {
  return bars.modules * MODULE_58_MM > ROLL_58_MM ? null : (bars.modules + 2 * QUIET) * MODULE_58_MM;
}

/** The bars with a quiet zone of 10 modules each side, the number under it: as wide as an 80 mm roll, or in whole dots on a 58 mm one (pos.css). */
export function ReceiptBarcode({ bars }: { bars: Barcode }) {
  const mm58 = receipt58BarcodeMm(bars);
  return (
    <div className={'pos-r-center pos-r-barcode' + (mm58 === null ? ' no-bars58' : '')} style={mm58 === null ? undefined : { '--bar58': `${mm58}mm` } as CSSProperties}>
      <svg viewBox={`${-QUIET} 0 ${bars.modules + 2 * QUIET} 40`} preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
        <path d={barsPath(bars.widths, 40)} fill="#000" />
      </svg>
      <div className="num ltr small">{bars.text}</div>
    </div>
  );
}
