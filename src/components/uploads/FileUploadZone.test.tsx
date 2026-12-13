import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/uploadApi', () => ({
  uploadApi: { validateFile: vi.fn() },
  UPLOAD_ACCEPT: 'application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg',
  UPLOAD_MAX_BYTES: 10 * 1024 * 1024,
}));

import { FileUploadZone } from './FileUploadZone';
import { uploadApi } from '../../services/uploadApi';

const validateFile = uploadApi.validateFile as unknown as ReturnType<typeof vi.fn>;

function makePdf(name = 'contract.pdf'): File {
  return new File(['%PDF-1.7\nbody'], name, { type: 'application/pdf' });
}

describe('FileUploadZone', () => {
  beforeEach(() => {
    validateFile.mockReset();
  });

  it('surfaces a file as validated only after the server approves it', async () => {
    const file = makePdf();
    validateFile.mockResolvedValue({
      ok: true,
      format: 'pdf',
      sizeBytes: file.size,
      maxSizeBytes: 10 * 1024 * 1024,
      code: 'UPLOAD_OK',
      message: 'PDF file validated.',
    });
    const onValidatedChange = vi.fn();

    const { container } = render(
      <FileUploadZone onValidatedChange={onValidatedChange} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(onValidatedChange).toHaveBeenLastCalledWith([
        { file, format: 'pdf', sizeBytes: file.size },
      ])
    );
    expect(validateFile).toHaveBeenCalledWith(file);
    expect(screen.getByText('contract.pdf')).toBeInTheDocument();
  });

  it('shows a server rejection and never emits the file as validated', async () => {
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    validateFile.mockResolvedValue({
      ok: false,
      format: null,
      sizeBytes: file.size,
      maxSizeBytes: 10 * 1024 * 1024,
      code: 'UPLOAD_UNSUPPORTED',
      message: 'Unsupported file type. Only PDF, PNG and JPEG files are accepted.',
    });
    const onValidatedChange = vi.fn();
    const onError = vi.fn();

    const { container } = render(
      <FileUploadZone onValidatedChange={onValidatedChange} onError={onError} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0][0]).toMatch(/Unsupported file type/);
    expect(screen.getByText(/Unsupported file type/)).toBeInTheDocument();
    // The emitted set must never contain the rejected file.
    expect(onValidatedChange).toHaveBeenLastCalledWith([]);
  });

  it('rejects an oversized file client-side without calling the server', async () => {
    const file = new File(['x'.repeat(2048)], 'huge.pdf', { type: 'application/pdf' });
    // Force the size over the limit without allocating 10MB.
    Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });
    const onError = vi.fn();

    const { container } = render(<FileUploadZone onError={onError} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0][0]).toMatch(/limit is/);
    expect(validateFile).not.toHaveBeenCalled();
  });
});