import React, { useRef } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import {
  QUICK_ACTIONS,
  type HeaderActionId,
  type HeaderMenuItem,
  type QuickActionDefinition,
} from '../../../config/navigation';
import { DropdownPanel } from './DropdownPanel';
import { HeaderMenuItems } from './HeaderMenuItems';

const toMenuItem = (action: QuickActionDefinition): HeaderMenuItem => ({
  id: `quick-${action.id}`,
  label: action.label,
  icon: action.icon,
  shortcut: action.shortcut,
  action: action.action,
  tone: action.tone === 'gold' ? 'accent' : 'default',
});

const actionTitle = (action: QuickActionDefinition) =>
  action.shortcut ? `${action.label} (${action.shortcut})` : action.label;

/** The single most common create action, used by the split button's main face. */
const PRIMARY_CREATE_ACTION = QUICK_ACTIONS.find(action => action.id === 'invoice') ?? QUICK_ACTIONS[0];

interface QuickActionsBarProps {
  openMenuId: string | null;
  onOpenChange: (id: string | null) => void;
  onAction: (action: HeaderActionId) => void;
}

/**
 * The single create entry point in the top bar, shown at every breakpoint:
 * a primary action face (New Invoice) plus a chevron menu carrying every
 * quick action. The label collapses to icon-only below 1024px (CSS) so the
 * control never competes with the company context cluster for row space.
 */
export const QuickActionsBar: React.FC<QuickActionsBarProps> = ({
  openMenuId,
  onOpenChange,
  onAction,
}) => {
  const menuRef = useRef<HTMLButtonElement>(null);
  const buttonId = 'hdr-new-button';
  const panelId = 'hdr-new-menu';
  const open = openMenuId === 'quick-new';

  const handleSelect = (item: HeaderMenuItem) => {
    onOpenChange(null);
    if (item.action) onAction(item.action);
    window.setTimeout(() => menuRef.current?.focus(), 0);
  };

  return (
    <div className="hdr-quick-actions" aria-label="Quick actions">
      <div className="hdr-new">
        <button
          type="button"
          className="hdr-new-face"
          onClick={() => onAction(PRIMARY_CREATE_ACTION.action)}
          title={actionTitle(PRIMARY_CREATE_ACTION)}
          aria-label={actionTitle(PRIMARY_CREATE_ACTION)}
        >
          <Plus aria-hidden="true" className="hdr-new-icon" />
          <span className="hdr-new-label">New</span>
        </button>
        <button
          ref={menuRef}
          id={buttonId}
          type="button"
          className="hdr-new-toggle"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label="More create actions"
          title="More create actions"
          onClick={() => onOpenChange(open ? null : 'quick-new')}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!open) onOpenChange('quick-new');
            }
          }}
        >
          <ChevronDown aria-hidden="true" className="hdr-new-chevron" />
        </button>

        <DropdownPanel
          id={panelId}
          open={open}
          onClose={() => onOpenChange(null)}
          anchorRef={menuRef}
          labelledBy={buttonId}
          align="start"
          className="hdr-quick-panel hdr-quick-panel-wide"
        >
          <div className="hdr-menu-heading" aria-hidden="true">
            Create
          </div>
          <HeaderMenuItems items={QUICK_ACTIONS.map(toMenuItem)} onSelect={handleSelect} />
        </DropdownPanel>
      </div>
    </div>
  );
};
