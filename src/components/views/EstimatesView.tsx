import React, { useCallback, useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { quoteApi } from '../../services/quoteApi';
import { commercialApi } from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, MobileRecordCard, PageHeader, PageShell, Panel, StatusBadge } from '../common/ui';
import { FileText, Printer } from 'lucide-react';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

export const EstimatesView: React.FC = () => {
  const { companyProfile, triggerShortcutNotice, setCurrentView } = useAccounting();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 768;
  const currency = companyProfile.currency || 'K';

  const [estimates, setEstimates] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d: any = await quoteApi.list();
      setEstimates(Array.isArray(d) ? d : d?.quotes || []);
    } catch (e: any) {
      setError(e?.message || 'Failed to load estimates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const convert = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      await quoteApi.approve(id);
      await commercialApi.createJobFromEstimate(id);
      triggerShortcutNotice(`Quote #${id} converted to a production job`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to convert estimate');
    } finally {
      setBusyId(null);
    }
  };

  const convertToSalesOrder = async (id: number) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await quoteApi.convertToSalesOrder(id);
      const so = (res as any)?.salesOrder;
      triggerShortcutNotice(`Estimate #${id} converted to Sales Order ${so?.salesOrderNumber || ''}`);
      await load();
      if (so?.id) setCurrentView('sales-orders');
    } catch (e: any) {
      setError(e?.message || 'Failed to convert estimate to sales order');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Estimates"
        subtitle="Convert accepted estimates into production jobs"
        icon={<FileText className="h-5 w-5" />}
      />
      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      <Panel className="p-0" bodyClassName="p-0">
        {loading ? (
          <div className="p-5"><LoadingState rows={5} /></div>
        ) : estimates.length === 0 ? (
          <div className="p-10 text-center text-body text-slate-500 dark:text-slate-400">No estimates yet.</div>
        ) : isMobileView ? (
          <div className="record-card-list">
            {estimates.map(e => (
              <MobileRecordCard
                key={e.id}
                title={e.quote_number || e.quoteNumber || `#${e.id}`}
                subtitle={e.customer_name || e.customerName || '—'}
                badge={
                  <StatusBadge tone={e.status === 'accepted' ? 'success' : e.status === 'converted_to_sales_order' ? 'info' : 'neutral'}>
                    {e.status === 'converted_to_sales_order' ? 'sales order' : (e.status || '—')}
                  </StatusBadge>
                }
                amount={formatCurrency(Number(e.total ?? 0), currency)}
                actions={
                  <div className="flex flex-wrap justify-end gap-2">
                    {e.status === 'accepted' && (
                      <Button size="sm" variant="primary" disabled={busyId === e.id} onClick={() => convertToSalesOrder(Number(e.id))}>
                        {busyId === e.id ? 'Converting…' : 'Convert to SO'}
                      </Button>
                    )}
                    {e.status === 'converted_to_sales_order' && (
                      <Button size="sm" variant="secondary" onClick={() => setCurrentView('sales-orders')}>Open Sales Orders</Button>
                    )}
                    {e.status === 'accepted' && (
                      <Button size="sm" variant="secondary" disabled={busyId === e.id} onClick={() => convert(Number(e.id))} icon={<Printer className="h-3.5 w-3.5" />}>
                        Create Job
                      </Button>
                    )}
                  </div>
                }
              />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table w-full">
              <thead>
                <tr>
                  <th className="text-left">Estimate #</th>
                  <th className="text-left">Customer</th>
                  <th className="text-right">Total</th>
                  <th className="text-left">Status</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {estimates.map(e => (
                  <tr key={e.id}>
                    <td className="font-mono font-semibold">{e.quote_number || e.quoteNumber || `#${e.id}`}</td>
                    <td>{e.customer_name || e.customerName || '—'}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(Number(e.total ?? 0), currency)}</td>
                    <td><StatusBadge tone={e.status === 'accepted' ? 'success' : e.status === 'converted_to_sales_order' ? 'info' : 'neutral'}>{e.status === 'converted_to_sales_order' ? 'sales order' : (e.status || '—')}</StatusBadge></td>
                    <td className="text-right">
                      <div className="flex justify-end gap-2">
                        {e.status === 'accepted' && (
                          <Button size="sm" variant="primary" disabled={busyId === e.id} onClick={() => convertToSalesOrder(Number(e.id))}>
                            {busyId === e.id ? 'Converting…' : 'Convert to Sales Order'}
                          </Button>
                        )}
                        {e.status === 'converted_to_sales_order' && (
                          <Button size="sm" variant="secondary" onClick={() => setCurrentView('sales-orders')}>Open Sales Orders</Button>
                        )}
                        {e.status === 'accepted' && (
                          <Button size="sm" variant="secondary" disabled={busyId === e.id} onClick={() => convert(Number(e.id))} icon={<Printer className="h-3.5 w-3.5" />}>
                            Create Job
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </PageShell>
  );
};

export default EstimatesView;