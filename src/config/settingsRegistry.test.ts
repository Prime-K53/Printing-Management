import { describe, it, expect } from 'vitest';
import { SETTINGS_REGISTRY, SETTINGS_FLAT, searchSettings, duplicateReaders } from './settingsRegistry';

describe('settings registry', () => {
  it('has 10 categories and 36 destinations', () => {
    expect(SETTINGS_REGISTRY).toHaveLength(10);
    expect(SETTINGS_FLAT).toHaveLength(36);
  });

  it('every destination has owner and permission', () => {
    for (const d of SETTINGS_FLAT) {
      expect(d.owner).toBeTruthy();
      expect(d.permission).toBeTruthy();
    }
  });

  it('global search spans all categories', () => {
    const r = searchSettings('currency');
    expect(r.length).toBeGreaterThan(0);
    expect(r.some(d => d.label.includes('Currencies'))).toBe(true);
  });

  it('duplicateReaders returns array', () => {
    expect(Array.isArray(duplicateReaders())).toBe(true);
  });
});