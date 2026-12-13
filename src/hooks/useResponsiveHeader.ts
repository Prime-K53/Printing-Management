import { useEffect, useState } from 'react';

export type HeaderTier = 'wide' | 'medium' | 'compact' | 'mobile';

export type ViewportBand =
  | 'phone-sm'
  | 'phone'
  | 'phone-lg'
  | 'tablet-sm'
  | 'tablet-portrait'
  | 'tablet-landscape'
  | 'desktop';

export type DeviceClass = 'mobile' | 'tablet' | 'desktop';

export interface ResponsiveHeaderState {
  tier: HeaderTier;
  band: ViewportBand;
  deviceClass: DeviceClass;
  width: number;
  height: number;
  isLandscape: boolean;
  /** True below 600px (small/standard/large phones) — uses bottom bar + full-screen hub browser. */
  isPhone: boolean;
  /** True between 600px and 1199px (small/portrait/landscape tablets) — uses collapsible drawer. */
  isTablet: boolean;
  /** True at 1200px and above — uses persistent desktop sidebar and dense grids. */
  isDesktop: boolean;
  /** True below 1200px where the persistent desktop sidebar switches to drawer/mobile nav. */
  isNarrow: boolean;
}

export function resolveHeaderTier(width: number): HeaderTier {
  // 'wide' only when the full context cluster (company + FY + New + search)
  // plus the priority menus comfortably fit on one row.
  if (width >= 1536) return 'wide';
  if (width >= 1024) return 'medium';
  if (width >= 640) return 'compact';
  return 'mobile';
}

export function resolveViewportBand(width: number): ViewportBand {
  if (width < 360) return 'phone-sm';
  if (width < 390) return 'phone';
  if (width < 600) return 'phone-lg';
  if (width < 768) return 'tablet-sm';
  if (width < 900) return 'tablet-portrait';
  if (width < 1200) return 'tablet-landscape';
  return 'desktop';
}

export function resolveDeviceClass(width: number): DeviceClass {
  if (width < 600) return 'mobile';
  if (width < 1200) return 'tablet';
  return 'desktop';
}

/**
 * Tracks viewport dimensions and device breakpoints cleanly across all 7
 * responsive tiers without scattering ad-hoc window listeners across views.
 */
export function useResponsiveHeader(): ResponsiveHeaderState {
  const [size, setSize] = useState(() =>
    typeof window === 'undefined'
      ? { width: 1440, height: 900 }
      : { width: window.innerWidth, height: window.innerHeight }
  );

  useEffect(() => {
    let frame = 0;

    const handleResize = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() =>
        setSize({ width: window.innerWidth, height: window.innerHeight })
      );
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  const { width, height } = size;
  const band = resolveViewportBand(width);
  const deviceClass = resolveDeviceClass(width);

  return {
    tier: resolveHeaderTier(width),
    band,
    deviceClass,
    width,
    height,
    isLandscape: width > height,
    isPhone: width < 600,
    isTablet: width >= 600 && width < 1200,
    isDesktop: width >= 1200,
    isNarrow: width < 1200,
  };
}
