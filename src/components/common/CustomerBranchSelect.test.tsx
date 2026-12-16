import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('../../services/v2Api', () => ({
  customerBranchApi: { list: (...args: any[]) => mocks.list(...args) },
}));

import { useCustomerBranches } from './CustomerBranchSelect';

const branch = (over: Record<string, unknown> = {}) => ({
  id: 7,
  branchName: 'Science Dept',
  branchCode: 'SCI',
  address: '',
  phone: '',
  isBillingDefault: true,
  isShippingDefault: false,
  isActive: true,
  ...over,
});

describe('useCustomerBranches — transaction account default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({
      branches: [branch(), branch({ id: 8, branchName: 'Commerce Dept', branchCode: 'COM', isBillingDefault: false })],
    });
  });

  it('defaults to Head Office (main account), not the billing-default branch', async () => {
    const { result } = renderHook(() => useCustomerBranches(10));
    await waitFor(() => expect(result.current.branches).toHaveLength(2));
    expect(result.current.branchId).toBe('');
    expect(result.current.selectedBranch).toBeNull();
  });

  it('resets to Head Office when the customer changes', async () => {
    const { result, rerender } = renderHook(({ id }) => useCustomerBranches(id), {
      initialProps: { id: 10 as number | '' },
    });
    await waitFor(() => expect(result.current.branches).toHaveLength(2));
    act(() => result.current.setBranchId('7'));
    expect(result.current.branchId).toBe('7');

    rerender({ id: 11 });
    await waitFor(() => expect(result.current.branchId).toBe(''));
    expect(result.current.selectedBranch).toBeNull();
  });
});
