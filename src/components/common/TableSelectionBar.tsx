import React from 'react';
import { Download, X } from 'lucide-react';
import { Button } from './ui';

export interface TableSelectionBarProps {
  count: number;
  itemLabel?: string;
  onExportCsv?: () => void;
  exportCsvLabel?: string;
  onClear?: () => void;
  children?: React.ReactNode;
  className?: string;
}

export const TableSelectionBar: React.FC<TableSelectionBarProps> = ({
  count,
  itemLabel = 'selected',
  onExportCsv,
  exportCsvLabel,
  onClear,
  children,
  className = '',
}) => {
  if (count <= 0) return null;

  return (
    <div
      role="region"
      aria-label="Bulk selection actions"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03] ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200">
          {count} {itemLabel}
        </span>
        {children}
      </div>
      <div className="flex w-full min-[600px]:w-auto flex-wrap items-center justify-end gap-1.5">
        {onExportCsv && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onExportCsv}
            icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {exportCsvLabel ?? `Export selected (${count})`}
          </Button>
        )}
        {onClear && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            icon={<X className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Clear
          </Button>
        )}
      </div>
    </div>
  );
};
