import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeActiveContract } from '../../test/fixtures/contracts';

let store: any[] = [];
const recordContractSignature = vi.fn(async (_id: string, p: any) => {
  store.push({ signer_role: p.signerRole, signer_name: p.signerName });
});

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    listContractSignatures: async () => [...store],
    recordContractSignature,
    triggerShortcutNotice: vi.fn(),
  }),
}));

import { SignContractModal } from '../modals/ContractActionModals';

describe('SignContractModal ceremony order', () => {
  beforeEach(() => {
    store = [];
    recordContractSignature.mockClear();
  });

  it('requires the company signature before the customer', async () => {
    const user = userEvent.setup();
    render(<SignContractModal contract={makeActiveContract()} onClose={() => {}} />);

    // Company signs first.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Sign as company/i })).toBeInTheDocument()
    );
    await user.type(screen.getByPlaceholderText(/Full name of signatory/i), 'Jane CFO');
    await user.click(screen.getByRole('button', { name: /Sign as company/i }));

    // Now the customer step appears.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Sign as customer/i })).toBeInTheDocument()
    );
    expect(recordContractSignature).toHaveBeenCalledTimes(1);
    expect(recordContractSignature.mock.calls[0][1]).toMatchObject({
      signerRole: 'company',
      signerName: 'Jane CFO',
      method: 'typed',
      signatureData: 'Jane CFO',
    });
  });

  it('requires a drawn stroke before submitting a drawn signature', async () => {
    const user = userEvent.setup();
    render(<SignContractModal contract={makeActiveContract()} onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Sign as company/i })).toBeInTheDocument()
    );
    await user.type(screen.getByPlaceholderText(/Full name of signatory/i), 'Jane CFO');
    fireEvent.change(screen.getByLabelText(/Method/), { target: { value: 'drawn' } });

    const signButton = screen.getByRole('button', { name: /Sign as company/i });
    expect(signButton).toBeDisabled();

    const canvas = screen.getByLabelText(/Signature drawing canvas/i);
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(screen.getByRole('button', { name: /Sign as company/i })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /Sign as company/i }));
    await waitFor(() => expect(recordContractSignature).toHaveBeenCalledTimes(1));
    const payload = recordContractSignature.mock.calls[0][1];
    expect(payload.method).toBe('drawn');
    // jsdom has no canvas rasteriser; the fallback stores the typed name.
    expect(typeof payload.signatureData).toBe('string');
    expect(payload.signatureData.length).toBeGreaterThan(0);
  });

  it('requires an uploaded file before submitting an uploaded signature', async () => {
    const user = userEvent.setup();
    render(<SignContractModal contract={makeActiveContract()} onClose={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Sign as company/i })).toBeInTheDocument()
    );
    await user.type(screen.getByPlaceholderText(/Full name of signatory/i), 'Jane CFO');
    fireEvent.change(screen.getByLabelText(/Method/), { target: { value: 'upload' } });

    const signButton = screen.getByRole('button', { name: /Sign as company/i });
    expect(signButton).toBeDisabled();

    const file = new File(['fake-png'], 'signature.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/Upload signature file/i), { target: { files: [file] } });
    expect(await screen.findByText(/signature\.png ready/i)).toBeInTheDocument();
    expect(signButton).toBeEnabled();

    await user.click(signButton);
    await waitFor(() => expect(recordContractSignature).toHaveBeenCalledTimes(1));
    const payload = recordContractSignature.mock.calls[0][1];
    expect(payload.method).toBe('upload');
    expect(payload.signatureData).toContain('data:image/png');
  });
});

describe('SignContractModal settings signature and activation', () => {
  beforeEach(() => {
    store = [];
    recordContractSignature.mockClear();
  });

  it('automatically uses company signature from settings when available', async () => {
    const user = userEvent.setup();
    const { makeContract } = await import('../../test/fixtures/contracts');
    const accountingMod = await import('../../context/AccountingContext');
    const orig = accountingMod.useAccounting;
    const settingsSig = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const useAccountingSpy = vi.spyOn(accountingMod, 'useAccounting').mockImplementation(() => ({
      ...orig(),
      masterSettings: {
        organization: { name: 'Prime Press Ltd' },
        appearance: { signatureBase64: settingsSig },
      } as any,
    }));

    try {
      render(<SignContractModal contract={makeContract({ status: 'draft', allocatedAmount: 80000 })} onClose={() => {}} />);
      await waitFor(() =>
        expect(screen.getByAltText(/Company authorised signature from settings/i)).toBeInTheDocument()
      );
      const signBtn = screen.getByRole('button', { name: /Sign as company/i });
      expect(signBtn).toBeEnabled();
      await user.click(signBtn);
      await waitFor(() => expect(recordContractSignature).toHaveBeenCalledTimes(1));
      expect(recordContractSignature.mock.calls[0][1]).toMatchObject({
        signerRole: 'company',
        signerName: 'Prime Press Ltd',
        method: 'upload',
        signatureData: settingsSig,
        useSettingsSignature: true,
      });
    } finally {
      useAccountingSpy.mockRestore();
    }
  });

  it('offers Activate Contract when both parties signed and contract is funded draft', async () => {
    const user = userEvent.setup();
    const { makeContract } = await import('../../test/fixtures/contracts');
    const accountingMod = await import('../../context/AccountingContext');
    const orig = accountingMod.useAccounting;
    const activatePrintingContract = vi.fn(async () => {});
    store = [
      { signer_role: 'company', signer_name: 'Prime Press' },
      { signer_role: 'customer', signer_name: 'Head Teacher' },
    ];
    const useAccountingSpy = vi.spyOn(accountingMod, 'useAccounting').mockImplementation(() => ({
      ...orig(),
      activatePrintingContract,
    }));

    try {
      render(<SignContractModal contract={makeContract({ status: 'draft', allocatedAmount: 80000 })} onClose={() => {}} />);
      const activateBtn = await screen.findByRole('button', { name: /Activate Contract/i });
      await user.click(activateBtn);
      await waitFor(() => expect(activatePrintingContract).toHaveBeenCalledTimes(1));
    } finally {
      useAccountingSpy.mockRestore();
    }
  });
});