import { Fragment } from 'react';
import { useI18n, type I18n } from '../i18n.ts';
import { usePictureCredits } from './ItemImage.tsx';

/**
 * "Picture: Mer, CC BY 4.0 (Wikimedia Commons)": the credit of pictures from a free picture library (2.0.3), shown
 * wherever they are shown to people outside the shop. The author, the licence and the library are names: they keep
 * their own letters, digits and direction inside Arabic and Kurdish text. `t`: the language of the paper or screen.
 */
export function LibraryCredit({ credits, t }: { credits: readonly string[]; t: I18n['t'] }) {
  if (credits.length === 0) return null;
  return (
    <span className="library-credit">
      {t(credits.length > 1 ? 'mp_credits' : 'mp_credit')}{' '}
      {credits.map((c, i) => <Fragment key={c}>{i > 0 ? ' · ' : ''}<bdi>{c}</bdi></Fragment>)}
    </span>
  );
}

/** The same line under an item's own picture (its page and its form); nothing for the shop's own picture. */
export function ItemPictureCredit({ itemId }: { itemId: string }) {
  const { t } = useI18n();
  const credits = usePictureCredits([itemId]);
  return credits.length === 0 ? null : <span className="muted small" style={{ textAlign: 'center', overflowWrap: 'anywhere' }}><LibraryCredit credits={credits} t={t} /></span>;
}
