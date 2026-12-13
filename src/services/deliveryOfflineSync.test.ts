import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyLocalDeliveryOverlays,
  clearDeliveryOutboxForTesting,
  enqueueAndTrySyncDeliveryOp,
  flushDeliverySyncQueue,
  listDeliveryOutbox,
} from './deliveryOfflineSync';

describe('Offline-First Delivery Outbox & Sync Overlay', () => {
  const originalFetch = globalThis.fetch;
  let onlineSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(async () => {
    vi.restoreAllMocks();
    await clearDeliveryOutboxForTesting();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    onlineSpy?.mockRestore();
    onlineSpy = null;
    await clearDeliveryOutboxForTesting();
  });

  it('queues POD confirmation locally when offline, shows Pending Offline Sync overlay, and syncs on reconnect', async () => {
    onlineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const capturedAt = '2026-12-03T13:45:00.000Z';
    const outcome = await enqueueAndTrySyncDeliveryOp({
      clientOpId: 'pod-offline-1',
      companyId: 1,
      opType: 'delivery.confirm_pod',
      entityId: 42,
      capturedAt,
      payload: {
        recipientName: 'Grace Banda',
        signatureDataUrl: 'data:image/png;base64,' + 'A'.repeat(180),
        deliveredAt: capturedAt,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 9 },
      },
    });

    expect(outcome.status).toBe('queued_offline');
    expect(fetchMock).not.toHaveBeenCalled();

    const queued = await listDeliveryOutbox(1);
    expect(queued).toHaveLength(1);
    expect(queued[0].clientOpId).toBe('pod-offline-1');
    expect(queued[0].capturedAt).toBe(capturedAt);

    // Local overlay converts an in_transit server row to Delivered + Pending Offline Sync
    const overlaid = applyLocalDeliveryOverlays(
      [{ id: 42, deliveryNumber: 'DN-0042', status: 'in_transit', recipientName: null, deliveredAt: null, syncStatus: 'synced' as string }],
      queued
    );
    expect(overlaid[0].status).toBe('delivered');
    expect(overlaid[0].recipientName).toBe('Grace Banda');
    expect(overlaid[0].deliveredAt).toBe(capturedAt);
    expect(overlaid[0].localPendingSync).toBe(true);
    expect(overlaid[0].syncStatus).toBe('pending_offline_sync');

    // Device reconnects -> flushDeliverySyncQueue sends batch to /api/sync/ops and clears outbox
    onlineSpy.mockReturnValue(true);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          serverTime: '2026-12-03T14:00:00.000Z',
          results: [
            {
              clientOpId: 'pod-offline-1',
              opType: 'delivery.confirm_pod',
              entityId: 42,
              status: 'applied',
              deliveryNote: { id: 42, status: 'delivered', recipientName: 'Grace Banda' },
              processedAt: '2026-12-03T14:00:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const summary = await flushDeliverySyncQueue(1);
    expect(summary.applied).toBe(1);
    expect(summary.remainingPending).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await listDeliveryOutbox(1)).length).toBe(0);
  });

  it('preserves pending queue item if network drops mid-request while online', async () => {
    onlineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Network dropped')) as any;

    const outcome = await enqueueAndTrySyncDeliveryOp({
      clientOpId: 'attempt-drop-1',
      companyId: 1,
      opType: 'delivery.record_attempt',
      entityId: 99,
      capturedAt: '2026-12-03T10:00:00.000Z',
      payload: { reason: 'Customer office locked', outcome: 'failed' },
    });

    expect(outcome.status).toBe('queued_offline');
    const queued = await listDeliveryOutbox(1);
    expect(queued).toHaveLength(1);
    expect(queued[0].syncState).toBe('pending');
  });
});
