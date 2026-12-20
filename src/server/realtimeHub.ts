import type { Response } from 'express';

export interface TenantRealtimeEvent {
  type: 'data_changed';
  companyId: number;
  scope: string;
  actorUserId: number | null;
  method: string;
  timestamp: string;
}

interface Subscriber {
  id: number;
  companyId: number;
  userId: number;
  res: Response;
}

let nextSubscriberId = 1;
const subscribersByCompany = new Map<number, Map<number, Subscriber>>();

/**
 * Classifies a mutated API path into a concise domain scope so clients receive
 * lightweight invalidation signals with ZERO sensitive row data.
 */
export function resolveRealtimeScope(path: string): string | null {
  const clean = (path || '').split('?')[0].toLowerCase();
  if (!clean.startsWith('/api/')) return null;
  if (
    clean.startsWith('/api/auth/') ||
    clean.startsWith('/api/realtime/') ||
    clean.startsWith('/api/health') ||
    clean.startsWith('/api/ai/chat') ||
    clean.startsWith('/api/uploads/validate')
  ) {
    return null;
  }
  const seg = clean.slice('/api/'.length).split('/')[0];
  return seg || 'workspace';
}

export function subscribeTenantEvents(
  companyId: number,
  userId: number,
  res: Response
): () => void {
  const id = nextSubscriberId++;
  let bucket = subscribersByCompany.get(companyId);
  if (!bucket) {
    bucket = new Map();
    subscribersByCompany.set(companyId, bucket);
  }
  bucket.set(id, { id, companyId, userId, res });

  return () => {
    const b = subscribersByCompany.get(companyId);
    if (!b) return;
    b.delete(id);
    if (b.size === 0) {
      subscribersByCompany.delete(companyId);
    }
  };
}

/**
 * Publishes a metadata-only change notification strictly to authenticated
 * listeners subscribed to the exact matching `companyId`.
 */
export function publishTenantChange(params: {
  companyId: number;
  scope: string;
  actorUserId?: number | null;
  method: string;
}): number {
  const bucket = subscribersByCompany.get(params.companyId);
  if (!bucket || bucket.size === 0) return 0;

  const event: TenantRealtimeEvent = {
    type: 'data_changed',
    companyId: params.companyId,
    scope: params.scope,
    actorUserId: params.actorUserId ?? null,
    method: params.method,
    timestamp: new Date().toISOString(),
  };
  const payload = `event: data_changed\ndata: ${JSON.stringify(event)}\n\n`;

  let delivered = 0;
  for (const sub of Array.from(bucket.values())) {
    if (sub.companyId !== params.companyId) continue;
    try {
      if (!sub.res.writableEnded && !sub.res.destroyed) {
        sub.res.write(payload);
        delivered += 1;
      } else {
        bucket.delete(sub.id);
      }
    } catch {
      bucket.delete(sub.id);
    }
  }
  if (bucket.size === 0) {
    subscribersByCompany.delete(params.companyId);
  }
  return delivered;
}

export function getTenantSubscriberCount(companyId: number): number {
  return subscribersByCompany.get(companyId)?.size ?? 0;
}
