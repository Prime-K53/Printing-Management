import crypto from 'node:crypto';
import path from 'path';
import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  assertAttachmentBranchAccess,
  deleteAttachmentRecord,
  generateInvoiceFromWorkflow,
  getAttachmentForServing,
  getDocumentPreviewPayload,
  listAttachments,
  listCompanyDocuments,
  UnifiedDocumentKind,
} from '../services/documentsService.ts';
import { writeAuditLog } from '../audit.ts';
import { deleteCompanyFile, loadCompanyFileBuffer } from '../services/fileVault.ts';
import { renderContractToRenderModel } from '../services/contractRenderService.ts';
import * as documentQrService from '../services/documentQrService.ts';
import { resolveDocumentRegistryEntry } from '../../shared/documentRegistry.ts';
import { resolveRecipientIdentity } from '../../pdf/documentIdentity.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleDocumentsError(res: Response, err: unknown): Response {
  if (err instanceof documentQrService.VerificationUnavailableError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Documents operation failed';
  if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
    return res.status(409).json({ error: msg, code: pgCode });
  }
  console.error('[Documents Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

const VALID_KINDS: UnifiedDocumentKind[] = [
  'invoice',
  'examination_invoice',
  'sales_receipt',
  'pos_receipt',
  'estimate',
  'quote',
  'sales_order',
  'delivery_note',
  'credit_memo',
  'payment_receipt',
  'advance_payment_receipt',
  'bill',
  'purchase_order',
  'purchase_requisition',
  'goods_receipt',
  'vendor_credit',
  'supplier_payment',
  'ap_payment_run',
  'customer_statement',
  'vendor_statement',
  'expense_claim',
  'journal_entry',
  'fiscal_report',
  'inventory_adjustment',
  'inventory_transfer',
  'stocktake',
  'work_order',
  'bom',
  'qc_inspection',
  'dispatch_schedule',
  'contract',
  'printing_contract',
  'contract_schedule',
  'contract_completion_receipt',
  'exam_batch',
  'printing_job',
  'attachment',
];

export function createDocumentsRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);

  // Uploaded documents & vault files list (operational records remain in their own modules)
  router.get('/documents', requirePermission('attachments:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
      const canReadBills = hasPermission(auth.role, 'bills:read');
      const data = await db.withCompanyDb(auth.companyId, tx =>
        listCompanyDocuments(tx, auth.companyId, {
          category: req.query.category ? String(req.query.category) : undefined,
          kind: req.query.kind ? String(req.query.kind) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          includeCosts,
          canReadBills,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
          offset: req.query.offset ? Number(req.query.offset) : undefined,
        })
      );
      return res.json({ companyId: auth.companyId, ...data });
    } catch (err) {
      return handleDocumentsError(res, err);
    }
  });

  // Detailed Document Preview Payload
  router.get(
    '/documents/preview/:kind/:id',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const kind = String(req.params.kind) as UnifiedDocumentKind;
        const id = Number(req.params.id);
        if (!VALID_KINDS.includes(kind)) {
          return res.status(400).json({ error: `Unsupported document kind '${kind}'` });
        }
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid document id' });
        }
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const canReadBills = hasPermission(auth.role, 'bills:read');

        const preview = await db.withCompanyDb(auth.companyId, tx =>
          getDocumentPreviewPayload(tx, auth.companyId, kind, id, {
            includeCosts,
            canReadBills,
            attachmentsDir: db.config.attachmentsDir,
          })
        );
        return res.json({ preview });
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  // Branded, print-friendly document view (HTML). Uses the same authoritative
  // preview payload as the JSON endpoint; no separate data path.
  router.get(
    '/documents/:kind/:id/print',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const kind = String(req.params.kind) as UnifiedDocumentKind;
        const id = Number(req.params.id);
        if (!VALID_KINDS.includes(kind)) {
          return res.status(400).json({ error: `Unsupported document kind '${kind}'` });
        }
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid document id' });
        }
        const preview: any = await db.withCompanyDb(auth.companyId, tx =>
          getDocumentPreviewPayload(tx, auth.companyId, kind, id, {
            includeCosts: hasPermission(auth.role, 'estimates:read_costs'),
            canReadBills: hasPermission(auth.role, 'bills:read'),
            attachmentsDir: db.config.attachmentsDir,
          })
        );
        const company = preview.company || {};
        const counterparty = preview.counterparty || {};
        const rawCur = String(company.currency || preview.currencyCode || 'K').trim();
        const cur = rawCur.toUpperCase() === 'MWK' ? 'K' : rawCur;
        const isVendorDoc = ['bill', 'purchase_order', 'supplier_payment', 'goods_receipt'].includes(kind);
        const recipient = resolveRecipientIdentity(preview);
        const showBranchColumns = !isVendorDoc && recipient.hasBranchOrDepartment;
        const distinctBranchAddress =
          recipient.branchAddress &&
          recipient.branchAddress.toLowerCase() !== recipient.billToAddress.toLowerCase()
            ? recipient.branchAddress
            : '';
        const distinctBranchPhone =
          recipient.branchPhone && recipient.branchPhone !== recipient.billToPhone
            ? recipient.branchPhone
            : '';
        const esc = (v: unknown) =>
          String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
        const money = (v: unknown) =>
          `${cur} ${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        const registryEntry = resolveDocumentRegistryEntry(kind);
        const canonicalKind = registryEntry?.kind || kind;
        const explicitVersion =
          req.query.version !== undefined && Number(req.query.version) > 0
            ? Number(req.query.version)
            : undefined;
        const qr = await db.withCompanyDb(auth.companyId, tx =>
          documentQrService.ensureQrToken(tx, auth.companyId, canonicalKind, id, {
            version: explicitVersion,
            docType: registryEntry?.docTypes?.[0] || kind.toUpperCase(),
            documentNumber: preview.documentNumber,
            issueDate: preview.documentDate ? String(preview.documentDate).slice(0, 10) : undefined,
            baseUrl: `${req.protocol}://${req.get('host') || ''}`,
          })
        );
        if (!qr?.qrDataUrl) {
          return res.status(503).json({
            error: 'Verification QR preparation failed; document print blocked.',
            code: 'VERIFICATION_UNAVAILABLE',
          });
        }
        const qrSection = `<div class="qr"><img src="${esc(qr.qrDataUrl)}" alt="QR verification code" width="110" height="110" /><div class="qr-label">Scan to verify authenticity</div></div>`;

        const lines: any[] = Array.isArray(preview.lines) ? preview.lines : [];
        const linesHtml = lines.length > 0
          ? `<table class="lines">
              <thead><tr><th>Description</th><th class="num" style="width:72px">Qty</th><th class="num" style="width:110px">Rate</th><th class="num" style="width:120px">Amount</th></tr></thead>
              <tbody>${lines
                .map(
                  l =>
                    `<tr><td>${esc(l.description)}</td><td class="num">${esc(l.quantity)}</td><td class="num">${esc(money(l.rate))}</td><td class="num"><strong>${esc(money(l.amount))}</strong></td></tr>`
                )
                .join('')}</tbody>
            </table>`
          : '';

        const isNonDemand = ![
          'invoice',
          'examination_invoice',
          'sales_receipt',
          'pos_receipt',
          'payment_receipt',
          'credit_memo',
          'bill',
          'supplier_payment',
        ].includes(kind);
        const totals = preview.totals || {};
        const taxRateNum = Number(totals.taxRate || 0);
        const taxLabel = taxRateNum > 0 ? ` (${(taxRateNum > 1 ? taxRateNum : taxRateNum * 100).toFixed(1)}%)` : '';
        const totalsHtml =
          kind !== 'attachment'
            ? `<div class="totals">
                <div class="trow"><span>Subtotal:</span><span>${esc(money(totals.subtotal))}</span></div>
                <div class="trow"><span>Sales Tax${esc(taxLabel)}:</span><span>${esc(money(totals.taxAmount))}</span></div>
                <div class="trow grand"><span>Total Amount:</span><span>${esc(money(totals.total))}</span></div>
                ${!isNonDemand && totals.amountPaid !== undefined ? `<div class="trow"><span>Paid / Applied:</span><span>-${esc(money(totals.amountPaid))}</span></div>` : ''}
                ${!isNonDemand && totals.balanceDue !== undefined ? `<div class="trow grand" style="color:#1e3a8a"><span>Balance Due:</span><span>${esc(money(totals.balanceDue))}</span></div>` : ''}
              </div>`
            : '';

        const safeImgUrl = (raw: unknown): string | null => {
          if (typeof raw !== 'string') return null;
          const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(raw.trim());
          return m ? `data:image/${m[1].toLowerCase()};base64,${m[2]}` : null;
        };
        const dm = kind === 'delivery_note' ? preview.deliveryMeta : null;
        const dmProof = dm?.proof || null;
        const sigDataUrl = safeImgUrl(dmProof?.signatureDataUrl);
        const photoDataUrl = safeImgUrl(dmProof?.photoDataUrl);
        const gpsLat = dmProof?.gpsLatitude != null && Number.isFinite(Number(dmProof.gpsLatitude)) ? Number(dmProof.gpsLatitude) : null;
        const gpsLng = dmProof?.gpsLongitude != null && Number.isFinite(Number(dmProof.gpsLongitude)) ? Number(dmProof.gpsLongitude) : null;
        const osmUrl =
          gpsLat != null && gpsLng != null
            ? `https://www.openstreetmap.org/?mlat=${encodeURIComponent(gpsLat.toFixed(6))}&mlon=${encodeURIComponent(gpsLng.toFixed(6))}#map=16/${encodeURIComponent(gpsLat.toFixed(6))}/${encodeURIComponent(gpsLng.toFixed(6))}`
            : null;
        const deliveryPodHtml = dm
          ? `<div style="margin-top:16px;padding:12px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc">
              <div style="font-size:11px;font-weight:bold;text-transform:uppercase;color:#334155;margin-bottom:8px">Dispatch &amp; Proof of Delivery (POD)</div>
              <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;font-size:11px">
                <div style="flex:1;min-width:200px">
                  <div><strong>Driver:</strong> ${esc(dm.driverName || 'Unassigned')}</div>
                  <div><strong>Vehicle:</strong> ${esc(dm.vehicleReg || '—')}</div>
                  ${dm.invoiceNumber ? `<div><strong>Invoice Ref:</strong> ${esc(dm.invoiceNumber)}</div>` : ''}
                  ${dm.salesOrderNumber ? `<div><strong>Sales Order Ref:</strong> ${esc(dm.salesOrderNumber)}</div>` : ''}
                  ${dm.dispatchedAt ? `<div><strong>Dispatched At:</strong> ${esc(new Date(dm.dispatchedAt).toLocaleString())}</div>` : ''}
                </div>
                <div style="flex:1;min-width:220px">
                  <div><strong>Recipient:</strong> ${esc(dmProof?.recipientName || dm.recipientName || 'Pending signature')}</div>
                  <div><strong>Delivered At:</strong> ${dmProof?.deliveredAt ? esc(new Date(dmProof.deliveredAt).toLocaleString()) : dm.deliveredAt ? esc(new Date(dm.deliveredAt).toLocaleString()) : '—'}</div>
                  ${
                    dmProof?.confirmationMode === 'gps_exception'
                      ? `<div><strong>Location:</strong> GPS Exception (${esc(dmProof.exceptionReason || 'Authorised override')})</div>`
                      : gpsLat != null && gpsLng != null
                        ? `<div><strong>GPS Location:</strong> ${esc(gpsLat.toFixed(6))}, ${esc(gpsLng.toFixed(6))} (±${esc(Math.round(Number(dmProof.gpsAccuracyMeters || 0)))} m)${osmUrl ? ` · <a href="${esc(osmUrl)}" target="_blank" rel="noopener noreferrer">View Map</a>` : ''}</div>`
                        : ''
                  }
                  ${dmProof?.remarks ? `<div><strong>Delivery Remarks:</strong> ${esc(dmProof.remarks)}</div>` : ''}
                </div>
                <div style="width:180px;text-align:center">
                  ${
                    sigDataUrl
                      ? `<img src="${esc(sigDataUrl)}" alt="Recipient signature" style="max-width:170px;max-height:68px;border:1px solid #cbd5e1;background:#fff;padding:4px;border-radius:4px" />`
                      : `<div style="height:56px;border-bottom:1px solid #94a3b8"></div>`
                  }
                  <div style="font-size:9px;color:#64748b;margin-top:4px">Recipient Signature</div>
                </div>
              </div>
              ${
                photoDataUrl
                  ? `<div style="margin-top:10px;padding-top:8px;border-top:1px solid #e2e8f0"><div style="font-size:10px;font-weight:bold;color:#475569;margin-bottom:4px">Delivery Photo</div><img src="${esc(photoDataUrl)}" alt="Delivery photo" style="max-height:140px;border:1px solid #cbd5e1;border-radius:4px" /></div>`
                  : ''
              }
              ${
                dm.cancellationReason
                  ? `<div style="margin-top:8px;color:#b91c1c;font-size:11px"><strong>Cancellation Reason:</strong> ${esc(dm.cancellationReason)}</div>`
                  : ''
              }
              ${
                Array.isArray(dm.attempts) && dm.attempts.length > 0
                  ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid #e2e8f0;font-size:10px;color:#475569"><strong>Delivery Attempts (${dm.attempts.length}):</strong> ${dm.attempts.map((a: any) => `#${a.attemptNumber} ${esc(a.outcome)} (${esc(a.reason)})`).join(' · ')}</div>`
                  : ''
              }
            </div>`
          : '';

        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(company.name || 'Document')} — ${esc(preview.documentNumber || kind)}</title>
<style>
  @page { size: A4; margin: 18mm 14mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9px; color: #64748b; } }
  body{font-family:Arial,Helvetica,sans-serif;margin:32px;color:#0f172a;font-size:12px;line-height:1.45}
  .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:12px;margin-bottom:18px;gap:20px}
  .brand h1{margin:0;font-size:19px;text-transform:uppercase}
  .legal{color:#475569;font-size:11px}
  .docmeta{text-align:right}
  .docmeta .title{font-size:18px;font-weight:800;color:#1e3a8a;text-transform:uppercase}
  .docmeta .num{font-family:monospace;font-size:13px;font-weight:bold;margin-top:3px}
  .grid{display:flex;justify-content:space-between;gap:24px;margin-bottom:16px}
  .cp-label{font-size:10px;text-transform:uppercase;color:#64748b;font-weight:bold;letter-spacing:0.6px}
  .lines{border-collapse:collapse;width:100%;margin-top:12px}
  .lines th{background:#f1f5f9;padding:7px 8px;border:1px solid #cbd5e1;text-align:left;font-size:10px;text-transform:uppercase}
  .lines td{padding:7px 8px;border:1px solid #e2e8f0;vertical-align:top}
  .num{text-align:right;font-family:monospace}
  .totals{width:270px;margin-left:auto;margin-top:14px;font-family:monospace}
  .trow{display:flex;justify-content:space-between;padding:4px 0}
  .grand{border-top:2px solid #0f172a;font-weight:bold;font-size:13px;margin-top:5px;padding-top:5px}
  .notes{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;color:#475569}
  .footer{margin-top:24px;padding-top:10px;border-top:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center}
  .meta{font-size:10px;color:#64748b}
  .qr{display:flex;flex-direction:column;align-items:flex-end}
  .qr-label{font-size:9px;color:#64748b;margin-top:3px}
  button{margin-bottom:14px;padding:7px 14px;cursor:pointer}
  @media print{body{margin:0}button{display:none}}
</style></head><body>
<button onclick="window.print()">Print / Save PDF</button>
<div class="header">
  <div class="brand">
    <h1>${esc(company.name || 'Company')}</h1>
    ${company.legalName && company.legalName !== company.name ? `<div class="legal">${esc(company.legalName)}</div>` : ''}
    ${company.address || company.cityStateZip ? `<div class="legal">${esc([company.address, company.cityStateZip].filter(Boolean).join(', '))}</div>` : ''}
    ${company.phone || company.email ? `<div class="legal">${esc([company.phone, company.email].filter(Boolean).join(' · '))}</div>` : ''}
    ${company.ein ? `<div class="legal">Tax ID / TPIN: ${esc(company.ein)}</div>` : ''}
  </div>
  <div class="docmeta">
    <div class="title">${esc(preview.title || kind.replace(/_/g, ' '))}</div>
    <div class="num">${esc(preview.documentNumber)}</div>
    <div class="legal">Date: ${esc(preview.documentDate)}${preview.dueDate ? ` · Due: ${esc(preview.dueDate)}` : ''}</div>
    <div class="legal">Status: <strong>${esc(preview.status)}</strong></div>
    ${preview.journalEntryNumber ? `<div class="legal">GL Ref: ${esc(preview.journalEntryNumber)}</div>` : ''}
  </div>
</div>
${
  showBranchColumns
    ? `<div class="grid" style="margin-bottom:8px">
  <div style="flex:1">
    <div class="cp-label">BILL TO</div>
    <div style="font-size:13px;font-weight:bold;margin-top:2px">${esc(recipient.billToName)}</div>
    ${recipient.billToAddress ? `<div class="legal">${esc(recipient.billToAddress)}</div>` : ''}
    ${recipient.billToPhone ? `<div class="legal">${esc(recipient.billToPhone)}</div>` : ''}
  </div>
  <div style="flex:1">
    <div class="cp-label">DEPARTMENT / BRANCH</div>
    <div style="font-size:13px;font-weight:bold;margin-top:2px">${esc(recipient.branchDepartmentName)}</div>
    ${recipient.branchAccountCode ? `<div class="legal">Branch Account: ${esc(recipient.branchAccountCode)}</div>` : ''}
    ${distinctBranchAddress ? `<div class="legal">${esc(distinctBranchAddress)}</div>` : ''}
    ${distinctBranchPhone ? `<div class="legal">${esc(distinctBranchPhone)}</div>` : ''}
  </div>
</div>
<div style="display:flex;gap:18px;margin-bottom:14px;padding-top:6px;border-top:1px solid #f1f5f9">
  ${preview.terms ? `<div class="legal"><strong>Terms:</strong> ${esc(preview.terms)}</div>` : ''}
  ${kind !== 'delivery_note' ? `<div class="legal"><strong>Currency:</strong> ${esc(String(preview.currencyCode || cur).trim().toUpperCase() === 'MWK' ? 'K' : (preview.currencyCode || cur))}</div>` : ''}
</div>`
    : `<div class="grid">
  <div>
    <div class="cp-label">${esc(counterparty.roleLabel || 'Recipient')}</div>
    ${isVendorDoc && counterparty.parentSchoolName && counterparty.parentSchoolName.toLowerCase() !== String(counterparty.name || '').toLowerCase() ? `<div class="legal"><strong>Institution:</strong> ${esc(counterparty.parentSchoolName)}</div>` : ''}
    <div style="font-size:13px;font-weight:bold;margin-top:2px">${esc(counterparty.name)}</div>
    ${isVendorDoc && counterparty.departmentName ? `<div class="legal" style="color:#1e3a8a"><strong>Department / Account:</strong> ${esc(counterparty.departmentName)}${counterparty.departmentCode ? ` (${esc(counterparty.departmentCode)})` : ''}</div>` : ''}
    ${isVendorDoc && counterparty.accountCode ? `<div class="legal">Account #: ${esc(counterparty.accountCode)}</div>` : ''}
    ${counterparty.address ? `<div class="legal">${esc(counterparty.address)}</div>` : ''}
    ${isVendorDoc ? (counterparty.phone || counterparty.email ? `<div class="legal">${esc([counterparty.email, counterparty.phone].filter(Boolean).join(' · '))}</div>` : '') : (counterparty.phone ? `<div class="legal">${esc(counterparty.phone)}</div>` : '')}
    ${isVendorDoc && counterparty.taxId ? `<div class="legal">Tax ID / TPIN: ${esc(counterparty.taxId)}</div>` : ''}
  </div>
  <div style="text-align:right">
    ${preview.terms ? `<div class="legal"><strong>Terms:</strong> ${esc(preview.terms)}</div>` : ''}
    ${kind !== 'delivery_note' ? `<div class="legal"><strong>Currency:</strong> ${esc(String(preview.currencyCode || cur).trim().toUpperCase() === 'MWK' ? 'K' : (preview.currencyCode || cur))}</div>` : ''}
  </div>
</div>`
}
${linesHtml}
${kind !== 'delivery_note' ? totalsHtml : ''}
${deliveryPodHtml}
${preview.notes ? `<div class="notes"><strong>Notes & Terms:</strong> ${esc(preview.notes)}</div>` : ''}
<div class="footer">
  <div class="meta">
    <div><strong>${esc(company.name || '')}</strong> · Official digitally generated document (${esc(preview.documentNumber)})</div>
    <div>Generated ${esc(new Date().toISOString())}</div>
  </div>
  ${qrSection}
</div>
</body></html>`;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  // Deterministic render-model endpoint for contracts (feature-flagged, additive).
  // Returns { document, renderModel, consistency } where:
  //   - document: the generic ERPDocument envelope
  //   - renderModel: absolute-coordinate render tree
  //   - consistency: ConsistencyLock validation result
  // This does not affect the existing /documents/preview/contract/:id endpoint.
  router.get(
    '/documents/render-model/contract/:id',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid contract id' });
        }
        const blueprintId = req.query.blueprintId ? String(req.query.blueprintId) : undefined;
        const checkConsistency =
          req.query.checkConsistency == null || String(req.query.checkConsistency).toLowerCase() !== 'false';

        const result = await db.withCompanyDb(auth.companyId, tx =>
          renderContractToRenderModel(tx, auth.companyId, id, {
            blueprintId,
            checkConsistency,
          })
        );
        return res.json(result);
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  // Generate a real GL-posted invoice from Contracts, Examination batches, Quick Print, or custom workflow
  router.post(
    '/documents/generate-invoice',
    requirePermission('invoices:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const body = req.body || {};
        const idempotencyKey =
          (req.headers['idempotency-key'] as string | undefined) || body.idempotencyKey || null;

        const result = await db.withCompanyDb(auth.companyId, tx =>
          generateInvoiceFromWorkflow(tx, auth.companyId, toActor(req), {
            ...body,
            idempotencyKey,
          })
        );

        return res.status(result.idempotentReplay ? 200 : 201).json({
          invoice: { ...result.invoice, invoice_number: result.invoice.invoiceNumber },
          idempotentReplay: result.idempotentReplay,
          // Present when the invoice billed a quick-print desk job, so the caller
          // can show the WIP->COGS relief that was posted with it.
          quickPrintLink: result.quickPrintLink ?? null,
        });
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  // List stored file attachments in active company (branch-scoped when caller is restricted)
  router.get('/attachments', requirePermission('attachments:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const entityType = req.query.entityType ? String(req.query.entityType) : undefined;
      const entityId = req.query.entityId ? Number(req.query.entityId) : undefined;
      const attachments = await db.withCompanyDb(auth.companyId, tx =>
        listAttachments(tx, auth.companyId, {
          entityType,
          entityId,
          allowedBranchIds: auth.allowedBranchIds ?? null,
        })
      );
      return res.json({ companyId: auth.companyId, attachments });
    } catch (err) {
      return handleDocumentsError(res, err);
    }
  });

  // Inline preview endpoint for stored files (PDF, image, text/CSV/JSON)
  router.get(
    '/attachments/:id/preview',
    requirePermission('attachments:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const attachmentId = Number(req.params.id);
        if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
          return res.status(400).json({ error: 'Invalid attachment id' });
        }

        const fileRow = await db.withCompanyDb(auth.companyId, async tx => {
          const row = await getAttachmentForServing(tx, auth.companyId, attachmentId);
          if (!row) return null;
          try {
            await assertAttachmentBranchAccess(
              tx,
              auth.companyId,
              row.entity_type,
              Number(row.entity_id),
              auth.allowedBranchIds ?? null
            );
          } catch (branchErr) {
            await writeAuditLog(tx, {
              companyId: auth.companyId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              action: 'PERMISSION_DENIED',
              tableName: 'attachments',
              recordId: attachmentId,
              newValues: {
                reason: 'branch_access_denied',
                entityType: row.entity_type,
                entityId: Number(row.entity_id),
              },
            }).catch(() => undefined);
            throw branchErr;
          }
          return row;
        });
        if (!fileRow) {
          return res.status(404).json({ error: 'Attachment not found in active company' });
        }

        const buffer = await loadCompanyFileBuffer({
          config: db.config,
          companyId: auth.companyId,
          storageKey: fileRow.storage_key,
          storageKind: fileRow.storage_kind,
        });
        if (!buffer) {
          return res.status(404).json({
            error: 'Attachment payload missing from company vault',
            code: 'ATTACHMENT_PAYLOAD_MISSING',
          });
        }

        if (fileRow.sha256_hex && /^[0-9a-f]{64}$/i.test(fileRow.sha256_hex)) {
          const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
          if (actualSha !== fileRow.sha256_hex.toLowerCase()) {
            console.error('[Documents] Attachment checksum mismatch', {
              companyId: auth.companyId,
              attachmentId,
              expected: fileRow.sha256_hex,
              actual: actualSha,
            });
            return res.status(500).json({
              error: 'Attachment integrity check failed (checksum mismatch)',
              code: 'ATTACHMENT_CORRUPTED',
            });
          }
        }

        const safeFileName = path
          .basename(String(fileRow.original_name || 'attachment'))
          .replace(/[\r\n"\\]/g, '_');
        res.setHeader('Content-Type', fileRow.content_type || 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
        return res.send(buffer);
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  // Delete an uploaded attachment (audited + branch-scoped)
  router.delete(
    '/attachments/:id',
    requirePermission('attachments:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const attachmentId = Number(req.params.id);
        if (!Number.isInteger(attachmentId) || attachmentId <= 0) {
          return res.status(400).json({ error: 'Invalid attachment id' });
        }

        const runDelete = async () => {
          const result = await db.withCompanyDb(auth.companyId, async tx => {
            const existing = await getAttachmentForServing(tx, auth.companyId, attachmentId);
            if (existing) {
              await assertAttachmentBranchAccess(
                tx,
                auth.companyId,
                existing.entity_type,
                Number(existing.entity_id),
                auth.allowedBranchIds ?? null
              );
            }
            return deleteAttachmentRecord(
              tx,
              auth.companyId,
              toActor(req),
              attachmentId,
              db.config.attachmentsDir,
              db.config,
              { deferFileDelete: true }
            );
          });
          if (result.pendingFileDeletion) {
            await deleteCompanyFile({
              config: db.config,
              attachmentsDir: db.config.attachmentsDir,
              companyId: result.pendingFileDeletion.companyId,
              storageKey: result.pendingFileDeletion.storageKey,
              storageKind: result.pendingFileDeletion.storageKind,
            });
          }
          const { pendingFileDeletion: _ignored, ...publicResult } = result;
          return publicResult;
        };

        const result = db.runWithAttachmentBarrier
          ? await db.runWithAttachmentBarrier(runDelete)
          : await runDelete();
        return res.json(result);
      } catch (err) {
        return handleDocumentsError(res, err);
      }
    }
  );

  return router;
}
