import React, { useEffect, useState } from 'react';

/** Fixed avatar diameter scale in pixels. */
export type AvatarSize = 24 | 32 | 40 | 64;

/** Circles represent people; rounded squares represent teams, companies, and workspaces. */
export type AvatarShape = 'circle' | 'square';

/** Semantic presence indicator rendered at the bottom-right corner. */
export type AvatarStatus = 'online' | 'away' | 'busy' | 'offline';

export interface AvatarProps {
  /** Person, team, or workspace name used for initials, color hash, and accessible label. */
  name: string;
  /** Optional photo URL. Falls back seamlessly to deterministic initials if absent or broken. */
  src?: string | null;
  /** Fixed pixel size scale: 24, 32, 40, or 64. Defaults to 32. */
  size?: AvatarSize;
  /** Shape communicates identity at a glance: circle for people, rounded square for teams/workspaces. */
  shape?: AvatarShape;
  /** Optional presence status dot (quarter width, bottom right, 2px page-colored ring). */
  status?: AvatarStatus;
  /** CSS color for the 2px ring around status dots and stacked avatars. Defaults to page surface. */
  ringColor?: string;
  /** Optional extra CSS classes. */
  className?: string;
  /** Optional alt/aria label override. */
  label?: string;
}

export interface AvatarStackItem {
  id?: string | number;
  name: string;
  src?: string | null;
  shape?: AvatarShape;
  status?: AvatarStatus;
}

export interface AvatarStackProps {
  items: AvatarStackItem[];
  /** Fixed pixel size scale shared across every face and the +N overflow counter. */
  size?: AvatarSize;
  /** Maximum number of visible faces before collapsing into +N. Defaults to 4. */
  max?: number;
  /** Default shape for faces that do not specify one. Defaults to circle (people). */
  shape?: AvatarShape;
  /** CSS color for the 2px ring around overlapping faces. Defaults to page surface. */
  ringColor?: string;
  /** Optional extra CSS classes for the stack wrapper. */
  className?: string;
}

/**
 * Curated, high-contrast non-gray palette (all WCAG AA >= 4.5:1 with #FFFFFF text).
 * The same name hashes to the exact same color across every screen and session.
 */
export const AVATAR_PALETTE: readonly string[] = [
  '#0F544C', // deep forest teal
  '#1D4ED8', // royal cobalt
  '#9A3412', // burnt sienna
  '#6D28D9', // deep violet
  '#047857', // emerald pine
  '#BE123C', // crimson berry
  '#0369A1', // ocean cerulean
  '#B45309', // amber ochre
  '#4338CA', // deep indigo
  '#0E7490', // petrol cyan
  '#86198F', // rich plum
  '#15803D', // moss green
];

const STATUS_META: Record<AvatarStatus, { color: string; label: string }> = {
  online: { color: '#16a34a', label: 'Online' },
  away: { color: '#d97706', label: 'Away' },
  busy: { color: '#dc2626', label: 'Busy' },
  offline: { color: '#64748b', label: 'Offline' },
};

const DEFAULT_RING_COLOR = 'var(--color-surface, #ffffff)';

/** Stable FNV-1a 32-bit unsigned hash over normalized name. */
export function hashAvatarName(name: string): number {
  const normalized = (name || '').trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic background hex color for a given name. Never returns gray. */
export function getAvatarColor(name: string): string {
  const idx = hashAvatarName(name) % AVATAR_PALETTE.length;
  return AVATAR_PALETTE[idx];
}

/**
 * Extracts up to two uppercase initials from a name.
 * - "Chanda Mwansa" -> "CM"
 * - "Prime Books Malawi" -> "PB"
 * - "Admin" -> "AD"
 * - "A" -> "A"
 */
export function getAvatarInitials(name: string): string {
  const cleaned = (name || '').trim();
  if (!cleaned) return '??';
  const parts = cleaned
    .split(/[\s\-_/.]+/)
    .map(p => p.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean);
  if (parts.length === 0) return cleaned.slice(0, 2).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

/** Initials font size at ~40% of avatar diameter (24->10, 32->13, 40->16, 64->26). */
export function getAvatarFontSize(size: AvatarSize): number {
  return Math.round(size * 0.4);
}

/** Status dot diameter at exactly one quarter of avatar width (24->6, 32->8, 40->10, 64->16). */
export function getAvatarStatusSize(size: AvatarSize): number {
  return size / 4;
}

/** Rounded-square corner radius proportional to size (25% of width). */
function getRadius(size: AvatarSize, shape: AvatarShape): string {
  return shape === 'circle' ? '9999px' : `${Math.round(size * 0.25)}px`;
}

export const Avatar: React.FC<AvatarProps> = ({
  name,
  src,
  size = 32,
  shape = 'circle',
  status,
  ringColor = DEFAULT_RING_COLOR,
  className = '',
  label,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const showImage = Boolean(src && src.trim().length > 0 && !imgFailed);
  const initials = getAvatarInitials(name);
  const bgColor = getAvatarColor(name);
  const fontSize = getAvatarFontSize(size);
  const dotSize = getAvatarStatusSize(size);
  const radius = getRadius(size, shape);
  const statusInfo = status ? STATUS_META[status] : null;
  const accessibleLabel =
    label || (statusInfo ? `${name} (${statusInfo.label})` : name || 'Avatar');

  return (
    <span
      role="img"
      aria-label={accessibleLabel}
      title={accessibleLabel}
      data-avatar-size={size}
      data-avatar-shape={shape}
      className={`relative inline-flex shrink-0 select-none items-center justify-center align-middle ${className}`}
      style={{
        width: `${size}px`,
        height: `${size}px`,
      }}
    >
      <span
        className="flex h-full w-full items-center justify-center overflow-hidden font-bold leading-none tracking-[-0.02em] text-white"
        style={{
          borderRadius: radius,
          backgroundColor: bgColor,
          fontSize: `${fontSize}px`,
        }}
      >
        {showImage ? (
          <img
            src={src!}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span aria-hidden="true">{initials}</span>
        )}
      </span>

      {statusInfo && (
        <span
          aria-hidden="true"
          data-avatar-status={status}
          className="absolute rounded-full"
          style={{
            width: `${dotSize}px`,
            height: `${dotSize}px`,
            right: '0px',
            bottom: '0px',
            backgroundColor: statusInfo.color,
            boxShadow: `0 0 0 2px ${ringColor}`,
          }}
        />
      )}
    </span>
  );
};

export const AvatarStack: React.FC<AvatarStackProps> = ({
  items,
  size = 32,
  max = 4,
  shape = 'circle',
  ringColor = DEFAULT_RING_COLOR,
  className = '',
}) => {
  const safeMax = Math.max(1, max);
  const visible = items.slice(0, safeMax);
  const overflow = Math.max(0, items.length - visible.length);
  const overlapPx = -Math.round(size * 0.3);
  const fontSize = getAvatarFontSize(size);
  const overflowRadius = getRadius(size, shape);

  return (
    <div
      role="group"
      aria-label={`${items.length} ${shape === 'square' ? 'workspaces' : 'people'}`}
      className={`inline-flex items-center ${className}`}
    >
      {visible.map((item, idx) => (
        <span
          key={item.id ?? `${item.name}-${idx}`}
          className="relative inline-flex"
          style={{
            marginLeft: idx === 0 ? 0 : `${overlapPx}px`,
            zIndex: visible.length - idx + (overflow > 0 ? 1 : 0),
            borderRadius: getRadius(size, item.shape ?? shape),
            boxShadow: `0 0 0 2px ${ringColor}`,
          }}
        >
          <Avatar
            name={item.name}
            src={item.src}
            size={size}
            shape={item.shape ?? shape}
            status={item.status}
            ringColor={ringColor}
          />
        </span>
      ))}

      {overflow > 0 && (
        <span
          aria-label={`${overflow} more`}
          title={`${overflow} more`}
          data-avatar-overflow={overflow}
          className="relative inline-flex shrink-0 select-none items-center justify-center font-bold leading-none tabular-nums text-white"
          style={{
            width: `${size}px`,
            height: `${size}px`,
            marginLeft: `${overlapPx}px`,
            zIndex: 0,
            borderRadius: overflowRadius,
            backgroundColor: '#0F544C',
            fontSize: `${Math.max(9, Math.round(fontSize * 0.9))}px`,
            boxShadow: `0 0 0 2px ${ringColor}`,
          }}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
};

export default Avatar;
