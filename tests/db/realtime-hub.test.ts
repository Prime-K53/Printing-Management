import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTenantSubscriberCount,
  publishTenantChange,
  resolveRealtimeScope,
  subscribeTenantEvents,
} from '../../src/server/realtimeHub.ts';

function makeMockRes() {
  const chunks: string[] = [];
  return {
    chunks,
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  };
}

test('realtimeHub strictly isolates broadcasts per companyId and cleans up on unsubscribe', () => {
  const resA = makeMockRes();
  const resB = makeMockRes();

  const unsubA = subscribeTenantEvents(101, 1, resA as any);
  const unsubB = subscribeTenantEvents(202, 2, resB as any);

  assert.equal(getTenantSubscriberCount(101), 1);
  assert.equal(getTenantSubscriberCount(202), 1);

  const sent = publishTenantChange({
    companyId: 101,
    scope: 'customers',
    actorUserId: 1,
    method: 'POST',
  });

  assert.equal(sent, 1);
  assert.equal(resA.chunks.length, 1);
  assert.equal(resB.chunks.length, 0);
  assert.match(resA.chunks[0], /"companyId":101/);
  assert.match(resA.chunks[0], /"scope":"customers"/);

  unsubA();
  unsubB();
  assert.equal(getTenantSubscriberCount(101), 0);
  assert.equal(getTenantSubscriberCount(202), 0);
});

test('resolveRealtimeScope skips non-data endpoints and extracts domain scope', () => {
  assert.equal(resolveRealtimeScope('/api/auth/login'), null);
  assert.equal(resolveRealtimeScope('/api/realtime/events'), null);
  assert.equal(resolveRealtimeScope('/api/health'), null);
  assert.equal(resolveRealtimeScope('/api/customers/12'), 'customers');
  assert.equal(resolveRealtimeScope('/api/invoices?status=open'), 'invoices');
});
