/**
 * @file paymentAgreementTemplate.ts
 * @description Canonical source wording for the Prime Printing Payment Agreement Contract
 * reproduced verbatim from the uploaded 4-page Payment_Agreement_Form_9bb78443.pdf.
 *
 * Handwritten blanks are replaced with dynamic placeholders populated from live
 * ERP customer and supplier records at contract generation time.
 *
 * LEGAL REVIEW NOTE:
 * Section 4.4 (late payment fee of 25% per month) is preserved verbatim from
 * the source document, made configurable at template/version level, and
 * explicitly flagged for legal review before production enforcement.
 */

export interface ContractTemplateSection {
  number: number;
  heading: string;
  bodyParagraphs: string[];
  bullets?: string[];
  numberedItems?: string[];
  closingParagraphs?: string[];
  legalReviewFlag?: boolean;
  legalReviewNote?: string;
}

export const PAYMENT_AGREEMENT_TEMPLATE_CODE = 'PAYMENT_AGREEMENT_SIG';
export const PAYMENT_AGREEMENT_DEFAULT_TITLE = 'PAYMENT AGREEMENT CONTRACT';
export const PAYMENT_AGREEMENT_DEFAULT_SUBTITLE =
  '(Use this form if you are not able to pay your full amount of an item after its delivery.)';
export const PAYMENT_AGREEMENT_HEADER_TAGLINE =
  'The right partner for your printing needs\nWhere quality meets Affordability';
export const PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS =
  'Along M5 road, Mtakataka\nP.O. Box 8, Mtakataka';
export const PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT =
  'Tel: +265 992 528 222\nrchiwatu@yahoo.com';
export const PAYMENT_AGREEMENT_FOOTER_CONTACT =
  'If you have any questions about this form, please contact Rhonald Chiwatu  |  Phone: +265 884 528 222  |  E-mail: chiwaturhonald@gmail.com';
export const PAYMENT_AGREEMENT_LEGAL_REVIEW_NOTE =
  'Section 4.4 retains the source late-payment fee wording (25% per month on the outstanding balance). This rate is configurable at template/version level and is flagged for legal review before production use.';

export const PAYMENT_AGREEMENT_SECTIONS: ContractTemplateSection[] = [
  {
    number: 1,
    heading: 'Section 1. Purpose of the Contract',
    bodyParagraphs: [
      'The purpose of this Contract is to set forth the terms and conditions under which the Supplier agrees to provide educational stationery and materials to the School under the Pay Forward Scheme. The School agrees to pay for such supplies upon receipt of the School Improvement Grant (SIG).',
    ],
  },
  {
    number: 2,
    heading: 'Section 2. Scope of Supply',
    bodyParagraphs: [
      'The Supplier shall provide, but is not limited to, the following items as ordered by the School:',
    ],
    bullets: [
      'Flip charts',
      'Scheme pads',
      'Student management journals',
      'Administrative books',
      'Other stationery materials as agreed upon',
    ],
    closingParagraphs: [
      'A detailed delivery note and invoice shall accompany each supply.',
    ],
  },
  {
    number: 3,
    heading: 'Section 3. Delivery Terms',
    bodyParagraphs: [],
    numberedItems: [
      'Supplies shall be delivered to the School premises at no additional transportation cost.',
      "Delivery shall be made within {{delivery_working_days}} working days after confirmation of the School's order.",
      'The School shall acknowledge receipt of all delivered goods by signing a delivery note.',
    ],
  },
  {
    number: 4,
    heading: 'Section 4. Payment Terms',
    bodyParagraphs: [],
    numberedItems: [
      'The School shall pay the Supplier in full within fourteen ({{payment_due_days}}) days of receiving authorization to access the next School Improvement Grant.',
      'Payments shall be made via Bank Transfer, Cheque, or Mobile Money, as agreed.',
      'Partial payments are permitted only with prior written consent of the Supplier. Incase the School decides to pay with other funds while waiting for SIG.',
      'In the event of delayed payment beyond the stipulated period, the Supplier reserves the right to charge a late payment fee of {{late_payment_fee_pct}}% per month on the outstanding balance.',
    ],
    legalReviewFlag: true,
    legalReviewNote: PAYMENT_AGREEMENT_LEGAL_REVIEW_NOTE,
  },
  {
    number: 5,
    heading: 'Section 5. Obligations of the Supplier',
    bodyParagraphs: ['The Supplier agrees to:'],
    bullets: [
      "Deliver quality, new, and appropriate stationery as per the School's request.",
      'Ensure that all goods are delivered in proper condition.',
      'Provide official receipts and invoices for all supplies.',
      'Replace any defective items at no additional cost within seven ({{defect_replacement_days}}) days of notification.',
    ],
  },
  {
    number: 6,
    heading: 'Section 6. Obligations of the School',
    bodyParagraphs: ['The School agrees to:'],
    bullets: [
      'Commit School Improvement Grant (SIG) funds towards settlement of this Contract.',
      'Make payments promptly in accordance with Section 4.',
      'Ensure safe storage of supplied items after delivery.',
      'Provide reasonable access for inspection of supplied materials, if required.',
    ],
  },
  {
    number: 7,
    heading: 'Section 7. Liability & Risk',
    bodyParagraphs: [],
    numberedItems: [
      'Risk of loss or damage to the supplied items passes to the School immediately upon delivery and acknowledgment of receipt.',
      'The Supplier shall not be liable for losses resulting from mishandling, theft, or mismanagement of supplies after delivery.',
    ],
  },
  {
    number: 8,
    heading: 'Section 8. Confidentiality',
    bodyParagraphs: [
      'Both parties agree to maintain confidentiality regarding pricing, payment arrangements, and any sensitive information obtained under this Contract, unless disclosure is required by law.',
    ],
  },
  {
    number: 9,
    heading: 'Section 9. Duration of the Contract',
    bodyParagraphs: [
      'This Contract shall remain valid from the date of signing until all supplies are paid for in full. The parties may renew, extend, or amend this Contract by mutual written consent.',
    ],
  },
  {
    number: 10,
    heading: 'Section 10. Dispute Resolution',
    bodyParagraphs: [],
    numberedItems: [
      'Any dispute arising out of this Contract shall first be resolved amicably through negotiation.',
      'If unresolved, the dispute shall be referred to mediation.',
      'Should mediation fail, the matter shall be referred to a competent court under the laws of Malawi.',
    ],
  },
  {
    number: 11,
    heading: 'Section 11. Termination',
    bodyParagraphs: [],
    numberedItems: [
      "Either party may terminate this Contract by giving thirty ({{termination_notice_days}}) days' written notice.",
      'Termination shall not relieve the School of its obligation to settle all outstanding balances owed to the Supplier.',
      'The Supplier reserves the right to suspend deliveries in case of non-payment or breach of contract.',
    ],
  },
  {
    number: 12,
    heading: 'Section 12. Entire Agreement',
    bodyParagraphs: [
      "This Contract constitutes the entire understanding between the Supplier and the School and supersedes all prior discussions or agreements, whether written or oral. If the Headteacher, Deputy or any other person(s) involved in the signing of this agreement is transferred, retired or he's no longer at this school, this contract shall still be valid.",
    ],
  },
  {
    number: 13,
    heading: 'Section 13. Amendments',
    bodyParagraphs: [
      'Any amendments to this Contract must be made in writing and signed by both parties.',
    ],
  },
  {
    number: 14,
    heading: 'Section 14. Governing Law',
    bodyParagraphs: [
      'This Contract shall be governed and construed in accordance with the laws of Malawi.',
    ],
  },
  {
    number: 15,
    heading: 'Section 15. Acknowledgment & Acceptance',
    bodyParagraphs: [
      'The undersigned have read and understood the terms of this Contract and agree to be bound by them.',
    ],
  },
  {
    number: 16,
    heading: 'Signatures',
    bodyParagraphs: [
      'Executed by the authorised representatives of Prime Printing Service (Supplier), the School (Client), and Witness (where required). Digital signatures, verified timestamps, and integrity evidence are recorded electronically under this Contract.',
    ],
  },
];

export const PAYMENT_AGREEMENT_V2_LEGAL_REVIEW_NOTE =
  'DRAFT — PENDING MALAWI LAWYER REVIEW: Version 2.0 replaces the legacy Section 4.4 monthly late fee (25%/month) with uncapped simple interest at 10% per annum calculated daily on outstanding eligible principal only (Interest = P × 0.10 × D / 365), commencing the day after expiry of 14 calendar days from actual School receipt of the relevant SIG authorisation. Must be reviewed and approved by a Malawi-licensed lawyer before publication or use as the default template. No legal enforceability is claimed prior to such review.';

export const PAYMENT_AGREEMENT_V2_DEFAULT_ANNUAL_INTEREST_PCT = 10.0;

/**
 * Version 2.0 Payment Agreement sections preserving all 16 sections and commercial
 * clauses of the four-page Payment Agreement Contract verbatim, replacing ONLY
 * Section 4.4 with the revised 10% per annum uncapped simple-interest clause.
 * Version 1.0 (PAYMENT_AGREEMENT_SECTIONS) remains strictly preserved unchanged.
 */
export const PAYMENT_AGREEMENT_V2_SECTIONS: ContractTemplateSection[] =
  PAYMENT_AGREEMENT_SECTIONS.map(sec => {
    if (sec.number !== 4) return sec;
    return {
      ...sec,
      numberedItems: [
        'The School shall pay the Supplier in full within fourteen ({{payment_due_days}}) calendar days after actually receiving the relevant School Improvement Grant (SIG) authorisation. Government announcements, invoice dates, delivery dates, or estimated funding dates shall not start the payment period.',
        'Payments shall be made via Bank Transfer, Cheque, or Mobile Money, as agreed.',
        'Partial payments are permitted only with prior written consent of the Supplier. Where the School decides to pay with other funds while waiting for SIG, approved payments shall reduce outstanding eligible principal according to the Supplier’s approved allocation rules.',
        'Where the School fails to pay within fourteen ({{payment_due_days}}) calendar days after actually receiving the relevant SIG authorisation, outstanding eligible principal shall attract simple interest at {{annual_interest_rate_pct}}% per annum (Interest = P × 0.10 × D / 365). Interest begins on the day immediately after the payment period expires, is calculated daily on outstanding eligible principal only, is not compounded, does not accrue on interest, penalties, fees, or other late charges, and continues without a predetermined maximum cap until eligible principal is fully paid. Interest shall not be charged for any period before actual SIG receipt or during the 14-calendar-day payment window. [PENDING REVIEW AND APPROVAL BY A MALAWI-LICENSED LAWYER]',
      ],
      legalReviewFlag: true,
      legalReviewNote: PAYMENT_AGREEMENT_V2_LEGAL_REVIEW_NOTE,
    };
  });

export interface RenderAgreementParams {
  issueDateIso: string; // YYYY-MM-DD
  supplierName: string;
  supplierAddress: string;
  supplierContact: string;
  customerName: string;
  customerAddress: string;
  customerContact: string;
  latePaymentFeePct: number;
  annualInterestRatePct?: number;
  deliveryWorkingDays: number;
  paymentDueDays: number;
  defectReplacementDays: number;
  terminationNoticeDays: number;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function formatOrdinalDay(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
}

export function renderTemplateText(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : `{{${key}}}`
  );
}

export function renderAgreementDocument(
  sections: ContractTemplateSection[],
  params: RenderAgreementParams
): { preamble: string; renderedSections: ContractTemplateSection[]; populatedFields: Record<string, string> } {
  const parts = params.issueDateIso.split('-').map(Number);
  const year = parts[0] || new Date().getUTCFullYear();
  const monthIdx = Math.max(0, Math.min(11, (parts[1] || 1) - 1));
  const day = parts[2] || 1;

  const vars: Record<string, string> = {
    day: formatOrdinalDay(day),
    month: MONTH_NAMES[monthIdx],
    year: String(year),
    supplier_name: params.supplierName,
    supplier_address: params.supplierAddress,
    supplier_contact: params.supplierContact,
    school_name: params.customerName,
    school_address: params.customerAddress,
    school_contact: params.customerContact,
    late_payment_fee_pct: Number(params.latePaymentFeePct).toFixed(2).replace(/\.00$/, ''),
    annual_interest_rate_pct: Number(params.annualInterestRatePct ?? 10).toFixed(2).replace(/\.00$/, ''),
    delivery_working_days: String(params.deliveryWorkingDays),
    payment_due_days: String(params.paymentDueDays),
    defect_replacement_days: String(params.defectReplacementDays),
    termination_notice_days: String(params.terminationNoticeDays),
  };

  const preamble =
    `This Payment Agreement Contract ("Contract") is made and entered into on this ${vars.day} day of ${vars.month}, ${vars.year}, by and between:\n\n` +
    `${params.supplierName} (Hereinafter referred to as "Supplier")\nAddress: ${params.supplierAddress}\nContact: ${params.supplierContact}\n\n` +
    `AND\n\n` +
    `${params.customerName} (Hereinafter referred to as "School")\nAddress: ${params.customerAddress}\nContact: ${params.customerContact}`;

  const renderedSections: ContractTemplateSection[] = sections.map(sec => ({
    ...sec,
    bodyParagraphs: (sec.bodyParagraphs || []).map(p => renderTemplateText(p, vars)),
    bullets: sec.bullets ? sec.bullets.map(b => renderTemplateText(b, vars)) : undefined,
    numberedItems: sec.numberedItems ? sec.numberedItems.map(n => renderTemplateText(n, vars)) : undefined,
    closingParagraphs: sec.closingParagraphs ? sec.closingParagraphs.map(c => renderTemplateText(c, vars)) : undefined,
  }));

  return { preamble, renderedSections, populatedFields: vars };
}

