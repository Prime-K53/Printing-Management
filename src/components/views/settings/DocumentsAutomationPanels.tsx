import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Layers, Plus, Sparkles } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import {
  formatUnifiedDocumentNumber,
  normalizeUnifiedDesign,
} from '../../../shared/settingsSchema';
import { syncMasterSettingsToBrowserCaches } from '../../../services/settingsApi';
import { commsApi, CommunicationTemplate } from '../../../services/v2Api';
import { IntegrationManager } from '../../admin/IntegrationManager';
import { Button, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const DocumentsAutomationPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const { openPrimePreview, setCurrentView, triggerShortcutNotice } = useAccounting();
  const s = payload.settings;

  const [pdfForm, setPdfForm] = useState(s.pdfTemplates);
  const [docForm, setDocForm] = useState(s.documentNumbering);
  const [notifForm, setNotifForm] = useState(s.notifications);
  const [intForm, setIntForm] = useState(s.integrations);

  const [templates, setTemplates] = useState<CommunicationTemplate[]>([]);
  const [tplName, setTplName] = useState('');
  const [tplChannel, setTplChannel] = useState<'sms' | 'whatsapp' | 'email'>('sms');
  const [tplBody, setTplBody] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await commsApi.templates();
      setTemplates(res.templates || []);
    } catch {
      // ignore if user lacks communications:read
    }
  }, []);

  useEffect(() => {
    setPdfForm(s.pdfTemplates);
    setDocForm(s.documentNumbering);
    setNotifForm(s.notifications);
    setIntForm(s.integrations);
  }, [s.pdfTemplates, s.documentNumbering, s.notifications, s.integrations]);

  useEffect(() => {
    if (destinationId === 'notifications') {
      void loadTemplates();
    }
  }, [destinationId, loadTemplates]);

  if (destinationId === 'pdf_templates') {
    const dirty = JSON.stringify(pdfForm) !== JSON.stringify(s.pdfTemplates);
    const launchSamplePdf = () => {
      syncMasterSettingsToBrowserCaches({ ...s, pdfTemplates: pdfForm });
      openPrimePreview(
        'INVOICE',
        {
          invoiceNumber: formatUnifiedDocumentNumber(
            docForm.invoicePrefix || 'INV',
            docForm.unifiedDesign,
            42,
            docForm.zeroPadding
          ),
          date: new Date().toISOString().slice(0, 10),
          dueDate: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10),
          terms: s.paymentDetails.defaultPaymentTerms || 'Net 30',
          status: 'sent',
          customerName: 'Lilongwe Model Secondary School',
          customerAddress: 'Area 14, Lilongwe',
          subtotal: 250000,
          taxRate: Number(s.discountsTax.salesTaxRate || 0) / 100,
          taxAmount: 250000 * (Number(s.discountsTax.salesTaxRate || 0) / 100),
          total: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          totalAmount: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          amountPaid: 0,
          balanceDue: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          currency: s.currencies.baseCurrency,
          lines: [
            {
              description: 'Term 2 Examination Printing (A4 Duplex, Stapled)',
              quantity: 500,
              rate: 500,
              amount: 250000,
            },
          ],
          items: [
            {
              desc: 'Term 2 Examination Printing (A4 Duplex, Stapled)',
              qty: 500,
              price: 500,
              total: 250000,
            },
          ],
          notes: pdfForm.defaultFooterText || s.paymentDetails.defaultPaymentInstructions,
        },
        'Template Preview Invoice'
      );
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="PDF Layout, Typography & Branding"
          subtitle="Unified PDF rendering preferences synced directly into PrimeDocument and QR security payloads."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={launchSamplePdf}
              icon={<Eye className="h-3.5 w-3.5" />}
            >
              Preview Live PDF
            </Button>
          }
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Template Engine Style">
              <select
                className="app-input w-full"
                value={pdfForm.engine}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, engine: e.target.value as any })}
              >
                {['Classic', 'Modern', 'Professional', 'Clean', 'Standard', 'Advanced', 'Custom'].map(eng => (
                  <option key={eng} value={eng}>{eng}</option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="PDF Font Family">
              <select
                className="app-input w-full"
                value={pdfForm.fontFamily}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, fontFamily: e.target.value as any })}
              >
                <option value="Helvetica">Helvetica</option>
                <option value="Times-Roman">Times New Roman</option>
                <option value="Courier">Courier</option>
                <option value="Comic Sans MS">Comic Sans MS</option>
              </select>
            </FieldRow>
            <FieldRow label="PDF Accent Color">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!canEdit}
                  value={pdfForm.accentColor || '#146b60'}
                  onChange={e => setPdfForm({ ...pdfForm, accentColor: e.target.value })}
                  className="h-9 w-12 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-white/10"
                />
                <input
                  type="text"
                  disabled={!canEdit}
                  className="app-input flex-1 font-mono"
                  value={pdfForm.accentColor}
                  onChange={e => setPdfForm({ ...pdfForm, accentColor: e.target.value })}
                />
              </div>
            </FieldRow>
            <FieldRow label="Header Title Size (pt)">
              <input
                type="number"
                min={12}
                max={32}
                className="app-input w-full font-mono tabular-nums"
                value={pdfForm.companyNameFontSize}
                disabled={!canEdit}
                onChange={e =>
                  setPdfForm({
                    ...pdfForm,
                    companyNameFontSize: Math.min(32, Math.max(12, Number(e.target.value) || 18)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Body Font Size (pt)">
              <input
                type="number"
                min={9}
                max={16}
                className="app-input w-full font-mono tabular-nums"
                value={pdfForm.bodyFontSize}
                disabled={!canEdit}
                onChange={e =>
                  setPdfForm({
                    ...pdfForm,
                    bodyFontSize: Math.min(16, Math.max(9, Number(e.target.value) || 12)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Logo Width (px)">
              <input
                type="number"
                min={80}
                max={220}
                className="app-input w-full font-mono tabular-nums"
                value={pdfForm.logoWidth}
                disabled={!canEdit}
                onChange={e =>
                  setPdfForm({
                    ...pdfForm,
                    logoWidth: Math.min(220, Math.max(80, Number(e.target.value) || 140)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Document Footer Text" className="sm:col-span-3">
              <textarea
                rows={2}
                className="app-input w-full"
                placeholder="Thank you for printing with us. Payment terms strictly apply."
                value={pdfForm.defaultFooterText}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, defaultFooterText: e.target.value })}
              />
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Show Company Logo on PDFs"
              checked={pdfForm.showCompanyLogo}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showCompanyLogo: v })}
            />
            <ToggleRow
              label="Show Authorised Signature Block"
              checked={pdfForm.showSignature}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showSignature: v })}
            />
            <ToggleRow
              label="Show Payment Terms & Instructions"
              checked={pdfForm.showPaymentTerms}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showPaymentTerms: v })}
            />
            <ToggleRow
              label="Show Due Date Box"
              checked={pdfForm.showDueDate}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showDueDate: v })}
            />
            <ToggleRow
              label="Show Outstanding & Customer Wallet Balances"
              checked={pdfForm.showOutstandingAndWalletBalances}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showOutstandingAndWalletBalances: v })}
            />
            <ToggleRow
              label="Show Quote-to-Invoice Conversion History"
              checked={pdfForm.showConversionHistory}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showConversionHistory: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Enabled Document Types"
          subtitle="Enable or suppress official PDF templates by commercial document type."
        >
          <div className="grid gap-2.5 sm:grid-cols-3">
            {(
              [
                ['quotation', 'Quotations / Estimates'],
                ['invoice', 'Commercial & Exam Invoices'],
                ['receipt', 'Receipts & Sales Receipts'],
                ['deliveryNote', 'Delivery Notes'],
                ['creditNote', 'Credit Notes / Memos'],
                ['purchaseOrder', 'Purchase Orders'],
              ] as const
            ).map(([k, label]) => (
              <ToggleRow
                key={k}
                label={label}
                checked={Boolean(pdfForm.enabledDocuments[k])}
                disabled={!canEdit}
                onChange={v =>
                  setPdfForm({
                    ...pdfForm,
                    enabledDocuments: { ...pdfForm.enabledDocuments, [k]: v },
                  })
                }
              />
            ))}
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'pdfTemplates'}
          onReset={() => setPdfForm(s.pdfTemplates)}
          onSave={() => void onSaveSection('pdfTemplates', pdfForm)}
        />
      </div>
    );
  }

  if (destinationId === 'documents_numbering') {
    const dirty = JSON.stringify(docForm) !== JSON.stringify(s.documentNumbering);
    const activeDesign = normalizeUnifiedDesign(docForm.unifiedDesign);
    const prefixFields: Array<[keyof typeof docForm, string]> = [
      ['invoicePrefix', 'Invoice Identity'],
      ['receiptPrefix', 'Receipt Identity'],
      ['salesReceiptPrefix', 'Sales Receipt Identity'],
      ['quotePrefix', 'Quotation Identity'],
      ['creditNotePrefix', 'Credit Note Identity'],
      ['deliveryNotePrefix', 'Delivery Note Identity'],
      ['purchaseOrderPrefix', 'Purchase Order Identity'],
      ['billPrefix', 'Vendor Bill Identity'],
      ['jobPrefix', 'Production Job Identity'],
      ['posPrefix', 'POS Order Identity'],
    ];

    const platformSamples: Array<{ platform: string; identity: string; scopeHint: string }> = [
      { platform: 'Invoices', identity: docForm.invoicePrefix || 'INV', scopeHint: 'AR Ledger' },
      { platform: 'Receipts', identity: docForm.receiptPrefix || 'RCP', scopeHint: 'Customer Payments' },
      { platform: 'Sales Receipts', identity: docForm.salesReceiptPrefix || 'SR', scopeHint: 'Cash Sales' },
      { platform: 'Quotations / Estimates', identity: docForm.quotePrefix || 'EST', scopeHint: 'Quotes & Estimates' },
      { platform: 'Credit Memos', identity: docForm.creditNotePrefix || 'CM', scopeHint: 'Credit Notes' },
      { platform: 'Delivery Notes', identity: docForm.deliveryNotePrefix || 'DN', scopeHint: 'Dispatch' },
      { platform: 'Purchase Orders', identity: docForm.purchaseOrderPrefix || 'PO', scopeHint: 'Procurement' },
      { platform: 'Vendor Bills', identity: docForm.billPrefix || 'BILL', scopeHint: 'AP Ledger' },
      { platform: 'Printing Jobs', identity: docForm.jobPrefix || 'JOB', scopeHint: 'Press & Exam Floor' },
      { platform: 'POS Orders', identity: docForm.posPrefix || 'POS', scopeHint: 'Retail Counter' },
      { platform: 'Contracts', identity: 'CTR', scopeHint: 'School Retainers' },
      { platform: 'Inventory SKUs', identity: 'PRT', scopeHint: 'RAW / PRT / STN / SRV' },
      { platform: 'Journal Entries', identity: 'JE', scopeHint: 'General Ledger' },
    ];

    return (
      <div className="space-y-5">
        <SectionCard
          title="Unified Numbering System Design"
          subtitle="Define one design code (for example P24-015) once and apply it automatically across every numbering platform while keeping each document's identity prefix."
        >
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="lg:col-span-5 space-y-3">
              <FieldRow
                label="Unified Design Code (Applies to All Platforms)"
                hint="Format generated: {IDENTITY}-{DESIGN}-{SEQUENCE} (leave blank for standard {IDENTITY}-{SEQUENCE})."
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={24}
                    placeholder="e.g. P24-015"
                    className="app-input w-full font-mono uppercase text-sm font-semibold"
                    value={docForm.unifiedDesign || ''}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        unifiedDesign: e.target.value.toUpperCase().replace(/[^A-Z0-9/-]/g, ''),
                      })
                    }
                    onBlur={e =>
                      setDocForm(prev => ({
                        ...prev,
                        unifiedDesign: normalizeUnifiedDesign(e.target.value),
                      }))
                    }
                  />
                  {canEdit && docForm.unifiedDesign && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDocForm({ ...docForm, unifiedDesign: '' })}
                    >
                      Clear
                    </Button>
                  )}
                </div>
              </FieldRow>

              {canEdit && (
                <div className="flex flex-wrap items-center gap-1.5 text-2xs">
                  <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-brand-600 dark:text-brand-400" /> Quick examples:
                  </span>
                  {['P24-015', `FY${String(new Date().getFullYear()).slice(-2)}`, 'HQ-26'].map(sample => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => setDocForm({ ...docForm, unifiedDesign: sample })}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono font-semibold text-slate-700 hover:border-brand-400 hover:text-brand-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-brand-400"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2 pt-1">
                <FieldRow label="Sequence Zero Padding (Digits)">
                  <input
                    type="number"
                    min={3}
                    max={8}
                    className="app-input w-full font-mono tabular-nums"
                    value={docForm.zeroPadding}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        zeroPadding: Math.min(8, Math.max(3, Number(e.target.value) || 4)),
                      })
                    }
                  />
                </FieldRow>
                <FieldRow label="Default Quote Validity (Days)">
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className="app-input w-full font-mono tabular-nums"
                    value={docForm.quoteValidityDays}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        quoteValidityDays: Math.min(365, Math.max(1, Number(e.target.value) || 30)),
                      })
                    }
                  />
                </FieldRow>
              </div>

              <div className="pt-1">
                <ToggleRow
                  label="Enable QR Authenticity Verification"
                  checked={docForm.enableQrVerification}
                  disabled={!canEdit}
                  onChange={v => setDocForm({ ...docForm, enableQrVerification: v })}
                />
              </div>
            </div>

            <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                  <Layers className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                  <span>Live Cross-Platform Numbering Preview</span>
                </div>
                <StatusBadge tone={activeDesign ? 'info' : 'neutral'}>
                  {activeDesign ? `Design: ${activeDesign}` : 'Standard Prefix Mode'}
                </StatusBadge>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {platformSamples.map(item => (
                  <div
                    key={item.platform}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs dark:border-white/[0.08] dark:bg-slate-900/80"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-800 dark:text-slate-200">
                        {item.platform}
                      </div>
                      <div className="truncate text-2xs text-slate-500 dark:text-slate-400">
                        {item.scopeHint}
                      </div>
                    </div>
                    <code className="shrink-0 font-mono text-xs font-bold text-brand-700 dark:text-brand-300">
                      {formatUnifiedDocumentNumber(
                        item.identity,
                        activeDesign,
                        1,
                        docForm.zeroPadding
                      )}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="Document Type Identity Prefixes"
          subtitle="Short identity codes prepended before the unified design on each platform (for example INV for Invoices, RCP for Receipts)."
        >
          <div className="grid gap-3 sm:grid-cols-5">
            {prefixFields.map(([k, label]) => (
              <FieldRow key={k} label={label}>
                <input
                  type="text"
                  maxLength={12}
                  className="app-input w-full font-mono uppercase"
                  value={String(docForm[k])}
                  disabled={!canEdit}
                  onChange={e =>
                    setDocForm({ ...docForm, [k]: e.target.value.toUpperCase() })
                  }
                />
              </FieldRow>
            ))}
          </div>
        </SectionCard>

        <SectionCard
          title="Document Terminology Labels"
          subtitle="Customize customer-facing headings without altering accounting semantics."
        >
          <div className="grid gap-4 sm:grid-cols-4">
            <FieldRow label="Quotation Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.quoteLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      quoteLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Invoice Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.invoiceLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      invoiceLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Receipt Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.receiptLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      receiptLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Delivery Note Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.deliveryNoteLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      deliveryNoteLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'documentNumbering'}
          onReset={() => setDocForm(s.documentNumbering)}
          onSave={() => void onSaveSection('documentNumbering', docForm)}
        />
      </div>
    );
  }

  if (destinationId === 'notifications') {
    const dirty = JSON.stringify(notifForm) !== JSON.stringify(s.notifications);
    return (
      <div className="space-y-5">
        <SectionCard
          title="Notification Channels & Sender Identity"
          subtitle="Configures outbound email, SMS, and WhatsApp channels plus automated quiet hours."
        >
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="Email Notifications"
              checked={notifForm.enableEmailNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableEmailNotifications: v })}
            />
            <ToggleRow
              label="SMS Notifications"
              checked={notifForm.enableSmsNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableSmsNotifications: v })}
            />
            <ToggleRow
              label="WhatsApp Business Messaging"
              checked={notifForm.enableWhatsAppNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableWhatsAppNotifications: v })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Sender Display Name">
              <input
                type="text"
                className="app-input w-full"
                value={notifForm.senderName}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, senderName: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Sender Email">
              <input
                type="email"
                className="app-input w-full"
                value={notifForm.senderEmail}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, senderEmail: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="WhatsApp Business Number">
              <input
                type="text"
                className="app-input w-full font-mono"
                value={notifForm.whatsappBusinessNumber}
                disabled={!canEdit}
                onChange={e =>
                  setNotifForm({ ...notifForm, whatsappBusinessNumber: e.target.value })
                }
              />
            </FieldRow>
            <FieldRow label="Quiet Hours Start">
              <input
                type="time"
                className="app-input w-full font-mono"
                value={notifForm.quietHoursStart}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, quietHoursStart: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Quiet Hours End">
              <input
                type="time"
                className="app-input w-full font-mono"
                value={notifForm.quietHoursEnd}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, quietHoursEnd: e.target.value })}
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionCard
          title="Automated Event Triggers"
          subtitle="Choose which ERP business events automatically queue customer or internal notifications."
        >
          <div className="grid gap-2.5 sm:grid-cols-2">
            {(
              [
                ['invoice_issued', 'Invoice Issued to Customer'],
                ['payment_received', 'Payment / Receipt Confirmed'],
                ['invoice_overdue', 'Overdue Invoice Reminder'],
                ['quote_sent', 'Quotation Dispatched'],
                ['job_ready', 'Print Job Ready for Pickup / Delivery'],
                ['approval_required', 'Financial Approval Required'],
                ['low_stock_alert', 'Inventory Below Reorder Point'],
                ['daily_digest', 'Daily Executive Financial Digest'],
              ] as const
            ).map(([k, label]) => (
              <ToggleRow
                key={k}
                label={label}
                checked={Boolean(notifForm.eventTriggers[k])}
                disabled={!canEdit}
                onChange={v =>
                  setNotifForm({
                    ...notifForm,
                    eventTriggers: { ...notifForm.eventTriggers, [k]: v },
                  })
                }
              />
            ))}
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'notifications'}
          onReset={() => setNotifForm(s.notifications)}
          onSave={() => void onSaveSection('notifications', notifForm)}
        />

        <SectionCard
          title="Message Templates (communication_templates)"
          subtitle="Reusable SMS, WhatsApp, and Email templates shared with the Communications Inbox."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('communications-inbox')}
            >
              Open Communications Inbox
            </Button>
          }
        >
          {canEdit && (
            <form
              onSubmit={async e => {
                e.preventDefault();
                if (!tplName.trim() || !tplBody.trim()) {
                  triggerShortcutNotice('Template name and body are required', 'error');
                  return;
                }
                setSavingTpl(true);
                try {
                  await commsApi.createTemplate({
                    name: tplName.trim(),
                    channel: tplChannel,
                    body: tplBody.trim(),
                  });
                  setTplName('');
                  setTplBody('');
                  triggerShortcutNotice('Notification template saved');
                  await loadTemplates();
                } catch (err: any) {
                  triggerShortcutNotice(err?.message || 'Failed to save template', 'error');
                } finally {
                  setSavingTpl(false);
                }
              }}
              className="grid gap-3 rounded-md border border-slate-200/80 bg-slate-50/60 p-3 sm:grid-cols-4 dark:border-white/10 dark:bg-white/[0.02]"
            >
              <FieldRow label="Template Name" required>
                <input
                  type="text"
                  className="app-input w-full"
                  placeholder="e.g. Payment Confirmation"
                  value={tplName}
                  onChange={e => setTplName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Channel">
                <select
                  className="app-input w-full"
                  value={tplChannel}
                  onChange={e => setTplChannel(e.target.value as any)}
                >
                  <option value="sms">SMS</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </select>
              </FieldRow>
              <FieldRow label="Body" required className="sm:col-span-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    className="app-input w-full"
                    placeholder="Hello {{customer}}, your invoice {{number}} is ready."
                    value={tplBody}
                    onChange={e => setTplBody(e.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={savingTpl}
                    icon={<Plus className="h-3.5 w-3.5" />}
                  >
                    Add
                  </Button>
                </div>
              </FieldRow>
            </form>
          )}

          {templates.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No message templates configured yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Channel</th>
                    <th>Body</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map(t => (
                    <tr key={t.id}>
                      <td className="font-semibold text-xs">{t.name}</td>
                      <td>
                        <StatusBadge tone="neutral">{t.channel}</StatusBadge>
                      </td>
                      <td className="max-w-md truncate text-xs text-slate-600 dark:text-slate-300">
                        {t.body}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      </div>
    );
  }

  // Destination 22: integrations
  const intDirty = JSON.stringify(intForm) !== JSON.stringify(s.integrations);
  return (
    <div className="space-y-5">
      <SectionCard
        title="External Service Routing & Environment Connectors"
        subtitle="Secrets remain strictly server-side in environment variables; only non-secret routing parameters are stored here."
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge tone={payload.environmentStatus.twilioConfigured ? 'success' : 'neutral'}>
              Twilio {payload.environmentStatus.twilioConfigured ? 'Ready' : 'Env Unset'}
            </StatusBadge>
            <StatusBadge tone={payload.environmentStatus.simplefinConfigured ? 'success' : 'neutral'}>
              Bank Feed {payload.environmentStatus.simplefinConfigured ? 'Ready' : 'Manual'}
            </StatusBadge>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label="SMS Provider">
            <select
              className="app-input w-full"
              value={intForm.smsProvider}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smsProvider: e.target.value as any })}
            >
              <option value="twilio">Twilio</option>
              <option value="disabled">Disabled</option>
            </select>
          </FieldRow>
          <FieldRow label="Bank Feed Provider">
            <select
              className="app-input w-full"
              value={intForm.bankFeedProvider}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, bankFeedProvider: e.target.value as any })}
            >
              <option value="manual">Manual CSV / OFX Import</option>
              <option value="simplefin">SimpleFIN Bridge</option>
              <option value="ofx">OFX Direct Connect</option>
            </select>
          </FieldRow>
          <FieldRow label="SMTP Host">
            <input
              type="text"
              placeholder="smtp.mailprovider.com"
              className="app-input w-full font-mono"
              value={intForm.smtpHost}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpHost: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="SMTP Port">
            <input
              type="number"
              className="app-input w-full font-mono tabular-nums"
              value={intForm.smtpPort}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpPort: Number(e.target.value) || 587 })}
            />
          </FieldRow>
          <FieldRow label="SMTP From Address">
            <input
              type="email"
              className="app-input w-full"
              value={intForm.smtpFrom}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpFrom: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="Outbound Webhook URL">
            <input
              type="url"
              placeholder="https://hooks.example.com/erp"
              className="app-input w-full font-mono"
              value={intForm.webhookUrl}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, webhookUrl: e.target.value })}
            />
          </FieldRow>
        </div>
        <ToggleRow
          label="Enable REST Integration Registry & Secret Rotation"
          checked={intForm.apiAccessEnabled}
          disabled={!canEdit}
          onChange={v => setIntForm({ ...intForm, apiAccessEnabled: v })}
        />
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={intDirty}
        saving={savingSection === 'integrations'}
        onReset={() => setIntForm(s.integrations)}
        onSave={() => void onSaveSection('integrations', intForm)}
      />

      <IntegrationManager />
    </div>
  );
};
