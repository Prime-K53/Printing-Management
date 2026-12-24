import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Truck,
  Plus,
  RefreshCw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  FileText,
  X,
  Send,
  CheckSquare,
  Search,
  MapPin,
  UserCheck,
  Navigation,
  WifiOff,
  CloudUpload,
  Ban,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import { LoadingState, MobileRecordCard, ModalBody, ModalHeader, ModalShell, PageHeader, PageShell } from '../common/ui';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { deliveryApi, Driver, GpsReadingPayload, Vehicle } from '../../services/v2Api';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { appDialog, StatusBadge } from '../../design-system';
import { DeliveryNoteDetailsWorkspace } from '../documents/DeliveryNoteDetailsWorkspace';
import {
  captureBrowserGps,
  DriverDeliveryConfirmationModal,
} from './DriverDeliveryConfirmationModal';
import {
  applyLocalDeliveryOverlays,
  DELIVERY_SYNC_CHANGED_EVENT,
  dismissFailedSyncOp,
  enqueueAndTrySyncDeliveryOp,
  flushDeliverySyncQueue,
  generateClientOpId,
  listDeliveryOutbox,
  QueuedDeliveryOp,
  retryFailedSyncOps,
} from '../../services/deliveryOfflineSync';
import { useBackendDocumentPreview } from '../../hooks/useBackendDocumentPreview';
import { DeliveryDisputesPanel } from './DeliveryDisputesPanel';

interface DeliveryNoteLine {
  id?: number;
  description: string;
  quantityDispatched: number;
}

interface DeliveryNote {
  id: number;
  companyId: number;
  deliveryNumber: string;
  customerId: number;
  customerName?: string | null;
  deliveryAddress?: string | null;
  salesOrderId?: number | null;
  salesOrderNumber?: string | null;
  invoiceId: number | null;
  invoiceNumber?: string | null;
  dispatchDate: string;
  dispatchedAt?: string | null;
  dispatchedByUsername?: string | null;
  deliveredAt: string | null;
  assignedDriverId?: number | null;
  driverName: string | null;
  assignedVehicleId?: number | null;
  vehicleReg: string | null;
  recipientName: string | null;
  status: 'prepared' | 'in_transit' | 'delivered' | 'partial' | 'cancelled';
  notes: string | null;
  deliveryCost: string | number;
  cancelledAt?: string | null;
  cancelledByUsername?: string | null;
  cancellationReason?: string | null;
  syncStatus?: string;
  localPendingSync?: boolean;
  attemptCount?: number;
  podSummary?: {
    proofId: number;
    recipientName: string;
    confirmationMode: 'standard' | 'gps_exception';
    gpsLatitude: number | null;
    gpsLongitude: number | null;
    gpsAccuracyMeters: number | null;
    gpsCapturedAt: string | null;
    deliveredAt: string;
    serverVerifiedAt: string;
    hasSignature: boolean;
    hasPhoto: boolean;
    exceptionReason: string | null;
  } | null;
  createdAt: string;
  lines?: DeliveryNoteLine[];
}

export const DeliveryNotesView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200; // card breakpoint matches invoice lists (rich cards: operational fields/actions)
  const { customers, triggerShortcutNotice } = useAccounting();
  const openDocumentPreviewFor = useBackendDocumentPreview();
  const { activeCompany, hasPermission, user } = useAuth();
  const userId = user?.id ?? null;
  const companyId = activeCompany?.id ?? 1;
  const canWrite = hasPermission('delivery:write');
  const canAssign = hasPermission('delivery:assign');
  const canCancelInTransit = hasPermission('delivery:cancel_in_transit');
  const canOverrideGps = hasPermission('delivery:override_gps');

  // Cache holds the raw server lists; offline outbox overlays are applied at
  // render time (`mergedNotes`), so a seeded paint never goes stale offline.
  const initialCache = useMemo(
    () =>
      getViewCache<{ notes: DeliveryNote[]; vehicles: Vehicle[]; drivers: Driver[] }>(
        'delivery-notes:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );
  const [notes, setNotes] = useState<DeliveryNote[]>(() => initialCache?.notes ?? []);
  const [vehicles, setVehicles] = useState<Vehicle[]>(() => initialCache?.vehicles ?? []);
  const [drivers, setDrivers] = useState<Driver[]>(() => initialCache?.drivers ?? []);
  const [outboxOps, setOutboxOps] = useState<QueuedDeliveryOp[]>([]);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const [syncingQueue, setSyncingQueue] = useState(false);

  const [loading, setLoading] = useState(() => !initialCache);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'number_asc' | 'customer_asc'>('date_desc');
  const [activeSection, setActiveSection] = useState<'notes' | 'disputes'>('notes');
  const [openDisputeCount, setOpenDisputeCount] = useState<number>(0);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);
  const [workspaceRefresh, setWorkspaceRefresh] = useState(0);
  const lastRowClickRef = useRef<{ id: number; at: number }>({ id: 0, at: 0 });

  const openNoteWorkspace = useCallback((id: number) => {
    const now = Date.now();
    if (lastRowClickRef.current.id === id && now - lastRowClickRef.current.at < 450) {
      return;
    }
    lastRowClickRef.current = { id, at: now };
    setSelectedNoteId(id);
  }, []);

  // Create Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showFromInvoiceModal, setShowFromInvoiceModal] = useState(false);
  const [invoiceOptions, setInvoiceOptions] = useState<any[]>([]);
  const [fromInvoiceForm, setFromInvoiceForm] = useState({
    invoiceId: '',
    dispatchDate: new Date().toISOString().slice(0, 10),
    notes: '',
  });

  // Lifecycle Action Modals
  const [podConfirmNote, setPodConfirmNote] = useState<DeliveryNote | null>(null);

  const [assignModalNote, setAssignModalNote] = useState<DeliveryNote | null>(null);
  const [assignForm, setAssignForm] = useState({
    assignedDriverId: '',
    assignedVehicleId: '',
    notes: '',
  });
  const [assignSaving, setAssignSaving] = useState(false);

  const [dispatchModalNote, setDispatchModalNote] = useState<DeliveryNote | null>(null);
  const [dispatchForm, setDispatchForm] = useState({
    assignedDriverId: '',
    assignedVehicleId: '',
    captureGps: true,
  });
  const [dispatchSaving, setDispatchSaving] = useState(false);

  const [attemptModalNote, setAttemptModalNote] = useState<DeliveryNote | null>(null);
  const [attemptForm, setAttemptForm] = useState<{
    outcome: 'failed' | 'rescheduled';
    reason: string;
    notes: string;
    captureGps: boolean;
  }>({ outcome: 'failed', reason: '', notes: '', captureGps: true });
  const [attemptSaving, setAttemptSaving] = useState(false);

  const [cancelModalNote, setCancelModalNote] = useState<DeliveryNote | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelSaving, setCancelSaving] = useState(false);

  // New Note Form
  const today = new Date().toISOString().slice(0, 10);
  const [newNote, setNewNote] = useState({
    customerId: customers[0]?.id ? String(customers[0].id) : '',
    dispatchDate: today,
    assignedDriverId: '',
    assignedVehicleId: '',
    deliveryAddress: '',
    notes: '',
    deliveryCost: 0,
    lines: [{ description: '', quantityDispatched: 1 }],
  });

  const refreshOutbox = useCallback(async () => {
    try {
      const ops = await listDeliveryOutbox(companyId);
      setOutboxOps(ops);
    } catch {
      // ignore read errors
    }
  }, [companyId]);

  const loadData = useCallback(async () => {
    if (!getViewCache('delivery-notes:list', activeCompany?.id)) {
      setLoading(true);
    }
    try {
      const [nRes, vRes, dRes, dspRes] = await Promise.all([
        deliveryApi.notes(),
        deliveryApi.vehicles(),
        deliveryApi.drivers(),
        deliveryApi.disputes().catch(() => ({ disputes: [] })),
      ]);
      const nextNotes = nRes.deliveryNotes || [];
      const nextVehicles = vRes.vehicles || [];
      const nextDrivers = dRes.drivers || [];
      setNotes(nextNotes);
      setVehicles(nextVehicles);
      setDrivers(nextDrivers);
      const openDisputes = (dspRes.disputes || []).filter(
        (d: any) => d.status === 'open' || d.status === 'investigating'
      ).length;
      setOpenDisputeCount(openDisputes);
      setViewCache(
        'delivery-notes:list',
        { notes: nextNotes, vehicles: nextVehicles, drivers: nextDrivers },
        activeCompany?.id
      );
    } catch (err: any) {
      if (isOnline) {
        triggerShortcutNotice(err?.message || 'Failed to load delivery data', 'error');
      }
    } finally {
      setLoading(false);
    }
    await refreshOutbox();
  }, [triggerShortcutNotice, refreshOutbox, isOnline, activeCompany?.id]);

  const handleSyncPending = useCallback(
    async (retryFailed = false) => {
      if (syncingQueue) return;
      setSyncingQueue(true);
      try {
        const res = retryFailed
          ? await retryFailedSyncOps(companyId)
          : await flushDeliverySyncQueue(companyId);
        await refreshOutbox();
        if (res.applied > 0 || res.replayed > 0) {
          triggerShortcutNotice(
            `Synced ${res.applied + res.replayed} offline delivery record${res.applied + res.replayed === 1 ? '' : 's'} with server`,
            'success'
          );
          await loadData();
          setWorkspaceRefresh(r => r + 1);
        } else if (res.rejected > 0) {
          triggerShortcutNotice(
            `${res.rejected} offline operation(s) require attention — check sync banner`,
            'error'
          );
        } else if (res.offlineAborted) {
          triggerShortcutNotice('Still offline — pending records remain safe locally', 'info');
        }
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to flush offline sync queue', 'error');
      } finally {
        setSyncingQueue(false);
      }
    },
    [companyId, loadData, refreshOutbox, syncingQueue, triggerShortcutNotice]
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onSyncChange = () => {
      void refreshOutbox();
    };
    const onOnline = () => {
      setIsOnline(true);
      void handleSyncPending(false);
    };
    const onOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener(DELIVERY_SYNC_CHANGED_EVENT, onSyncChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener(DELIVERY_SYNC_CHANGED_EVENT, onSyncChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [handleSyncPending, refreshOutbox]);

  // Merge server notes with pending IndexedDB offline ops so driver sees local progress immediately
  const mergedNotes = useMemo(
    () => applyLocalDeliveryOverlays(notes, outboxOps),
    [notes, outboxOps]
  );

  const pendingOps = useMemo(() => outboxOps.filter(o => o.syncState !== 'failed'), [outboxOps]);
  const failedOps = useMemo(() => outboxOps.filter(o => o.syncState === 'failed'), [outboxOps]);

  const activeDrivers = useMemo(() => drivers.filter(d => d.status === 'active'), [drivers]);
  const activeVehicles = useMemo(() => vehicles.filter(v => v.status === 'active'), [vehicles]);

  const getCustomerName = useCallback(
    (customerId: number, fallback?: string | null) => {
      if (fallback) return fallback;
      const c = customers.find(cust => Number(cust.id) === customerId);
      return c ? c.companyName || c.name : `Customer #${customerId}`;
    },
    [customers]
  );

  const getCustomerAddress = useCallback(
    (note: Pick<DeliveryNote, 'customerId' | 'deliveryAddress'>) => {
      if (note.deliveryAddress) return note.deliveryAddress;
      const c: any = customers.find(cust => Number(cust.id) === note.customerId);
      return c?.shippingAddress || c?.billingAddress || c?.address || null;
    },
    [customers]
  );

  const openFromInvoiceModal = async () => {
    try {
      const invoices = await commercialApi.listInvoices();
      const eligible = (Array.isArray(invoices) ? invoices : []).filter((inv: any) => inv.status !== 'voided');
      setInvoiceOptions(eligible);
      setFromInvoiceForm({
        invoiceId: eligible[0]?.id ? String(eligible[0].id) : '',
        dispatchDate: new Date().toISOString().slice(0, 10),
        notes: '',
      });
      setShowFromInvoiceModal(true);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load invoices', 'error');
    }
  };

  const handleCreateFromInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const invoiceId = Number(fromInvoiceForm.invoiceId);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      triggerShortcutNotice('Select an invoice', 'error');
      return;
    }
    try {
      const res = await deliveryApi.createNoteFromInvoice({
        invoiceId,
        dispatchDate: fromInvoiceForm.dispatchDate || undefined,
        notes: fromInvoiceForm.notes || undefined,
        idempotencyKey: `dn-from-invoice-ui-${invoiceId}-${Date.now()}`,
      });
      triggerShortcutNotice(
        `Delivery note ${res.deliveryNote?.deliveryNumber || ''} created as Prepared`,
        'success'
      );
      setShowFromInvoiceModal(false);
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to generate delivery note from invoice', 'error');
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNote.customerId || !newNote.dispatchDate) {
      triggerShortcutNotice('Customer and Dispatch Date are required', 'error');
      return;
    }
    const validLines = newNote.lines.filter(l => l.description.trim() && l.quantityDispatched > 0);
    if (validLines.length === 0) {
      triggerShortcutNotice('At least one item description with quantity > 0 is required', 'error');
      return;
    }

    try {
      const selectedDriver = activeDrivers.find(d => String(d.id) === newNote.assignedDriverId);
      const selectedVehicle = activeVehicles.find(v => String(v.id) === newNote.assignedVehicleId);
      const res = await deliveryApi.createNote({
        customerId: Number(newNote.customerId),
        dispatchDate: newNote.dispatchDate,
        assignedDriverId: selectedDriver ? selectedDriver.id : undefined,
        driverName: selectedDriver?.name,
        assignedVehicleId: selectedVehicle ? selectedVehicle.id : undefined,
        vehicleReg: selectedVehicle?.registration,
        deliveryAddress: newNote.deliveryAddress.trim() || undefined,
        notes: newNote.notes || undefined,
        deliveryCost: Number(newNote.deliveryCost) || 0,
        lines: validLines,
      });
      triggerShortcutNotice(`Delivery note ${res.deliveryNote?.deliveryNumber || ''} created as Prepared`, 'success');
      setShowCreateModal(false);
      setNewNote({
        customerId: customers[0]?.id ? String(customers[0].id) : '',
        dispatchDate: today,
        assignedDriverId: '',
        assignedVehicleId: '',
        deliveryAddress: '',
        notes: '',
        deliveryCost: 0,
        lines: [{ description: '', quantityDispatched: 1 }],
      });
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to create delivery note', 'error');
    }
  };

  // Assign Driver / Vehicle (keeps status as 'prepared')
  const openAssignModal = (note: DeliveryNote) => {
    setAssignModalNote(note);
    setAssignForm({
      assignedDriverId: note.assignedDriverId ? String(note.assignedDriverId) : '',
      assignedVehicleId: note.assignedVehicleId ? String(note.assignedVehicleId) : '',
      notes: note.notes || '',
    });
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModalNote || assignSaving) return;
    if (!assignForm.assignedDriverId && !assignForm.assignedVehicleId) {
      triggerShortcutNotice('Select a driver or vehicle to assign', 'error');
      return;
    }
    setAssignSaving(true);
    try {
      const d = activeDrivers.find(dr => String(dr.id) === assignForm.assignedDriverId);
      const v = activeVehicles.find(vh => String(vh.id) === assignForm.assignedVehicleId);
      await deliveryApi.assignNote(assignModalNote.id, {
        assignedDriverId: d ? d.id : null,
        driverName: d?.name || null,
        assignedVehicleId: v ? v.id : null,
        vehicleReg: v?.registration || null,
        notes: assignForm.notes.trim() || null,
      });
      triggerShortcutNotice(
        `Driver/vehicle assigned to ${assignModalNote.deliveryNumber} (Status remains Prepared)`,
        'success'
      );
      setAssignModalNote(null);
      await loadData();
      setWorkspaceRefresh(r => r + 1);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to assign driver/vehicle', 'error');
    } finally {
      setAssignSaving(false);
    }
  };

  // Dispatch (Prepared -> In Transit)
  const openDispatchModal = (note: DeliveryNote) => {
    setDispatchModalNote(note);
    setDispatchForm({
      assignedDriverId: note.assignedDriverId ? String(note.assignedDriverId) : '',
      assignedVehicleId: note.assignedVehicleId ? String(note.assignedVehicleId) : '',
      captureGps: true,
    });
  };

  const handleDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchModalNote || dispatchSaving) return;
    setDispatchSaving(true);
    try {
      let gps: GpsReadingPayload | null = null;
      if (dispatchForm.captureGps) {
        gps = await captureBrowserGps(5000).catch(() => null);
      }
      const d = activeDrivers.find(dr => String(dr.id) === dispatchForm.assignedDriverId);
      const v = activeVehicles.find(vh => String(vh.id) === dispatchForm.assignedVehicleId);
      const dispatchedAt = new Date().toISOString();

      const outcome = await enqueueAndTrySyncDeliveryOp({
        clientOpId: generateClientOpId(`dispatch-${dispatchModalNote.id}`),
        companyId,
        userId,
        opType: 'delivery.dispatch',
        entityId: dispatchModalNote.id,
        capturedAt: dispatchedAt,
        payload: {
          assignedDriverId: d ? d.id : dispatchModalNote.assignedDriverId || undefined,
          driverName: d?.name || dispatchModalNote.driverName || undefined,
          assignedVehicleId: v ? v.id : dispatchModalNote.assignedVehicleId || undefined,
          vehicleReg: v?.registration || dispatchModalNote.vehicleReg || undefined,
          dispatchedAt,
          gps,
        },
      });

      triggerShortcutNotice(
        outcome.status === 'queued_offline'
          ? `${dispatchModalNote.deliveryNumber} dispatched locally (Pending Offline Sync)`
          : `${dispatchModalNote.deliveryNumber} dispatched — now In Transit`,
        outcome.status === 'queued_offline' ? 'info' : 'success'
      );
      setDispatchModalNote(null);
      await loadData();
      setWorkspaceRefresh(r => r + 1);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to dispatch delivery note', 'error');
    } finally {
      setDispatchSaving(false);
    }
  };

  // Failed Delivery Attempt (In Transit -> keeps In Transit, increments attempts)
  const openAttemptModal = (note: DeliveryNote) => {
    setAttemptModalNote(note);
    setAttemptForm({ outcome: 'failed', reason: '', notes: '', captureGps: true });
  };

  const handleRecordAttemptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attemptModalNote || attemptSaving) return;
    if (attemptForm.reason.trim().length < 3) {
      triggerShortcutNotice('Enter a reason for the unsuccessful delivery attempt (min 3 chars)', 'error');
      return;
    }
    setAttemptSaving(true);
    try {
      let gps: GpsReadingPayload | null = null;
      if (attemptForm.captureGps) {
        gps = await captureBrowserGps(5000).catch(() => null);
      }
      const attemptedAt = new Date().toISOString();
      const outcome = await enqueueAndTrySyncDeliveryOp({
        clientOpId: generateClientOpId(`attempt-${attemptModalNote.id}`),
        companyId,
        userId,
        opType: 'delivery.record_attempt',
        entityId: attemptModalNote.id,
        capturedAt: attemptedAt,
        payload: {
          outcome: attemptForm.outcome,
          reason: attemptForm.reason.trim(),
          notes: attemptForm.notes.trim() || null,
          attemptedAt,
          gps,
        },
      });

      triggerShortcutNotice(
        outcome.status === 'queued_offline'
          ? `Delivery attempt logged offline for ${attemptModalNote.deliveryNumber} (Pending Sync)`
          : `Delivery attempt recorded for ${attemptModalNote.deliveryNumber}`,
        outcome.status === 'queued_offline' ? 'info' : 'success'
      );
      setAttemptModalNote(null);
      await loadData();
      setWorkspaceRefresh(r => r + 1);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to record delivery attempt', 'error');
    } finally {
      setAttemptSaving(false);
    }
  };

  // Transit GPS ping
  const handleRecordTransitGps = async (note: { id: number; deliveryNumber: string }) => {
    try {
      const gps = await captureBrowserGps(10000);
      const outcome = await enqueueAndTrySyncDeliveryOp({
        clientOpId: generateClientOpId(`gps-${note.id}`),
        companyId,
        userId,
        opType: 'delivery.transit_gps',
        entityId: note.id,
        capturedAt: gps.capturedAt || new Date().toISOString(),
        payload: { gps },
      });
      triggerShortcutNotice(
        outcome.status === 'queued_offline'
          ? `GPS ping saved offline for ${note.deliveryNumber} (±${Math.round(gps.accuracyMeters)}m)`
          : `Transit GPS recorded for ${note.deliveryNumber} (±${Math.round(gps.accuracyMeters)}m)`,
        'success'
      );
      await refreshOutbox();
      setWorkspaceRefresh(r => r + 1);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Unable to capture live GPS location', 'error');
    }
  };

  // Reasoned Cancellation
  const openCancelModal = (note: DeliveryNote) => {
    setCancelModalNote(note);
    setCancelReason('');
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelModalNote || cancelSaving) return;
    const reason = cancelReason.trim();
    if (reason.length < 3) {
      triggerShortcutNotice('A cancellation reason (min 3 characters) is required', 'error');
      return;
    }
    setCancelSaving(true);
    try {
      await deliveryApi.cancelNote(cancelModalNote.id, { reason });
      triggerShortcutNotice(`Delivery note ${cancelModalNote.deliveryNumber} cancelled`, 'success');
      setCancelModalNote(null);
      setCancelReason('');
      await loadData();
      setWorkspaceRefresh(r => r + 1);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to cancel delivery note', 'error');
    } finally {
      setCancelSaving(false);
    }
  };

  const addLine = () => {
    setNewNote(prev => ({
      ...prev,
      lines: [...prev.lines, { description: '', quantityDispatched: 1 }],
    }));
  };

  const updateLine = (index: number, field: keyof DeliveryNoteLine, value: any) => {
    setNewNote(prev => {
      const updated = [...prev.lines];
      updated[index] = { ...updated[index], [field]: value };
      return { ...prev, lines: updated };
    });
  };

  const removeLine = (index: number) => {
    if (newNote.lines.length <= 1) return;
    setNewNote(prev => ({
      ...prev,
      lines: prev.lines.filter((_, i) => i !== index),
    }));
  };

  const preparedCount = mergedNotes.filter(n => n.status === 'prepared').length;
  const inTransitCount = mergedNotes.filter(n => n.status === 'in_transit').length;
  const deliveredCount = mergedNotes.filter(n => n.status === 'delivered').length;
  const cancelledCount = mergedNotes.filter(n => n.status === 'cancelled').length;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredNotes = mergedNotes
    .filter(n => {
      if (filterStatus !== 'all' && n.status !== filterStatus) return false;
      if (!normalizedQuery) return true;
      const haystack = [
        n.deliveryNumber,
        n.invoiceNumber || '',
        n.salesOrderNumber || '',
        getCustomerName(n.customerId, n.customerName),
        getCustomerAddress(n) || '',
        n.driverName || '',
        n.vehicleReg || '',
        n.recipientName || '',
        n.cancellationReason || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    })
    .sort((a, b) => {
      if (sortBy === 'date_asc') return String(a.dispatchDate || '').localeCompare(String(b.dispatchDate || ''));
      if (sortBy === 'number_asc') return String(a.deliveryNumber || '').localeCompare(String(b.deliveryNumber || ''));
      if (sortBy === 'customer_asc')
        return getCustomerName(a.customerId, a.customerName).localeCompare(
          getCustomerName(b.customerId, b.customerName)
        );
      return String(b.dispatchDate || '').localeCompare(String(a.dispatchDate || ''));
    });

  const renderStatusBadge = (status: string) => {
    switch (status) {
      case 'prepared':
        return <StatusBadge tone="warning" showIcon>Prepared</StatusBadge>;
      case 'in_transit':
        return <StatusBadge tone="info" showIcon>In Transit</StatusBadge>;
      case 'delivered':
        return <StatusBadge tone="success" showIcon>Delivered</StatusBadge>;
      case 'cancelled':
        return <StatusBadge tone="neutral">Cancelled</StatusBadge>;
      default:
        return <StatusBadge tone="neutral">{status}</StatusBadge>;
    }
  };

  const renderLifecycleModals = () => (
    <>
      {/* Dedicated Driver Delivery Confirmation (POD) Modal */}
      <DriverDeliveryConfirmationModal
        open={Boolean(podConfirmNote)}
        companyId={companyId}
        userId={userId}
        note={podConfirmNote}
        customerName={podConfirmNote ? getCustomerName(podConfirmNote.customerId, podConfirmNote.customerName) : undefined}
        customerAddress={podConfirmNote ? getCustomerAddress(podConfirmNote) : undefined}
        canOverrideGps={canOverrideGps}
        onClose={() => setPodConfirmNote(null)}
        onSubmitted={outcome => {
          triggerShortcutNotice(
            outcome.status === 'queued_offline'
              ? `POD saved offline for ${outcome.deliveryNumber} — Pending Sync`
              : `Delivery confirmed & Proof of Delivery locked for ${outcome.deliveryNumber}`,
            outcome.status === 'queued_offline' ? 'info' : 'success'
          );
          void loadData();
          setWorkspaceRefresh(r => r + 1);
        }}
      />

      {/* Assign Driver & Vehicle Modal */}
      {assignModalNote && (
        <ModalShell open onClose={() => setAssignModalNote(null)} titleId="assign-dn-modal-title" size="md">
          <ModalHeader
            titleId="assign-dn-modal-title"
            title="Assign Driver & Vehicle"
            subtitle={`${assignModalNote.deliveryNumber} — status remains Prepared until dispatched`}
            icon={<UserCheck className="h-5 w-5" />}
            tone="brand"
            onClose={() => setAssignModalNote(null)}
          />
          <ModalBody>
            <form id="assign-dn-form" onSubmit={handleAssignSubmit} className="space-y-4 text-body">
              <div>
                <label className="app-label">Assigned Driver</label>
                <select
                  value={assignForm.assignedDriverId}
                  onChange={e => setAssignForm(prev => ({ ...prev, assignedDriverId: e.target.value }))}
                  className="app-input"
                >
                  <option value="">— Select Active Driver —</option>
                  {activeDrivers.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.licenseNumber}{d.licenseExpiry ? ` · Exp ${String(d.licenseExpiry).slice(0, 10)}` : ''})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="app-label">Assigned Vehicle</label>
                <select
                  value={assignForm.assignedVehicleId}
                  onChange={e => setAssignForm(prev => ({ ...prev, assignedVehicleId: e.target.value }))}
                  className="app-input"
                >
                  <option value="">— Select Active Vehicle —</option>
                  {activeVehicles.map(v => (
                    <option key={v.id} value={v.id}>
                      {v.registration} ({[v.make, v.model].filter(Boolean).join(' ') || 'Fleet'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="app-label">Dispatch Instructions / Notes</label>
                <textarea
                  rows={2}
                  value={assignForm.notes}
                  onChange={e => setAssignForm(prev => ({ ...prev, notes: e.target.value }))}
                  className="app-input"
                  placeholder="Optional loading or gate instructions"
                />
              </div>
            </form>
          </ModalBody>
          <footer className="modal-foot flex items-center justify-end gap-2.5">
            <button type="button" onClick={() => setAssignModalNote(null)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
            <button type="submit" form="assign-dn-form" disabled={assignSaving} className="btn modal-btn-primary">
              {assignSaving ? 'Saving…' : 'Save Assignment'}
            </button>
          </footer>
        </ModalShell>
      )}

      {/* Dispatch Confirmation Modal */}
      {dispatchModalNote && (
        <ModalShell open onClose={() => setDispatchModalNote(null)} titleId="dispatch-dn-modal-title" size="md">
          <ModalHeader
            titleId="dispatch-dn-modal-title"
            title="Start Delivery / Dispatch"
            subtitle={`Confirm departure for ${dispatchModalNote.deliveryNumber} (Prepared → In Transit)`}
            icon={<Send className="h-5 w-5" />}
            tone="brand"
            onClose={() => setDispatchModalNote(null)}
          />
          <ModalBody>
            <form id="dispatch-dn-form" onSubmit={handleDispatchSubmit} className="space-y-4 text-body">
              <div className="modal-paper p-3 text-xs space-y-1">
                <div className="font-semibold text-slate-900 dark:text-white">
                  {getCustomerName(dispatchModalNote.customerId, dispatchModalNote.customerName)}
                </div>
                <div className="text-slate-600 dark:text-slate-400">
                  {getCustomerAddress(dispatchModalNote) || 'No delivery address'}
                </div>
              </div>
              <div>
                <label className="app-label">Driver</label>
                <select
                  value={dispatchForm.assignedDriverId}
                  onChange={e => setDispatchForm(prev => ({ ...prev, assignedDriverId: e.target.value }))}
                  className="app-input"
                >
                  <option value="">{dispatchModalNote.driverName ? `Keep: ${dispatchModalNote.driverName}` : '— Select Driver —'}</option>
                  {activeDrivers.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.licenseNumber})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="app-label">Vehicle</label>
                <select
                  value={dispatchForm.assignedVehicleId}
                  onChange={e => setDispatchForm(prev => ({ ...prev, assignedVehicleId: e.target.value }))}
                  className="app-input"
                >
                  <option value="">{dispatchModalNote.vehicleReg ? `Keep: ${dispatchModalNote.vehicleReg}` : '— Select Vehicle —'}</option>
                  {activeVehicles.map(v => (
                    <option key={v.id} value={v.id}>
                      {v.registration} ({v.make} {v.model})
                    </option>
                  ))}
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dispatchForm.captureGps}
                  onChange={e => setDispatchForm(prev => ({ ...prev, captureGps: e.target.checked }))}
                  className="rounded border-slate-300"
                />
                Capture departure GPS location if available
              </label>
            </form>
          </ModalBody>
          <footer className="modal-foot flex items-center justify-end gap-2.5">
            <button type="button" onClick={() => setDispatchModalNote(null)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
            <button type="submit" form="dispatch-dn-form" disabled={dispatchSaving} className="btn modal-btn-primary">
              {dispatchSaving ? 'Dispatching…' : 'Confirm Dispatch'}
            </button>
          </footer>
        </ModalShell>
      )}

      {/* Unsuccessful Delivery Attempt Modal */}
      {attemptModalNote && (
        <ModalShell open onClose={() => setAttemptModalNote(null)} titleId="attempt-dn-modal-title" size="md">
          <ModalHeader
            titleId="attempt-dn-modal-title"
            title="Record Unsuccessful Attempt"
            subtitle={`${attemptModalNote.deliveryNumber} remains In Transit for redelivery`}
            icon={<AlertTriangle className="h-5 w-5" />}
            tone="amber"
            onClose={() => setAttemptModalNote(null)}
          />
          <ModalBody>
            <form id="attempt-dn-form" onSubmit={handleRecordAttemptSubmit} className="space-y-4 text-body">
              <div>
                <label className="app-label">Attempt Outcome</label>
                <select
                  value={attemptForm.outcome}
                  onChange={e => setAttemptForm(prev => ({ ...prev, outcome: e.target.value as 'failed' | 'rescheduled' }))}
                  className="app-input"
                >
                  <option value="failed">Failed Attempt (Recipient unavailable / refused)</option>
                  <option value="rescheduled">Rescheduled (New window requested)</option>
                </select>
              </div>
              <div>
                <label htmlFor="attempt-reason" className="app-label">
                  Reason <span className="text-rose-600">*</span>
                </label>
                <input
                  id="attempt-reason"
                  type="text"
                  required
                  placeholder="e.g. Premises closed on arrival, security gate locked"
                  value={attemptForm.reason}
                  onChange={e => setAttemptForm(prev => ({ ...prev, reason: e.target.value }))}
                  className="app-input"
                />
              </div>
              <div>
                <label htmlFor="attempt-notes" className="app-label">Additional Field Notes</label>
                <textarea
                  id="attempt-notes"
                  rows={2}
                  placeholder="e.g. Left callback card, customer requested retry tomorrow 09:00"
                  value={attemptForm.notes}
                  onChange={e => setAttemptForm(prev => ({ ...prev, notes: e.target.value }))}
                  className="app-input"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attemptForm.captureGps}
                  onChange={e => setAttemptForm(prev => ({ ...prev, captureGps: e.target.checked }))}
                  className="rounded border-slate-300"
                />
                Attach current GPS coordinates at attempt site
              </label>
            </form>
          </ModalBody>
          <footer className="modal-foot flex items-center justify-end gap-2.5">
            <button type="button" onClick={() => setAttemptModalNote(null)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
            <button type="submit" form="attempt-dn-form" disabled={attemptSaving} className="btn modal-btn-primary">
              {attemptSaving ? 'Recording…' : 'Log Delivery Attempt'}
            </button>
          </footer>
        </ModalShell>
      )}

      {/* Reasoned Cancellation Modal */}
      {cancelModalNote && (
        <ModalShell open onClose={() => setCancelModalNote(null)} titleId="cancel-dn-modal-title" size="md">
          <ModalHeader
            titleId="cancel-dn-modal-title"
            title="Cancel Delivery Note"
            subtitle={`${cancelModalNote.deliveryNumber} · Reason is logged permanently`}
            icon={<Ban className="h-5 w-5" />}
            tone="rose"
            onClose={() => setCancelModalNote(null)}
          />
          <ModalBody>
            <form id="cancel-dn-form" onSubmit={handleCancelSubmit} className="space-y-4 text-body">
              {cancelModalNote.status === 'in_transit' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                  Cancelling an <strong>In Transit</strong> dispatch requires supervisor authorisation and records a permanent audit entry.
                </div>
              )}
              <div>
                <label htmlFor="cancel-dn-reason" className="app-label">
                  Mandatory Cancellation Reason <span className="text-rose-600">*</span>
                </label>
                <textarea
                  id="cancel-dn-reason"
                  rows={3}
                  required
                  placeholder="e.g. Customer cancelled order prior to dispatch / vehicle breakdown returned stock"
                  value={cancelReason}
                  onChange={e => setCancelReason(e.target.value)}
                  className="app-input"
                />
              </div>
            </form>
          </ModalBody>
          <footer className="modal-foot flex items-center justify-end gap-2.5">
            <button type="button" onClick={() => setCancelModalNote(null)} className="btn btn-secondary modal-btn-secondary">Back</button>
            <button type="submit" form="cancel-dn-form" disabled={cancelSaving} className="btn bg-rose-600 hover:bg-rose-500 text-white">
              {cancelSaving ? 'Cancelling…' : 'Confirm Cancellation'}
            </button>
          </footer>
        </ModalShell>
      )}
    </>
  );

  if (selectedNoteId !== null) {
    const match = mergedNotes.find(item => item.id === selectedNoteId) || null;
    return (
      <>
        <DeliveryNoteDetailsWorkspace
          noteId={selectedNoteId}
          companyId={companyId}
          refreshSignal={workspaceRefresh}
          outboxOps={outboxOps}
          onBack={() => setSelectedNoteId(null)}
          onAssign={n =>
            openAssignModal(
              match || ({ ...n, companyId, dispatchDate: today, deliveredAt: null, status: 'prepared', deliveryCost: 0, createdAt: '' } as any)
            )
          }
          onDispatch={n =>
            openDispatchModal(
              match || ({ ...n, companyId, dispatchDate: today, deliveredAt: null, status: 'prepared', deliveryCost: 0, createdAt: '' } as any)
            )
          }
          onConfirmPod={n =>
            setPodConfirmNote(
              match || ({
                id: n.id,
                companyId,
                deliveryNumber: n.deliveryNumber,
                customerId: n.customerId,
                customerName: n.customerName || null,
                deliveryAddress: n.deliveryAddress || null,
                invoiceId: null,
                dispatchDate: today,
                deliveredAt: null,
                driverName: n.driverName || null,
                vehicleReg: n.vehicleReg || null,
                recipientName: null,
                status: 'in_transit',
                notes: null,
                deliveryCost: 0,
                createdAt: '',
              })
            )
          }
          onRecordAttempt={n =>
            openAttemptModal(
              match || ({ ...n, companyId, dispatchDate: today, deliveredAt: null, status: 'in_transit', deliveryCost: 0, createdAt: '' } as any)
            )
          }
          onRecordTransitGps={n => void handleRecordTransitGps(n)}
          onCancel={n =>
            openCancelModal(
              match || ({ ...n, companyId, dispatchDate: today, deliveredAt: null, status: (n.status as any) || 'prepared', deliveryCost: 0, createdAt: '' } as any)
            )
          }
        />
        {renderLifecycleModals()}
      </>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Delivery & Dispatch Management"
        subtitle="Manage Prepared dispatches, In Transit tracking, GPS-verified Proof of Delivery (POD), and offline field sync."
        icon={<Truck className="h-5 w-5" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void loadData()}
              disabled={loading}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              title="Refresh list"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {canWrite && (
              <>
                <button
                  onClick={openFromInvoiceModal}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs shadow-sm transition-all whitespace-nowrap"
                >
                  <FileText className="w-4 h-4" />
                  <span>From Invoice</span>
                </button>
                <button
                  onClick={() => setShowCreateModal(true)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-sm transition-all whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>New Delivery Note</span>
                </button>
              </>
            )}
          </div>
        }
      />

      {/* Offline Queue & Sync Status Banner */}
      {(!isOnline || pendingOps.length > 0 || failedOps.length > 0) && (
        <div
          className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
            failedOps.length > 0
              ? 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200'
              : !isOnline
              ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200'
              : 'border-blue-200 bg-blue-50 text-blue-900 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {!isOnline ? <WifiOff className="h-4 w-4 shrink-0" /> : <CloudUpload className="h-4 w-4 shrink-0" />}
            <div>
              <div className="font-semibold">
                {!isOnline
                  ? `Offline Mode Active — ${pendingOps.length} delivery confirmation/event${pendingOps.length === 1 ? '' : 's'} queued locally`
                  : failedOps.length > 0
                  ? `${failedOps.length} offline sync operation${failedOps.length === 1 ? '' : 's'} failed validation`
                  : `${pendingOps.length} delivery operation${pendingOps.length === 1 ? '' : 's'} awaiting server sync`}
              </div>
              {failedOps.length > 0 && (
                <div className="mt-0.5 text-[11px] opacity-90">
                  Latest error: {failedOps[0].lastError}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {failedOps.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => void handleSyncPending(true)}
                  disabled={syncingQueue || !isOnline}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-2xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  Retry Failed
                </button>
                <button
                  type="button"
                  onClick={() => void Promise.all(failedOps.map(op => dismissFailedSyncOp(op.clientOpId)))}
                  className="rounded-lg border border-rose-300 px-2.5 py-1.5 text-2xs font-semibold hover:bg-rose-100 dark:border-rose-800"
                >
                  Dismiss
                </button>
              </>
            )}
            {pendingOps.length > 0 && isOnline && (
              <button
                type="button"
                onClick={() => void handleSyncPending(false)}
                disabled={syncingQueue}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-2xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingQueue ? 'animate-spin' : ''}`} />
                {syncingQueue ? 'Syncing…' : 'Sync Now'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Section switch: Delivery Notes vs Delivery Disputes */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-semibold w-fit">
        <button
          type="button"
          onClick={() => setActiveSection('notes')}
          className={`px-3 py-1.5 rounded-md transition-colors ${
            activeSection === 'notes'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Delivery Notes ({mergedNotes.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('disputes')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
            activeSection === 'disputes'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <span>Disputes</span>
          {openDisputeCount > 0 && (
            <span className="inline-flex items-center justify-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
              {openDisputeCount}
            </span>
          )}
        </button>
      </div>

      {activeSection === 'disputes' ? (
        <DeliveryDisputesPanel
          deliveryNotes={mergedNotes as any}
          onOpenDeliveryNote={id => openNoteWorkspace(id)}
          onChanged={setOpenDisputeCount}
        />
      ) : (
      <>
      {/* KPI Cards — PrimeERPsystem Rounding Analytics card design */}
      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
        {[
          {
            label: 'Prepared',
            value: preparedCount,
            sub: 'Ready for driver assignment & dispatch',
            Icon: Clock,
            borderColor: 'var(--color-gold-500)',
            iconBg: 'var(--color-gold-100)',
            iconColor: 'var(--color-gold-500)',
            onClick: () => setFilterStatus(prev => (prev === 'prepared' ? 'all' : 'prepared')),
            active: filterStatus === 'prepared',
          },
          {
            label: 'In Transit',
            value: inTransitCount,
            sub: 'Dispatched with driver awaiting POD',
            Icon: Truck,
            borderColor: 'var(--color-brand-500)',
            iconBg: 'var(--color-brand-50)',
            iconColor: 'var(--color-brand-500)',
            onClick: () => setFilterStatus(prev => (prev === 'in_transit' ? 'all' : 'in_transit')),
            active: filterStatus === 'in_transit',
          },
          {
            label: 'Delivered',
            value: deliveredCount,
            sub: 'Signed & GPS-verified POD completed',
            Icon: CheckCircle2,
            borderColor: 'var(--color-success)',
            iconBg: 'color-mix(in srgb, var(--color-success) 10%, transparent)',
            iconColor: 'var(--color-success)',
            onClick: () => setFilterStatus(prev => (prev === 'delivered' ? 'all' : 'delivered')),
            active: filterStatus === 'delivered',
          },
        ].map(card => (
          <div
            key={card.label}
            onClick={card.onClick}
            style={{
              background: 'var(--color-surface)',
              padding: '12px 16px',
              borderRadius: 12,
              boxShadow: card.active
                ? `0 1px 3px rgb(0 0 0 / 0.04), 0 0 0 2px ${card.borderColor}`
                : '0 1px 3px rgb(0 0 0 / 0.04)',
              border: '1.4px solid var(--color-line)',
              borderLeft: `4px solid ${card.borderColor}`,
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              cursor: 'pointer',
            }}
          >
            <div style={{ padding: 10, borderRadius: 9, background: card.iconBg, color: card.iconColor, flexShrink: 0 }}>
              <card.Icon size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
                {card.label}
              </p>
              <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{card.value}</p>
              <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{card.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Filter Tabs & Search */}
      <div className="surface overflow-hidden">
        <div className="register-toolbar justify-between gap-3">
          <div className="max-w-full overflow-x-auto">
            <div className="flex flex-nowrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium w-fit shrink-0">
              {[
                { id: 'all', label: `All (${mergedNotes.length})` },
                { id: 'prepared', label: `Prepared (${preparedCount})` },
                { id: 'in_transit', label: `In Transit (${inTransitCount})` },
                { id: 'delivered', label: `Delivered (${deliveredCount})` },
                { id: 'cancelled', label: `Cancelled (${cancelledCount})` },
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setFilterStatus(tab.id)}
                  className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                    filterStatus === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex w-full min-w-0 flex-col gap-2 min-[600px]:w-auto min-[600px]:flex-row min-[600px]:items-center">
            <div className="relative w-full min-[600px]:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search DN#, invoice, customer, driver…"
                className="app-input pl-8 pr-7 text-xs"
                aria-label="Search delivery notes"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="w-full min-[600px]:w-44">
              <select
                aria-label="Sort delivery notes"
                value={sortBy}
                onChange={e => setSortBy(e.target.value as typeof sortBy)}
                className="app-input"
              >
                <option value="date_desc">Dispatch Date (Newest)</option>
                <option value="date_asc">Dispatch Date (Oldest)</option>
                <option value="number_asc">DN # (A–Z)</option>
                <option value="customer_asc">Customer (A–Z)</option>
              </select>
            </div>
          </div>
        </div>

        <ContentReveal
          loading={loading && notes.length === 0}
          fallback={<LoadingState label="Loading delivery notes..." rows={5} />}
          revealKey="delivery-notes-list"
        >
        {isMobileLayout ? (
          <div className="record-card-list">
            {filteredNotes.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500">
                No delivery notes found matching current filters.
              </div>
            ) : (
              filteredNotes.map(note => {
                const address = getCustomerAddress(note);
                const pod = note.podSummary;
                const actionButtons = (
                  <div className="flex flex-wrap items-center gap-1.5" onClick={e => e.stopPropagation()}>
                    {canAssign && note.status === 'prepared' && (
                      <button
                        onClick={() => openAssignModal(note)}
                        className="px-2.5 py-1.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-200 text-2xs transition-colors"
                      >
                        Assign
                      </button>
                    )}
                    {canWrite && note.status === 'prepared' && (
                      <button
                        onClick={() => openDispatchModal(note)}
                        className="px-2.5 py-1.5 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 font-semibold hover:bg-blue-100 text-2xs transition-colors"
                      >
                        Start Delivery
                      </button>
                    )}
                    {canWrite && note.status === 'in_transit' && (
                      <>
                        <button
                          onClick={() => setPodConfirmNote(note)}
                          className="px-2.5 py-1.5 rounded bg-emerald-600 text-white font-semibold hover:bg-emerald-500 text-2xs transition-colors"
                        >
                          Confirm Delivery
                        </button>
                        <button
                          onClick={() => openAttemptModal(note)}
                          className="px-2.5 py-1.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-semibold hover:bg-amber-100 text-2xs transition-colors"
                        >
                          Failed Attempt
                        </button>
                        <button
                          onClick={() => void handleRecordTransitGps(note)}
                          title="Log current transit GPS coordinate"
                          className="p-1.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 transition-colors"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    {note.status === 'delivered' && (
                      <button
                        onClick={() => void openDocumentPreviewFor('delivery_note', note.id, 'Unable to load POD preview')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-200 text-2xs transition-colors"
                      >
                        <Printer className="h-3 w-3" />
                        Print POD
                      </button>
                    )}
                    {canWrite &&
                      (note.status === 'prepared' ||
                        (note.status === 'in_transit' && canCancelInTransit)) && (
                        <button
                          onClick={() => openCancelModal(note)}
                          className="px-2.5 py-1.5 rounded hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 font-semibold text-2xs transition-colors"
                        >
                          Cancel
                        </button>
                      )}
                  </div>
                );
                return (
                  <MobileRecordCard
                    key={note.id}
                    title={note.deliveryNumber}
                    subtitle={`${getCustomerName(note.customerId, note.customerName)}${address ? ` · ${address}` : ''}`}
                    onClick={() => openNoteWorkspace(note.id)}
                    badge={
                      <div className="flex flex-wrap items-center gap-1">
                        {renderStatusBadge(note.status)}
                        {note.localPendingSync || note.syncStatus === 'pending_offline_sync' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            <WifiOff className="h-2.5 w-2.5" /> Pending Sync
                          </span>
                        ) : null}
                      </div>
                    }
                    fields={[
                      { label: 'Dispatch', value: note.dispatchDate },
                      { label: 'Driver', value: note.driverName || 'Unassigned' },
                      { label: 'Vehicle', value: note.vehicleReg || '—' },
                      {
                        label: 'POD / Outcome',
                        value:
                          note.status === 'delivered'
                            ? note.recipientName || pod?.recipientName || 'Signed'
                            : note.status === 'cancelled'
                            ? note.cancellationReason || 'Cancelled'
                            : 'Awaiting POD',
                      },
                    ]}
                    footerMeta={
                      [note.invoiceNumber ? `Inv ${note.invoiceNumber}` : null, note.salesOrderNumber ? `SO ${note.salesOrderNumber}` : null]
                        .filter(Boolean)
                        .join(' · ') || undefined
                    }
                    actions={actionButtons}
                  />
                );
              })
            )}
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>DN Number</th>
                <th>Customer &amp; Address</th>
                <th>Dispatch / Transit</th>
                <th>Driver / Vehicle</th>
                <th className="hidden min-[900px]:table-cell">POD / Location / Outcome</th>
                <th>Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredNotes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    No delivery notes found matching current filters.
                  </td>
                </tr>
              ) : (
                filteredNotes.map(note => {
                  const address = getCustomerAddress(note);
                  const pod = note.podSummary;
                  return (
                    <tr
                      key={note.id}
                      onClick={() => openNoteWorkspace(note.id)}
                      className="cursor-pointer"
                    >
                      <td className="font-mono font-bold text-blue-600 dark:text-blue-400 align-top">
                        <div>{note.deliveryNumber}</div>
                        {note.invoiceNumber && (
                          <div className="text-2xs font-medium text-slate-400">Inv {note.invoiceNumber}</div>
                        )}
                        {note.salesOrderNumber && (
                          <div className="text-2xs font-medium text-slate-400">SO {note.salesOrderNumber}</div>
                        )}
                      </td>

                      <td className="align-top hidden min-[900px]:table-cell">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {getCustomerName(note.customerId, note.customerName)}
                        </div>
                        {address && (
                          <div className="mt-0.5 flex items-start gap-1 text-2xs text-slate-500 max-w-xs">
                            <MapPin className="h-3 w-3 mt-0.5 shrink-0 text-slate-400" />
                            <span className="line-clamp-2">{address}</span>
                          </div>
                        )}
                      </td>

                      <td className="text-slate-600 dark:text-slate-300 font-mono align-top">
                        <div>{note.dispatchDate}</div>
                        {note.dispatchedAt && (
                          <div className="text-2xs text-blue-600 dark:text-blue-400">
                            Out {new Date(note.dispatchedAt).toLocaleString()}
                          </div>
                        )}
                        {Number(note.attemptCount || 0) > 0 && (
                          <div className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-sans font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            {note.attemptCount} failed attempt{note.attemptCount === 1 ? '' : 's'}
                          </div>
                        )}
                      </td>

                      <td className="text-slate-600 dark:text-slate-300 align-top">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {note.driverName || <span className="text-slate-400 italic">Unassigned driver</span>}
                        </div>
                        <div className="font-mono text-2xs text-slate-400">{note.vehicleReg || '—'}</div>
                      </td>

                      <td className="align-top">
                        {note.status === 'delivered' ? (
                          <div className="space-y-0.5">
                            <div className="font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                              <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                              <span>{note.recipientName || pod?.recipientName || 'Signed'}</span>
                            </div>
                            <div className="font-mono text-2xs text-slate-500">
                              {note.deliveredAt ? new Date(note.deliveredAt).toLocaleString() : ''}
                            </div>
                            {pod?.gpsLatitude != null && pod?.gpsLongitude != null ? (
                              <a
                                href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(pod.gpsLatitude))}&mlon=${encodeURIComponent(String(pod.gpsLongitude))}#map=16/${encodeURIComponent(String(pod.gpsLatitude))}/${encodeURIComponent(String(pod.gpsLongitude))}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="inline-flex items-center gap-1 font-mono text-[11px] text-blue-600 hover:underline dark:text-blue-400"
                              >
                                <MapPin className="h-3 w-3" />
                                {pod.gpsLatitude.toFixed(4)}, {pod.gpsLongitude.toFixed(4)}
                                {pod.gpsAccuracyMeters != null ? ` (±${Math.round(pod.gpsAccuracyMeters)}m)` : ''}
                              </a>
                            ) : pod?.confirmationMode === 'gps_exception' ? (
                              <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                                <ShieldAlert className="h-3 w-3" />
                                GPS Exception
                              </div>
                            ) : null}
                          </div>
                        ) : note.status === 'cancelled' ? (
                          <div className="space-y-0.5 text-2xs">
                            <div className="font-medium text-rose-700 dark:text-rose-400">
                              {note.cancellationReason || 'Cancelled'}
                            </div>
                            <div className="text-slate-400">
                              {note.cancelledByUsername ? `By ${note.cancelledByUsername}` : ''}
                              {note.cancelledAt ? ` · ${new Date(note.cancelledAt).toLocaleString()}` : ''}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">Awaiting POD confirmation</span>
                        )}
                      </td>

                      <td className="align-top space-y-1">
                        <div>{renderStatusBadge(note.status)}</div>
                        {note.localPendingSync || note.syncStatus === 'pending_offline_sync' ? (
                          <div className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                            <WifiOff className="h-2.5 w-2.5" />
                            Pending Offline Sync
                          </div>
                        ) : note.status === 'delivered' ? (
                          <div className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                            Server Verified
                          </div>
                        ) : null}
                      </td>

                      <td className="text-right align-top" onClick={e => e.stopPropagation()}>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {canAssign && note.status === 'prepared' && (
                            <button
                              onClick={() => openAssignModal(note)}
                              className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-200 text-2xs transition-colors"
                            >
                              Assign
                            </button>
                          )}
                          {canWrite && note.status === 'prepared' && (
                            <button
                              onClick={() => openDispatchModal(note)}
                              className="px-2.5 py-1 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 font-semibold hover:bg-blue-100 text-2xs transition-colors"
                            >
                              Start Delivery
                            </button>
                          )}
                          {canWrite && note.status === 'in_transit' && (
                            <>
                              <button
                                onClick={() => setPodConfirmNote(note)}
                                className="px-2.5 py-1 rounded bg-emerald-600 text-white font-semibold hover:bg-emerald-500 text-2xs transition-colors"
                              >
                                Confirm Delivery
                              </button>
                              <button
                                onClick={() => openAttemptModal(note)}
                                className="px-2.5 py-1 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-semibold hover:bg-amber-100 text-2xs transition-colors"
                              >
                                Failed Attempt
                              </button>
                              <button
                                onClick={() => void handleRecordTransitGps(note)}
                                title="Log current transit GPS coordinate"
                                className="p-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 transition-colors"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                          {note.status === 'delivered' && (
                            <button
                              onClick={() => void openDocumentPreviewFor('delivery_note', note.id, 'Unable to load POD preview')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-200 text-2xs transition-colors"
                            >
                              <Printer className="h-3 w-3" />
                              Print POD
                            </button>
                          )}
                          {canWrite &&
                            (note.status === 'prepared' ||
                              (note.status === 'in_transit' && canCancelInTransit)) && (
                              <button
                                onClick={() => openCancelModal(note)}
                                className="px-2.5 py-1 rounded hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 font-semibold text-2xs transition-colors"
                              >
                                Cancel
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        )}
        </ContentReveal>
      </div>
      </>
      )}

      {/* Create Delivery Note Modal */}
      {showCreateModal && (
        <ModalShell open onClose={() => setShowCreateModal(false)} titleId="create-dn-modal-title" size="xl">
          <ModalHeader
            titleId="create-dn-modal-title"
            title="New Delivery Note"
            subtitle="Create a Prepared delivery note for dispatch and signed proof of delivery"
            icon={<Truck className="h-5 w-5" />}
            tone="brand"
            onClose={() => setShowCreateModal(false)}
          />
          <ModalBody>
            <form id="create-dn-form" onSubmit={handleCreateNote} className="space-y-4 text-body">
              <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                    Customer *
                  </label>
                  <select
                    value={newNote.customerId}
                    onChange={e => setNewNote({ ...newNote, customerId: e.target.value })}
                    className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                    required
                  >
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName || c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                    Dispatch Date *
                  </label>
                  <input
                    type="date"
                    value={newNote.dispatchDate}
                    onChange={e => setNewNote({ ...newNote, dispatchDate: e.target.value })}
                    className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                    required
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                    Vehicle
                  </label>
                  <select
                    value={newNote.assignedVehicleId}
                    onChange={e => setNewNote({ ...newNote, assignedVehicleId: e.target.value })}
                    className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  >
                    <option value="">— Select Vehicle —</option>
                    {activeVehicles.map(v => (
                      <option key={v.id} value={v.id}>
                        {v.registration} ({v.make} {v.model})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                    Assigned Driver
                  </label>
                  <select
                    value={newNote.assignedDriverId}
                    onChange={e => setNewNote({ ...newNote, assignedDriverId: e.target.value })}
                    className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  >
                    <option value="">— Select Driver —</option>
                    {activeDrivers.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.licenseNumber})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-[600px]:col-span-2">
                  <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                    Delivery Address (optional override)
                  </label>
                  <input
                    type="text"
                    value={newNote.deliveryAddress}
                    onChange={e => setNewNote({ ...newNote, deliveryAddress: e.target.value })}
                    placeholder="Defaults to customer's shipping or billing address"
                    className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Line Items */}
              <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900 dark:text-white">Items to Dispatch</span>
                  <button
                    type="button"
                    onClick={addLine}
                    className="text-blue-600 font-semibold hover:underline text-2xs"
                  >
                    + Add Item
                  </button>
                </div>

                {newNote.lines.map((line, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      placeholder="Item description (e.g. Exam papers batch A)"
                      value={line.description}
                      onChange={e => updateLine(idx, 'description', e.target.value)}
                      className="min-w-0 flex-1 p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                      required
                    />
                    <input
                      type="number"
                      placeholder="Qty"
                      min={1}
                      value={line.quantityDispatched}
                      onChange={e => updateLine(idx, 'quantityDispatched', Number(e.target.value))}
                      className="w-20 p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white text-right"
                      required
                    />
                    {newNote.lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeLine(idx)}
                        className="p-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-lg"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                  Delivery Instructions / Notes
                </label>
                <textarea
                  rows={2}
                  value={newNote.notes}
                  onChange={e => setNewNote({ ...newNote, notes: e.target.value })}
                  placeholder="Gate pass required, delivery instructions..."
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                />
              </div>
            </form>
          </ModalBody>
          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3">
            <span className="modal-status">{newNote.lines.length} line{newNote.lines.length === 1 ? '' : 's'} to dispatch</span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="create-dn-form"
                className="btn modal-btn-primary"
              >
                Create Delivery Note
              </button>
            </div>
          </footer>
        </ModalShell>
      )}

      {/* Create From Invoice Modal */}
      {showFromInvoiceModal && (
        <ModalShell open onClose={() => setShowFromInvoiceModal(false)} titleId="from-inv-dn-modal-title" size="lg">
          <ModalHeader
            titleId="from-inv-dn-modal-title"
            title="Generate Delivery Note"
            subtitle="Create a prepared delivery note from an existing invoice."
            icon={<FileText className="h-5 w-5" />}
            tone="brand"
            onClose={() => setShowFromInvoiceModal(false)}
          />
          <ModalBody>
            <form id="from-inv-dn-form" onSubmit={handleCreateFromInvoice} className="space-y-4 text-body">
              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">Invoice *</label>
                <select
                  value={fromInvoiceForm.invoiceId}
                  onChange={e => setFromInvoiceForm({ ...fromInvoiceForm, invoiceId: e.target.value })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  required
                >
                  <option value="">— Select Invoice —</option>
                  {invoiceOptions.map((inv: any) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoiceNumber || inv.invoice_number} — {inv.customerName || inv.customer_name || `Customer #${inv.customerId || inv.customer_id}`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">Dispatch Date</label>
                <input
                  type="date"
                  value={fromInvoiceForm.dispatchDate}
                  onChange={e => setFromInvoiceForm({ ...fromInvoiceForm, dispatchDate: e.target.value })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={fromInvoiceForm.notes}
                  onChange={e => setFromInvoiceForm({ ...fromInvoiceForm, notes: e.target.value })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  placeholder="Optional delivery instructions"
                />
              </div>
            </form>
          </ModalBody>
          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3">
            <span className="modal-status">Invoice lines will be copied to the delivery note</span>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={() => setShowFromInvoiceModal(false)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
              <button type="submit" form="from-inv-dn-form" className="btn modal-btn-primary">Generate Delivery Note</button>
            </div>
          </footer>
        </ModalShell>
      )}

      {renderLifecycleModals()}
    </PageShell>
  );
};
