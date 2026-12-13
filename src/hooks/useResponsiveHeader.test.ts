import { describe, expect, it } from 'vitest';
import {
  resolveDeviceClass,
  resolveHeaderTier,
  resolveViewportBand,
} from './useResponsiveHeader';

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

describe('resolveViewportBand & resolveDeviceClass', () => {
  it('classifies all 7 responsive device bands accurately', () => {
    expect(resolveViewportBand(320)).toBe('phone-sm');
    expect(resolveViewportBand(359)).toBe('phone-sm');
    expect(resolveViewportBand(360)).toBe('phone');
    expect(resolveViewportBand(389)).toBe('phone');
    expect(resolveViewportBand(390)).toBe('phone-lg');
    expect(resolveViewportBand(599)).toBe('phone-lg');
    expect(resolveViewportBand(600)).toBe('tablet-sm');
    expect(resolveViewportBand(767)).toBe('tablet-sm');
    expect(resolveViewportBand(768)).toBe('tablet-portrait');
    expect(resolveViewportBand(899)).toBe('tablet-portrait');
    expect(resolveViewportBand(900)).toBe('tablet-landscape');
    expect(resolveViewportBand(1199)).toBe('tablet-landscape');
    expect(resolveViewportBand(1200)).toBe('desktop');
    expect(resolveViewportBand(1920)).toBe('desktop');
  });

  it('maps widths to mobile (<600), tablet (600-1199), and desktop (>=1200)', () => {
    expect(resolveDeviceClass(320)).toBe('mobile');
    expect(resolveDeviceClass(599)).toBe('mobile');
    expect(resolveDeviceClass(600)).toBe('tablet');
    expect(resolveDeviceClass(1199)).toBe('tablet');
    expect(resolveDeviceClass(1200)).toBe('desktop');
  });
});

