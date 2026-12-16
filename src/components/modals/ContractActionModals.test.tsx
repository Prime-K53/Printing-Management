import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeAssessment, makeContract } from '../../test/fixtures/contracts';

const mocks = vi.hoisted(() => ({
  amendPrintingContract: vi.fn(),
  addContractAssessment: vi.fn(),
  removeContractAssessment: vi.fn(),
  cancelPrintingContract: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  fundContract: vi.fn(),
  topUpContract: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    amendPrintingContract: mocks.amendPrintingContract,
    addContractAssessment: mocks.addContractAssessment,
    removeContractAssessment: mocks.removeContractAssessment,
    cancelPrintingContract: mocks.cancelPrintingContract,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    companyProfile: { currency: 'MWK' },
    inventoryItems: [],
    getRawUsageUnitCost: () => 0,
    accounts: [],
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));

vi.mock('../../services/printingApi', () => ({
  printingApi: {
    fundContract: mocks.fundContract,
    topUpContract: mocks.topUpContract,
  },
}));

import {
  AmendContractModal,
  AddAssessmentModal,
  RemoveAssessmentModal,
  CancelContractModal,
  TopUpContractModal,
  FundContractModal,
} from './ContractActionModals';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AmendContractModal', () => {
  it('keeps entered values and shows the error when the save is rejected', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.amendPrintingContract.mockRejectedValueOnce(new Error('Server rejected the amendment'));
    render(<AmendContractModal contract={makeContract()} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: /Save Changes/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Server rejected the amendment');
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.amendPrintingContract).toHaveBeenCalledTimes(1);
    expect(mocks.amendPrintingContract.mock.calls[0][2]).toEqual(expect.stringContaining('contract-amend-'));
  });
});

describe('AddAssessmentModal', () => {
  it('blocks submission when the amount exceeds the allocatable remainder', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    // Default fixture: 4 x 20000 already allocated against an 80000 prepaid total.
    render(<AddAssessmentModal contract={makeContract()} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText(/Agreed Amount/), { target: { value: '100' } });
    await user.click(screen.getByRole('button', { name: 'Add Assessment' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/exceeds the/i);
    expect(mocks.addContractAssessment).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the modal open with the error when the add is rejected', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.addContractAssessment.mockRejectedValueOnce(new Error('Over-allocation rejected by server'));
    const contract = makeContract({
      totalPrepaidAmount: 80000,
      assessments: [
        makeAssessment({ assessmentNumber: 1, agreedAmount: 10000 }),
        makeAssessment({ assessmentNumber: 2, agreedAmount: 10000 }),
      ],
    });
    render(<AddAssessmentModal contract={contract} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText(/Agreed Amount/), { target: { value: '1000' } });
    await user.click(screen.getByRole('button', { name: 'Add Assessment' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Over-allocation rejected by server');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('RemoveAssessmentModal', () => {
  it('keeps the modal open with the error when removal is rejected', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.removeContractAssessment.mockRejectedValueOnce(new Error('Assessment is locked'));
    render(<RemoveAssessmentModal contract={makeContract()} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Remove Assessment' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Assessment is locked');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('CancelContractModal', () => {
  it('disables submission until a reason is entered, then surfaces backend errors', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.cancelPrintingContract.mockRejectedValueOnce(new Error('Settlement posting failed'));
    render(<CancelContractModal contract={makeContract({ status: 'active', remainingBalance: 0 })} onClose={onClose} />);

    const submit = screen.getByRole('button', { name: 'Cancel Contract' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText(/Reason \(required\)/), 'School closed');
    expect(submit).toBeEnabled();

    await user.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Settlement posting failed');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('TopUpContractModal', () => {
  it('blocks submission when no deposit bank account is selected', async () => {
    const user = userEvent.setup();
    render(<TopUpContractModal contract={makeContract({ backendId: 7 })} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText(/Amount/), '500');
    await user.click(screen.getByRole('button', { name: 'Post Top-Up' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Select a Payment Method \(deposit bank account\)/i);
    expect(mocks.topUpContract).not.toHaveBeenCalled();
  });
});

describe('FundContractModal', () => {
  it('reuses the same idempotency key after an uncertain-outcome failure', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.fundContract
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockResolvedValueOnce({ amount: 80000 });
    const contract = makeContract({ backendId: 7, status: 'draft', allocatedAmount: 0, totalPrepaidAmount: 80000 });
    render(<FundContractModal contract={contract} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: /Shortfall 80000/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Network request failed');
    await user.click(screen.getByRole('button', { name: /Shortfall 80000/i }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.fundContract).toHaveBeenCalledTimes(2);
    const firstKey = mocks.fundContract.mock.calls[0][1];
    const secondKey = mocks.fundContract.mock.calls[1][1];
    expect(firstKey).toEqual(expect.stringContaining('contract-fund-7-'));
    expect(secondKey).toBe(firstKey);
  });
});
