import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal2, parseDecimal4, toMoneyNumber } from '../../shared/decimal.ts';
import { createQuote } from './quoteService.ts';

export type AvailabilityLabel =
  | 'available'
  | 'made_to_order'
  | 'low_availability'
  | 'temporarily_unavailable';

const VALID_AVAILABILITY = new Set<string>([
  'available',
  'made_to_order',
  'low_availability',
  'temporarily_unavailable',
]);

export function sanitizePublicUrl(raw: unknown): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith('/')) return s.startsWith('//') ? null : s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

export interface PublicCatalogItemDTO {
  itemId: number;
  sku: string;
  itemType: 'printed_product' | 'stationery' | 'printing_service';
  category: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  publicPrice: number | null;
  publicPriceFormatted: string;
  currencyCode: string;
  availability: AvailabilityLabel;
}

/**
 * Public-safe catalogue listing.
 * Strictly excludes raw_material items and NEVER selects or returns unit cost,
 * purchase cost, FIFO lot costs, supplier identity, margins, internal notes, or
 * exact private stock quantities.
 */
export async function listPublicCatalogue(
  tx: Transaction,
  companyId: number,
  filters: { category?: string; itemType?: string; search?: string; limit?: number } = {}
): Promise<{ company: { id: number; name: string; currencyCode: string }; categories: string[]; items: PublicCatalogItemDTO[] }> {
  const compRes = await tx.query<{ id: number; name: string; base_currency: string | null }>(
    `SELECT id, name, base_currency FROM companies WHERE id = $1 AND is_active = TRUE LIMIT 1`,
    [companyId]
  );
  if (compRes.rows.length === 0) {
    throw new AccountingError(404, 'Storefront not found', 'COMPANY_NOT_FOUND');
  }
  const comp = compRes.rows[0];
  const currencyCode = comp.base_currency || 'MWK';

  const conds = [
    'i.company_id = $1',
    'i.is_active = TRUE',
    `i.item_type IN ('printed_product', 'stationery', 'printing_service')`,
    'COALESCE(pc.is_published, TRUE) = TRUE',
  ];
  const params: unknown[] = [companyId];

  // If the company has explicitly published items in public_catalog_items, only show those;
  // otherwise gracefully expose active non-raw-material items with default public-safe fields.
  const publishedCntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM public_catalog_items WHERE company_id = $1 AND is_published = TRUE`,
    [companyId]
  );
  const hasCuratedCatalogue = Number(publishedCntRes.rows[0]?.cnt || 0) > 0;
  if (hasCuratedCatalogue) {
    conds.push('pc.is_published = TRUE');
  }

  if (filters.category && filters.category.trim()) {
    params.push(filters.category.trim());
    conds.push(`LOWER(COALESCE(NULLIF(pc.public_category, ''),
      CASE i.item_type
        WHEN 'stationery' THEN 'Stationery'
        WHEN 'printed_product' THEN 'Printed Products'
        ELSE 'Printing Services'
      END)) = LOWER($${params.length})`);
  }
  if (
    filters.itemType &&
    ['printed_product', 'stationery', 'printing_service'].includes(filters.itemType)
  ) {
    params.push(filters.itemType);
    conds.push(`i.item_type = $${params.length}`);
  }
  if (filters.search && filters.search.trim()) {
    params.push(`%${filters.search.trim().slice(0, 80)}%`);
    conds.push(
      `(COALESCE(pc.public_title, i.name) ILIKE $${params.length} OR COALESCE(pc.public_description, i.description, '') ILIKE $${params.length} OR i.sku ILIKE $${params.length})`
    );
  }
  const safeLimit = Math.min(100, Math.max(1, Number(filters.limit || 60)));
  params.push(safeLimit);

  const res = await tx.query<{
    item_id: number;
    sku: string;
    item_type: 'printed_product' | 'stationery' | 'printing_service';
    category: string;
    title: string;
    description: string | null;
    image_url: string | null;
    public_price: string | null;
    availability_label: string;
  }>(
    `SELECT i.id AS item_id,
            i.sku,
            i.item_type,
            COALESCE(NULLIF(pc.public_category, ''),
                     CASE i.item_type
                       WHEN 'stationery' THEN 'Stationery'
                       WHEN 'printed_product' THEN 'Printed Products'
                       ELSE 'Printing Services'
                     END) AS category,
            COALESCE(NULLIF(pc.public_title, ''), i.name) AS title,
            COALESCE(NULLIF(pc.public_description, ''), NULLIF(i.description, '')) AS description,
            pc.public_image_url AS image_url,
            COALESCE(pc.public_price_override, i.sales_price)::text AS public_price,
            COALESCE(pc.availability_label,
                     CASE WHEN i.item_type = 'stationery' AND i.on_hand <= 0 THEN 'temporarily_unavailable'
                          WHEN i.item_type = 'printed_product' THEN 'made_to_order'
                          ELSE 'available'
                     END) AS availability_label
       FROM inventory_items i
       LEFT JOIN public_catalog_items pc
         ON pc.company_id = i.company_id AND pc.item_id = i.id
      WHERE ${conds.join(' AND ')}
      ORDER BY COALESCE(pc.sort_order, 100) ASC, title ASC
      LIMIT $${params.length}`,
    params
  );

  const items: PublicCatalogItemDTO[] = res.rows.map(r => {
    const price4 = r.public_price != null ? parseDecimal4(r.public_price) : 0n;
    const priceNum = price4 > 0n ? toMoneyNumber(price4) : null;
    const avail: AvailabilityLabel = VALID_AVAILABILITY.has(r.availability_label)
      ? (r.availability_label as AvailabilityLabel)
      : 'available';
    return {
      itemId: Number(r.item_id),
      sku: r.sku,
      itemType: r.item_type,
      category: r.category,
      title: r.title,
      description: r.description ?? null,
      imageUrl: sanitizePublicUrl(r.image_url),
      publicPrice: priceNum,
      publicPriceFormatted: price4 > 0n ? formatDecimal2(price4) : 'Request quote',
      currencyCode,
      availability: avail,
    };
  });

  const categories = Array.from(new Set(items.map(i => i.category))).sort();
  return {
    company: { id: Number(comp.id), name: comp.name, currencyCode },
    categories,
    items,
  };
}

export async function listCatalogItemsForAdmin(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT i.id AS item_id, i.sku, i.name, i.item_type, i.is_active,
            i.sales_price::text AS base_sales_price,
            pc.is_published, pc.public_category, pc.public_title, pc.public_description,
            pc.public_image_url, pc.public_price_override::text AS public_price_override,
            pc.availability_label, pc.sort_order, pc.updated_at::text AS updated_at
       FROM inventory_items i
       LEFT JOIN public_catalog_items pc
         ON pc.company_id = i.company_id AND pc.item_id = i.id
      WHERE i.company_id = $1
        AND i.item_type IN ('printed_product', 'stationery', 'printing_service')
      ORDER BY COALESCE(pc.is_published, FALSE) DESC, i.name ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    itemId: Number(r.item_id),
    sku: r.sku,
    name: r.name,
    itemType: r.item_type,
    isActive: Boolean(r.is_active),
    baseSalesPrice: r.base_sales_price != null ? toMoneyNumber(parseDecimal4(r.base_sales_price)) : 0,
    isPublished: Boolean(r.is_published),
    publicCategory: r.public_category || 'General',
    publicTitle: r.public_title || r.name,
    publicDescription: r.public_description ?? null,
    publicImageUrl: sanitizePublicUrl(r.public_image_url),
    publicPriceOverride:
      r.public_price_override != null ? toMoneyNumber(parseDecimal4(r.public_price_override)) : null,
    availabilityLabel: r.availability_label || 'available',
    sortOrder: Number(r.sort_order || 0),
    updatedAt: r.updated_at ?? null,
  }));
}

export async function upsertPublicCatalogItem(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  itemId: number,
  input: {
    isPublished?: boolean;
    publicCategory?: string;
    publicTitle?: string | null;
    publicDescription?: string | null;
    publicImageUrl?: string | null;
    publicPriceOverride?: number | string | null;
    availabilityLabel?: string;
    sortOrder?: number;
  }
) {
  const itemRes = await tx.query<{ id: number; name: string; item_type: string }>(
    `SELECT id, name, item_type FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, itemId]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, 'Inventory item not found', 'ITEM_NOT_FOUND');
  }
  if (itemRes.rows[0].item_type === 'raw_material') {
    throw new AccountingError(
      400,
      'Raw materials are for internal production only and cannot be published to the public catalogue.',
      'RAW_MATERIAL_NOT_PUBLISHABLE'
    );
  }

  const avail = input.availabilityLabel ? String(input.availabilityLabel).trim() : 'available';
  if (!VALID_AVAILABILITY.has(avail)) {
    throw new AccountingError(400, `Invalid availabilityLabel '${avail}'`, 'INVALID_AVAILABILITY');
  }

  let priceOverride: string | null = null;
  if (input.publicPriceOverride !== undefined && input.publicPriceOverride !== null && String(input.publicPriceOverride).trim() !== '') {
    const p4 = parseDecimal4(input.publicPriceOverride);
    if (p4 < 0n) {
      throw new AccountingError(400, 'Public price override cannot be negative', 'INVALID_PRICE');
    }
    priceOverride = (Number(p4) / 10000).toFixed(4);
  }

  const safeImageUrl = sanitizePublicUrl(input.publicImageUrl);
  const category = String(input.publicCategory || 'General').trim().slice(0, 80) || 'General';
  const title = input.publicTitle ? String(input.publicTitle).trim().slice(0, 160) : null;
  const description = input.publicDescription ? String(input.publicDescription).trim().slice(0, 2000) : null;
  const sortOrder = Number.isFinite(Number(input.sortOrder)) ? Math.trunc(Number(input.sortOrder)) : 0;

  const res = await tx.query<any>(
    `INSERT INTO public_catalog_items (
       company_id, item_id, is_published, public_category, public_title,
       public_description, public_image_url, public_price_override,
       availability_label, sort_order, updated_by_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::NUMERIC(19,4),$9,$10,$11)
     ON CONFLICT (company_id, item_id) DO UPDATE SET
       is_published = EXCLUDED.is_published,
       public_category = EXCLUDED.public_category,
       public_title = EXCLUDED.public_title,
       public_description = EXCLUDED.public_description,
       public_image_url = EXCLUDED.public_image_url,
       public_price_override = EXCLUDED.public_price_override,
       availability_label = EXCLUDED.availability_label,
       sort_order = EXCLUDED.sort_order,
       updated_by_user_id = EXCLUDED.updated_by_user_id,
       updated_at = NOW()
     RETURNING *`,
    [
      companyId,
      itemId,
      Boolean(input.isPublished),
      category,
      title,
      description,
      safeImageUrl,
      priceOverride,
      avail,
      sortOrder,
      actor.userId ?? null,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PUBLIC_CATALOG_ITEM_UPDATED',
    tableName: 'public_catalog_items',
    recordId: Number(res.rows[0].id),
    newValues: { itemId, isPublished: Boolean(input.isPublished), category, availabilityLabel: avail },
  });

  return res.rows[0];
}

export async function submitPublicEnquiry(
  tx: Transaction,
  companyId: number,
  input: {
    enquiryType?: 'enquiry' | 'quote_request' | 'order_request';
    sourceChannel?: 'public_catalogue' | 'customer_portal' | 'whatsapp' | 'walk_in';
    customerId?: number | null;
    contactName: string;
    organizationName?: string | null;
    contactEmail?: string | null;
    contactPhone?: string | null;
    preferredChannel?: 'whatsapp' | 'email' | 'phone';
    message?: string | null;
    requestedItems?: Array<{ itemId?: number | null; description?: string; quantity?: number }>;
    idempotencyKey?: string | null;
  }
) {
  const contactName = String(input.contactName || '').trim().slice(0, 160);
  if (!contactName) {
    throw new AccountingError(400, 'Contact name is required', 'CONTACT_NAME_REQUIRED');
  }
  const contactEmail = input.contactEmail ? String(input.contactEmail).trim().slice(0, 200) : null;
  const contactPhone = input.contactPhone ? String(input.contactPhone).trim().slice(0, 60) : null;
  if (!contactEmail && !contactPhone) {
    throw new AccountingError(400, 'Provide at least a phone number or email address', 'CONTACT_REQUIRED');
  }
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    throw new AccountingError(400, 'Please enter a valid email address', 'INVALID_EMAIL');
  }

  const idemKey = input.idempotencyKey ? String(input.idempotencyKey).trim().slice(0, 120) : null;
  if (idemKey) {
    const existing = await tx.query<any>(
      `SELECT id, enquiry_number, enquiry_type, status, created_at::text AS created_at
         FROM public_enquiries
        WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, idemKey]
    );
    if (existing.rows.length > 0) {
      return { enquiry: existing.rows[0], idempotentReplay: true };
    }
  }

  // Validate requested items server-side (ignore any client-supplied price!)
  const sanitizedItems: Array<{ itemId: number | null; description: string; quantity: number; referencePrice: number | null }> = [];
  if (Array.isArray(input.requestedItems)) {
    for (const rawItem of input.requestedItems.slice(0, 25)) {
      const qty = Math.max(1, Math.min(100_000, Number(rawItem.quantity || 1)));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      if (rawItem.itemId != null && Number.isInteger(Number(rawItem.itemId)) && Number(rawItem.itemId) > 0) {
        const itemId = Number(rawItem.itemId);
        const itemRes = await tx.query<{ name: string; item_type: string; sales_price: string }>(
          `SELECT i.name, i.item_type, COALESCE(pc.public_price_override, i.sales_price)::text AS sales_price
             FROM inventory_items i
             LEFT JOIN public_catalog_items pc ON pc.company_id = i.company_id AND pc.item_id = i.id
            WHERE i.company_id = $1 AND i.id = $2 AND i.is_active = TRUE
            LIMIT 1`,
          [companyId, itemId]
        );
        if (itemRes.rows.length === 0) {
          throw new AccountingError(400, `Requested item ${itemId} is unavailable`, 'ITEM_NOT_AVAILABLE');
        }
        if (itemRes.rows[0].item_type === 'raw_material') {
          throw new AccountingError(400, 'Raw materials cannot be ordered directly online', 'RAW_MATERIAL_NOT_SELLABLE');
        }
        const refPrice4 = parseDecimal4(itemRes.rows[0].sales_price || 0);
        sanitizedItems.push({
          itemId,
          description: itemRes.rows[0].name,
          quantity: Math.round(qty * 100) / 100,
          referencePrice: refPrice4 > 0n ? toMoneyNumber(refPrice4) : null,
        });
      } else {
        const desc = String(rawItem.description || '').trim().slice(0, 200);
        if (!desc) continue;
        sanitizedItems.push({ itemId: null, description: desc, quantity: Math.round(qty * 100) / 100, referencePrice: null });
      }
    }
  }

  const enquiryType =
    input.enquiryType && ['enquiry', 'quote_request', 'order_request'].includes(input.enquiryType)
      ? input.enquiryType
      : sanitizedItems.length > 0
      ? 'quote_request'
      : 'enquiry';
  const sourceChannel =
    input.sourceChannel && ['public_catalogue', 'customer_portal', 'whatsapp', 'walk_in'].includes(input.sourceChannel)
      ? input.sourceChannel
      : 'public_catalogue';
  const preferredChannel =
    input.preferredChannel && ['whatsapp', 'email', 'phone'].includes(input.preferredChannel)
      ? input.preferredChannel
      : 'whatsapp';

  const enquiryNumber = `ENQ-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const ins = await tx.query<any>(
    `INSERT INTO public_enquiries (
       company_id, enquiry_number, enquiry_type, source_channel, customer_id,
       contact_name, organization_name, contact_email, contact_phone, preferred_channel,
       message, requested_items_json, status, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'new',$13)
     RETURNING id, enquiry_number, enquiry_type, source_channel, status, created_at::text AS created_at`,
    [
      companyId,
      enquiryNumber,
      enquiryType,
      sourceChannel,
      input.customerId ? Number(input.customerId) : null,
      contactName,
      input.organizationName ? String(input.organizationName).trim().slice(0, 160) : null,
      contactEmail,
      contactPhone,
      preferredChannel,
      input.message ? String(input.message).trim().slice(0, 2000) : null,
      JSON.stringify(sanitizedItems),
      idemKey,
    ]
  );

  return { enquiry: ins.rows[0], idempotentReplay: false };
}

export async function listPublicEnquiries(
  tx: Transaction,
  companyId: number,
  options: { status?: string; limit?: number } = {}
) {
  const conds = ['e.company_id = $1'];
  const params: unknown[] = [companyId];
  if (options.status && ['new', 'reviewing', 'quoted', 'converted', 'closed', 'rejected'].includes(options.status)) {
    params.push(options.status);
    conds.push(`e.status = $${params.length}`);
  }
  const safeLimit = Math.min(200, Math.max(1, Number(options.limit || 50)));
  params.push(safeLimit);

  const res = await tx.query<any>(
    `SELECT e.*, u.username AS assigned_to_username, c.company_name AS customer_name
       FROM public_enquiries e
       LEFT JOIN users u ON u.id = e.assigned_to_user_id
       LEFT JOIN customers c ON c.company_id = e.company_id AND c.id = e.customer_id
      WHERE ${conds.join(' AND ')}
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT $${params.length}`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    enquiryNumber: r.enquiry_number,
    enquiryType: r.enquiry_type,
    sourceChannel: r.source_channel,
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    customerName: r.customer_name ?? null,
    contactName: r.contact_name,
    organizationName: r.organization_name ?? null,
    contactEmail: r.contact_email ?? null,
    contactPhone: r.contact_phone ?? null,
    preferredChannel: r.preferred_channel,
    message: r.message ?? null,
    requestedItems: Array.isArray(r.requested_items_json) ? r.requested_items_json : [],
    status: r.status,
    assignedToUserId: r.assigned_to_user_id != null ? Number(r.assigned_to_user_id) : null,
    assignedToUsername: r.assigned_to_username ?? null,
    convertedQuoteId: r.converted_quote_id != null ? Number(r.converted_quote_id) : null,
    internalNotes: r.internal_notes ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export async function updateEnquiryStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  enquiryId: number,
  patch: { status?: string; assignedToUserId?: number | null; internalNotes?: string | null; customerId?: number | null }
) {
  const curRes = await tx.query<any>(
    `SELECT * FROM public_enquiries WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, enquiryId]
  );
  if (curRes.rows.length === 0) throw new AccountingError(404, 'Enquiry not found', 'ENQUIRY_NOT_FOUND');
  const cur = curRes.rows[0];

  const valid = ['new', 'reviewing', 'quoted', 'converted', 'closed', 'rejected'];
  const nextStatus = patch.status ? String(patch.status).trim() : cur.status;
  if (!valid.includes(nextStatus)) {
    throw new AccountingError(400, `Invalid enquiry status '${nextStatus}'`, 'INVALID_STATUS');
  }
  const upd = await tx.query<any>(
    `UPDATE public_enquiries
        SET status = $3,
            assigned_to_user_id = $4,
            internal_notes = $5,
            customer_id = $6,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [
      companyId,
      enquiryId,
      nextStatus,
      patch.assignedToUserId !== undefined ? (patch.assignedToUserId ? Number(patch.assignedToUserId) : null) : cur.assigned_to_user_id,
      patch.internalNotes !== undefined ? (patch.internalNotes?.trim() || null) : cur.internal_notes,
      patch.customerId !== undefined ? (patch.customerId ? Number(patch.customerId) : null) : cur.customer_id,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ENQUIRY_UPDATED',
    tableName: 'public_enquiries',
    recordId: enquiryId,
    oldValues: { status: cur.status },
    newValues: { status: nextStatus },
  });
  return upd.rows[0];
}

export async function convertEnquiryToDraftQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  enquiryId: number,
  input: { customerId: number; title?: string; validUntil?: string | null }
) {
  const enqRes = await tx.query<any>(
    `SELECT * FROM public_enquiries WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, enquiryId]
  );
  if (enqRes.rows.length === 0) throw new AccountingError(404, 'Enquiry not found', 'ENQUIRY_NOT_FOUND');
  const enq = enqRes.rows[0];
  if (enq.converted_quote_id) {
    throw new AccountingError(409, 'Enquiry has already been converted to a quotation', 'ENQUIRY_ALREADY_CONVERTED');
  }
  const customerId = Number(input.customerId || enq.customer_id || 0);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'Select a valid customer before converting enquiry to a quote', 'CUSTOMER_REQUIRED');
  }
  const items = Array.isArray(enq.requested_items_json) ? enq.requested_items_json : [];
  const lines =
    items.length > 0
      ? items.map((it: any) => ({
          itemId: it.itemId ?? null,
          description: String(it.description || 'Requested item'),
          quantity: Number(it.quantity || 1),
          rate: it.itemId ? '' : '0',
        }))
      : [{ description: String(enq.message || `Request ${enq.enquiry_number}`).slice(0, 200), quantity: 1, rate: '0' }];

  const createdQuote = await createQuote(tx, companyId, actor, {
    customerId,
    title: input.title || `${enq.enquiry_number} — ${enq.organization_name || enq.contact_name}`,
    validUntil: input.validUntil || null,
    notes: enq.message || `Converted from ${enq.source_channel} enquiry ${enq.enquiry_number}`,
    lines,
  });

  await tx.query(
    `UPDATE public_enquiries
        SET status = 'quoted', customer_id = $3, converted_quote_id = $4, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, enquiryId, customerId, Number(createdQuote.quote.id)]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'ENQUIRY_CONVERTED_TO_QUOTE',
    tableName: 'public_enquiries',
    recordId: enquiryId,
    newValues: { quoteId: Number(createdQuote.quote.id), customerId },
  });

  return createdQuote;
}
