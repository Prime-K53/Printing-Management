import React, { useState, useMemo } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { ModalHeader, ModalShell } from '../common/ui';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import type { ContractAssessmentMilestone } from '../../types/accounting';
import {
  ArrowLeft,
  FileSpreadsheet,
  Send,
  Plus,
  CheckCircle2,
  Clock,
  Landmark,
  BookOpen,
  Copy,
  X,
  TrendingUp,
  SlidersHorizontal,
  Calendar,
  Eye,
  FileText,
  Paperclip,
  Upload,
  Pencil,
  DollarSign,
  Ban,
  Repeat,
  Play,
  Trash2,
  ClipboardCheck,
  Undo2,
  CalendarDays,
  ReceiptText,
  AlertCircle,
  Loader2,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Download,
} from 'lucide-react';

export const NewContractModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onOpenCreated?: (created: any) => void;
  onPreviewContract?: (created: any) => void;
}> = ({ open, onClose, onOpenCreated, onPreviewContract }) => {
  const {
    companyProfile,
    customers,
    accounts,
    inventoryItems,
    addPrintingContract,
    getRawUsageUnitCost,
    triggerShortcutNotice,
    showTransactionSuccess,
  } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const customerById = useMemo(() => new Map(customers.map(c => [String(c.id), c])), [customers]);
  const bankAccounts = useMemo(() => accounts.filter(a => a.type === 'Bank'), [accounts]);
  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );
  const defaultPaperId =
    rawMaterials.find(r => (r.usageUnit || '').toLowerCase().includes('sheet'))?.id ||
    rawMaterials[0]?.id ||
    '';
  const defaultTonerId =
    rawMaterials.find(
      r => r.id !== defaultPaperId && (r.usageUnit || '').toLowerCase().includes('impression')
    )?.id ||
    rawMaterials.find(r => r.id !== defaultPaperId)?.id ||
    '';

  const [schoolCustomerId, setSchoolCustomerId] = useState(
    customers.find(c => c.customerType === 'school')?.id || customers[0]?.id || ''
  );
  const {
    branches: contractCustomerBranches,
    branchId: contractBranchId,
    setBranchId: setContractBranchId,
    selectedBranch: selectedContractBranch,
    loading: contractBranchesLoading,
  } = useCustomerBranches(open ? schoolCustomerId : '');
  const [title, setTitle] = useState('2026 School Term Examination Printing Retainer');
  const [academicYear, setAcademicYear] = useState('2026');
  const [startDate, setStartDate] = useState(new Date().toISOString().split('T')[0]);
  // Default to the academic year-end (15 Dec) of the start year, rolling to
  // the next year when today is already past it — a fixed date here would
  // eventually make the form born-invalid (end before start).
  const [endDate, setEndDate] = useState(() => {
    const now = new Date();
    const year = now.getMonth() === 11 && now.getDate() > 15 ? now.getFullYear() + 1 : now.getFullYear();
    return `${year}-12-15`;
  });
  const [draftPaperItemId, setDraftPaperItemId] = useState<string>(defaultPaperId);
  const [draftTonerItemId, setDraftTonerItemId] = useState<string>(defaultTonerId);
  const [contractSubmitError, setContractSubmitError] = useState<string | null>(null);
  const [contractSubmitting, setContractSubmitting] = useState(false);

  const [depositBankAccountId, setDepositBankAccountId] = useState('');
  const [contractNotes, setContractNotes] = useState('');

  // Sync async defaults once customers, bankAccounts, or rawMaterials finish loading
  React.useEffect(() => {
    if ((!schoolCustomerId || !customers.some(c => c.id === schoolCustomerId)) && customers.length > 0) {
      const firstSchool = customers.find(c => c.customerType === 'school') || customers[0];
      if (firstSchool) setSchoolCustomerId(firstSchool.id);
    }
  }, [customers, schoolCustomerId]);

  React.useEffect(() => {
    if ((!draftPaperItemId || !rawMaterials.some(r => r.id === draftPaperItemId)) && defaultPaperId) {
      setDraftPaperItemId(defaultPaperId);
    }
    if ((!draftTonerItemId || !rawMaterials.some(r => r.id === draftTonerItemId)) && defaultTonerId) {
      setDraftTonerItemId(defaultTonerId);
    }
  }, [rawMaterials, defaultPaperId, defaultTonerId, draftPaperItemId, draftTonerItemId]);

  // Extended new-contract form — Commercials & Period uses Examination Batch
  // Planner's Class Examination Packs structure where each row is an assessment
  // and number of learners comes from Expected candidates.
  type DraftContractAssessmentRow = {
    id: string;
    className: string;
    pricePerLearner: number;
    sheetsPerLearner: number;
    printedPagesPerLearner: number;
  };
  const newAssessmentRow = (over: Partial<DraftContractAssessmentRow> = {}): DraftContractAssessmentRow => ({
    id: `ca-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    className: '',
    pricePerLearner: 12.0,
    sheetsPerLearner: 10,
    printedPagesPerLearner: 18,
    ...over,
  });
  const [schoolZone, setSchoolZone] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [expectedCandidates, setExpectedCandidates] = useState<number>(0);
  const [sittings, setSittings] = useState('Once Off');
  const [pricingModel, setPricingModel] = useState<'' | 'per_candidate'>('');
  const [chargePerCandidate, setChargePerCandidate] = useState<number>(0);
  const [taxHandling, setTaxHandling] = useState('');
  const [discount, setDiscount] = useState('');
  const [urgentFee, setUrgentFee] = useState('');
  const [pricingNotes, setPricingNotes] = useState('');
  const [assessmentRows, setAssessmentRows] = useState<DraftContractAssessmentRow[]>([
    newAssessmentRow({
      id: 'ca-default-1',
      className: 'Assessment 1 — Term 1 Mid-Term',
      pricePerLearner: 12.0,
      sheetsPerLearner: 12,
      printedPagesPerLearner: 22,
    }),
    newAssessmentRow({
      id: 'ca-default-2',
      className: 'Assessment 2 — Term 1 End-of-Term',
      pricePerLearner: 12.0,
      sheetsPerLearner: 14,
      printedPagesPerLearner: 26,
    }),
  ]);
  const [paperSize, setPaperSize] = useState('');
  const [paperType, setPaperType] = useState('');
  const [paperWeight, setPaperWeight] = useState('');
  const [colour, setColour] = useState('');
  const [sides, setSides] = useState('');
  const [orientation, setOrientation] = useState('');
  const [pagesPerCopy, setPagesPerCopy] = useState<number>(0);
  const [copies, setCopies] = useState<number>(0);
  const [finishing, setFinishing] = useState('');
  const [packaging, setPackaging] = useState('');
  const [specNotes, setSpecNotes] = useState('');
  const [deliveryMethod, setDeliveryMethod] = useState('');
  const [deliveryTimeline, setDeliveryTimeline] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryPackaging, setDeliveryPackaging] = useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');
  const [generalTerms, setGeneralTerms] = useState('');

  const learnersPerAssessment = Math.max(0, Math.trunc(Number(expectedCandidates) || 0));
  const rowBillingAmount = (row: DraftContractAssessmentRow) =>
    Math.round(learnersPerAssessment * Math.max(0, Number(row.pricePerLearner) || 0) * 100) / 100;
  const contractTotal = assessmentRows.reduce((s, row) => s + rowBillingAmount(row), 0);
  const candidateTotal =
    pricingModel === 'per_candidate'
      ? Math.round(learnersPerAssessment * Math.max(0, Number(chargePerCandidate) || 0) * 100) / 100
      : 0;
  const effectiveContractTotal = candidateTotal > 0 ? candidateTotal : contractTotal;
  const assessmentRowsValid =
    assessmentRows.length >= 2 &&
    assessmentRows.length <= 5 &&
    assessmentRows.every(r => r.className.trim().length > 0);

  const defaultAssessmentRows = (): DraftContractAssessmentRow[] => [
    newAssessmentRow({
      id: 'ca-default-1',
      className: 'Assessment 1 — Term 1 Mid-Term',
      pricePerLearner: 12.0,
      sheetsPerLearner: 12,
      printedPagesPerLearner: 22,
    }),
    newAssessmentRow({
      id: 'ca-default-2',
      className: 'Assessment 2 — Term 1 End-of-Term',
      pricePerLearner: 12.0,
      sheetsPerLearner: 14,
      printedPagesPerLearner: 26,
    }),
  ];

  const resetNewContractForm = () => {
    setSchoolCustomerId(customers.find(c => c.customerType === 'school')?.id || customers[0]?.id || '');
    setTitle('2026 School Term Examination Printing Retainer');
    setAcademicYear('2026');
    setStartDate(new Date().toISOString().split('T')[0]);
    setEndDate('2026-12-15');
    setDraftPaperItemId(defaultPaperId);
    setDraftTonerItemId(defaultTonerId);
    setContractSubmitError(null);
    setDepositBankAccountId('');
    setContractNotes('');
    setSchoolZone('');
    setCustomerPhone('');
    setExpectedCandidates(0);
    setSittings('Once Off');
    setPricingModel('');
    setChargePerCandidate(0);
    setTaxHandling('');
    setDiscount('');
    setUrgentFee('');
    setPricingNotes('');
    setAssessmentRows(defaultAssessmentRows());
    setPaperSize('');
    setPaperType('');
    setPaperWeight('');
    setColour('');
    setSides('');
    setOrientation('');
    setPagesPerCopy(0);
    setCopies(0);
    setFinishing('');
    setPackaging('');
    setSpecNotes('');
    setDeliveryMethod('');
    setDeliveryTimeline('');
    setDeliveryAddress('');
    setDeliveryPackaging('');
    setDeliveryNotes('');
    setGeneralTerms('');
  };

  const isNewContractDirty = () =>
    title.trim() !== '2026 School Term Examination Printing Retainer' ||
    academicYear.trim() !== '2026' ||
    contractNotes.trim() !== '' ||
    schoolZone.trim() !== '' ||
    customerPhone.trim() !== '' ||
    expectedCandidates > 0 ||
    pricingModel !== '' ||
    chargePerCandidate > 0 ||
    taxHandling !== '' ||
    discount.trim() !== '' ||
    urgentFee.trim() !== '' ||
    pricingNotes.trim() !== '' ||
    JSON.stringify(assessmentRows.map(({ id: _id, ...r }) => r)) !==
      JSON.stringify(defaultAssessmentRows().map(({ id: _id, ...r }) => r)) ||
    paperSize !== '' ||
    paperType !== '' ||
    paperWeight !== '' ||
    colour !== '' ||
    sides !== '' ||
    orientation !== '' ||
    pagesPerCopy > 0 ||
    copies > 0 ||
    finishing !== '' ||
    packaging !== '' ||
    specNotes.trim() !== '' ||
    deliveryMethod !== '' ||
    deliveryTimeline !== '' ||
    deliveryAddress.trim() !== '' ||
    deliveryPackaging !== '' ||
    deliveryNotes.trim() !== '' ||
    generalTerms.trim() !== '';

  const confirmDiscardNewContract = async (): Promise<boolean> => {
    if (contractSubmitting) return false;
    if (!isNewContractDirty()) return true;
    return appDialog.confirm({
      title: 'Discard new contract?',
      message: 'You have unsaved changes in this contract form. Closing will discard them.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
  };

  const requestCloseNewContract = async () => {
    if (!(await confirmDiscardNewContract())) return;
    resetNewContractForm();
    onClose();
  };


  const paperUnitCost = draftPaperItemId ? getRawUsageUnitCost(draftPaperItemId) : 0;
  const tonerUnitCost = draftTonerItemId ? getRawUsageUnitCost(draftTonerItemId) : 0;

  const contractPreview = useMemo(() => {
    let totalSheets = 0;
    let totalImp = 0;
    for (const row of assessmentRows) {
      const sheetsPerLrnr = Math.max(1, Math.trunc(Number(row.sheetsPerLearner) || 1));
      const pagesPerLrnr = Math.max(1, Math.trunc(Number(row.printedPagesPerLearner) || 1));
      totalSheets += learnersPerAssessment * sheetsPerLrnr;
      totalImp += learnersPerAssessment * pagesPerLrnr;
    }
    const pCost = Math.round(totalSheets * paperUnitCost * 100) / 100;
    const tCost = Math.round(totalImp * tonerUnitCost * 100) / 100;
    const matCost = Math.round((pCost + tCost) * 100) / 100;
    const profit = Math.round((effectiveContractTotal - matCost) * 100) / 100;
    const avgCps = totalSheets > 0 ? matCost / totalSheets : 0;
    const totalCandidatesVolume = learnersPerAssessment * assessmentRows.length;
    const costPerCandidate = totalCandidatesVolume > 0 ? matCost / totalCandidatesVolume : 0;

    return {
      totalSheets,
      totalImp,
      pCost,
      tCost,
      matCost,
      profit,
      avgCps,
      costPerCandidate,
    };
  }, [assessmentRows, learnersPerAssessment, paperUnitCost, tonerUnitCost, effectiveContractTotal]);

  const handleAddAssessmentRow = () => {
    if (assessmentRows.length >= 5) return;
    const last = assessmentRows[assessmentRows.length - 1];
    setAssessmentRows(prev => [
      ...prev,
      newAssessmentRow({
        className: `Assessment ${prev.length + 1}`,
        pricePerLearner: last?.pricePerLearner ?? 12.0,
        sheetsPerLearner: last?.sheetsPerLearner ?? 10,
        printedPagesPerLearner: last?.printedPagesPerLearner ?? 18,
      }),
    ]);
  };

  const handleUpdateAssessmentRow = (
    id: string,
    field: keyof Omit<DraftContractAssessmentRow, 'id'>,
    value: string | number
  ) => {
    setAssessmentRows(prev =>
      prev.map(row => (row.id === id ? { ...row, [field]: value } : row))
    );
  };

  const handleCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    setContractSubmitError(null);
    if (!schoolCustomerId || learnersPerAssessment <= 0 || effectiveContractTotal <= 0 || !assessmentRowsValid) {
      const msg =
        learnersPerAssessment <= 0
          ? 'Enter Expected candidates (> 0) in Candidature to calculate learners and contract totals.'
          : 'Provide 2–5 named assessments with positive learner rates (or per-candidate pricing) and a customer.';
      setContractSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }
    if (endDate < startDate) {
      const msg = 'End date cannot be before the start date.';
      setContractSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }
    if (!depositBankAccountId) {
      const msg = 'Select a Payment Method for the contract deposit.';
      setContractSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }

    // When per-candidate pricing drives the total, distribute it proportionally
    // across the assessment rows (or evenly if row rates are 0) so the exact-sum
    // invariant holds to the cent.
    const baseWeights = assessmentRows.map(row => rowBillingAmount(row));
    const weightSum = baseWeights.reduce((s, w) => s + w, 0);
    let allocated = 0;
    const assessments: ContractAssessmentMilestone[] = assessmentRows.map((row, idx) => {
      const isLast = idx === assessmentRows.length - 1;
      let amount: number;
      if (candidateTotal > 0) {
        amount = isLast
          ? Math.round((effectiveContractTotal - allocated) * 100) / 100
          : Math.round(
              effectiveContractTotal *
                (weightSum > 0 ? baseWeights[idx] / weightSum : 1 / assessmentRows.length) *
                100
            ) / 100;
        allocated += amount;
      } else {
        amount = rowBillingAmount(row);
      }
      const sheetsPerLrnr = Math.max(1, Math.trunc(Number(row.sheetsPerLearner) || 1));
      const pagesPerLrnr = Math.max(1, Math.trunc(Number(row.printedPagesPerLearner) || 1));
      const estimatedSheets = learnersPerAssessment * sheetsPerLrnr;
      const estimatedImpressions = learnersPerAssessment * pagesPerLrnr;
      const pCost = Math.round(estimatedSheets * paperUnitCost * 100) / 100;
      const tCost = Math.round(estimatedImpressions * tonerUnitCost * 100) / 100;
      const totalCost = Math.round((pCost + tCost) * 100) / 100;

      return {
        assessmentNumber: idx + 1,
        label: row.className.trim() || `Assessment ${idx + 1}`,
        scheduledDate: startDate,
        agreedAmount: amount,
        rawPaperItemId: draftPaperItemId || undefined,
        rawTonerItemId: draftTonerItemId || undefined,
        estimatedSheets,
        estimatedImpressions,
        paperCost: pCost,
        tonerCost: tCost,
        totalCost,
        profit: Math.round((amount - totalCost) * 100) / 100,
        status: 'pending',
      };
    });

    // Persist the extended sections that have no dedicated columns as a
    // structured, readable block appended to the contract notes.
    const detailLines = [
      schoolZone && `School zone: ${schoolZone}`,
      customerPhone && `Customer phone: ${customerPhone}`,
      learnersPerAssessment > 0 && `Expected candidates: ${learnersPerAssessment}`,
      `Sittings: ${sittings}`,
      pricingModel === 'per_candidate' &&
        `Pricing: ${formatCurrency(chargePerCandidate, currency)} per candidate`,
      taxHandling && `Tax handling: ${taxHandling}`,
      discount && `Discount: ${discount}`,
      urgentFee && `Urgent fee: ${urgentFee}`,
      pricingNotes && `Pricing notes: ${pricingNotes}`,
      (paperSize || paperType || paperWeight) &&
        `Paper: ${[paperSize, paperType, paperWeight && `${paperWeight}gsm`]
          .filter(Boolean)
          .join(' · ')}`,
      (colour || sides || orientation) &&
        `Print: ${[colour, sides, orientation].filter(Boolean).join(' · ')}`,
      pagesPerCopy > 0 && `Pages per copy: ${pagesPerCopy}`,
      copies > 0 && `Copies: ${copies}`,
      finishing && `Finishing: ${finishing}`,
      packaging && `Packaging: ${packaging}`,
      specNotes && `Specification notes: ${specNotes}`,
      deliveryMethod && `Delivery method: ${deliveryMethod}`,
      deliveryTimeline && `Delivery timeline: ${deliveryTimeline}`,
      deliveryAddress && `Delivery address: ${deliveryAddress}`,
      deliveryPackaging && `Delivery packaging: ${deliveryPackaging}`,
      deliveryNotes && `Delivery notes: ${deliveryNotes}`,
      generalTerms && `General terms: ${generalTerms}`,
      contractNotes && `Notes: ${contractNotes}`,
    ].filter(Boolean);
    const composedNotes = detailLines.join('\n');

    setContractSubmitting(true);
    try {
      const created = await addPrintingContract({
        schoolCustomerId,
        title,
        academicYear,
        startDate,
        endDate,
        totalPrepaidAmount: effectiveContractTotal,
        totalAssessments: assessmentRows.length as 2 | 3 | 4 | 5,
        depositBankAccountId,
        assessments,
        notes: composedNotes || contractNotes,
        schoolZone,
        customerPhone,
        expectedCandidates: learnersPerAssessment,
        sittings,
        pricingModel,
        chargePerCandidate,
        taxHandling,
        discount,
        urgentFee,
        pricingNotes,
        printSpec: {
          paperSize,
          paperType,
          paperWeight,
          colour,
          sides,
          orientation,
          pagesPerCopy,
          copies,
          finishing,
          packaging,
          notes: specNotes,
        },
        delivery: {
          method: deliveryMethod,
          timeline: deliveryTimeline,
          address: deliveryAddress,
          packaging: deliveryPackaging,
          notes: deliveryNotes,
        },
        generalTerms: withBranchNote(generalTerms, selectedContractBranch) || generalTerms,
      });

      resetNewContractForm();
      onClose();
      const school = customerById.get(String(created.schoolCustomerId));
      const contractAmt = formatCurrency(effectiveContractTotal, currency);
      triggerShortcutNotice(
        `Created prepaid contract ${created.contractNumber} (${assessmentRows.length} assessments · ${contractAmt})`
      );
      showTransactionSuccess?.({
        title: 'Printing Contract Created Successfully',
        subtitle: 'Prepaid school agreement and assessment schedule saved.',
        documentType: 'Printing Contract',
        documentNumber: created.contractNumber,
        amountLabel: contractAmt,
        statusLabel: created.status || 'Draft',
        details: [
          { label: 'School / Client', value: school?.companyName || '—', emphasis: true },
          ...(selectedContractBranch ? [{ label: 'Branch', value: selectedContractBranch.branchName }] : []),
          { label: 'Title', value: created.title || `${created.academicYear} Academic Year` },
          { label: 'Period', value: `${created.startDate} to ${created.endDate}`, mono: true },
          { label: 'Assessments', value: `${created.totalAssessments ?? assessmentRows.length} scheduled` },
        ],
        onViewDetails: () => onOpenCreated?.(created),
        viewDetailsLabel: 'Open Contract',
        onPreview: () => onPreviewContract?.(created),
        previewLabel: 'Preview Contract',
        sendPayload: {
          documentType: 'Printing Contract',
          documentNumber: created.contractNumber,
          title: created.title || `${created.academicYear} Academic Year`,
          documentKind: 'contract',
          documentId: Number.isFinite(Number(created.id)) && Number(created.id) > 0 ? Number(created.id) : undefined,
          customerId: created.schoolCustomerId,
          sourceModule: 'contracts_created',
          recipientName: school?.companyName || undefined,
          recipientEmail: school?.email || undefined,
          recipientPhone: school?.phone || undefined,
          amountLabel: contractAmt,
          statusLabel: created.status || 'Draft',
          dateLabel: `${created.startDate} to ${created.endDate}`,
        },
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to save printing contract.';
      setContractSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
    } finally {
      setContractSubmitting(false);
    }
  };

  return (
    <ModalShell
        open={open}
        onClose={() => {
          resetNewContractForm();
          onClose();
        }}
        beforeClose={confirmDiscardNewContract}
        size="5xl"
        titleId="new-contract-title"
      >
        <ModalHeader
          titleId="new-contract-title"
          title="New Printing Contract"
          subtitle="Agree a prepaid printing programme with scheduled assessments"
          icon={<FileSpreadsheet className="h-4 w-4" />}
          tone="brand"
          onClose={() => {
            void requestCloseNewContract();
          }}
        />
        <form id="new-contract-form" onSubmit={handleCreateContract} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5 text-body">
            {contractSubmitError && (
              <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs font-medium text-danger dark:bg-danger/10">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{contractSubmitError}</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_272px]">
              <div className="space-y-5">
              {/* Title */}
              <div className="space-y-1">
                <label className="font-semibold text-ink-2 dark:text-ink-2">
                  Title <span className="text-danger">*</span>
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="e.g. 2026 Term 2 examination printing agreement"
                  className="app-input"
                  required
                />
              </div>

              {/* Parties & Type */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Parties &amp; Type</h3>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Customer <span className="text-danger">*</span></label>
                    <select
                      value={schoolCustomerId}
                      onChange={e => setSchoolCustomerId(e.target.value)}
                      className="app-input"
                      required
                    >
                      {customers.map(c => (
                        <option key={c.id} value={c.id}>{c.companyName}</option>
                      ))}
                    </select>
                  </div>
                  <CustomerBranchSelect
                    id="contract-customer-branch"
                    label="Branch / Sub-branch"
                    branches={contractCustomerBranches}
                    value={contractBranchId}
                    onChange={setContractBranchId}
                    loading={contractBranchesLoading}
                    compact
                  />
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">School zone</label>
                    <input type="text" value={schoolZone} onChange={e => setSchoolZone(e.target.value)} placeholder="e.g. Mankhamba ZONE" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Customer phone</label>
                    <input type="text" value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} placeholder="e.g. 265899233626" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Academic year</label>
                    <input type="text" value={academicYear} onChange={e => setAcademicYear(e.target.value)} placeholder="e.g. 2026/27 (blank = from period)" className="app-input app-input-mono" />
                  </div>
                </div>
              </section>

              {/* Candidature */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Candidature</h3>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label htmlFor="contract-expected-candidates" className="font-semibold text-ink-2 dark:text-ink-2">Expected candidates</label>
                    <input id="contract-expected-candidates" type="number" min="0" step="1" value={expectedCandidates} onChange={e => setExpectedCandidates(Math.max(0, parseInt(e.target.value, 10) || 0))} placeholder="e.g. 450" className="app-input app-input-mono min-w-0" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Sittings</label>
                    <input type="text" value={sittings} onChange={e => setSittings(e.target.value)} placeholder="e.g. Once Off / Morning + Afternoon" className="app-input" />
                  </div>
                </div>
              </section>

              {/* Pricing Rules */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Pricing Rules</h3>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Pricing model</label>
                    <select value={pricingModel} onChange={e => setPricingModel(e.target.value as '' | 'per_candidate')} className="app-input">
                      <option value="">Per-assessment rate per learner</option>
                      <option value="per_candidate">Charge per candidate</option>
                    </select>
                  </div>
                  {pricingModel === 'per_candidate' && (
                    <div className="space-y-1">
                      <label className="font-semibold text-ink-2 dark:text-ink-2">Charge per candidate ({currencySymbol})</label>
                      <input type="number" step="0.01" min="0" value={chargePerCandidate} onChange={e => setChargePerCandidate(parseFloat(e.target.value) || 0)} className="app-input app-input-mono min-w-0" />
                    </div>
                  )}
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Tax handling</label>
                    <input type="text" value={taxHandling} onChange={e => setTaxHandling(e.target.value)} placeholder="e.g. VAT inclusive" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Discount</label>
                    <input type="text" value={discount} onChange={e => setDiscount(e.target.value)} placeholder="e.g. 5% for 500+ candidates" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Urgent fee</label>
                    <input type="text" value={urgentFee} onChange={e => setUrgentFee(e.target.value)} placeholder="e.g. 10% express surcharge" className="app-input" />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-ink-2 dark:text-ink-2">Pricing notes</label>
                  <input type="text" value={pricingNotes} onChange={e => setPricingNotes(e.target.value)} placeholder="Reprint, over-run rules…" className="app-input" />
                </div>
              </section>

              {/* Commercials & Period — matches Examination Batch Planner > Class Examination Packs */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Commercials &amp; Period</h3>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                  <div>
                    <label htmlFor="contract-raw-paper" className="app-label">
                      Raw paper ({currencySymbol}{paperUnitCost.toFixed(4)}/sh)
                    </label>
                    <select
                      id="contract-raw-paper"
                      value={draftPaperItemId}
                      onChange={e => setDraftPaperItemId(e.target.value)}
                      className="app-input"
                    >
                      <option value="">-- None --</option>
                      {rawMaterials.map(rm => (
                        <option key={rm.id} value={rm.id}>
                          {rm.sku} · {rm.name} ({rm.onHand} {rm.purchaseUnit || 'Units'})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="contract-raw-toner" className="app-label">
                      Raw toner ({currencySymbol}{tonerUnitCost.toFixed(4)}/imp)
                    </label>
                    <select
                      id="contract-raw-toner"
                      value={draftTonerItemId}
                      onChange={e => setDraftTonerItemId(e.target.value)}
                      className="app-input"
                    >
                      <option value="">-- None --</option>
                      {rawMaterials.map(rm => (
                        <option key={rm.id} value={rm.id}>
                          {rm.sku} · {rm.name} ({rm.onHand} {rm.purchaseUnit || 'Units'})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {learnersPerAssessment <= 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-2xs font-medium text-warning dark:bg-warning/10">
                    <span>Enter Expected candidates in Candidature above to calculate learners, sheets, and paper costs.</span>
                    <button
                      type="button"
                      onClick={() => document.getElementById('contract-expected-candidates')?.focus()}
                      className="font-semibold underline underline-offset-2"
                    >
                      Set Expected candidates
                    </button>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="modal-section-title" style={{ marginBottom: 0 }}>Class Examination Packs (Assessments)</span>
                    <span className="font-mono text-2xs text-ink-3">
                      {assessmentRows.length} assessment{assessmentRows.length === 1 ? '' : 's'} · {learnersPerAssessment.toLocaleString()} learners/assessment
                    </span>
                  </div>
                  <div className="surface overflow-hidden">
                    {isMobileLayout ? (
                      <div className="divide-y divide-hairline dark:divide-white/[0.06]">
                        {assessmentRows.map((row, idx) => {
                          const sheetsPerLrnr = Math.max(1, Math.trunc(Number(row.sheetsPerLearner) || 1));
                          const pagesPerLrnr = Math.max(1, Math.trunc(Number(row.printedPagesPerLearner) || 1));
                          const totalRowSheets = learnersPerAssessment * sheetsPerLrnr;
                          const totalRowImps = learnersPerAssessment * pagesPerLrnr;
                          const rowMatCost = totalRowSheets * paperUnitCost + totalRowImps * tonerUnitCost;
                          const rowCps = totalRowSheets > 0 ? rowMatCost / totalRowSheets : 0;
                          return (
                            <div key={row.id} className="space-y-2.5 p-3">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <span className="text-2xs font-semibold uppercase tracking-wider text-ink-3">
                                    Assessment #{idx + 1} · {learnersPerAssessment.toLocaleString()} learners
                                  </span>
                                  <input
                                    type="text"
                                    value={row.className}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'className', e.target.value)}
                                    placeholder={`e.g. Assessment ${idx + 1} — Term Exams`}
                                    aria-label={`Assessment row ${idx + 1}`}
                                    className="app-input min-w-0"
                                    required
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setAssessmentRows(prev => prev.filter(x => x.id !== row.id))}
                                  disabled={assessmentRows.length <= 2}
                                  aria-label={`Remove assessment row ${idx + 1}`}
                                  className="mt-5 rounded p-1.5 text-ink-4 hover:bg-danger/10 hover:text-danger disabled:opacity-30 dark:hover:bg-danger/10"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <div className="grid grid-cols-1 gap-2 min-[390px]:grid-cols-3">
                                <div className="space-y-1">
                                  <label className="text-2xs font-medium text-ink-3">Rate / Lrnr ({currencySymbol})</label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={row.pricePerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'pricePerLearner', Math.max(0, parseFloat(e.target.value) || 0))}
                                    aria-label={`Rate per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-2xs font-medium text-ink-3">Sheets / Lrnr</label>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.sheetsPerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'sheetsPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Sheets per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-2xs font-medium text-ink-3">Pages / Lrnr</label>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.printedPagesPerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'printedPagesPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Printed pages per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs font-mono text-ink-3">
                                <span>CPS: {currencySymbol}{rowCps.toFixed(4)} ({totalRowSheets.toLocaleString()} sh)</span>
                                <span className="font-semibold text-warning">Cost: {formatCurrency(rowMatCost, currency)}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[740px] table-fixed border-collapse text-left">
                        <thead>
                          <tr className="border-b border-hairline bg-paper-subtle text-2xs font-semibold uppercase tracking-wider text-ink-3 dark:border-white/10 dark:bg-paper/[0.03]">
                            <th className="px-3 py-2.5 w-[26%]">Assessment</th>
                            <th className="px-2 py-2.5 text-right w-[10%]" title="Derived from Expected candidates in Candidature">Learners</th>
                            <th className="px-2 py-2.5 text-right w-[13%]">Rate / Lrnr ({currencySymbol})</th>
                            <th className="px-2 py-2.5 text-right w-[12%]">Sheets / Lrnr</th>
                            <th className="px-2 py-2.5 text-right w-[13%]">Printed Pgs / Lrnr</th>
                            <th className="px-2 py-2.5 text-right w-[11%]" title="Auto-calculated Cost Per Sheet (Total material cost ÷ Total sheets)">CPS</th>
                            <th className="px-2 py-2.5 text-right w-[11%]">Cost</th>
                            <th className="w-[4%] pr-2" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-hairline dark:divide-white/[0.06]">
                          {assessmentRows.map((row, idx) => {
                            const sheetsPerLrnr = Math.max(1, Math.trunc(Number(row.sheetsPerLearner) || 1));
                            const pagesPerLrnr = Math.max(1, Math.trunc(Number(row.printedPagesPerLearner) || 1));
                            const totalRowSheets = learnersPerAssessment * sheetsPerLrnr;
                            const totalRowImps = learnersPerAssessment * pagesPerLrnr;
                            const rowMatCost = totalRowSheets * paperUnitCost + totalRowImps * tonerUnitCost;
                            const rowCps = totalRowSheets > 0 ? rowMatCost / totalRowSheets : 0;
                            return (
                              <tr key={row.id}>
                                <td className="px-3 py-2">
                                  <input
                                    type="text"
                                    value={row.className}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'className', e.target.value)}
                                    placeholder={`e.g. Assessment ${idx + 1} — Term Exams`}
                                    aria-label={`Assessment row ${idx + 1}`}
                                    className="app-input min-w-0"
                                    required
                                  />
                                </td>
                                <td
                                  className="px-2 py-2 text-right font-mono text-xs font-semibold tabular-nums text-ink-2"
                                  title="Uses Expected candidates from Candidature"
                                >
                                  {learnersPerAssessment.toLocaleString()}
                                </td>
                                <td className="px-2 py-2">
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={row.pricePerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'pricePerLearner', Math.max(0, parseFloat(e.target.value) || 0))}
                                    aria-label={`Rate per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </td>
                                <td className="px-2 py-2">
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.sheetsPerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'sheetsPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Sheets per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </td>
                                <td className="px-2 py-2">
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.printedPagesPerLearner}
                                    onChange={e => handleUpdateAssessmentRow(row.id, 'printedPagesPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Printed pages per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right tabular-nums"
                                    required
                                  />
                                </td>
                                <td className="px-2 py-2 text-right font-mono text-xs tabular-nums">
                                  <div className="font-semibold text-ink-heading text-ink" title="Cost per sheet">
                                    {currencySymbol}{rowCps.toFixed(4)}
                                  </div>
                                  <div className="text-[10px] text-ink-4">
                                    {totalRowSheets.toLocaleString()} sh
                                  </div>
                                </td>
                                <td className="px-2 py-2 text-right font-mono text-xs font-semibold tabular-nums text-warning">
                                  {formatCurrency(rowMatCost, currency)}
                                </td>
                                <td className="py-2 pr-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => setAssessmentRows(prev => prev.filter(x => x.id !== row.id))}
                                    disabled={assessmentRows.length <= 2}
                                    aria-label={`Remove assessment row ${idx + 1}`}
                                    className="rounded p-1 text-ink-4 hover:bg-danger/10 hover:text-danger disabled:opacity-30 dark:hover:bg-danger/10"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-paper-subtle px-3 py-2 dark:border-white/10 dark:bg-paper/[0.02]">
                      <button
                        type="button"
                        onClick={handleAddAssessmentRow}
                        disabled={assessmentRows.length >= 5}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-brand-600 transition hover:bg-brand-50 disabled:opacity-40 dark:text-brand-400 dark:hover:bg-brand-500/10"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add assessment
                      </button>
                      <div className="font-mono text-2xs text-ink-3">
                        Entitlement {assessmentRows.length}/5 · {paperSize || 'A4'} · {sides || 'Duplex'} · Total{' '}
                        <span className="font-bold text-success">
                          {formatCurrency(effectiveContractTotal, currency)}
                        </span>
                        {candidateTotal > 0 && (
                          <span className="ml-1 font-normal text-ink-4">
                            ({learnersPerAssessment} × {formatCurrency(chargePerCandidate, currency)})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {!assessmentRowsValid && (
                    <p className="text-2xs font-semibold text-danger">
                      A contract requires 2 to 5 named assessments.
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Start date</label>
                    <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="app-input app-input-mono" required />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">End date (may cross FY)</label>
                    <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="app-input app-input-mono" required />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="new-contract-payment-method" className="font-semibold text-ink-2 dark:text-ink-2">
                      Payment Method <span className="text-danger">*</span>
                    </label>
                    <FinancialAccountSelector
                      id="new-contract-payment-method"
                      ariaLabel="Payment Method"
                      value={depositBankAccountId}
                      onChange={setDepositBankAccountId}
                      includeCategories={['cash', 'bank', 'mobile_money']}
                      required
                      className="app-input"
                    />
                  </div>
                </div>
              </section>

              {/* Printing Specification */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Printing Specification</h3>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Paper size</label>
                    <select value={paperSize} onChange={e => setPaperSize(e.target.value)} className="app-input">
                      <option value="">Select…</option>
                      {['A4', 'A3', 'A5', 'Legal', 'Letter'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Paper type</label>
                    <input type="text" value={paperType} onChange={e => setPaperType(e.target.value)} placeholder="e.g. Bond, Art, Manilla" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Paper weight (gsm)</label>
                    <input type="text" value={paperWeight} onChange={e => setPaperWeight(e.target.value)} placeholder="e.g. 80" className="app-input app-input-mono min-w-0" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Colour</label>
                    <select value={colour} onChange={e => setColour(e.target.value)} className="app-input">
                      <option value="">Select…</option>
                      {['Black & White', 'Full Colour', 'Two Colour'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Sides</label>
                    <select value={sides} onChange={e => setSides(e.target.value)} className="app-input">
                      <option value="">Select…</option>
                      {['Single-Sided', 'Duplex'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Orientation</label>
                    <select value={orientation} onChange={e => setOrientation(e.target.value)} className="app-input">
                      <option value="">Select…</option>
                      {['Portrait', 'Landscape'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Pages per copy</label>
                    <input type="number" min="0" value={pagesPerCopy} onChange={e => setPagesPerCopy(parseInt(e.target.value) || 0)} placeholder="e.g. 8" className="app-input app-input-mono min-w-0" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Copies</label>
                    <input type="number" min="0" value={copies} onChange={e => setCopies(parseInt(e.target.value) || 0)} placeholder="e.g. 500" className="app-input app-input-mono min-w-0" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Finishing</label>
                    <input type="text" value={finishing} onChange={e => setFinishing(e.target.value)} placeholder="e.g. Stapling, Binding, Lamination" className="app-input" />
                  </div>
                  <div className="space-y-1 min-[600px]:col-span-2">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Packaging (print)</label>
                    <input type="text" value={packaging} onChange={e => setPackaging(e.target.value)} placeholder="e.g. Boxed per class" className="app-input" />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-ink-2 dark:text-ink-2">Specification notes</label>
                  <input type="text" value={specNotes} onChange={e => setSpecNotes(e.target.value)} placeholder="Artwork, proofing, quality…" className="app-input" />
                </div>
              </section>

              {/* Delivery Terms */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Delivery Terms</h3>
                <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Delivery method</label>
                    <select value={deliveryMethod} onChange={e => setDeliveryMethod(e.target.value)} className="app-input">
                      <option value="">Select…</option>
                      {['School pickup', 'Delivered to school', 'Courier'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Delivery timeline</label>
                    <input type="text" value={deliveryTimeline} onChange={e => setDeliveryTimeline(e.target.value)} placeholder="e.g. 3 days before exam date" className="app-input" />
                  </div>
                  <div className="space-y-1 min-[600px]:col-span-2">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Delivery address</label>
                    <input type="text" value={deliveryAddress} onChange={e => setDeliveryAddress(e.target.value)} placeholder="School / collection point address" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Delivery packaging</label>
                    <input type="text" value={deliveryPackaging} onChange={e => setDeliveryPackaging(e.target.value)} placeholder="e.g. Sealed per subject" className="app-input" />
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-ink-2 dark:text-ink-2">Delivery notes</label>
                    <input type="text" value={deliveryNotes} onChange={e => setDeliveryNotes(e.target.value)} placeholder="Contact person, proof of delivery…" className="app-input" />
                  </div>
                </div>
              </section>

              {/* Terms & Notes */}
              <section className="space-y-3">
                <h3 className="text-2xs font-bold uppercase tracking-wider text-ink-3">Terms &amp; Notes</h3>
                <div className="space-y-1">
                  <label className="font-semibold text-ink-2 dark:text-ink-2">General terms</label>
                  <textarea value={generalTerms} onChange={e => setGeneralTerms(e.target.value)} rows={2} placeholder="General contract terms — specifics live in the sections above" className="w-full bg-paper border border-hairline-strong border-hairline rounded-md px-3 py-2 text-xs resize-none outline-none" />
                </div>
                <div className="space-y-1">
                  <label className="font-semibold text-ink-2 dark:text-ink-2">Notes</label>
                  <textarea value={contractNotes} onChange={e => setContractNotes(e.target.value)} rows={2} placeholder="Any additional notes" className="w-full bg-paper border border-hairline-strong border-hairline rounded-md px-3 py-2 text-xs resize-none outline-none" />
                </div>
              </section>

              </div>

              {/* Right column: Live Contract & Paper Costing Preview */}
              <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
                <div className="modal-section-title">Contract Preview</div>
                <div className="space-y-1.5 text-caption">
                  <div className="font-semibold text-ink-heading">
                    {title.trim() || 'Untitled agreement'}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-ink-3">Customer</span>
                    <span className="truncate font-medium text-ink">
                      {customerById.get(String(schoolCustomerId))?.companyName || '—'}
                    </span>
                  </div>
                  {schoolZone && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-3">Zone</span>
                      <span className="truncate text-2xs text-ink-2">{schoolZone}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Period</span>
                    <span className="font-mono text-2xs text-ink-2">
                      {startDate} → {endDate}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Format</span>
                    <span className="font-mono text-2xs text-ink-2">
                      {paperSize || 'A4'} · {sides || 'Duplex'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Assessments</span>
                    <span className="font-mono text-2xs font-semibold text-ink">
                      {assessmentRows.length}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Expected candidates</span>
                    <span className="font-mono text-2xs font-semibold tabular-nums text-ink">
                      {learnersPerAssessment.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Total sheets</span>
                    <span className="font-mono text-2xs tabular-nums text-ink">
                      {contractPreview.totalSheets.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-3">Printed pages</span>
                    <span className="font-mono text-2xs tabular-nums text-ink">
                      {contractPreview.totalImp.toLocaleString()}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-hairline pt-3 text-caption dark:border-white/10">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-3">Auto CPS (per sheet)</span>
                    <span className="font-mono text-2xs font-semibold tabular-nums text-ink-heading">
                      {currencySymbol}{contractPreview.avgCps.toFixed(4)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-3">Cost / candidate</span>
                    <span className="font-mono text-2xs tabular-nums text-ink-2">
                      {formatCurrency(contractPreview.costPerCandidate, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-3">Paper · Toner</span>
                    <span className="font-mono text-2xs tabular-nums text-ink-2 dark:text-ink-2">
                      {formatCurrency(contractPreview.pCost, currency)} · {formatCurrency(contractPreview.tCost, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-3">Material cost</span>
                    <span className="font-mono font-semibold tabular-nums text-warning">
                      {formatCurrency(contractPreview.matCost, currency)}
                    </span>
                  </div>
                  {candidateTotal > 0 && (
                    <div className="flex items-center justify-between text-2xs text-ink-3">
                      <span>Per-candidate calc</span>
                      <span className="font-mono">{learnersPerAssessment} × {formatCurrency(chargePerCandidate, currency)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-ink-3">Est. profit</span>
                    <span className="font-mono font-semibold tabular-nums text-success">
                      {formatCurrency(contractPreview.profit, currency)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between border-t border-dashed border-hairline pt-2 dark:border-white/10">
                    <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">
                      Contract Total
                    </span>
                    <span className="font-mono text-lg font-bold tabular-nums text-brand-700 dark:text-brand-400">
                      {formatCurrency(effectiveContractTotal, currency)}
                    </span>
                  </div>
                </div>

                <div className="flex items-start gap-2 rounded-lg bg-paper-subtle p-2.5 text-2xs text-ink-2 dark:bg-paper/[0.04] dark:text-ink-2">
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-4" />
                  <span>Each assessment uses Expected candidates for learners. Paper cost uses sheets per learner, toner cost uses printed pages per learner, and CPS is calculated automatically.</span>
                </div>
              </aside>
            </div>
          </div>

          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-hairline px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {assessmentRowsValid && learnersPerAssessment > 0 && effectiveContractTotal > 0
                ? `Ready to save · ${assessmentRows.length} assessments · ${contractPreview.totalSheets.toLocaleString()} sheets · ${formatCurrency(effectiveContractTotal, currency)}`
                : learnersPerAssessment <= 0
                ? 'Set Expected candidates above to calculate learners & papers'
                : 'A contract requires 2–5 named assessments with positive billing'}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  void requestCloseNewContract();
                }}
                disabled={contractSubmitting}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="new-contract-form"
                disabled={!assessmentRowsValid || learnersPerAssessment <= 0 || effectiveContractTotal <= 0 || !depositBankAccountId || contractSubmitting}
                className="btn modal-btn-primary disabled:opacity-50"
              >
                {contractSubmitting ? 'Saving…' : 'Save Contract'}
              </button>
            </div>
          </footer>
        </form>
      </ModalShell>
  );
};
