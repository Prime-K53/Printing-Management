import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, PackageCheck, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { MobileRecordCard, ModalBody, ModalHeader, ModalShell } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

export interface TransferReceiveModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const TransferReceiveModal: React.FC<TransferReceiveModalProps> = ({ open, onClose, onSuccess }) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const [transfers, setTransfers] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [receivingId, setReceivingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [receiveQty, setReceiveQty] = useState<Record<number, string>>({});

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const [inTransit, partial] = await Promise.all([
        commercialApi.listStockTransfers('in_transit'),
        commercialApi.listStockTransfers('partially_received').catch(() => []),
      ]);
      const merged = [...(inTransit || []), ...(partial || [])].sort((a, b) => Number(b.id) - Number(a.id));
      setTransfers(merged);
    } catch (e: any) { setError(e?.message || 'Failed to load transfers.'); }
    finally { setLoading(false); }
  };

  const loadDetail = async (id: number) => {
    setDetailLoading(true); setError(null);
    try {
      const t = await commercialApi.getStockTransfer(id);
      setDetail(t);
      const q: Record<number, string> = {};
      for (const l of t.lines || []) q[Number(l.id)] = String(l.remaining_qty ?? Math.max(0, Number(l.quantity) - Number(l.received_qty)));
      setReceiveQty(q);
    } catch (e: any) { setError(e?.message || 'Failed to load transfer details.'); }
    finally { setDetailLoading(false); }
  };

  useEffect(() => { if (open) { void load(); setExpandedId(null); setDetail(null); } }, [open]);
  if (!open) return null;

  const toggle = async (id: number) => {
    if (expandedId === id) { setExpandedId(null); setDetail(null); return; }
    setExpandedId(id);
    await loadDetail(id);
  };

  const receive = async (id: number, partialReceive: boolean) => {
    setReceivingId(id); setError(null);
    try {
      const payload = partialReceive && detail?.lines ? {
        lines: detail.lines
          .map((l: any) => ({ lineId: Number(l.id), receivedQty: receiveQty[Number(l.id)] ?? l.remaining_qty }))
          .filter((l: any) => Number(l.receivedQty) > 0),
      } : {};
      const result = await commercialApi.receiveStockTransfer(id, payload);
      onSuccess(`Received transfer ${result.transferNumber} ${result.partial ? '(partial)' : 'fully'} into ${result.toLocation}.`);
      await load();
      if (result.partial) await loadDetail(id); else { setExpandedId(null); setDetail(null); }
    } catch (e: any) { setError(e?.message || 'Failed to receive transfer.'); }
    finally { setReceivingId(null); }
  };

  return (
    <ModalShell open={open} onClose={onClose} titleId="transfer-receive-modal-title" size="4xl">
      <ModalHeader
          titleId="transfer-receive-modal-title" title="Receive Transfers" subtitle="Receive in-transit or partially received transfers (full or partial by line)" tone="brand" icon={<PackageCheck className="h-4 w-4" />} onClose={onClose} />
      <ModalBody columns={1}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body text-slate-500">Showing <span className="font-semibold">in_transit</span> and <span className="font-semibold">partially_received</span> transfers.</p>
          <button type="button" onClick={() => void load()} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-2xs"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
        </div>
        {error && <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-body text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{error}</span></div>}
        {isMobileLayout ? (
          loading ? (
            <div className="py-8 text-center text-body text-slate-400">Loading…</div>
          ) : transfers.length === 0 ? (
            <div className="py-8 text-center text-body text-slate-400">No receivable transfers.</div>
          ) : (
            <div className="record-card-list">
              {transfers.map(t => {
                const isExpanded = expandedId === Number(t.id);
                return (
                  <div key={t.id} className="space-y-2">
                    <MobileRecordCard
                      title={t.transfer_number}
                      subtitle={`${t.from_location} → ${t.to_location}`}
                      badge={<span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-white/10 dark:text-slate-300">{t.status}</span>}
                      amount={`${Number(t.received_qty || 0)}/${Number(t.total_qty || 0)}`}
                      amountLabel="Received"
                      fields={[{ label: 'Date', value: t.transfer_date, mono: true }]}
                      actions={
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void toggle(Number(t.id))}>
                            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            {isExpanded ? 'Hide lines' : 'Partial receive'}
                          </button>
                          <button type="button" disabled={receivingId === Number(t.id)} onClick={() => void receive(Number(t.id), false)} className="btn btn-primary btn-sm disabled:opacity-50">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {receivingId === Number(t.id) ? 'Receiving…' : 'Receive All'}
                          </button>
                        </div>
                      }
                    />
                    {isExpanded && (
                      <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-slate-800/40">
                        {detailLoading || !detail ? (
                          <div className="text-body text-slate-400">Loading lines…</div>
                        ) : (
                          <div className="space-y-2.5">
                            {(detail.lines || []).map((l: any) => {
                              const remaining = Math.max(0, Number(l.quantity) - Number(l.received_qty));
                              return (
                                <div key={l.id} className="rounded-lg border border-slate-200/70 bg-white p-2.5 text-xs dark:border-white/[0.06] dark:bg-slate-900">
                                  <div className="font-semibold text-slate-800 dark:text-slate-100">{l.sku} — {l.item_name}</div>
                                  <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-slate-500">
                                    <span>Qty: {l.quantity}</span>
                                    <span>Received: {l.received_qty}</span>
                                    <span>Remaining: {remaining}</span>
                                  </div>
                                  <div className="mt-2 flex items-center justify-between gap-2">
                                    <label className="text-[11px] font-medium text-slate-500">Receive now</label>
                                    <input
                                      type="number"
                                      min="0"
                                      max={remaining}
                                      step="0.0001"
                                      value={receiveQty[Number(l.id)] ?? String(remaining)}
                                      onChange={e => setReceiveQty(p => ({ ...p, [Number(l.id)]: e.target.value }))}
                                      className="app-input w-28 text-right font-mono text-2xs"
                                      disabled={remaining <= 0}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                            <div className="flex justify-end">
                              <button type="button" disabled={receivingId === Number(t.id)} onClick={() => void receive(Number(t.id), true)} className="btn btn-secondary btn-sm disabled:opacity-50">
                                <CheckCircle2 className="h-3.5 w-3.5" />Receive Selected Qty
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Transfer</th>
                    <th>Route</th>
                    <th>Date</th>
                    <th className="text-right">Received</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr><td colSpan={5} className="py-6 text-center text-slate-400">Loading…</td></tr>
                  ) : transfers.length === 0 ? (
                    <tr><td colSpan={5} className="py-6 text-center text-slate-400">No receivable transfers.</td></tr>
                  ) : transfers.map(t => (
                    <>
                      <tr key={t.id}>
                        <td className="font-semibold text-slate-700 dark:text-slate-200">
                          <button type="button" className="inline-flex items-center gap-1 hover:text-brand" onClick={() => void toggle(Number(t.id))}>
                            {expandedId === Number(t.id) ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            {t.transfer_number}
                          </button>
                          <div className="text-2xs font-normal text-slate-400">{t.status}</div>
                        </td>
                        <td className="text-slate-600 dark:text-slate-300">{t.from_location} → {t.to_location}</td>
                        <td className="font-mono text-slate-500">{t.transfer_date}</td>
                        <td className="text-right font-mono">{Number(t.received_qty || 0)}/{Number(t.total_qty || 0)}</td>
                        <td className="text-right">
                          <button type="button" disabled={receivingId === Number(t.id)} onClick={() => void receive(Number(t.id), false)} className="btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-2xs disabled:opacity-50">
                            <CheckCircle2 className="h-3.5 w-3.5" />{receivingId === Number(t.id) ? 'Receiving…' : 'Receive All'}
                          </button>
                        </td>
                      </tr>
                      {expandedId === Number(t.id) && (
                        <tr key={`${t.id}-detail`}>
                          <td colSpan={5} className="bg-slate-50/70 px-3 py-3 dark:bg-slate-800/30">
                            {detailLoading || !detail ? <div className="text-slate-400">Loading lines…</div> : (
                              <div className="space-y-2">
                                <div className="surface overflow-hidden">
                                  <div className="overflow-x-auto">
                                    <table className="data-table data-table-compact">
                                      <thead>
                                        <tr>
                                          <th>Item</th>
                                          <th className="text-right">Qty</th>
                                          <th className="text-right">Received</th>
                                          <th className="text-right">Remaining</th>
                                          <th className="text-right">Receive now</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {(detail.lines || []).map((l: any) => {
                                          const remaining = Math.max(0, Number(l.quantity) - Number(l.received_qty));
                                          return (
                                            <tr key={l.id}>
                                              <td>{l.sku} — {l.item_name}</td>
                                              <td className="text-right font-mono">{l.quantity}</td>
                                              <td className="text-right font-mono">{l.received_qty}</td>
                                              <td className="text-right font-mono">{remaining}</td>
                                              <td className="text-right">
                                                <input type="number" min="0" max={remaining} step="0.0001" value={receiveQty[Number(l.id)] ?? String(remaining)} onChange={e => setReceiveQty(p => ({ ...p, [Number(l.id)]: e.target.value }))} className="app-input w-28 text-right font-mono text-2xs" disabled={remaining <= 0} />
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                                <div className="flex justify-end gap-2">
                                  <button type="button" disabled={receivingId === Number(t.id)} onClick={() => void receive(Number(t.id), true)} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-2xs disabled:opacity-50">
                                    <CheckCircle2 className="h-3.5 w-3.5" />Receive Selected Qty
                                  </button>
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </ModalBody>
      <footer className="modal-foot">
        <button type="button" onClick={onClose} className="btn btn-secondary">Close</button>
      </footer>
    </ModalShell>
  );
};

export default TransferReceiveModal;
