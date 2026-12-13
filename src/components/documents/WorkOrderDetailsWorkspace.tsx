import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  EyeOff,
  Factory,
  Layers,
  Printer,
  RefreshCw,
  Truck,
  User,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  navigateByRecordReference,
  openCustomerRecord,
  openInventoryRecord,
} from '../../services/recordNavigation';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  Button,
  EmptyState,
  InlineAlert,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import {
  WorkspaceErrorState,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceRelatedTree,
  WorkspaceSpecRow,
  docStatusTone,
  fmtDate,
  fmtDateTime,
  fmtQty,
  humanizeStatus,
  type RelatedDocNode,
} from './DocumentWorkspaceParts';

export interface WorkOrderDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onUpdateStatus?: (workOrderId: number, status: string) => void;
}

type WoTabId = 'specs' | 'materials' | 'bom' | 'qc' | 'deliveries' | 'related' | 'activity';

const STATUS_TRANSITIONS: Record<string, Array<{ next: string; label: string }>> = {
  pending: [
    { next: 'scheduled', label: 'Schedule' },
    { next: 'in_production', label: 'Start Production' },
  ],
  scheduled: [{ next: 'in_production', label: 'Start Production' }],
  in_production: [
    { next: 'qc', label: 'Send to QC' },
    { next: 'ready', label: 'Mark Ready' },
  ],
  qc: [
    { next: 'ready', label: 'Pass QC (Ready)' },
    { next: 'in_production', label: 'Return to Production' },
  ],
  ready: [{ next: 'delivered', label: 'Mark Delivered' }],
  partially_delivered: [{ next: 'delivered', label: 'Mark Delivered' }],
};

export const WorkOrderDetailsWorkspace: React.FC<WorkOrderDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onUpdateStatus,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<WoTabId>('specs');

  const fmtMoney = (v: string | number | null | undefined) =>
    v === null || v === undefined ? 'Redacted' : formatCurrency(Number(v), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.workOrder) return [];
    const wo = workspace.workOrder;
    const nodes: RelatedDocNode[] = [];
    if (wo.salesOrderNumber) {
      nodes.push({
        id: `so-${wo.salesOrderId}`,
        type: 'Sales Order',
        number: wo.salesOrderNumber,
        status: wo.salesOrderStatus,
        meta: wo.salesOrderDate ? `Ordered ${fmtDate(wo.salesOrderDate)}` : undefined,
        onClick: () =>
          navigateByRecordReference({
            number: wo.salesOrderNumber,
            recordId: wo.salesOrderId,
            recordType: 'sales_order',
            setCurrentView,
          }),
      });
    }
    if (wo.printingJobNumber) {
      nodes.push({
        id: `pj-${wo.printingJobId}`,
        type: 'Printing Job',
        number: wo.printingJobNumber,
        status: wo.printingJobStatus,
      });
    }
    for (const d of workspace.deliveryNotes || []) {
      nodes.push({
        id: `dn-${d.id}`,
        type: 'Delivery Note',
        number: d.deliveryNumber,
        status: d.status,
        meta: `Dispatched ${fmtDate(d.dispatchDate)}${d.recipientName ? ` · ${d.recipientName}` : ''}`,
        onClick: () => setCurrentView('delivery-notes'),
      });
    }
    return nodes;
  }, [workspace, setCurrentView]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Work Orders" onBack={onBack} label="Loading work order & job sheet…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Work Orders" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.workOrder) return null;

  const {
    workOrder,
    customer,
    quantities,
    bomSnapshot = [],
    materials = [],
    qcInspections = [],
    deliveryNotes = [],
    auditEntries = [],
    permissions = {},
  } = workspace;

  const transitions = STATUS_TRANSITIONS[String(workOrder.status || '').toLowerCase()] || [];
  const specEntries = Object.entries(workOrder.specs || {}).filter(
    ([, v]) => v !== null && v !== undefined && v !== ''
  );

  const tabs: TabOption<WoTabId>[] = [
    { id: 'specs', label: 'Job Sheet & Specs' },
    { id: 'materials', label: 'Materials', badge: materials.length || undefined },
    { id: 'bom', label: 'BOM Snapshot', badge: bomSnapshot.length || undefined },
    { id: 'qc', label: 'QC Inspections', badge: qcInspections.length || undefined },
    { id: 'deliveries', label: 'Deliveries', badge: deliveryNotes.length || undefined },
    { id: 'related', label: 'Related Docs', badge: relatedNodes.length || undefined },
    { id: 'activity', label: 'Audit', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Work Orders
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {permissions.canWrite &&
            onUpdateStatus &&
            transitions.map(t => (
              <Button
                key={t.next}
                size="sm"
                variant={t.next === 'completed' || t.next === 'in_progress' ? 'primary' : 'secondary'}
                onClick={() => onUpdateStatus(workOrder.id, t.next)}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t.label}
              </Button>
            ))}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('work_order', workOrder.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified work order job sheet',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print Job Sheet
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      <InlineAlert tone="info">
        <strong>Internal Shop-Floor Document:</strong> This work order is for internal production use only and does not create a customer receivable or show customer pricing.
      </InlineAlert>

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <Factory className="h-3 w-3" /> Internal Production Work Order
              </span>
              <StatusBadge tone={docStatusTone(workOrder.status)}>{humanizeStatus(workOrder.status)}</StatusBadge>
              {!permissions.canReadCosts && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  <EyeOff className="h-3 w-3" /> Costs Redacted
                </span>
              )}
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{workOrder.workOrderNumber}</h1>
            <div className="text-sm font-semibold text-slate-800 dark:text-slate-100">{workOrder.productName}</div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              {customer?.id && (
                <button
                  type="button"
                  onClick={() => {
                    openCustomerRecord(customer.id);
                    setCurrentView('customers');
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline dark:text-blue-400"
                >
                  <User className="h-3.5 w-3.5" />
                  {customer.name}
                </button>
              )}
              <span>Due: {fmtDate(workOrder.dueDate)}</span>
              {workOrder.salesOrderNumber && (
                <span>
                  SO: <span className="font-mono font-semibold">{workOrder.salesOrderNumber}</span>
                </span>
              )}
              {workOrder.printingJobNumber && (
                <span>
                  Job: <span className="font-mono font-semibold">{workOrder.printingJobNumber}</span>
                </span>
              )}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Created by {workOrder.createdBy || '—'}</div>
            <div>{fmtDateTime(workOrder.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Ordered Qty" value={`${fmtQty(quantities.ordered)} ${workOrder.unit}`} />
          <WorkspaceKpiTile
            label="Completed Qty"
            value={`${fmtQty(quantities.completed)} ${workOrder.unit}`}
            tone={Number(quantities.completed) >= Number(quantities.ordered) ? 'success' : 'default'}
          />
          <WorkspaceKpiTile
            label="Remaining to Produce"
            value={`${fmtQty(quantities.remainingToProduce)} ${workOrder.unit}`}
            tone={Number(quantities.remainingToProduce) > 0 ? 'warning' : 'success'}
          />
          <WorkspaceKpiTile
            label="Delivered Qty"
            value={`${fmtQty(quantities.delivered)} ${workOrder.unit}`}
            sub={`To deliver: ${fmtQty(quantities.remainingToDeliver)}`}
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
          <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>
        <div className="p-4">
          {activeTab === 'specs' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-slate-200/80 p-3.5 dark:border-white/[0.08]">
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Product &amp; Order Reference</h2>
                <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  <WorkspaceSpecRow label="Product" value={workOrder.productName} strong />
                  {workOrder.itemSku && (
                    <WorkspaceSpecRow
                      label="Item SKU"
                      value={
                        workOrder.itemId ? (
                          <button
                            type="button"
                            onClick={() => {
                              openInventoryRecord({ recordId: workOrder.itemId, recordNumber: workOrder.itemSku });
                              setCurrentView('inventory');
                            }}
                            className="font-mono text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {workOrder.itemSku}
                          </button>
                        ) : (
                          workOrder.itemSku
                        )
                      }
                      mono
                    />
                  )}
                  <WorkspaceSpecRow label="Line Description" value={workOrder.lineDescription} />
                  <WorkspaceSpecRow label="Due Date" value={fmtDate(workOrder.dueDate)} />
                  <WorkspaceSpecRow label="Production Status" value={humanizeStatus(workOrder.status)} />
                </dl>
                {workOrder.notes && (
                  <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                    <div className="mb-0.5 text-[11px] font-semibold text-slate-500">Production Instructions</div>
                    {workOrder.notes}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-slate-200/80 p-3.5 dark:border-white/[0.08]">
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Technical Specifications</h2>
                {specEntries.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">No structured technical specifications captured.</p>
                ) : (
                  <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {specEntries.map(([k, v]) => (
                      <WorkspaceSpecRow
                        key={k}
                        label={humanizeStatus(k)}
                        value={typeof v === 'object' ? JSON.stringify(v) : String(v)}
                      />
                    ))}
                  </dl>
                )}
              </div>
            </div>
          )}

          {activeTab === 'materials' && (
            materials.length === 0 ? (
              <EmptyState
                icon={<Layers className="h-6 w-6" />}
                title="No material requirements"
                description="Material requirements linked to the printing job will appear here."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                    <tr>
                      <th className="px-3">Material</th>
                      <th className="px-3">Role</th>
                      <th className="px-3 text-right">Planned</th>
                      <th className="px-3 text-right">Reserved</th>
                      <th className="px-3 text-right">Issued</th>
                      <th className="px-3 text-right">On Hand</th>
                      {permissions.canReadCosts && (
                        <>
                          <th className="px-3 text-right">Est. Unit Cost</th>
                          <th className="px-3 text-right">Est. Total</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {materials.map((m: any) => (
                      <tr key={m.id} className="h-9">
                        <td className="px-3 py-1.5">
                          <div className="font-medium text-slate-900 dark:text-white">{m.itemName}</div>
                          {m.itemSku && (
                            <button
                              type="button"
                              onClick={() => {
                                openInventoryRecord({ recordId: m.itemId, recordNumber: m.itemSku });
                                setCurrentView('inventory');
                              }}
                              className="font-mono text-[11px] text-blue-700 hover:underline dark:text-blue-400"
                            >
                              {m.itemSku}
                            </button>
                          )}
                        </td>
                        <td className="px-3 text-slate-600 dark:text-slate-300">{humanizeStatus(m.role)}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{fmtQty(m.plannedQty)} {m.unit}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{fmtQty(m.reservedQty)}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{fmtQty(m.issuedQty)}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{fmtQty(m.currentStock)}</td>
                        {permissions.canReadCosts && (
                          <>
                            <td className="px-3 text-right font-mono tabular-nums">{fmtMoney(m.plannedUnitCost)}</td>
                            <td className="px-3 text-right font-mono font-semibold tabular-nums">{fmtMoney(m.plannedTotalCost)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {activeTab === 'bom' && (
            bomSnapshot.length === 0 ? (
              <EmptyState
                icon={<Layers className="h-6 w-6" />}
                title="No BOM snapshot stored"
                description="Frozen Bill of Materials components appear here when captured at order confirmation."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                    <tr>
                      <th className="px-3">#</th>
                      <th className="px-3">Component</th>
                      <th className="px-3 text-right">Qty</th>
                      <th className="px-3 text-right">Wastage %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {bomSnapshot.map((c: any) => (
                      <tr key={c.index} className="h-9">
                        <td className="px-3 font-mono text-slate-500">{c.index}</td>
                        <td className="px-3 font-medium text-slate-900 dark:text-white">
                          {c.sku ? <span className="mr-1.5 font-mono text-slate-500">{c.sku}</span> : null}
                          {c.name}
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums">{fmtQty(c.quantity)} {c.unit}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{c.wastagePct != null ? `${c.wastagePct}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {activeTab === 'qc' && (
            qcInspections.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck className="h-6 w-6" />}
                title="No QC inspections recorded"
                description="Quality control inspection checks for the linked printing job appear here."
              />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                <table className="w-full text-left text-xs">
                  <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                    <tr>
                      <th className="px-3">Inspected</th>
                      <th className="px-3">Inspector</th>
                      <th className="px-3 text-right">Sample</th>
                      <th className="px-3 text-right">Defects</th>
                      <th className="px-3">Checks</th>
                      <th className="px-3">Disposition</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {qcInspections.map((q: any) => (
                      <tr key={q.id} className="h-9">
                        <td className="px-3">{fmtDateTime(q.inspectedAt)}</td>
                        <td className="px-3">{q.inspector}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{q.sampleSize}</td>
                        <td className="px-3 text-right font-mono tabular-nums">{q.defectCount}</td>
                        <td className="px-3 text-[11px] text-slate-600 dark:text-slate-300">
                          Reg: {q.registrationOk ? 'OK' : 'Fail'} · Density: {q.printDensityOk ? 'OK' : 'Fail'} · Bind: {q.bindingOk ? 'OK' : 'Fail'}
                        </td>
                        <td className="px-3">
                          <StatusBadge tone={q.disposition === 'pass' ? 'success' : q.disposition === 'rework' ? 'warning' : 'danger'}>
                            {humanizeStatus(q.disposition)}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {activeTab === 'deliveries' && (
            deliveryNotes.length === 0 ? (
              <EmptyState
                icon={<Truck className="h-6 w-6" />}
                title="No deliveries dispatched"
                description="Delivery notes fulfilling this sales order line will appear here."
              />
            ) : (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.08]">
                {deliveryNotes.map((d: any) => (
                  <div key={d.id} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCurrentView('delivery-notes')}
                        className="font-mono font-bold text-blue-700 hover:underline dark:text-blue-400"
                      >
                        {d.deliveryNumber}
                      </button>
                      <StatusBadge tone={docStatusTone(d.status)}>{humanizeStatus(d.status)}</StatusBadge>
                      {d.recipientName && <span className="text-slate-500">· {d.recipientName}</span>}
                    </div>
                    <span className="text-slate-500">{fmtDate(d.dispatchDate)}</span>
                  </div>
                ))}
              </div>
            )
          )}

          {activeTab === 'related' && (
            <WorkspaceRelatedTree rootLabel={workOrder.workOrderNumber} nodes={relatedNodes} />
          )}

          {activeTab === 'activity' && (
            <TransactionAuditTimeline
              entries={auditEntries}
              loading={false}
              error={null}
              notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
              emptyMessage="No audit entries recorded for this work order."
            />
          )}
        </div>
      </div>
    </div>
  );
};
