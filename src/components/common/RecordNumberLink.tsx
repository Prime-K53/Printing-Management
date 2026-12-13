import React from 'react';
import { ArrowUpRight } from 'lucide-react';

export interface RecordNumberLinkProps {
  number: string | null | undefined;
  onClick?: () => void;
  title?: string;
  className?: string;
  showIcon?: boolean;
}

export const RecordNumberLink: React.FC<RecordNumberLinkProps> = ({
  number,
  onClick,
  title,
  className = '',
  showIcon = false,
}) => {
  const display = String(number || '').trim();
  if (!display) return <span className="text-slate-400">—</span>;

  if (!onClick) {
    return <span className={`font-mono font-bold ${className}`}>{display}</span>;
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={title || `Open & highlight ${display}`}
      className={`group inline-flex items-center gap-1 rounded px-1 -mx-1 font-mono font-bold text-brand-700 hover:bg-brand-50 hover:text-brand-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 dark:text-brand-300 dark:hover:bg-brand-900/30 dark:hover:text-brand-200 transition-colors cursor-pointer ${className}`}
    >
      <span>{display}</span>
      {showIcon && (
        <ArrowUpRight className="h-3 w-3 opacity-60 group-hover:opacity-100 transition-opacity shrink-0" />
      )}
    </button>
  );
};
