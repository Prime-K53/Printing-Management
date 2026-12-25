import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { assertCanAddVehicle } from './entitlements.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { checkRouteIdempotency, formatDecimal6, generateNextDocNumber, parseDecimal6, saveRouteIdempotency } from './commercialHelpers.ts';

export interface Vehicle {
  id: number;
  companyId: number;
  registration: string;
  make: string | null;
  model: string | null;
  capacityKg: string | null;
  capacityVolume: string | null;
  status: string;
  createdAt: string;
}

export interface Driver {
  id: number;
  companyId: number;
  employeeId: number | null;
  name: string;
  phone: string | null;
  licenseNumber: string;
  licenseExpiry: string | null;
  status: string;
  createdAt: string;
}

export interface DeliverySchedule {
  id: number;
  companyId: number;
  deliveryNoteId: number;
  scheduledDate: string;
  timeWindow: string | null;
  assignedDriverId: number | null;
  assignedVehicleId: number | null;
  status: string;
  createdAt: string;
}

export interface DeliveryProof {
  id: number;
  deliveryNoteId: number;
  recipientName: string;
  signatureDataUrl: string;
  photoDataUrl: string | null;
  remarks: string | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsAccuracyMeters: number | null;
  gpsCapturedAt: string | null;
  dispatchGpsLatitude: number | null;
  dispatchGpsLongitude: number | null;
  dispatchGpsAccuracyMeters: number | null;
  deviceInfo: string | null;
  deliveredAt: string;
  driverId: number | null;
  driverName: string | null;
  vehicleReg: string | null;
  confirmedByUserId: number | null;
  confirmedByUsername: string | null;
  confirmationMode: 'standard' | 'gps_exception';
  exceptionReason: string | null;
  exceptionAuthorizedBy: number | null;
  clientOpId: string | null;
  serverVerifiedAt: string;
}

export interface DeliveryAttempt {
  id: number;
  deliveryNoteId: number;
  attemptNumber: number;
  attemptedAt: string;
  outcome: 'failed' | 'rescheduled' | 'delivered';
  reason: string;
  notes: string | null;
  driverId: number | null;
  driverName: string | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsAccuracyMeters: number | null;
  recordedBy: number | null;
  recordedByUsername: string | null;
  clientOpId: string | null;
}

export interface DeliveryStatusHistoryEntry {
  id: number;
  deliveryNoteId: number;
  fromStatus: string | null;
  toStatus: string;
  eventType: string;
  actorUserId: number | null;
  actorUsername: string | null;
  reason: string | null;
  metadata: Record<string, any>;
  occurredAt: string;
}

export interface DeliveryGpsLogEntry {
  id: number;
  deliveryNoteId: number;
  eventType: 'dispatch' | 'transit' | 'attempt' | 'confirmation';
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  capturedAt: string;
  driverId: number | null;
  deviceInfo: string | null;
  recordedBy: number | null;
  clientOpId: string | null;
}

export interface DeliveryNoteLine {
  id: number;
  companyId: number;
  deliveryNoteId: number;
  printingJobId: number | null;
  examPaperId: number | null;
  salesOrderLineId: number | null;
  workOrderId: number | null;
  stockReservationId: number | null;
  description: string;
  quantityDispatched: string;
}

export interface DeliveryNote {
  id: number;
  companyId: number;
  deliveryNumber: string;
  customerId: number;
  customerName?: string | null;
  salesOrderId: number | null;
  salesOrderNumber?: string | null;
  invoiceId: number | null;
  invoiceNumber?: string | null;
  deliveryAddress: string | null;
  dispatchDate: string;
  dispatchedAt: string | null;
  dispatchedBy: number | null;
  dispatchedByUsername?: string | null;
  deliveredAt: string | null;
  assignedDriverId: number | null;
  driverName: string | null;
  assignedVehicleId: number | null;
  vehicleReg: string | null;
  recipientName: string | null;
  status: string;
  notes: string | null;
  deliveryCost: string;
  cancelledAt: string | null;
  cancelledBy: number | null;
  cancelledByUsername?: string | null;
  cancellationReason: string | null;
  syncStatus: string;
  lastClientOpId: string | null;
  createdAt: string;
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
  lines?: DeliveryNoteLine[];
  proof?: DeliveryProof | null;
  attempts?: DeliveryAttempt[];
  statusHistory?: DeliveryStatusHistoryEntry[];
  gpsLogs?: DeliveryGpsLogEntry[];
}

export interface GpsReadingInput {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt?: string | null;
}

// ─── Validation helpers ──────────────────────────────────────────────────────

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i;

export function validateSignatureDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AccountingError(400, 'Recipient digital signature is required', 'POD_SIGNATURE_REQUIRED');
  }
  const trimmed = raw.trim();
  const match = SAFE_IMAGE_DATA_URL_RE.exec(trimmed);
  if (!match) {
    throw new AccountingError(
      400,
      'Recipient signature must be a valid PNG/JPEG/WEBP image',
      'POD_SIGNATURE_INVALID'
    );
  }
  // Ensure the signature payload has real raster data (reject empty/1x1 stubs)
  const byteEstimate = Math.floor((match[2].length * 3) / 4);
  if (byteEstimate < 80) {
    throw new AccountingError(
      400,
      'Recipient signature is blank or too small. Please capture a full signature.',
      'POD_SIGNATURE_BLANK'
    );
  }
  if (byteEstimate > 2 * 1024 * 1024) {
    throw new AccountingError(400, 'Signature image exceeds 2 MB limit', 'POD_SIGNATURE_TOO_LARGE');
  }
  return trimmed;
}

export function validatePhotoDataUrl(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AccountingError(400, 'Delivery photo must be an image data URL', 'POD_PHOTO_INVALID');
  }
  const trimmed = raw.trim();
  const match = SAFE_IMAGE_DATA_URL_RE.exec(trimmed);
  if (!match) {
    throw new AccountingError(400, 'Delivery photo must be a PNG/JPEG/WEBP image', 'POD_PHOTO_INVALID');
  }
  const byteEstimate = Math.floor((match[2].length * 3) / 4);
  if (byteEstimate > 4 * 1024 * 1024) {
    throw new AccountingError(400, 'Delivery photo exceeds 4 MB limit', 'POD_PHOTO_TOO_LARGE');
  }
  return trimmed;
}

export function validateGpsCoords(gps: any): {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: string;
} {
  if (!gps || typeof gps !== 'object') {
    throw new AccountingError(400, 'GPS coordinates are required for delivery confirmation', 'POD_GPS_REQUIRED');
  }
  const lat = Number(gps.latitude);
  const lng = Number(gps.longitude);
  const acc = Number(gps.accuracyMeters);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new AccountingError(400, 'Valid GPS latitude and longitude are required', 'POD_GPS_REQUIRED');
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new AccountingError(400, 'GPS coordinates are out of geographic range', 'POD_GPS_INVALID');
  }
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) {
    throw new AccountingError(400, 'GPS coordinates (0, 0) are invalid; capture real device location', 'POD_GPS_INVALID');
  }
  if (!Number.isFinite(acc) || acc < 0 || acc > 50000) {
    throw new AccountingError(400, 'Valid GPS accuracy measurement (meters) is required', 'POD_GPS_ACCURACY_INVALID');
  }
  const capturedAt = normalizeTimestamp(gps.capturedAt, new Date().toISOString());
  return {
    latitude: Number(lat.toFixed(7)),
    longitude: Number(lng.toFixed(7)),
    accuracyMeters: Number(acc.toFixed(2)),
    capturedAt,
  };
}

function normalizeTimestamp(raw: unknown, fallbackIso: string): string {
  if (!raw) return fallbackIso;
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) {
    throw new AccountingError(400, 'Invalid timestamp value', 'INVALID_TIMESTAMP');
  }
  return d.toISOString();
}

function parseOptionalGps(gps: any): {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: string;
} | null {
  if (!gps || (gps.latitude == null && gps.longitude == null)) return null;
  return validateGpsCoords(gps);
}

// ─── Fleet / Drivers / Schedules ─────────────────────────────────────────────

export async function listVehicles(tx: Transaction, companyId: number): Promise<Vehicle[]> {
  const res = await tx.query<any>(`SELECT * FROM vehicles WHERE company_id = $1 ORDER BY registration`, [companyId]);
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    registration: r.registration,
    make: r.make,
    model: r.model,
    capacityKg: r.capacity_kg,
    capacityVolume: r.capacity_volume,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export async function createVehicle(tx: Transaction, companyId: number, input: any): Promise<Vehicle> {
  await assertCanAddVehicle(tx, companyId);
  const res = await tx.query<any>(
    `INSERT INTO vehicles (company_id, registration, make, model, capacity_kg, capacity_volume)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [companyId, input.registration, input.make || null, input.model || null, input.capacityKg || null, input.capacityVolume || null]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    registration: r.registration,
    make: r.make,
    model: r.model,
    capacityKg: r.capacity_kg,
    capacityVolume: r.capacity_volume,
    status: r.status,
    createdAt: r.created_at,
  };
}

export async function listDrivers(tx: Transaction, companyId: number): Promise<Driver[]> {
  const res = await tx.query<any>(`SELECT * FROM drivers WHERE company_id = $1 ORDER BY name`, [companyId]);
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    employeeId: r.employee_id ? Number(r.employee_id) : null,
    name: r.name,
    phone: r.phone,
    licenseNumber: r.license_number,
    licenseExpiry: r.license_expiry,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export async function createDriver(tx: Transaction, companyId: number, input: any): Promise<Driver> {
  const res = await tx.query<any>(
    `INSERT INTO drivers (company_id, name, phone, license_number, license_expiry, employee_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [companyId, input.name, input.phone || null, input.licenseNumber, input.licenseExpiry || null, input.employeeId || null]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    employeeId: r.employee_id ? Number(r.employee_id) : null,
    name: r.name,
    phone: r.phone,
    licenseNumber: r.license_number,
    licenseExpiry: r.license_expiry,
    status: r.status,
    createdAt: r.created_at,
  };
}

export async function listSchedules(tx: Transaction, companyId: number): Promise<DeliverySchedule[]> {
  const res = await tx.query<any>(`SELECT * FROM delivery_schedules WHERE company_id = $1 ORDER BY scheduled_date`, [companyId]);
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    deliveryNoteId: Number(r.delivery_note_id),
    scheduledDate: r.scheduled_date,
    timeWindow: r.time_window,
    assignedDriverId: r.assigned_driver_id ? Number(r.assigned_driver_id) : null,
    assignedVehicleId: r.assigned_vehicle_id ? Number(r.assigned_vehicle_id) : null,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export async function createSchedule(tx: Transaction, companyId: number, input: any): Promise<DeliverySchedule> {
  const res = await tx.query<any>(
    `INSERT INTO delivery_schedules (company_id, delivery_note_id, scheduled_date, time_window, assigned_driver_id, assigned_vehicle_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [companyId, input.deliveryNoteId, input.scheduledDate, input.timeWindow || null, input.assignedDriverId || null, input.assignedVehicleId || null]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    deliveryNoteId: Number(r.delivery_note_id),
    scheduledDate: r.scheduled_date,
    timeWindow: r.time_window,
    assignedDriverId: r.assigned_driver_id ? Number(r.assigned_driver_id) : null,
    assignedVehicleId: r.assigned_vehicle_id ? Number(r.assigned_vehicle_id) : null,
    status: r.status,
    createdAt: r.created_at,
  };
}

// ─── Mappers & Internal Helpers ──────────────────────────────────────────────

function mapNote(r: any): DeliveryNote {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    deliveryNumber: r.delivery_number,
    customerId: Number(r.customer_id),
    customerName: r.customer_name ?? null,
    salesOrderId: r.sales_order_id != null ? Number(r.sales_order_id) : null,
    salesOrderNumber: r.sales_order_number ?? null,
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number ?? null,
    deliveryAddress: r.delivery_address ?? r.customer_address ?? null,
    dispatchDate: String(r.dispatch_date).slice(0, 10),
    dispatchedAt: r.dispatched_at ? new Date(r.dispatched_at).toISOString() : null,
    dispatchedBy: r.dispatched_by != null ? Number(r.dispatched_by) : null,
    dispatchedByUsername: r.dispatched_by_username ?? null,
    deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : null,
    assignedDriverId: r.assigned_driver_id != null ? Number(r.assigned_driver_id) : null,
    driverName: r.driver_name ?? null,
    assignedVehicleId: r.assigned_vehicle_id != null ? Number(r.assigned_vehicle_id) : null,
    vehicleReg: r.vehicle_reg ?? null,
    recipientName: r.recipient_name ?? null,
    status: r.status,
    notes: r.notes ?? null,
    deliveryCost: r.delivery_cost ?? '0',
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
    cancelledBy: r.cancelled_by != null ? Number(r.cancelled_by) : null,
    cancelledByUsername: r.cancelled_by_username ?? null,
    cancellationReason: r.cancellation_reason ?? null,
    syncStatus: r.sync_status ?? 'synced',
    lastClientOpId: r.last_client_op_id ?? null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
    attemptCount: r.attempt_count != null ? Number(r.attempt_count) : undefined,
    podSummary: r.proof_id
      ? {
          proofId: Number(r.proof_id),
          recipientName: r.proof_recipient_name,
          confirmationMode: (r.proof_confirmation_mode || 'standard') as 'standard' | 'gps_exception',
          gpsLatitude: r.proof_gps_latitude != null ? Number(r.proof_gps_latitude) : null,
          gpsLongitude: r.proof_gps_longitude != null ? Number(r.proof_gps_longitude) : null,
          gpsAccuracyMeters: r.proof_gps_accuracy_meters != null ? Number(r.proof_gps_accuracy_meters) : null,
          gpsCapturedAt: r.proof_gps_captured_at ? new Date(r.proof_gps_captured_at).toISOString() : null,
          deliveredAt: new Date(r.proof_delivered_at).toISOString(),
          serverVerifiedAt: new Date(r.proof_server_verified_at).toISOString(),
          hasSignature: Boolean(r.proof_has_signature),
          hasPhoto: Boolean(r.proof_has_photo),
          exceptionReason: r.proof_exception_reason ?? null,
        }
      : null,
  };
}

function mapLine(l: any): DeliveryNoteLine {
  return {
    id: Number(l.id),
    companyId: Number(l.company_id),
    deliveryNoteId: Number(l.delivery_note_id),
    printingJobId: l.printing_job_id != null ? Number(l.printing_job_id) : null,
    examPaperId: l.exam_paper_id != null ? Number(l.exam_paper_id) : null,
    salesOrderLineId: l.sales_order_line_id != null ? Number(l.sales_order_line_id) : null,
    workOrderId: l.work_order_id != null ? Number(l.work_order_id) : null,
    stockReservationId: l.stock_reservation_id != null ? Number(l.stock_reservation_id) : null,
    description: l.description,
    quantityDispatched: l.quantity_dispatched,
  };
}

function mapProof(p: any): DeliveryProof {
  return {
    id: Number(p.id),
    deliveryNoteId: Number(p.delivery_note_id),
    recipientName: p.recipient_name,
    signatureDataUrl: p.signature_data_url,
    photoDataUrl: p.photo_data_url ?? null,
    remarks: p.remarks ?? null,
    gpsLatitude: p.gps_latitude != null ? Number(p.gps_latitude) : null,
    gpsLongitude: p.gps_longitude != null ? Number(p.gps_longitude) : null,
    gpsAccuracyMeters: p.gps_accuracy_meters != null ? Number(p.gps_accuracy_meters) : null,
    gpsCapturedAt: p.gps_captured_at ? new Date(p.gps_captured_at).toISOString() : null,
    dispatchGpsLatitude: p.dispatch_gps_latitude != null ? Number(p.dispatch_gps_latitude) : null,
    dispatchGpsLongitude: p.dispatch_gps_longitude != null ? Number(p.dispatch_gps_longitude) : null,
    dispatchGpsAccuracyMeters: p.dispatch_gps_accuracy_meters != null ? Number(p.dispatch_gps_accuracy_meters) : null,
    deviceInfo: p.device_info ?? null,
    deliveredAt: new Date(p.delivered_at).toISOString(),
    driverId: p.driver_id != null ? Number(p.driver_id) : null,
    driverName: p.driver_name ?? null,
    vehicleReg: p.vehicle_reg ?? null,
    confirmedByUserId: p.confirmed_by_user_id != null ? Number(p.confirmed_by_user_id) : null,
    confirmedByUsername: p.confirmed_by_username ?? null,
    confirmationMode: (p.confirmation_mode || 'standard') as 'standard' | 'gps_exception',
    exceptionReason: p.exception_reason ?? null,
    exceptionAuthorizedBy: p.exception_authorized_by != null ? Number(p.exception_authorized_by) : null,
    clientOpId: p.client_op_id ?? null,
    serverVerifiedAt: new Date(p.server_verified_at).toISOString(),
  };
}

function mapAttempt(a: any): DeliveryAttempt {
  return {
    id: Number(a.id),
    deliveryNoteId: Number(a.delivery_note_id),
    attemptNumber: Number(a.attempt_number),
    attemptedAt: new Date(a.attempted_at).toISOString(),
    outcome: a.outcome,
    reason: a.reason,
    notes: a.notes ?? null,
    driverId: a.driver_id != null ? Number(a.driver_id) : null,
    driverName: a.driver_name ?? null,
    gpsLatitude: a.gps_latitude != null ? Number(a.gps_latitude) : null,
    gpsLongitude: a.gps_longitude != null ? Number(a.gps_longitude) : null,
    gpsAccuracyMeters: a.gps_accuracy_meters != null ? Number(a.gps_accuracy_meters) : null,
    recordedBy: a.recorded_by != null ? Number(a.recorded_by) : null,
    recordedByUsername: a.recorded_by_username ?? null,
    clientOpId: a.client_op_id ?? null,
  };
}

function mapHistory(h: any): DeliveryStatusHistoryEntry {
  return {
    id: Number(h.id),
    deliveryNoteId: Number(h.delivery_note_id),
    fromStatus: h.from_status ?? null,
    toStatus: h.to_status,
    eventType: h.event_type,
    actorUserId: h.actor_user_id != null ? Number(h.actor_user_id) : null,
    actorUsername: h.actor_username ?? null,
    reason: h.reason ?? null,
    metadata: (h.metadata && typeof h.metadata === 'object' ? h.metadata : {}) as Record<string, any>,
    occurredAt: new Date(h.occurred_at).toISOString(),
  };
}

function mapGpsLog(g: any): DeliveryGpsLogEntry {
  return {
    id: Number(g.id),
    deliveryNoteId: Number(g.delivery_note_id),
    eventType: g.event_type,
    latitude: Number(g.latitude),
    longitude: Number(g.longitude),
    accuracyMeters: g.accuracy_meters != null ? Number(g.accuracy_meters) : null,
    capturedAt: new Date(g.captured_at).toISOString(),
    driverId: g.driver_id != null ? Number(g.driver_id) : null,
    deviceInfo: g.device_info ?? null,
    recordedBy: g.recorded_by != null ? Number(g.recorded_by) : null,
    clientOpId: g.client_op_id ?? null,
  };
}

async function insertStatusHistory(
  tx: Transaction,
  params: {
    companyId: number;
    deliveryNoteId: number;
    fromStatus: string | null;
    toStatus: string;
    eventType: string;
    actor?: ActorContext;
    reason?: string | null;
    metadata?: Record<string, any>;
    occurredAt?: string | null;
  }
) {
  await tx.query(
    `INSERT INTO delivery_status_history (
       company_id, delivery_note_id, from_status, to_status, event_type,
       actor_user_id, actor_username, reason, metadata, occurred_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10::timestamptz, NOW()))`,
    [
      params.companyId,
      params.deliveryNoteId,
      params.fromStatus,
      params.toStatus,
      params.eventType,
      params.actor?.userId ?? null,
      params.actor?.username ?? null,
      params.reason ?? null,
      JSON.stringify(params.metadata || {}),
      params.occurredAt ?? null,
    ]
  );
}

async function resolveDriverAndVehicle(
  tx: Transaction,
  companyId: number,
  input: {
    assignedDriverId?: number | null;
    driverName?: string | null;
    assignedVehicleId?: number | null;
    vehicleReg?: string | null;
  }
): Promise<{
  assignedDriverId: number | null;
  driverName: string | null;
  assignedVehicleId: number | null;
  vehicleReg: string | null;
}> {
  let assignedDriverId =
    input.assignedDriverId != null && Number.isInteger(Number(input.assignedDriverId)) && Number(input.assignedDriverId) > 0
      ? Number(input.assignedDriverId)
      : null;
  let driverName = input.driverName?.trim() || null;

  if (assignedDriverId != null) {
    const dRes = await tx.query<any>(
      `SELECT id, name, status, license_expiry::text AS license_expiry
         FROM drivers
        WHERE company_id = $1 AND id = $2
        LIMIT 1`,
      [companyId, assignedDriverId]
    );
    if (dRes.rows.length === 0) {
      throw new AccountingError(404, 'Assigned driver not found', 'DRIVER_NOT_FOUND');
    }
    const d = dRes.rows[0];
    if (d.status !== 'active') {
      throw new AccountingError(422, `Driver ${d.name} is not active (${d.status})`, 'DRIVER_INACTIVE');
    }
    if (d.license_expiry) {
      const exp = new Date(d.license_expiry);
      const todayStart = new Date();
      todayStart.setUTCHours(0, 0, 0, 0);
      if (exp.getTime() < todayStart.getTime()) {
        throw new AccountingError(
          422,
          `Cannot assign driver ${d.name}: licence expired on ${String(d.license_expiry).slice(0, 10)}`,
          'DRIVER_LICENSE_EXPIRED'
        );
      }
    }
    driverName = d.name;
  } else if (driverName) {
    const dByName = await tx.query<any>(
      `SELECT id, name, status, license_expiry::text AS license_expiry
         FROM drivers
        WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER(TRIM($2))
        LIMIT 1`,
      [companyId, driverName]
    );
    if (dByName.rows.length > 0 && dByName.rows[0].status === 'active') {
      assignedDriverId = Number(dByName.rows[0].id);
      driverName = dByName.rows[0].name;
    }
  }

  let assignedVehicleId =
    input.assignedVehicleId != null && Number.isInteger(Number(input.assignedVehicleId)) && Number(input.assignedVehicleId) > 0
      ? Number(input.assignedVehicleId)
      : null;
  let vehicleReg = input.vehicleReg?.trim() || null;

  if (assignedVehicleId != null) {
    const vRes = await tx.query<any>(
      `SELECT id, registration, status
         FROM vehicles
        WHERE company_id = $1 AND id = $2
        LIMIT 1`,
      [companyId, assignedVehicleId]
    );
    if (vRes.rows.length === 0) {
      throw new AccountingError(404, 'Assigned vehicle not found', 'VEHICLE_NOT_FOUND');
    }
    const v = vRes.rows[0];
    if (v.status !== 'active') {
      throw new AccountingError(422, `Vehicle ${v.registration} is unavailable (${v.status})`, 'VEHICLE_UNAVAILABLE');
    }
    vehicleReg = v.registration;
  } else if (vehicleReg) {
    const vByReg = await tx.query<any>(
      `SELECT id, registration, status
         FROM vehicles
        WHERE company_id = $1 AND UPPER(TRIM(registration)) = UPPER(TRIM($2))
        LIMIT 1`,
      [companyId, vehicleReg]
    );
    if (vByReg.rows.length > 0 && vByReg.rows[0].status === 'active') {
      assignedVehicleId = Number(vByReg.rows[0].id);
      vehicleReg = vByReg.rows[0].registration;
    }
  }

  return { assignedDriverId, driverName, assignedVehicleId, vehicleReg };
}

// ─── Delivery Note Reads ─────────────────────────────────────────────────────

export async function listDeliveryNotes(tx: Transaction, companyId: number): Promise<DeliveryNote[]> {
  const res = await tx.query<any>(
    `SELECT dn.*,
            c.company_name AS customer_name,
            COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address,
            inv.invoice_number,
            so.sales_order_number,
            du.username AS dispatched_by_username,
            cu.username AS cancelled_by_username,
            dp.id AS proof_id,
            dp.recipient_name AS proof_recipient_name,
            dp.confirmation_mode AS proof_confirmation_mode,
            dp.gps_latitude AS proof_gps_latitude,
            dp.gps_longitude AS proof_gps_longitude,
            dp.gps_accuracy_meters AS proof_gps_accuracy_meters,
            dp.gps_captured_at AS proof_gps_captured_at,
            dp.delivered_at AS proof_delivered_at,
            dp.server_verified_at AS proof_server_verified_at,
            (dp.signature_data_url IS NOT NULL) AS proof_has_signature,
            (dp.photo_data_url IS NOT NULL) AS proof_has_photo,
            dp.exception_reason AS proof_exception_reason,
            COALESCE((
              SELECT COUNT(*)::int FROM delivery_attempts da
               WHERE da.company_id = dn.company_id AND da.delivery_note_id = dn.id
            ), 0) AS attempt_count
       FROM delivery_notes dn
       LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
       LEFT JOIN invoices inv ON inv.company_id = dn.company_id AND inv.id = dn.invoice_id
       LEFT JOIN sales_orders so ON so.company_id = dn.company_id AND so.id = dn.sales_order_id
       LEFT JOIN users du ON du.id = dn.dispatched_by
       LEFT JOIN users cu ON cu.id = dn.cancelled_by
       LEFT JOIN delivery_proofs dp ON dp.company_id = dn.company_id AND dp.delivery_note_id = dn.id
      WHERE dn.company_id = $1
      ORDER BY dn.dispatch_date DESC, dn.id DESC`,
    [companyId]
  );
  return res.rows.map(mapNote);
}

export async function getDeliveryNote(tx: Transaction, companyId: number, id: number): Promise<DeliveryNote> {
  const noteRes = await tx.query<any>(
    `SELECT dn.*,
            c.company_name AS customer_name,
            COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address,
            inv.invoice_number,
            so.sales_order_number,
            du.username AS dispatched_by_username,
            cu.username AS cancelled_by_username,
            dp.id AS proof_id,
            dp.recipient_name AS proof_recipient_name,
            dp.confirmation_mode AS proof_confirmation_mode,
            dp.gps_latitude AS proof_gps_latitude,
            dp.gps_longitude AS proof_gps_longitude,
            dp.gps_accuracy_meters AS proof_gps_accuracy_meters,
            dp.gps_captured_at AS proof_gps_captured_at,
            dp.delivered_at AS proof_delivered_at,
            dp.server_verified_at AS proof_server_verified_at,
            (dp.signature_data_url IS NOT NULL) AS proof_has_signature,
            (dp.photo_data_url IS NOT NULL) AS proof_has_photo,
            dp.exception_reason AS proof_exception_reason
       FROM delivery_notes dn
       LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
       LEFT JOIN invoices inv ON inv.company_id = dn.company_id AND inv.id = dn.invoice_id
       LEFT JOIN sales_orders so ON so.company_id = dn.company_id AND so.id = dn.sales_order_id
       LEFT JOIN users du ON du.id = dn.dispatched_by
       LEFT JOIN users cu ON cu.id = dn.cancelled_by
       LEFT JOIN delivery_proofs dp ON dp.company_id = dn.company_id AND dp.delivery_note_id = dn.id
      WHERE dn.company_id = $1 AND dn.id = $2`,
    [companyId, id]
  );
  if (!noteRes.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const note = mapNote(noteRes.rows[0]);

  const [linesRes, proofRes, attemptsRes, historyRes, gpsRes] = await Promise.all([
    tx.query<any>(
      `SELECT * FROM delivery_note_lines WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_proofs WHERE company_id = $1 AND delivery_note_id = $2 LIMIT 1`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_attempts WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY attempt_number DESC, id DESC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_status_history WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY occurred_at ASC, id ASC`,
      [companyId, id]
    ),
    tx.query<any>(
      `SELECT * FROM delivery_gps_logs WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY captured_at ASC, id ASC`,
      [companyId, id]
    ),
  ]);

  note.lines = linesRes.rows.map(mapLine);
  note.proof = proofRes.rows[0] ? mapProof(proofRes.rows[0]) : null;
  note.attempts = attemptsRes.rows.map(mapAttempt);
  note.attemptCount = note.attempts.length;
  note.statusHistory = historyRes.rows.map(mapHistory);
  note.gpsLogs = gpsRes.rows.map(mapGpsLog);
  return note;
}

// ─── Delivery Note Creation ──────────────────────────────────────────────────

export async function createDeliveryNote(
  tx: Transaction,
  companyId: number,
  input: any,
  actor?: ActorContext
): Promise<DeliveryNote & { idempotentReplay?: boolean }> {
  const customerId = Number(input.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'customerId is required', 'INVALID_CUSTOMER');
  }
  if (!input.dispatchDate) {
    throw new AccountingError(400, 'dispatchDate is required', 'INVALID_DATE');
  }

  const idem = await checkRouteIdempotency<{ deliveryNote: DeliveryNote }>(
    tx,
    companyId,
    'delivery_note_create',
    input.idempotencyKey,
    { ...input, idempotencyKey: undefined }
  );
  if (idem.hit) return { ...idem.response.deliveryNote, idempotentReplay: true };

  const custRes = await tx.query<{ delivery_address: string | null }>(
    `SELECT COALESCE(NULLIF(shipping_address, ''), billing_address) AS delivery_address
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const deliveryAddress =
    typeof input.deliveryAddress === 'string' && input.deliveryAddress.trim()
      ? input.deliveryAddress.trim()
      : custRes.rows[0].delivery_address ?? null;

  const invoiceId = input.invoiceId != null ? Number(input.invoiceId) : null;
  let inheritedBranchId: number | null =
    input.branchId != null && Number.isInteger(Number(input.branchId)) && Number(input.branchId) > 0
      ? Number(input.branchId)
      : null;
  if (invoiceId != null) {
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      throw new AccountingError(400, 'invoiceId must be a positive integer', 'INVALID_INVOICE');
    }
    const invRes = await tx.query<{ id: number; customer_id: number; branch_id: number | null; status: string }>(
      `SELECT id, customer_id, branch_id, status FROM invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, invoiceId]
    );
    if (invRes.rows.length === 0) {
      throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
    }
    const inv = invRes.rows[0];
    if (inv.status === 'voided') {
      throw new AccountingError(409, 'Cannot create a delivery note for a voided invoice', 'INVOICE_VOIDED');
    }
    if (Number(inv.customer_id) !== customerId) {
      throw new AccountingError(409, 'Delivery note customer must match invoice customer', 'CUSTOMER_MISMATCH');
    }
    if (inheritedBranchId == null && inv.branch_id != null) {
      inheritedBranchId = Number(inv.branch_id);
    }
  }

  let resolvedSalesOrderId: number | null =
    input.salesOrderId != null && Number.isInteger(Number(input.salesOrderId)) && Number(input.salesOrderId) > 0
      ? Number(input.salesOrderId)
      : null;

  // Guard against creating duplicate or over-covering Delivery Notes on Sales Order lines
  if (Array.isArray(input.lines) && input.lines.length > 0) {
    const requestedBySol = new Map<number, number>();
    for (const line of input.lines) {
      if (line.salesOrderLineId != null) {
        const solId = Number(line.salesOrderLineId);
        if (!Number.isInteger(solId) || solId <= 0) {
          throw new AccountingError(400, 'Invalid salesOrderLineId on delivery note line', 'INVALID_LINE');
        }
        const qty = Number(line.quantityDispatched);
        if (Number.isFinite(qty) && qty > 0) {
          requestedBySol.set(solId, (requestedBySol.get(solId) ?? 0) + qty);
        }
      }
    }

    const solIds = Array.from(requestedBySol.keys()).sort((a, b) => a - b);
    if (solIds.length > 0) {
      const solRes = await tx.query<any>(
        `SELECT id, sales_order_id, quantity::text, qty_delivered::text, qty_cancelled::text, status, description
           FROM sales_order_lines
          WHERE company_id = $1 AND id = ANY($2::BIGINT[])
          ORDER BY id ASC
          FOR UPDATE`,
        [companyId, solIds]
      );
      if (solRes.rows.length !== solIds.length) {
        throw new AccountingError(404, 'Sales order line not found', 'SO_LINE_NOT_FOUND');
      }
      if (resolvedSalesOrderId == null && solRes.rows[0]?.sales_order_id != null) {
        resolvedSalesOrderId = Number(solRes.rows[0].sales_order_id);
      }

      const pendingRes = await tx.query<{ sales_order_line_id: number; pending_qty: string }>(
        `SELECT dnl.sales_order_line_id,
                COALESCE(SUM(dnl.quantity_dispatched), 0)::text AS pending_qty
           FROM delivery_note_lines dnl
           JOIN delivery_notes dn ON dn.company_id = dnl.company_id AND dn.id = dnl.delivery_note_id
          WHERE dnl.company_id = $1
            AND dnl.sales_order_line_id = ANY($2::BIGINT[])
            AND dn.status IN ('prepared', 'in_transit')
          GROUP BY dnl.sales_order_line_id`,
        [companyId, solIds]
      );
      const pendingBySol = new Map<number, number>();
      for (const r of pendingRes.rows) {
        pendingBySol.set(Number(r.sales_order_line_id), Number(r.pending_qty));
      }

      for (const sol of solRes.rows) {
        const solId = Number(sol.id);
        const activeOrdered = Math.max(0, Number(sol.quantity) - Number(sol.qty_cancelled));
        const delivered = Number(sol.qty_delivered);
        const pending = pendingBySol.get(solId) ?? 0;
        const covered = delivered + pending;
        const req = requestedBySol.get(solId) ?? 0;
        if (sol.status === 'cancelled' || activeOrdered <= 1e-9) {
          throw new AccountingError(409, `Sales order line "${sol.description}" is cancelled`, 'SO_LINE_CANCELLED');
        }
        if (covered >= activeOrdered - 1e-9) {
          throw new AccountingError(
            409,
            `Sales order line "${sol.description}" is already delivered or covered by an active delivery note.`,
            'DELIVERY_NOTE_ALREADY_EXISTS'
          );
        }
        if (covered > 1e-9 && covered + req > activeOrdered + 1e-9) {
          throw new AccountingError(
            409,
            `Requested delivery quantity (${req}) exceeds remaining undelivered quantity (${Math.max(0, activeOrdered - covered)}) for "${sol.description}".`,
            'OVER_DELIVERY'
          );
        }
      }
    }
  }

  if (inheritedBranchId == null && resolvedSalesOrderId != null) {
    const soBranchRes = await tx.query<{ branch_id: number | null }>(
      `SELECT branch_id FROM sales_orders WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, resolvedSalesOrderId]
    );
    if (soBranchRes.rows[0]?.branch_id != null) {
      inheritedBranchId = Number(soBranchRes.rows[0].branch_id);
    }
  }

  const resolvedFleet = await resolveDriverAndVehicle(tx, companyId, {
    assignedDriverId: input.assignedDriverId,
    driverName: input.driverName,
    assignedVehicleId: input.assignedVehicleId,
    vehicleReg: input.vehicleReg,
  });

  const deliveryNumber = await generateNextDocNumber(tx, companyId, 'delivery_notes', 'delivery_number', 'DN');

  const res = await tx.query<any>(
    `INSERT INTO delivery_notes (
       company_id, delivery_number, customer_id, branch_id, sales_order_id, invoice_id, delivery_address,
       dispatch_date, assigned_driver_id, driver_name, assigned_vehicle_id, vehicle_reg,
       recipient_name, notes, delivery_cost, delivered_by, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL, $13, $14, NULL, 'prepared')
     RETURNING *`,
    [
      companyId,
      deliveryNumber,
      customerId,
      inheritedBranchId,
      resolvedSalesOrderId,
      invoiceId,
      deliveryAddress,
      input.dispatchDate,
      resolvedFleet.assignedDriverId,
      resolvedFleet.driverName,
      resolvedFleet.assignedVehicleId,
      resolvedFleet.vehicleReg,
      input.notes || null,
      input.deliveryCost || 0,
    ]
  );
  const note = mapNote(res.rows[0]);

  if (Array.isArray(input.lines) && input.lines.length > 0) {
    const lines: DeliveryNoteLine[] = [];
    for (const line of input.lines) {
      const description = String(line.description || '').trim();
      const qty = Number(line.quantityDispatched);
      if (!description) throw new AccountingError(400, 'Delivery note line description is required', 'INVALID_LINE');
      if (!Number.isFinite(qty) || qty <= 0) throw new AccountingError(400, 'Delivery note line quantityDispatched must be > 0', 'INVALID_LINE');
      const lr = await tx.query<any>(
        `INSERT INTO delivery_note_lines (company_id, delivery_note_id, printing_job_id, exam_paper_id, description, quantity_dispatched, sales_order_line_id, work_order_id, stock_reservation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [companyId, note.id, line.printingJobId || null, line.examPaperId || null, description, qty, line.salesOrderLineId || null, line.workOrderId || null, line.stockReservationId || null]
      );
      lines.push(mapLine(lr.rows[0]));
    }
    note.lines = lines;
  } else {
    note.lines = [];
  }

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: note.id,
    fromStatus: null,
    toStatus: 'prepared',
    eventType: 'created',
    actor,
    reason: invoiceId ? 'Created from invoice' : resolvedSalesOrderId ? 'Created from sales order' : 'Created manually',
    metadata: { invoiceId, salesOrderId: resolvedSalesOrderId, lineCount: note.lines?.length || 0 },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_NOTE_CREATED',
    tableName: 'delivery_notes',
    recordId: note.id,
    newValues: {
      deliveryNumber,
      customerId,
      salesOrderId: resolvedSalesOrderId,
      invoiceId,
      status: 'prepared',
      lineCount: note.lines?.length || 0,
    },
  });

  const hydrated = await getDeliveryNote(tx, companyId, note.id);

  await saveRouteIdempotency(
    tx,
    companyId,
    'delivery_note_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { deliveryNote: hydrated },
    actor?.userId ?? 0
  );

  return hydrated;
}

export async function createDeliveryNoteFromInvoice(
  tx: Transaction,
  companyId: number,
  invoiceId: number,
  input: any,
  actor?: ActorContext,
  idempotencyKey?: string | null
): Promise<DeliveryNote & { idempotentReplay?: boolean }> {
  const idem = await checkRouteIdempotency<{ deliveryNote: DeliveryNote }>(
    tx,
    companyId,
    'delivery_note_from_invoice',
    idempotencyKey,
    {
      invoiceId,
      dispatchDate: input.dispatchDate ?? null,
      notes: input.notes ?? null,
      driverName: input.driverName ?? null,
      vehicleReg: input.vehicleReg ?? null,
      assignedDriverId: input.assignedDriverId ?? null,
      assignedVehicleId: input.assignedVehicleId ?? null,
    }
  );
  if (idem.hit) return { ...idem.response.deliveryNote, idempotentReplay: true };

  const invRes = await tx.query<any>(
    `SELECT i.id, i.invoice_number, i.customer_id, i.branch_id, i.status, i.is_sales_receipt,
            COALESCE(NULLIF(cb.address, ''), NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = i.company_id AND cb.id = i.branch_id
      WHERE i.company_id = $1 AND i.id = $2
      FOR UPDATE OF i`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  if (inv.status === 'voided') {
    throw new AccountingError(409, 'Cannot generate a delivery note for a voided invoice', 'INVOICE_VOIDED');
  }

  const existingDn = await tx.query<{ id: number; delivery_number: string; status: string }>(
    `SELECT id, delivery_number, status
       FROM delivery_notes
      WHERE company_id = $1 AND invoice_id = $2 AND status <> 'cancelled'
      ORDER BY id DESC
      LIMIT 1
      FOR UPDATE`,
    [companyId, invoiceId]
  );
  if (existingDn.rows.length > 0) {
    const existing = existingDn.rows[0];
    throw new AccountingError(
      409,
      `Invoice ${inv.invoice_number} already has an active delivery note (${existing.delivery_number}, ${existing.status})`,
      'DELIVERY_NOTE_ALREADY_EXISTS'
    );
  }

  const linesRes = await tx.query<any>(
    `SELECT il.id, il.description, il.quantity::text, il.item_id, il.variant_id,
            il.sales_order_line_id, il.work_order_id, sol.sales_order_id
       FROM invoice_lines il
       LEFT JOIN sales_order_lines sol ON sol.company_id = il.company_id AND sol.id = il.sales_order_line_id
      WHERE il.company_id = $1 AND il.invoice_id = $2
      ORDER BY il.line_order ASC, il.id ASC`,
    [companyId, invoiceId]
  );
  if (linesRes.rows.length === 0) {
    throw new AccountingError(409, 'Invoice has no lines to dispatch', 'INVOICE_NO_LINES');
  }

  const dispatchDate = input.dispatchDate || new Date().toISOString().slice(0, 10);
  const customerId = Number(inv.customer_id);
  const salesOrderId = linesRes.rows.find((l: any) => l.sales_order_id != null)?.sales_order_id
    ? Number(linesRes.rows.find((l: any) => l.sales_order_id != null).sales_order_id)
    : null;
  const deliveryAddress =
    typeof input.deliveryAddress === 'string' && input.deliveryAddress.trim()
      ? input.deliveryAddress.trim()
      : inv.customer_address ?? null;

  const resolvedFleet = await resolveDriverAndVehicle(tx, companyId, {
    assignedDriverId: input.assignedDriverId,
    driverName: input.driverName,
    assignedVehicleId: input.assignedVehicleId,
    vehicleReg: input.vehicleReg,
  });

  const deliveryNumber = await generateNextDocNumber(tx, companyId, 'delivery_notes', 'delivery_number', 'DN');

  const dnIns = await tx.query<any>(
    `INSERT INTO delivery_notes (
       company_id, delivery_number, customer_id, branch_id, sales_order_id, invoice_id, delivery_address,
       dispatch_date, assigned_driver_id, driver_name, assigned_vehicle_id, vehicle_reg,
       recipient_name, notes, delivery_cost, delivered_by, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,$13,$14,NULL,'prepared')
     RETURNING *`,
    [
      companyId,
      deliveryNumber,
      customerId,
      inv.branch_id !== null && inv.branch_id !== undefined ? Number(inv.branch_id) : null,
      salesOrderId,
      invoiceId,
      deliveryAddress,
      dispatchDate,
      resolvedFleet.assignedDriverId,
      resolvedFleet.driverName,
      resolvedFleet.assignedVehicleId,
      resolvedFleet.vehicleReg,
      input.notes || null,
      Number(input.deliveryCost || 0),
    ]
  );
  const note = mapNote(dnIns.rows[0]);

  const lines: DeliveryNoteLine[] = [];
  for (const l of linesRes.rows) {
    const qty = Number(l.quantity);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const lr = await tx.query<any>(
      `INSERT INTO delivery_note_lines (
         company_id, delivery_note_id, printing_job_id, exam_paper_id, description, quantity_dispatched, sales_order_line_id, work_order_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [companyId, note.id, null, null, l.description, qty, l.sales_order_line_id ?? null, l.work_order_id ?? null]
    );
    lines.push(mapLine(lr.rows[0]));
  }
  if (lines.length === 0) {
    throw new AccountingError(409, 'Invoice has no dispatchable lines', 'INVOICE_NO_LINES');
  }
  note.lines = lines;

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: note.id,
    fromStatus: null,
    toStatus: 'prepared',
    eventType: 'created',
    actor,
    reason: `Generated from Invoice ${inv.invoice_number}`,
    metadata: { invoiceId, invoiceNumber: inv.invoice_number, salesOrderId, lineCount: lines.length },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_NOTE_CREATED_FROM_INVOICE',
    tableName: 'delivery_notes',
    recordId: note.id,
    newValues: {
      deliveryNumber,
      customerId,
      salesOrderId,
      invoiceId,
      invoiceNumber: inv.invoice_number,
      status: 'prepared',
      lineCount: lines.length,
    },
  });

  const hydrated = await getDeliveryNote(tx, companyId, note.id);

  await saveRouteIdempotency(
    tx,
    companyId,
    'delivery_note_from_invoice',
    idempotencyKey,
    idem.payloadHash,
    201,
    { deliveryNote: hydrated },
    actor?.userId ?? 0
  );

  return hydrated;
}

export async function createDeliveryNoteFromSalesOrder(
  tx: Transaction,
  companyId: number,
  salesOrderId: number,
  input: any,
  actor?: ActorContext,
  idempotencyKey?: string | null
): Promise<DeliveryNote & { idempotentReplay?: boolean }> {
  const idem = await checkRouteIdempotency<{ deliveryNote: DeliveryNote }>(
    tx,
    companyId,
    'delivery_note_from_sales_order',
    idempotencyKey,
    { salesOrderId, dispatchDate: input.dispatchDate ?? null, notes: input.notes ?? null }
  );
  if (idem.hit) return { ...idem.response.deliveryNote, idempotentReplay: true };

  const soRes = await tx.query<any>(
    `SELECT so.*, c.company_name AS customer_name,
            COALESCE(NULLIF(c.shipping_address, ''), c.billing_address) AS customer_address
       FROM sales_orders so
       JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
      WHERE so.company_id = $1 AND so.id = $2
      FOR UPDATE OF so`,
    [companyId, salesOrderId]
  );
  if (soRes.rows.length === 0) {
    throw new AccountingError(404, 'Sales order not found', 'SALES_ORDER_NOT_FOUND');
  }
  const so = soRes.rows[0];
  if (so.status === 'cancelled' || so.status === 'closed') {
    throw new AccountingError(409, `Cannot create delivery note for ${so.status} sales order`, 'INVALID_SO_STATUS');
  }

  const existingDn = await tx.query<{ id: number; delivery_number: string; status: string }>(
    `SELECT dn.id, dn.delivery_number, dn.status
       FROM delivery_notes dn
      WHERE dn.company_id = $1
        AND dn.status <> 'cancelled'
        AND (
          dn.sales_order_id = $2
          OR EXISTS (
            SELECT 1
              FROM delivery_note_lines dnl
              JOIN sales_order_lines sol ON sol.company_id = dnl.company_id AND sol.id = dnl.sales_order_line_id
             WHERE dnl.company_id = dn.company_id
               AND dnl.delivery_note_id = dn.id
               AND sol.sales_order_id = $2
          )
        )
      ORDER BY dn.id DESC
      LIMIT 1
      FOR UPDATE`,
    [companyId, salesOrderId]
  );
  if (existingDn.rows.length > 0) {
    const existing = existingDn.rows[0];
    throw new AccountingError(
      409,
      `Sales Order ${so.sales_order_number} already has an active delivery note (${existing.delivery_number}, ${existing.status})`,
      'DELIVERY_NOTE_ALREADY_EXISTS'
    );
  }

  const linesRes = await tx.query<any>(
    `SELECT sol.*, wo.id AS work_order_id
       FROM sales_order_lines sol
       LEFT JOIN work_orders wo ON wo.company_id = sol.company_id AND wo.sales_order_line_id = sol.id AND wo.status <> 'cancelled'
      WHERE sol.company_id = $1 AND sol.sales_order_id = $2
      ORDER BY sol.line_order ASC, sol.id ASC`,
    [companyId, salesOrderId]
  );
  const dispatchLines = linesRes.rows
    .map((l: any) => {
      const rem = Math.max(0, Number(l.quantity) - Number(l.qty_cancelled) - Number(l.qty_delivered));
      return rem > 1e-9
        ? {
            description: l.description,
            quantityDispatched: rem,
            salesOrderLineId: Number(l.id),
            workOrderId: l.work_order_id != null ? Number(l.work_order_id) : undefined,
          }
        : null;
    })
    .filter(Boolean);

  if (dispatchLines.length === 0) {
    throw new AccountingError(409, `Sales Order ${so.sales_order_number} has no remaining items to dispatch`, 'SO_NO_LINES');
  }

  const created = await createDeliveryNote(
    tx,
    companyId,
    {
      customerId: Number(so.customer_id),
      salesOrderId,
      deliveryAddress: input.deliveryAddress || so.customer_address || null,
      dispatchDate: input.dispatchDate || new Date().toISOString().slice(0, 10),
      assignedDriverId: input.assignedDriverId,
      driverName: input.driverName,
      assignedVehicleId: input.assignedVehicleId,
      vehicleReg: input.vehicleReg,
      notes: input.notes || `From Sales Order ${so.sales_order_number}`,
      deliveryCost: input.deliveryCost || 0,
      lines: dispatchLines,
    },
    actor
  );

  await saveRouteIdempotency(
    tx,
    companyId,
    'delivery_note_from_sales_order',
    idempotencyKey,
    idem.payloadHash,
    201,
    { deliveryNote: created },
    actor?.userId ?? 0
  );

  return created;
}

// ─── Lifecycle Transitions ───────────────────────────────────────────────────

export async function assignDriverAndVehicle(
  tx: Transaction,
  companyId: number,
  id: number,
  input: {
    assignedDriverId?: number | null;
    driverName?: string | null;
    assignedVehicleId?: number | null;
    vehicleReg?: string | null;
    notes?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryNote> {
  if (actor?.role && !hasPermission(actor.role, 'delivery:assign')) {
    throw new AccountingError(403, 'Not authorised to assign delivery drivers or vehicles', 'FORBIDDEN');
  }

  const check = await tx.query<any>(
    `SELECT id, status, driver_name, vehicle_reg, assigned_driver_id, assigned_vehicle_id
       FROM delivery_notes
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];
  if (!['prepared', 'in_transit'].includes(current.status)) {
    throw new AccountingError(
      409,
      `Cannot assign driver/vehicle: delivery note is '${current.status}' and locked`,
      'INVALID_STATUS'
    );
  }

  if (
    input.assignedDriverId == null &&
    !input.driverName?.trim() &&
    input.assignedVehicleId == null &&
    !input.vehicleReg?.trim()
  ) {
    throw new AccountingError(400, 'Select a driver or vehicle to assign', 'ASSIGNMENT_EMPTY');
  }

  const resolved = await resolveDriverAndVehicle(tx, companyId, input);

  // IMPORTANT: Assigning driver & vehicle keeps 'prepared' status unchanged!
  await tx.query(
    `UPDATE delivery_notes
        SET assigned_driver_id = COALESCE($3, assigned_driver_id),
            driver_name = COALESCE($4, driver_name),
            assigned_vehicle_id = COALESCE($5, assigned_vehicle_id),
            vehicle_reg = COALESCE($6, vehicle_reg),
            notes = COALESCE($7, notes)
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      id,
      resolved.assignedDriverId,
      resolved.driverName,
      resolved.assignedVehicleId,
      resolved.vehicleReg,
      input.notes?.trim() || null,
    ]
  );

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: current.status,
    toStatus: current.status,
    eventType: 'assigned',
    actor,
    reason: `Assigned ${resolved.driverName || 'driver'}${resolved.vehicleReg ? ` (${resolved.vehicleReg})` : ''}`,
    metadata: {
      assignedDriverId: resolved.assignedDriverId,
      driverName: resolved.driverName,
      assignedVehicleId: resolved.assignedVehicleId,
      vehicleReg: resolved.vehicleReg,
    },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_DRIVER_VEHICLE_ASSIGNED',
    tableName: 'delivery_notes',
    recordId: id,
    oldValues: {
      assignedDriverId: current.assigned_driver_id,
      driverName: current.driver_name,
      assignedVehicleId: current.assigned_vehicle_id,
      vehicleReg: current.vehicle_reg,
    },
    newValues: resolved,
  });

  return getDeliveryNote(tx, companyId, id);
}

export async function dispatchDeliveryNote(
  tx: Transaction,
  companyId: number,
  id: number,
  input: {
    driverName?: string;
    vehicleReg?: string;
    assignedDriverId?: number;
    assignedVehicleId?: number;
    dispatchedAt?: string;
    gps?: GpsReadingInput | null;
    deviceInfo?: string | null;
    clientOpId?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryNote> {
  const check = await tx.query<any>(
    `SELECT * FROM delivery_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];
  if (current.status !== 'prepared') {
    throw new AccountingError(
      422,
      `Cannot dispatch: delivery note is '${current.status}', expected 'prepared'`,
      'INVALID_STATUS'
    );
  }

  const resolved = await resolveDriverAndVehicle(tx, companyId, {
    assignedDriverId: input.assignedDriverId ?? current.assigned_driver_id,
    driverName: input.driverName ?? current.driver_name,
    assignedVehicleId: input.assignedVehicleId ?? current.assigned_vehicle_id,
    vehicleReg: input.vehicleReg ?? current.vehicle_reg,
  });

  const dispatchedAt = normalizeTimestamp(input.dispatchedAt, new Date().toISOString());
  const dispatchGps = parseOptionalGps(input.gps);

  await tx.query(
    `UPDATE delivery_notes
        SET status = 'in_transit',
            dispatched_at = $3::timestamptz,
            dispatched_by = $4,
            assigned_driver_id = COALESCE($5, assigned_driver_id),
            driver_name = COALESCE($6, driver_name),
            assigned_vehicle_id = COALESCE($7, assigned_vehicle_id),
            vehicle_reg = COALESCE($8, vehicle_reg),
            last_client_op_id = COALESCE($9, last_client_op_id)
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      id,
      dispatchedAt,
      actor?.userId ?? null,
      resolved.assignedDriverId,
      resolved.driverName,
      resolved.assignedVehicleId,
      resolved.vehicleReg,
      input.clientOpId ?? null,
    ]
  );

  if (dispatchGps) {
    await tx.query(
      `INSERT INTO delivery_gps_logs (
         company_id, delivery_note_id, event_type, latitude, longitude, accuracy_meters,
         captured_at, driver_id, device_info, recorded_by, client_op_id
       ) VALUES ($1, $2, 'dispatch', $3, $4, $5, $6::timestamptz, $7, $8, $9, $10)
       ON CONFLICT (company_id, client_op_id) WHERE client_op_id IS NOT NULL DO NOTHING`,
      [
        companyId,
        id,
        dispatchGps.latitude,
        dispatchGps.longitude,
        dispatchGps.accuracyMeters,
        dispatchGps.capturedAt,
        resolved.assignedDriverId,
        input.deviceInfo || null,
        actor?.userId ?? null,
        input.clientOpId ? `${input.clientOpId}:dispatch_gps` : null,
      ]
    );
  }

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: 'prepared',
    toStatus: 'in_transit',
    eventType: 'dispatched',
    actor,
    reason: `Dispatched with ${resolved.driverName || 'driver'}${resolved.vehicleReg ? ` (${resolved.vehicleReg})` : ''}`,
    metadata: {
      assignedDriverId: resolved.assignedDriverId,
      driverName: resolved.driverName,
      assignedVehicleId: resolved.assignedVehicleId,
      vehicleReg: resolved.vehicleReg,
      dispatchedAt,
      dispatchGps,
    },
    occurredAt: dispatchedAt,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_DISPATCHED',
    tableName: 'delivery_notes',
    recordId: id,
    oldValues: { status: 'prepared' },
    newValues: {
      status: 'in_transit',
      dispatchedAt,
      driverName: resolved.driverName,
      vehicleReg: resolved.vehicleReg,
    },
  });

  return getDeliveryNote(tx, companyId, id);
}

export async function recordDeliveryAttempt(
  tx: Transaction,
  companyId: number,
  id: number,
  input: {
    reason: string;
    notes?: string | null;
    outcome?: 'failed' | 'rescheduled';
    attemptedAt?: string | null;
    gps?: GpsReadingInput | null;
    clientOpId?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryNote> {
  if (input.clientOpId) {
    const existing = await tx.query<{ id: number }>(
      `SELECT id FROM delivery_attempts WHERE company_id = $1 AND client_op_id = $2 LIMIT 1`,
      [companyId, input.clientOpId]
    );
    if (existing.rows.length > 0) {
      return getDeliveryNote(tx, companyId, id);
    }
  }

  const check = await tx.query<any>(
    `SELECT id, status, assigned_driver_id, driver_name FROM delivery_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];
  if (current.status !== 'in_transit') {
    throw new AccountingError(
      422,
      `Cannot record delivery attempt: delivery note is '${current.status}', expected 'in_transit'`,
      'INVALID_STATUS'
    );
  }

  const reason = String(input.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'Delivery attempt reason is required (min 3 characters)', 'ATTEMPT_REASON_REQUIRED');
  }
  const outcome = input.outcome === 'rescheduled' ? 'rescheduled' : 'failed';
  const attemptedAt = normalizeTimestamp(input.attemptedAt, new Date().toISOString());
  const attemptGps = parseOptionalGps(input.gps);

  const maxRes = await tx.query<{ next_num: number }>(
    `SELECT COALESCE(MAX(attempt_number), 0)::int + 1 AS next_num
       FROM delivery_attempts
      WHERE company_id = $1 AND delivery_note_id = $2`,
    [companyId, id]
  );
  const attemptNumber = Number(maxRes.rows[0]?.next_num ?? 1);

  await tx.query(
    `INSERT INTO delivery_attempts (
       company_id, delivery_note_id, attempt_number, attempted_at, outcome, reason, notes,
       driver_id, driver_name, gps_latitude, gps_longitude, gps_accuracy_meters,
       recorded_by, recorded_by_username, client_op_id
     ) VALUES ($1,$2,$3,$4::timestamptz,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      companyId,
      id,
      attemptNumber,
      attemptedAt,
      outcome,
      reason,
      input.notes?.trim() || null,
      current.assigned_driver_id ?? null,
      current.driver_name ?? null,
      attemptGps?.latitude ?? null,
      attemptGps?.longitude ?? null,
      attemptGps?.accuracyMeters ?? null,
      actor?.userId ?? null,
      actor?.username ?? null,
      input.clientOpId ?? null,
    ]
  );

  if (attemptGps) {
    await tx.query(
      `INSERT INTO delivery_gps_logs (
         company_id, delivery_note_id, event_type, latitude, longitude, accuracy_meters,
         captured_at, driver_id, recorded_by, client_op_id
       ) VALUES ($1, $2, 'attempt', $3, $4, $5, $6::timestamptz, $7, $8, $9)
       ON CONFLICT (company_id, client_op_id) WHERE client_op_id IS NOT NULL DO NOTHING`,
      [
        companyId,
        id,
        attemptGps.latitude,
        attemptGps.longitude,
        attemptGps.accuracyMeters,
        attemptGps.capturedAt,
        current.assigned_driver_id ?? null,
        actor?.userId ?? null,
        input.clientOpId ? `${input.clientOpId}:attempt_gps` : null,
      ]
    );
  }

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: 'in_transit',
    toStatus: 'in_transit',
    eventType: 'attempt_failed',
    actor,
    reason: `Attempt #${attemptNumber} (${outcome}): ${reason}`,
    metadata: { attemptNumber, outcome, reason, notes: input.notes ?? null, gps: attemptGps },
    occurredAt: attemptedAt,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_ATTEMPT_RECORDED',
    tableName: 'delivery_notes',
    recordId: id,
    newValues: { attemptNumber, outcome, reason, attemptedAt, gps: attemptGps },
  });

  return getDeliveryNote(tx, companyId, id);
}

export async function recordTransitGps(
  tx: Transaction,
  companyId: number,
  id: number,
  input: {
    gps: GpsReadingInput;
    deviceInfo?: string | null;
    clientOpId?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryNote> {
  const check = await tx.query<any>(
    `SELECT id, status, assigned_driver_id FROM delivery_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];
  if (current.status !== 'in_transit') {
    throw new AccountingError(
      422,
      `Transit GPS updates require 'in_transit' status (current: '${current.status}')`,
      'INVALID_STATUS'
    );
  }

  const gps = validateGpsCoords(input.gps);
  await tx.query(
    `INSERT INTO delivery_gps_logs (
       company_id, delivery_note_id, event_type, latitude, longitude, accuracy_meters,
       captured_at, driver_id, device_info, recorded_by, client_op_id
     ) VALUES ($1, $2, 'transit', $3, $4, $5, $6::timestamptz, $7, $8, $9, $10)
     ON CONFLICT (company_id, client_op_id) WHERE client_op_id IS NOT NULL DO NOTHING`,
    [
      companyId,
      id,
      gps.latitude,
      gps.longitude,
      gps.accuracyMeters,
      gps.capturedAt,
      current.assigned_driver_id ?? null,
      input.deviceInfo?.slice(0, 240) || null,
      actor?.userId ?? null,
      input.clientOpId ?? null,
    ]
  );

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: 'in_transit',
    toStatus: 'in_transit',
    eventType: 'transit_gps',
    actor,
    reason: `Transit location recorded (${gps.latitude.toFixed(5)}, ${gps.longitude.toFixed(5)} ±${Math.round(gps.accuracyMeters)}m)`,
    metadata: gps,
    occurredAt: gps.capturedAt,
  });

  return getDeliveryNote(tx, companyId, id);
}

async function applySalesOrderFulfillmentForDelivery(
  tx: Transaction,
  companyId: number,
  deliveryNoteId: number,
  alreadyInvoiced: boolean,
  actor?: { userId?: number | null; username?: string | null }
) {
  const linesRes = await tx.query<any>(
    `SELECT * FROM delivery_note_lines WHERE company_id = $1 AND delivery_note_id = $2 ORDER BY id ASC FOR UPDATE`,
    [companyId, deliveryNoteId]
  );
  const touchedSoIds = new Set<number>();
  for (const line of linesRes.rows) {
    const solId = line.sales_order_line_id == null ? null : Number(line.sales_order_line_id);
    if (solId == null) continue;
    const qty6 = parseDecimal6(line.quantity_dispatched);
    if (qty6 <= 0n) continue;

    const solRes = await tx.query<any>(
      `SELECT sol.*, so.status AS so_status
         FROM sales_order_lines sol
         JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
        WHERE sol.company_id = $1 AND sol.id = $2
        FOR UPDATE`,
      [companyId, solId]
    );
    if (solRes.rows.length === 0) throw new AccountingError(404, `Sales order line ${solId} not found`, 'SO_LINE_NOT_FOUND');
    const sol = solRes.rows[0];
    touchedSoIds.add(Number(sol.sales_order_id));

    const orderedRaw6 = parseDecimal6(sol.quantity) - parseDecimal6(sol.qty_cancelled ?? 0);
    const ordered6 = orderedRaw6 > 0n ? orderedRaw6 : 0n;
    const delivered6 = parseDecimal6(sol.qty_delivered);
    const remainingToRecord6 = ordered6 > delivered6 ? ordered6 - delivered6 : 0n;
    if (remainingToRecord6 <= 0n) {
      // Already fulfilled (e.g. SO completed/invoiced prior to physical POD capture)
      continue;
    }
    if (qty6 > remainingToRecord6) {
      throw new AccountingError(
        409,
        `Over-delivery on sales order line ${solId}: delivered ${formatDecimal6(delivered6)}+${formatDecimal6(qty6)} > ordered ${formatDecimal6(ordered6)}`,
        'OVER_DELIVERY'
      );
    }

    // Stock consumption on delivery confirmation. When alreadyInvoiced=true, the invoice step
    // already deducted on_hand + stock_balances once; release any remaining reservation cleanly
    // without double-deducting on_hand.
    if (sol.fulfillment_type === 'stock' && sol.item_id != null) {
      let remainingToConsume6 = qty6;
      const resRes = await tx.query<any>(
        `SELECT * FROM stock_reservations
          WHERE company_id = $1 AND sales_order_line_id = $2 AND status IN ('active','partially_consumed')
          ORDER BY id ASC FOR UPDATE`,
        [companyId, solId]
      );
      for (const r of resRes.rows) {
        if (remainingToConsume6 <= 0n) break;
        const reserved6 = parseDecimal6(r.quantity_reserved);
        const released6 = parseDecimal6(r.quantity_released);
        const consumed6 = parseDecimal6(r.quantity_consumed);
        const availableToConsume6 = reserved6 - released6 - consumed6;
        if (availableToConsume6 <= 0n) continue;
        const take6 = availableToConsume6 < remainingToConsume6 ? availableToConsume6 : remainingToConsume6;

        const itemRes = await tx.query<any>(
          `SELECT id, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty
             FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
          [companyId, Number(r.item_id)]
        );
        if (itemRes.rows.length === 0) throw new AccountingError(404, `Inventory item ${r.item_id} not found`, 'ITEM_NOT_FOUND');
        const item = itemRes.rows[0];
        const itemOnHand6 = parseDecimal6(item.on_hand);
        const itemReserved6 = parseDecimal6(item.reserved_qty);
        const nextOnHand6 = alreadyInvoiced ? itemOnHand6 : itemOnHand6 - take6;
        const nextReserved6 = itemReserved6 > take6 ? itemReserved6 - take6 : 0n;
        if (!alreadyInvoiced && nextOnHand6 < 0n) {
          throw new AccountingError(409, 'Delivery would make stock negative', 'NEGATIVE_STOCK');
        }
        await tx.query(
          `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6), reserved_qty = $4::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
          [companyId, Number(r.item_id), formatDecimal6(nextOnHand6), formatDecimal6(nextReserved6)]
        );
        if (r.variant_id != null) {
          const vRes = await tx.query<any>(
            `SELECT id, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty
               FROM item_variants WHERE company_id = $1 AND id = $2 AND item_id = $3 FOR UPDATE`,
            [companyId, Number(r.variant_id), Number(r.item_id)]
          );
          if (vRes.rows.length > 0) {
            const v = vRes.rows[0];
            const vOnHand6 = parseDecimal6(v.on_hand);
            const vReserved6 = parseDecimal6(v.reserved_qty);
            const vNextOnHand6 = alreadyInvoiced ? vOnHand6 : vOnHand6 - take6;
            const vNextReserved6 = vReserved6 > take6 ? vReserved6 - take6 : 0n;
            if (!alreadyInvoiced && vNextOnHand6 < 0n) {
              throw new AccountingError(409, 'Delivery would make variant stock negative', 'NEGATIVE_STOCK');
            }
            await tx.query(
              `UPDATE item_variants SET on_hand = $4::NUMERIC(19,6), reserved_qty = $5::NUMERIC(19,6) WHERE company_id = $1 AND item_id = $2 AND id = $3`,
              [companyId, Number(r.item_id), Number(r.variant_id), formatDecimal6(vNextOnHand6), formatDecimal6(vNextReserved6)]
            );
          }
        }

        const newConsumed6 = consumed6 + take6;
        const newStatus = newConsumed6 + released6 >= reserved6 ? 'consumed' : 'partially_consumed';
        await tx.query(
          `UPDATE stock_reservations
              SET quantity_consumed = $3::NUMERIC(19,6), status = $4, consumed_at = NOW(), updated_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(r.id), formatDecimal6(newConsumed6), newStatus]
        );
        remainingToConsume6 -= take6;
      }
      if (!alreadyInvoiced && remainingToConsume6 > 0n) {
        const itemRes = await tx.query<any>(
          `SELECT id, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`,
          [companyId, Number(sol.item_id)]
        );
        if (itemRes.rows.length > 0) {
          const item = itemRes.rows[0];
          const nextOnHand6 = parseDecimal6(item.on_hand) - remainingToConsume6;
          if (nextOnHand6 < 0n) {
            throw new AccountingError(409, 'Insufficient stock to deliver unreserved quantity', 'INSUFFICIENT_STOCK');
          }
          await tx.query(
            `UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
            [companyId, Number(sol.item_id), formatDecimal6(nextOnHand6)]
          );
        }
      }
    }

    const newDelivered6 = delivered6 + qty6;
    const newStatus = newDelivered6 >= ordered6 ? 'delivered' : 'partially_delivered';
    await tx.query(
      `UPDATE sales_order_lines
          SET qty_delivered = $3::NUMERIC(19,6),
              qty_reserved = CASE WHEN $4 = 'delivered' THEN 0 ELSE GREATEST(0, COALESCE(qty_reserved, 0) - $5::NUMERIC(19,6)) END,
              qty_in_production = CASE WHEN $4 = 'delivered' THEN 0 ELSE COALESCE(qty_in_production, 0) END,
              status = $4,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, solId, formatDecimal6(newDelivered6), newStatus, formatDecimal6(qty6)]
    );

    if (line.work_order_id != null) {
      const woId = Number(line.work_order_id);
      const woRes = await tx.query<any>(
        `SELECT quantity_ordered::text, quantity_delivered::text FROM work_orders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, woId]
      );
      if (woRes.rows.length > 0) {
        const wo = woRes.rows[0];
        const woDelivered6 = parseDecimal6(wo.quantity_delivered) + qty6;
        const woOrdered6 = parseDecimal6(wo.quantity_ordered);
        if (woDelivered6 <= woOrdered6) {
          const woStatus = woDelivered6 >= woOrdered6 ? 'delivered' : 'partially_delivered';
          await tx.query(
            `UPDATE work_orders
                SET quantity_delivered = $3::NUMERIC(19,6),
                    quantity_completed = CASE WHEN $4 = 'delivered' THEN quantity_ordered ELSE GREATEST(COALESCE(quantity_completed, 0), $3::NUMERIC(19,6)) END,
                    status = $4,
                    updated_at = NOW()
              WHERE company_id = $1 AND id = $2`,
            [companyId, woId, formatDecimal6(woDelivered6), woStatus]
          );
        }
      }
    }
  }

  for (const soId of touchedSoIds) {
    const agg = await tx.query<any>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered,
              COUNT(*) FILTER (WHERE status IN ('partially_delivered','delivered'))::int AS any_delivered
         FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2`,
      [companyId, soId]
    );
    const a = agg.rows[0];
    const nextStatus = a.delivered === a.total && a.total > 0 ? 'fulfilled' : a.any_delivered > 0 ? 'partially_fulfilled' : null;
    if (nextStatus) {
      await tx.query(
        `UPDATE sales_orders SET status = $3, updated_at = NOW() WHERE company_id = $1 AND id = $2 AND status NOT IN ('cancelled','closed')`,
        [companyId, soId, nextStatus]
      );
    }
  }

  if (touchedSoIds.size > 0) {
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor?.userId,
      actorUsername: actor?.username,
      action: 'DELIVERY_FULFILLMENT_APPLIED',
      tableName: 'delivery_notes',
      recordId: deliveryNoteId,
      newValues: { salesOrderIds: Array.from(touchedSoIds) },
    });
  }
}

export async function markDelivered(
  tx: Transaction,
  companyId: number,
  id: number,
  input: {
    recipientName?: string;
    signatureDataUrl?: string;
    photoDataUrl?: string | null;
    remarks?: string | null;
    notes?: string | null;
    deliveredAt?: string | null;
    gps?: GpsReadingInput | null;
    gpsException?: boolean;
    exceptionReason?: string | null;
    deviceInfo?: string | null;
    clientOpId?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryNote> {
  // Idempotent replay check when clientOpId matches already-committed POD
  if (input.clientOpId) {
    const existingOp = await tx.query<{ delivery_note_id: number }>(
      `SELECT delivery_note_id FROM delivery_proofs WHERE company_id = $1 AND client_op_id = $2 LIMIT 1`,
      [companyId, input.clientOpId]
    );
    if (existingOp.rows.length > 0) {
      return getDeliveryNote(tx, companyId, Number(existingOp.rows[0].delivery_note_id));
    }
  }

  const check = await tx.query<any>(
    `SELECT * FROM delivery_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];

  if (current.status === 'delivered') {
    throw new AccountingError(
      409,
      `Delivery note ${current.delivery_number} already has a confirmed Proof of Delivery and is locked`,
      'DUPLICATE_POD_CONFIRMATION'
    );
  }
  if (current.status !== 'in_transit') {
    throw new AccountingError(
      422,
      `Cannot confirm delivery: delivery note is '${current.status}', expected 'in_transit'`,
      'INVALID_STATUS'
    );
  }

  const existingProof = await tx.query<{ id: number }>(
    `SELECT id FROM delivery_proofs WHERE company_id = $1 AND delivery_note_id = $2 LIMIT 1`,
    [companyId, id]
  );
  if (existingProof.rows.length > 0) {
    throw new AccountingError(409, 'Proof of Delivery already exists for this delivery note', 'DUPLICATE_POD_CONFIRMATION');
  }

  const recipientName = String(input.recipientName || '').trim();
  if (recipientName.length < 2) {
    throw new AccountingError(400, "Recipient's full name is required", 'POD_RECIPIENT_REQUIRED');
  }

  const signatureDataUrl = validateSignatureDataUrl(input.signatureDataUrl);
  const photoDataUrl = validatePhotoDataUrl(input.photoDataUrl);
  const remarks = (input.remarks ?? input.notes)?.trim() || null;
  const deliveredAt = normalizeTimestamp(input.deliveredAt, new Date().toISOString());

  let confirmationMode: 'standard' | 'gps_exception' = 'standard';
  let gpsValidated: ReturnType<typeof validateGpsCoords> | null = null;
  let exceptionReason: string | null = null;
  let exceptionAuthorizedBy: number | null = null;

  if (input.gpsException) {
    if (actor?.role && !hasPermission(actor.role, 'delivery:override_gps')) {
      throw new AccountingError(
        403,
        'Your role is not authorised to confirm delivery without live GPS coordinates',
        'GPS_EXCEPTION_UNAUTHORIZED'
      );
    }
    const excReason = String(input.exceptionReason || '').trim();
    if (excReason.length < 5) {
      throw new AccountingError(
        400,
        'Mandatory explanation (min 5 characters) is required for a GPS exception override',
        'GPS_EXCEPTION_REASON_REQUIRED'
      );
    }
    confirmationMode = 'gps_exception';
    exceptionReason = excReason;
    exceptionAuthorizedBy = actor?.userId ?? null;
  } else {
    gpsValidated = validateGpsCoords(input.gps);
  }

  // Pull most recent dispatch GPS (distinct from delivery confirmation GPS) if recorded
  const dispatchGpsRes = await tx.query<any>(
    `SELECT latitude, longitude, accuracy_meters
       FROM delivery_gps_logs
      WHERE company_id = $1 AND delivery_note_id = $2 AND event_type = 'dispatch'
      ORDER BY captured_at DESC, id DESC
      LIMIT 1`,
    [companyId, id]
  );
  const dispatchGpsRow = dispatchGpsRes.rows[0] ?? null;

  await applySalesOrderFulfillmentForDelivery(tx, companyId, id, current.invoice_id != null, actor);

  await tx.query(
    `INSERT INTO delivery_proofs (
       company_id, delivery_note_id, recipient_name, signature_data_url, photo_data_url, remarks,
       gps_latitude, gps_longitude, gps_accuracy_meters, gps_captured_at,
       dispatch_gps_latitude, dispatch_gps_longitude, dispatch_gps_accuracy_meters,
       device_info, delivered_at, driver_id, driver_name, vehicle_reg,
       confirmed_by_user_id, confirmed_by_username,
       confirmation_mode, exception_reason, exception_authorized_by, client_op_id
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,
       $11,$12,$13,$14,$15::timestamptz,$16,$17,$18,$19,$20,$21,$22,$23,$24
     )`,
    [
      companyId,
      id,
      recipientName,
      signatureDataUrl,
      photoDataUrl,
      remarks,
      gpsValidated?.latitude ?? null,
      gpsValidated?.longitude ?? null,
      gpsValidated?.accuracyMeters ?? null,
      gpsValidated?.capturedAt ?? null,
      dispatchGpsRow?.latitude ?? null,
      dispatchGpsRow?.longitude ?? null,
      dispatchGpsRow?.accuracy_meters ?? null,
      input.deviceInfo?.slice(0, 240) || null,
      deliveredAt,
      current.assigned_driver_id ?? null,
      current.driver_name ?? null,
      current.vehicle_reg ?? null,
      actor?.userId ?? null,
      actor?.username ?? null,
      confirmationMode,
      exceptionReason,
      exceptionAuthorizedBy,
      input.clientOpId ?? null,
    ]
  );

  if (gpsValidated) {
    await tx.query(
      `INSERT INTO delivery_gps_logs (
         company_id, delivery_note_id, event_type, latitude, longitude, accuracy_meters,
         captured_at, driver_id, device_info, recorded_by, client_op_id
       ) VALUES ($1, $2, 'confirmation', $3, $4, $5, $6::timestamptz, $7, $8, $9, $10)
       ON CONFLICT (company_id, client_op_id) WHERE client_op_id IS NOT NULL DO NOTHING`,
      [
        companyId,
        id,
        gpsValidated.latitude,
        gpsValidated.longitude,
        gpsValidated.accuracyMeters,
        gpsValidated.capturedAt,
        current.assigned_driver_id ?? null,
        input.deviceInfo?.slice(0, 240) || null,
        actor?.userId ?? null,
        input.clientOpId ? `${input.clientOpId}:confirm_gps` : null,
      ]
    );
  }

  await tx.query(
    `UPDATE delivery_notes
        SET status = 'delivered',
            delivered_at = $3::timestamptz,
            recipient_name = $4,
            notes = COALESCE($5, notes),
            delivered_by = $6,
            sync_status = 'synced',
            last_client_op_id = COALESCE($7, last_client_op_id)
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      id,
      deliveredAt,
      recipientName,
      remarks,
      actor?.userId ?? null,
      input.clientOpId ?? null,
    ]
  );

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: 'in_transit',
    toStatus: 'delivered',
    eventType: 'delivered',
    actor,
    reason:
      confirmationMode === 'gps_exception'
        ? `Delivered to ${recipientName} (GPS exception: ${exceptionReason})`
        : `Delivered to ${recipientName}`,
    metadata: {
      recipientName,
      deliveredAt,
      confirmationMode,
      exceptionReason,
      gps: gpsValidated,
      hasPhoto: Boolean(photoDataUrl),
    },
    occurredAt: deliveredAt,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: confirmationMode === 'gps_exception' ? 'DELIVERY_POD_CONFIRMED_GPS_EXCEPTION' : 'DELIVERY_POD_CONFIRMED',
    tableName: 'delivery_notes',
    recordId: id,
    oldValues: { status: 'in_transit' },
    newValues: {
      status: 'delivered',
      recipientName,
      deliveredAt,
      confirmationMode,
      exceptionReason,
      gps: gpsValidated,
      clientOpId: input.clientOpId ?? null,
    },
  });

  return getDeliveryNote(tx, companyId, id);
}

export async function cancelDeliveryNote(
  tx: Transaction,
  companyId: number,
  id: number,
  input: { reason?: string | null; clientOpId?: string | null } = {},
  actor?: ActorContext
): Promise<DeliveryNote> {
  const check = await tx.query<any>(
    `SELECT status, delivery_number FROM delivery_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, id]
  );
  if (!check.rows.length) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');
  const current = check.rows[0];

  if (!['prepared', 'in_transit'].includes(current.status)) {
    throw new AccountingError(
      422,
      `Cannot cancel: delivery note is '${current.status}'`,
      'INVALID_STATUS'
    );
  }

  if (current.status === 'in_transit' && actor?.role && !hasPermission(actor.role, 'delivery:cancel_in_transit')) {
    throw new AccountingError(
      403,
      'Your role is not authorised to cancel an in-transit delivery',
      'IN_TRANSIT_CANCEL_UNAUTHORIZED'
    );
  }

  const reason = String(input.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(
      400,
      'Cancellation reason is required (min 3 characters)',
      'CANCELLATION_REASON_REQUIRED'
    );
  }

  // Revert printing_jobs.delivered_qty / status for any linked printing job lines
  const linkedJobsRes = await tx.query<{ printing_job_id: number; quantity_dispatched: string }>(
    `SELECT printing_job_id, quantity_dispatched::text
       FROM delivery_note_lines
      WHERE company_id = $1 AND delivery_note_id = $2 AND printing_job_id IS NOT NULL
      ORDER BY id ASC`,
    [companyId, id]
  );
  for (const lj of linkedJobsRes.rows) {
    const jobId = Number(lj.printing_job_id);
    const disp4 = parseDecimal4(lj.quantity_dispatched);
    const jRes = await tx.query<{
      id: number;
      job_number: string;
      status: string;
      ordered_qty: string;
      delivered_qty: string;
      invoiced_qty: string;
    }>(
      `SELECT id, job_number, status, ordered_qty::text, delivered_qty::text, invoiced_qty::text
         FROM printing_jobs
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, jobId]
    );
    if (jRes.rows.length === 0) continue;
    const job = jRes.rows[0];
    const prevDel4 = parseDecimal4(job.delivered_qty);
    const inv4 = parseDecimal4(job.invoiced_qty);
    const nextDel4 = prevDel4 > disp4 ? prevDel4 - disp4 : 0n;
    if (inv4 > nextDel4) {
      throw new AccountingError(
        409,
        `Cannot cancel delivery note ${current.delivery_number}: job ${job.job_number} already has invoiced quantity (${formatDecimal4(inv4)}) exceeding remaining delivered quantity (${formatDecimal4(nextDel4)})`,
        'JOB_ALREADY_INVOICED'
      );
    }
    const ord4 = parseDecimal4(job.ordered_qty);
    const nextJobStatus =
      job.status === 'cancelled'
        ? 'cancelled'
        : nextDel4 === 0n
          ? 'ready'
          : nextDel4 >= ord4
            ? 'delivered'
            : 'partial_delivery';
    await tx.query(
      `UPDATE printing_jobs
          SET delivered_qty = $3::NUMERIC(19,4),
              status = $4,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, jobId, formatDecimal4(nextDel4), nextJobStatus]
    );
  }

  await tx.query(
    `UPDATE delivery_notes
        SET status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancellation_reason = $4,
            last_client_op_id = COALESCE($5, last_client_op_id)
      WHERE company_id = $1 AND id = $2`,
    [companyId, id, actor?.userId ?? null, reason, input.clientOpId ?? null]
  );

  await insertStatusHistory(tx, {
    companyId,
    deliveryNoteId: id,
    fromStatus: current.status,
    toStatus: 'cancelled',
    eventType: 'cancelled',
    actor,
    reason,
    metadata: { priorStatus: current.status, revertedJobCount: linkedJobsRes.rows.length },
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_NOTE_CANCELLED',
    tableName: 'delivery_notes',
    recordId: id,
    oldValues: { status: current.status },
    newValues: { status: 'cancelled', cancellationReason: reason, revertedJobCount: linkedJobsRes.rows.length },
  });

  return getDeliveryNote(tx, companyId, id);
}

const VALID_DISPUTE_TYPES = ['short_delivery', 'damaged', 'wrong_item', 'rejected', 'late_delivery', 'other'] as const;
const VALID_DISPUTE_STATUSES = ['open', 'investigating', 'resolved', 'rejected'] as const;

export interface DeliveryDispute {
  id: number;
  companyId: number;
  deliveryNoteId: number;
  deliveryNumber?: string;
  deliveryStatus?: string;
  dispatchDate?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  branchId?: number | null;
  deliveryNoteLineId: number | null;
  disputeType: string;
  affectedQty: string;
  reason: string;
  evidenceNote: string | null;
  status: string;
  resolutionNote: string | null;
  reportedBy: number | null;
  reportedByName?: string | null;
  resolvedBy: number | null;
  resolvedByName?: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapDispute(r: any): DeliveryDispute {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    deliveryNoteId: Number(r.delivery_note_id),
    ...(r.delivery_number ? { deliveryNumber: String(r.delivery_number) } : {}),
    ...(r.delivery_status ? { deliveryStatus: String(r.delivery_status) } : {}),
    ...(r.dispatch_date !== undefined ? { dispatchDate: r.dispatch_date ? String(r.dispatch_date).slice(0, 10) : null } : {}),
    ...(r.customer_id !== undefined ? { customerId: r.customer_id != null ? Number(r.customer_id) : null } : {}),
    ...(r.customer_name !== undefined ? { customerName: r.customer_name ? String(r.customer_name) : null } : {}),
    ...(r.branch_id !== undefined ? { branchId: r.branch_id != null ? Number(r.branch_id) : null } : {}),
    deliveryNoteLineId: r.delivery_note_line_id != null ? Number(r.delivery_note_line_id) : null,
    disputeType: String(r.dispute_type),
    affectedQty: String(r.affected_qty),
    reason: String(r.reason),
    evidenceNote: r.evidence_note ? String(r.evidence_note) : null,
    status: String(r.status),
    resolutionNote: r.resolution_note ? String(r.resolution_note) : null,
    reportedBy: r.reported_by != null ? Number(r.reported_by) : null,
    ...(r.reported_by_name !== undefined ? { reportedByName: r.reported_by_name ? String(r.reported_by_name) : null } : {}),
    resolvedBy: r.resolved_by != null ? Number(r.resolved_by) : null,
    ...(r.resolved_by_name !== undefined ? { resolvedByName: r.resolved_by_name ? String(r.resolved_by_name) : null } : {}),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export async function createDeliveryDispute(
  tx: Transaction,
  companyId: number,
  deliveryNoteId: number,
  input: {
    deliveryNoteLineId?: number | null;
    disputeType: string;
    affectedQty?: string | number | null;
    reason: string;
    evidenceNote?: string | null;
  },
  actor?: ActorContext
): Promise<DeliveryDispute> {
  const dnRes = await tx.query<{
    id: number;
    delivery_number: string;
    status: string;
    customer_id: number | null;
    branch_id: number | null;
    dispatch_date: string | null;
  }>(
    `SELECT id, delivery_number, status, customer_id, branch_id, dispatch_date::text AS dispatch_date
       FROM delivery_notes
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, deliveryNoteId]
  );
  if (dnRes.rows.length === 0) throw new AccountingError(404, 'Delivery note not found', 'NOT_FOUND');

  const disputeType = String(input.disputeType || '').trim();
  if (!VALID_DISPUTE_TYPES.includes(disputeType as any)) {
    throw new AccountingError(
      400,
      `Invalid disputeType. Allowed: ${VALID_DISPUTE_TYPES.join(', ')}`,
      'INVALID_DISPUTE_TYPE'
    );
  }
  const reason = String(input.reason || '').trim();
  if (reason.length < 3) {
    throw new AccountingError(400, 'Dispute reason is required (min 3 characters)', 'DISPUTE_REASON_REQUIRED');
  }
  const evidenceNote = input.evidenceNote ? String(input.evidenceNote).trim() || null : null;
  const affectedQty6 = parseDecimal6(input.affectedQty ?? 0);
  if (affectedQty6 < 0n) {
    throw new AccountingError(400, 'affectedQty cannot be negative', 'INVALID_AFFECTED_QTY');
  }

  let lineId: number | null = null;
  if (input.deliveryNoteLineId != null) {
    lineId = Number(input.deliveryNoteLineId);
    const lRes = await tx.query<{ id: number; quantity_dispatched: string }>(
      `SELECT id, quantity_dispatched::text FROM delivery_note_lines
        WHERE company_id = $1 AND delivery_note_id = $2 AND id = $3`,
      [companyId, deliveryNoteId, lineId]
    );
    if (lRes.rows.length === 0) {
      throw new AccountingError(404, 'Delivery note line not found', 'DELIVERY_LINE_NOT_FOUND');
    }
    const dispatched6 = parseDecimal6(lRes.rows[0].quantity_dispatched);
    if (affectedQty6 > dispatched6) {
      throw new AccountingError(
        409,
        `Affected quantity (${formatDecimal6(affectedQty6)}) exceeds dispatched quantity (${formatDecimal6(dispatched6)})`,
        'DISPUTE_QTY_EXCEEDS_DISPATCHED'
      );
    }
  }

  const ins = await tx.query<any>(
    `INSERT INTO delivery_disputes (
       company_id, delivery_note_id, delivery_note_line_id, dispute_type, affected_qty, reason, evidence_note, status, reported_by
     ) VALUES ($1, $2, $3, $4, $5::NUMERIC(19,6), $6, $7, 'open', $8)
     RETURNING *`,
    [companyId, deliveryNoteId, lineId, disputeType, formatDecimal6(affectedQty6), reason, evidenceNote, actor?.userId ?? null]
  );

  const dn = dnRes.rows[0];
  const dispute = mapDispute({
    ...ins.rows[0],
    delivery_number: dn.delivery_number,
    delivery_status: dn.status,
    dispatch_date: dn.dispatch_date,
    customer_id: dn.customer_id,
    branch_id: dn.branch_id,
    reported_by_name: actor?.username ?? null,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_DISPUTE_CREATED',
    tableName: 'delivery_disputes',
    recordId: dispute.id,
    newValues: {
      deliveryNoteId,
      deliveryNumber: dn.delivery_number,
      deliveryNoteLineId: lineId,
      disputeType,
      affectedQty: dispute.affectedQty,
      reason,
      evidenceNote,
      status: 'open',
    },
  });

  return dispute;
}

export async function listDeliveryDisputes(
  tx: Transaction,
  companyId: number,
  filters: {
    status?: string;
    deliveryNoteId?: number;
    customerId?: number;
    branchId?: number;
    startDate?: string;
    endDate?: string;
  } = {}
): Promise<DeliveryDispute[]> {
  const params: any[] = [companyId];
  const clauses: string[] = ['d.company_id = $1'];
  if (filters.status && filters.status !== 'all') {
    params.push(filters.status);
    clauses.push(`d.status = $${params.length}`);
  }
  if (filters.deliveryNoteId && Number.isInteger(filters.deliveryNoteId) && filters.deliveryNoteId > 0) {
    params.push(Number(filters.deliveryNoteId));
    clauses.push(`d.delivery_note_id = $${params.length}`);
  }
  if (filters.customerId && Number.isInteger(filters.customerId) && filters.customerId > 0) {
    params.push(Number(filters.customerId));
    clauses.push(`dn.customer_id = $${params.length}`);
  }
  if (filters.branchId && Number.isInteger(filters.branchId) && filters.branchId > 0) {
    params.push(Number(filters.branchId));
    clauses.push(`dn.branch_id = $${params.length}`);
  }
  if (filters.startDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.startDate)) {
    params.push(filters.startDate);
    clauses.push(`d.created_at::DATE >= $${params.length}::DATE`);
  }
  if (filters.endDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.endDate)) {
    params.push(filters.endDate);
    clauses.push(`d.created_at::DATE <= $${params.length}::DATE`);
  }
  const res = await tx.query<any>(
    `SELECT d.*,
            dn.delivery_number,
            dn.status AS delivery_status,
            dn.dispatch_date::text AS dispatch_date,
            dn.customer_id,
            dn.branch_id,
            c.name AS customer_name,
            ru.display_name AS reported_by_name,
            rsu.display_name AS resolved_by_name
       FROM delivery_disputes d
       JOIN delivery_notes dn ON dn.company_id = d.company_id AND dn.id = d.delivery_note_id
       LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
       LEFT JOIN users ru ON ru.id = d.reported_by
       LEFT JOIN users rsu ON rsu.id = d.resolved_by
      WHERE ${clauses.join(' AND ')}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT 200`,
    params
  );
  return res.rows.map(mapDispute);
}

export async function listDeliveryDisputeHistory(
  tx: Transaction,
  companyId: number,
  disputeId: number
) {
  const exists = await tx.query<{ id: number }>(
    `SELECT id FROM delivery_disputes WHERE company_id = $1 AND id = $2`,
    [companyId, disputeId]
  );
  if (exists.rows.length === 0) {
    throw new AccountingError(404, 'Delivery dispute not found', 'DISPUTE_NOT_FOUND');
  }
  const res = await tx.query<any>(
    `SELECT id, action, actor_user_id, actor_username, old_values, new_values, occurred_at::text AS created_at
       FROM audit_log
      WHERE company_id = $1
        AND table_name = 'delivery_disputes'
        AND record_id = $2
      ORDER BY occurred_at DESC, id DESC`,
    [companyId, disputeId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    action: String(r.action),
    actorUserId: r.actor_user_id != null ? Number(r.actor_user_id) : null,
    actorUsername: r.actor_username ? String(r.actor_username) : null,
    oldValues: r.old_values ?? null,
    newValues: r.new_values ?? null,
    createdAt: String(r.created_at),
  }));
}

const ALLOWED_DISPUTE_TRANSITIONS: Record<string, string[]> = {
  open: ['investigating', 'resolved', 'rejected'],
  investigating: ['resolved', 'rejected'],
  resolved: [],
  rejected: [],
};

export async function resolveDeliveryDispute(
  tx: Transaction,
  companyId: number,
  disputeId: number,
  input: { status: string; resolutionNote?: string | null; evidenceNote?: string | null },
  actor?: ActorContext
): Promise<DeliveryDispute> {
  const status = String(input.status || '').trim();
  if (!VALID_DISPUTE_STATUSES.includes(status as any)) {
    throw new AccountingError(
      400,
      `Invalid dispute status. Allowed: ${VALID_DISPUTE_STATUSES.join(', ')}`,
      'INVALID_DISPUTE_STATUS'
    );
  }
  const curRes = await tx.query<any>(
    `SELECT * FROM delivery_disputes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, disputeId]
  );
  if (curRes.rows.length === 0) throw new AccountingError(404, 'Delivery dispute not found', 'DISPUTE_NOT_FOUND');
  const cur = curRes.rows[0];
  if (['resolved', 'rejected'].includes(cur.status)) {
    throw new AccountingError(409, `Delivery dispute is already '${cur.status}'`, 'DISPUTE_CLOSED');
  }
  const allowedNext = ALLOWED_DISPUTE_TRANSITIONS[String(cur.status)] || [];
  if (!allowedNext.includes(status)) {
    throw new AccountingError(
      409,
      `Invalid dispute status transition from '${cur.status}' to '${status}'`,
      'INVALID_DISPUTE_TRANSITION'
    );
  }
  const resolutionNote = String(input.resolutionNote || '').trim() || null;
  const evidenceNote = input.evidenceNote !== undefined ? (String(input.evidenceNote || '').trim() || null) : null;
  if (['resolved', 'rejected'].includes(status) && !resolutionNote) {
    throw new AccountingError(400, 'resolutionNote is required when closing a dispute', 'RESOLUTION_NOTE_REQUIRED');
  }

  const isTerminal = ['resolved', 'rejected'].includes(status);
  const upd = await tx.query<any>(
    `UPDATE delivery_disputes
        SET status = $3,
            resolution_note = COALESCE($4, resolution_note),
            evidence_note = COALESCE($7, evidence_note),
            resolved_by = CASE WHEN $5 THEN $6 ELSE resolved_by END,
            resolved_at = CASE WHEN $5 THEN NOW() ELSE resolved_at END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, disputeId, status, resolutionNote, isTerminal, actor?.userId ?? null, evidenceNote]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor?.userId,
    actorUsername: actor?.username,
    action: 'DELIVERY_DISPUTE_UPDATED',
    tableName: 'delivery_disputes',
    recordId: disputeId,
    oldValues: { status: cur.status, evidenceNote: cur.evidence_note ?? null },
    newValues: { status, resolutionNote, ...(evidenceNote !== null ? { evidenceNote } : {}) },
  });

  const detailRes = await tx.query<any>(
    `SELECT d.*,
            dn.delivery_number,
            dn.status AS delivery_status,
            dn.dispatch_date::text AS dispatch_date,
            dn.customer_id,
            dn.branch_id,
            c.name AS customer_name,
            ru.display_name AS reported_by_name,
            rsu.display_name AS resolved_by_name
       FROM delivery_disputes d
       JOIN delivery_notes dn ON dn.company_id = d.company_id AND dn.id = d.delivery_note_id
       LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
       LEFT JOIN users ru ON ru.id = d.reported_by
       LEFT JOIN users rsu ON rsu.id = d.resolved_by
      WHERE d.company_id = $1 AND d.id = $2`,
    [companyId, disputeId]
  );

  return mapDispute(detailRes.rows[0] || upd.rows[0]);
}