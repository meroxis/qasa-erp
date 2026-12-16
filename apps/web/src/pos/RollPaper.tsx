import { useData } from '../components.tsx';
import { useI18n } from '../i18n.ts';
import { logoUrl, usePrintSetup } from '../industry/print-api.ts';

/**
 * The company's print header and footer line (Settings → Print design) on the receipt roll: the same block on the
 * standard receipt, the gift voucher and the generator receipt. With nothing set, the company's name prints alone.
 */
export function RollHeader() {
  const i18n = useI18n();
  const { t } = i18n;
  const { settings } = useData();
  const { profile } = usePrintSetup();
  // the logo as on every paper: when the header prints it and the server hands it out (a paid plan's)
  const logo = profile?.showLogo ? logoUrl(profile.logo) : null;
  return (
    <>
      {logo && <div className="pos-r-center"><img className="pos-r-logo" src={logo} alt="" /></div>}
      <div className="pos-r-center"><strong className="pos-r-company">{settings ? i18n.name(settings.companyName) : ''}</strong></div>
      {profile?.address && <div className="pos-r-center small">{profile.address}</div>}
      {(profile?.phone || profile?.taxNumber) && (
        <div className="pos-r-center small">
          {profile.phone && <span className="ltr">{profile.phone}</span>}
          {profile.phone && profile.taxNumber ? ' · ' : ''}
          {profile.taxNumber && <>{t('pp_taxShort')}: <span className="ltr">{profile.taxNumber}</span></>}
        </div>
      )}
    </>
  );
}

export function RollFooter() {
  const footer = usePrintSetup().profile?.footer;
  return footer ? <div className="pos-r-center small pos-r-foot">{footer}</div> : null;
}
