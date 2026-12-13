import React, { useRef } from 'react';
import { Building2, Check, ChevronDown } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useCompanyIdentity } from '../../../hooks/useCompanyIdentity';
import { DropdownPanel } from './DropdownPanel';

interface CompanySwitcherProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Mobile top bar: show only the first two words so the name fits without
   *  mid-word truncation. The full name stays in title/aria-label/details. */
  compactName?: boolean;
}

/**
 * The authoritative company context control in the top bar (single source for
 * organisation + role + base currency). Rendered as a static identity pill
 * when the user belongs to one company, and as a menu-button switcher when
 * they belong to several. Financial-year selection sits beside it via
 * FinancialYearSwitcher, under the same open-menu discipline in AppHeader.
 */
export const CompanySwitcher: React.FC<CompanySwitcherProps> = ({ open, onOpenChange, compactName = false }) => {
  const { activeCompany, companies, switchCompany } = useAuth();
  const companyIdentity = useCompanyIdentity(activeCompany?.id);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const displayName =
    companyIdentity.company?.name?.trim() ||
    activeCompany?.name?.trim() ||
    (companyIdentity.loading ? 'Loading company…' : 'Company unavailable');
  const role = activeCompany?.role?.trim() || '';
  const currency = companyIdentity.company?.baseCurrency?.trim() || '';
  const meta = [role, currency].filter(Boolean).join(' · ');
  const canSwitch = companies.length > 1 && typeof switchCompany === 'function';
  const details = [displayName, meta].filter(Boolean).join(' · ');

  const visibleName = compactName ? displayName.trim().split(/\s+/).slice(0, 2).join(' ') : displayName;

  const copy = (
    <span className="hdr-company-copy">
      <span className="hdr-company-name">{visibleName}</span>
    </span>
  );

  if (!canSwitch) {
    return (
      <div className="hdr-company" title={details} aria-label={details}>
        {copy}
      </div>
    );
  }

  return (
    <div className="hdr-company-wrap">
      <button
        ref={triggerRef}
        id="hdr-company-button"
        type="button"
        className="hdr-company hdr-company-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="hdr-company-menu"
        aria-label={`Active organisation: ${displayName}. Click to switch organisation`}
        title={details}
        onClick={() => onOpenChange(!open)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) onOpenChange(true);
          }
        }}
      >
        {copy}
        <ChevronDown aria-hidden="true" className={`hdr-fy-chevron${open ? ' is-open' : ''}`} />
      </button>

      <DropdownPanel
        id="hdr-company-menu"
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        labelledBy="hdr-company-button"
        align="start"
        className="hdr-company-panel"
      >
        <div className="hdr-menu-heading" aria-hidden="true">
          Switch organisation
        </div>
        {companies.map(company => {
          const isActive = activeCompany?.id === company.id;
          return (
            <button
              key={company.id}
              type="button"
              role="menuitemradio"
              aria-checked={isActive}
              data-menu-item
              className={`hdr-menu-item hdr-company-option${isActive ? ' is-active' : ''}`}
              onClick={() => {
                onOpenChange(false);
                void switchCompany(Number(company.id));
              }}
            >
              <Building2 aria-hidden="true" className="hdr-menu-item-icon" />
              <span className="hdr-menu-item-label">{company.name}</span>
              {company.role ? (
                <span className="hdr-company-option-role">{company.role}</span>
              ) : null}
              {isActive ? <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /> : null}
            </button>
          );
        })}
        {meta ? <div className="hdr-company-panel-meta">{meta}</div> : null}
      </DropdownPanel>
    </div>
  );
};
