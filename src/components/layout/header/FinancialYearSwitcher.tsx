import React, { useRef } from 'react';
import { Calendar, Check, ChevronDown, History, Lock, Settings2 } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { formatCurrency } from '../../../utils/currency';
import { DropdownPanel } from './DropdownPanel';

interface FinancialYearSwitcherProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant?: 'header' | 'statusbar' | 'sidebar';
  placement?: 'bottom' | 'top';
  align?: 'start' | 'end';
  compact?: boolean;
}

/**
 * Top-bar / Sidebar Financial Year selector.
 *
 * Allows switching between Year 2 (current), Year 1 (historical), any custom
 * created year, or "All Years" to inspect comparative / historical activity across
 * the dashboard, reports, ledgers, invoices, and bills.
 */
export const FinancialYearSwitcher: React.FC<FinancialYearSwitcherProps> = ({
  open,
  onOpenChange,
  variant = 'header',
  placement = 'bottom',
  align,
  compact = false,
}) => {
  const {
    financialYears = [],
    activeFinancialYear,
    activeFinancialYearId,
    setActiveFinancialYearId,
    openSettingsDestination,
    companyProfile,
    triggerShortcutNotice,
  } = useAccounting();

  const triggerRef = useRef<HTMLButtonElement>(null);
  const buttonId = variant === 'sidebar' ? 'sidebar-fy-button' : variant === 'statusbar' ? 'sb-fy-button' : 'hdr-fy-button';
  const panelId = variant === 'sidebar' ? 'sidebar-fy-menu' : variant === 'statusbar' ? 'sb-fy-menu' : 'hdr-fy-menu';
  const currency = companyProfile?.currency || 'K';

  if (financialYears.length === 0) {
    return null;
  }

  const isHistorical = Boolean(activeFinancialYear && !activeFinancialYear.isCurrent);
  const isAllYears = activeFinancialYearId === 'all';

  const triggerLabel = compact
    ? isAllYears
      ? 'All years'
      : activeFinancialYear
        ? `${activeFinancialYear.code}`
        : 'All years'
    : isAllYears
      ? 'All Years'
      : activeFinancialYear
        ? `Year ${activeFinancialYear.yearNumber} · ${activeFinancialYear.code}`
        : 'Financial Year';

  const handleSelect = (id: number | 'all') => {
    setActiveFinancialYearId(id);
    onOpenChange(false);
    if (id === 'all') {
      triggerShortcutNotice('Switched workspace scope to All Financial Years', 'info');
    } else {
      const picked = financialYears.find(fy => fy.id === id);
      if (picked) {
        triggerShortcutNotice(
          `Switched to ${picked.label} (${picked.startDate} to ${picked.endDate})`,
          picked.isCurrent ? 'success' : 'info'
        );
      }
    }
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const isStatusbar = variant === 'statusbar';
  const isSidebar = variant === 'sidebar';
  const resolvedAlign = align ?? (isSidebar ? 'start' : 'end');

  return (
    <div className={`hdr-fy ${isSidebar ? 'w-full' : ''}`}>
      <button
        ref={triggerRef}
        id={buttonId}
        type="button"
        className={`hdr-fy-trigger ${isStatusbar ? 'hdr-fy-trigger-statusbar' : ''} ${isSidebar ? 'hdr-fy-trigger-sidebar' : ''} ${compact ? 'hdr-fy-trigger-mobile' : ''} ${isHistorical ? 'hdr-fy-trigger-historical' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        title={
          isAllYears
            ? 'Viewing all financial years — click to switch year'
            : activeFinancialYear
              ? `${activeFinancialYear.label} (${activeFinancialYear.startDate} → ${activeFinancialYear.endDate})${isHistorical ? ' · Historical view' : ' · Current year'}`
              : 'Switch financial year'
        }
        onClick={() => onOpenChange(!open)}
      >
        {!compact && (
          isHistorical ? (
            <History className="hdr-fy-icon" aria-hidden="true" strokeWidth={1.9} />
          ) : (
            <Calendar className="hdr-fy-icon" aria-hidden="true" strokeWidth={1.9} />
          )
        )}
        <span className="hdr-fy-label min-w-0 flex-1 truncate text-left">{triggerLabel}</span>
        {!compact && isHistorical && !isStatusbar && !isSidebar && <span className="hdr-fy-tag">Historical</span>}
        <ChevronDown className="hdr-fy-chevron" aria-hidden="true" strokeWidth={1.9} />
      </button>

      <DropdownPanel
        id={panelId}
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        labelledBy={buttonId}
        align={resolvedAlign}
        placement={placement}
        className="hdr-fy-panel"
      >
        <div className="hdr-fy-header">
          <div>
            <div className="hdr-fy-title">Financial Year</div>
            <div className="hdr-fy-subtitle">Switch period scope across reports &amp; ledgers</div>
          </div>
          <span className="hdr-fy-count">{financialYears.length}</span>
        </div>

        <div className="hdr-fy-list">
          {financialYears.map(fy => {
            const isSelected = activeFinancialYearId !== 'all' && activeFinancialYear?.id === fy.id;
            return (
              <button
                key={fy.id}
                type="button"
                data-menu-item
                className={`hdr-fy-option ${isSelected ? 'hdr-fy-option-active' : ''}`}
                onClick={() => handleSelect(fy.id)}
              >
                <span className="hdr-fy-option-check" aria-hidden="true">
                  {isSelected ? <Check className="h-3.5 w-3.5" /> : null}
                </span>
                <span className="hdr-fy-option-body">
                  <span className="hdr-fy-option-top">
                    <span className="hdr-fy-option-name">{fy.label}</span>
                    {fy.isCurrent && <span className="hdr-fy-pill hdr-fy-pill-current">Current</span>}
                    {fy.status === 'closed' && (
                      <span className="hdr-fy-pill hdr-fy-pill-closed">
                        <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                        Closed
                      </span>
                    )}
                    {fy.status === 'soft_closed' && (
                      <span className="hdr-fy-pill hdr-fy-pill-soft">Soft-Closed</span>
                    )}
                  </span>
                  <span className="hdr-fy-option-meta">
                    <span>
                      {fy.code} · {fy.startDate} → {fy.endDate}
                    </span>
                    <span className="tabular-nums">
                      {fy.stats.invoiceCount} inv · {formatCurrency(fy.stats.revenueTotal, currency)}
                    </span>
                  </span>
                </span>
              </button>
            );
          })}

          <div className="hdr-menu-separator" />

          <button
            type="button"
            data-menu-item
            className={`hdr-fy-option ${isAllYears ? 'hdr-fy-option-active' : ''}`}
            onClick={() => handleSelect('all')}
          >
            <span className="hdr-fy-option-check" aria-hidden="true">
              {isAllYears ? <Check className="h-3.5 w-3.5" /> : null}
            </span>
            <span className="hdr-fy-option-body">
              <span className="hdr-fy-option-top">
                <span className="hdr-fy-option-name">All Financial Years</span>
                <span className="hdr-fy-pill">Cumulative</span>
              </span>
              <span className="hdr-fy-option-meta">
                <span>View combined multi-year history across all periods</span>
              </span>
            </span>
          </button>
        </div>

        <div className="hdr-menu-separator" />

        <button
          type="button"
          data-menu-item
          className="hdr-menu-item hdr-menu-item-accent"
          onClick={() => {
            onOpenChange(false);
            openSettingsDestination('financial_years');
          }}
        >
          <Settings2 className="hdr-menu-item-icon" aria-hidden="true" />
          <span className="hdr-menu-item-label">Manage Financial Years…</span>
        </button>
      </DropdownPanel>
    </div>
  );
};
