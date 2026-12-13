import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import * as deliveryService from './deliveryService.ts';

export type DeliverySyncOpType =
  | 'delivery.assign'
  | 'delivery.dispatch'
  | 'delivery.record_attempt'
  | 'delivery.transit_gps'
  | 'delivery.confirm_pod'
  | 'delivery.cancel';

export interface SyncOperationRequest {
  clientOpId: string;
  opType: DeliverySyncOpType | string;
  entityId: number;
  capturedAt?: string | null;
  payload?: Record<string, any>;
}

export interface SyncOperationResult {
  clientOpId: string;
  opType: string;
  entityId: number;
  status: 'applied' | 'duplicate_replayed' | 'rejected';
  code?: string;
  error?: string;
  deliveryNote?: deliveryService.DeliveryNote;
  processedAt: string;
}

const VALID_OP_TYPES = new Set<string>([
  'delivery.assign',
  'delivery.dispatch',
  'delivery.record_attempt',
  'delivery.transit_gps',
  'delivery.confirm_pod',
  'delivery.cancel',
]);

async function executeSingleSyncOp(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  op: SyncOperationRequest
): Promise<Omit<SyncOperationResult, 'processedAt'>> {
  const clientOpId = String(op.clientOpId || '').trim();
  const opType = String(op.opType || '').trim();
  const entityId = Number(op.entityId);
  const payload = op.payload && typeof op.payload === 'object' ? op.payload : {};

  if (!clientOpId || clientOpId.length > 160) {
    throw new AccountingError(400, 'Valid clientOpId is required', 'INVALID_CLIENT_OP_ID');
  }
  if (!VALID_OP_TYPES.has(opType)) {
    throw new AccountingError(400, `Unsupported sync operation '${opType}'`, 'UNSUPPORTED_SYNC_OP');
  }
  if (!Number.isInteger(entityId) || entityId <= 0) {
    throw new AccountingError(400, 'Valid entityId (delivery note id) is required', 'INVALID_ENTITY_ID');
  }
  if (!hasPermission(actor.role, 'delivery:write')) {
    throw new AccountingError(403, 'Insufficient permissions for delivery sync operation', 'FORBIDDEN');
  }

  // Check authoritative server idempotency ledger
  const existingRes = await tx.query<any>(
    `SELECT status, response_json
       FROM sync_operations
      WHERE company_id = $1 AND client_op_id = $2
      LIMIT 1`,
    [companyId, clientOpId]
  );
  if (existingRes.rows.length > 0 && existingRes.rows[0].status === 'applied') {
    const latest = await deliveryService.getDeliveryNote(tx, companyId, entityId).catch(() => null);
    return {
      clientOpId,
      opType,
      entityId,
      status: 'duplicate_replayed',
      deliveryNote: latest ?? existingRes.rows[0].response_json?.deliveryNote,
    };
  }

  let deliveryNote: deliveryService.DeliveryNote;
  if (opType === 'delivery.assign') {
    deliveryNote = await deliveryService.assignDriverAndVehicle(tx, companyId, entityId, payload, actor);
  } else if (opType === 'delivery.dispatch') {
    deliveryNote = await deliveryService.dispatchDeliveryNote(
      tx,
      companyId,
      entityId,
      { ...payload, dispatchedAt: payload.dispatchedAt || op.capturedAt || undefined, clientOpId },
      actor
    );
  } else if (opType === 'delivery.record_attempt') {
    deliveryNote = await deliveryService.recordDeliveryAttempt(
      tx,
      companyId,
      entityId,
      {
        reason: payload.reason,
        notes: payload.notes,
        outcome: payload.outcome,
        attemptedAt: payload.attemptedAt || op.capturedAt || undefined,
        gps: payload.gps,
        clientOpId,
      },
      actor
    );
  } else if (opType === 'delivery.transit_gps') {
    deliveryNote = await deliveryService.recordTransitGps(
      tx,
      companyId,
      entityId,
      {
        gps: payload.gps,
        deviceInfo: payload.deviceInfo,
        clientOpId,
      },
      actor
    );
  } else if (opType === 'delivery.confirm_pod') {
    deliveryNote = await deliveryService.markDelivered(
      tx,
      companyId,
      entityId,
      {
        recipientName: payload.recipientName,
        signatureDataUrl: payload.signatureDataUrl,
        photoDataUrl: payload.photoDataUrl,
        remarks: payload.remarks,
        notes: payload.notes,
        deliveredAt: payload.deliveredAt || op.capturedAt || undefined,
        gps: payload.gps,
        gpsException: Boolean(payload.gpsException),
        exceptionReason: payload.exceptionReason,
        deviceInfo: payload.deviceInfo,
        clientOpId,
      },
      actor
    );
  } else {
    deliveryNote = await deliveryService.cancelDeliveryNote(
      tx,
      companyId,
      entityId,
      { reason: payload.reason, clientOpId },
      actor
    );
  }

  // Strip heavy base64 images from sync_operations JSON archive (they live authoritatively in delivery_proofs)
  const compactSnapshot = {
    id: deliveryNote.id,
    deliveryNumber: deliveryNote.deliveryNumber,
    status: deliveryNote.status,
    deliveredAt: deliveryNote.deliveredAt,
    recipientName: deliveryNote.recipientName,
  };

  await tx.query(
    `INSERT INTO sync_operations (
       company_id, client_op_id, op_type, entity_type, entity_id, status, response_json, captured_at
     ) VALUES ($1, $2, $3, 'delivery_note', $4, 'applied', $5::jsonb, COALESCE($6::timestamptz, NOW()))
     ON CONFLICT (company_id, client_op_id) DO UPDATE
       SET status = 'applied', response_json = EXCLUDED.response_json, error_message = NULL, processed_at = NOW()`,
    [
      companyId,
      clientOpId,
      opType,
      entityId,
      JSON.stringify({ deliveryNote: compactSnapshot }),
      op.capturedAt ?? null,
    ]
  );

  return {
    clientOpId,
    opType,
    entityId,
    status: 'applied',
    deliveryNote,
  };
}

export async function processSyncOperationsBatch(
  db: ServerDatabase,
  companyId: number,
  actor: ActorContext,
  operations: SyncOperationRequest[]
): Promise<{ results: SyncOperationResult[]; serverTime: string }> {
  const results: SyncOperationResult[] = [];

  for (const op of operations) {
    const clientOpId = String(op?.clientOpId || '');
    const opType = String(op?.opType || '');
    const entityId = Number(op?.entityId || 0);

    try {
      // Run each op inside its own isolated company transaction so valid queued items
      // still sync if another queued item conflicts or fails validation.
      const res = await db.withCompanyDb(companyId, tx =>
        executeSingleSyncOp(tx, companyId, actor, op)
      );
      results.push({ ...res, processedAt: new Date().toISOString() });
    } catch (err: any) {
      const code = err instanceof AccountingError ? err.code : 'SYNC_OP_FAILED';
      const message = err?.message || 'Sync operation failed';

      if (clientOpId && Number.isInteger(entityId) && entityId > 0) {
        try {
          await db.withCompanyDb(companyId, async tx => {
            await tx.query(
              `INSERT INTO sync_operations (
                 company_id, client_op_id, op_type, entity_type, entity_id, status, error_message, captured_at
               ) VALUES ($1, $2, $3, 'delivery_note', $4, 'rejected', $5, COALESCE($6::timestamptz, NOW()))
               ON CONFLICT (company_id, client_op_id) DO NOTHING`,
              [companyId, clientOpId, opType || 'unknown', entityId, message, op?.capturedAt ?? null]
            );
          });
        } catch {
          // Non-fatal if recording rejection fails (e.g. invalid clientOpId length)
        }
      }

      results.push({
        clientOpId,
        opType,
        entityId,
        status: 'rejected',
        code,
        error: message,
        processedAt: new Date().toISOString(),
      });
    }
  }

  return {
    results,
    serverTime: new Date().toISOString(),
  };
}
