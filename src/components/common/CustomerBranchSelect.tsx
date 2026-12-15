import React, { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { customerBranchApi, type CustomerBranch } from '../../services/v2Api';

/**
 * Fetches active sub-branches for the currently selected customer.
 * Safely resolves to an empty list when no numeric customer id is selected
 * or if the request fails (e.g. mocked test environments / offline).
 */
export function useCustomerBranches(customerId: string | number | null | undefined) {
  const [branches, setBranches] = useState<CustomerBranch[]>([]);
  const [branchId, setBranchId] = useState<string>('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const raw = customerId == null ? '' : String(customerId).trim();
    const numericId = Number(raw);
    if (!raw || !Number.isInteger(numericId) || numericId <= 0) {
      setBranches([]);
      setBranchId('');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    customerBranchApi
      .list(numericId, false)
      .then(res => {
        if (cancelled) return;
        const active = (res?.branches || []).filter(b => b.isActive !== false);
        setBranches(active);
        const billingDefault = active.find(b => b.isBillingDefault);
        setBranchId(billingDefault ? String(billingDefault.id) : '');
      })
      .catch(() => {
        if (cancelled) return;
        setBranches([]);
        setBranchId('');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [customerId]);

  const selectedBranch = branches.find(b => String(b.id) === branchId) || null;

  return {
    branches,
    branchId,
    setBranchId,
    selectedBranch,
    loading,
  };
}

/**
 * Formats a concise human-readable branch tag for document notes/memos.
 */
export function formatBranchLabel(branch: CustomerBranch | null): string {
  if (!branch) return '';
  return branch.address ? `${branch.branchName} (${branch.address})` : branch.branchName;
}

/**
 * Prepends a `[Branch: ...]` marker to a note/memo string when a sub-branch is
 * selected, preserving any operator-entered text without duplicating the tag.
 */
export function withBranchNote(
  note: string | undefined | null,
  branch: CustomerBranch | null
): string | undefined {
  const clean = (note || '').trim();
  if (!branch) return clean || undefined;
  const tag = `[Branch: ${branch.branchName}]`;
  if (clean.includes(tag)) return clean;
  return clean ? `${tag} ${clean}` : tag;
}

interface CustomerBranchSelectProps {
  id?: string;
  label?: string;
  branches: CustomerBranch[];
  value: string;
  onChange: (branchId: string) => void;
  loading?: boolean;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  /** When true, keeps a subtle "No branches" indicator; default hides when empty. */
  showWhenEmpty?: boolean;
}

export const CustomerBranchSelect: React.FC<CustomerBranchSelectProps> = ({
  id = 'customer-branch',
  label = 'Branch / Sub-branch',
  branches,
  value,
  onChange,
  loading = false,
  disabled = false,
  compact = false,
  className = '',
  showWhenEmpty = false,
}) => {
  if (!loading && branches.length === 0 && !showWhenEmpty) {
    return null;
  }

  const selected = branches.find(b => String(b.id) === value) || null;

  return (
    <div className={className}>
      <label
        htmlFor={id}
        className={
          compact
            ? 'mb-1 flex items-center gap-1 text-2xs font-semibold text-slate-700 dark:text-slate-300'
            : 'mb-1.5 flex items-center gap-1.5 text-2xs font-medium text-slate-600 dark:text-slate-300'
        }
      >
        <GitBranch className="h-3 w-3 text-brand-600 dark:text-brand-400" />
        <span>{label}</span>
      </label>
      <select
        id={id}
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled || loading || branches.length === 0}
        className="app-input"
      >
        <option value="">
          {loading
            ? 'Loading branches…'
            : branches.length === 0
              ? 'Head office (no sub-branches)'
              : 'Head office / Main account'}
        </option>
        {branches.map(branch => (
          <option key={branch.id} value={String(branch.id)}>
            {branch.branchName}
            {branch.branchCode ? ` (${branch.branchCode})` : ''}
            {branch.isBillingDefault ? ' — Billing default' : ''}
            {branch.address ? ` · ${branch.address}` : ''}
          </option>
        ))}
      </select>
      {selected && (selected.branchCode || selected.address || selected.phone) && (
        <p className="mt-1 truncate text-2xs text-slate-500 dark:text-slate-400">
          {[
            selected.branchCode ? `Branch Account: ${selected.branchCode}` : null,
            selected.address,
            selected.phone,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
    </div>
  );
};
