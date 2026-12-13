import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button, PageHeader, PageShell } from '../common/ui';

/**
 * Reusable hub landing component. Cards mirror the PrimeERP GenericHub
 * button language (centered, always gradient-filled icon tile, inline count
 * pill) on this app's token utilities.
 */
export interface HubCard {
  id: string;
  label: string;
  description: string;
  icon: React.ElementType;
  count?: number;
}

export interface HubLandingViewProps {
  title: string;
  titleAccent?: string;
  subtitle: string;
  cards: HubCard[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onBack: () => void;
  headerActions?: React.ReactNode;
  landingExtra?: React.ReactNode;
  children: React.ReactNode;
}

export const HubLandingView: React.FC<HubLandingViewProps> = ({
  title,
  titleAccent,
  subtitle,
  cards,
  activeId,
  onOpen,
  onBack,
  headerActions,
  landingExtra,
  children,
}) => {
  const isOpen = activeId !== null;
  const activeLabel = cards.find(card => card.id === activeId)?.label;
  const fullTitle = titleAccent ? `${title} ${titleAccent}` : title;

  return (
    <PageShell>
      {!isOpen && (
        <>
          <PageHeader title={fullTitle} subtitle={subtitle} actions={headerActions} />

          {landingExtra}

          <div
            className="grid gap-4"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 1fr))' }}
          >
            {cards.map(card => {
              const Icon = card.icon;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onOpen(card.id)}
                  className="surface surface-hover group flex w-full flex-col items-center gap-3.5 p-6 text-center transition-all"
                >
                  <span
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-white"
                    style={{ boxShadow: '0 4px 10px -3px var(--color-brand-500)' }}
                    aria-hidden="true"
                  >
                    <Icon className="h-[22px] w-[22px]" strokeWidth={1.75} />
                  </span>
                  <span className="flex flex-col items-center gap-1.5">
                    <span className="flex items-center justify-center gap-2">
                      <span className="text-base font-bold tracking-[0.01em] text-brand-700 group-hover:text-brand-600 dark:text-brand-300 dark:group-hover:text-brand-400">
                        {card.label}
                      </span>
                      {card.count !== undefined && (
                        <span className="min-w-5 rounded-full bg-slate-100 px-2 py-px text-center text-[10px] leading-[18px] font-extrabold tabular-nums text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                          {card.count}
                        </span>
                      )}
                    </span>
                    <span className="text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {card.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {isOpen && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="secondary" size="sm" onClick={onBack}>
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>{title}</span>
            </Button>
            <span className="text-sm font-semibold text-slate-900 dark:text-white">{activeLabel}</span>
          </div>
          {children}
        </>
      )}
    </PageShell>
  );
};

export default HubLandingView;
