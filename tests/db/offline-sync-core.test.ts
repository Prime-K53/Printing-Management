import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyIdMapToPayload,
  computeRetryDelayMs,
  mergeRecordChanges,
  orderOutboxOperations,
  type OfflineOutboxItem,
} from '../../src/services/offlineSyncCore.ts';
import {
  clearOfflineData,
  clearOfflineSessionSnapshot,
  listOfflineRecords,
  listOutboxItems,
  loadOfflineSessionSnapshot,
  putOfflineRecords,
  putOutboxItem,
  saveOfflineSessionSnapshot,
} from '../../src/services/offlineDb.ts';

function makeOp(overrides: Partial<OfflineOutboxItem>): OfflineOutboxItem {
  return {
    clientOpId: 'op-1',
    companyId: 1,
    userId: 1,
    entityType: 'customer',
    opType: 'customer.create',
    localId: null,
    entityId: null,
    dependsOnClientOpId: null,
    baseVersion: null,
    capturedAt: '2026-12-19T12:00:00.000Z',
    payload: {},
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: '2026-12-19T12:00:00.000Z',
    updatedAt: '2026-12-19T12:00:00.000Z',
    ...overrides,
  };
}

test('orderOutboxOperations places parents before dependent children and creates before deletes', () => {
  const child = makeOp({
    clientOpId: 'op-child',
    entityType: 'customer_contact',
    opType: 'customer_contact.create',
    dependsOnClientOpId: 'op-parent',
    createdAt: '2026-12-19T12:00:00.000Z',
  });
  const parent = makeOp({
    clientOpId: 'op-parent',
    entityType: 'customer',
    opType: 'customer.create',
    createdAt: '2026-12-19T12:00:05.000Z',
  });
  const del = makeOp({
    clientOpId: 'op-del',
    entityType: 'customer_contact',
    opType: 'customer_contact.delete',
    createdAt: '2026-12-19T12:00:00.000Z',
  });

  const ordered = orderOutboxOperations([del, child, parent]);
  const ids = ordered.map(o => o.clientOpId);
  assert.ok(ids.indexOf('op-parent') < ids.indexOf('op-child'), 'parent must run before child');
  assert.ok(ids.indexOf('op-child') < ids.indexOf('op-del'), 'create must run before delete');
});

test('computeRetryDelayMs uses exponential backoff with jitter capped at maxMs', () => {
  const d1 = computeRetryDelayMs(1, 1000, 10000, () => 0);
  const d2 = computeRetryDelayMs(2, 1000, 10000, () => 0);
  const d3 = computeRetryDelayMs(3, 1000, 10000, () => 0.5);
  const dMax = computeRetryDelayMs(20, 1000, 10000, () => 1);
  assert.equal(d1, 1000);
  assert.equal(d2, 2000);
  assert.ok(d3 > 4000 && d3 <= 5000);
  assert.equal(dMax, 10000);
});

test('applyIdMapToPayload rewrites temporary local IDs in nested objects and arrays', () => {
  const idMap = new Map([
    ['local_cust_1', 42],
    ['local_item_9', 109],
  ]);
  const rewritten = applyIdMapToPayload(
    {
      customerId: 'local_cust_1',
      name: 'Keep Text',
      lines: [{ itemId: 'local_item_9', qty: 3 }],
    },
    idMap
  );
  assert.deepEqual(rewritten, {
    customerId: 42,
    name: 'Keep Text',
    lines: [{ itemId: 109, qty: 3 }],
  });
});

test('mergeRecordChanges auto-merges non-overlapping edits and flags overlapping conflicts', () => {
  // Same version -> clean
  const clean = mergeRecordChanges({
    baseSnapshot: { phone: '111', email: 'a@x.com' },
    localPatch: { phone: '222' },
    serverRecord: { phone: '111', email: 'a@x.com' },
    baseVersion: 'v1',
    serverVersion: 'v1',
  });
  assert.equal(clean.kind, 'clean');

  // Different fields edited -> safe auto-merge
  const merged = mergeRecordChanges({
    baseSnapshot: { phone: '111', email: 'a@x.com' },
    localPatch: { phone: '222', email: 'a@x.com' },
    serverRecord: { phone: '111', email: 'server@x.com' },
    baseVersion: 'v1',
    serverVersion: 'v2',
  });
  assert.equal(merged.kind, 'merged');
  assert.deepEqual(merged.mergedPayload, { phone: '222' });
  assert.deepEqual(merged.autoMergedFields, ['phone']);

  // Same field edited to different values -> conflict!
  const conflict = mergeRecordChanges({
    baseSnapshot: { phone: '111', email: 'a@x.com' },
    localPatch: { phone: '222' },
    serverRecord: { phone: '999', email: 'a@x.com' },
    baseVersion: 'v1',
    serverVersion: 'v2',
  });
  assert.equal(conflict.kind, 'conflict');
  assert.deepEqual(conflict.conflictingFields, ['phone']);

  // Both edited same field to same value -> converged
  const same = mergeRecordChanges({
    baseSnapshot: { phone: '111' },
    localPatch: { phone: '555' },
    serverRecord: { phone: '555' },
    baseVersion: 'v1',
    serverVersion: 'v2',
  });
  assert.equal(same.kind, 'merged');
  assert.deepEqual(same.mergedPayload, {});
});

test('offlineDb strictly partitions records and outbox by companyId and clears on logout', async () => {
  await clearOfflineData({ includeOutbox: true });
  await clearOfflineSessionSnapshot();

  await putOfflineRecords(1, 'customer', [{ recordId: '10', data: { id: 10, name: 'Tenant A School' } }]);
  await putOfflineRecords(2, 'customer', [{ recordId: '10', data: { id: 10, name: 'Tenant B Firm' } }]);
  await putOutboxItem(makeOp({ clientOpId: 'op-t1', companyId: 1, payload: { name: 'A only' } }));
  await putOutboxItem(makeOp({ clientOpId: 'op-t2', companyId: 2, payload: { name: 'B only' } }));

  const t1Custs = await listOfflineRecords(1, 'customer');
  const t2Custs = await listOfflineRecords(2, 'customer');
  assert.equal(t1Custs.length, 1);
  assert.equal((t1Custs[0].data as any).name, 'Tenant A School');
  assert.equal(t2Custs.length, 1);
  assert.equal((t2Custs[0].data as any).name, 'Tenant B Firm');

  assert.equal((await listOutboxItems(1)).length, 1);
  assert.equal((await listOutboxItems(2)).length, 1);

  // Save token-free session snapshot & verify zero password/token fields
  await saveOfflineSessionSnapshot({
    user: { id: 1, username: 'admin', email: 'a@b.c', displayName: 'Admin', mustChangePassword: false },
    activeCompany: { id: 1, slug: 'a', name: 'Tenant A', role: 'Administrator' },
    companies: [],
    permissions: ['customers:read'],
  });
  const snap = await loadOfflineSessionSnapshot();
  assert.ok(snap);
  assert.equal('password' in (snap as any), false);
  assert.equal('sessionToken' in (snap as any), false);

  // Clear tenant 1 only -> tenant 2 stays untouched
  await clearOfflineData({ companyId: 1, includeOutbox: true });
  assert.equal((await listOfflineRecords(1, 'customer')).length, 0);
  assert.equal((await listOutboxItems(1)).length, 0);
  assert.equal((await listOfflineRecords(2, 'customer')).length, 1);
  assert.equal((await listOutboxItems(2)).length, 1);

  // Explicit logout clear wipes everything
  await clearOfflineData({ includeOutbox: true });
  await clearOfflineSessionSnapshot();
  assert.equal((await listOfflineRecords(2, 'customer')).length, 0);
  assert.equal((await loadOfflineSessionSnapshot()), null);
});

test('offlineDb isolates pending outbox items per userId when clearing on logout', async () => {
  const { getOfflineSummaryCounts } = await import('../../src/services/offlineDb.ts');
  await clearOfflineData({ includeOutbox: true });

  await putOutboxItem(makeOp({ clientOpId: 'op-u1', companyId: 1, userId: 101 }));
  await putOutboxItem(makeOp({ clientOpId: 'op-u2', companyId: 1, userId: 202 }));

  const u1Counts = await getOfflineSummaryCounts(1, 101);
  const u2Counts = await getOfflineSummaryCounts(1, 202);
  assert.equal(u1Counts.pendingOutbox, 1);
  assert.equal(u2Counts.pendingOutbox, 1);

  // User 101 discards their own pending work -> User 202's pending item stays intact!
  await clearOfflineData({ companyId: 1, userId: 101, includeOutbox: true });
  const remaining = await listOutboxItems(1);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].clientOpId, 'op-u2');
  assert.equal(remaining[0].userId, 202);

  await clearOfflineData({ includeOutbox: true });
});

test('offlineDb strictly hides unowned records and conflicts from other users', async () => {
  const { getOfflineSummaryCounts, listConflicts, putConflictRecord } = await import(
    '../../src/services/offlineDb.ts'
  );
  await clearOfflineData({ includeOutbox: true });

  await putOutboxItem(makeOp({ clientOpId: 'op-legacy-null', companyId: 1, userId: null }));
  await putConflictRecord({
    conflictId: 'cnf-u101',
    companyId: 1,
    userId: 101,
    entityType: 'customer_contact',
    entityId: '5',
    clientOpId: 'op-c1',
    localPayload: { phone: '111' },
    serverPayload: { phone: '222' },
    conflictingFields: ['phone'],
    baseVersion: 'v1',
    serverVersion: 'v2',
    reason: 'Phone conflict',
    resolved: false,
    createdAt: '2026-12-20T00:00:00.000Z',
  });

  const u101Counts = await getOfflineSummaryCounts(1, 101);
  const u202Counts = await getOfflineSummaryCounts(1, 202);
  assert.equal(u101Counts.pendingOutbox, 0); // unowned op not leaked
  assert.equal(u202Counts.pendingOutbox, 0); // unowned op not leaked
  assert.equal(u101Counts.conflicts, 1);
  assert.equal(u202Counts.conflicts, 0);
  assert.equal((await listConflicts(1, true, 101)).length, 1);
  assert.equal((await listConflicts(1, true, 202)).length, 0);

  await clearOfflineData({ includeOutbox: true });
});

test('deliveryOfflineSync scopes clearing by userId so logout discard never wipes another user', async () => {
  const {
    clearDeliveryOutbox,
    clearDeliveryOutboxForTesting,
    enqueueDeliveryOp,
    listDeliveryOutbox,
  } = await import('../../src/services/deliveryOfflineSync.ts');
  await clearDeliveryOutboxForTesting();

  await enqueueDeliveryOp({
    clientOpId: 'dn-u1',
    companyId: 1,
    userId: 101,
    opType: 'delivery.dispatch',
    entityId: 10,
    payload: {},
  });
  await enqueueDeliveryOp({
    clientOpId: 'dn-u2',
    companyId: 1,
    userId: 202,
    opType: 'delivery.dispatch',
    entityId: 11,
    payload: {},
  });

  await clearDeliveryOutbox({ userId: 101 });
  const remaining = await listDeliveryOutbox(1);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].clientOpId, 'dn-u2');
  assert.equal(remaining[0].userId, 202);

  await clearDeliveryOutboxForTesting();
});

test('orderOutboxOperations preserves all parent-child chains across a large 120-op outbox', () => {
  const ops: OfflineOutboxItem[] = [];
  for (let i = 0; i < 60; i++) {
    ops.push(
      makeOp({
        clientOpId: `child-${i}`,
        entityType: 'customer_contact',
        opType: 'customer_contact.create',
        dependsOnClientOpId: `parent-${i}`,
        createdAt: `2026-12-19T12:00:${String(i % 60).padStart(2, '0')}.000Z`,
      })
    );
    ops.push(
      makeOp({
        clientOpId: `parent-${i}`,
        entityType: 'customer',
        opType: 'customer.create',
        createdAt: `2026-12-19T12:01:${String(i % 60).padStart(2, '0')}.000Z`,
      })
    );
  }
  const ordered = orderOutboxOperations(ops);
  assert.equal(ordered.length, 120);
  const pos = new Map(ordered.map((o, idx) => [o.clientOpId, idx]));
  for (let i = 0; i < 60; i++) {
    assert.ok(pos.get(`parent-${i}`)! < pos.get(`child-${i}`)!, `parent-${i} must precede child-${i}`);
  }
});
