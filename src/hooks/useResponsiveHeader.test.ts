import { describe, expect, it } from 'vitest';
import { resolveHeaderTier } from './useResponsiveHeader';

describe('resolveHeaderTier', () => {
  it('only reports wide when the full topbar row fits', () => {
    expect(resolveHeaderTier(1920)).toBe('wide');
    expect(resolveHeaderTier(1536)).toBe('wide');
  });

  it('uses medium for laptop widths that previously squeezed the wide row', () => {
    expect(resolveHeaderTier(1535)).toBe('medium');
    expect(resolveHeaderTier(1280)).toBe('medium');
    expect(resolveHeaderTier(1024)).toBe('medium');
  });

  it('falls back to compact then mobile', () => {
    expect(resolveHeaderTier(1023)).toBe('compact');
    expect(resolveHeaderTier(640)).toBe('compact');
    expect(resolveHeaderTier(639)).toBe('mobile');
    expect(resolveHeaderTier(375)).toBe('mobile');
  });
});
