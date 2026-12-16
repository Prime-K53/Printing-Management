import React, { useEffect } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { FileText } from 'lucide-react';
import { ModalHeader, ModalShell } from '../common/ui';
import { ApiCustomer } from '../../services/commercialApi';
import { CustomerStatementWorkspace } from '../customers/CustomerStatementWorkspace';

export interface CustomerStatementModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  customerId?: number | null;
  lockCustomer?: boolean;
  customersOverride?: ApiCustomer[];
  initialPeriodStart?: string;
  initialPeriodEnd?: string;
  initialStatementType?: 'individual' | 'consolidated';
  initialBranchId?: number | null;
  saveSnapshotOnOpen?: boolean;
  onHistoryChanged?: () => void;
  showHistory?: boolean;
}

export const CustomerStatementModal: React.FC<CustomerStatementModalProps> = (props) => {
  const { isStatementOpen, setIsStatementOpen } = useAccounting();
  const isOpen = props.isOpen !== undefined ? props.isOpen : isStatementOpen;
  const onClose = props.onClose || (() => setIsStatementOpen(false));

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <ModalShell open={isOpen} onClose={onClose} titleId="customer-statement-title" size="3xl">
      <ModalHeader
        title="Customer Billing Statement"
        subtitle="Independent billing-account statements, consolidated institution reporting & statement archive"
        icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
        tone="brand"
        titleId="customer-statement-title"
        onClose={onClose}
      />

      <CustomerStatementWorkspace
        active={isOpen}
        layout="modal"
        customerId={props.customerId}
        lockCustomer={props.lockCustomer}
        customersOverride={props.customersOverride}
        initialPeriodStart={props.initialPeriodStart}
        initialPeriodEnd={props.initialPeriodEnd}
        initialStatementType={props.initialStatementType}
        initialBranchId={props.initialBranchId}
        saveSnapshotOnOpen={props.saveSnapshotOnOpen}
        onHistoryChanged={props.onHistoryChanged}
        onNavigateRecord={onClose}
        showHistory={props.showHistory ?? true}
      />
    </ModalShell>
  );
};
