import React, { useEffect, useState } from 'react';
import { Percent, Plus } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { taxApi, ApiTaxCode } from '../../../services/taxApi';
import { PAYMENT_TERMS_OPTIONS } from '../../../shared/settingsSchema';
import { Button, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const SalesAndCustomerPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const { setCurrentView, triggerShortcutNotice } = useAccounting();
  const s = payload.settings;

  const [posForm, setPosForm] = useState(s.salesPos);
  const [custForm, setCustForm] = useState(s.customersSuppliers);
  const [discForm, setDiscForm] = useState(s.discountsTax);
  const [polForm, setPolForm] = useState(s.transactionPolicies);

  const [taxCodes, setTaxCodes] = useState<ApiTaxCode[]>([]);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newRate, setNewRate] = useState('');
  const [newJur, setNewJur] = useState('National');
  const [taxBusy, setTaxBusy] = useState(false);

  useEffect(() => {
    setPosForm(s.salesPos);
    setCustForm(s.customersSuppliers);
    setDiscForm(s.discountsTax);
    setPolForm(s.transactionPolicies);
  }, [s.salesPos, s.customersSuppliers, s.discountsTax, s.transactionPolicies]);

  useEffect(() => {
    if (destinationId === 'discount_pricing_rules') {
      taxApi.listCodes().then(setTaxCodes).catch(() => {});
    }
  }, [destinationId]);

  if (destinationId === 'sales_pos') {
    const dirty = JSON.stringify(posForm) !== JSON.stringify(s.salesPos);
    return (
      <div className="space-y-5">
        <SectionCard
          title="POS Counter Defaults & Checkout Behaviour"
          subtitle="Applied directly inside the Point-of-Sale register and enforced server-side on checkout."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Default Walk-In Customer Name">
              <input
                type="text"
                className="app-input w-full"
                value={posForm.defaultWalkInName}
                disabled={!canEdit}
                onChange={e => setPosForm({ ...posForm, defaultWalkInName: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Default Receipt Copies">
              <input
                type="number"
                min={1}
                max={5}
                className="app-input w-full font-mono tabular-nums"
                value={posForm.defaultReceiptCopies}
                disabled={!canEdit}
                onChange={e =>
                  setPosForm({
                    ...posForm,
                    defaultReceiptCopies: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                  })
                }
              />
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Allow Split Tender Payments"
              description="Permit combining Cash, Mobile Money, Card, and Bank Transfer on a single POS receipt."
              checked={posForm.allowSplitPayments}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, allowSplitPayments: v })}
            />
            <ToggleRow
              label="Default Send WhatsApp Receipt"
              description="Pre-check WhatsApp receipt dispatch option when phone number is present."
              checked={posForm.defaultSendWhatsAppReceipt}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, defaultSendWhatsAppReceipt: v })}
            />
            <ToggleRow
              label="Auto-Print Thermal/PDF Receipt After Sale"
              description="Open printable receipt dialog immediately once POS checkout commits."
              checked={posForm.autoPrintReceipt}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, autoPrintReceipt: v })}
            />
            <ToggleRow
              label="Barcode Scan Auto-Adds to Cart"
              description="Increment item quantity immediately on barcode match without modal prompt."
              checked={posForm.barcodeScanAutoAdd}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, barcodeScanAutoAdd: v })}
            />
            <ToggleRow
              label="Require Open Cashier Shift for POS"
              description="Block POS checkout unless the cashier has an active open shift register."
              checked={posForm.requireShiftOpenForPos}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, requireShiftOpenForPos: v })}
            />
            <ToggleRow
              label="Allow Unit Price Override in POS"
              description="Permit cashiers to adjust catalog unit selling prices on counter lines."
              checked={posForm.allowPriceOverrideInPos}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, allowPriceOverrideInPos: v })}
            />
            <ToggleRow
              label="Allow Discount Override in POS"
              description="Permit manual promo or discount adjustments within configured role caps."
              checked={posForm.allowDiscountOverrideInPos}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, allowDiscountOverrideInPos: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Item Pictures & POS Visual Catalog"
          subtitle="Choose whether item pictures appear only on POS, in both POS and Inventory, or stay hidden."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow
              label="Where to Show Item Pictures"
              hint="Switch between showing pictures only on POS counter cards or across Inventory too."
            >
              <select
                aria-label="Where to Show Item Pictures"
                className="app-input w-full"
                value={posForm.itemPictureDisplayMode ?? 'pos_and_inventory'}
                disabled={!canEdit}
                onChange={e =>
                  setPosForm(prev => ({
                    ...prev,
                    itemPictureDisplayMode: e.target.value as any,
                  }))
                }
              >
                <option value="pos_only">POS Only (hide in Inventory)</option>
                <option value="pos_and_inventory">Both POS &amp; Inventory</option>
                <option value="inventory_only">Inventory Only (hide in POS)</option>
                <option value="hidden">Hide Pictures Everywhere</option>
              </select>
            </FieldRow>

            <FieldRow
              label="POS Catalog Picture Style"
              hint="Choose compact thumbnails beside names or visual top banners on POS tiles."
            >
              <select
                aria-label="POS Catalog Picture Style"
                className="app-input w-full"
                value={posForm.posPictureLayout ?? 'thumbnail'}
                disabled={!canEdit}
                onChange={e =>
                  setPosForm(prev => ({
                    ...prev,
                    posPictureLayout: e.target.value as any,
                  }))
                }
              >
                <option value="thumbnail">Compact Thumbnail (next to title)</option>
                <option value="card_banner">Visual Card Header (top image banner)</option>
              </select>
            </FieldRow>

            <FieldRow
              label="Items per Row on POS"
              hint="Number of catalog item cards displayed per row on desktop screens."
            >
              <select
                aria-label="Items per Row on POS"
                className="app-input w-full font-mono tabular-nums"
                value={String(posForm.posItemsPerRow ?? 3)}
                disabled={!canEdit}
                onChange={e =>
                  setPosForm(prev => ({
                    ...prev,
                    posItemsPerRow: Math.max(2, Math.min(6, Number(e.target.value) || 3)),
                  }))
                }
              >
                <option value="2">2 items per row</option>
                <option value="3">3 items per row</option>
                <option value="4">4 items per row</option>
                <option value="5">5 items per row</option>
                <option value="6">6 items per row</option>
              </select>
            </FieldRow>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="Show Missing Picture Placeholder"
              description="Show a subtle fallback icon frame for items without an uploaded picture."
              checked={Boolean(posForm.showMissingPicturePlaceholder)}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, showMissingPicturePlaceholder: v })}
            />
            <ToggleRow
              label="Auto-Optimize Uploaded Pictures"
              description="Automatically resize oversized product photos before saving for fast POS loading."
              checked={posForm.autoOptimizeItemPictures !== false}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, autoOptimizeItemPictures: v })}
            />
            <ToggleRow
              label="Show Pictures in POS Variant Picker"
              description="Display the item picture inside the variant selection popup on POS."
              checked={posForm.showPicturesInPosVariantPicker !== false}
              disabled={!canEdit}
              onChange={v => setPosForm({ ...posForm, showPicturesInPosVariantPicker: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'salesPos'}
          onReset={() => setPosForm(s.salesPos)}
          onSave={() => void onSaveSection('salesPos', posForm)}
        />
      </div>
    );
  }

  if (destinationId === 'customers_suppliers') {
    const dirty = JSON.stringify(custForm) !== JSON.stringify(s.customersSuppliers);
    return (
      <div className="space-y-5">
        <SectionCard
          title="Customer & Supplier Account Defaults"
          subtitle="Pre-populated when onboarding new customers, school parent organizations, and trade suppliers."
        >
          <div className="grid gap-4 sm:grid-cols-4">
            <FieldRow label="Default Credit Limit">
              <input
                type="number"
                min={0}
                step="0.01"
                className="app-input w-full font-mono tabular-nums"
                value={custForm.defaultCustomerCreditLimit}
                disabled={!canEdit}
                onChange={e =>
                  setCustForm({
                    ...custForm,
                    defaultCustomerCreditLimit: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Customer Terms">
              <select
                className="app-input w-full"
                value={custForm.defaultCustomerTerms}
                disabled={!canEdit}
                onChange={e => setCustForm({ ...custForm, defaultCustomerTerms: e.target.value })}
              >
                {PAYMENT_TERMS_OPTIONS.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="SIG / Pay Forward Interest (% p.a.)">
              <input
                type="number"
                min={0}
                max={100}
                step="0.01"
                className="app-input w-full font-mono tabular-nums"
                value={custForm.sigDefaultAnnualInterestPct ?? 20}
                disabled={!canEdit}
                onChange={e =>
                  setCustForm({
                    ...custForm,
                    sigDefaultAnnualInterestPct: Math.max(
                      0,
                      Math.min(100, Number(e.target.value) || 0)
                    ),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Supplier Terms">
              <select
                className="app-input w-full"
                value={custForm.defaultSupplierTerms}
                disabled={!canEdit}
                onChange={e => setCustForm({ ...custForm, defaultSupplierTerms: e.target.value })}
              >
                {PAYMENT_TERMS_OPTIONS.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="Default Classification">
              <select
                className="app-input w-full"
                value={custForm.defaultCustomerClassification}
                disabled={!canEdit}
                onChange={e =>
                  setCustForm({
                    ...custForm,
                    defaultCustomerClassification: e.target.value as any,
                  })
                }
              >
                <option value="individual">Individual</option>
                <option value="retail">Retail Walk-In</option>
                <option value="school">School / Institution</option>
                <option value="corporate">Corporate Account</option>
                <option value="wholesale">Wholesale</option>
                <option value="government">Government Agency</option>
                <option value="ngo">NGO / Non-Profit</option>
                <option value="reseller">Reseller</option>
              </select>
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Enforce Customer Credit Limit on Credit Sales"
              description="Block invoices or On-Account POS orders that push AR balance above credit limit."
              checked={custForm.enforceCreditLimitOnInvoices}
              disabled={!canEdit}
              onChange={v => setCustForm({ ...custForm, enforceCreditLimitOnInvoices: v })}
            />
            <ToggleRow
              label="Allow School Parent / Department Split Billing"
              description="Enable consolidated statements & sub-department allocation for school groups."
              checked={custForm.allowSchoolDepartmentSplitBilling}
              disabled={!canEdit}
              onChange={v => setCustForm({ ...custForm, allowSchoolDepartmentSplitBilling: v })}
            />
            <ToggleRow
              label="Auto-Provision Customer Spend-Only Wallet"
              description="Automatically create a non-withdrawable wallet ledger account on new customer setup."
              checked={custForm.autoCreateCustomerWallet}
              disabled={!canEdit}
              onChange={v => setCustForm({ ...custForm, autoCreateCustomerWallet: v })}
            />
            <ToggleRow
              label="Require Supplier Tax / TPIN on New Vendors"
              description="Enforce capturing vendor tax identification before posting vendor bills."
              checked={custForm.requireSupplierTaxId}
              disabled={!canEdit}
              onChange={v => setCustForm({ ...custForm, requireSupplierTaxId: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'customersSuppliers'}
          onReset={() => setCustForm(s.customersSuppliers)}
          onSave={() => void onSaveSection('customersSuppliers', custForm)}
        />
      </div>
    );
  }

  if (destinationId === 'discount_pricing_rules') {
    const dirty = JSON.stringify(discForm) !== JSON.stringify(s.discountsTax);
    const createTaxCode = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!newCode.trim() || !newName.trim() || !newRate) return;
      setTaxBusy(true);
      try {
        await taxApi.createCode({
          code: newCode.trim().toUpperCase(),
          name: newName.trim(),
          rate: Number(newRate),
          jurisdiction: newJur.trim() || 'National',
        });
        setNewCode('');
        setNewName('');
        setNewRate('');
        setNewJur('National');
        triggerShortcutNotice('Tax code registered');
        setTaxCodes(await taxApi.listCodes());
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to add tax code', 'error');
      } finally {
        setTaxBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Tax Calculation Defaults"
          subtitle="Central default sales/VAT rate, default tax code, and inclusive/exclusive calculation mode."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('tax-codes')}
              icon={<Percent className="h-3.5 w-3.5" />}
            >
              Open Full Tax Register
            </Button>
          }
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Default Sales / VAT Rate (%)">
              <input
                type="number"
                step="0.01"
                min={0}
                max={100}
                className="app-input w-full font-mono tabular-nums"
                value={discForm.salesTaxRate}
                disabled={!canEdit}
                onChange={e =>
                  setDiscForm({ ...discForm, salesTaxRate: Math.max(0, Number(e.target.value) || 0) })
                }
              />
            </FieldRow>
            <FieldRow label="Default Tax Code">
              <select
                className="app-input w-full font-mono"
                value={discForm.defaultTaxCode}
                disabled={!canEdit}
                onChange={e => setDiscForm({ ...discForm, defaultTaxCode: e.target.value })}
              >
                <option value="">— Company Default Rate —</option>
                {taxCodes.map(tc => (
                  <option key={tc.id} value={tc.code}>
                    {tc.code} · {tc.name} ({tc.rate}%)
                  </option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="Tax Calculation Mode">
              <select
                className="app-input w-full"
                value={discForm.taxCalculationMode}
                disabled={!canEdit}
                onChange={e =>
                  setDiscForm({
                    ...discForm,
                    taxCalculationMode: e.target.value as 'exclusive' | 'inclusive',
                  })
                }
              >
                <option value="exclusive">Tax Exclusive (added on top)</option>
                <option value="inclusive">Tax Inclusive (extracted from price)</option>
              </select>
            </FieldRow>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-slate-300">
            Discount caps, stacking rules, promotion compatibility, manual price overrides, and margin floors are governed centrally under{' '}
            <strong className="font-semibold text-slate-900 dark:text-white">
              05 · Pricing &amp; Profitability → 17 · Pricing Policies
            </strong>{' '}
            to prevent duplicate configuration.
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'discountsTax'}
          onReset={() => setDiscForm(s.discountsTax)}
          onSave={() =>
            void onSaveSection('discountsTax', {
              salesTaxRate: discForm.salesTaxRate,
              defaultTaxCode: discForm.defaultTaxCode,
              taxCalculationMode: discForm.taxCalculationMode,
            })
          }
        />

        <SectionCard
          title="Jurisdiction Tax Codes"
          subtitle="Reusable tax codes available across invoices, bills, and POS items."
        >
          {canEdit && (
            <form onSubmit={createTaxCode} className="grid gap-3 sm:grid-cols-6 items-end">
              <FieldRow label="Code">
                <input
                  type="text"
                  placeholder="VAT16"
                  className="app-input w-full font-mono uppercase"
                  value={newCode}
                  onChange={e => setNewCode(e.target.value.toUpperCase())}
                />
              </FieldRow>
              <FieldRow label="Description" className="sm:col-span-2">
                <input
                  type="text"
                  placeholder="Standard VAT 16.5%"
                  className="app-input w-full"
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Jurisdiction">
                <input
                  type="text"
                  placeholder="National"
                  className="app-input w-full"
                  value={newJur}
                  onChange={e => setNewJur(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Rate (%)">
                <input
                  type="number"
                  step="0.01"
                  placeholder="16.5"
                  className="app-input w-full font-mono tabular-nums"
                  value={newRate}
                  onChange={e => setNewRate(e.target.value)}
                />
              </FieldRow>
              <Button type="submit" variant="secondary" size="sm" loading={taxBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Add Tax Code
              </Button>
            </form>
          )}
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Jurisdiction</th>
                    <th>Rate</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {taxCodes.map(tc => (
                    <tr key={tc.id}>
                      <td className="font-mono font-semibold">{tc.code}</td>
                      <td>{tc.name}</td>
                      <td className="text-slate-500">{tc.jurisdiction || 'General'}</td>
                      <td className="font-mono tabular-nums">{tc.rate}%</td>
                      <td>
                        <StatusBadge tone={tc.is_active ? 'success' : 'neutral'}>
                          {tc.is_active ? 'Active' : 'Inactive'}
                        </StatusBadge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  // Destination 11: transaction_policies
  const polDirty = JSON.stringify(polForm) !== JSON.stringify(s.transactionPolicies);
  return (
    <div className="space-y-5">
      <SectionCard
        title="Sales, Allocation, Refund & Reversal Policies"
        subtitle="Governs credit sales, customer payment allocation order, and cancellation/refund windows."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label="Customer Payment Allocation Order">
            <select
              className="app-input w-full"
              value={polForm.paymentAllocationOrder}
              disabled={!canEdit}
              onChange={e =>
                setPolForm({
                  ...polForm,
                  paymentAllocationOrder: e.target.value as any,
                })
              }
            >
              <option value="oldest_first">Oldest Open Invoice First (FIFO)</option>
              <option value="largest_first">Largest Balance Due First</option>
              <option value="manual">Manual Invoice Selection</option>
            </select>
          </FieldRow>
          <FieldRow label="Refund Window (Days)">
            <input
              type="number"
              min={0}
              max={365}
              className="app-input w-full font-mono tabular-nums"
              value={polForm.refundWindowDays}
              disabled={!canEdit}
              onChange={e =>
                setPolForm({ ...polForm, refundWindowDays: Math.max(0, Number(e.target.value) || 0) })
              }
            />
          </FieldRow>
          <FieldRow label="Void / Reversal Window (Days)">
            <input
              type="number"
              min={0}
              max={365}
              className="app-input w-full font-mono tabular-nums"
              value={polForm.voidWindowDays}
              disabled={!canEdit}
              onChange={e =>
                setPolForm({ ...polForm, voidWindowDays: Math.max(0, Number(e.target.value) || 0) })
              }
            />
          </FieldRow>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Allow Credit Sales (Invoices on Terms)"
            checked={polForm.allowCreditSales}
            disabled={!canEdit}
            onChange={v => setPolForm({ ...polForm, allowCreditSales: v })}
          />
          <ToggleRow
            label="Allow Cancelling Unpaid Invoices Before Payment"
            checked={polForm.allowInvoiceCancellationBeforePayment}
            disabled={!canEdit}
            onChange={v => setPolForm({ ...polForm, allowInvoiceCancellationBeforePayment: v })}
          />
          <ToggleRow
            label="Require Approval for Cash/Wallet Refunds"
            checked={polForm.requireApprovalForRefunds}
            disabled={!canEdit}
            onChange={v => setPolForm({ ...polForm, requireApprovalForRefunds: v })}
          />
          <ToggleRow
            label="Require Written Audit Reason on Journal Reversals"
            checked={polForm.requireReasonOnReversal}
            disabled={!canEdit}
            onChange={v => setPolForm({ ...polForm, requireReasonOnReversal: v })}
          />
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={polDirty}
        saving={savingSection === 'transactionPolicies'}
        onReset={() => setPolForm(s.transactionPolicies)}
        onSave={() => void onSaveSection('transactionPolicies', polForm)}
      />

      <SectionCard
        title="Defective Product Exchanges (Separate Policy)"
        subtitle="Genuine product defects and supply errors follow a strict 14-day post-delivery replacement workflow — separate from refunds, credit notes, or commercial voids."
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setCurrentView('sales-exchanges')}
          >
            Open Sales Exchanges &amp; Reasons
          </Button>
        }
      >
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Exchange eligibility reasons, the 14-day delivery-based deadline, late exception approvals, and replacement job tracking are managed directly inside the Sales Exchanges module.
        </p>
      </SectionCard>
    </div>
  );
};
