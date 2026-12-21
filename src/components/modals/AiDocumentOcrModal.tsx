import React, { useEffect, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { ocrApi, OcrCapabilitiesResponse, OcrExtraction, OcrLine } from '../../services/ocrApi';
import { commercialApi, ApiCustomer, ApiVendor } from '../../services/commercialApi';
import { quoteApi } from '../../services/quoteApi';
import { aiApi } from '../../services/v2Api';
import { Loader2, Sparkles, Upload, X, AlertTriangle, Plus, Trash2, FileText, CheckCircle2, Camera } from 'lucide-react';

type Kind = 'quote' | 'invoice' | 'receipt' | 'supplier_bill';

const KIND_LABELS: Record<Kind, string> = {
  quote: 'Quote',
  invoice: 'Invoice',
  receipt: 'Receipt',
  supplier_bill: 'Supplier Bill',
};

interface CatalogItem {
  id: number;
  sku?: string | null;
  name: string;
  sales_price?: string | number | null;
}

const normalize = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Match an OCR line to a catalog item by normalized name/SKU (exact, then includes). */
function matchCatalogItem(description: string, catalog: CatalogItem[]): CatalogItem | null {
  const d = normalize(description);
  if (!d) return null;
  const exact = catalog.find(c => normalize(c.name) === d || (c.sku && normalize(c.sku) === d));
  if (exact) return exact;
  return catalog.find(c => normalize(c.name).includes(d) || d.includes(normalize(c.name))) || null;
}

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });

/**
 * AI Document OCR generator: upload a quote/invoice image, the backend vision
 * model extracts structured data, the user reviews/edits, then a real quote or
 * invoice is created (idempotent) and previewed via PrimeDocument.
 */
export const AiDocumentOcrModal: React.FC = () => {
  const { isOcrScannerOpen, setIsOcrScannerOpen, companyProfile, triggerShortcutNotice, openPrimePreview } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [kind, setKind] = useState<Kind>('invoice');
  const [imageBase64, setImageBase64] = useState('');
  const [fileName, setFileName] = useState('');
  const [scanning, setScanning] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OcrExtraction | null>(null);
  const [extractionId, setExtractionId] = useState<string | null>(null);
  const [model, setModel] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [businessDuplicate, setBusinessDuplicate] = useState(false);
  const [pageCount, setPageCount] = useState<number>(1);

  // Editable review state
  const [customerId, setCustomerId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [vendors, setVendors] = useState<ApiVendor[]>([]);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [counterpartyName, setCounterpartyName] = useState('');
  const [date, setDate] = useState('');
  const [taxRate, setTaxRate] = useState('0');
  const [lines, setLines] = useState<OcrLine[]>([]);
  const [notes, setNotes] = useState('');
  const [ocrCaps, setOcrCaps] = useState<OcrCapabilitiesResponse | null>(null);

  useEffect(() => {
    if (!isOcrScannerOpen) return;
    let cancelled = false;
    ocrApi.capabilities().then(res => {
      if (!cancelled) setOcrCaps(res);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOcrScannerOpen]);

  if (!isOcrScannerOpen) return null;

  const reset = () => {
    setImageBase64('');
    setFileName('');
    setResult(null);
    setModel('');
    setDuplicate(false);
    setNeedsReview(false);
    setBusinessDuplicate(false);
    setPageCount(1);
    setVendorId('');
    setBillNumber('');
    setError(null);
    setLines([]);
    setCounterpartyName('');
    setNotes('');
  };

  const close = () => {
    reset();
    setIsOcrScannerOpen(false);
  };

  const loadLookups = async () => {
    try {
      const [custs, vends, inv] = await Promise.all([
        commercialApi.listCustomers(),
        commercialApi.listVendors().catch(() => []),
        commercialApi.listInventory().catch(() => []),
      ]);
      setCustomers(custs);
      setVendors(vends as ApiVendor[]);
      setCatalog((inv as CatalogItem[]) || []);
    } catch {
      // non-fatal
    }
  };

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setCameraOn(true);
      }
    } catch {
      setError('Camera access was denied or unavailable. Please upload an image instead.');
    }
  };

  const stopCamera = () => {
    const stream = videoRef.current?.srcObject as MediaStream | null;
    stream?.getTracks().forEach(t => t.stop());
    setCameraOn(false);
  };

  const capturePhoto = async () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    stopCamera();
    setFileName('camera-capture.jpg');
    setScanning(true);
    setResult(null);
    setError(null);
    try {
      await loadLookups();
      const res = await ocrApi.extract(kind, dataUrl, 'image/jpeg');
      applyExtraction(res.extraction);
      setExtractionId(res.id ?? null);
      setModel(res.model);
      setDuplicate(res.duplicate);
      setNeedsReview(res.needsReview);
      setBusinessDuplicate(res.businessDuplicate);
    } catch (err: any) {
      setError(err?.message || 'AI extraction failed. Please try again.');
    } finally {
      setScanning(false);
    }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^(image\/(png|jpeg|jpg)|application\/pdf)$/.test(file.type)) {
      setError('Please upload a PNG, JPG, or PDF document.');
      return;
    }
    const maxBytes = ocrCaps?.capabilities.safeguards.maxPayloadBytes ?? 10 * 1024 * 1024;
    if (file.size * 1.35 > maxBytes) {
      setError(`File exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB encoded OCR limit. Resize or compress and retry.`);
      return;
    }
    setError(null);
    setFileName(file.name);
    setScanning(true);
    setResult(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (dataUrl.length > maxBytes) {
        setError(`Encoded document exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB OCR limit.`);
        return;
      }
      setImageBase64(dataUrl);
      await loadLookups();
      const res = await ocrApi.extract(kind, dataUrl, file.type);
      applyExtraction(res.extraction);
      setExtractionId(res.id ?? null);
      setModel(res.model);
      setDuplicate(res.duplicate);
      setNeedsReview(res.needsReview);
      setBusinessDuplicate(res.businessDuplicate);
      setPageCount(res.pageCount ?? 1);
      if (res.extraction?.reference) setBillNumber(res.extraction.reference);
      if (res.duplicate) triggerShortcutNotice('This document was already scanned — showing the saved extraction');
    } catch (err: any) {
      setError(err?.message || 'AI extraction failed. Please try a clearer document.');
    } finally {
      setScanning(false);
    }
    if (e.target) e.target.value = '';
  };

  const applyExtraction = (ext: OcrExtraction) => {
    setResult(ext);
    setCounterpartyName(ext.counterpartyName || '');
    setDate(ext.date || new Date().toISOString().slice(0, 10));
    setTaxRate(String(ext.taxRate ?? 0));
    // Auto-categorize: match each line to the catalog and suggest the sales price
    // when the OCR rate is missing/zero. The user can still edit everything.
    setLines(ext.lines.map(l => {
      const item = matchCatalogItem(l.description, catalog);
      const rate = (Number(l.rate) > 0 ? Number(l.rate) : item?.sales_price != null ? Number(item.sales_price) : Number(l.rate)) || 0;
      return { ...l, rate, amount: Math.round((Number(l.quantity) || 0) * rate * 100) / 100 };
    }));
  };

  const updateLine = (idx: number, patch: Partial<OcrLine>) =>
    setLines(prev => prev.map((l, i) => {
      if (i !== idx) return l;
      const next = { ...l, ...patch };
      next.amount = Math.round((Number(next.quantity) || 0) * (Number(next.rate) || 0) * 100) / 100;
      return next;
    }));

  const subtotal = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const tax = Math.round(subtotal * (Number(taxRate) || 0)) / 100;
  const total = subtotal + tax;

  const handlePrepareBillDraft = async () => {
    if (!extractionId) return;
    setPosting(true);
    setError(null);
    try {
      const res = await ocrApi.prepareBillDraft(extractionId, {
        vendorId: vendorId ? Number(vendorId) : null,
        counterpartyName,
        billNumber: billNumber || undefined,
        date,
        total,
      });
      triggerShortcutNotice(`AP bill draft #${res.actionId} queued for approval (${res.matchedVendorName || counterpartyName})`);
      close();
    } catch (err: any) {
      setError(err?.message || 'Failed to prepare AP draft');
    } finally {
      setPosting(false);
    }
  };

  const handleConfirm = async () => {
    if (!result) return;
    if (kind === 'receipt' || kind === 'supplier_bill') {
      if (!extractionId) {
        triggerShortcutNotice(`${KIND_LABELS[kind]} saved for review`);
        close();
        return;
      }
      setPosting(true);
      setError(null);
      try {
        const res = await aiApi.confirmOcr(extractionId, {
          counterpartyName,
          date,
          total,
          vendorId: vendorId ? Number(vendorId) : null,
        });
        if (res.duplicateBillNumber) {
          triggerShortcutNotice(
            `Confirmed for review — potential duplicate of bill ${res.duplicateBillNumber}`,
            'error'
          );
        } else if (res.matchedVendorName) {
          triggerShortcutNotice(`${KIND_LABELS[kind]} confirmed for review (matched vendor: ${res.matchedVendorName})`);
        } else {
          triggerShortcutNotice(`${KIND_LABELS[kind]} confirmed and logged for AP review`);
        }
        close();
      } catch (err: any) {
        setError(err?.message || 'Failed to confirm document for review');
      } finally {
        setPosting(false);
      }
      return;
    }
    if (!customerId) {
      setError('Select a customer to create the document.');
      return;
    }
    setPosting(true);
    setError(null);
    const idempotencyKey = `ocr-${result.kind}-${Date.now()}`;
    try {
      if (kind === 'quote') {
        const created = await quoteApi.create({
          customerId: Number(customerId),
          title: counterpartyName || 'Quoted document',
          notes: notes || null,
          taxRate: Number(taxRate) || 0,
          lines: lines.map(l => ({ description: l.description, quantity: String(l.quantity), rate: String(l.rate) })),
        });
        triggerShortcutNotice(`Quote ${created.quote.quote_number} created from OCR`);
        close();
        openPrimePreview('QUOTATION', {
          number: created.quote.quote_number,
          quotationNumber: created.quote.quote_number,
          date,
          clientName: counterpartyName,
          customerName: counterpartyName,
          items: lines.map(l => ({ desc: l.description, qty: l.quantity, price: l.rate, total: l.amount })),
          subtotal,
          taxAmount: tax,
          totalAmount: total,
          currency,
          notes,
        }, `Quote ${created.quote.quote_number}`);
      } else {
        const inv = await commercialApi.createInvoice({
          customerId: Number(customerId),
          invoiceDate: date,
          taxRate: Number(taxRate) || 0,
          notes: notes || null,
          idempotencyKey,
          lines: lines.map(l => ({ description: l.description, quantity: l.quantity, rate: l.rate, taxable: (Number(taxRate) || 0) > 0 })),
        });
        triggerShortcutNotice(`Invoice ${inv.invoiceNumber} created from OCR`);
        close();
        openPrimePreview('INVOICE', {
          number: inv.invoiceNumber,
          invoiceNumber: inv.invoiceNumber,
          date,
          clientName: counterpartyName,
          customerName: counterpartyName,
          items: lines.map(l => ({ desc: l.description, qty: l.quantity, price: l.rate, total: l.amount })),
          subtotal,
          taxAmount: tax,
          totalAmount: total,
          currency,
          notes,
        }, `Invoice ${inv.invoiceNumber}`);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to create document');
    } finally {
      setPosting(false);
    }
  };

  const inputCls = 'app-input';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ocr-modal-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Sparkles className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="ocr-modal-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Scan a Document
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Capture a {KIND_LABELS[kind].toLowerCase()} image and review the extracted lines before posting
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
          {ocrCaps && !ocrCaps.currentConfig.ocrEligible && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">OCR Provider Not Eligible</div>
                <div>
                  {ocrCaps.currentConfig.reason} Supported OCR providers:{' '}
                  {ocrCaps.capabilities.supported.map(s => `${s.label} (${s.models.map(m => m.model).join(', ')})`).join('; ')}.
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0" /><span>{error}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-0.5 rounded-[10px] bg-brand-50 p-[3px] dark:bg-brand-800" role="group" aria-label="Document type">
              {(['invoice', 'quote', 'receipt', 'supplier_bill'] as Kind[]).map(k => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                  className={`rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors ${
                    kind === k
                      ? 'bg-brand-700 text-white shadow-sm'
                      : 'text-slate-600 hover:text-brand-700 dark:text-slate-500 dark:hover:text-white'
                  }`}
                >
                  {KIND_LABELS[k]}
                </button>
              ))}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,application/pdf" onChange={handleFile} className="hidden" />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={scanning} className="btn btn-secondary modal-btn-secondary">
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {scanning ? 'Scanning…' : 'Upload document'}
            </button>
            {!cameraOn && (
              <button type="button" onClick={startCamera} disabled={scanning} className="btn btn-secondary modal-btn-secondary">
                <Camera className="w-4 h-4" /> Use camera
              </button>
            )}
            {fileName && <span className="text-slate-600 dark:text-slate-500">{fileName}</span>}
            {model && <span className="ml-auto text-2xs text-slate-600 dark:text-slate-500">model: {model}{duplicate ? ' · duplicate' : ''}</span>}
          </div>

          {cameraOn && (
            <div className="space-y-2">
              <video ref={videoRef} className="max-h-64 w-full rounded-lg bg-black object-contain" playsInline muted />
              <div className="flex gap-2">
                <button type="button" onClick={capturePhoto} disabled={scanning} className="btn modal-btn-primary">
                  <Camera className="w-4 h-4" /> Capture &amp; scan
                </button>
                <button type="button" onClick={stopCamera} className="btn btn-secondary modal-btn-secondary">Stop camera</button>
              </div>
            </div>
          )}

          {result && (
            <>
              <div className="flex items-center gap-2 text-emerald-600 font-semibold">
                <CheckCircle2 className="w-4 h-4" /> Extracted {result.lines.length} line(s) · confidence {Math.round((result.confidence || 0) * 100)}%{pageCount > 1 ? ` · ${pageCount} pages` : ''}
              </div>

              {needsReview && (
                <div className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Low confidence — please review every field before creating the document.
                </div>
              )}
              {businessDuplicate && (
                <div className="flex items-center gap-2 p-2.5 rounded-lg bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-800 text-orange-800 dark:text-orange-200">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  A similar document (same counterparty, date and total) already exists — check for a duplicate.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {kind === 'supplier_bill' || kind === 'receipt' ? (
                  <>
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">Supplier</span>
                      <select value={vendorId} onChange={e => setVendorId(e.target.value)} className={inputCls}>
                        <option value="">— Auto-match supplier —</option>
                        {vendors.map(v => <option key={v.id} value={v.id}>{v.companyName || v.name}</option>)}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">Bill Reference</span>
                      <input value={billNumber} onChange={e => setBillNumber(e.target.value)} placeholder="Optional ref" className={inputCls} />
                    </label>
                  </>
                ) : (
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-semibold text-slate-600 dark:text-slate-300">Customer</span>
                    <select value={customerId} onChange={e => setCustomerId(e.target.value)} className={inputCls}>
                      <option value="">— Select customer —</option>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.companyName || c.name}</option>)}
                    </select>
                  </label>
                )}
                <label className="space-y-1">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Date</span>
                  <input type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Counterparty</span>
                  <input value={counterpartyName} onChange={e => setCounterpartyName(e.target.value)} className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Tax Rate (%)</span>
                  <input type="number" min="0" max="100" step="0.01" value={taxRate} onChange={e => setTaxRate(e.target.value)} className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Currency</span>
                  <input value={result.currency} readOnly className={inputCls} />
                </label>
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-12 gap-2 text-2xs font-semibold uppercase tracking-[0.1em] text-slate-600 dark:text-slate-500">
                  <span className="col-span-6">Description</span>
                  <span className="col-span-2 text-right">Qty</span>
                  <span className="col-span-2 text-right">Rate</span>
                  <span className="col-span-2" />
                </div>
                {lines.map((l, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-center">
                    <input aria-label="Line description" value={l.description} onChange={e => updateLine(i, { description: e.target.value })} placeholder="Description" className="app-input col-span-6" />
                    <input aria-label="Line quantity" type="number" min="0" step="0.0001" value={l.quantity} onChange={e => updateLine(i, { quantity: Number(e.target.value) })} className="app-input col-span-2 text-right font-mono tabular-nums" />
                    <input aria-label="Line rate" type="number" min="0" step="0.0001" value={l.rate} onChange={e => updateLine(i, { rate: Number(e.target.value) })} className="app-input col-span-2 text-right font-mono tabular-nums" />
                    <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(p => p.filter((_, j) => j !== i))} className="col-span-2 rounded-md py-1 text-2xs font-semibold text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10">Remove</button>
                  </div>
                ))}
                <button type="button" onClick={() => setLines(p => [...p, { description: '', quantity: 1, rate: 0, amount: 0 }])} className="text-2xs font-semibold text-brand-700 dark:text-brand-600">+ Add line</button>
              </div>

              <div className="modal-paper flex items-center justify-between p-3">
                <div className="font-mono text-2xs text-slate-600 dark:text-slate-500">
                  Subtotal {currency}{subtotal.toFixed(2)} · Tax {currency}{tax.toFixed(2)}
                </div>
                <div className="font-mono text-[15px] font-semibold tabular-nums">Total {currency}{total.toFixed(2)}</div>
              </div>

              <div>
                <label htmlFor="ocr-notes" className="app-label">Notes</label>
                <input id="ocr-notes" value={notes} onChange={e => setNotes(e.target.value)} className={inputCls} placeholder="Optional notes" />
              </div>
            </>
          )}

          {!result && !scanning && (
            <div className="flex flex-col items-center gap-2 p-8 text-center text-slate-600 dark:text-slate-500">
              <Upload className="w-8 h-8" />
              <span>Upload a PNG, JPG, or PDF of a quote, invoice, receipt, or supplier bill to extract it with AI.</span>
              <span className="text-2xs text-slate-500">
                Safeguards: PNG/JPEG/PDF · Max {Math.round((ocrCaps?.capabilities.safeguards.maxPayloadBytes ?? 10 * 1024 * 1024) / (1024 * 1024))} MB · Budget-reserved · Review required below{' '}
                {Math.round(((ocrCaps?.confidenceThreshold ?? 0.6)) * 100)}% confidence
              </span>
            </div>
          )}
        </div>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {result ? `${lines.length} extracted line${lines.length === 1 ? '' : 's'} ready to review` : 'Nothing is posted until you confirm'}
          </span>
          <div className="flex items-center gap-2.5">
            <button type="button" onClick={close} className="btn btn-secondary modal-btn-secondary">Cancel</button>
            {(kind === 'supplier_bill' || kind === 'receipt') && result && extractionId && (
              <button
                type="button"
                onClick={handlePrepareBillDraft}
                disabled={posting}
                className="btn btn-secondary modal-btn-secondary disabled:opacity-50"
              >
                <FileText className="w-3.5 h-3.5" /> Prepare AP Draft
              </button>
            )}
            <button type="button" onClick={handleConfirm} disabled={posting || !result} className="btn modal-btn-primary disabled:opacity-50">
              {posting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              {posting ? 'Saving…' : kind === 'receipt' || kind === 'supplier_bill' ? 'Confirm for Review' : `Create ${KIND_LABELS[kind]}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};