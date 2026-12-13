import React, { Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { importWithRetry, isDynamicImportError, lazyWithRetry } from './lazyWithRetry';

describe('lazyWithRetry', () => {
  it('recognizes dynamic import and chunk load errors', () => {
    expect(isDynamicImportError(new TypeError('Failed to fetch dynamically imported module: https://example.com/Home.tsx'))).toBe(true);
    expect(isDynamicImportError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isDynamicImportError(new Error('Loading chunk 42 failed'))).toBe(true);
    expect(isDynamicImportError(new Error('Validation failed'))).toBe(false);
  });

  it('retries transient dynamic import errors and succeeds', async () => {
    let attempts = 0;
    const result = await importWithRetry(
      async () => {
        attempts++;
        if (attempts < 3) {
          throw new TypeError('Failed to fetch dynamically imported module: HomeWorkflowView.tsx');
        }
        return { ok: true };
      },
      [1, 1]
    );
    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(3);
  });

  it('does not retry non-module application errors', async () => {
    let attempts = 0;
    await expect(
      importWithRetry(
        async () => {
          attempts++;
          throw new Error('Syntax or runtime error');
        },
        [1, 1]
      )
    ).rejects.toThrow('Syntax or runtime error');
    expect(attempts).toBe(1);
  });

  it('renders a recovered lazy component via lazyWithRetry', async () => {
    const FakeView: React.FC<{ title: string }> = ({ title }) => <div>{title}</div>;
    const importer = vi
      .fn<() => Promise<{ default: typeof FakeView }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: FakeView.tsx'))
      .mockResolvedValueOnce({ default: FakeView });

    const LazyView = lazyWithRetry(importer, { reloadOnFailure: false });
    render(
      <Suspense fallback={<div>Loading...</div>}>
        <LazyView title="Workflow Home" />
      </Suspense>
    );

    await waitFor(() => {
      expect(screen.getByText('Workflow Home')).toBeInTheDocument();
    });
    expect(importer).toHaveBeenCalledTimes(2);
  });
});
