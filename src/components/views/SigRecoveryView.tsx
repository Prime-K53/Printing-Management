import React from 'react';
import { PageShell } from '../common/ui';
import { FinanceSigRecoveryWorkspace } from '../contracts/FinanceSigRecoveryWorkspace';

export const SigRecoveryView: React.FC = () => {
  return (
    <PageShell>
      <FinanceSigRecoveryWorkspace />
    </PageShell>
  );
};
