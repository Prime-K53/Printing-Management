import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, beforeEach } from 'vitest';
import { InstallAppPrompt } from './InstallAppPrompt';
import { installInstructions } from './installer';

function fireBeforeInstallPrompt() {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  Object.defineProperty(event, 'prompt', { value: async () => {} });
  Object.defineProperty(event, 'userChoice', {
    value: Promise.resolve({ outcome: 'dismissed', platform: 'test' }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe('InstallAppPrompt', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('stays hidden until the browser reports the app is installable', () => {
    render(<InstallAppPrompt />);
    expect(screen.queryByLabelText('Install Printing Management System')).toBeNull();
  });

  it('offers an install action once beforeinstallprompt fires', () => {
    render(<InstallAppPrompt />);
    fireBeforeInstallPrompt();
    expect(screen.getByLabelText('Install Printing Management System')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /install app/i })).toBeInTheDocument();
  });

  it('explains manual installation when no prompt is available', () => {
    expect(installInstructions(true)).toMatch(/Add to Home Screen/i);
    expect(installInstructions(false)).toMatch(/Install app/i);
  });
});
