import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AVATAR_PALETTE,
  Avatar,
  AvatarStack,
  getAvatarColor,
  getAvatarFontSize,
  getAvatarInitials,
  getAvatarStatusSize,
} from './Avatar';

describe('Avatar & AvatarStack', () => {
  it('derives two initials consistently across name formats', () => {
    expect(getAvatarInitials('Chanda Mwansa')).toBe('CM');
    expect(getAvatarInitials('Prime Press Malawi')).toBe('PP');
    expect(getAvatarInitials('Admin')).toBe('AD');
    expect(getAvatarInitials('Z')).toBe('Z');
  });

  it('picks a deterministic non-gray palette color from a hash of the name', () => {
    const colorA1 = getAvatarColor('Chanda Mwansa');
    const colorA2 = getAvatarColor('chanda mwansa');
    expect(colorA1).toBe(colorA2);
    expect(AVATAR_PALETTE).toContain(colorA1);
  });

  it('enforces the fixed scale, ~40% initials sizing, and circle vs square shape', () => {
    for (const size of [24, 32, 40, 64] as const) {
      expect(getAvatarFontSize(size)).toBeCloseTo(size * 0.4, -0.5);
      expect(getAvatarStatusSize(size)).toBe(size / 4);
    }

    const { rerender } = render(<Avatar name="Chanda Mwansa" size={40} shape="circle" status="online" />);
    const person = screen.getByRole('img', { name: 'Chanda Mwansa (Online)' });
    expect(person).toHaveAttribute('data-avatar-size', '40');
    expect(person).toHaveAttribute('data-avatar-shape', 'circle');
    expect(person).toHaveTextContent('CM');
    const dot = person.querySelector('[data-avatar-status="online"]') as HTMLElement;
    expect(dot).toBeTruthy();
    expect(dot.style.width).toBe('10px');
    expect(dot.style.height).toBe('10px');
    expect(dot.style.boxShadow).toContain('2px');

    rerender(<Avatar name="Print Team" size={64} shape="square" />);
    const team = screen.getByRole('img', { name: 'Print Team' });
    expect(team).toHaveAttribute('data-avatar-shape', 'square');
    expect(team).toHaveTextContent('PT');
  });

  it('falls back from a broken photo to initials instead of a silhouette', () => {
    const { container } = render(<Avatar name="Alice Banda" src="https://broken.invalid/a.png" size={32} />);
    const img = container.querySelector('img');
    expect(img).toBeTruthy();
    fireEvent.error(img!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Alice Banda' })).toHaveTextContent('AB');
  });

  it('overlaps faces by ~30%, keeps a 2px ring, and shows +N after 4 faces', () => {
    const items = [
      { id: 1, name: 'Alice Banda' },
      { id: 2, name: 'Ben Phiri' },
      { id: 3, name: 'Chanda Mwansa' },
      { id: 4, name: 'Dora Tembo' },
      { id: 5, name: 'Elijah Gondwe' },
      { id: 6, name: 'Faith Chirwa' },
    ];
    const { container } = render(<AvatarStack items={items} size={32} />);
    const avatars = container.querySelectorAll('[data-avatar-size="32"]');
    expect(avatars.length).toBe(4);
    const overflow = screen.getByLabelText('2 more');
    expect(overflow).toHaveTextContent('+2');
    expect((overflow as HTMLElement).style.marginLeft).toBe('-10px');
    expect((overflow as HTMLElement).style.boxShadow).toContain('2px');
  });
});
