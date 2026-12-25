import React from "react";
import { Document, Page, View, Text, Font, Image } from "@react-pdf/renderer";
import { docStyles, docStylesMono } from "./styles.ts";
import type { PrimeColorMode } from "./pdfPrintMode.ts";
import { monoText, monoFill, monoLine, monoInk } from "./pdfPrintMode.ts";
import { stripTransportReserveFields } from "../shared/transportReserveSanitizer.ts";
import {
  PrimeDocData,
  SalesExchangeDoc,
  LogisticsDoc,
  StatementDoc,
  FiscalReportDoc,
  ReceiptDoc,
  AdvancePaymentReceiptDoc,
  SupplierPaymentDoc,
  PosReceiptDoc,
  ExaminationInvoiceDoc,
  SubscriptionDoc,
  PrintingContractDoc,
  ContractScheduleDoc,
  ContractCompletionReceiptDoc,
} from "./schemas.ts";
import { CompanyConfig } from "./stubs/types.ts";
import { DEFAULT_CURRENCIES } from "./stubs/types/currency.ts";
import {
  resolvePdfLogoSource,
  resolvePdfQrCodeSource,
  resolvePdfSignatureSource,
} from "./companyAssetUtils";
import { normalizeSignatureDataUrl } from "./stubs/utils/signatureUtils.ts";
import { formatIsoDate } from "./isoDate";
import {
  getDefaultPaymentTermsLabel,
  getStoredCompanyConfig,
  resolvePrimeTemplateSettings,
  PrimeTemplateSettings,
  PRIME_MONO_FONT_FAMILY,
} from "./templateSettings.ts";
import { generateAccountSummary } from "./stubs/utils/pdfMapper.ts";
import { currencyService } from "./stubs/services/currencyService";
import {
  resolveReceiptPaymentBadge,
  buildReceiptAcknowledgement,
} from "./stubs/services/receiptCalculationService";
import {
  resolveCustomerNameForDocument,
  resolveSchoolNameForDocument,
} from "./stubs/services/printingContractService";
import {
  PaginationFurniture,
  VerificationLabel,
  isPaginatedDocumentType,
  paginationIdentity,
} from "./documentPagination.tsx";
import {
  resolveIssuerIdentity,
  buildConfiguredFooterContactLine,
  resolveDocumentCurrency,
  resolveRecipientIdentity,
  toFiniteMoney,
  formatMoneyAmount,
  formatRateLabel,
} from "./documentIdentity.ts";
import {
  formatQuickPhotocopyPriceLabel,
  formatQuickPhotocopyQty,
  getQuickPhotocopyLineDisplay,
  getQuickPhotocopyTotals,
  isQuickPhotocopyItem,
} from "./stubs/services/quickPhotocopyService";

const formatPhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("265")) {
    return (
      "(+265) " +
      digits.slice(3, 6) +
      " " +
      digits.slice(6, 9) +
      " " +
      digits.slice(9, 12)
    );
  }
  return phone;
};

const hasSubtotalAdjustments = (
  subtotal: number,
  totalAmount: number,
  discount = 0,
  tax = 0,
  roundingDifference = 0,
  otherCharges = 0,
): boolean =>
  discount > 0 ||
  otherCharges > 0 ||
  tax > 0 ||
  Math.abs(Number(roundingDifference || 0)) > 0.004 ||
  Math.abs(subtotal - totalAmount) > 0.009;

export const formatDiscountLabel = (
  discountType: unknown,
  discountValue: unknown,
): string => {
  const pct = Number(discountValue);
  if (discountType === "percent" && Number.isFinite(pct) && pct > 0) {
    return `Discount (${Number(pct.toFixed(2))}%)`;
  }
  return "Discount";
};

const InvoiceInfoPanel = ({
  type,
  settings,
  data,
  config,
  fontScale,
  customers = [],
  colorMode = "brand",
}: {
  type: "payment_terms" | "account_summary";
  settings: PrimeTemplateSettings;
  data: any;
  config: CompanyConfig | null;
  fontScale: number;
  customers?: any[];
  colorMode?: PrimeColorMode;
}) => {
  const mode: PrimeColorMode = colorMode ?? "brand";
  if (type === "account_summary") {
    const summary = generateAccountSummary(data, config, customers);
    return (
      <View style={{ marginBottom: 15 }}>
        <Text
          style={{
            fontSize: 8 * fontScale,
            fontWeight: "bold",
            color: monoText(mode, "#94a3b8"),
            textTransform: "uppercase",
            marginBottom: 4,
            letterSpacing: 1,
          }}
        >
          ACCOUNT SUMMARY
        </Text>
        <Text
          style={{
            fontSize: 10 * fontScale,
            color: monoText(mode, "#475569"),
            lineHeight: 1.4,
          }}
        >
          {summary.statement}
        </Text>
      </View>
    );
  }

  const paymentTermsLabel =
    String(data?.paymentTerms || "").trim() ||
    getDefaultPaymentTermsLabel(config);
  return (
    <View style={{ marginBottom: 15 }}>
      <Text
        style={{
          fontSize: 8 * fontScale,
          fontWeight: "bold",
          color: monoText(mode, "#94a3b8"),
          textTransform: "uppercase",
          marginBottom: 4,
          letterSpacing: 1,
        }}
      >
        Payment Terms
      </Text>
      <Text
        style={{
          fontSize: 10 * fontScale,
          color: monoText(mode, "#475569"),
          lineHeight: 1.4,
        }}
      >
        {paymentTermsLabel}
      </Text>
    </View>
  );
};

const hexToRgb = (hex: string) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16),
      }
    : null;
};

// Disable hyphenation
Font.registerHyphenationCallback((word) => [word]);

/**
 * Verification QR size, in PDF points, shared by every document that carries a
 * scannable QR (invoice security footer, payment receipt, POS receipt).
 *
 * Single source of truth on purpose: the POS receipt previously used
 * `100 * scale` (130pt at default settings) against the invoice's 72pt, so the
 * two documents printed visibly different QR blocks for the identical payload.
 * Sharing this constant keeps them aligned when either side is retuned.
 *
 * ~100-character verification URLs need ~41x41 modules, which will not decode
 * below roughly this size on paper or screen.
 */
const VERIFICATION_QR_SIZE = 72;

const renderQrImage = (
  qrCodeDataUrl?: string | null,
  size: number = VERIFICATION_QR_SIZE,
  showCaption = true,
) => {
  const resolvedQrCode = resolvePdfQrCodeSource(qrCodeDataUrl);
  if (!resolvedQrCode) return null;

  // The QR encodes the public verification URL for tokened documents
  // (legacy human-readable payload otherwise). The caption is rendered ONLY
  // for the POS receipt; all other documents show the QR image alone.
  return (
    <View style={{ alignItems: "center" }}>
      <Image src={resolvedQrCode} style={{ width: size, height: size }} />
      {showCaption ? (
        <Text
          style={{
            fontSize: Math.max(6, size * 0.13),
            color: "#000",
            marginTop: 2,
            letterSpacing: 0.5,
          }}
        >
          SCAN TO VERIFY
        </Text>
      ) : null}
    </View>
  );
};

// Format amount helper
const formatAmount = (amount: number) => {
  return (amount || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const toTitleCase = (str: string) => {
  return str
    .toLowerCase()
    .split(/[_\s]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const formatDateOnly = (value?: string) => {
  const normalized = String(value || "").trim();
  if (!normalized) return "N/A";

  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString();
  }

  const simpleDate = normalized.match(/^(\d{4}-\d{2}-\d{2})/);
  if (simpleDate) {
    const dateOnly = new Date(`${simpleDate[1]}T00:00:00`);
    if (!Number.isNaN(dateOnly.getTime())) {
      return dateOnly.toLocaleDateString();
    }
  }

  const beforeComma = normalized.split(",")[0]?.trim();
  return beforeComma || normalized;
};

const getStatusTone = (
  status?: string,
  colorMode: PrimeColorMode = "brand",
) => {
  const normalized = String(status || "")
    .trim()
    .toLowerCase();
  const mono = colorMode === "mono";

  if (normalized === "paid" || normalized === "active") {
    return {
      border: mono ? "#000" : "#10b981",
      text: mono ? "#000" : "#059669",
    };
  }

  if (
    normalized === "partial" ||
    normalized === "partially paid" ||
    normalized === "partially_paid" ||
    normalized === "paused" ||
    normalized === "processing"
  ) {
    return {
      border: mono ? "#000" : "#f59e0b",
      text: mono ? "#000" : "#d97706",
    };
  }

  if (normalized === "overdue") {
    return {
      border: mono ? "#000" : "#dc2626",
      text: mono ? "#000" : "#b91c1c",
    };
  }

  return { border: mono ? "#000" : "#ef4444", text: mono ? "#000" : "#dc2626" };
};

const formatSecurityTimestamp = (value?: string) => {
  const parsed = value ? new Date(value) : new Date();
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleString();
  }

  return String(value || "Unknown time");
};

const pickFirstText = (...values: Array<unknown>) => {
  for (const value of values) {
    const normalized = String(value ?? "").trim();
    if (normalized) return normalized;
  }
  return "";
};

/**
 * Strips a "Charge per candidate: <number>" fragment from a summary string so
 * it is not duplicated when the charge is rendered separately as a formatted
 * line. The fragment may appear with either a formatted amount (from the PDF
 * renderer) or a raw integer (from the service builder), and may be followed
 * by a separator or end-of-string.
 */
const stripChargePerCandidateSubstring = (summary: string): string => {
  const trimmed = String(summary || "").trim();
  if (!trimmed) return trimmed;
  // Fragment pattern: "Charge per candidate: <amount>" with optional leading
  // and trailing whitespace. The joiner between segments is " · ".
  const fragmentRe = /^Charge per candidate:\s*[^·]+$/i;
  // A lone trailing " ·" (without trailing space) is not a real joiner; drop it
  // so the single-segment path can recognise the string as the fragment alone.
  const cleaned = trimmed.replace(/\s·\s*$/, "").trim();
  if (!cleaned.includes(" · ")) {
    return fragmentRe.test(cleaned) ? "" : cleaned;
  }
  // Split on the joiner, drop segments that are the charge fragment, rejoin.
  // Trailing empty segments (from a trailing " · ") are ignored.
  const segments = cleaned.split(" · ").filter((s) => s.trim().length > 0);
  const kept = segments.filter((s) => !fragmentRe.test(s.trim()));
  return kept.length > 0 ? kept.join(" · ") : "";
};

/**
 * Standard terms printed on every printing contract.
 *
 * These are the contract's baseline legal terms — the recorded free-text
 * `terms` field is additive ("additional agreed terms"), never a substitute.
 * They are deliberately static so the printed agreement cannot vary by
 * contract unless the parties record an express variation.
 */
const PRINTING_CONTRACT_STANDARD_TERMS: ReadonlyArray<{
  title: string;
  body: string;
}> = [
  {
    title: "Payment and prepayment",
    body: "The Client shall pay the contract value shown in this contract before printing begins. Prepayment is applied to the agreed assessment entitlement and is non-refundable except where these terms expressly provide otherwise. All amounts are stated in Malawi Kwacha and exclude bank charges.",
  },
  {
    title: "Delivery and collection",
    body: "The Service Provider shall deliver the printed work, or make it available for collection, at the place and time stated in the Agreed Specification. Risk in the work passes to the Client on delivery or collection, and the Client shall inspect it promptly.",
  },
  {
    title: "Proof approval and corrections",
    body: "Where a proof is submitted, the Client shall approve it or return corrections within one working day. The Service Provider is not responsible for errors in a proof the Client has approved. Corrections requested after approval may change the price and delivery date.",
  },
  {
    title: "Confidentiality",
    body: "The Service Provider shall keep all examination and assessment materials confidential, use them only to perform this contract, and restrict access to staff who need them. This obligation continues after the contract ends.",
  },
  {
    title: "Quality and reprints",
    body: "The printed work shall conform to the Agreed Specification. The Client shall report any defect within three working days after delivery or collection. The Service Provider shall, at its option, reprint the affected work or refund its price, and this is the Client's sole remedy for defects.",
  },
  {
    title: "Changes to quantity or specification",
    body: "A change requested after signing is effective only when agreed in writing. The Service Provider may adjust the price and delivery date to reflect the change. Work already produced cannot be reduced or cancelled.",
  },
  {
    title: "Cancellation",
    body: "The Client may cancel this contract by written notice. The Service Provider may retain payment for work already performed and for materials and capacity committed to the contract. Cancellation does not affect rights or obligations that have already accrued.",
  },
  {
    title: "Liability limits",
    body: "The Service Provider's total liability under this contract shall not exceed the contract value. The Service Provider is not liable for indirect or consequential loss, loss of profit, or loss caused by the Client's acts or omissions. Nothing in this clause limits liability that cannot be limited by law.",
  },
  {
    title: "Force majeure",
    body: "Neither party is liable for delay or failure caused by an event beyond its reasonable control, including power failure, equipment failure, civil disturbance or government action. The affected party shall notify the other promptly and use reasonable efforts to resume performance.",
  },
  {
    title: "Dispute resolution and governing law",
    body: "The parties shall first try in good faith to resolve any dispute by negotiation. If the dispute is not resolved within fourteen days, it shall be referred to mediation in Malawi. This contract is governed by the laws of the Republic of Malawi, and the courts of Malawi have exclusive jurisdiction.",
  },
];

const buildCompanyAddress = (config?: CompanyConfig | null) => {
  return [config?.addressLine1, config?.city, config?.country]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .join(", ");
};

/**
 * Receipt-scoped company address: the street line only, with any city/country
 * suffix removed.
 *
 * The full block (street + city + country) is right for invoices, but the
 * payment receipt shows the street line alone — the city/country pair reads as
 * redundant next to the contact line. In practice `addressLine1` is often
 * typed with the town and country already appended (e.g. "Along M5 Road
 * Mtakataka, Dedza Malawi"), so the suffix is stripped against the configured
 * city/country before rendering; otherwise "Dedza, Malawi" would still appear.
 * Falls back to the full block when no street line survives so the receipt
 * never loses its address entirely.
 */
const buildReceiptCompanyAddress = (config?: CompanyConfig | null) => {
  const street = String(config?.addressLine1 ?? "").trim();
  if (!street) return buildCompanyAddress(config);

  const city = String(config?.city ?? "").trim();
  const country = String(config?.country ?? "").trim();

  // Drop the configured country, then the configured city, repeatedly and
  // from the end only — the leading street part must never be touched.
  let trimmed = street;
  const suffixes = [country, city].filter(Boolean);
  for (let i = 0; i < 2; i++) {
    for (const suffix of suffixes) {
      if (!suffix) continue;
      const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`[\\s,]*${escaped}\\s*$`, "i");
      const next = trimmed.replace(re, "").trim();
      if (next && next !== trimmed) trimmed = next;
    }
  }
  return trimmed || buildCompanyAddress(config);
};

/**
 * Currency symbols that must print under the short, receipt-facing name.
 *
 * The registry's own names are country-qualified ("Malawian Kwacha"), which
 * duplicates the country already stated in the receipt header. MWK is the ERP
 * base currency, so the receipt names it plainly as "Kwacha".
 */
const CURRENCY_SHORT_NAMES: Record<string, string> = {
  K: "Kwacha",
  MK: "Kwacha",
  MWK: "Kwacha",
};

/**
 * Receipt "Currency" row value: the currency NAME, not its symbol.
 *
 * "Currency: K" is a symbol, so on a formal receipt it tells a reader (or an
 * auditor, or a bank) nothing about which currency was actually received.
 * Resolved against the static DEFAULT_CURRENCIES table rather than
 * currencyService's runtime map, which is populated from the database — the
 * offline and server-side renderers have no such map and would silently fall
 * back to the bare symbol there while the browser showed a name.
 *
 * Unknown symbols keep their raw text, so the row is never blank or wrong.
 */
const resolveReceiptCurrencyLabel = (symbol: string): string => {
  const raw = String(symbol || "").trim();
  if (!raw) return "";
  const short = CURRENCY_SHORT_NAMES[raw] || CURRENCY_SHORT_NAMES[raw.toUpperCase()];
  if (short) return short;
  return DEFAULT_CURRENCIES.find((c) => c.symbol === raw)?.name || raw;
};

/**
 * Two tab stops of indent for the receipt's right-hand metadata column
 * (Date / Payment Method / Account / Status).
 *
 * A default tab stop is 36pt at 12pt body text; two stops is 72pt. Scaled
 * with the body font so the indent tracks the document's text size, and
 * clamped to a quarter of the content width so the column can never be
 * squeezed out of existence by a very large body font.
 */
const RECEIPT_META_INDENT = 72;

/**
 * Receipt geometry constants for width budgeting.
 *
 * A4 is 595.28pt wide and the page style pads it by 40pt per side, leaving
 * ~515pt of content width — the same budget the header company-name
 * shrink-to-fit uses. RECEIPT_META_GAP is the gutter between the two metadata
 * columns.
 *
 * Note the metadata columns are NOT (515 - gap) / 2 each: the right column
 * also carries a RECEIPT_META_INDENT left padding, and flexbox charges that
 * padding against the shared free space, so each column ends up roughly
 * (515 - gap - indent) / 2 wide. That is why the customer name is given its own
 * full-width row instead of a grid slot.
 */
const RECEIPT_CONTENT_WIDTH = 515;
const RECEIPT_META_GAP = 16;

/**
 * Text width measurement for the receipt's shrink-to-fit rows.
 *
 * An "average character width" factor is not good enough here: it is either
 * too optimistic (the row ellipsizes a name that would have fitted, which is
 * worse than wrapping — the reader loses characters) or too pessimistic (every
 * name shrinks for no reason). So the receipt measures with the real advance
 * widths of the default PDF font instead.
 *
 * These are the standard Helvetica / Helvetica-Bold AFM widths for codes
 * 32–126, in 1/1000 em — the same metrics @react-pdf/renderer uses when it
 * lays out text with the default font. Anything outside that range (accented
 * characters, CJK) falls back to the average of the range, which is accurate
 * enough for a budget. A company that registers a custom receipt font with
 * wider glyphs will ellipsize rather than wrap — still exactly one row.
 */
const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];

const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
  584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
  278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
  556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
  500, 389, 280, 389, 584,
];

/** Mean advance of the tabulated range, used for characters outside it. */
const HELVETICA_FALLBACK_WIDTH =
  HELVETICA_WIDTHS.reduce((sum, w) => sum + w, 0) / HELVETICA_WIDTHS.length;

/** Advance width of `text` at `fontSize`, in PDF points. */
const measureTextWidth = (
  text: string,
  fontSize: number,
  bold = false,
): number => {
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const units = String(text ?? "")
    .split("")
    .reduce((sum, char) => {
      const code = char.charCodeAt(0);
      const width =
        code >= 32 && code <= 126 ? table[code - 32] : HELVETICA_FALLBACK_WIDTH;
      return sum + width;
    }, 0);
  return (units / 1000) * fontSize;
};

/**
 * Largest font size at which `text` fits `availableWidth` on one line, capped
 * at `maxSize` and floored at `minSize`.
 *
 * Two guards keep the estimate on the safe side of the renderer's own
 * measurement, which is the difference between printing a name in full and
 * losing its tail to an ellipsis:
 *   • the size is rounded DOWN to 0.05pt;
 *   • only 97% of the available width is used. react-pdf applies font kerning
 *     on top of the raw advance widths measured here, so a name that fits by
 *     the metric can still be a hair too wide once it is laid out.
 */
const RECEIPT_FIT_WIDTH_SAFETY = 0.97;

const fitFontSize = (
  text: string,
  availableWidth: number,
  {
    maxSize,
    minSize,
    bold = false,
  }: { maxSize: number; minSize: number; bold?: boolean },
): number => {
  const sample = String(text ?? "");
  if (!sample) return maxSize;
  const widthAtMax = measureTextWidth(sample, 1, bold);
  if (widthAtMax <= 0) return maxSize;
  const exact = (availableWidth * RECEIPT_FIT_WIDTH_SAFETY) / widthAtMax;
  if (exact >= maxSize) return maxSize;
  if (exact <= minSize) return minSize;
  return Math.floor(exact * 20) / 20;
};

const normalizeCompanyIdentity = (
  config?: CompanyConfig | null,
  docSnapshot?: Record<string, unknown> | null,
) => {
  const issuer = resolveIssuerIdentity(
    config,
    (docSnapshot as Record<string, any>) || null,
  );
  const companyName = issuer.companyName || "Prime PRINTING";
  const rawPhone = pickFirstText(config?.phone, issuer.phone);
  return {
    companyName,
    legalName: issuer.legalName,
    taxId: issuer.taxId,
    companyAddress: issuer.address,
    rawPhone,
    formattedPhone: issuer.phone,
    companyPhone: issuer.phone,
    companyEmail: issuer.email,
    website: issuer.website,
  };
};

const resolveFooterText = (
  config: CompanyConfig | null | undefined,
  _paymentTermsLabel: string,
  _showPaymentTerms: boolean,
) => {
  const configuredFooter = pickFirstText(
    config?.footer,
    config?.receiptFooter,
    config?.transactionSettings?.pos?.receiptFooter,
  );
  if (configuredFooter) {
    return configuredFooter;
  }
  return "This is a computer-generated document. Scan QR Code to Verify.";
};

const buildFooterContactLine = (
  config?: CompanyConfig | null,
  docSnapshot?: Record<string, unknown> | null,
) => buildConfiguredFooterContactLine(config, (docSnapshot as Record<string, any>) || null);

/**
 * Narrow an untyped payload field to the status types the cancellation check
 * accepts. Only `string`, `boolean` and `undefined` are passed through; every
 * other runtime shape is treated as "no status" rather than coerced.
 */
const readStatus = (value: unknown): string | boolean | undefined => {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value;
  return undefined;
};

const isCancelledStatus = (status?: string | boolean, data?: any): boolean => {
  if (data?.isCancelled === true || data?.cancelled === true) return true;
  const str = String(
    status ||
      data?.status ||
      data?.transactionStatus ||
      data?.paymentStatus ||
      data?.orderStatus ||
      "",
  )
    .trim()
    .toLowerCase();
  return (
    str === "cancelled" ||
    str === "canceled" ||
    str === "void" ||
    str === "voided"
  );
};

const CancelledWatermark = ({
  colorMode = "brand",
}: { colorMode?: PrimeColorMode } = {}) => {
  const s = colorMode === "mono" ? docStylesMono : docStyles;
  return (
    <View style={s.watermarkContainer} fixed>
      <Text style={s.watermarkText}>CANCELLED</Text>
    </View>
  );
};

import { StatementSummaryTemplate } from "./StatementSummaryTemplate.tsx";
import { VerificationFooterBox } from "./VerificationFooter.tsx";
import { PortalCopyWatermark } from "./PortalCopyWatermark.tsx";

interface DocProps {
  type:
    | "INVOICE"
    | "BILL"
    | "CREDIT_MEMO"
    | "SALES_RECEIPT"
    | "WORK_ORDER"
    | "PO"
    | "DELIVERY_NOTE"
    | "QUOTATION"
    | "RECEIPT"
    | "ADVANCE_PAYMENT_RECEIPT"
    | "SUPPLIER_PAYMENT"
    | "POS_RECEIPT"
    | "ACCOUNT_STATEMENT"
    | "EXAMINATION_INVOICE"
    | "ACCOUNT_STATEMENT_SUMMARY"
    | "FISCAL_REPORT"
    | "SALES_EXCHANGE"
    | "ORDER"
    | "SALES_ORDER"
    | "SUBSCRIPTION"
    | "PRINTING_CONTRACT"
    | "CONTRACT_SCHEDULE"
    | "CONTRACT_COMPLETION_RECEIPT"
    | "GOODS_RECEIPT"
    | "PURCHASE_REQUISITION"
    | "VENDOR_CREDIT"
    | "EXPENSE_CLAIM"
    | "JOURNAL_ENTRY";
  data: PrimeDocData;
  configOverride?: CompanyConfig | null;
  /**
   * Rendering channel. 'erp' (default) renders a clean official document;
   * 'portal' renders the same document WITH the native PORTAL COPY watermark.
   * Established server-side by the backend — never inferred from the browser.
   */
  channel?: "erp" | "portal";
  /**
   * Print color mode. 'brand' (default) keeps full brand colors for
   * on-screen preview and downloads; 'mono' renders B/W for the printer
   * (text black, fills grayscale so backgrounds stay visible, logo
   * converted to grayscale upstream, QR untouched).
   */
  colorMode?: PrimeColorMode;
}

const SecurityFooter = ({
  data,
  companyName,
  legalFooterLine1,
  legalFooterLine2,
  companyPhone,
  fontScale = 1,
  // Presentation only: when true the footer flows with the content (rendered
  // once, after the final block) instead of repeating on every page.
  // Default false preserves the exact legacy behavior for all other docs.
  flowing = false,
  colorMode = "brand",
}: {
  data: Record<string, unknown>;
  companyName: string;
  legalFooterLine1: string;
  legalFooterLine2: string;
  companyPhone?: string;
  fontScale?: number;
  flowing?: boolean;
  colorMode?: PrimeColorMode;
}) => {
  const mode: PrimeColorMode = colorMode ?? "brand";
  const qrCodeDataUrl = resolvePdfQrCodeSource(
    String(data?.securityQrCodeDataUrl || "").trim(),
  );

  // Compact verification box (see VerificationFooterBox): the QR code itself
  // (which encodes the full signed verification URL) is unchanged.
  const isUnverifiableDraft =
    String(data?.qrSecurityStatus || "").trim() === "UNVERIFIABLE_OFFLINE_DRAFT" ||
    !String(data?.verificationToken || "").trim();

  const snapshotPhone = resolveIssuerIdentity(null, data).phone;
  const docRef = String(
    data?.number ||
      data?.invoiceNumber ||
      data?.documentNumber ||
      data?.statementNumber ||
      data?.orderNumber ||
      data?.salesOrderNumber ||
      data?.quotationNumber ||
      data?.receiptNumber ||
      data?.contractNumber ||
      data?.jobNumber ||
      data?.billNumber ||
      data?.creditNumber ||
      data?.paymentNumber ||
      "",
  ).trim();
  const qrPayload = String(data?.securityQrPayload || data?.verificationUrl || "").trim();
  const verificationUrl = String(data?.verificationUrl || data?.securityQrPayload || "").trim();
  const companyWebsite = String(
    (data?.company as any)?.website ||
      data?.companyWebsite ||
      data?.website ||
      getStoredCompanyConfig()?.website ||
      getStoredCompanyConfig()?.companyWebsite ||
      "",
  ).trim();

  const box = (
    <VerificationFooterBox
      companyName={companyName}
      companyPhone={companyPhone || snapshotPhone}
      companyWebsite={companyWebsite}
      documentNumber={docRef || undefined}
      documentHash={String(data?.documentHash || "").trim()}
      sealedAt={
        String(
          data?.sealedAt || data?.createdAtIso || data?.createdAt || data?.date || "",
        ).trim() || undefined
      }
      qrDataUrl={qrCodeDataUrl}
      qrPayload={qrPayload}
      verificationUrl={verificationUrl}
      fontScale={fontScale}
      colorMode={mode}
      unverifiableDraft={isUnverifiableDraft}
    />
  );

  // Flowing mode must not reuse the absolute-positioned shared style:
  // absolute elements anchor to their parent box and would overlay content.
  const flowingStyle = {
    flexDirection: "column" as const,
    gap: 0,
    width: "100%" as const,
  };

  const fixedStyle = {
    position: "absolute" as const,
    bottom: 26,
    left: 40,
    right: 40,
    flexDirection: "column" as const,
  };

  return (
    <View
      style={flowing ? flowingStyle : fixedStyle}
      fixed={!flowing}
      wrap={false}
    >
      {box}
    </View>
  );
};

const CleanInvoiceTemplate = ({
  type,
  data,
  config,
  templateSettings,
  channel,
  mode = "brand",
}: {
  type: string;
  data: Record<string, unknown>;
  config: CompanyConfig | null;
  templateSettings: ReturnType<typeof resolvePrimeTemplateSettings>;
  channel?: "erp" | "portal";
  mode?: PrimeColorMode;
}) => {
  const dataAny = data;
  const fontScale = templateSettings.bodyFontSize / 12;

  // Company Details
  const {
    companyName,
    legalName,
    taxId: companyTaxId,
    companyAddress,
    formattedPhone,
    companyPhone,
    companyEmail,
  } = normalizeCompanyIdentity(config, dataAny);
  const currency = resolveDocumentCurrency(dataAny, config);

  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const accentColor = templateSettings.accentColor || "#5a9e96";

  let docTitle = "INVOICE";
  if (type === "QUOTATION") docTitle = "QUOTATION";
  else if (type === "ORDER" || type === "SALES_ORDER") docTitle = "SALES ORDER";
  else if (type === "PO") docTitle = "PURCHASE ORDER";
  else if (type === "BILL") docTitle = "SUPPLIER BILL";
  else if (type === "CREDIT_MEMO") docTitle = "CREDIT MEMO";
  else if (type === "SALES_RECEIPT") docTitle = "SALES RECEIPT";
  else if (type === "EXAMINATION_INVOICE") docTitle = "EXAMINATION INVOICE";
  else if (type === "SUBSCRIPTION") docTitle = "RECURRING INVOICE";

  const pod = dataAny.proofOfDelivery as Record<string, unknown> | undefined;

  // Document Details
  const invoiceNumber = String(
    dataAny.invoiceNumber ||
      dataAny.billNumber ||
      dataAny.creditNumber ||
      dataAny.orderNumber ||
      dataAny.number ||
      dataAny.quotationNumber ||
      "",
  ).trim() || "DOC-DRAFT";
  const invoiceDate = String(dataAny.date || "").trim();
  const dueDate = dataAny.dueDate ? String(dataAny.dueDate) : undefined;

  const docTitleForMeta = `${docTitle} ${invoiceNumber}`;

  // Recipient Details (strictly from counterparty/recipient fields)
  const recipientIdentity = resolveRecipientIdentity(dataAny);
  const resolvedRecipientName =
    recipientIdentity.name ||
    String(pod?.receivedBy || dataAny.receivedBy || "").trim();
  const resolvedRecipientAddress =
    recipientIdentity.address ||
    String(pod?.address || pod?.deliveryLocation || "").trim();
  const resolvedRecipientPhoneRaw =
    recipientIdentity.phone ||
    String(pod?.receiverPhone || pod?.recipientPhone || pod?.phone || "").trim();
  const resolvedRecipientPhone = resolvedRecipientPhoneRaw
    ? formatPhone(resolvedRecipientPhoneRaw)
    : "";
  const resolvedRecipientEmail = recipientIdentity.email;
  const isVendorDoc = type === "PO" || type === "BILL";
  const showBranchColumns = !isVendorDoc && recipientIdentity.hasBranchOrDepartment;
  const distinctBranchAddress =
    recipientIdentity.branchAddress &&
    recipientIdentity.branchAddress.toLowerCase() !==
      recipientIdentity.billToAddress.toLowerCase()
      ? recipientIdentity.branchAddress
      : "";
  const distinctBranchPhoneRaw =
    recipientIdentity.branchPhone &&
    recipientIdentity.branchPhone !== recipientIdentity.billToPhone
      ? recipientIdentity.branchPhone
      : "";
  const distinctBranchPhone = distinctBranchPhoneRaw
    ? formatPhone(distinctBranchPhoneRaw)
    : "";
  const resolvedBillToPhone = recipientIdentity.billToPhone
    ? formatPhone(recipientIdentity.billToPhone)
    : "";
  const recipientSectionLabel = isVendorDoc
    ? "Vendor / Supplier"
    : type === "CREDIT_MEMO"
      ? "Credit To"
      : "Bill To";

  // Financials (preserve explicit zeros and persisted taxAmount/balanceDue)
  const items = (dataAny.items || []) as Array<Record<string, unknown>>;
  const subtotal = toFiniteMoney(dataAny.subtotal, 0);
  const amountPaid = toFiniteMoney(dataAny.amountPaid, 0);
  const tax = toFiniteMoney(dataAny.taxAmount ?? dataAny.tax, 0);
  const taxRateText = formatRateLabel(dataAny.taxRate);
  const discount = toFiniteMoney(dataAny.discount, 0);
  const otherCharges = toFiniteMoney(dataAny.otherCharges, 0);
  const rawTotal = dataAny.totalAmount ?? dataAny.total;
  const totalAmount =
    rawTotal !== undefined && rawTotal !== null && String(rawTotal).trim() !== ""
      ? toFiniteMoney(rawTotal, 0)
      : Math.max(0, subtotal - discount + otherCharges + tax);
  const showPaymentSummary =
    type !== "QUOTATION" && type !== "PO";
  const discountLabel = formatDiscountLabel(
    dataAny.discountType,
    dataAny.discountValue,
  );
  const discountAmountText =
    discount > 0 ? `-${currency} ${formatMoneyAmount(discount)}` : "";

  const showInvoiceBalances = templateSettings.showOutstandingAndWalletBalances;
  const resolvedWalletBalance = Number(dataAny.walletBalance || 0);
  const resolvedOutstandingBalance = Math.max(
    0,
    totalAmount - amountPaid,
  );

  const showPaymentTerms = templateSettings.showPaymentTerms;
  const showAccountSummary = templateSettings.showAccountSummary;
  const paymentTermsLabel =
    String(dataAny.paymentTerms || "").trim() ||
    getDefaultPaymentTermsLabel(config);
  const legalFooterLine1 = resolveFooterText(
    config,
    paymentTermsLabel,
    showPaymentTerms,
  );
  const legalFooterLine2 = buildFooterContactLine(config, dataAny);

  const renderRow = (item: any, i: number) => {
    const isService =
      item.category === "service" ||
      item.type === "service" ||
      item.isService === true;
    let formattedDesc =
      item.name ||
      item.productName ||
      item.product_name ||
      item.itemName ||
      item.item_name ||
      item.title ||
      item.label ||
      item.desc ||
      item.description ||
      "";
    let qty: string | number = item.qty;
    let unitPrice = item.price || (item.qty ? item.total / item.qty : 0);
    let total = item.total;

    // Quick Photocopy only (never QUICK-PRINT/normal). Display Qty as pages
    // ("13 pgs"), Price as stored per-sheet (never divided), Amount as
    // stored total (history preserved; equals sheets × price for new lines).
    const isQP = isQuickPhotocopyItem(item);
    if (isQP) {
      const display = getQuickPhotocopyLineDisplay(item, currency);
      qty = display.qty;
      unitPrice = display.unitPrice;
      const storedTotal = Number(item.total);
      total =
        Number.isFinite(storedTotal) && storedTotal > 0
          ? storedTotal
          : display.amount;
      // Rate appears exactly once (Price column) — never in the name.
      formattedDesc = display.name;
    } else if (isService) {
      const totalPages = item.totalPages || item.pages || 0;
      const copies = item.copies || item.qty || 1;
      const itemName =
        item.name ||
        item.productName ||
        item.product_name ||
        item.itemName ||
        item.item_name ||
        item.title ||
        item.label ||
        item.desc ||
        item.description ||
        "Service";
      if (totalPages > 0) {
        formattedDesc = `${itemName} (${totalPages} pages × ${copies} copies)`;
      }
    }

    return (
      <View
        key={i}
        style={{
          flexDirection: "row",
          borderBottomWidth: 0.5,
          borderBottomColor: monoLine(mode, "#e0e0e0"),
          minHeight: 24,
          alignItems: "center",
          paddingVertical: 4,
        }}
      >
        <Text
          style={{
            width: 44,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#334155"),
            textAlign: "center",
          }}
        >
          {i + 1}
        </Text>
        <Text
          style={{
            flex: 2,
            paddingHorizontal: 8,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#334155"),
          }}
        >
          {formattedDesc}
        </Text>
        <Text
          style={{
            width: 60,
            paddingHorizontal: 8,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#334155"),
            textAlign: "right",
          }}
        >
          {qty}
        </Text>
        <Text
          style={{
            width: 100,
            paddingHorizontal: 8,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#334155"),
            textAlign: "right",
          }}
        >
          {isQP
            ? formatQuickPhotocopyPriceLabel(unitPrice, currency)
            : `${currency} ${unitPrice.toFixed(2)}`}
        </Text>
        <Text
          style={{
            width: 100,
            paddingHorizontal: 8,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#334155"),
            textAlign: "right",
          }}
        >
          {currency} {total.toFixed(2)}
        </Text>
      </View>
    );
  };

  const isCancelled = isCancelledStatus(readStatus(dataAny.status), dataAny);
  const paginatedClean = isPaginatedDocumentType(type);

  return (
    <Document title={docTitleForMeta} author={companyName}>
      <Page
        size="A4"
        style={{
          padding: 40,
          paddingBottom: 100,
          fontFamily: templateSettings.fontFamily,
        }}
      >
        {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
        {isCancelled && <CancelledWatermark colorMode={mode} />}
        {paginatedClean && (
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(type, dataAny, resolvedRecipientName || "")}
            companyName={companyName}
            showPageNumber={type !== "INVOICE"}
          />
        )}
        {/* Header */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            marginBottom: 20,
          }}
        >
          <View style={{ flex: 1 }}>
            {!!logo ? (
              <Image
                src={logo}
                style={{ width: templateSettings.logoWidth, marginBottom: 10 }}
              />
            ) : (
              <Text
                style={{
                  fontSize: templateSettings.companyNameFontSize,
                  fontWeight: "bold",
                  color: monoText(mode, accentColor),
                  marginBottom: 8,
                }}
              >
                {companyName}
              </Text>
            )}
            {!!legalName && (
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: monoText(mode, "#475569"),
                  marginBottom: 2,
                }}
              >
                {legalName}
              </Text>
            )}
            {!!companyAddress && (
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: monoText(mode, "#64748b"),
                  lineHeight: 1.4,
                }}
              >
                {companyAddress}
              </Text>
            )}
            {!!companyPhone && (
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: monoText(mode, "#64748b"),
                  marginTop: 2,
                }}
              >
                {companyPhone}
              </Text>
            )}
            {!!companyEmail && (
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: monoText(mode, "#64748b"),
                  marginTop: 2,
                }}
              >
                {companyEmail}
              </Text>
            )}
            {!!companyTaxId && (
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: monoText(mode, "#64748b"),
                  marginTop: 2,
                }}
              >
                Tax ID / TPIN: {companyTaxId}
              </Text>
            )}
          </View>
          <View style={{ flex: 1, alignItems: "flex-end", textAlign: "right" }}>
            <Text
              style={{
                fontSize: 26 * fontScale,
                fontWeight: "300",
                color: monoText(mode, "#1e293b"),
                letterSpacing: 1.5,
              }}
            >
              {docTitle}
            </Text>
            <Text
              style={{
                fontSize: 11 * fontScale,
                color: monoText(mode, "#475569"),
                marginTop: 8,
                fontWeight: "bold",
              }}
            >
              {invoiceNumber}
            </Text>
          </View>
        </View>

        {/* Company and Client Info */}
        {showBranchColumns ? (
          <View style={{ marginBottom: 24 }}>
            <View style={{ flexDirection: "row", marginBottom: 16, gap: 30 }}>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#94a3b8"),
                    textTransform: "uppercase",
                    marginBottom: 6,
                    letterSpacing: 1,
                  }}
                >
                  BILL TO
                </Text>
                {!!recipientIdentity.billToName && (
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#1e293b"),
                      marginBottom: 4,
                    }}
                  >
                    {recipientIdentity.billToName}
                  </Text>
                )}
                {!!recipientIdentity.billToAddress && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 3,
                      lineHeight: 1.4,
                    }}
                  >
                    {recipientIdentity.billToAddress}
                  </Text>
                )}
                {!!resolvedBillToPhone && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {resolvedBillToPhone}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#94a3b8"),
                    textTransform: "uppercase",
                    marginBottom: 6,
                    letterSpacing: 1,
                  }}
                >
                  DEPARTMENT / BRANCH
                </Text>
                {!!recipientIdentity.branchDepartmentName && (
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#1e293b"),
                      marginBottom: 4,
                    }}
                  >
                    {recipientIdentity.branchDepartmentName}
                  </Text>
                )}
                {!!recipientIdentity.branchAccountCode && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 3,
                    }}
                  >
                    Branch Account: {recipientIdentity.branchAccountCode}
                  </Text>
                )}
                {!!distinctBranchAddress && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 2,
                      lineHeight: 1.35,
                    }}
                  >
                    {distinctBranchAddress}
                  </Text>
                )}
                {!!distinctBranchPhone && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {distinctBranchPhone}
                  </Text>
                )}
              </View>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                paddingTop: 10,
                borderTopWidth: 0.5,
                borderTopColor: monoLine(mode, "#e2e8f0"),
              }}
            >
              <View style={{ flexDirection: "row", gap: 24 }}>
                <View>
                  <Text
                    style={{
                      fontSize: 8 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#94a3b8"),
                      textTransform: "uppercase",
                      marginBottom: 2,
                      letterSpacing: 1,
                    }}
                  >
                    Date
                  </Text>
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                    }}
                  >
                    {invoiceDate}
                  </Text>
                </View>
                {Boolean(templateSettings.showDueDate) && !!dueDate && (
                  <View>
                    <Text
                      style={{
                        fontSize: 8 * fontScale,
                        fontWeight: "bold",
                        color: monoText(mode, "#94a3b8"),
                        textTransform: "uppercase",
                        marginBottom: 2,
                        letterSpacing: 1,
                      }}
                    >
                      Due Date
                    </Text>
                    <Text
                      style={{
                        fontSize: 10 * fontScale,
                        color: monoText(mode, "#1e293b"),
                        fontWeight: "bold",
                      }}
                    >
                      {dueDate}
                    </Text>
                  </View>
                )}
              </View>
              {!!dataAny.status && (
                <View
                  style={{
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    borderRadius: 4,
                    borderWidth: 1,
                    borderColor: monoLine(
                      mode,
                      getStatusTone(String(dataAny.status), mode).border,
                    ),
                    backgroundColor: monoFill(
                      mode,
                      getStatusTone(String(dataAny.status), mode).border + "15",
                    ),
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      color: monoText(
                        mode,
                        getStatusTone(String(dataAny.status), mode).text,
                      ),
                      fontWeight: "bold",
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    {String(dataAny.status).toUpperCase()}
                  </Text>
                </View>
              )}
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: "row", marginBottom: 30, gap: 30 }}>
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontSize: 8 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#94a3b8"),
                  textTransform: "uppercase",
                  marginBottom: 6,
                  letterSpacing: 1,
                }}
              >
                {recipientSectionLabel}
              </Text>
              {!!resolvedRecipientName && (
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#1e293b"),
                    marginBottom: 4,
                  }}
                >
                  {resolvedRecipientName}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.departmentLabel && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#334155"),
                    marginBottom: 2,
                  }}
                >
                  Department: {recipientIdentity.departmentLabel}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.parentSchoolLabel && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#475569"),
                    marginBottom: 2,
                  }}
                >
                  Institution: {recipientIdentity.parentSchoolLabel}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.accountCode && (
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: monoText(mode, "#64748b"),
                    marginBottom: 2,
                  }}
                >
                  Account #: {recipientIdentity.accountCode}
                </Text>
              )}
              {!!resolvedRecipientAddress && (
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#334155"),
                    marginBottom: 3,
                    lineHeight: 1.4,
                  }}
                >
                  {resolvedRecipientAddress}
                </Text>
              )}
              {!!resolvedRecipientPhone && (
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#334155"),
                  }}
                >
                  {resolvedRecipientPhone}
                </Text>
              )}
              {isVendorDoc && !!resolvedRecipientEmail && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#475569"),
                    marginTop: 2,
                  }}
                >
                  {resolvedRecipientEmail}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.taxId && (
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: monoText(mode, "#64748b"),
                    marginTop: 2,
                  }}
                >
                  Tax ID: {recipientIdentity.taxId}
                </Text>
              )}
            </View>
            <View style={{ flex: 1, alignItems: "flex-start" }}>
              <View style={{ marginBottom: 12 }}>
                <Text
                  style={{
                    fontSize: 8 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#94a3b8"),
                    textTransform: "uppercase",
                    marginBottom: 3,
                    letterSpacing: 1,
                  }}
                >
                  Date
                </Text>
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#1e293b"),
                    fontWeight: "bold",
                  }}
                >
                  {invoiceDate}
                </Text>
              </View>
              {Boolean(templateSettings.showDueDate) && !!dueDate && (
                <View style={{ marginBottom: 12 }}>
                  <Text
                    style={{
                      fontSize: 8 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#94a3b8"),
                      textTransform: "uppercase",
                      marginBottom: 3,
                      letterSpacing: 1,
                    }}
                  >
                    Due Date
                  </Text>
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                    }}
                  >
                    {dueDate}
                  </Text>
                </View>
              )}
            </View>
            <View
              style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
            >
              {!!dataAny.status && (
                <View
                  style={{
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    borderRadius: 4,
                    borderWidth: 1,
                    borderColor: monoLine(
                      mode,
                      getStatusTone(String(dataAny.status), mode).border,
                    ),
                    backgroundColor: monoFill(
                      mode,
                      getStatusTone(String(dataAny.status), mode).border + "15",
                    ),
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12 * fontScale,
                      color: monoText(
                        mode,
                        getStatusTone(String(dataAny.status), mode).text,
                      ),
                      fontWeight: "bold",
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    {String(dataAny.status).toUpperCase()}
                  </Text>
                </View>
              )}
            </View>
          </View>
        )}

        {/* Table representation */}
        <View style={{ marginBottom: 20 }}>
          <View
            style={{
              flexDirection: "row",
              backgroundColor: monoFill(mode, accentColor),
              borderRadius: 4,
              minHeight: 28,
              alignItems: "center",
            }}
          >
            <Text
              style={{
                width: 44,
                paddingHorizontal: 4,
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "center",
              }}
            >
              SN
            </Text>
            <Text
              style={{
                flex: 2,
                paddingHorizontal: 8,
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
              }}
            >
              Description
            </Text>
            <Text
              style={{
                width: 60,
                paddingHorizontal: 8,
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Qty
            </Text>
            <Text
              style={{
                width: 100,
                paddingHorizontal: 8,
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Price
            </Text>
            <Text
              style={{
                width: 100,
                paddingHorizontal: 8,
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Amount
            </Text>
          </View>
          {items.map(renderRow)}
        </View>

        {/* Totals Section */}
        {type === "PO" ? (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "flex-end",
              marginTop: 15,
            }}
          >
            <View style={{ minWidth: 220 }}>
              {hasSubtotalAdjustments(
                subtotal,
                totalAmount,
                discount,
                tax,
                Number(dataAny.roundingDifference || 0),
                otherCharges,
              ) && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Subtotal
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(subtotal)}
                  </Text>
                </View>
              )}
              {discount > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {discountLabel}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {discountAmountText}
                  </Text>
                </View>
              )}
              {otherCharges > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Other Charges
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(otherCharges)}
                  </Text>
                </View>
              )}
              {tax > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {taxRateText ? `Tax (${taxRateText})` : "Tax"}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(tax)}
                  </Text>
                </View>
              )}
              {dataAny.roundingDifference ? (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Rounding
                    {dataAny.roundingMethod
                      ? ` (${dataAny.roundingMethod})`
                      : ""}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(dataAny.roundingDifference)}
                  </Text>
                </View>
              ) : null}
              <View
                style={{
                  flexDirection: "row",
                  paddingVertical: 8,
                  backgroundColor: monoFill(mode, accentColor + "15"),
                  marginTop: 8,
                  borderRadius: 4,
                  paddingHorizontal: 8,
                }}
              >
                <Text
                  style={{
                    flex: 1,
                    fontSize: 11 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, accentColor),
                  }}
                >
                  Total Order Amount
                </Text>
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, accentColor),
                    textAlign: "right",
                  }}
                >
                  {currency} {formatMoneyAmount(totalAmount)}
                </Text>
              </View>
            </View>
          </View>
        ) : (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              marginTop: 15,
            }}
          >
            <View style={{ flex: 1.5, paddingRight: 40 }}>
              {/* Notes region */}
              {!!dataAny.notes && (
                <View>
                  <Text
                    style={{
                      fontSize: 8 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#94a3b8"),
                      textTransform: "uppercase",
                      marginBottom: 4,
                      letterSpacing: 1,
                    }}
                  >
                    Notes
                  </Text>
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      lineHeight: 1.4,
                    }}
                  >
                    {String(dataAny.notes)}
                  </Text>
                </View>
              )}
            </View>

            <View style={{ flex: 1, minWidth: 220 }}>
              {hasSubtotalAdjustments(
                subtotal,
                totalAmount,
                discount,
                tax,
                Number(dataAny.roundingDifference || 0),
                otherCharges,
              ) && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Subtotal
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(subtotal)}
                  </Text>
                </View>
              )}
              {discount > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {discountLabel}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {discountAmountText}
                  </Text>
                </View>
              )}
              {otherCharges > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Other Charges
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(otherCharges)}
                  </Text>
                </View>
              )}
              {tax > 0 && (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {taxRateText ? `Tax (${taxRateText})` : "Tax"}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(tax)}
                  </Text>
                </View>
              )}
              {dataAny.roundingDifference ? (
                <View style={{ flexDirection: "row", paddingVertical: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    Rounding
                    {dataAny.roundingMethod
                      ? ` (${dataAny.roundingMethod})`
                      : ""}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#1e293b"),
                      fontWeight: "bold",
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(dataAny.roundingDifference)}
                  </Text>
                </View>
              ) : null}

              {type !== "SUBSCRIPTION" && (
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    paddingVertical: 6,
                    borderTopWidth: 1,
                    borderColor: monoLine(mode, "#e2e8f0"),
                    marginTop: 4,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      flexShrink: 0,
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#1e293b"),
                    }}
                  >
                    {type === "QUOTATION"
                      ? "Quoted Amount"
                      : type === "CREDIT_MEMO"
                        ? "Credit Total"
                        : "Total Amount"}
                  </Text>
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#1e293b"),
                      textAlign: "right",
                    }}
                  >
                    {currency} {formatMoneyAmount(totalAmount)}
                  </Text>
                </View>
              )}

              {showPaymentSummary && type !== "SUBSCRIPTION" && (
                <>
                  <View
                    style={{
                      flexDirection: "row",
                      paddingVertical: 4,
                      marginTop: 4,
                      paddingTop: 4,
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 10 * fontScale,
                        color: monoText(mode, "#475569"),
                      }}
                    >
                      Amount Paid
                    </Text>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 10 * fontScale,
                        color: monoText(mode, "#1e293b"),
                        fontWeight: "bold",
                        textAlign: "right",
                      }}
                    >
                      {currency} {formatMoneyAmount(amountPaid)}
                    </Text>
                  </View>

                  <View
                    style={{
                      flexDirection: "row",
                      paddingVertical: 8,
                      backgroundColor: monoFill(mode, accentColor + "15"),
                      marginTop: 8,
                      borderRadius: 4,
                      paddingHorizontal: 8,
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 11 * fontScale,
                        fontWeight: "bold",
                        color: monoText(mode, accentColor),
                      }}
                    >
                      Balance Due
                    </Text>
                    <Text
                      style={{
                        fontSize: 11 * fontScale,
                        fontWeight: "bold",
                        color: monoText(mode, accentColor),
                        textAlign: "right",
                      }}
                    >
                      {currency} {formatMoneyAmount(Math.max(0, totalAmount - amountPaid))}
                    </Text>
                  </View>
                </>
              )}

              {type === "SUBSCRIPTION" && (
                <View
                  style={{
                    flexDirection: "row",
                    paddingVertical: 8,
                    backgroundColor: monoFill(mode, accentColor + "15"),
                    marginTop: 8,
                    borderRadius: 4,
                    paddingHorizontal: 8,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, accentColor),
                    }}
                  >
                    Recurring Total
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 11 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, accentColor),
                      textAlign: "right",
                    }}
                  >
                    {currency}{" "}
                    {totalAmount.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </Text>
                </View>
              )}
            </View>
          </View>
        )}

        {/* Outstanding Balance Statement */}
        {type === "INVOICE" &&
          showInvoiceBalances &&
          Number(dataAny?.totalCustomerOutstanding || 0) > 0 &&
          (() => {
            const totalOutstanding = Number(
              dataAny.totalCustomerOutstanding || 0,
            );
            const todayStr = new Date().toLocaleDateString("en-GB", {
              day: "numeric",
              month: "long",
              year: "numeric",
            });
            return (
              <View
                style={{
                  marginTop: 15,
                  padding: 8,
                  backgroundColor: monoFill(mode, "#f0f9ff"),
                  borderRadius: 4,
                  borderLeftWidth: 3,
                  borderLeftColor: monoLine(mode, "#0ea5e9"),
                }}
                wrap={false}
              >
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#0369a1"),
                    lineHeight: 1.4,
                  }}
                >
                  {"Your overall outstanding balance is "}
                  <Text style={{ fontWeight: "bold" }}>
                    {currency}{" "}
                    {totalOutstanding.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </Text>
                  {` as of ${todayStr}`}
                </Text>
              </View>
            );
          })()}

        {/* Footer info (Notes etc) */}
        <View wrap={false} style={{ marginTop: 15, flex: 1 }}>
          {showAccountSummary ? (
            <InvoiceInfoPanel
              colorMode={mode}
              type="account_summary"
              settings={templateSettings}
              data={dataAny}
              config={config}
              fontScale={fontScale}
            />
          ) : templateSettings.showPaymentTerms ? (
            <InvoiceInfoPanel
              colorMode={mode}
              type="payment_terms"
              settings={templateSettings}
              data={dataAny}
              config={config}
              fontScale={fontScale}
            />
          ) : null}
        </View>

        {/* Use the standard Security Footer at bottom */}
        <SecurityFooter
          colorMode={mode}
          data={dataAny}
          companyName={companyName}
          legalFooterLine1={legalFooterLine1}
          legalFooterLine2={legalFooterLine2}
          companyPhone={formattedPhone || companyPhone}
          fontScale={fontScale}
          flowing={paginatedClean}
        />
      </Page>
    </Document>
  );
};

const ModernInvoiceTemplate = ({
  type,
  data,
  config,
  templateSettings,
  channel,
  mode = "brand",
}: {
  type: string;
  data: Record<string, unknown>;
  config: CompanyConfig | null;
  templateSettings: ReturnType<typeof resolvePrimeTemplateSettings>;
  channel?: "erp" | "portal";
  mode?: PrimeColorMode;
}) => {
  const dataAny = data;
  const fontScale = templateSettings.bodyFontSize / 12;

  // Company Details
  const {
    companyName,
    legalName,
    taxId: companyTaxId,
    companyAddress,
    companyPhone,
    companyEmail,
  } = normalizeCompanyIdentity(config, dataAny);
  const currency = resolveDocumentCurrency(dataAny, config);

  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const accentColor = templateSettings.accentColor || "#739F99";
  const dueDate = dataAny.dueDate ? String(dataAny.dueDate) : undefined;

  let docTitle = "Invoice";
  if (type === "QUOTATION") docTitle = "Quotation Document";
  else if (type === "ORDER" || type === "SALES_ORDER") docTitle = "Sales Order";
  else if (type === "PO") docTitle = "Purchase Order";
  else if (type === "BILL") docTitle = "Supplier Bill";
  else if (type === "CREDIT_MEMO") docTitle = "Credit Memo";
  else if (type === "SALES_RECEIPT") docTitle = "Sales Receipt";
  else if (type === "EXAMINATION_INVOICE") docTitle = "Examination Invoice";
  else if (type === "SUBSCRIPTION") docTitle = "Recurring Invoice";
  else if (type === "INVOICE") docTitle = "Invoice";
  else {
    const titleCased = type
      .toLowerCase()
      .split(/[_\s]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    docTitle = titleCased || "Document";
  }

  const titleWords = docTitle.split(" ");
  const titleFirst = titleWords[0];
  const titleRest = titleWords.slice(1).join(" ");

  const pod = dataAny.proofOfDelivery as Record<string, unknown> | undefined;

  // Document Details
  const invoiceNumber = String(
    dataAny.invoiceNumber ||
      dataAny.billNumber ||
      dataAny.creditNumber ||
      dataAny.orderNumber ||
      dataAny.number ||
      dataAny.quotationNumber ||
      "",
  ).trim() || "DOC-DRAFT";
  const invoiceDate = String(dataAny.date || "").trim();

  const docTitleForMeta = `${docTitle} ${invoiceNumber}`;

  // Recipient Details (strictly from counterparty/recipient fields)
  const recipientIdentity = resolveRecipientIdentity(dataAny);
  const resolvedRecipientName =
    recipientIdentity.name ||
    String(pod?.receivedBy || dataAny.receivedBy || "").trim();
  const resolvedRecipientAddress =
    recipientIdentity.address ||
    String(pod?.address || pod?.deliveryLocation || "").trim();
  const resolvedRecipientPhoneRaw =
    recipientIdentity.phone ||
    String(pod?.receiverPhone || pod?.recipientPhone || pod?.phone || "").trim();
  const resolvedRecipientPhone = resolvedRecipientPhoneRaw
    ? formatPhone(resolvedRecipientPhoneRaw)
    : "";
  const resolvedRecipientEmail = recipientIdentity.email;
  const isVendorDoc = type === "PO" || type === "BILL";
  const showBranchColumns = !isVendorDoc && recipientIdentity.hasBranchOrDepartment;
  const distinctBranchAddress =
    recipientIdentity.branchAddress &&
    recipientIdentity.branchAddress.toLowerCase() !==
      recipientIdentity.billToAddress.toLowerCase()
      ? recipientIdentity.branchAddress
      : "";
  const distinctBranchPhoneRaw =
    recipientIdentity.branchPhone &&
    recipientIdentity.branchPhone !== recipientIdentity.billToPhone
      ? recipientIdentity.branchPhone
      : "";
  const distinctBranchPhone = distinctBranchPhoneRaw
    ? formatPhone(distinctBranchPhoneRaw)
    : "";
  const resolvedBillToPhone = recipientIdentity.billToPhone
    ? formatPhone(recipientIdentity.billToPhone)
    : "";
  const recipientSectionLabel = isVendorDoc
    ? "VENDOR / SUPPLIER"
    : type === "CREDIT_MEMO"
      ? "CREDIT TO"
      : "BILL TO";

  // Financials
  const items = (dataAny.items || []) as Array<Record<string, unknown>>;
  const subtotal = toFiniteMoney(dataAny.subtotal, 0);
  const amountPaid = toFiniteMoney(dataAny.amountPaid, 0);
  const tax = toFiniteMoney(dataAny.taxAmount ?? dataAny.tax, 0);
  const taxRateText = formatRateLabel(dataAny.taxRate);
  const discount = toFiniteMoney(dataAny.discount, 0);
  const otherCharges = toFiniteMoney(dataAny.otherCharges, 0);
  const rawTotal = dataAny.totalAmount ?? dataAny.total;
  const totalAmount =
    rawTotal !== undefined && rawTotal !== null && String(rawTotal).trim() !== ""
      ? toFiniteMoney(rawTotal, 0)
      : Math.max(0, subtotal - discount + otherCharges + tax);
  const showPaymentSummary = type !== "QUOTATION" && type !== "PO";
  const discountLabel = formatDiscountLabel(
    dataAny.discountType,
    dataAny.discountValue,
  );
  const discountAmountText =
    discount > 0 ? `-${currency} ${formatMoneyAmount(discount)}` : "";

  const showDueDate = templateSettings.showDueDate;
  const showInvoiceBalances = templateSettings.showOutstandingAndWalletBalances;
  const showAccountSummary = templateSettings.showAccountSummary;
  const resolvedOutstandingBalance = Math.max(
    0,
    totalAmount - amountPaid,
  );
  const outstandingDisplay =
    showInvoiceBalances && type === "INVOICE"
      ? resolvedOutstandingBalance
      : Math.max(0, totalAmount - amountPaid);
  const paymentTermsLabel =
    String(dataAny.paymentTerms || "").trim() ||
    getDefaultPaymentTermsLabel(config);
  const legalFooterLine1 = resolveFooterText(
    config,
    paymentTermsLabel,
    templateSettings.showPaymentTerms,
  );
  const legalFooterLine2 = buildFooterContactLine(config, dataAny);

  const qrCodeDataUrl = resolvePdfQrCodeSource(
    String(dataAny.securityQrCodeDataUrl || ""),
  );

  const renderRow = (item: any, i: number) => {
    const isService =
      item.category === "service" ||
      item.type === "service" ||
      item.isService === true;
    let formattedDesc =
      item.name ||
      item.productName ||
      item.product_name ||
      item.itemName ||
      item.item_name ||
      item.title ||
      item.label ||
      item.desc ||
      item.description ||
      "";
    let qty: string | number = item.qty;
    let unitPrice = item.price || (item.qty ? item.total / item.qty : 0);
    let total = item.total;

    // Quick Photocopy only: Qty "13 pgs", Price per-sheet (never divided).
    const isQP = isQuickPhotocopyItem(item);
    if (isQP) {
      const display = getQuickPhotocopyLineDisplay(item, currency);
      qty = display.qty;
      unitPrice = display.unitPrice;
      const storedTotal = Number(item.total);
      total =
        Number.isFinite(storedTotal) && storedTotal > 0
          ? storedTotal
          : display.amount;
      // Rate appears exactly once (Price column) — never in the name.
      formattedDesc = display.name;
    } else if (isService) {
      const totalPages = item.totalPages || item.pages || 0;
      const copies = item.copies || item.qty || 1;
      const itemName =
        item.name ||
        item.productName ||
        item.product_name ||
        item.itemName ||
        item.item_name ||
        item.title ||
        item.label ||
        item.desc ||
        item.description ||
        "Service";
      if (totalPages > 0) {
        formattedDesc = `${itemName} (${totalPages} pages × ${copies} copies)`;
      }
    }

    // B/W print keeps zebra striping visible: alternate rows print light
    // gray instead of being flattened to white.
    const bgColor =
      mode === "mono"
        ? i % 2 !== 0
          ? "#e9e9e9"
          : "#fff"
        : i % 2 !== 0
          ? "#F5F5F5"
          : "transparent";

    return (
      <View
        key={i}
        style={{
          flexDirection: "row",
          backgroundColor: bgColor,
          minHeight: 28,
          alignItems: "center",
          paddingVertical: 6,
          paddingHorizontal: 4,
        }}
      >
        <Text
          style={{
            width: 44,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "center",
          }}
        >
          {i + 1}
        </Text>
        <Text
          style={{
            flex: 2.2,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
          }}
        >
          {formattedDesc}
        </Text>
        <Text
          style={{
            width: 60,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {qty}
        </Text>
        <Text
          style={{
            width: 110,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {isQP
            ? formatQuickPhotocopyPriceLabel(unitPrice, currency)
            : `${currency} ${unitPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}`}
        </Text>
        <Text
          style={{
            width: 110,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {currency}{" "}
          {total.toLocaleString("en-US", { minimumFractionDigits: 2 })}
        </Text>
      </View>
    );
  };

  const isCancelled = isCancelledStatus(
    readStatus(dataAny.paymentStatus) || readStatus(dataAny.status),
    dataAny,
  );
  const paginatedModern = isPaginatedDocumentType(type);

  return (
    <Document title={docTitleForMeta} author={companyName}>
      <Page
        size="A4"
        style={{
          paddingVertical: 45,
          paddingHorizontal: 40,
          paddingBottom: 95,
          fontFamily: templateSettings.fontFamily,
          backgroundColor: "#FFFFFF",
        }}
      >
        {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
        {isCancelled && <CancelledWatermark colorMode={mode} />}
        {paginatedModern && (
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(type, dataAny, resolvedRecipientName || "")}
            companyName={companyName}
            showPageNumber={type !== "INVOICE"}
          />
        )}

        {/* Centered Logo & Company Header */}
        <View style={{ alignItems: "center", marginBottom: 1.5 }}>
          {!!logo ? (
            <Image src={logo} style={{ width: templateSettings.logoWidth }} />
          ) : (
            <Text
              style={{
                color: monoText(mode, "#222222"),
                fontSize: templateSettings.logoWidth * 0.4,
                fontWeight: "bold",
              }}
            >
              {companyName.charAt(0)}
            </Text>
          )}
        </View>

        {/* Invoice Huge Title */}
        <View style={{ alignItems: "center", marginBottom: 2 }}>
          <Text
            style={{
              fontSize: 48 * fontScale,
              color: monoText(mode, "#111111"),
            }}
          >
            <Text style={{ fontWeight: "heavy" }}>{titleFirst}</Text>
            {!!titleRest && (
              <Text
                style={{
                  fontStyle: "italic",
                  fontWeight: "normal",
                  color: monoText(mode, "#333333"),
                }}
              >
                {" "}
                {titleRest}
              </Text>
            )}
          </Text>
        </View>

        {/* Info Row: Number / Date */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            paddingHorizontal: 30,
            marginBottom: 20,
          }}
        >
          <Text
            style={{
              fontSize: 12 * fontScale,
              color: monoText(mode, "#222222"),
            }}
          >
            <Text style={{ fontWeight: "bold" }}>
              {type === "INVOICE" ? "Invoice Number:" : "Reference Number:"}
            </Text>{" "}
            {invoiceNumber}
          </Text>
          <Text
            style={{
              fontSize: 12 * fontScale,
              color: monoText(mode, "#222222"),
            }}
          >
            <Text style={{ fontWeight: "bold" }}>
              {type === "INVOICE" ? "Invoice Date:" : "Date:"}
            </Text>{" "}
            {invoiceDate}
          </Text>
        </View>

        {/* Columns: Company Info vs Bill To (or Company Info + 2-column Bill To / Department & Branch) */}
        {showBranchColumns ? (
          <View style={{ marginBottom: 24 }}>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                marginBottom: 18,
              }}
            >
              <View style={{ flex: 1, paddingRight: 20 }}>
                <View
                  style={{
                    backgroundColor: monoFill(mode, accentColor),
                    paddingVertical: 6,
                    paddingHorizontal: 12,
                    alignSelf: "flex-start",
                    marginBottom: 10,
                    minWidth: 150,
                  }}
                >
                  <Text
                    style={{
                      color: monoText(mode, "#ffffff"),
                      fontSize: 10 * fontScale,
                      fontWeight: "bold",
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    COMPANY INFO
                  </Text>
                </View>
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#111111"),
                    marginBottom: 3,
                  }}
                >
                  {companyName}
                </Text>
                {!!legalName && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 2,
                    }}
                  >
                    {legalName}
                  </Text>
                )}
                {!!companyAddress && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#444444"),
                      marginBottom: 3,
                    }}
                  >
                    {companyAddress}
                  </Text>
                )}
                {!!companyPhone && (
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      color: monoText(mode, "#333333"),
                      marginBottom: 3,
                    }}
                  >
                    {companyPhone}
                  </Text>
                )}
                {!!companyEmail && (
                  <Text
                    style={{
                      fontSize: 11 * fontScale,
                      color: monoText(mode, "#333333"),
                      marginBottom: 3,
                    }}
                  >
                    {companyEmail}
                  </Text>
                )}
                {!!companyTaxId && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 3,
                    }}
                  >
                    Tax ID / TPIN: {companyTaxId}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1, alignItems: "flex-end", justifyContent: "flex-start" }}>
                {!!dataAny.status && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, accentColor),
                      marginTop: 6,
                      textTransform: "uppercase",
                    }}
                  >
                    Status: {String(dataAny.status).toUpperCase()}
                  </Text>
                )}
              </View>
            </View>

            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                gap: 24,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: monoLine(mode, "#e2e8f0"),
              }}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#64748b"),
                    textTransform: "uppercase",
                    letterSpacing: 0.8,
                    marginBottom: 4,
                  }}
                >
                  BILL TO
                </Text>
                {!!recipientIdentity.billToName && (
                  <Text
                    style={{
                      fontSize: 12 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#111111"),
                      marginBottom: 3,
                    }}
                  >
                    {recipientIdentity.billToName}
                  </Text>
                )}
                {!!recipientIdentity.billToAddress && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      lineHeight: 1.4,
                    }}
                  >
                    {recipientIdentity.billToAddress}
                  </Text>
                )}
                {!!resolvedBillToPhone && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginTop: 2,
                    }}
                  >
                    {resolvedBillToPhone}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#64748b"),
                    textTransform: "uppercase",
                    letterSpacing: 0.8,
                    marginBottom: 4,
                  }}
                >
                  DEPARTMENT / BRANCH
                </Text>
                {!!recipientIdentity.branchDepartmentName && (
                  <Text
                    style={{
                      fontSize: 12 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#111111"),
                      marginBottom: 3,
                    }}
                  >
                    {recipientIdentity.branchDepartmentName}
                  </Text>
                )}
                {!!recipientIdentity.branchAccountCode && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 2,
                    }}
                  >
                    Branch Account: {recipientIdentity.branchAccountCode}
                  </Text>
                )}
                {!!distinctBranchAddress && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      lineHeight: 1.35,
                    }}
                  >
                    {distinctBranchAddress}
                  </Text>
                )}
                {!!distinctBranchPhone && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginTop: 2,
                    }}
                  >
                    {distinctBranchPhone}
                  </Text>
                )}
              </View>
            </View>
          </View>
        ) : (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              marginBottom: 30,
            }}
          >
            <View style={{ flex: 1, paddingRight: 20 }}>
              <View
                style={{
                  backgroundColor: monoFill(mode, accentColor),
                  paddingVertical: 6,
                  paddingHorizontal: 12,
                  alignSelf: "flex-start",
                  marginBottom: 12,
                  minWidth: 150,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#ffffff"),
                    fontSize: 10 * fontScale,
                    fontWeight: "bold",
                    textTransform: "uppercase",
                    letterSpacing: 1,
                  }}
                >
                  COMPANY INFO
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  marginBottom: 3,
                }}
              >
                {companyName}
              </Text>
              {!!legalName && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#475569"),
                    marginBottom: 2,
                  }}
                >
                  {legalName}
                </Text>
              )}
              {!!companyAddress && (
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#444444"),
                    marginBottom: 3,
                  }}
                >
                  {companyAddress}
                </Text>
              )}
              {!!companyPhone && (
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    color: monoText(mode, "#333333"),
                    marginBottom: 3,
                  }}
                >
                  {companyPhone}
                </Text>
              )}
              {!!companyEmail && (
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    color: monoText(mode, "#333333"),
                    marginBottom: 3,
                  }}
                >
                  {companyEmail}
                </Text>
              )}
              {!!companyTaxId && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#475569"),
                    marginBottom: 3,
                  }}
                >
                  Tax ID / TPIN: {companyTaxId}
                </Text>
              )}
              {!!dataAny.status && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, accentColor),
                    marginTop: 4,
                    textTransform: "uppercase",
                  }}
                >
                  Status: {String(dataAny.status).toUpperCase()}
                </Text>
              )}
            </View>

            <View style={{ flex: 1 }}>
              <View
                style={{
                  backgroundColor: monoFill(mode, accentColor),
                  paddingVertical: 6,
                  paddingHorizontal: 12,
                  alignSelf: "flex-end",
                  marginBottom: 12,
                  minWidth: 150,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#ffffff"),
                    fontSize: 10 * fontScale,
                    fontWeight: "bold",
                    textAlign: "right",
                    textTransform: "uppercase",
                    letterSpacing: 1,
                  }}
                >
                  {recipientSectionLabel}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                {!!resolvedRecipientName && (
                  <Text
                    style={{
                      fontSize: 12 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#111111"),
                      marginBottom: 4,
                    }}
                  >
                    {resolvedRecipientName}
                  </Text>
                )}
                {isVendorDoc && !!recipientIdentity.departmentLabel && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#334155"),
                      textAlign: "right",
                      marginBottom: 2,
                    }}
                  >
                    Department: {recipientIdentity.departmentLabel}
                  </Text>
                )}
                {isVendorDoc && !!recipientIdentity.parentSchoolLabel && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      textAlign: "right",
                      marginBottom: 2,
                    }}
                  >
                    Institution: {recipientIdentity.parentSchoolLabel}
                  </Text>
                )}
                {!!resolvedRecipientAddress && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#333333"),
                      textAlign: "right",
                      lineHeight: 1.4,
                    }}
                  >
                    {resolvedRecipientAddress}
                  </Text>
                )}
                {!!resolvedRecipientPhone && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#333333"),
                      textAlign: "right",
                      marginTop: 2,
                    }}
                  >
                    {resolvedRecipientPhone}
                  </Text>
                )}
                {isVendorDoc && !!resolvedRecipientEmail && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      textAlign: "right",
                      marginTop: 2,
                    }}
                  >
                    {resolvedRecipientEmail}
                  </Text>
                )}
                {isVendorDoc && !!recipientIdentity.taxId && (
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      color: monoText(mode, "#64748b"),
                      textAlign: "right",
                      marginTop: 2,
                    }}
                  >
                    Tax ID: {recipientIdentity.taxId}
                  </Text>
                )}
              </View>
            </View>
          </View>
        )}

        {/* Table representation */}
        <View style={{ marginBottom: 15 }}>
          <View
            style={{
              flexDirection: "row",
              backgroundColor: monoFill(mode, accentColor),
              paddingVertical: 8,
              paddingHorizontal: 4,
              alignItems: "center",
            }}
          >
            <Text
              style={{
                width: 44,
                paddingHorizontal: 4,
                fontSize: 11 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "center",
              }}
            >
              SN
            </Text>
            <Text
              style={{
                flex: 2.2,
                paddingHorizontal: 4,
                fontSize: 11 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
              }}
            >
              Description
            </Text>
            <Text
              style={{
                width: 60,
                paddingHorizontal: 4,
                fontSize: 11 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Qty
            </Text>
            <Text
              style={{
                width: 110,
                paddingHorizontal: 4,
                fontSize: 11 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Price
            </Text>
            <Text
              style={{
                width: 110,
                paddingHorizontal: 4,
                fontSize: 11 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#ffffff"),
                textAlign: "right",
              }}
            >
              Amount
            </Text>
          </View>
          {items.map(renderRow)}

          {/* Subtotal Gray Row (omitted when no discount, tax, or rounding applies) */}
          {hasSubtotalAdjustments(
            subtotal,
            totalAmount,
            discount,
            tax,
            Number(dataAny.roundingDifference || 0),
            otherCharges,
          ) && (
            <View
              style={{
                flexDirection: "row",
                backgroundColor: monoFill(mode, "#D9DEDE"),
                paddingVertical: 8,
                paddingHorizontal: 4,
                alignItems: "center",
                marginTop: 4,
              }}
            >
              <Text
                style={{
                  width: 44,
                  paddingHorizontal: 4,
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  textAlign: "center",
                }}
              >
                -
              </Text>
              <Text
                style={{
                  flex: 2.2,
                  paddingHorizontal: 4,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                }}
              >
                Subtotal
              </Text>
              <Text
                style={{
                  width: 60,
                  paddingHorizontal: 4,
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  textAlign: "right",
                }}
              >
                -
              </Text>
              <Text
                style={{
                  width: 100,
                  paddingHorizontal: 4,
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  textAlign: "right",
                }}
              >
                -
              </Text>
              <Text
                style={{
                  width: 100,
                  paddingHorizontal: 4,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  textAlign: "right",
                }}
              >
                {currency} {formatMoneyAmount(subtotal)}
              </Text>
            </View>
          )}
        </View>

        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            marginTop: 15,
          }}
        >
          {/* Notes Bottom Left */}
          <View style={{ width: 200 }}>
            {!!dataAny.notes && (
              <View style={{ marginTop: 10 }}>
                <Text
                  style={{
                    fontSize: 12 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#111111"),
                    marginBottom: 6,
                  }}
                >
                  Notes:
                </Text>
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#333333"),
                    lineHeight: 1.5,
                  }}
                >
                  {String(dataAny.notes)}
                </Text>
                <View
                  style={{
                    width: "100%",
                    height: 1,
                    backgroundColor: monoFill(mode, "#111111"),
                    marginTop: 15,
                  }}
                />
              </View>
            )}
          </View>

          {/* Totals Section */}
          <View style={{ width: 220 }}>
            {discount > 0 && (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 6,
                  paddingRight: 4,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  {discountLabel}
                </Text>
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  -{currency} {formatMoneyAmount(discount)}
                </Text>
              </View>
            )}
            {otherCharges > 0 && (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 6,
                  paddingRight: 4,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  Other Charges
                </Text>
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  {currency} {formatMoneyAmount(otherCharges)}
                </Text>
              </View>
            )}
            {tax > 0 && (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 6,
                  paddingRight: 4,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  {taxRateText ? `Tax (${taxRateText})` : "Tax"}
                </Text>
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  {currency} {formatMoneyAmount(tax)}
                </Text>
              </View>
            )}
            {dataAny.roundingDifference ? (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 6,
                  paddingRight: 4,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  Rounding
                  {dataAny.roundingMethod ? ` (${dataAny.roundingMethod})` : ""}
                </Text>
                <Text
                  style={{
                    color: monoText(mode, "#333333"),
                    fontSize: 11 * fontScale,
                  }}
                >
                  {currency} {formatMoneyAmount(dataAny.roundingDifference)}
                </Text>
              </View>
            ) : null}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 6,
                paddingRight: 4,
                borderTopWidth: 1,
                borderTopColor: monoLine(mode, "#CBD5E1"),
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#111111"),
                  fontWeight: "bold",
                  fontSize: 11 * fontScale,
                  flexShrink: 0,
                }}
              >
                {type === "QUOTATION"
                  ? "Quoted Amount"
                  : type === "CREDIT_MEMO"
                    ? "Credit Total"
                    : "Total Amount"}
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#111111"),
                  fontWeight: "bold",
                  fontSize: 11 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(totalAmount)}
              </Text>
            </View>
            {showPaymentSummary && (
              <>
                {amountPaid > 0 && (
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      paddingVertical: 6,
                      paddingRight: 4,
                    }}
                  >
                    <Text
                      style={{
                        color: monoText(mode, "#333333"),
                        fontSize: 11 * fontScale,
                      }}
                    >
                      Amount Paid
                    </Text>
                    <Text
                      style={{
                        color: monoText(mode, "#333333"),
                        fontSize: 11 * fontScale,
                      }}
                    >
                      -{currency} {formatMoneyAmount(amountPaid)}
                    </Text>
                  </View>
                )}
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    backgroundColor: monoFill(mode, "#Dce1e1"),
                    paddingVertical: 8,
                    paddingHorizontal: 6,
                    marginTop: 4,
                  }}
                >
                  <Text
                    style={{
                      color: monoText(mode, "#111111"),
                      fontWeight: "bold",
                      fontSize: 12 * fontScale,
                    }}
                  >
                    Balance Due
                  </Text>
                  <Text
                    style={{
                      color: monoText(mode, "#111111"),
                      fontWeight: "bold",
                      fontSize: 12 * fontScale,
                    }}
                  >
                    {currency} {formatMoneyAmount(outstandingDisplay)}
                  </Text>
                </View>
              </>
            )}
          </View>
        </View>

        {/* Outstanding Balance Statement */}
        {type === "INVOICE" &&
          showInvoiceBalances &&
          Number(dataAny?.totalCustomerOutstanding || 0) > 0 &&
          (() => {
            const totalOutstanding = Number(
              dataAny.totalCustomerOutstanding || 0,
            );
            const todayStr = new Date().toLocaleDateString("en-GB", {
              day: "numeric",
              month: "long",
              year: "numeric",
            });
            return (
              <View
                style={{
                  marginTop: 15,
                  padding: 8,
                  backgroundColor: monoFill(mode, "#f0f9ff"),
                  borderRadius: 4,
                  borderLeftWidth: 3,
                  borderLeftColor: monoLine(mode, "#0ea5e9"),
                }}
                wrap={false}
              >
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#0369a1"),
                    lineHeight: 1.4,
                  }}
                >
                  {"Your overall outstanding balance is "}
                  <Text style={{ fontWeight: "bold" }}>
                    {currency}{" "}
                    {totalOutstanding.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                    })}
                  </Text>
                  {` as of ${todayStr}`}
                </Text>
              </View>
            );
          })()}

        {/* Footer info (Terms, Signature, and Security Verification Footer) */}
        <View wrap={false} style={{ marginTop: 15, flex: 1 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "flex-start",
              gap: 20,
            }}
          >
            <View style={{ flexDirection: "column", flex: 1 }}>
              {showAccountSummary ? (
                <InvoiceInfoPanel
                  colorMode={mode}
                  type="account_summary"
                  settings={templateSettings}
                  data={dataAny}
                  config={config}
                  fontScale={fontScale}
                />
              ) : templateSettings.showPaymentTerms ? (
                <InvoiceInfoPanel
                  colorMode={mode}
                  type="payment_terms"
                  settings={templateSettings}
                  data={dataAny}
                  config={config}
                  fontScale={fontScale}
                />
              ) : null}
            </View>

            <View style={{ alignItems: "center", minWidth: 160 }}>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#222222"),
                  marginBottom: 8,
                }}
              >
                {showDueDate && dueDate
                  ? `Due Date: ${formatDateOnly(dueDate)}`
                  : invoiceDate
                    ? `Date: ${invoiceDate}`
                    : ""}
              </Text>
              <View
                style={{
                  width: "100%",
                  height: 30,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    fontFamily: templateSettings.fontFamily,
                    fontStyle: "italic",
                    fontSize: 22,
                    color: monoText(mode, "#111111"),
                  }}
                >
                  {companyName.split(" ")[0]}
                </Text>
              </View>
              <View
                style={{
                  width: "100%",
                  height: 1.5,
                  backgroundColor: monoFill(mode, "#444444"),
                  marginTop: 8,
                  marginBottom: 4,
                }}
              />
              {!!invoiceNumber && (
                <Text
                  style={{
                    fontSize: 8 * fontScale,
                    color: monoText(mode, "#666666"),
                  }}
                >
                  Ref: {invoiceNumber}
                </Text>
              )}
            </View>
          </View>
        </View>
        <SecurityFooter
          colorMode={mode}
          data={dataAny}
          companyName={companyName}
          legalFooterLine1={legalFooterLine1}
          legalFooterLine2={legalFooterLine2}
          companyPhone={companyPhone}
          fontScale={fontScale}
          flowing
        />
      </Page>
    </Document>
  );
};

const ProfessionalInvoiceTemplate = ({
  type,
  data,
  config,
  templateSettings,
  channel,
  mode = "brand",
}: {
  type: string;
  data: Record<string, unknown>;
  config: CompanyConfig | null;
  templateSettings: ReturnType<typeof resolvePrimeTemplateSettings>;
  channel?: "erp" | "portal";
  mode?: PrimeColorMode;
}) => {
  const dataAny = data;
  const fontScale = templateSettings.bodyFontSize / 12;

  // Company Details
  const {
    companyName,
    legalName,
    taxId: companyTaxId,
    companyAddress,
    formattedPhone,
    companyPhone,
    companyEmail,
  } = normalizeCompanyIdentity(config, dataAny);
  const currency = resolveDocumentCurrency(dataAny, config);

  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const accentColor = templateSettings.accentColor || "#E8450A";

  let docTitle = "INVOICE";
  if (type === "QUOTATION") docTitle = "QUOTATION";
  else if (type === "ORDER" || type === "SALES_ORDER") docTitle = "SALES ORDER";
  else if (type === "PO") docTitle = "PURCHASE ORDER";
  else if (type === "BILL") docTitle = "SUPPLIER BILL";
  else if (type === "CREDIT_MEMO") docTitle = "CREDIT MEMO";
  else if (type === "SALES_RECEIPT") docTitle = "SALES RECEIPT";
  else if (type === "EXAMINATION_INVOICE") docTitle = "EXAMINATION INVOICE";
  else if (type === "SUBSCRIPTION") docTitle = "RECURRING INVOICE";

  const pod = dataAny.proofOfDelivery as Record<string, unknown> | undefined;

  // Document Details
  const invoiceNumber = String(
    dataAny.invoiceNumber ||
      dataAny.billNumber ||
      dataAny.creditNumber ||
      dataAny.orderNumber ||
      dataAny.number ||
      dataAny.quotationNumber ||
      "",
  ).trim() || "DOC-DRAFT";
  const invoiceDate = String(dataAny.date || "").trim();
  const dueDate = dataAny.dueDate ? String(dataAny.dueDate) : undefined;

  const docTitleForMeta = `${docTitle} ${invoiceNumber}`;

  // Recipient Details
  const recipientIdentity = resolveRecipientIdentity(dataAny);
  const resolvedRecipientName =
    recipientIdentity.name ||
    String(pod?.receivedBy || dataAny.receivedBy || "").trim();
  const resolvedRecipientAddress =
    recipientIdentity.address ||
    String(pod?.address || pod?.deliveryLocation || "").trim();
  const resolvedRecipientPhoneRaw =
    recipientIdentity.phone ||
    String(pod?.receiverPhone || pod?.recipientPhone || pod?.phone || "").trim();
  const resolvedRecipientPhone = resolvedRecipientPhoneRaw
    ? formatPhone(resolvedRecipientPhoneRaw)
    : "";
  const resolvedRecipientEmail = recipientIdentity.email;
  const isVendorDoc = type === "PO" || type === "BILL";
  const showBranchColumns = !isVendorDoc && recipientIdentity.hasBranchOrDepartment;
  const distinctBranchAddress =
    recipientIdentity.branchAddress &&
    recipientIdentity.branchAddress.toLowerCase() !==
      recipientIdentity.billToAddress.toLowerCase()
      ? recipientIdentity.branchAddress
      : "";
  const distinctBranchPhoneRaw =
    recipientIdentity.branchPhone &&
    recipientIdentity.branchPhone !== recipientIdentity.billToPhone
      ? recipientIdentity.branchPhone
      : "";
  const distinctBranchPhone = distinctBranchPhoneRaw
    ? formatPhone(distinctBranchPhoneRaw)
    : "";
  const resolvedBillToPhone = recipientIdentity.billToPhone
    ? formatPhone(recipientIdentity.billToPhone)
    : "";
  const recipientSectionLabel = isVendorDoc
    ? "Vendor / Supplier"
    : type === "CREDIT_MEMO"
      ? "Credit To"
      : "Client";

  // Financials
  const items = (dataAny.items || []) as Array<Record<string, unknown>>;
  const subtotal = toFiniteMoney(dataAny.subtotal, 0);
  const amountPaid = toFiniteMoney(dataAny.amountPaid, 0);
  const tax = toFiniteMoney(dataAny.taxAmount ?? dataAny.tax, 0);
  const taxRateText = formatRateLabel(dataAny.taxRate);
  const discount = toFiniteMoney(dataAny.discount, 0);
  const otherCharges = toFiniteMoney(dataAny.otherCharges, 0);
  const rawTotal = dataAny.totalAmount ?? dataAny.total;
  const totalAmount =
    rawTotal !== undefined && rawTotal !== null && String(rawTotal).trim() !== ""
      ? toFiniteMoney(rawTotal, 0)
      : Math.max(0, subtotal - discount + otherCharges + tax);
  const showPaymentSummary = type !== "QUOTATION" && type !== "PO";
  const discountLabel = formatDiscountLabel(
    dataAny.discountType,
    dataAny.discountValue,
  );

  const showDueDate = templateSettings.showDueDate;
  const showInvoiceBalances = templateSettings.showOutstandingAndWalletBalances;
  const resolvedOutstandingBalance = Math.max(0, totalAmount - amountPaid);
  const outstandingDisplay =
    showInvoiceBalances && type === "INVOICE"
      ? resolvedOutstandingBalance
      : Math.max(0, totalAmount - amountPaid);

  const renderRow = (item: any, i: number) => {
    const isService =
      item.category === "service" ||
      item.type === "service" ||
      item.isService === true;
    let formattedDesc =
      item.name ||
      item.productName ||
      item.product_name ||
      item.itemName ||
      item.item_name ||
      item.title ||
      item.label ||
      item.desc ||
      item.description ||
      "";
    let qty: string | number = item.qty;
    let unitPrice = item.price || (item.qty ? item.total / item.qty : 0);
    let total = item.total;

    // Quick Photocopy only: Qty "13 pgs", Price per-sheet (never divided).
    const isQP = isQuickPhotocopyItem(item);
    if (isQP) {
      const display = getQuickPhotocopyLineDisplay(item, currency);
      qty = display.qty;
      unitPrice = display.unitPrice;
      const storedTotal = Number(item.total);
      total =
        Number.isFinite(storedTotal) && storedTotal > 0
          ? storedTotal
          : display.amount;
      // Rate appears exactly once (Price column) — never in the name.
      formattedDesc = display.name;
    } else if (isService) {
      const totalPages = item.totalPages || item.pages || 0;
      const copies = item.copies || item.qty || 1;
      const itemName =
        item.name ||
        item.productName ||
        item.product_name ||
        item.itemName ||
        item.item_name ||
        item.title ||
        item.label ||
        item.desc ||
        item.description ||
        "Service";
      if (totalPages > 0) {
        formattedDesc = `${itemName} (${totalPages} pages × ${copies} copies)`;
      }
    }

    return (
      <View
        key={i}
        style={{
          flexDirection: "row",
          borderBottomWidth: 0.5,
          borderBottomColor: monoLine(mode, "#eeeeee"),
          minHeight: 24,
          alignItems: "center",
          paddingVertical: 5,
        }}
      >
        <Text
          style={{
            width: 44,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "center",
          }}
        >
          {i + 1}
        </Text>
        <Text
          style={{
            flex: 2.2,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
          }}
        >
          {formattedDesc}
        </Text>
        <Text
          style={{
            width: 50,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {qty}
        </Text>
        <Text
          style={{
            width: 80,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {isQP
            ? formatQuickPhotocopyPriceLabel(unitPrice, currency)
            : `${currency} ${unitPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}`}
        </Text>
        <Text
          style={{
            width: 80,
            paddingHorizontal: 4,
            fontSize: 10 * fontScale,
            color: monoText(mode, "#333333"),
            textAlign: "right",
          }}
        >
          {currency}{" "}
          {total.toLocaleString("en-US", { minimumFractionDigits: 2 })}
        </Text>
      </View>
    );
  };

  const isCancelled = isCancelledStatus(readStatus(dataAny.status), dataAny);
  const paginatedProfessional = isPaginatedDocumentType(type);

  return (
    <Document title={docTitleForMeta} author={companyName}>
      <Page
        size="A4"
        style={{
          padding: 40,
          paddingBottom: 95,
          fontFamily: templateSettings.fontFamily,
          backgroundColor: "#ffffff",
        }}
      >
        {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
        {isCancelled && <CancelledWatermark colorMode={mode} />}
        {paginatedProfessional && (
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(type, dataAny, resolvedRecipientName || "")}
            companyName={companyName}
            showPageNumber={type !== "INVOICE"}
          />
        )}
        {/* Top Row */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginBottom: 15,
          }}
        >
          <View style={{ alignItems: "center", justifyContent: "center" }}>
            {!!logo ? (
              <Image src={logo} style={{ width: templateSettings.logoWidth }} />
            ) : (
              <Text
                style={{
                  color: monoText(mode, "#222222"),
                  fontSize: templateSettings.logoWidth * 0.4,
                  fontWeight: "bold",
                }}
              >
                {companyName.charAt(0)}
              </Text>
            )}
          </View>
          <View style={{ textAlign: "right", alignItems: "flex-end" }}>
            <Text
              style={{
                fontSize: 13 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#111111"),
                marginBottom: 2,
              }}
            >
              {companyName}
            </Text>
            {!!legalName && (
              <Text
                style={{
                  fontSize: 9.5 * fontScale,
                  color: monoText(mode, "#555555"),
                  lineHeight: 1.35,
                }}
              >
                {legalName}
              </Text>
            )}
            {!!companyAddress && (
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#444444"),
                  lineHeight: 1.4,
                }}
              >
                {companyAddress}
              </Text>
            )}
            {!!companyPhone && (
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#444444"),
                  lineHeight: 1.4,
                }}
              >
                {companyPhone}
              </Text>
            )}
            {!!companyEmail && (
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#444444"),
                  lineHeight: 1.4,
                }}
              >
                {companyEmail}
              </Text>
            )}
            {!!companyTaxId && (
              <Text
                style={{
                  fontSize: 9.5 * fontScale,
                  color: monoText(mode, "#555555"),
                  lineHeight: 1.35,
                }}
              >
                Tax ID / TPIN: {companyTaxId}
              </Text>
            )}
          </View>
        </View>

        {/* Main Row / Client Info */}
        {showBranchColumns ? (
          <View style={{ marginBottom: 22 }}>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                alignItems: "center",
                marginBottom: 14,
              }}
            >
              <View style={{ alignItems: "flex-end" }}>
                <Text
                  style={{
                    fontSize: 26 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#cccccc"),
                    letterSpacing: 2,
                  }}
                >
                  {docTitle}
                </Text>
                {!!dataAny.status && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, accentColor),
                      marginTop: 4,
                      textTransform: "uppercase",
                    }}
                  >
                    {String(dataAny.status).toUpperCase()}
                  </Text>
                )}
              </View>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                gap: 28,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    color: monoText(mode, "#999999"),
                    letterSpacing: 1.2,
                    textTransform: "uppercase",
                    marginBottom: 4,
                  }}
                >
                  BILL TO
                </Text>
                {!!recipientIdentity.billToName && (
                  <Text
                    style={{
                      fontSize: 13 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#111111"),
                      marginBottom: 2,
                    }}
                  >
                    {recipientIdentity.billToName}
                  </Text>
                )}
                {!!recipientIdentity.billToAddress && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      lineHeight: 1.4,
                    }}
                  >
                    {recipientIdentity.billToAddress}
                  </Text>
                )}
                {!!resolvedBillToPhone && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#555555"),
                      marginTop: 2,
                    }}
                  >
                    {resolvedBillToPhone}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    color: monoText(mode, "#999999"),
                    letterSpacing: 1.2,
                    textTransform: "uppercase",
                    marginBottom: 4,
                  }}
                >
                  DEPARTMENT / BRANCH
                </Text>
                {!!recipientIdentity.branchDepartmentName && (
                  <Text
                    style={{
                      fontSize: 13 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#111111"),
                      marginBottom: 2,
                    }}
                  >
                    {recipientIdentity.branchDepartmentName}
                  </Text>
                )}
                {!!recipientIdentity.branchAccountCode && (
                  <Text
                    style={{
                      fontSize: 10 * fontScale,
                      color: monoText(mode, "#475569"),
                      marginBottom: 2,
                    }}
                  >
                    Branch Account: {recipientIdentity.branchAccountCode}
                  </Text>
                )}
                {!!distinctBranchAddress && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#475569"),
                      lineHeight: 1.35,
                    }}
                  >
                    {distinctBranchAddress}
                  </Text>
                )}
                {!!distinctBranchPhone && (
                  <Text
                    style={{
                      fontSize: 9.5 * fontScale,
                      color: monoText(mode, "#555555"),
                      marginTop: 2,
                    }}
                  >
                    {distinctBranchPhone}
                  </Text>
                )}
              </View>
            </View>
          </View>
        ) : (
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "flex-start",
              marginBottom: 25,
            }}
          >
            <View>
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: monoText(mode, "#999999"),
                  letterSpacing: 1.2,
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}
              >
                {recipientSectionLabel}
              </Text>
              {!!resolvedRecipientName && (
                <Text
                  style={{
                    fontSize: 14 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#111111"),
                    marginBottom: 2,
                  }}
                >
                  {resolvedRecipientName}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.departmentLabel && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#333333"),
                    marginBottom: 2,
                  }}
                >
                  Department: {recipientIdentity.departmentLabel}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.parentSchoolLabel && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#555555"),
                    marginBottom: 2,
                  }}
                >
                  Institution: {recipientIdentity.parentSchoolLabel}
                </Text>
              )}
              {!!resolvedRecipientAddress && (
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#444444"),
                    lineHeight: 1.4,
                  }}
                >
                  {resolvedRecipientAddress}
                </Text>
              )}
              {!!resolvedRecipientPhone && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#555555"),
                    marginTop: 2,
                  }}
                >
                  {resolvedRecipientPhone}
                </Text>
              )}
              {isVendorDoc && !!resolvedRecipientEmail && (
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    color: monoText(mode, "#555555"),
                    marginTop: 2,
                  }}
                >
                  {resolvedRecipientEmail}
                </Text>
              )}
              {isVendorDoc && !!recipientIdentity.taxId && (
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: monoText(mode, "#666666"),
                    marginTop: 2,
                  }}
                >
                  Tax ID: {recipientIdentity.taxId}
                </Text>
              )}
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text
                style={{
                  fontSize: 28 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#cccccc"),
                  letterSpacing: 2,
                }}
              >
                {docTitle}
              </Text>
              {!!dataAny.status && (
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, accentColor),
                    marginTop: 4,
                    textTransform: "uppercase",
                  }}
                >
                  {String(dataAny.status).toUpperCase()}
                </Text>
              )}
            </View>
          </View>
        )}

        {/* Due Row */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "stretch",
            marginBottom: 25,
          }}
        >
          <View
            style={{
              backgroundColor: monoFill(mode, accentColor),
              paddingVertical: 12,
              paddingHorizontal: 16,
              flex: 1,
              justifyContent: "center",
            }}
          >
            {showPaymentSummary && type !== "SUBSCRIPTION" && type !== "CREDIT_MEMO" ? (
              <Text
                style={{
                  fontSize: 16 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#ffffff"),
                  letterSpacing: 1,
                }}
              >
                {type === "INVOICE" && showInvoiceBalances
                  ? "OUTSTANDING"
                  : "DUE"}{" "}
                — {currency} {formatMoneyAmount(outstandingDisplay)}
              </Text>
            ) : (
              <Text
                style={{
                  fontSize: 16 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#ffffff"),
                  letterSpacing: 1,
                }}
              >
                TOTAL — {currency} {formatMoneyAmount(totalAmount)}
              </Text>
            )}
          </View>
          <View
            style={{
              backgroundColor: "#ffffff",
              borderWidth: 1,
              borderColor: monoLine(mode, accentColor),
              paddingVertical: 10,
              paddingHorizontal: 14,
              minWidth: 160,
              justifyContent: "center",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                marginBottom: 4,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Date
              </Text>
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#444444"),
                }}
              >
                {invoiceDate}
              </Text>
            </View>
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Ref #
              </Text>
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#444444"),
                }}
              >
                {invoiceNumber}
              </Text>
            </View>
            {Boolean(showDueDate) && !!dueDate && (
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginTop: 4,
                }}
              >
                <Text
                  style={{
                    color: monoText(mode, "#999999"),
                    fontSize: 10 * fontScale,
                  }}
                >
                  Due
                </Text>
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#444444"),
                  }}
                >
                  {formatDateOnly(dueDate)}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Table representation */}
        <View style={{ marginBottom: 15 }}>
          <View
            style={{
              flexDirection: "row",
              borderBottomWidth: 1.5,
              borderBottomColor: monoLine(mode, "#222222"),
              paddingBottom: 6,
            }}
          >
            <Text
              style={{
                width: 44,
                paddingHorizontal: 4,
                fontSize: 9 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#666666"),
                letterSpacing: 1,
                textTransform: "uppercase",
                textAlign: "center",
              }}
            >
              SN
            </Text>
            <Text
              style={{
                flex: 2.2,
                paddingHorizontal: 4,
                fontSize: 9 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#666666"),
                letterSpacing: 1,
                textTransform: "uppercase",
              }}
            >
              Description
            </Text>
            <Text
              style={{
                width: 50,
                paddingHorizontal: 4,
                fontSize: 9 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#666666"),
                letterSpacing: 1,
                textTransform: "uppercase",
                textAlign: "right",
              }}
            >
              Qty
            </Text>
            <Text
              style={{
                width: 80,
                paddingHorizontal: 4,
                fontSize: 9 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#666666"),
                letterSpacing: 1,
                textTransform: "uppercase",
                textAlign: "right",
              }}
            >
              Price
            </Text>
            <Text
              style={{
                width: 80,
                paddingHorizontal: 4,
                fontSize: 9 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#666666"),
                letterSpacing: 1,
                textTransform: "uppercase",
                textAlign: "right",
              }}
            >
              Amount
            </Text>
          </View>
          {items.map(renderRow)}
        </View>

        {/* Totals Section */}
        <View style={{ alignSelf: "flex-end", width: 220, marginBottom: 25 }}>
          {hasSubtotalAdjustments(
            subtotal,
            totalAmount,
            discount,
            tax,
            Number(dataAny.roundingDifference || 0),
            otherCharges,
          ) && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Sub Total —
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(subtotal)}
              </Text>
            </View>
          )}
          {discount > 0 && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                {discountLabel} —
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                -{currency} {formatMoneyAmount(discount)}
              </Text>
            </View>
          )}
          {otherCharges > 0 && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Other Charges —
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(otherCharges)}
              </Text>
            </View>
          )}
          {tax > 0 && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                {taxRateText ? `Tax (${taxRateText}) —` : "Tax —"}
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(tax)}
              </Text>
            </View>
          )}
          {dataAny.roundingDifference ? (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Rounding
                {dataAny.roundingMethod ? ` (${dataAny.roundingMethod})` : ""} —
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(dataAny.roundingDifference)}
              </Text>
            </View>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              paddingVertical: 4,
              borderTopWidth: 0.5,
              borderTopColor: monoLine(mode, "#dddddd"),
              marginTop: 2,
            }}
          >
            <Text
              style={{
                color: monoText(mode, "#333333"),
                fontWeight: "bold",
                fontSize: 10.5 * fontScale,
                flexShrink: 0,
              }}
            >
              {type === "QUOTATION"
                ? "Quoted Amount —"
                : type === "CREDIT_MEMO"
                  ? "Credit Total —"
                  : "Total Amount —"}
            </Text>
            <Text
              style={{
                color: monoText(mode, "#111111"),
                fontWeight: "bold",
                fontSize: 10.5 * fontScale,
              }}
            >
              {currency} {formatMoneyAmount(totalAmount)}
            </Text>
          </View>
          {showPaymentSummary && amountPaid > 0 && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  color: monoText(mode, "#999999"),
                  fontSize: 10 * fontScale,
                }}
              >
                Amount Paid —
              </Text>
              <Text
                style={{
                  color: monoText(mode, "#555555"),
                  fontSize: 10 * fontScale,
                }}
              >
                -{currency} {formatMoneyAmount(amountPaid)}
              </Text>
            </View>
          )}
          {showPaymentSummary &&
          type !== "SUBSCRIPTION" &&
          type !== "CREDIT_MEMO" ? (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                marginTop: 3,
                paddingTop: 6,
                borderTopWidth: 0.5,
                borderTopColor: monoLine(mode, "#dddddd"),
              }}
            >
              <Text
                style={{
                  color: monoText(mode, accentColor),
                  fontWeight: "bold",
                  fontSize: 12 * fontScale,
                }}
              >
                Due Balance —
              </Text>
              <Text
                style={{
                  color: monoText(mode, accentColor),
                  fontWeight: "bold",
                  fontSize: 12 * fontScale,
                }}
              >
                {currency} {formatMoneyAmount(outstandingDisplay)}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Bottom Row */}
        <View
          wrap={false}
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginTop: 10,
            paddingTop: 15,
            borderTopWidth: 0.5,
            borderTopColor: monoLine(mode, "#eeeeee"),
            flex: 1,
            gap: 20,
          }}
        >
          <View style={{ flex: 1 }}>
            {!!dataAny.notes && (
              <View wrap={false} style={{ marginBottom: 15 }}>
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    fontWeight: "bold",
                    color: monoText(mode, "#999999"),
                    textTransform: "uppercase",
                    marginBottom: 4,
                    letterSpacing: 1,
                  }}
                >
                  Notes
                </Text>
                <Text
                  style={{
                    fontSize: 10 * fontScale,
                    color: monoText(mode, "#444444"),
                    lineHeight: 1.4,
                  }}
                >
                  {String(dataAny.notes)}
                </Text>
              </View>
            )}

            <View style={{ marginTop: 10 }}>
              <Text
                style={{
                  fontStyle: "italic",
                  fontSize: 15 * fontScale,
                  color: monoText(mode, "#555555"),
                  marginBottom: 4,
                  fontFamily: templateSettings.fontFamily,
                }}
              >
                {companyName}
              </Text>
              <Text
                style={{
                  fontWeight: "bold",
                  fontSize: 10 * fontScale,
                  color: monoText(mode, "#111111"),
                }}
              >
                {companyName}
              </Text>
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: monoText(mode, accentColor),
                  letterSpacing: 1,
                  textTransform: "uppercase",
                  marginTop: 2,
                }}
              >
                Authorized Signatory
              </Text>
            </View>
          </View>

          <View style={{ flex: 1, alignItems: "flex-end", textAlign: "right" }}>
            {templateSettings.showPaymentTerms &&
              config?.transactionSettings?.defaultPaymentTermsDays !==
                undefined && (
                <View wrap={false} style={{ marginBottom: 10 }}>
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#999999"),
                      letterSpacing: 1,
                      textTransform: "uppercase",
                      marginBottom: 3,
                    }}
                  >
                    Payment Method / Terms
                  </Text>
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      color: monoText(mode, "#666666"),
                      lineHeight: 1.6,
                    }}
                  >
                    {getDefaultPaymentTermsLabel(config)}
                  </Text>
                </View>
              )}

            <SecurityFooter
              colorMode={mode}
              data={dataAny}
              companyName={companyName}
              legalFooterLine1={resolveFooterText(
                config,
                getDefaultPaymentTermsLabel(config),
                templateSettings.showPaymentTerms,
              )}
              legalFooterLine2={buildFooterContactLine(config, dataAny)}
              companyPhone={formattedPhone || companyPhone}
              fontScale={fontScale}
              flowing
            />
          </View>
        </View>
      </Page>
    </Document>
  );
};

export const PrimeDocument = ({
  type,
  data: rawData,
  configOverride = null,
  customers = [],
  channel = "erp",
  colorMode = "brand",
}: DocProps & { customers?: any[] }) => {
  const data = stripTransportReserveFields(rawData);
  const mode: PrimeColorMode = colorMode ?? "brand";
  // Brand vs black-and-white print style set. Preview/download use brand;
  // the Print action re-renders with colorMode 'mono' (text black, fills
  // grayscale so backgrounds stay visible, rules black — logo is converted
  // to grayscale upstream, QR images are never recolored).
  const s = mode === "mono" ? docStylesMono : docStyles;
  const isFinancial =
    type === "INVOICE" ||
    type === "BILL" ||
    type === "CREDIT_MEMO" ||
    type === "SALES_RECEIPT" ||
    type === "PO" ||
    type === "QUOTATION" ||
    type === "ORDER" ||
    (type as string) === "SALES_ORDER" ||
    type === "SUBSCRIPTION";
  const dataAny = data as Record<string, unknown>;
  const pod = dataAny.proofOfDelivery as Record<string, unknown> | undefined;
  const config = configOverride || getStoredCompanyConfig();
  const templateSettings = resolvePrimeTemplateSettings(config);

  if (isFinancial && templateSettings.engine === "Clean") {
    return (
      <CleanInvoiceTemplate
        type={type}
        data={dataAny}
        config={config}
        templateSettings={templateSettings}
        channel={channel}
        mode={mode}
      />
    );
  }

  if (isFinancial && templateSettings.engine === "Professional") {
    return (
      <ProfessionalInvoiceTemplate
        type={type}
        data={dataAny}
        config={config}
        templateSettings={templateSettings}
        channel={channel}
        mode={mode}
      />
    );
  }

  if (isFinancial && templateSettings.engine === "Modern") {
    return (
      <ModernInvoiceTemplate
        type={type}
        data={dataAny}
        config={config}
        templateSettings={templateSettings}
        channel={channel}
        mode={mode}
      />
    );
  }

  const fontScale = templateSettings.bodyFontSize / 12;
  const showDueDate = templateSettings.showDueDate;
  const showPaymentTerms = templateSettings.showPaymentTerms;
  const showAccountSummary = templateSettings.showAccountSummary;
  const showConversionHistory =
    templateSettings.showConversionHistory !== false;
  const paymentTermsLabel =
    String(dataAny?.paymentTerms || "").trim() ||
    getDefaultPaymentTermsLabel(config);
  const {
    companyName,
    legalName,
    taxId: companyTaxId,
    companyAddress,
    formattedPhone,
    companyPhone,
    companyEmail,
  } = normalizeCompanyIdentity(config, dataAny);

  const companyContact = [formattedPhone, companyEmail]
    .filter(Boolean)
    .join(" | ");
  // Receipts print the street line only (no city/country suffix); every other
  // document keeps the full companyAddress block.
  const receiptCompanyAddress = buildReceiptCompanyAddress(config);
  const legalFooterLine1 = resolveFooterText(
    config,
    paymentTermsLabel,
    showPaymentTerms,
  );
  const legalFooterLine2 = buildFooterContactLine(config, dataAny);
  const currency = resolveDocumentCurrency(dataAny, config);
  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const showInvoiceBalances = templateSettings.showOutstandingAndWalletBalances;
  const resolvedWalletBalance = Number(dataAny?.walletBalance || 0);
  const resolvedOutstandingBalance = Math.max(
    0,
    Number(dataAny?.totalAmount || 0) - Number(dataAny?.amountPaid || 0),
  );
  const pageStyle = {
    fontFamily: templateSettings.fontFamily,
    fontSize: templateSettings.bodyFontSize,
  };
  const brandTextStyle = {
    fontFamily: templateSettings.fontFamily,
    fontSize: templateSettings.companyNameFontSize,
    fontWeight: "bold",
  };
  const titleStyle = {
    fontSize: 27.75 * fontScale,
  };
  const scaledFont = (size: number) => Number((size * fontScale).toFixed(2));
  // Contract documents (schedule + completion receipt) share ONE preamble
  // geometry: the same company-name shrink-to-fit and the same 18pt title
  // scale, so the two documents read as a matched pair.
  const contractPreambleTitleFontSize = scaledFont(18);
  const contractPreambleNameGutter = !!logo
    ? templateSettings.logoWidth + 12
    : 0;
  const contractPreambleNameAvailWidth =
    RECEIPT_CONTENT_WIDTH -
    (!!logo ? (templateSettings.logoWidth + 12) * 2 : 24);
  const contractPreambleNameFontSize = Math.max(
    8.5,
    Math.min(
      templateSettings.companyNameFontSize,
      contractPreambleNameAvailWidth /
        (Math.max(String(companyName).length, 1) * 0.6),
    ),
  );
  const renderBrandMark = (alignment: "left" | "right" = "right") =>
    !!logo ? (
      <Image
        src={logo}
        style={{
          width: templateSettings.logoWidth,
          marginBottom: alignment === "right" ? 0 : 10,
          // Statements and left-header documents pin the logo to the left margin
          ...(alignment === "left"
            ? { alignSelf: "flex-start", marginLeft: 0 }
            : null),
        }}
      />
    ) : (
      <Text
        style={{
          ...brandTextStyle,
          ...(alignment === "left" ? { marginBottom: 5 } : {}),
        }}
      >
        {companyName}
      </Text>
    );

  const isRightAligned = [
    "INVOICE",
    "BILL",
    "CREDIT_MEMO",
    "SALES_RECEIPT",
    "QUOTATION",
    "ORDER",
    "SALES_ORDER",
    "PO",
    "DELIVERY_NOTE",
    "EXAMINATION_INVOICE",
    "SALES_EXCHANGE",
    "SUBSCRIPTION",
  ].includes(type);
  const recipientSectionEnabledTypes = [
    "INVOICE",
    "BILL",
    "CREDIT_MEMO",
    "SALES_RECEIPT",
    "PO",
    "WORK_ORDER",
    "DELIVERY_NOTE",
    "QUOTATION",
    "EXAMINATION_INVOICE",
    "ORDER",
    "SALES_ORDER",
    "SUBSCRIPTION",
  ];
  const classicRecipientIdentity = resolveRecipientIdentity(dataAny);
  const resolvedRecipientName =
    classicRecipientIdentity.name ||
    String(pod?.receivedBy || dataAny.receivedBy || "").trim();
  const resolvedRecipientAddress =
    classicRecipientIdentity.address ||
    String(pod?.address || pod?.deliveryLocation || "").trim();
  const resolvedRecipientPhoneRaw =
    classicRecipientIdentity.phone ||
    String(pod?.receiverPhone || pod?.recipientPhone || pod?.phone || "").trim();
  const resolvedRecipientPhone = resolvedRecipientPhoneRaw
    ? formatPhone(resolvedRecipientPhoneRaw)
    : "";
  const shouldRenderRecipientSection = Boolean(
    recipientSectionEnabledTypes.includes(type) ||
    resolvedRecipientName ||
    resolvedRecipientAddress ||
    resolvedRecipientPhone,
  );
  const recipientLabel =
    type === "PO" || type === "BILL"
      ? "To Vendor"
      : type === "CREDIT_MEMO"
        ? "Credit To"
        : type === "EXAMINATION_INVOICE"
          ? "Customer"
          : "Bill To:";
  const resolveConversionSourceNumber = (doc: any) => {
    if (!doc?.conversionDetails) return "N/A";
    if (doc.conversionDetails.sourceNumber === "N/A" && "invoiceNumber" in doc)
      return doc.invoiceNumber;
    if (doc.conversionDetails.sourceNumber === "N/A" && "orderNumber" in doc)
      return doc.orderNumber;
    return doc.conversionDetails.sourceNumber || "N/A";
  };

  if (type === "SALES_EXCHANGE") {
    const d = data as Record<string, unknown>;
    const items = (d.items || []) as Array<Record<string, unknown>>;
    const cd = d.conversionDetails as Record<string, unknown> | undefined;

    const isCancelled = isCancelledStatus(readStatus(d.status), d);

    return (
      <Document
        title={`Sales Exchange - ${String(d.exchangeNumber)}`}
        author={companyName}
      >
        <Page size="A4" style={[s.page, pageStyle]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(type, d, resolvedRecipientName || "")}
            companyName={companyName}
          />
          {showConversionHistory && Boolean(d.isConverted) && !!cd && (
            <View
              style={[
                s.conversionBox,
                { position: "absolute", top: 40, right: 40, zIndex: 10 },
              ]}
            >
              <Text style={s.conversionTitle}>Conversion History</Text>
              <Text>
                Converted from {String(cd.sourceType)} {String(cd.sourceNumber)}
              </Text>
              <Text>on {String(cd.date)}</Text>
            </View>
          )}

          <View style={s.headerSection}>
            <View style={s.headerLeft}>
              <Text style={[s.title, titleStyle]}>Exchange Note</Text>
              <View style={s.infoText}>
                <Text>Exchange # : {String(d.exchangeNumber)}</Text>
                <Text>Date : {String(d.date)}</Text>
                <Text>Ref Invoice : {String(d.invoiceNumber)}</Text>
              </View>
            </View>
            <View style={s.headerRight}>{renderBrandMark("right")}</View>
          </View>

          <View style={[s.billingSection, { marginTop: 10 }]}>
            <View style={{ flex: 1 }}>
              {classicRecipientIdentity.hasBranchOrDepartment ? (
                <View style={{ flexDirection: "row", gap: 16 }}>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        fontWeight: "bold",
                        marginBottom: 4,
                        fontSize: 9,
                        textTransform: "uppercase",
                        color: monoText(mode, "#64748b"),
                      }}
                    >
                      BILL TO
                    </Text>
                    <Text style={{ fontSize: 11, fontWeight: "bold" }}>
                      {classicRecipientIdentity.billToName}
                    </Text>
                    {!!classicRecipientIdentity.billToAddress && (
                      <Text
                        style={{
                          fontSize: 9.5,
                          color: monoText(mode, "#475569"),
                          marginTop: 2,
                        }}
                      >
                        {classicRecipientIdentity.billToAddress}
                      </Text>
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{
                        fontWeight: "bold",
                        marginBottom: 4,
                        fontSize: 9,
                        textTransform: "uppercase",
                        color: monoText(mode, "#64748b"),
                      }}
                    >
                      DEPARTMENT / BRANCH
                    </Text>
                    <Text style={{ fontSize: 11, fontWeight: "bold" }}>
                      {classicRecipientIdentity.branchDepartmentName}
                    </Text>
                    {!!classicRecipientIdentity.branchAccountCode && (
                      <Text
                        style={{
                          fontSize: 9.5,
                          color: monoText(mode, "#475569"),
                          marginTop: 2,
                        }}
                      >
                        Branch Account: {classicRecipientIdentity.branchAccountCode}
                      </Text>
                    )}
                  </View>
                </View>
              ) : (
                <>
                  <Text
                    style={{
                      fontWeight: "bold",
                      marginBottom: 5,
                      fontSize: 10,
                      textTransform: "uppercase",
                      color: monoText(mode, "#64748b"),
                    }}
                  >
                    Customer
                  </Text>
                  <Text style={{ fontSize: 12, fontWeight: "bold" }}>
                    {String(d.customerName)}
                  </Text>
                  {!!resolvedRecipientAddress && (
                    <Text
                      style={{
                        fontSize: 10,
                        color: monoText(mode, "#475569"),
                        marginTop: 4,
                      }}
                    >
                      {resolvedRecipientAddress}
                    </Text>
                  )}
                  {!!resolvedRecipientPhone && (
                    <Text
                      style={{
                        fontSize: 10,
                        color: monoText(mode, "#475569"),
                        marginTop: 2,
                      }}
                    >
                      {resolvedRecipientPhone}
                    </Text>
                  )}
                </>
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontWeight: "bold",
                  marginBottom: 5,
                  fontSize: 10,
                  textTransform: "uppercase",
                  color: monoText(mode, "#64748b"),
                }}
              >
                Reason for Exchange
              </Text>
              <Text style={{ fontSize: 11 }}>{String(d.reason)}</Text>
            </View>
          </View>

          <View style={{ marginTop: 20 }}>
            <View style={s.tableHeader}>
              <Text style={s.colSn}>SN</Text>
              <Text style={s.colDesc}>Description</Text>
              <Text style={[s.colQty, { width: 60 }]}>Returned</Text>
              <Text style={[s.colQty, { width: 60 }]}>Replaced</Text>
              <Text style={s.colTotal}>Price Diff</Text>
            </View>
            {items.map((item: Record<string, unknown>, i: number) => (
              <View key={i} style={s.row}>
                <Text style={[s.colSn, { fontSize: 10 }]}>{i + 1}</Text>
                <Text style={[s.colDesc, { fontSize: 10 }]}>
                  {String(item.desc || "")}
                </Text>
                <Text style={[s.colQty, { width: 60, fontSize: 10 }]}>
                  {Number(item.qtyReturned)}
                </Text>
                <Text style={[s.colQty, { width: 60, fontSize: 10 }]}>
                  {Number(item.qtyReplaced)}
                </Text>
                <Text
                  style={[s.colTotal, { fontSize: 10, fontWeight: "bold" }]}
                >
                  {currency} {formatAmount(Number(item.priceDiff))}
                </Text>
              </View>
            ))}
          </View>

          {!!d.remarks && (
            <View
              style={{
                marginTop: 20,
                padding: 12,
                backgroundColor: monoFill(mode, "#f8fafc"),
                borderRadius: 6,
                borderLeftWidth: 3,
                borderLeftColor: monoLine(mode, "#3b82f6"),
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "bold",
                  marginBottom: 5,
                  textTransform: "uppercase",
                  color: monoText(mode, "#475569"),
                }}
              >
                Remarks / Special Instructions:
              </Text>
              <Text
                style={{
                  fontSize: 10,
                  color: monoText(mode, "#1e293b"),
                  lineHeight: 1.5,
                }}
              >
                {String(d.remarks)}
              </Text>
            </View>
          )}

          <View style={{ marginTop: 60 }}>
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <View style={{ width: 180, alignItems: "center" }}>
                <View
                  style={{
                    width: "100%",
                    borderTopWidth: 1,
                    borderColor: "#000",
                    marginBottom: 5,
                  }}
                />
                <Text style={{ fontSize: 10 }}>Customer Signature</Text>
                <Text style={{ fontSize: 8, color: monoText(mode, "#666") }}>
                  I accept the replacement items
                </Text>
              </View>
              <View style={{ width: 180, alignItems: "center" }}>
                <View
                  style={{
                    width: "100%",
                    borderTopWidth: 1,
                    borderColor: "#000",
                    marginBottom: 5,
                  }}
                />
                <Text style={{ fontSize: 10 }}>Authorized Officer</Text>
                <Text style={{ fontSize: 8, color: monoText(mode, "#666") }}>
                  Exchange approved & processed
                </Text>
              </View>
            </View>
          </View>

          <View wrap={false} style={{ marginTop: 10 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={d}
              companyName={companyName}
              legalFooterLine1={`This is a computer-generated Sales Exchange Note issued by ${companyName}.`}
              legalFooterLine2={buildFooterContactLine(config, d)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "RECEIPT") {
    const rc = data as ReceiptDoc;
    const isCancelled = isCancelledStatus(rc.paymentStatus, rc);
    const receiptBadge = resolveReceiptPaymentBadge(
      rc as unknown as {
        paymentStatus?: string;
        status?: string;
        isCancelled?: boolean;
        cancelled?: boolean;
      },
    );

    const appliedOrderRefs = rc.appliedOrders || [];
    const appliedInvoiceRefs = rc.appliedInvoices || [];
    const allocationRef =
      appliedOrderRefs.length === 1
        ? String(appliedOrderRefs[0])
        : appliedOrderRefs.length > 1
          ? `Multiple orders (${appliedOrderRefs.length})`
          : appliedInvoiceRefs.length === 1
            ? String(appliedInvoiceRefs[0])
            : appliedInvoiceRefs.length > 1
              ? `Invoices (${appliedInvoiceRefs.length})`
              : "Unallocated";
    const receiptAccount = String(rc.account || "").trim();
    const receiptReference = String(rc.paymentReference || "").trim();

    // Authoritative money figures (no fabricated values).
    const receiptAmountReceived = Number(rc.amountReceived ?? 0) || 0;
    const structuredAllocations = Array.isArray(rc.allocations) ? rc.allocations : [];
    const sumStructuredAllocated =
      structuredAllocations.length > 0
        ? structuredAllocations.reduce((s, a) => s + (Number(a.allocatedAmount) || 0), 0)
        : null;
    const hasExplicitApplied = rc.amountApplied !== undefined && rc.amountApplied !== null;
    const receiptAmountApplied =
      sumStructuredAllocated !== null
        ? sumStructuredAllocated
        : hasExplicitApplied
          ? Number(rc.amountApplied) || 0
          : 0;
    const explicitUnallocated =
      rc.unallocatedAmount !== undefined && rc.unallocatedAmount !== null
        ? Math.max(0, Number(rc.unallocatedAmount) || 0)
        : null;
    const receiptUnallocated =
      explicitUnallocated !== null
        ? explicitUnallocated
        : receiptAmountApplied > 0
          ? Math.max(0, Math.round((receiptAmountReceived - receiptAmountApplied) * 100) / 100)
          : Math.max(0, Number(rc.overpaymentAmount || rc.walletDeposit || 0) || 0);
    const receiptBalanceDue = Math.max(0, Number(rc.balanceDue ?? 0) || 0);
    const hasOutstandingBalance = receiptBalanceDue > 0.005;
    const isOverpaid =
      rc.paymentStatus === "OVERPAID" || receiptUnallocated > 0.005;
    const overpaymentAmount = Math.max(
      receiptUnallocated,
      Number(rc.overpaymentAmount || rc.walletDeposit || 0) || 0,
    );

    const legacyInvoiceTotal =
      Number(rc.invoiceTotal ?? 0) > 0
        ? Number(rc.invoiceTotal)
        : receiptAmountApplied > 0
          ? receiptAmountApplied + receiptBalanceDue
          : null;

    // Neutral reference palette matching the Invoice font settings.
    const ink = monoText(mode, "#0f172a");
    const bodyInk = monoText(mode, "#334155");
    const muted = monoText(mode, "#64748b");
    const hairline = monoLine(mode, "#e2e8f0");
    const strongRule = monoLine(mode, "#cbd5e1");
    const softFill = monoFill(mode, "#f8fafc");
    const statusGreen = monoText(mode, "#059669");

    const rHeadingSize = scaledFont(20);
    const rBodySize = scaledFont(10);
    const rSmallSize = scaledFont(9);
    const rMetaSize = scaledFont(10);
    const rSectionSize = scaledFont(10.5);
    const rLogoWidth = Math.min(templateSettings.logoWidth || 100, 108);

    const customerNameText = String(rc.customerName || "N/A");
    const receiptCustomerAddress = String(
      rc.customerAddress || rc.address || "",
    ).trim();
    // Customer email is intentionally not printed on the receipt.
    const contactDetailLine = [resolvedRecipientPhone].filter(Boolean).join("  ·  ");

    const receiptCompanyAddressFull = String(
      companyAddress || receiptCompanyAddress || "",
    ).trim();
    const receiptCompanyEmailPhone = [formattedPhone, companyEmail]
      .filter(Boolean)
      .join("  |  ") || companyContact;

    const statusDisplayLabel = isCancelled
      ? "CANCELLED"
      : "PAYMENT RECEIVED";
    const statusDisplayColor = isCancelled
      ? monoText(mode, "#64748b")
      : statusGreen;

    const receiptAckBase = `Receipt acknowledgement for payment of ${currency} ${formatAmount(receiptAmountReceived)} received from ${customerNameText}.`;
    const receiptAck = isCancelled
      ? "This payment receipt has been voided/cancelled and is no longer valid."
      : hasOutstandingBalance
        ? `${receiptAckBase} Outstanding invoice balance is ${currency} ${formatAmount(receiptBalanceDue)}.`
        : receiptAckBase;
    const extraNarrative = String(rc.narrative || "").trim();
    const showExtraNarrative =
      Boolean(extraNarrative) &&
      !isCancelled &&
      !/outstanding invoice balance is\s+\S*\s*0\.00/i.test(extraNarrative) &&
      extraNarrative.toLowerCase() !== receiptAck.toLowerCase();

    const metaInlineRow = (label: string, value: string, opts?: { boldValue?: boolean; color?: string }) => (
      <Text
        style={{
          fontSize: rMetaSize,
          color: ink,
          marginBottom: 4.5,
          lineHeight: 1.3,
        }}
      >
        <Text style={{ fontWeight: "bold" }}>{label}: </Text>
        <Text
          style={{
            fontWeight: opts?.boldValue ? "bold" : "normal",
            color: opts?.color || bodyInk,
          }}
        >
          {value}
        </Text>
      </Text>
    );

    const allocationRows: Array<{
      description: string;
      invoiceTotal: number | null;
      allocatedAmount: number;
      isUnallocated?: boolean;
    }> =
      structuredAllocations.length > 0
        ? [
            ...structuredAllocations.map((a) => ({
              description: (
                a.description ||
                `Invoice ${a.invoiceNumber}${a.invoiceDate ? ` (dated ${a.invoiceDate})` : ""}`
              ).replace(/^Payment applied to\s+/i, ""),
              invoiceTotal:
                a.invoiceTotal !== undefined && a.invoiceTotal !== null && Number(a.invoiceTotal) > 0
                  ? Number(a.invoiceTotal)
                  : null,
              allocatedAmount: Number(a.allocatedAmount) || 0,
            })),
            ...(receiptUnallocated > 0.005
              ? [
                  {
                    description: "Unallocated credit held on customer account",
                    invoiceTotal: null,
                    allocatedAmount: receiptUnallocated,
                    isUnallocated: true,
                  },
                ]
              : []),
          ]
        : [
            {
              description:
                appliedOrderRefs.length > 0
                  ? `Payment for Orders: ${appliedOrderRefs.join(", ")}`
                  : appliedInvoiceRefs.length > 0
                    ? `Payment for Invoices: ${appliedInvoiceRefs.join(", ")}`
                    : `Customer advance / unallocated payment (${rc.paymentMethod || "Payment"})`,
              invoiceTotal:
                appliedInvoiceRefs.length > 0 || appliedOrderRefs.length > 0
                  ? legacyInvoiceTotal
                  : null,
              allocatedAmount:
                receiptAmountApplied > 0 ? receiptAmountApplied : receiptAmountReceived,
              isUnallocated:
                appliedInvoiceRefs.length === 0 && appliedOrderRefs.length === 0,
            },
          ];

    return (
      <Document
        title={`Payment Receipt - ${rc.receiptNumber}`}
        author={companyName}
      >
        <Page size="A4" style={[s.page, pageStyle, { paddingTop: 38, paddingBottom: 56, paddingHorizontal: 40 }]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(
              type,
              rc as unknown as Record<string, unknown>,
              resolvedRecipientName || "",
            )}
            companyName={companyName}
          />

          {/* Header: Logo flush to left margin alongside company name & details */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 14,
            }}
          >
            {!!logo && (
              <View
                style={{
                  maxWidth: rLogoWidth,
                  marginRight: 14,
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <Image
                  src={logo}
                  style={{
                    maxWidth: rLogoWidth,
                    maxHeight: 54,
                    objectFit: "contain",
                  }}
                />
              </View>
            )}
            <View style={{ flex: 1, alignItems: "center" }}>
              <Text
                style={{
                  fontSize: rHeadingSize,
                  fontWeight: "bold",
                  color: ink,
                  lineHeight: 1.15,
                  marginBottom: 2,
                  textAlign: "center",
                }}
              >
                {companyName}
              </Text>
              {!!receiptCompanyAddressFull && (
                <Text style={{ fontSize: rSmallSize, color: bodyInk, lineHeight: 1.3, textAlign: "center" }}>
                  {receiptCompanyAddressFull}
                </Text>
              )}
              {!!receiptCompanyEmailPhone && (
                <Text style={{ fontSize: rSmallSize, color: muted, lineHeight: 1.3, marginTop: 1, textAlign: "center" }}>
                  {receiptCompanyEmailPhone}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              fontSize: rHeadingSize,
              fontWeight: "bold",
              color: ink,
              textAlign: "center",
              marginTop: 2,
              marginBottom: 12,
            }}
          >
            Payment Receipt
          </Text>

          {/* Customer Name row */}
          <View style={{ marginBottom: 8 }}>
            {classicRecipientIdentity.hasBranchOrDepartment ? (
              <View>
                <Text style={{ fontSize: rMetaSize, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{classicRecipientIdentity.billToName}</Text>
                </Text>
                <Text style={{ fontSize: rSmallSize, color: bodyInk, marginTop: 1.5 }}>
                  <Text style={{ fontWeight: "bold" }}>Department / Branch: </Text>
                  <Text>
                    {classicRecipientIdentity.branchDepartmentName}
                    {classicRecipientIdentity.branchAccountCode
                      ? ` (${classicRecipientIdentity.branchAccountCode})`
                      : ""}
                  </Text>
                </Text>
                {!!classicRecipientIdentity.billToAddress && (
                  <Text style={{ fontSize: rSmallSize, color: muted, marginTop: 1 }}>
                    {classicRecipientIdentity.billToAddress}
                  </Text>
                )}
              </View>
            ) : (
              <View>
                <Text style={{ fontSize: rMetaSize, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{customerNameText}</Text>
                </Text>
                {(receiptCustomerAddress || contactDetailLine) ? (
                  <Text style={{ fontSize: rSmallSize, color: muted, marginTop: 1.5 }}>
                    {[receiptCustomerAddress, contactDetailLine].filter(Boolean).join("  ·  ")}
                  </Text>
                ) : null}
              </View>
            )}
          </View>

          {/* Two-column receipt metadata matching the reference */}
          <View
            style={{
              flexDirection: "row",
              gap: 24,
              paddingBottom: 10,
              marginBottom: 14,
              borderBottomWidth: 0.8,
              borderBottomColor: hairline,
            }}
          >
            <View style={{ flex: 1 }}>
              {metaInlineRow("Receipt No", rc.receiptNumber)}
              {metaInlineRow("Reference", allocationRef)}
              {metaInlineRow("Currency", resolveReceiptCurrencyLabel(currency))}
            </View>
            <View style={{ flex: 1 }}>
              {metaInlineRow("Date", formatIsoDate(rc.date) || rc.date)}
              {metaInlineRow("Payment Method", rc.paymentMethod || "—")}
              {receiptReference ? metaInlineRow("Txn Reference", receiptReference) : null}
              {receiptAccount ? metaInlineRow("Account", receiptAccount) : null}
              {metaInlineRow("Status", statusDisplayLabel, {
                boldValue: true,
                color: statusDisplayColor,
              })}
            </View>
          </View>

          {/* Payment Details Table */}
          <Text
            style={{
              fontSize: rSectionSize,
              fontWeight: "bold",
              color: ink,
              marginBottom: 7,
            }}
          >
            Payment Details
          </Text>
          <View
            style={{
              borderWidth: 0.7,
              borderColor: strongRule,
              borderRadius: 2,
              marginBottom: 16,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                backgroundColor: softFill,
                borderBottomWidth: 0.7,
                borderBottomColor: strongRule,
              }}
            >
              <Text
                style={{
                  flex: 2.8,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Description
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  textAlign: "right",
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Invoice Total
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  textAlign: "right",
                }}
              >
                Amount Paid
              </Text>
            </View>

            {allocationRows.map((row, idx) => (
              <View
                key={`alloc-${idx}`}
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: 0.5,
                  borderBottomColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 2.8,
                    fontSize: rBodySize,
                    color: ink,
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                    lineHeight: 1.3,
                  }}
                >
                  {row.description}
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    color: bodyInk,
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  {row.invoiceTotal !== null ? `${currency} ${formatAmount(row.invoiceTotal)}` : "—"}
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    color: ink,
                    paddingVertical: 8,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(row.allocatedAmount)}
                </Text>
              </View>
            ))}

            {/* Amount Received total row */}
            <View
              wrap={false}
              style={{
                flexDirection: "row",
                borderBottomWidth: hasOutstandingBalance || (isOverpaid && overpaymentAmount > 0.005) ? 0.5 : 0,
                borderBottomColor: hairline,
              }}
            >
              <Text
                style={{
                  flex: 3.9,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Amount Received
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                }}
              >
                {currency} {formatAmount(receiptAmountReceived)}
              </Text>
            </View>

            {/* Outstanding Balance — hidden completely when K 0.00 */}
            {hasOutstandingBalance && (
              <View
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: isOverpaid && overpaymentAmount > 0.005 ? 0.5 : 0,
                  borderBottomColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 3.9,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: monoText(mode, "#b91c1c"),
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  Outstanding Balance
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: monoText(mode, "#b91c1c"),
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(receiptBalanceDue)}
                </Text>
              </View>
            )}

            {/* Unallocated / Wallet Credit — shown only when > 0 */}
            {isOverpaid && overpaymentAmount > 0.005 && (
              <View wrap={false} style={{ flexDirection: "row" }}>
                <Text
                  style={{
                    flex: 3.9,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: statusGreen,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  Unallocated Credit
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: statusGreen,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(overpaymentAmount)}
                </Text>
              </View>
            )}
          </View>

          {/* Payment Acknowledgement */}
          <View wrap={false} style={{ marginBottom: 14 }}>
            <Text
              style={{
                fontSize: rSectionSize,
                fontWeight: "bold",
                color: ink,
                marginBottom: 6,
              }}
            >
              Payment Acknowledgement
            </Text>
            <View
              style={{
                paddingVertical: 10,
                paddingHorizontal: 12,
                backgroundColor: softFill,
                borderWidth: 0.6,
                borderColor: hairline,
                borderRadius: 3,
              }}
            >
              <Text style={{ fontSize: rBodySize, color: bodyInk, lineHeight: 1.45 }}>
                {receiptAck}
              </Text>
              {showExtraNarrative && (
                <Text style={{ fontSize: rSmallSize, color: muted, lineHeight: 1.4, marginTop: 4 }}>
                  {extraNarrative}
                </Text>
              )}
            </View>
          </View>

          {/* Thank-you divider */}
          <View
            wrap={false}
            style={{
              borderTopWidth: 0.6,
              borderBottomWidth: 0.6,
              borderColor: hairline,
              paddingVertical: 10,
              marginBottom: 12,
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: rBodySize, color: bodyInk }}>
              Thank you for choosing{" "}
              <Text style={{ fontWeight: "bold", color: ink }}>{companyName}</Text>
            </Text>
          </View>

          <View wrap={false} style={{ marginTop: 2 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={{
                ...(rc as unknown as Record<string, unknown>),
                documentHash:
                  (rc as unknown as { documentHash?: string; contentHash?: string }).documentHash ||
                  (rc as unknown as { contentHash?: string }).contentHash ||
                  "",
              }}
              companyName={companyName}
              legalFooterLine1={resolveFooterText(config, "", false)}
              legalFooterLine2={buildFooterContactLine(config)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "ADVANCE_PAYMENT_RECEIPT") {
    const adv = data as AdvancePaymentReceiptDoc;
    const rawStatus = String(adv.status || "posted").trim().toLowerCase();
    const isCancelled = isCancelledStatus(rawStatus, adv) || rawStatus === "reversed";

    const advNumber = String(adv.advanceNumber || adv.receiptNumber || adv.number || "ADV").trim();
    const advAccount = String(adv.account || "").trim();
    const advReference = String(adv.paymentReference || "").trim();
    const liabilityLabel = [adv.liabilityAccountCode, adv.liabilityAccountName]
      .filter(Boolean)
      .join(" — ");

    const sourceTypeLabel =
      adv.sourceType === "quote"
        ? "Quotation"
        : adv.sourceType === "sales_order"
          ? "Sales Order"
          : "Unallocated";
    const sourceRefText = adv.sourceNumber
      ? `${sourceTypeLabel} ${adv.sourceNumber}`
      : "Unallocated (Departmental)";

    const amountReceived = Number(adv.amountReceived ?? 0) || 0;
    const allocatedAmount = Math.max(0, Number(adv.allocatedAmount ?? 0) || 0);
    const refundedAmount = Math.max(0, Number(adv.refundedAmount ?? 0) || 0);
    const availableBalance = Math.max(
      0,
      adv.availableBalance !== undefined && adv.availableBalance !== null
        ? Number(adv.availableBalance) || 0
        : Math.round((amountReceived - allocatedAmount - refundedAmount) * 100) / 100,
    );
    const sourceDocTotal =
      adv.sourceDocTotal !== undefined && adv.sourceDocTotal !== null && Number(adv.sourceDocTotal) > 0
        ? Number(adv.sourceDocTotal)
        : null;

    const ink = monoText(mode, "#0f172a");
    const bodyInk = monoText(mode, "#334155");
    const muted = monoText(mode, "#64748b");
    const hairline = monoLine(mode, "#e2e8f0");
    const strongRule = monoLine(mode, "#cbd5e1");
    const softFill = monoFill(mode, "#f8fafc");
    const statusGreen = monoText(mode, "#059669");
    const statusAmber = monoText(mode, "#b45309");

    const rHeadingSize = scaledFont(20);
    const rBodySize = scaledFont(10);
    const rSmallSize = scaledFont(9);
    const rMetaSize = scaledFont(10);
    const rSectionSize = scaledFont(10.5);
    const rLogoWidth = Math.min(templateSettings.logoWidth || 100, 108);

    const customerNameText = String(adv.customerName || "N/A");
    const receiptCustomerAddress = String(adv.customerAddress || adv.address || "").trim();
    const contactDetailLine = [resolvedRecipientPhone].filter(Boolean).join("  ·  ");

    const receiptCompanyAddressFull = String(
      companyAddress || receiptCompanyAddress || "",
    ).trim();
    const receiptCompanyEmailPhone =
      [formattedPhone, companyEmail].filter(Boolean).join("  |  ") || companyContact;

    const statusDisplayLabel = isCancelled
      ? "REVERSED"
      : rawStatus === "allocated"
        ? "RECEIVED"
        : rawStatus === "partially_allocated"
          ? "PARTIALLY ALLOCATED"
          : rawStatus === "refunded"
            ? "REFUNDED"
            : rawStatus === "partially_refunded"
              ? "PARTIALLY REFUNDED"
              : "ADVANCE RECEIVED";
    const statusDisplayColor = isCancelled
      ? monoText(mode, "#64748b")
      : rawStatus === "partially_allocated" || rawStatus === "partially_refunded"
        ? statusAmber
        : statusGreen;

    const advAckBase = `Receipt acknowledgement for advance payment of ${currency} ${formatAmount(amountReceived)} received from ${customerNameText}${
      adv.sourceNumber ? ` against ${sourceRefText}` : ""
    }.`;
    const advAck = isCancelled
      ? "This advance payment receipt has been reversed and is no longer valid."
      : availableBalance > 0.005
        ? `${advAckBase} Remaining unallocated advance balance held on account is ${currency} ${formatAmount(availableBalance)}.`
        : `${advAckBase} This advance has been fully applied/settled.`;
    const extraNotes = [adv.supportingEvidenceNote, adv.notes]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" · ");

    const metaInlineRow = (label: string, value: string, opts?: { boldValue?: boolean; color?: string }) => (
      <Text
        style={{
          fontSize: rMetaSize,
          color: ink,
          marginBottom: 4.5,
          lineHeight: 1.3,
        }}
      >
        <Text style={{ fontWeight: "bold" }}>{label}: </Text>
        <Text
          style={{
            fontWeight: opts?.boldValue ? "bold" : "normal",
            color: opts?.color || bodyInk,
          }}
        >
          {value}
        </Text>
      </Text>
    );

    const allocList = Array.isArray(adv.advanceAllocations) ? adv.advanceAllocations : [];

    return (
      <Document
        title={`Advance Payment Receipt - ${advNumber}`}
        author={companyName}
      >
        <Page size="A4" style={[s.page, pageStyle, { paddingTop: 38, paddingBottom: 56, paddingHorizontal: 40 }]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(
              type,
              adv as unknown as Record<string, unknown>,
              resolvedRecipientName || "",
            )}
            companyName={companyName}
          />

          {/* Header: Logo flush to left margin alongside company name & details */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 14,
            }}
          >
            {!!logo && (
              <View
                style={{
                  maxWidth: rLogoWidth,
                  marginRight: 14,
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <Image
                  src={logo}
                  style={{
                    maxWidth: rLogoWidth,
                    maxHeight: 54,
                    objectFit: "contain",
                  }}
                />
              </View>
            )}
            <View style={{ flex: 1, alignItems: "center" }}>
              <Text
                style={{
                  fontSize: rHeadingSize,
                  fontWeight: "bold",
                  color: ink,
                  lineHeight: 1.15,
                  marginBottom: 2,
                  textAlign: "center",
                }}
              >
                {companyName}
              </Text>
              {!!receiptCompanyAddressFull && (
                <Text style={{ fontSize: rSmallSize, color: bodyInk, lineHeight: 1.3, textAlign: "center" }}>
                  {receiptCompanyAddressFull}
                </Text>
              )}
              {!!receiptCompanyEmailPhone && (
                <Text style={{ fontSize: rSmallSize, color: muted, lineHeight: 1.3, marginTop: 1, textAlign: "center" }}>
                  {receiptCompanyEmailPhone}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              fontSize: rHeadingSize,
              fontWeight: "bold",
              color: ink,
              textAlign: "center",
              marginTop: 2,
              marginBottom: 12,
            }}
          >
            Advance Payment Receipt
          </Text>

          {/* Customer Name row */}
          <View style={{ marginBottom: 8 }}>
            {classicRecipientIdentity.hasBranchOrDepartment ? (
              <View>
                <Text style={{ fontSize: rMetaSize, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{classicRecipientIdentity.billToName}</Text>
                </Text>
                <Text style={{ fontSize: rSmallSize, color: bodyInk, marginTop: 1.5 }}>
                  <Text style={{ fontWeight: "bold" }}>Department / Branch: </Text>
                  <Text>
                    {classicRecipientIdentity.branchDepartmentName}
                    {classicRecipientIdentity.branchAccountCode
                      ? ` (${classicRecipientIdentity.branchAccountCode})`
                      : ""}
                  </Text>
                </Text>
                {!!classicRecipientIdentity.billToAddress && (
                  <Text style={{ fontSize: rSmallSize, color: muted, marginTop: 1 }}>
                    {classicRecipientIdentity.billToAddress}
                  </Text>
                )}
              </View>
            ) : (
              <View>
                <Text style={{ fontSize: rMetaSize, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{customerNameText}</Text>
                </Text>
                {(receiptCustomerAddress || contactDetailLine) ? (
                  <Text style={{ fontSize: rSmallSize, color: muted, marginTop: 1.5 }}>
                    {[receiptCustomerAddress, contactDetailLine].filter(Boolean).join("  ·  ")}
                  </Text>
                ) : null}
              </View>
            )}
          </View>

          {/* Two-column receipt metadata matching Payment Receipt */}
          <View
            style={{
              flexDirection: "row",
              gap: 24,
              paddingBottom: 10,
              marginBottom: 14,
              borderBottomWidth: 0.8,
              borderBottomColor: hairline,
            }}
          >
            <View style={{ flex: 1 }}>
              {metaInlineRow("Advance Receipt No", advNumber)}
              {metaInlineRow("Linked Document", sourceRefText)}
              {metaInlineRow("Currency", resolveReceiptCurrencyLabel(currency))}
              {liabilityLabel ? metaInlineRow("Liability Account", liabilityLabel) : null}
            </View>
            <View style={{ flex: 1 }}>
              {metaInlineRow("Date", formatIsoDate(adv.date) || adv.date)}
              {metaInlineRow("Payment Method", adv.paymentMethod || "—")}
              {advReference ? metaInlineRow("Txn Reference", advReference) : null}
              {advAccount ? metaInlineRow("Deposit Account", advAccount) : null}
              {metaInlineRow("Status", statusDisplayLabel, {
                boldValue: true,
                color: statusDisplayColor,
              })}
            </View>
          </View>

          {/* Advance Payment Details Table */}
          <Text
            style={{
              fontSize: rSectionSize,
              fontWeight: "bold",
              color: ink,
              marginBottom: 7,
            }}
          >
            Advance Payment Details
          </Text>
          <View
            style={{
              borderWidth: 0.7,
              borderColor: strongRule,
              borderRadius: 2,
              marginBottom: 16,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                backgroundColor: softFill,
                borderBottomWidth: 0.7,
                borderBottomColor: strongRule,
              }}
            >
              <Text
                style={{
                  flex: 2.8,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Description
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  textAlign: "right",
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Document Total
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  textAlign: "right",
                }}
              >
                Amount
              </Text>
            </View>

            {/* Primary Advance Receipt Line */}
            <View
              wrap={false}
              style={{
                flexDirection: "row",
                borderBottomWidth: 0.5,
                borderBottomColor: hairline,
              }}
            >
              <Text
                style={{
                  flex: 2.8,
                  fontSize: rBodySize,
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                  lineHeight: 1.3,
                }}
              >
                {adv.sourceNumber
                  ? `Customer Advance Deposit — ${sourceRefText}`
                  : `Unallocated Customer Advance (${adv.paymentMethod || "Payment"})`}
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  color: bodyInk,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                {sourceDocTotal !== null ? `${currency} ${formatAmount(sourceDocTotal)}` : "—"}
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                }}
              >
                {currency} {formatAmount(amountReceived)}
              </Text>
            </View>

            {/* Optional invoice allocations applied from this advance */}
            {allocList.map((al, idx) => (
              <View
                key={`adv-alloc-${idx}`}
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: 0.5,
                  borderBottomColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 2.8,
                    fontSize: rSmallSize,
                    color: bodyInk,
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  {al.entryType === "reversal"
                    ? `Allocation Reversal — Invoice ${al.invoiceNumber}`
                    : `Applied to Invoice ${al.invoiceNumber}`}
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rSmallSize,
                    color:
                      al.invoiceDocTotal != null && Number(al.invoiceDocTotal) > 0 ? bodyInk : muted,
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  {al.invoiceDocTotal != null && Number(al.invoiceDocTotal) > 0
                    ? `${currency} ${formatAmount(Number(al.invoiceDocTotal))}`
                    : "—"}
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rSmallSize,
                    color: bodyInk,
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {al.entryType === "reversal" ? "-" : ""}
                  {currency} {formatAmount(Math.abs(Number(al.allocatedAmount) || 0))}
                </Text>
              </View>
            ))}

            {/* Advance Amount Received */}
            <View
              wrap={false}
              style={{
                flexDirection: "row",
                borderBottomWidth: allocatedAmount > 0.005 || refundedAmount > 0.005 || availableBalance > 0.005 ? 0.5 : 0,
                borderBottomColor: hairline,
              }}
            >
              <Text
                style={{
                  flex: 3.9,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                  borderRightWidth: 0.5,
                  borderRightColor: hairline,
                }}
              >
                Advance Received
              </Text>
              <Text
                style={{
                  flex: 1.1,
                  fontSize: rBodySize,
                  fontWeight: "bold",
                  color: ink,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  textAlign: "right",
                }}
              >
                {currency} {formatAmount(amountReceived)}
              </Text>
            </View>

            {allocatedAmount > 0.005 && (
              <View
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: refundedAmount > 0.005 || availableBalance > 0.005 ? 0.5 : 0,
                  borderBottomColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 3.9,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: bodyInk,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  Allocated to Invoices
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: bodyInk,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(allocatedAmount)}
                </Text>
              </View>
            )}

            {refundedAmount > 0.005 && (
              <View
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: availableBalance > 0.005 ? 0.5 : 0,
                  borderBottomColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 3.9,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: bodyInk,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  Refunded
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: bodyInk,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(refundedAmount)}
                </Text>
              </View>
            )}

            {!isCancelled && availableBalance > 0.005 && (
              <View wrap={false} style={{ flexDirection: "row" }}>
                <Text
                  style={{
                    flex: 3.9,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: statusGreen,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                    borderRightWidth: 0.5,
                    borderRightColor: hairline,
                  }}
                >
                  Available Unallocated Balance
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: rBodySize,
                    fontWeight: "bold",
                    color: statusGreen,
                    paddingVertical: 7,
                    paddingHorizontal: 10,
                    textAlign: "right",
                  }}
                >
                  {currency} {formatAmount(availableBalance)}
                </Text>
              </View>
            )}
          </View>

          {/* Payment Acknowledgement */}
          <View wrap={false} style={{ marginBottom: 14 }}>
            <Text
              style={{
                fontSize: rSectionSize,
                fontWeight: "bold",
                color: ink,
                marginBottom: 6,
              }}
            >
              Advance Payment Acknowledgement
            </Text>
            <View
              style={{
                paddingVertical: 10,
                paddingHorizontal: 12,
                backgroundColor: softFill,
                borderWidth: 0.6,
                borderColor: hairline,
                borderRadius: 3,
              }}
            >
              <Text style={{ fontSize: rBodySize, color: bodyInk, lineHeight: 1.45 }}>
                {advAck}
              </Text>
              {Boolean(extraNotes) && (
                <Text style={{ fontSize: rSmallSize, color: muted, lineHeight: 1.4, marginTop: 4 }}>
                  {extraNotes}
                </Text>
              )}
            </View>
          </View>

          {/* Thank-you divider */}
          <View
            wrap={false}
            style={{
              borderTopWidth: 0.6,
              borderBottomWidth: 0.6,
              borderColor: hairline,
              paddingVertical: 10,
              marginBottom: 12,
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: rBodySize, color: bodyInk }}>
              Thank you for choosing{" "}
              <Text style={{ fontWeight: "bold", color: ink }}>{companyName}</Text>
            </Text>
          </View>

          <View wrap={false} style={{ marginTop: 2 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={{
                ...(adv as unknown as Record<string, unknown>),
                documentHash:
                  (adv as unknown as { documentHash?: string; contentHash?: string }).documentHash ||
                  (adv as unknown as { contentHash?: string }).contentHash ||
                  "",
              }}
              companyName={companyName}
              legalFooterLine1={resolveFooterText(config, "", false)}
              legalFooterLine2={buildFooterContactLine(config)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "PRINTING_CONTRACT") {
    const pc = data as PrintingContractDoc;
    const cancelled = isCancelledStatus(
      (pc as unknown as { status?: string }).status,
      pc as unknown as Record<string, unknown>,
    );
    const lifecycleStatus = String(pc.status || "")
      .trim()
      .toLowerCase();
    const renderableSignature = (raw: unknown): string | null => {
      const validated = normalizeSignatureDataUrl(String(raw || ""));
      const mime = (
        validated?.match(/^data:([^;]+);base64,/i)?.[1] || ""
      ).toLowerCase();
      return validated &&
        (mime === "image/png" || mime === "image/jpeg" || mime === "image/jpg")
        ? validated
        : null;
    };

    const companySigRecorded = pc.signatures?.company as any;
    const customerSigRecorded = pc.signatures?.customer as any;
    const hasRecordedSig = (sig: any) =>
      Boolean(
        sig &&
          (renderableSignature(sig.signatureDataUrl) ||
            (sig.signedAt && (String(sig.signatureText || "").trim() || String(sig.name || "").trim()))),
      );
    const lifecycleActiveOrDone =
      lifecycleStatus === "active" ||
      lifecycleStatus === "completed" ||
      lifecycleStatus === "exhausted";
    const fullySigned =
      Boolean(pc.fullySigned) ||
      (hasRecordedSig(companySigRecorded) && hasRecordedSig(customerSigRecorded)) ||
      lifecycleActiveOrDone;

    // ── One palette, one font family ────────────────────────────────────
    const ink = monoText(mode, "#0f172a");
    const softInk = monoText(mode, "#334155");
    const muted = monoText(mode, "#64748b");
    const accent = monoText(mode, "#1e3a8a");
    const hairline = monoLine(mode, "#e2e8f0");
    const strongRule = monoLine(mode, "#cbd5e1");
    const headerFill = monoFill(mode, "#f1f5f9");
    const softFill = monoFill(mode, "#f8fafc");
    const pageBackground = "#ffffff";
    const bodySize = scaledFont(10);

    const money = (value: number) =>
      `${currency} ${formatAmount(Number(value) || 0)}`;
    const readableDate = (value?: string) => {
      const raw = String(value || "").trim();
      if (!raw) return "";
      const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
      if (dmy) {
        const iso = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
        return formatIsoDate(iso) || raw;
      }
      const isoPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
      if (isoPrefix) return formatIsoDate(isoPrefix[1]) || isoPrefix[1];
      return formatIsoDate(raw) || formatDateOnly(raw);
    };
    const dateText = readableDate;

    const statusLabel =
      lifecycleStatus === "voided"
        ? "Voided"
        : lifecycleStatus === "cancelled" || lifecycleStatus === "canceled"
          ? "Cancelled"
          : lifecycleStatus === "expired"
            ? "Expired"
            : lifecycleStatus === "completed"
              ? "Completed"
              : lifecycleStatus === "exhausted"
                ? "Exhausted"
                : lifecycleStatus === "suspended"
                  ? "Suspended"
                  : lifecycleStatus === "active"
                    ? "Active"
                    : fullySigned
                      ? "Active"
                      : "Pending signature";
    const statusTone = cancelled
      ? {
          border: monoLine(mode, "#b91c1c"),
          text: monoText(mode, "#b91c1c"),
          fill: monoFill(mode, "#fef2f2"),
        }
      : fullySigned
        ? { border: accent, text: accent, fill: monoFill(mode, "#eff6ff") }
        : { border: strongRule, text: muted, fill: headerFill };

    const sectionHeading = (label: string, style?: any) => (
      <Text
        style={[
          {
            fontSize: scaledFont(11),
            fontWeight: "bold",
            letterSpacing: 0.8,
            textTransform: "uppercase",
            color: accent,
            marginBottom: 5,
          },
          style,
        ]}
      >
        {label}
      </Text>
    );

    const partyLine = (label: string, value?: string) =>
      value ? (
        <View style={{ flexDirection: "row", marginTop: 2.5 }}>
          <Text
            style={{
              width: 64,
              fontSize: scaledFont(8.5),
              color: muted,
              letterSpacing: 0.4,
              textTransform: "uppercase",
            }}
          >
            {label}
          </Text>
          <Text
            style={{ flex: 1, fontSize: scaledFont(10), color: softInk, lineHeight: 1.35 }}
          >
            {value}
          </Text>
        </View>
      ) : null;

    const termCell = (label: string, value: string) => (
      <View
        style={{
          flex: 1,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderRightWidth: 0.5,
          borderColor: hairline,
        }}
      >
        <Text
          style={{
            fontSize: scaledFont(8.5),
            letterSpacing: 0.5,
            textTransform: "uppercase",
            color: muted,
          }}
        >
          {label}
        </Text>
        <Text
          style={{
            fontSize: scaledFont(10.5),
            color: ink,
            fontWeight: "bold",
            marginTop: 2,
          }}
        >
          {value}
        </Text>
      </View>
    );

    const summaryLine = (
      label: string,
      value: string,
      options: { strong?: boolean; top?: boolean } = {},
    ) => (
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingVertical: options.strong ? 4 : 2.5,
          marginTop: options.top ? 3 : 0,
          borderTopWidth: options.top ? 0.8 : 0,
          borderColor: strongRule,
        }}
      >
        <Text
          style={{
            fontSize: options.strong ? scaledFont(11) : scaledFont(10),
            fontWeight: options.strong ? "bold" : "normal",
            color: options.strong ? ink : muted,
          }}
        >
          {label}
        </Text>
        <Text
          style={{
            fontSize: options.strong ? scaledFont(11) : scaledFont(10),
            fontWeight: options.strong ? "bold" : "normal",
            color: ink,
            textAlign: "right",
          }}
        >
          {value}
        </Text>
      </View>
    );

    const specRow = (label: string, value: string) => (
      <View
        key={`${label}:${value}`}
        wrap={false}
        style={{
          flexDirection: "row",
          borderTopWidth: 0.5,
          borderColor: hairline,
          paddingVertical: 4,
        }}
      >
        <Text
          style={{ width: 144, fontSize: scaledFont(10), color: muted, paddingRight: 8 }}
        >
          {label}
        </Text>
        <Text
          style={{ flex: 1, fontSize: scaledFont(10), color: softInk, lineHeight: 1.35 }}
        >
          {value}
        </Text>
      </View>
    );

    const clause = (index: number, title: string, body: string) => (
      <View
        key={`${index}:${title}`}
        wrap={false}
        style={{ flexDirection: "row", marginTop: 8 }}
      >
        <Text
          style={{
            width: 20,
            fontSize: bodySize,
            lineHeight: 1.4,
            fontWeight: "bold",
            color: accent,
          }}
        >
          {index}.
        </Text>
        <Text
          style={{
            flex: 1,
            fontSize: bodySize,
            lineHeight: 1.4,
            color: softInk,
          }}
        >
          <Text style={{ fontWeight: "bold", color: ink }}>{title}. </Text>
          {body}
        </Text>
      </View>
    );

    const signatureCard = (
      label: string,
      block:
        | {
            name: string;
            role: string;
            signatureDataUrl?: string | null;
            signatureText?: string | null;
            method?: string;
            signedAt: string;
          }
        | null
        | undefined,
      fallbackRole: string,
      fallbackSignedAt?: string,
      fallbackName?: string,
    ) => {
      const img = block ? renderableSignature(block.signatureDataUrl) : null;
      const typedText = String(block?.signatureText || "").trim();
      const signerDisplayName = String(block?.name || fallbackName || "").trim();
      const signedAt = block?.signedAt || (fullySigned ? fallbackSignedAt || "" : "");
      const isSigned =
        Boolean(img) ||
        Boolean(typedText) ||
        Boolean(block?.signedAt && signerDisplayName);
      return (
        <View
          style={{
            flex: 1,
            borderWidth: 0.5,
            borderColor: strongRule,
            borderRadius: 3,
            padding: 9,
            backgroundColor: pageBackground,
          }}
        >
          <Text
            style={{
              fontSize: scaledFont(8.5),
              fontWeight: "bold",
              letterSpacing: 1,
              textTransform: "uppercase",
              color: muted,
            }}
          >
            {label}
          </Text>
          <Text
            style={{
              fontSize: scaledFont(11),
              fontWeight: "bold",
              color: ink,
              marginTop: 5,
            }}
          >
            {signerDisplayName || "____________________________"}
          </Text>
          <Text style={{ fontSize: scaledFont(9.5), color: muted, marginTop: 1 }}>
            {block?.role || fallbackRole}
          </Text>
          <View
            style={{
              height: 42,
              justifyContent: "flex-end",
              alignItems: "center",
              marginTop: 8,
              borderBottomWidth: 0.5,
              borderColor: strongRule,
            }}
          >
            {img ? (
              <Image
                src={img}
                style={{
                  width: 118,
                  height: 34,
                  objectFit: "contain",
                  marginBottom: 2,
                }}
              />
            ) : isSigned ? (
              <Text
                style={{
                  fontSize: scaledFont(12.5),
                  color: accent,
                  fontStyle: "italic",
                  fontWeight: "bold",
                  marginBottom: 4,
                  textAlign: "center",
                }}
              >
                {typedText || signerDisplayName}
              </Text>
            ) : (
              <Text
                style={{
                  fontSize: scaledFont(9.5),
                  color: muted,
                  fontStyle: "italic",
                  marginBottom: 6,
                }}
              >
                Not signed
              </Text>
            )}
          </View>
          <Text
            style={{
              fontSize: scaledFont(8),
              letterSpacing: 0.4,
              textTransform: "uppercase",
              color: muted,
              marginTop: 2,
            }}
          >
            Signature
          </Text>
          <View
            style={{
              flexDirection: "row",
              marginTop: 8,
              alignItems: "flex-end",
            }}
          >
            <Text style={{ fontSize: scaledFont(9), color: muted }}>Date: </Text>
            <Text style={{ fontSize: scaledFont(9.5), color: ink }}>
              {signedAt ? readableDate(signedAt) : "—"}
            </Text>
          </View>
        </View>
      );
    };

    // Recorded free text is ADDITIVE. Short operator stubs such as
    // "42 learners 1900" are not terms and must not replace the standard
    // clauses; a real recorded term is printed as clause 11.
    const recordedTerms = String(pc.terms || "").trim();
    const termsAreStub =
      !recordedTerms ||
      (recordedTerms.length <= 48 &&
        /^(?:\d[\d,.\s]*\s*)?(?:learners?|candidates?|pupils?|students?|assessments?)?(?:\s*[\d,.\s]*)?$/i.test(
          recordedTerms,
        ));

    // The school/branch line is printed only when it is a real name different
    // from the client name — never a placeholder ("—", "_") or an internal id.
    const clientSchoolName = resolveSchoolNameForDocument(pc.schoolName);
    const clientSchool =
      clientSchoolName &&
      clientSchoolName.toLowerCase() !== String(pc.customerName || "").trim().toLowerCase()
        ? clientSchoolName
        : "";
    const clientLocation = [pc.customerAddress, pc.schoolZone]
      .filter(Boolean)
      .join(" · ");
    const deliveryPlace = [pc.deliveryMethod, pc.deliveryTimeline]
      .filter(Boolean)
      .join(", ");

    // The company's standing signature is configured once in Settings. The
    // contract's recorded company block still supplies the signer's printed
    // name and signature date when one was captured; the image itself is the
    // configured signature so every contract is signed consistently.
    const companySettingsSignature = renderableSignature(
      resolvePdfSignatureSource(config),
    );
    const recordedCompanySignature = pc.signatures?.company;
    const companySignatureBlock = companySettingsSignature
      ? {
          name: recordedCompanySignature?.name || companyName,
          role: recordedCompanySignature?.role || "Authorised signatory",
          signatureDataUrl: companySettingsSignature,
          signatureText: (recordedCompanySignature as any)?.signatureText || null,
          signedAt: recordedCompanySignature?.signedAt || (fullySigned ? pc.date : ""),
        }
      : recordedCompanySignature ||
        (fullySigned
          ? {
              name: companyName,
              role: "Authorised signatory",
              signatureDataUrl: null,
              signatureText: companyName,
              signedAt: pc.date,
            }
          : undefined);

    const clientDisplayName =
      resolveCustomerNameForDocument(pc.customerName, pc.schoolName) || clientSchool || "";
    const customerSignedAtFallback = String((pc as any).customerSignedAt || "").trim();
    const recordedCustomerSignature = pc.signatures?.customer as any;
    const customerSignatureBlock = recordedCustomerSignature
      ? {
          ...recordedCustomerSignature,
          name: recordedCustomerSignature.name || clientDisplayName,
          role: recordedCustomerSignature.role || "Authorised signatory",
          signatureText:
            recordedCustomerSignature.signatureText ||
            (recordedCustomerSignature.signatureDataUrl
              ? null
              : fullySigned || customerSignedAtFallback || recordedCustomerSignature.signedAt
                ? recordedCustomerSignature.name || clientDisplayName || "Signed electronically"
                : null),
          signedAt:
            recordedCustomerSignature.signedAt ||
            customerSignedAtFallback ||
            (fullySigned ? pc.date : ""),
        }
      : fullySigned || Boolean(customerSignedAtFallback)
        ? {
            name: clientDisplayName || "Authorised signatory",
            role: "Authorised signatory",
            signatureDataUrl: null,
            signatureText: clientDisplayName || "Signed electronically",
            signedAt: customerSignedAtFallback || pc.date,
          }
        : undefined;

    const lineSubtotal = (pc.lines || []).reduce(
      (sum, line) => sum + (Number(line.total) || 0),
      0,
    );
    const vatAmount = Math.max(0, Number(pc.vatAmount) || 0);
    const totalAmount =
      lineSubtotal > 0
        ? lineSubtotal + vatAmount
        : Math.max(0, Number(pc.prepaidAmount) || 0);
    const prepaidAmount = Math.max(0, Number(pc.prepaidAmount) || 0);
    const balanceDue = Math.max(0, totalAmount - prepaidAmount);

    const specRows: Array<[string, string]> = [];
    const candidature =
      pc.totalCandidature !== undefined
        ? pc.totalCandidature
        : pc.maxAssessments;
    if (candidature !== undefined && Number(candidature) > 0)
      specRows.push(["Candidates", String(candidature)]);
    if (pc.printPaperSummary)
      specRows.push(["Paper / pages", pc.printPaperSummary]);
    if (pc.printColorSummary) specRows.push(["Print", pc.printColorSummary]);
    if (pc.printTypeSummary)
      specRows.push(["Paper type / orientation", pc.printTypeSummary]);
    if (!pc.printPaperSummary && !pc.printColorSummary && pc.printSpecSummary) {
      specRows.push(["Printing specification", pc.printSpecSummary]);
    }
    const unitPrice =
      pc.chargePerCandidate !== undefined
        ? pc.chargePerCandidate
        : pc.assessmentPrice;
    if (Number(unitPrice) > 0) {
      specRows.push([
        "Pricing",
        `${money(Number(unitPrice))} per ${pc.chargePerCandidate !== undefined ? "candidate" : "assessment"}`,
      ]);
    }
    if (deliveryPlace) specRows.push(["Delivery", deliveryPlace]);
    if (pc.deliveryAddress)
      specRows.push(["Delivery point", pc.deliveryAddress]);
    if (pc.printFinishing) specRows.push(["Finishing", pc.printFinishing]);
    if (pc.printPackaging) specRows.push(["Packaging", pc.printPackaging]);
    if (pc.assessmentSittings)
      specRows.push(["Sittings", pc.assessmentSittings]);
    if (pc.assessmentSpec)
      specRows.push(["Assessment specification", pc.assessmentSpec]);
    const pricingNotes = stripChargePerCandidateSubstring(
      String(pc.pricingRulesSummary || ""),
    );
    // "Per candidate" is already stated by the Pricing row above; printing it
    // again as a note is duplication, not information. Keep the substantive
    // bits (discount, urgency, tax handling, free-form notes).
    const unitLabel =
      pc.chargePerCandidate !== undefined ? "candidate" : "assessment";
    const unitEchoRe = new RegExp(`^per[\\s_-]*${unitLabel}s?$`, "i");
    const pricingSegments = pricingNotes
      .split(" · ")
      .map((part) => part.trim())
      .filter(Boolean);
    if (pricingSegments.length > 1 && unitEchoRe.test(pricingSegments[0]))
      pricingSegments.shift();
    const informativePricingNotes = pricingSegments.join(" · ");
    if (informativePricingNotes && !unitEchoRe.test(informativePricingNotes)) {
      specRows.push(["Pricing notes", informativePricingNotes]);
    }
    if (!deliveryPlace && pc.deliveryTermsSummary)
      specRows.push(["Delivery", pc.deliveryTermsSummary]);
    if (pc.deliveryNotes) specRows.push(["Delivery notes", pc.deliveryNotes]);
    if (specRows.length === 0)
      specRows.push(["Specification", "As agreed between the parties."]);

    // ── Integrity block geometry ────────────────────────────────────────
    // The QR owns the verification URL, so the URL is never printed as text.
    // The full digest is printed as SELECTABLE text, split into two lines of
    // four 8-character blocks (single spaces) so it can be compared by eye
    // without being mistaken for an image.
    const qrCodeDataUrl = resolvePdfQrCodeSource(
      String((pc as any).securityQrCodeDataUrl || ""),
    );
    const verificationUrl = /^https?:\/\//i.test(
      String((pc as any).securityQrPayload || ""),
    )
      ? String((pc as any).securityQrPayload)
      : "";
    const verifyOrigin =
      (/^https?:\/\/([^/?#]+)/i.exec(verificationUrl) || [])[1] || "";
    const verifyAddress = verifyOrigin
      ? `${verifyOrigin}/verify`
      : "the address in the QR code";
    const contentHash = String(pc.contentHash || "")
      .trim()
      .toLowerCase();
    const hashGroups = contentHash.match(/.{1,8}/g) || [];
    const hashLines = [
      hashGroups.slice(0, 4).join(" "),
      hashGroups.slice(4, 8).join(" "),
    ].filter(Boolean);
    const shortCode =
      String(pc.integrityShortCode || "").trim() ||
      (hashGroups.length >= 2
        ? `${contentHash.slice(0, 4)}-${contentHash.slice(4, 8)}-${contentHash.slice(8, 12)}`
        : "");
    const generatedOn = (() => {
      const raw = String(pc.date || "").trim();
      const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
      if (dmy)
        return `${dmy[1].padStart(2, "0")}/${dmy[2].padStart(2, "0")}/${dmy[3]}`;
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
      if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
      return raw || "—";
    })();
    const metaLabel = (label: string) => (
      <Text
        style={{
          fontSize: scaledFont(8),
          letterSpacing: 0.5,
          textTransform: "uppercase",
          color: muted,
        }}
      >
        {label}
      </Text>
    );
    const metaValue = (value: string, mono = false) => (
      <Text
        style={{
          fontSize: scaledFont(9),
          color: ink,
          marginTop: 1.5,
          fontFamily: mono ? PRIME_MONO_FONT_FAMILY : undefined,
        }}
      >
        {value}
      </Text>
    );

    return (
      <Document
        title={`Printing Contract - ${pc.contractNumber}`}
        author={companyName}
      >
        <Page
          size="A4"
          style={[
            s.page,
            {
              paddingTop: 44,
              paddingHorizontal: 36,
              paddingBottom: 64,
              fontFamily: templateSettings.fontFamily,
              fontSize: bodySize,
              color: ink,
              backgroundColor: pageBackground,
            },
          ]}
        >
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {cancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={{
              title: "Contract",
              number: String(pc.contractNumber || ""),
              customer: String(pc.customerName || ""),
            }}
            companyName={companyName}
            pagePrefix={`Contract ${pc.contractNumber}`}
          />

          {/* ── 1. Header ─────────────────────────────────────────────── */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "flex-start",
              paddingBottom: 10,
              borderBottomWidth: 0.8,
              borderColor: strongRule,
              marginBottom: 12,
            }}
          >
            <View style={{ flex: 1, paddingRight: 14 }}>
              {logo ? (
                <Image
                  src={logo}
                  style={{ width: Math.min(templateSettings.logoWidth, 120) }}
                />
              ) : (
                <Text style={{ fontSize: scaledFont(14), fontWeight: "bold", color: ink }}>
                  {companyName}
                </Text>
              )}
            </View>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <Text
                style={{
                  fontSize: scaledFont(20),
                  fontWeight: "bold",
                  letterSpacing: 0.4,
                  color: accent,
                }}
              >
                PRINTING CONTRACT
              </Text>
              <Text
                style={{
                  fontSize: scaledFont(11),
                  fontWeight: "bold",
                  color: ink,
                  marginTop: 3,
                }}
              >
                {pc.contractNumber}
              </Text>
              <Text style={{ fontSize: scaledFont(10), color: muted, marginTop: 2 }}>
                Issued {readableDate(pc.date)} · Version {pc.version}
              </Text>
              <Text style={{ fontSize: scaledFont(10), color: muted, marginTop: 1 }}>
                {fullySigned ? "Fully signed" : "Awaiting signatures"}
              </Text>
              <View
                style={{
                  marginTop: 4,
                  borderWidth: 0.6,
                  borderColor: statusTone.border,
                  backgroundColor: statusTone.fill,
                  borderRadius: 8,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                }}
              >
                <Text
                  style={{
                    fontSize: scaledFont(8.5),
                    fontWeight: "bold",
                    letterSpacing: 0.6,
                    textTransform: "uppercase",
                    color: statusTone.text,
                  }}
                >
                  {statusLabel}
                </Text>
              </View>
            </View>
          </View>

          {/* ── 2. Parties ────────────────────────────────────────────── */}
          <View style={{ flexDirection: "row", gap: 12 }}>
            <View
              style={{
                flex: 1,
                borderWidth: 0.5,
                borderColor: hairline,
                borderRadius: 3,
                padding: 9,
                backgroundColor: softFill,
              }}
            >
              <Text
                style={{
                  fontSize: scaledFont(8.5),
                  fontWeight: "bold",
                  letterSpacing: 1,
                  textTransform: "uppercase",
                  color: muted,
                }}
              >
                Service Provider
              </Text>
              <Text
                style={{
                  fontSize: scaledFont(11),
                  fontWeight: "bold",
                  color: ink,
                  marginTop: 4,
                }}
              >
                {companyName}
              </Text>
               {buildReceiptCompanyAddress(config) ? (
                <Text
                  style={{
                    fontSize: scaledFont(10),
                    color: softInk,
                    marginTop: 2,
                    lineHeight: 1.35,
                  }}
                >
                  {buildReceiptCompanyAddress(config)}
                </Text>
              ) : null}
              {partyLine("Phone", formattedPhone || companyPhone)}
              {partyLine("WhatsApp", (config as any)?.whatsappNumber)}
              {partyLine("Email", companyEmail)}
            </View>
            <View
              style={{
                flex: 1,
                borderWidth: 0.5,
                borderColor: hairline,
                borderRadius: 3,
                padding: 9,
                backgroundColor: softFill,
              }}
            >
              {classicRecipientIdentity.hasBranchOrDepartment ? (
                <>
                  <Text
                    style={{
                      fontSize: scaledFont(8.5),
                      fontWeight: "bold",
                      letterSpacing: 1,
                      textTransform: "uppercase",
                      color: muted,
                    }}
                  >
                    BILL TO
                  </Text>
                  <Text
                    style={{
                      fontSize: scaledFont(11),
                      fontWeight: "bold",
                      color: ink,
                      marginTop: 3,
                    }}
                  >
                    {classicRecipientIdentity.billToName}
                  </Text>
                  {partyLine("Address", classicRecipientIdentity.billToAddress || clientLocation)}
                  <View
                    style={{
                      marginTop: 6,
                      paddingTop: 5,
                      borderTopWidth: 0.5,
                      borderTopColor: hairline,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: scaledFont(8.5),
                        fontWeight: "bold",
                        letterSpacing: 1,
                        textTransform: "uppercase",
                        color: muted,
                      }}
                    >
                      DEPARTMENT / BRANCH
                    </Text>
                    <Text
                      style={{
                        fontSize: scaledFont(10.5),
                        fontWeight: "bold",
                        color: ink,
                        marginTop: 2,
                      }}
                    >
                      {classicRecipientIdentity.branchDepartmentName}
                    </Text>
                    {!!classicRecipientIdentity.branchAccountCode && (
                      <Text style={{ fontSize: scaledFont(9.5), color: muted, marginTop: 1 }}>
                        Branch Account: {classicRecipientIdentity.branchAccountCode}
                      </Text>
                    )}
                  </View>
                  {partyLine("Phone", pc.customerPhone || String((pc as any).phone || "").trim())}
                </>
              ) : (
                <>
                  <Text
                    style={{
                      fontSize: scaledFont(8.5),
                      fontWeight: "bold",
                      letterSpacing: 1,
                      textTransform: "uppercase",
                      color: muted,
                    }}
                  >
                    Client
                  </Text>
                  <Text
                    style={{
                      fontSize: scaledFont(11),
                      fontWeight: "bold",
                      color: ink,
                      marginTop: 4,
                    }}
                  >
                    {resolveCustomerNameForDocument(pc.customerName, pc.schoolName) || clientSchool || "Customer"}
                  </Text>
                  {partyLine("Address", clientLocation)}
                  {partyLine("Phone", pc.customerPhone || String((pc as any).phone || "").trim())}
                </>
              )}
            </View>
          </View>

          {/* ── 3. Contract term ──────────────────────────────────────── */}
          <View
            style={{
              flexDirection: "row",
              marginTop: 10,
              borderWidth: 0.5,
              borderColor: hairline,
              borderRadius: 3,
            }}
          >
            {termCell(
              "Effective date",
              dateText(pc.periodStart) || dateText(pc.date) || "Not stated",
            )}
            {termCell(
              "Expiry date",
              dateText(pc.periodEnd) || "Open-ended",
            )}
            <View style={{ flex: 1, paddingHorizontal: 8, paddingVertical: 6 }}>
              <Text
                style={{
                  fontSize: scaledFont(8.5),
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: muted,
                }}
              >
                Delivery / pickup
              </Text>
              <Text
                style={{
                  fontSize: scaledFont(10.5),
                  color: ink,
                  fontWeight: "bold",
                  marginTop: 2,
                }}
              >
                {deliveryPlace || "As agreed"}
              </Text>
            </View>
          </View>

          {/* ── 4. Order summary + totals ─────────────────────────────── */}
          <View style={{ marginTop: 12 }}>
            {sectionHeading("Order summary")}
            <View
              style={{
                flexDirection: "row",
                backgroundColor: headerFill,
                paddingVertical: 4,
                paddingHorizontal: 5,
              }}
            >
              <Text
                style={{
                  flex: 3,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                }}
              >
                Description
              </Text>
              <Text
                style={{
                  width: 42,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                  textAlign: "right",
                }}
              >
                Qty
              </Text>
              <Text
                style={{
                  width: 88,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                  textAlign: "right",
                }}
              >
                Unit price
              </Text>
              <Text
                style={{
                  width: 94,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                  textAlign: "right",
                }}
              >
                Amount
              </Text>
            </View>
            {(pc.lines || []).map((line, i) => (
              <View
                key={`${line.desc}:${i}`}
                wrap={false}
                style={{
                  flexDirection: "row",
                  borderBottomWidth: 0.5,
                  borderColor: hairline,
                  paddingVertical: 5,
                  paddingHorizontal: 5,
                }}
              >
                <Text
                  style={{
                    flex: 3,
                    fontSize: scaledFont(10),
                    color: softInk,
                    lineHeight: 1.35,
                  }}
                >
                  {line.desc}
                </Text>
                <Text
                  style={{
                    width: 42,
                    fontSize: scaledFont(10),
                    color: ink,
                    textAlign: "right",
                  }}
                >
                  {line.qty}
                </Text>
                <Text
                  style={{
                    width: 88,
                    fontSize: scaledFont(10),
                    color: ink,
                    textAlign: "right",
                  }}
                >
                  {money(line.price)}
                </Text>
                <Text
                  style={{
                    width: 94,
                    fontSize: scaledFont(10),
                    color: ink,
                    textAlign: "right",
                  }}
                >
                  {money(line.total)}
                </Text>
              </View>
            ))}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                marginTop: 6,
              }}
            >
              <View style={{ width: 250 }}>
                {hasSubtotalAdjustments(lineSubtotal, totalAmount, 0, vatAmount, 0)
                  ? summaryLine("Subtotal", money(lineSubtotal))
                  : null}
                {vatAmount > 0 ? summaryLine("VAT", money(vatAmount)) : null}
                {summaryLine("Total", money(totalAmount), {
                  strong: true,
                  top: true,
                })}
                {summaryLine("Prepaid", money(prepaidAmount))}
                {summaryLine("Balance due", money(balanceDue), {
                  strong: true,
                })}
              </View>
            </View>
          </View>

          {/* ── 5. Agreed specification ───────────────────────────────── */}
          <View style={{ marginTop: 12 }}>
            {sectionHeading("Agreed specification")}
            <View
              style={{
                flexDirection: "row",
                backgroundColor: headerFill,
                paddingVertical: 4,
                paddingHorizontal: 5,
              }}
            >
              <Text
                style={{
                  width: 144,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                }}
              >
                Item
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontSize: scaledFont(8),
                  fontWeight: "bold",
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                  color: accent,
                }}
              >
                Detail
              </Text>
            </View>
            {specRows.map(([label, value]) => specRow(label, value))}
          </View>

          {/* ── 6. Numbered terms ─────────────────────────────────────── */}
          <View style={{ marginTop: 12 }}>
            {sectionHeading("Terms & Conditions")}
            <Text style={{ fontSize: scaledFont(10), color: muted, marginBottom: 2 }}>
              These terms form part of the contract and apply to all work
              performed under it.
            </Text>
            {PRINTING_CONTRACT_STANDARD_TERMS.map((term, index) =>
              clause(index + 1, term.title, term.body),
            )}
            {!termsAreStub
              ? clause(
                  PRINTING_CONTRACT_STANDARD_TERMS.length + 1,
                  "Additional agreed terms",
                  recordedTerms,
                )
              : null}
          </View>

          {/* ── 7–9. Signatures + verification (kept together) ────────── */}
          <View wrap={false} style={{ marginTop: 14 }}>
            <View>
              {sectionHeading("Signatures")}
              <Text style={{ fontSize: scaledFont(10), color: muted, marginBottom: 6 }}>
                Signed for and on behalf of the parties. This contract takes
                effect when both parties have signed.
              </Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                {signatureCard(
                  "Company",
                  companySignatureBlock,
                  "Authorised signatory",
                  pc.date,
                )}
                {signatureCard(
                  "Client",
                  customerSignatureBlock,
                  "Authorised signatory",
                  pc.date,
                  clientDisplayName || undefined,
                )}
              </View>
            </View>

            {/* ── Document integrity (one unbreakable block) ──────────── */}
            <View
              wrap={false}
              style={{
                marginTop: 12,
                borderTopWidth: 0.5,
                borderColor: strongRule,
                paddingTop: 7,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text
                  style={{
                    fontSize: scaledFont(9),
                    fontWeight: "bold",
                    letterSpacing: 0.8,
                    color: accent,
                    textTransform: "uppercase",
                  }}
                >
                  Document integrity
                </Text>
                <View
                  style={{
                    borderWidth: 0.5,
                    borderColor: accent,
                    borderRadius: 8,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                  }}
                >
                  <Text
                    style={{
                      fontSize: scaledFont(7.5),
                      fontWeight: "bold",
                      letterSpacing: 0.5,
                      color: accent,
                      textTransform: "uppercase",
                    }}
                  >
                    Digitally generated
                  </Text>
                </View>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  marginTop: 7,
                  borderTopWidth: 0.5,
                  borderColor: hairline,
                  paddingTop: 7,
                }}
              >
                {/* Left: QR at ~28 mm (79.4 pt) with a 4-module quiet zone
                    already baked into the PNG bytes. Black on white. */}
                <View
                  style={{
                    width: 96,
                    alignItems: "center",
                    paddingRight: 12,
                    borderRightWidth: 0.5,
                    borderColor: hairline,
                  }}
                >
                  {qrCodeDataUrl ? (
                    <Image
                      src={qrCodeDataUrl}
                      style={{ width: 79, height: 79 }}
                    />
                  ) : (
                    <View
                      style={{
                        width: 79,
                        height: 79,
                        borderWidth: 0.5,
                        borderColor: hairline,
                      }}
                    />
                  )}
                  <Text style={{ fontSize: scaledFont(7.5), color: muted, marginTop: 3 }}>
                    Scan to verify
                  </Text>
                </View>

                {/* Right: full hash (2 lines x 4 blocks), short code and the
                    human-readable verification address. */}
                <View style={{ flex: 1, paddingLeft: 12 }}>
                  <Text
                    style={{
                      fontSize: scaledFont(7.5),
                      letterSpacing: 0.5,
                      textTransform: "uppercase",
                      color: muted,
                    }}
                  >
                    SHA-256 content hash
                  </Text>
                  <View
                    style={{
                      marginTop: 3,
                      borderWidth: 0.5,
                      borderColor: hairline,
                      borderRadius: 3,
                      backgroundColor: "#f8fafc",
                      paddingVertical: 5,
                      paddingHorizontal: 6,
                    }}
                  >
                    {hashLines.length > 0 ? (
                      hashLines.map((line, index) => (
                        <Text
                          key={`hash-line-${index}`}
                          style={{
                            fontFamily: PRIME_MONO_FONT_FAMILY,
                            fontSize: scaledFont(8.5),
                            letterSpacing: 0.3,
                            color: softInk,
                            lineHeight: 1.5,
                          }}
                        >
                          {line}
                        </Text>
                      ))
                    ) : (
                      <Text
                        style={{
                          fontFamily: PRIME_MONO_FONT_FAMILY,
                          fontSize: scaledFont(8.5),
                          color: muted,
                        }}
                      >
                        Not available
                      </Text>
                    )}
                  </View>

                  <View style={{ flexDirection: "row", marginTop: 6 }}>
                    <View style={{ width: 108 }}>
                      {metaLabel("Short code")}
                      {metaValue(shortCode || "—", true)}
                    </View>
                    <View style={{ flex: 1 }}>
                      {metaLabel("Verify at")}
                      {metaValue(verifyAddress)}
                    </View>
                  </View>
                </View>
              </View>

              <View
                style={{
                  marginTop: 7,
                  borderTopWidth: 0.5,
                  borderColor: hairline,
                  paddingTop: 5,
                }}
              >
                <Text style={{ fontSize: scaledFont(8), color: muted, lineHeight: 1.35 }}>
                  Covers parties, amounts, terms and signatures. Any alteration
                  changes the hash. Generated {generatedOn} - Contract{" "}
                  {pc.contractNumber}
                </Text>
              </View>
            </View>
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "CONTRACT_SCHEDULE") {
    const cs = data as ContractScheduleDoc;
    const cancelled = isCancelledStatus(
      String(cs.status || ""),
      cs as unknown as Record<string, unknown>,
    );
    const scheduleCurrency = resolveDocumentCurrency(
      cs as unknown as Record<string, any>,
      config,
    );

    // ── Preamble geometry (modelled on the payment receipt) ──────────────
    // The receipt's formal header is centred with the logo pinned out of flow
    // at the left margin, and carries a two-column inline metadata grid whose
    // right column is indented two tab stops. The schedule reuses that
    // geometry — and its shrink-to-fit / hard one-line guarantees — so a long
    // school or company name can neither wrap nor slide under the logo.
    const preambleFontSize = 12;
    const preambleTitleFontSize = contractPreambleTitleFontSize;
    const preambleMetaRightIndent = Math.min(
      RECEIPT_META_INDENT * fontScale,
      128,
    );
    const preambleNameGutter = contractPreambleNameGutter;
    const preambleNameFontSize = contractPreambleNameFontSize;
    const customerNameLabel = "Customer Name: ";
    // Resolve against the school name so a stored value that is only the
    // internal id (or an id-prefixed line) still prints the customer.
    const customerNameText =
      resolveCustomerNameForDocument(cs.customerName, cs.schoolName) || "Customer";
    const customerNameFontSize = fitFontSize(
      customerNameText,
      Math.max(
        24,
        RECEIPT_CONTENT_WIDTH -
          measureTextWidth(customerNameLabel, preambleFontSize, true),
      ),
      { maxSize: preambleFontSize, minSize: 7 },
    );
    // Customer section displays only name, address, and contact number.
    const customerAddressText = String(
      (cs as any).customerAddress || (cs as any).address || cs.schoolZone || "",
    ).trim();
    const customerPhoneRaw = String(
      cs.customerPhone || (cs as any).phone || "",
    ).trim();
    const customerPhoneText = customerPhoneRaw
      ? formatPhone(customerPhoneRaw)
      : "";
    const customerSubline = [customerAddressText, customerPhoneText]
      .filter(Boolean)
      .join(" · ");

    // Palette indirection: every colour is routed through the print-mode
    // helpers so the mono copy degrades to black/greyscale without a second
    // template (white is preserved on dark fills only).
    const inkTone = (hex: string) => monoText(mode, hex);
    const hairline = monoLine(mode, "#cbd5e1");
    const softFill = monoFill(mode, "#f8fafc");
    const moneyOf = (value: number) =>
      `${scheduleCurrency} ${formatAmount(Number(value) || 0)}`;

    // Schedule lifecycle tones. Deliberately local: getStatusTone() is shaped
    // for invoice payment states (its fallback is "overdue red"), which would
    // paint every reserved/cancelled/consumed assessment the same colour.
    const scheduleTone = (status?: string) => {
      if (mode === "mono") return { border: "#000", text: "#000" };
      const key = String(status || "")
        .trim()
        .toLowerCase();
      if (["consumed", "completed", "active", "printed"].includes(key))
        return { border: "#10b981", text: "#047857" };
      if (
        [
          "reserved",
          "scheduled",
          "processing",
          "pending",
          "in_progress",
        ].includes(key)
      )
        return { border: "#f59e0b", text: "#b45309" };
      if (["cancelled", "canceled", "void"].includes(key))
        return { border: "#ef4444", text: "#b91c1c" };
      return { border: "#94a3b8", text: "#475569" };
    };

    const scheduleRows = cs.schedule || [];
    // Contract window with BOTH years ("19 Oct 2026 – 30 Apr 2027"). The years
    // are load-bearing: without them a schedule dated 1 Jun 2027 reads as if it
    // sat inside a window ending 30 Apr. Dates are canonical ISO values, so the
    // label never depends on the browser locale.
    const periodLabel = (() => {
      if (!cs.periodStart && !cs.periodEnd) return "Not stated";
      const start = formatIsoDate(cs.periodStart);
      const end = formatIsoDate(cs.periodEnd);
      if (!cs.periodStart) return `to ${end || "Open"}`;
      if (!cs.periodEnd) return `${start} to Open`;
      return `${start} to ${end}`;
    })();

    // Fixed column widths: the assessment column takes the remainder. Explicit
    // widths (never bare flex) are what keep the header labels from colliding
    // with each other and each row's sequence number.
    const COL = { seq: 26, scheduled: 70, status: 74, value: 84 };
    const thStyle = {
      fontSize: 7.5 * fontScale,
      fontWeight: "bold" as const,
      letterSpacing: 1,
      textTransform: "uppercase" as const,
      color: inkTone("#64748b"),
    };

    const sectionHeading = (label: string) => (
      <Text
        style={{
          fontSize: 8 * fontScale,
          fontWeight: "bold",
          letterSpacing: 1.2,
          textTransform: "uppercase",
          color: inkTone("#64748b"),
          marginBottom: 6,
        }}
      >
        {label}
      </Text>
    );

    // Inline "Label: value" metadata row — the payment receipt's metadata
    // grammar, kept verbatim so the two documents read as one family.
    const preambleMetaRow = (
      label: string,
      value: string,
      valueStyle?: any,
    ) => (
      <Text
        style={{
          fontSize: preambleFontSize,
          color: monoText(mode, "#111111"),
          marginBottom: 4,
        }}
      >
        <Text style={{ fontWeight: "bold" }}>{label}: </Text>
        <Text style={valueStyle}>{value}</Text>
      </Text>
    );

    const defRow = (label: string, value: string, withDivider = true) => (
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "flex-start",
          paddingVertical: 3,
          ...(withDivider
            ? { borderTopWidth: 0.5, borderColor: hairline }
            : null),
        }}
      >
        <Text style={{ fontSize: 9 * fontScale, color: inkTone("#475569") }}>
          {label}
        </Text>
        <Text
          style={{
            fontSize: 9.5 * fontScale,
            fontWeight: "bold",
            color: inkTone("#0f172a"),
            marginLeft: 10,
            textAlign: "right",
            flexShrink: 1,
          }}
        >
          {value}
        </Text>
      </View>
    );

    const statusPill = (status: string) => {
      const tone = scheduleTone(status);
      return (
        <View
          style={{
            borderWidth: 0.6,
            borderColor: tone.border,
            borderRadius: 8,
            paddingHorizontal: 5,
            paddingVertical: 1.5,
          }}
        >
          <Text
            style={{
              fontSize: 7.5 * fontScale,
              fontWeight: "bold",
              letterSpacing: 0.3,
              textTransform: "uppercase",
              color: tone.text,
              textAlign: "center",
            }}
          >
            {toTitleCase(String(status || "reserved"))}
          </Text>
        </View>
      );
    };

    // Agreed contract profile (only the terms actually recorded on the contract).
    const profileRows: Array<[string, string]> = [];
    if (cs.totalCandidature !== undefined)
      profileRows.push(["Total candidature", String(cs.totalCandidature)]);
    if (cs.assessmentSpec)
      profileRows.push(["Printing specification", String(cs.assessmentSpec)]);
    if (cs.chargePerCandidate !== undefined)
      profileRows.push([
        "Charge per candidate",
        moneyOf(cs.chargePerCandidate),
      ]);
    if (cs.assessmentSittings)
      profileRows.push(["Assessment sittings", String(cs.assessmentSittings)]);

    // Progress counts. "Scheduled" means DATED, non-cancelled assessments —
    // a schedule is only agreed once each live assessment carries a date. The
    // undated remainder is stated explicitly so the number can never read as
    // complete when it is not.
    const activeAssessments = cs.activeAssessments ?? cs.totalAssessments;
    const undatedCount =
      cs.undatedCount ?? (cs.missingDateSequences || []).length;
    const progressRows: Array<[string, string]> = [
      ["Total assessments", String(cs.totalAssessments)],
      ["Scheduled", String(cs.scheduledCount)],
      ["Awaiting date", String(undatedCount)],
      ["Consumed", String(cs.consumedCount)],
      ["Released", String(cs.releasedCount)],
      ["Cancelled", String(cs.cancelledCount)],
    ];
    // Fund position — the authoritative `available_funds` generated column
    // (or its exact formula). The label says "commercial value", never
    // "funded": `prepaid_amount` is agreed commercial value, not evidence that
    // payment was received. A negative or internally inconsistent position is
    // printed as-is, never clamped to a reassuring zero.
    const availableFunds = Number(cs.availableFunds) || 0;
    const fundInconsistencies = cs.fundInconsistencies || [];
    const releasedAmount = Number(cs.releasedAmount || 0);
    const fundRows: Array<[string, string]> = [
      ["Contract value (commercial)", moneyOf(cs.prepaidAmount)],
      ["Reserved", moneyOf(cs.reservedAmount)],
      ["Consumed", moneyOf(cs.consumedAmount)],
      [
        `Available balance${cs.availableFundsSource === "generated" ? "" : " (derived)"}`,
        moneyOf(availableFunds),
      ],
      // A released assessment is a MOVEMENT, not a fourth bucket: the money it
      // carried is already inside the available balance above. It is shown as a
      // memo so the customer can see what was returned, never as an addition to
      // the position.
      ...(releasedAmount > 0
        ? ([
            ["Released (returned to balance)", moneyOf(releasedAmount)],
          ] as Array<[string, string]>)
        : []),
    ];
    const missingSequences = cs.missingDateSequences || [];
    // Exceptions printed on the face of the document: a date outside the
    // contract period, a price that disagrees with the agreed pricing basis.
    // Both are disclosed verbatim — never corrected on the document.
    const outOfPeriodRows = cs.outOfPeriodRows || [];
    const outOfPeriodSequences = new Set(
      outOfPeriodRows.map((r) => Number(r.sequence)),
    );
    const pricingMismatches = cs.pricingMismatches || [];
    // The assessments the schedule value actually covers: the reserved and the
    // consumed ones. A released assessment is listed but no longer owed, so it
    // is excluded from the value and from the count that labels it.
    const entitledAssessmentCount = scheduleRows.filter((row) => {
      const status = String(row.status || "")
        .trim()
        .toLowerCase();
      return (
        status !== "released" &&
        !["cancelled", "canceled", "void", "voided"].includes(status)
      );
    }).length;
    // The currency unit, stated once so the amounts cannot be misread.
    const currencyUnitNote = `All amounts in ${scheduleCurrency}, stated to two decimal places.`;

    return (
      <Document
        title={`Contract Schedule - ${cs.contractNumber}`}
        author={companyName}
      >
        <Page size="A4" style={[s.page, pageStyle]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {cancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={{
              title: "Assessment Schedule",
              number: String(cs.contractNumber || ""),
              customer: String(cs.customerName || ""),
            }}
            companyName={companyName}
          />

          {/* ── Preamble ──────────────────────────────────────────────────────
              Formal header modelled on the payment receipt: centred company
              identity with the logo pinned to the left margin, centred
              document title, a rule, then the addressee row (full content
              width, hard one line) and the two-column inline metadata grid. ── */}
          <View
            style={{
              position: "relative",
              alignItems: "center",
              marginBottom: 4,
              paddingTop: 0,
            }}
          >
            {!!logo && (
              <Image
                src={logo}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: templateSettings.logoWidth,
                }}
              />
            )}
            <View
              style={{
                alignItems: "center",
                width: "100%",
                paddingLeft: preambleNameGutter,
                paddingRight: preambleNameGutter,
              }}
            >
              <Text
                style={{
                  fontSize: preambleNameFontSize,
                  fontWeight: "bold",
                  color: monoText(mode, "#000"),
                  textAlign: "center",
                  maxLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {companyName}
              </Text>
              {!!receiptCompanyAddress && (
                <Text
                  style={{
                    fontSize: preambleFontSize,
                    color: monoText(mode, "#334155"),
                    textAlign: "center",
                    marginTop: 1,
                  }}
                >
                  {receiptCompanyAddress}
                </Text>
              )}
              {!!companyContact && (
                <Text
                  style={{
                    fontSize: preambleFontSize,
                    color: monoText(mode, "#334155"),
                    textAlign: "center",
                    marginTop: 1,
                  }}
                >
                  {companyContact}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              fontSize: preambleTitleFontSize,
              fontWeight: "bold",
              color: monoText(mode, "#000"),
              textAlign: "center",
              marginTop: 4,
              marginBottom: 4,
            }}
          >
            Assessment Schedule
          </Text>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 6,
            }}
          />

          {/* Addressee: side-by-side BILL TO & DEPARTMENT / BRANCH when linked to a branch/department */}
          {classicRecipientIdentity.hasBranchOrDepartment ? (
            <View
              style={{
                flexDirection: "row",
                gap: RECEIPT_META_GAP,
                marginBottom: 6,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    fontWeight: "bold",
                    color: inkTone("#64748b"),
                    textTransform: "uppercase",
                    marginBottom: 2,
                  }}
                >
                  BILL TO
                </Text>
                <Text
                  style={{
                    fontSize: preambleFontSize,
                    fontWeight: "bold",
                    color: monoText(mode, "#111111"),
                  }}
                >
                  {classicRecipientIdentity.billToName}
                </Text>
                {!!classicRecipientIdentity.billToAddress && (
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#64748b"),
                      marginTop: 2,
                    }}
                  >
                    {classicRecipientIdentity.billToAddress}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1, paddingLeft: preambleMetaRightIndent }}>
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    fontWeight: "bold",
                    color: inkTone("#64748b"),
                    textTransform: "uppercase",
                    marginBottom: 2,
                  }}
                >
                  DEPARTMENT / BRANCH
                </Text>
                <Text
                  style={{
                    fontSize: preambleFontSize,
                    fontWeight: "bold",
                    color: monoText(mode, "#111111"),
                  }}
                >
                  {classicRecipientIdentity.branchDepartmentName}
                </Text>
                {!!classicRecipientIdentity.branchAccountCode && (
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#64748b"),
                      marginTop: 2,
                    }}
                  >
                    Branch Account: {classicRecipientIdentity.branchAccountCode}
                  </Text>
                )}
              </View>
            </View>
          ) : (
            <View style={{ marginBottom: 6 }}>
              <Text
                style={{
                  fontSize: preambleFontSize,
                  color: monoText(mode, "#111111"),
                  maxLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                <Text style={{ fontWeight: "bold" }}>{customerNameLabel}</Text>
                <Text style={{ fontSize: customerNameFontSize }}>
                  {customerNameText}
                </Text>
              </Text>
              {!!customerSubline && (
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: inkTone("#64748b"),
                    marginTop: 3,
                  }}
                >
                  {customerSubline}
                </Text>
              )}
            </View>
          )}

          {/* Formal two-column metadata block — the contract's own facts at
              left, its window and state at right (right column indented two
              tab stops, as on the receipt). Every value the previous preamble
              carried is still here: contract number, version, issue date,
              contract period and status, plus the currency the money is
              stated in. */}
          <View
            style={{
              flexDirection: "row",
              gap: RECEIPT_META_GAP,
              marginBottom: 6,
            }}
          >
            <View style={{ flex: 1 }}>
              {preambleMetaRow(
                "Contract No",
                String(cs.contractNumber || "Not stated"),
              )}
              {preambleMetaRow(
                "Branch",
                String(cs.billedBranch || "Main Account"),
              )}
              {preambleMetaRow(
                "Issued",
                formatIsoDate(cs.date) || "Not issued",
              )}
            </View>
            <View style={{ flex: 1, paddingLeft: preambleMetaRightIndent }}>
              {preambleMetaRow("Contract Period", periodLabel)}
              {preambleMetaRow(
                "Status",
                toTitleCase(String(cs.status || "draft")),
                {
                  fontWeight: "bold",
                  color: scheduleTone(String(cs.status || "draft")).text,
                },
              )}
              {preambleMetaRow(
                "Academic Year",
                String(cs.academicYear || "Not stated"),
              )}
            </View>
          </View>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 6,
            }}
          />

          {/* ── Agreed contract profile (every recorded term, nothing dropped) ── */}
          <View
            style={{
              borderWidth: 0.8,
              borderColor: hairline,
              borderRadius: 3,
              padding: 8,
            }}
          >
            {sectionHeading("Contract Summary")}
            {profileRows.length === 0 ? (
              <Text
                style={{ fontSize: 9.5 * fontScale, color: inkTone("#64748b") }}
              >
                No agreed profile recorded on this contract.
              </Text>
            ) : (
              <Text
                style={{
                  fontSize: 9 * fontScale,
                  color: inkTone("#334155"),
                  lineHeight: 1.45,
                }}
              >
                {profileRows
                  .map(([label, value]) => `${label}: ${value}`)
                  .join("  ·  ")}
              </Text>
            )}
          </View>

          {/* ── Assessment schedule ── */}
          <View style={{ marginTop: 10 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-end",
                borderBottomWidth: 1,
                borderColor: monoLine(mode, "#0f172a"),
                paddingBottom: 4,
              }}
            >
              <Text style={[thStyle, { width: COL.seq, textAlign: "right" }]}>
                #
              </Text>
              <Text
                style={[
                  thStyle,
                  { flexGrow: 1, flexBasis: 0, marginLeft: 10, marginRight: 8 },
                ]}
              >
                Assessment
              </Text>
              <Text style={[thStyle, { width: COL.scheduled }]}>Scheduled</Text>
              <Text style={[thStyle, { width: COL.status }]}>Status</Text>
              <Text style={[thStyle, { width: COL.value, textAlign: "right" }]}>
                Value
              </Text>
            </View>

            {scheduleRows.map((row, index) => {
              const qualifiers = [row.grade, row.subject]
                .filter(Boolean)
                .join(" · ");
              return (
                <View
                  key={index}
                  wrap={false}
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    paddingVertical: 2.5,
                    borderBottomWidth: 0.5,
                    borderColor: hairline,
                    ...(index % 2 === 1 ? { backgroundColor: softFill } : null),
                  }}
                >
                  <Text
                    style={{
                      width: COL.seq,
                      textAlign: "right",
                      fontSize: 9 * fontScale,
                      color: inkTone("#94a3b8"),
                    }}
                  >
                    {row.sequence}
                  </Text>
                  <View
                    style={{
                      flexGrow: 1,
                      flexBasis: 0,
                      marginLeft: 10,
                      marginRight: 8,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 9.5 * fontScale,
                        color: inkTone("#0f172a"),
                      }}
                    >
                      {row.assessmentName}
                      {qualifiers ? (
                        <Text
                          style={{
                            fontSize: 8 * fontScale,
                            color: inkTone("#64748b"),
                          }}
                        >{`  (${qualifiers})`}</Text>
                      ) : null}
                    </Text>
                  </View>
                  <Text
                    style={{
                      width: COL.scheduled,
                      fontSize: 9 * fontScale,
                      color: inkTone("#334155"),
                    }}
                  >
                    {row.assessmentDate
                      ? formatIsoDate(row.assessmentDate)
                      : "Not scheduled"}
                    {outOfPeriodSequences.has(Number(row.sequence)) ? (
                      <Text
                        style={{
                          fontSize: 7.5 * fontScale,
                          color: inkTone("#b91c1c"),
                        }}
                      >
                        {"\n"}outside contract period
                      </Text>
                    ) : null}
                  </Text>
                  <View style={{ width: COL.status, alignItems: "flex-start" }}>
                    {statusPill(String(row.status || "reserved"))}
                  </View>
                  <Text
                    style={{
                      width: COL.value,
                      textAlign: "right",
                      fontSize: 9.5 * fontScale,
                      color: inkTone("#0f172a"),
                    }}
                  >
                    {moneyOf(row.unitPrice)}
                  </Text>
                </View>
              );
            })}

            <View
              wrap={false}
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingTop: 6,
                borderTopWidth: 1,
                borderColor: monoLine(mode, "#0f172a"),
              }}
            >
              <Text
                style={{
                  flexGrow: 1,
                  flexBasis: 0,
                  fontSize: 9 * fontScale,
                  fontWeight: "bold",
                  letterSpacing: 0.6,
                  textTransform: "uppercase",
                  color: inkTone("#334155"),
                }}
              >
                {(cs.releasedCount || 0) > 0
                  ? `${entitledAssessmentCount} of ${activeAssessments} active assessment${activeAssessments === 1 ? "" : "s"} · schedule value`
                  : `${activeAssessments} active assessment${activeAssessments === 1 ? "" : "s"} · schedule value`}
              </Text>
              <Text
                style={{
                  fontSize: 10.5 * fontScale,
                  fontWeight: "bold",
                  color: inkTone("#0f172a"),
                }}
              >
                {moneyOf(cs.totalValue)}
              </Text>
            </View>
            {(cs.cancelledCount || 0) > 0 ? (
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: inkTone("#64748b"),
                  marginTop: 3,
                }}
              >
                {cs.cancelledCount} cancelled assessment
                {(cs.cancelledCount || 0) === 1 ? "" : "s"} excluded from the
                active schedule value
                {(cs.cancelledValue || 0) > 0
                  ? ` (cancelled value ${moneyOf(cs.cancelledValue || 0)})`
                  : ""}
                .
              </Text>
            ) : null}
            {(cs.releasedCount || 0) > 0 ? (
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: inkTone("#64748b"),
                  marginTop: 3,
                }}
              >
                {cs.releasedCount || 0} released assessment
                {(cs.releasedCount || 0) === 1 ? "" : "s"} excluded from the
                schedule value
                {releasedAmount > 0 ? ` (${moneyOf(releasedAmount)})` : ""}: the
                reservation was returned to the available balance.
              </Text>
            ) : null}
          </View>

          {/* ── Schedule completeness (reported, never substituted) ── */}
          {!cs.scheduleComplete ? (
            <View
              wrap={false}
              style={{
                marginTop: 10,
                flexDirection: "row",
                borderWidth: 0.8,
                borderColor: monoLine(mode, "#f59e0b"),
                borderRadius: 3,
                backgroundColor: monoFill(mode, "#fffbeb"),
              }}
            >
              <View
                style={{ width: 3, backgroundColor: monoFill(mode, "#f59e0b") }}
              />
              <View style={{ flex: 1, padding: 9 }}>
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: inkTone("#92400e"),
                  }}
                >
                  Schedule incomplete: {missingSequences.length} of{" "}
                  {activeAssessments} active assessment
                  {activeAssessments === 1 ? "" : "s"} have no scheduled date
                  (sequence{missingSequences.length === 1 ? "" : "s"}{" "}
                  {missingSequences.join(", ")}).
                </Text>
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: inkTone("#92400e"),
                    marginTop: 2,
                    lineHeight: 1.4,
                  }}
                >
                  This schedule is not yet complete as agreed. Missing dates are
                  reported explicitly and are never substituted.
                </Text>
              </View>
            </View>
          ) : null}

          {/* ── Schedule exceptions (disclosed, never corrected) ──
              A scheduled date outside the contract period, or a recorded price
              that disagrees with the agreed pricing basis, is a disagreement
              between two facts the customer is looking at. Both are printed
              verbatim: the assessment date and the recorded price are never
              changed to fit the period or the formula. ── */}
          {outOfPeriodRows.length > 0 || pricingMismatches.length > 0 ? (
            <View
              wrap={false}
              style={{
                marginTop: 10,
                flexDirection: "row",
                borderWidth: 0.8,
                borderColor: monoLine(mode, "#ef4444"),
                borderRadius: 3,
                backgroundColor: monoFill(mode, "#fef2f2"),
              }}
            >
              <View
                style={{ width: 3, backgroundColor: monoFill(mode, "#ef4444") }}
              />
              <View style={{ flex: 1, padding: 9 }}>
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: inkTone("#991b1b"),
                  }}
                >
                  Schedule needs review
                </Text>
                {outOfPeriodRows.map((row) => (
                  <Text
                    key={`oop-${row.sequence}`}
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#991b1b"),
                      marginTop: 2,
                      lineHeight: 1.45,
                    }}
                  >
                    • Assessment {row.sequence} ({row.assessmentName}) is
                    scheduled for {formatIsoDate(row.assessmentDate)}, which is{" "}
                    {row.reason === "after_period_end"
                      ? "after the contract period ends"
                      : "before the contract period starts"}
                    .
                  </Text>
                ))}
                {pricingMismatches.map((row) => (
                  <Text
                    key={`pm-${row.sequence}`}
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#991b1b"),
                      marginTop: 2,
                      lineHeight: 1.45,
                    }}
                  >
                    • Assessment {row.sequence} ({row.assessmentName}) is priced{" "}
                    {moneyOf(row.recorded)}, but the agreed pricing basis is{" "}
                    {moneyOf(row.expected)}.
                  </Text>
                ))}
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    color: inkTone("#991b1b"),
                    marginTop: 3,
                    lineHeight: 1.45,
                  }}
                >
                  Dates and amounts are shown as recorded and are not adjusted
                  on this document.
                </Text>
              </View>
            </View>
          ) : null}

          {/* ── Fund position inconsistencies (reported, never repaired) ──
              A negative balance, a reservation bucket that disagrees with the
              reserved assessments, or an authoritative/derived disagreement is
              printed verbatim. Silently clamping it to zero would misstate the
              customer's position on a contractual document. ── */}
          {fundInconsistencies.length > 0 ? (
            <View
              wrap={false}
              style={{
                marginTop: 10,
                flexDirection: "row",
                borderWidth: 0.8,
                borderColor: monoLine(mode, "#ef4444"),
                borderRadius: 3,
                backgroundColor: monoFill(mode, "#fef2f2"),
              }}
            >
              <View
                style={{ width: 3, backgroundColor: monoFill(mode, "#ef4444") }}
              />
              <View style={{ flex: 1, padding: 9 }}>
                <Text
                  style={{
                    fontSize: 9.5 * fontScale,
                    fontWeight: "bold",
                    color: inkTone("#991b1b"),
                  }}
                >
                  Fund position needs review
                </Text>
                {fundInconsistencies.map((detail, index) => (
                  <Text
                    key={index}
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#991b1b"),
                      marginTop: 2,
                      lineHeight: 1.45,
                    }}
                  >
                    • {detail}
                  </Text>
                ))}
                <Text
                  style={{
                    fontSize: 8.5 * fontScale,
                    color: inkTone("#991b1b"),
                    marginTop: 3,
                    lineHeight: 1.45,
                  }}
                >
                  Figures are shown as recorded and are not adjusted on this
                  document.
                </Text>
              </View>
            </View>
          ) : null}

          {/* ── Lifecycle progress + fund position ── */}
          <View
            wrap={false}
            style={{
              flexDirection: "row",
              marginTop: 8,
              borderWidth: 0.8,
              borderColor: hairline,
              borderRadius: 3,
            }}
          >
            <View style={{ flex: 1, padding: 8 }}>
              {sectionHeading("Progress")}
              {/* Two explicit lines, never one wrapped line: react-pdf
                  hyphenates when a line break falls inside a word, and a break
                  after the "·" separator printed a stray "-" on the document.
                  Fixed breaks keep every separator intact. */}
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: inkTone("#334155"),
                  lineHeight: 1.45,
                }}
              >
                {progressRows
                  .slice(0, 3)
                  .map(([label, value]) => `${label} ${value}`)
                  .join("  ·  ")}
              </Text>
              <Text
                style={{
                  fontSize: 8.5 * fontScale,
                  color: inkTone("#334155"),
                  lineHeight: 1.45,
                }}
              >
                {progressRows
                  .slice(3)
                  .map(([label, value]) => `${label} ${value}`)
                  .join("  ·  ")}
              </Text>
            </View>
            <View
              style={{
                flex: 1,
                padding: 8,
                borderLeftWidth: 0.6,
                borderColor: hairline,
              }}
            >
              {sectionHeading("Fund Position")}
              {fundRows.map(([label, value], index) => (
                <View key={label}>{defRow(label, value, index > 0)}</View>
              ))}
            </View>
          </View>

          {/* ── Legend + currency unit ──
              The statuses are the customer's terms, not ours: what a reserved,
              consumed, released or cancelled assessment means for the money. */}
          <View wrap={false} style={{ marginTop: 5 }}>
            <Text
              style={{
                fontSize: 7.5 * fontScale,
                color: inkTone("#64748b"),
                lineHeight: 1.35,
              }}
            >
              Reserved: committed to a scheduled assessment. Consumed: completed
              and chargeable. Released: reservation returned to the available
              balance. Cancelled: excluded from this schedule.{" "}
              {currencyUnitNote}
            </Text>
          </View>

          {/* ── Agreed terms (carried on the contract, printed here) ── */}
          {cs.terms || cs.notes ? (
            <View
              wrap={false}
              style={{
                marginTop: 8,
                borderWidth: 0.8,
                borderColor: hairline,
                borderRadius: 3,
                padding: 8,
              }}
            >
              {sectionHeading("Terms & Conditions")}
              {cs.terms ? (
                <Text
                  style={{
                    fontSize: 9 * fontScale,
                    color: inkTone("#334155"),
                    lineHeight: 1.5,
                  }}
                >
                  {cs.terms}
                </Text>
              ) : null}
              {cs.notes ? (
                <View style={{ marginTop: cs.terms ? 7 : 0 }}>
                  <Text
                    style={{
                      fontSize: 8 * fontScale,
                      fontWeight: "bold",
                      letterSpacing: 1,
                      textTransform: "uppercase",
                      color: inkTone("#64748b"),
                      marginBottom: 3,
                    }}
                  >
                    Notes
                  </Text>
                  <Text
                    style={{
                      fontSize: 9 * fontScale,
                      color: inkTone("#334155"),
                      lineHeight: 1.5,
                    }}
                  >
                    {cs.notes}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Closing line — same wording and weight as the payment receipt so
              the two documents close identically. */}
          <View wrap={false} style={{ marginTop: 6, alignItems: "center" }}>
            <Text
              style={{
                fontSize: scaledFont(11),
                color: inkTone("#334155"),
                textAlign: "center",
              }}
            >
              Thank you for choosing{" "}
              <Text style={{ fontWeight: "bold" }}>{companyName}</Text>
            </Text>
          </View>

          {/* ── Document integrity ─────────────────────────────────────────────────
              The tamper-evidence digest of the schedule. The document's IDENTITY
              (id, version, issued date, status) is deliberately NOT printed:
              the customer scans the QR and sees it on the verification page,
              like every other Prime Printing document. The digest is printed so the
              customer can compare it with the one the verification page shows.
              ──────────────────────────────────────────────────── */}
          <View
            wrap={false}
            style={{
              marginTop: 8,
              borderTopWidth: 0.5,
              borderColor: monoLine(mode, "#e2e8f0"),
              paddingTop: 6,
            }}
          >
            <Text
              style={{
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#1e3a8a"),
                letterSpacing: 0.4,
              }}
            >
              DOCUMENT INTEGRITY
            </Text>
            <Text
              style={{
                marginTop: 4,
                fontSize: 8 * fontScale,
                color: monoText(mode, "#1e3a8a"),
                letterSpacing: 0.3,
              }}
            >
              Content hash: {cs.contentHash}
            </Text>
            <Text
              style={{
                marginTop: 2,
                fontSize: 8 * fontScale,
                color: inkTone("#475569"),
                lineHeight: 1.35,
              }}
            >
              This SHA-256 digest covers the contract identity, the assessment
              schedule and the fund position; any change to them changes the
              digest. It is a tamper-evidence fingerprint, not a digital
              signature. Scan the QR code to view this document's record and
              verify it with {companyName}.
            </Text>
          </View>

          {/* The verification QR block is rendered ONCE, after the last block of
            the document — never repeated on every page. The general invoice
            repeats its fixed footer, which on a multi-page document prints the
            same verification block twice; the schedule carries the block once,
            on the final page. */}
          <View wrap={false} style={{ marginTop: 8 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={cs}
              companyName={companyName}
              legalFooterLine1={resolveFooterText(config, "", false)}
              legalFooterLine2={buildFooterContactLine(config)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "CONTRACT_COMPLETION_RECEIPT") {
    const cr = data as ContractCompletionReceiptDoc & Record<string, any>;
    const crCurrency = resolveDocumentCurrency(
      cr as unknown as Record<string, any>,
      config,
    );

    const receiptStatusKey = String(
      cr.receiptStatus ||
        (isCancelledStatus(String(cr.status || ""), cr as unknown as Record<string, unknown>)
          ? String(cr.status || "").toLowerCase()
          : String(cr.assessmentStatus || cr.status || "").toLowerCase() === "completed"
            ? "issued"
            : "pending"),
    )
      .trim()
      .toLowerCase();
    const contractStatusKey = String(cr.contractStatus || cr.status || "active")
      .trim()
      .toLowerCase();
    const assessmentStatusKey = String(
      cr.assessmentStatus || (receiptStatusKey === "issued" ? "completed" : cr.status || "pending"),
    )
      .trim()
      .toLowerCase();

    const cancelled =
      isCancelledStatus(String(cr.status || ""), cr as unknown as Record<string, unknown>) ||
      receiptStatusKey === "cancelled" ||
      receiptStatusKey === "canceled" ||
      receiptStatusKey === "voided" ||
      receiptStatusKey === "void" ||
      contractStatusKey === "cancelled" ||
      contractStatusKey === "voided";

    // Financial values (authoritative BigInt-rounded server numbers when available, clean fallback otherwise)
    const contractValue = Number(cr.contractValue) || 0;
    const currentAssessmentCharge =
      cr.currentAssessmentCharge != null
        ? Number(cr.currentAssessmentCharge) || 0
        : Number(cr.amountDebited ?? cr.item?.unitPrice ?? 0) || 0;
    const cumulativeConsumption =
      cr.cumulativeConsumption != null
        ? Number(cr.cumulativeConsumption) || 0
        : Number(cr.totalConsumedToDate) || 0;
    const previousConsumption =
      cr.previousConsumption != null
        ? Number(cr.previousConsumption) || 0
        : Math.max(0, Math.round((cumulativeConsumption - currentAssessmentCharge) * 100) / 100);
    const remainingContractBalance =
      cr.remainingContractBalance != null
        ? Number(cr.remainingContractBalance) || 0
        : Math.max(0, Math.round((contractValue - cumulativeConsumption) * 100) / 100);
    const remainingReservedFunds = Number(cr.remainingReservedFunds) || 0;
    const unallocatedFunds = Number(cr.unallocatedFunds) || 0;
    const actualWalletDebit = Number(cr.actualWalletDebit ?? 0) || 0;
    const walletBalanceAvailable =
      cr.walletBalanceAvailable !== undefined
        ? Boolean(cr.walletBalanceAvailable) && cr.walletBalanceAfter !== null && cr.walletBalanceAfter !== undefined
        : cr.walletBalanceAfter !== null && cr.walletBalanceAfter !== undefined;
    const walletBalanceText = walletBalanceAvailable
      ? `${crCurrency} ${formatAmount(Number(cr.walletBalanceAfter) || 0)}`
      : "Not available";

    const crMoney = (value: number) =>
      `${crCurrency} ${formatAmount(Number(value) || 0)}`;
    const crFormatDate = (raw?: string | null) => {
      const text = String(raw || "").trim();
      if (!text) return "Not recorded";
      return formatIsoDate(text.slice(0, 10)) || formatDateOnly(text) || text;
    };
    const receiptTimeZone =
      String((cr as any).timezone || (config as any)?.timezone || "Africa/Blantyre").trim() ||
      "Africa/Blantyre";
    const crFormatTimestamp = (raw?: string | null) => {
      const text = String(raw || "").trim();
      if (!text) return "Pending seal";
      const d = new Date(text);
      if (Number.isNaN(d.getTime())) return text;
      try {
        const dateStr =
          formatIsoDate(text, receiptTimeZone) || d.toISOString().slice(0, 10);
        const timePart = new Intl.DateTimeFormat("en-GB", {
          timeZone: receiptTimeZone,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
          timeZoneName: "short",
        }).format(d);
        return `${dateStr} ${timePart}`;
      } catch {
        const dateStr = formatIsoDate(text.slice(0, 10)) || d.toISOString().slice(0, 10);
        const hh = String(d.getUTCHours()).padStart(2, "0");
        const mm = String(d.getUTCMinutes()).padStart(2, "0");
        return `${dateStr} ${hh}:${mm} UTC`;
      }
    };

    // Typography scaled proportionally from invoice defaults (default 12pt -> fontScale 1)
    const crBodyFont = scaledFont(9.5);
    const crSmallFont = scaledFont(8.2);
    const crTinyFont = scaledFont(7.4);
    const crHeadingFont = scaledFont(9.2);
    const crTitleFont = Math.min(scaledFont(16), contractPreambleTitleFontSize);
    const crNameFont = Math.min(scaledFont(13.5), contractPreambleNameFontSize);
    const crNameGutter = contractPreambleNameGutter;

    const ink = monoText(mode, "#0f172a");
    const softInk = monoText(mode, "#334155");
    const muted = monoText(mode, "#64748b");
    const accent = monoText(mode, "#1e3a8a");
    const hairline = monoLine(mode, "#cbd5e1");
    const subtleRule = monoLine(mode, "#e2e8f0");
    const softFill = monoFill(mode, "#f8fafc");
    const headerFill = monoFill(mode, "#f1f5f9");

    const statusBadgeTone = (rawStatus: string) => {
      const k = rawStatus.trim().toLowerCase();
      if (mode === "mono") {
        return { border: "#111111", text: "#111111", fill: "#f4f4f5" };
      }
      if (["issued", "completed", "consumed", "active", "fulfilled", "exhausted"].includes(k)) {
        return { border: "#10b981", text: "#047857", fill: "#ecfdf5" };
      }
      if (["pending", "scheduled", "draft", "suspended", "reserved"].includes(k)) {
        return { border: "#f59e0b", text: "#b45309", fill: "#fffbeb" };
      }
      if (["cancelled", "canceled", "void", "voided"].includes(k)) {
        return { border: "#ef4444", text: "#b91c1c", fill: "#fef2f2" };
      }
      return { border: "#94a3b8", text: "#475569", fill: "#f8fafc" };
    };

    const receiptBadgeLabel =
      receiptStatusKey === "issued"
        ? "Issued"
        : receiptStatusKey === "voided" || receiptStatusKey === "void"
          ? "Voided"
          : receiptStatusKey === "cancelled" || receiptStatusKey === "canceled"
            ? "Cancelled"
            : "Pending";
    const contractBadgeLabel = toTitleCase(contractStatusKey || "active");
    const assessmentBadgeLabel = toTitleCase(assessmentStatusKey || "pending");

    const crCustomerName =
      resolveCustomerNameForDocument(cr.customerName, cr.schoolName) || "Customer";
    const crAddressText = String(
      cr.customerAddress || cr.address || "",
    ).trim();
    const crPhoneRaw = String(cr.customerPhone || cr.phone || "").trim();
    const crPhoneText = crPhoneRaw ? formatPhone(crPhoneRaw) : "";
    const crCustomerSubline = [crAddressText, crPhoneText].filter(Boolean).join(" · ");

    const scheduledDateStr = crFormatDate(cr.scheduledDate);
    const completionDateStr = crFormatDate(
      cr.actualCompletionDate || cr.item?.consumedAt,
    );
    const txnDateStr = crFormatDate(
      cr.financialTransactionDate || cr.actualCompletionDate || cr.item?.consumedAt,
    );
    const receiptIssueDateStr = crFormatDate(
      cr.receiptIssuanceDate || cr.date || cr.actualCompletionDate,
    );
    const sealTimestampStr = crFormatTimestamp(cr.sealedAt);

    // Strip internal abbreviations ("pp/lrnr", "sh/lrnr") even if older caller sent them
    const cleanProductionDescription = (() => {
      const explicitDesc = String(cr.item?.description || "").trim();
      if (explicitDesc) return explicitDesc;
      const learners = cr.learnersCount ?? cr.item?.learnersCount;
      const ppl = cr.actualPagesPerLearner ?? cr.item?.pagesPerLearner;
      const spl = cr.actualSheetsPerLearner ?? cr.item?.sheetsPerLearner;
      const wasteSh = cr.wasteSheets ?? cr.item?.wasteSheets ?? 0;
      const wastePg = cr.wastePages ?? cr.item?.wastePages ?? 0;
      const parts = [
        learners ? `${Number(learners).toLocaleString()} learners` : null,
        ppl ? `${ppl} pages per copy` : null,
        spl ? `${spl} sheets per copy` : null,
        cr.printSides ? String(cr.printSides) : null,
        wasteSh || wastePg
          ? `Wastage: ${wasteSh} sheets (${wastePg} pages)`
          : null,
      ].filter(Boolean);
      if (parts.length > 0) return parts.join(" · ");
      const rawGrade = String(cr.item?.grade || "")
        .replace(/\bpp\/lrnr\b/gi, "pages per copy")
        .replace(/\bsh\/lrnr\b/gi, "sheets per copy")
        .replace(/\bWaste:/gi, "Wastage:")
        .replace(/\bsh\b/gi, "sheets")
        .replace(/\bpp\b/gi, "pages")
        .trim();
      return [rawGrade, cr.item?.subject].filter(Boolean).join(" · ");
    })();

    const cleanNotes = (() => {
      const raw = String(cr.notes || "").trim();
      if (!raw || /^Assessment #\d+ production completed \(CR-/i.test(raw)) {
        return `${cr.item?.assessmentName || `Assessment #${cr.sequence}`} production and quality inspection completed under Contract ${cr.contractNumber}.`;
      }
      return raw;
    })();

    const authoritativeHash = String(cr.documentHash || cr.contentHash || "").trim();
    const hasValidVerificationToken = Boolean(String(cr.verificationToken || "").trim());
    const hasValidSeal =
      hasValidVerificationToken &&
      authoritativeHash.length >= 16 &&
      !cancelled &&
      String(cr.qrSecurityStatus || "").trim() !== "UNVERIFIABLE_OFFLINE_DRAFT";

    const sectionTitle = (title: string) => (
      <Text
        style={{
          fontSize: crHeadingFont,
          fontWeight: "bold",
          textTransform: "uppercase",
          letterSpacing: 0.7,
          color: accent,
          marginBottom: 4,
        }}
      >
        {title}
      </Text>
    );

    const statusPill = (label: string, value: string) => {
      const tone = statusBadgeTone(value);
      return (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            borderWidth: 0.6,
            borderColor: tone.border,
            backgroundColor: tone.fill,
            borderRadius: 4,
            paddingHorizontal: 6,
            paddingVertical: 2.5,
          }}
        >
          <Text style={{ fontSize: crTinyFont, color: muted, marginRight: 4 }}>
            {label}:
          </Text>
          <Text
            style={{
              fontSize: crTinyFont,
              fontWeight: "bold",
              color: tone.text,
              textTransform: "uppercase",
            }}
          >
            {value}
          </Text>
        </View>
      );
    };

    const crLogoWidth = Math.min(templateSettings.logoWidth || 100, 110);

    const kvRow = (
      label: string,
      value: string,
      options?: {
        boldValue?: boolean;
        toneColor?: string;
        divider?: boolean;
        labelWidth?: string;
        valueWidth?: string;
      },
    ) => {
      const valueFontSize = value.length > 22 ? crSmallFont : crBodyFont;
      return (
        <View
          wrap={false}
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
            paddingVertical: 1.8,
            ...(options?.divider !== false
              ? { borderTopWidth: 0.5, borderColor: subtleRule }
              : null),
          }}
        >
          <View style={{ width: options?.labelWidth || "48%", paddingRight: 6 }}>
            <Text style={{ fontSize: crSmallFont, color: softInk, lineHeight: 1.2 }}>
              {label}
            </Text>
          </View>
          <View style={{ width: options?.valueWidth || "52%", alignItems: "flex-end" }}>
            <Text
              style={{
                fontSize: valueFontSize,
                fontWeight: options?.boldValue ? "bold" : "normal",
                color: options?.toneColor ? monoText(mode, options.toneColor) : ink,
                textAlign: "right",
                lineHeight: 1.2,
              }}
            >
              {value}
            </Text>
          </View>
        </View>
      );
    };

    const crSecurityData: Record<string, unknown> = {
      ...(cr as unknown as Record<string, unknown>),
      documentHash: authoritativeHash,
      qrSecurityStatus: hasValidSeal ? cr.qrSecurityStatus : "UNVERIFIABLE_OFFLINE_DRAFT",
      verificationToken: hasValidSeal ? cr.verificationToken : "",
      sealedAt: hasValidSeal ? (cr.sealedAt || cr.receiptIssuedAt || cr.actualCompletionDate || cr.date) : "",
    };

    return (
      <Document
        title={`Assessment Completion Receipt - ${cr.receiptNumber}`}
        author={companyName}
      >
        <Page
          size="A4"
          style={[s.page, pageStyle, { paddingTop: 36, paddingBottom: 52 }]}
        >
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {cancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(
              type,
              cr as unknown as Record<string, unknown>,
              crCustomerName,
            )}
            companyName={companyName}
          />

          {/* ── 1. Company Letterhead (logo left + name/address/contact/email) & Document Title ── */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 10,
              paddingTop: 0,
            }}
          >
            {!!logo && (
              <View
                style={{
                  maxWidth: crLogoWidth,
                  marginRight: 12,
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <Image
                  src={logo}
                  style={{
                    maxWidth: crLogoWidth,
                    maxHeight: 42,
                    objectFit: "contain",
                  }}
                />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontSize: crNameFont,
                  fontWeight: "bold",
                  color: ink,
                  maxLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {companyName}
              </Text>
              {!!(companyAddress || receiptCompanyAddress) && (
                <Text
                  style={{
                    fontSize: crSmallFont,
                    color: softInk,
                    marginTop: 1.5,
                  }}
                >
                  {companyAddress || receiptCompanyAddress}
                </Text>
              )}
              {!!([formattedPhone, companyEmail].filter(Boolean).join(" | ") || companyContact) && (
                <Text
                  style={{
                    fontSize: crSmallFont,
                    color: muted,
                    marginTop: 1,
                  }}
                >
                  {[formattedPhone, companyEmail].filter(Boolean).join(" | ") || companyContact}
                </Text>
              )}
            </View>
          </View>

          <View
            style={{
              paddingVertical: 4,
              marginBottom: 8,
              borderBottomWidth: 0.7,
              borderBottomColor: hairline,
              alignItems: "center",
            }}
          >
            <Text
              style={{
                fontSize: crTitleFont,
                fontWeight: "bold",
                color: ink,
              }}
            >
              Assessment Completion Receipt
            </Text>
          </View>

          {/* ── 2. Customer Name & Two-Column Metadata Grid (reference layout) ── */}
          <View style={{ marginBottom: 6 }}>
            {classicRecipientIdentity.hasBranchOrDepartment ? (
              <View>
                <Text style={{ fontSize: crBodyFont, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{classicRecipientIdentity.billToName}</Text>
                </Text>
                <Text style={{ fontSize: crSmallFont, color: softInk, marginTop: 1.5 }}>
                  <Text style={{ fontWeight: "bold" }}>Department / Branch: </Text>
                  <Text>
                    {classicRecipientIdentity.branchDepartmentName}
                    {classicRecipientIdentity.branchAccountCode
                      ? ` (${classicRecipientIdentity.branchAccountCode})`
                      : ""}
                  </Text>
                </Text>
                {!!classicRecipientIdentity.billToAddress && (
                  <Text style={{ fontSize: crSmallFont, color: muted, marginTop: 1 }}>
                    {classicRecipientIdentity.billToAddress}
                  </Text>
                )}
              </View>
            ) : (
              <View>
                <Text style={{ fontSize: crBodyFont, color: ink, lineHeight: 1.3 }}>
                  <Text style={{ fontWeight: "bold" }}>Customer Name: </Text>
                  <Text>{crCustomerName}</Text>
                </Text>
                {!!crCustomerSubline && (
                  <Text style={{ fontSize: crSmallFont, color: muted, marginTop: 1.5 }}>
                    {crCustomerSubline}
                  </Text>
                )}
              </View>
            )}
          </View>

          <View
            style={{
              flexDirection: "row",
              gap: 20,
              paddingBottom: 9,
              marginBottom: 10,
              borderBottomWidth: 0.7,
              borderBottomColor: subtleRule,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Receipt No: </Text>
                <Text style={{ color: softInk }}>{String(cr.receiptNumber || "Not issued")}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Contract No: </Text>
                <Text style={{ color: softInk }}>{String(cr.contractNumber || "Not stated")}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Assessment: </Text>
                <Text style={{ color: softInk }}>
                  {`${cr.sequence} of ${cr.totalAssessments}${cr.academicYear ? ` (${cr.academicYear})` : ""}`}
                </Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Currency: </Text>
                <Text style={{ color: softInk }}>{resolveReceiptCurrencyLabel(crCurrency)}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Status: </Text>
                <Text
                  style={{
                    fontWeight: "bold",
                    color: statusBadgeTone(receiptBadgeLabel).text,
                  }}
                >
                  {receiptBadgeLabel.toUpperCase()}
                </Text>
                <Text style={{ color: muted }}>
                  {` · ${assessmentBadgeLabel} · ${contractBadgeLabel}`}
                </Text>
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Scheduled Date: </Text>
                <Text style={{ color: softInk }}>{scheduledDateStr}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Actual Completion: </Text>
                <Text style={{ color: softInk }}>{completionDateStr}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Financial Txn Date: </Text>
                <Text style={{ color: softInk }}>{txnDateStr}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, marginBottom: 3.5, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Issued Date: </Text>
                <Text style={{ color: softInk }}>{receiptIssueDateStr}</Text>
              </Text>
              <Text style={{ fontSize: crBodyFont, color: ink, lineHeight: 1.25 }}>
                <Text style={{ fontWeight: "bold" }}>Sealed: </Text>
                <Text style={{ color: softInk }}>{sealTimestampStr}</Text>
              </Text>
            </View>
          </View>

          {/* ── 3. Assessment Details ─────────────────────────────────────── */}
          <View style={{ marginBottom: 10 }}>
            <Text
              style={{
                fontSize: crHeadingFont,
                fontWeight: "bold",
                color: ink,
                marginBottom: 5,
              }}
            >
              Assessment Details
            </Text>
            <View
              style={{
                borderWidth: 0.7,
                borderColor: hairline,
                borderRadius: 2,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  backgroundColor: softFill,
                  borderBottomWidth: 0.7,
                  borderColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 2.6,
                    fontSize: crBodyFont,
                    fontWeight: "bold",
                    color: ink,
                    paddingVertical: 5.5,
                    paddingHorizontal: 8,
                    borderRightWidth: 0.5,
                    borderRightColor: subtleRule,
                  }}
                >
                  Description
                </Text>
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: crBodyFont,
                    fontWeight: "bold",
                    color: ink,
                    paddingVertical: 5.5,
                    paddingHorizontal: 8,
                    borderRightWidth: 0.5,
                    borderRightColor: subtleRule,
                  }}
                >
                  Pricing Basis
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: crBodyFont,
                    fontWeight: "bold",
                    color: ink,
                    paddingVertical: 5.5,
                    paddingHorizontal: 8,
                    textAlign: "right",
                  }}
                >
                  Amount Charged
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                }}
              >
                <View
                  style={{
                    flex: 2.6,
                    paddingVertical: 7,
                    paddingHorizontal: 8,
                    borderRightWidth: 0.5,
                    borderRightColor: subtleRule,
                  }}
                >
                  <Text style={{ fontSize: crBodyFont, fontWeight: "bold", color: ink }}>
                    {cr.item.assessmentName || `Assessment #${cr.sequence}`}
                  </Text>
                  {!!cleanProductionDescription && (
                    <Text
                      style={{
                        fontSize: crSmallFont,
                        color: softInk,
                        marginTop: 2,
                        lineHeight: 1.35,
                      }}
                    >
                      {cleanProductionDescription}
                    </Text>
                  )}
                </View>
                <View
                  style={{
                    flex: 1.2,
                    paddingVertical: 7,
                    paddingHorizontal: 8,
                    borderRightWidth: 0.5,
                    borderRightColor: subtleRule,
                  }}
                >
                  <Text style={{ fontSize: crSmallFont, color: softInk }}>
                    {String(cr.pricingBasis || cr.item?.pricingBasis || "Agreed contract schedule")}
                  </Text>
                </View>
                <View
                  style={{
                    flex: 1,
                    paddingVertical: 7,
                    paddingHorizontal: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: crBodyFont,
                      fontWeight: "bold",
                      color: ink,
                      textAlign: "right",
                    }}
                  >
                    {crMoney(currentAssessmentCharge)}
                  </Text>
                </View>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  borderTopWidth: 0.6,
                  borderColor: hairline,
                }}
              >
                <Text
                  style={{
                    flex: 3.8,
                    fontSize: crBodyFont,
                    fontWeight: "bold",
                    color: ink,
                    textAlign: "right",
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                    borderRightWidth: 0.5,
                    borderRightColor: subtleRule,
                  }}
                >
                  Total Assessment Charge Recognised
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: crBodyFont,
                    fontWeight: "bold",
                    color: ink,
                    textAlign: "right",
                    paddingVertical: 6,
                    paddingHorizontal: 8,
                  }}
                >
                  {crMoney(currentAssessmentCharge)}
                </Text>
              </View>
            </View>
          </View>

          {/* ── 4. Funding Transaction & Contract Financial Position ── */}
          <View
            style={{
              flexDirection: "row",
              gap: 10,
              marginBottom: 10,
            }}
          >
            {/* Funding Transaction */}
            <View
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                borderWidth: 0.6,
                borderColor: hairline,
                borderRadius: 3,
                padding: 8,
              }}
            >
              <Text
                style={{
                  fontSize: crHeadingFont,
                  fontWeight: "bold",
                  color: ink,
                  marginBottom: 5,
                  paddingBottom: 3,
                  borderBottomWidth: 0.5,
                  borderBottomColor: subtleRule,
                }}
              >
                Funding Transaction
              </Text>
              {kvRow(
                "Funding Source",
                String(cr.fundingSource || "Prepaid Contract Retainer"),
                { divider: false, labelWidth: "43%", valueWidth: "57%" },
              )}
              {kvRow(
                "Contract Retainer Draw-Down",
                crMoney(currentAssessmentCharge),
                { boldValue: true, labelWidth: "43%", valueWidth: "57%" },
              )}
              {kvRow(
                "Wallet Cash Debit at Completion",
                actualWalletDebit > 0
                  ? crMoney(actualWalletDebit)
                  : `${crMoney(0)} (settled via prepaid retainer)`,
                { labelWidth: "43%", valueWidth: "57%" },
              )}
              {kvRow(
                "Wallet Allocation Ref",
                String(cr.walletTransactionId || "").trim() ||
                  (receiptStatusKey === "pending"
                    ? "Pending completion"
                    : "Direct contract retainer"),
                { boldValue: Boolean(cr.walletTransactionId), labelWidth: "43%", valueWidth: "57%" },
              )}
              {kvRow(
                "Ledger Journal Entry Ref",
                String(cr.ledgerEntryId || "").trim() ||
                  (receiptStatusKey === "pending"
                    ? "Pending completion"
                    : "Not applicable"),
                { boldValue: Boolean(cr.ledgerEntryId), labelWidth: "43%", valueWidth: "57%" },
              )}
            </View>

            {/* Contract Financial Position */}
            <View
              style={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                borderWidth: 0.6,
                borderColor: hairline,
                borderRadius: 3,
                padding: 8,
              }}
            >
              <Text
                style={{
                  fontSize: crHeadingFont,
                  fontWeight: "bold",
                  color: ink,
                  marginBottom: 5,
                  paddingBottom: 3,
                  borderBottomWidth: 0.5,
                  borderBottomColor: subtleRule,
                }}
              >
                Contract Financial Position
              </Text>
              {kvRow("Contract Value", crMoney(contractValue), {
                boldValue: true,
                divider: false,
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Previous Consumption", crMoney(previousConsumption), {
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Current Assessment Charge", crMoney(currentAssessmentCharge), {
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Cumulative Consumption", crMoney(cumulativeConsumption), {
                boldValue: true,
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Remaining Contract Balance", crMoney(remainingContractBalance), {
                boldValue: true,
                toneColor: "#1e3a8a",
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Reserved Funds (Pending)", crMoney(remainingReservedFunds), {
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Unallocated Funds", crMoney(unallocatedFunds), {
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow("Wallet Balance After", walletBalanceText, {
                boldValue: walletBalanceAvailable,
                labelWidth: "54%",
                valueWidth: "46%",
              })}
              {kvRow(
                "Assessments Completed",
                `${cr.completedToDate} of ${cr.totalAssessments} (${cr.remainingAssessments} remaining)`,
                { labelWidth: "50%", valueWidth: "50%" },
              )}
            </View>
          </View>

          {/* ── 5. Completion Acknowledgement ─────────────────────────────── */}
          <View wrap={false} style={{ marginBottom: 10 }}>
            <Text
              style={{
                fontSize: crHeadingFont,
                fontWeight: "bold",
                color: ink,
                marginBottom: 5,
              }}
            >
              Completion Acknowledgement
            </Text>
            <View
              style={{
                borderWidth: 0.6,
                borderColor: hairline,
                borderRadius: 3,
                backgroundColor: softFill,
                paddingVertical: 8,
                paddingHorizontal: 10,
              }}
            >
              <Text style={{ fontSize: crSmallFont, color: softInk, lineHeight: 1.4 }}>
                {cleanNotes}
              </Text>
            </View>
          </View>

          {/* ── 6. Unified Document Integrity & Verification Footer ───────── */}
          <View wrap={false} style={{ marginTop: 2 }}>
            <View
              style={{
                borderTopWidth: 0.6,
                borderColor: hairline,
                paddingTop: 5,
                marginBottom: 4,
              }}
            >
              <Text
                style={{
                  fontSize: crTinyFont,
                  fontWeight: "bold",
                  color: accent,
                  letterSpacing: 0.5,
                  textTransform: "uppercase",
                }}
              >
                Document Integrity Digest (SHA-256)
              </Text>
              <Text
                style={{
                  fontFamily: PRIME_MONO_FONT_FAMILY,
                  fontSize: crTinyFont,
                  color: softInk,
                  marginTop: 2,
                }}
              >
                {authoritativeHash || "Digest not available"}
              </Text>
            </View>

            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={crSecurityData}
              companyName={companyName}
              legalFooterLine1={resolveFooterText(config, "", false)}
              legalFooterLine2={buildFooterContactLine(config)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (
    type === "GOODS_RECEIPT" ||
    type === "PURCHASE_REQUISITION" ||
    type === "VENDOR_CREDIT" ||
    type === "EXPENSE_CLAIM" ||
    type === "JOURNAL_ENTRY"
  ) {
    const gd = dataAny;
    const items = (Array.isArray(gd.items) ? gd.items : []) as Array<
      Record<string, unknown>
    >;
    const docTitle = String(gd.documentTitle || toTitleCase(type));
    const docNumber = String(gd.number || gd.documentNumber || "");
    const isCancelled = isCancelledStatus(String(gd.status || ""), gd);
    const linesTotal = items.reduce((sum, it) => sum + Number(it.total || 0), 0);
    const total = Number(gd.totalAmount || gd.total || 0) || linesTotal;
    const counterpartyLabel = String(
      gd.counterpartyLabel ||
        (type === "PURCHASE_REQUISITION"
          ? "Demand Source"
          : type === "EXPENSE_CLAIM"
            ? "Claimant"
            : type === "JOURNAL_ENTRY"
              ? "Source"
              : "Supplier"),
    );
    const counterpartyName = String(
      gd.supplierName || gd.customerName || gd.clientName || "",
    );
    const totalLabel =
      type === "JOURNAL_ENTRY"
        ? "Total Debit"
        : type === "PURCHASE_REQUISITION"
          ? "Estimated Total"
          : "Total";
    const signatureLabels: Record<string, [string, string]> = {
      GOODS_RECEIPT: ["Received By (Supplier)", "Checked By"],
      PURCHASE_REQUISITION: ["Requested By", "Approved By"],
      VENDOR_CREDIT: ["Issued By", "Received By"],
      EXPENSE_CLAIM: ["Claimed By", "Authorized By"],
      JOURNAL_ENTRY: ["Prepared By", "Posted By"],
    };
    const [sigLeft, sigRight] = signatureLabels[type];
    const metaLine = (label: string, value: unknown) => (
      <Text
        style={{
          fontSize: 11 * fontScale,
          color: monoText(mode, "#111111"),
          marginBottom: 4,
        }}
      >
        <Text style={{ fontWeight: "bold" }}>{label}: </Text>
        {String(value ?? "—")}
      </Text>
    );
    return (
      <Document title={`${docTitle} - ${docNumber}`} author={companyName}>
        <Page size="A4" style={[s.page, pageStyle]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(type, gd, counterpartyName)}
            companyName={companyName}
          />

          <View
            style={{
              position: "relative",
              alignItems: "center",
              marginBottom: 6,
              paddingTop: 2,
            }}
          >
            {!!logo && (
              <Image
                src={logo}
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: templateSettings.logoWidth,
                }}
              />
            )}
            <View style={{ alignItems: "center", width: "100%" }}>
              <Text
                style={{
                  fontSize: contractPreambleNameFontSize,
                  fontWeight: "bold",
                  color: monoText(mode, "#000"),
                  textAlign: "center",
                }}
              >
                {companyName}
              </Text>
              {!!companyAddress && (
                <Text
                  style={{
                    fontSize: 12,
                    color: monoText(mode, "#334155"),
                    textAlign: "center",
                    marginTop: 2,
                  }}
                >
                  {companyAddress}
                </Text>
              )}
              {!!companyContact && (
                <Text
                  style={{
                    fontSize: 12,
                    color: monoText(mode, "#334155"),
                    textAlign: "center",
                    marginTop: 2,
                  }}
                >
                  {companyContact}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              fontSize: contractPreambleTitleFontSize,
              fontWeight: "bold",
              color: monoText(mode, "#000"),
              textAlign: "center",
              marginTop: 8,
              marginBottom: 8,
            }}
          >
            {docTitle}
          </Text>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 10,
            }}
          />

          {!!counterpartyName && (
            <View style={{ marginBottom: 8 }}>
              <Text
                style={{
                  fontSize: 10 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#64748b"),
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}
              >
                {counterpartyLabel}
              </Text>
              <Text
                style={{
                  fontSize: 12 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                }}
              >
                {counterpartyName}
              </Text>
              {!!gd.address && (
                <Text
                  style={{
                    fontSize: 11 * fontScale,
                    color: monoText(mode, "#334155"),
                    marginTop: 2,
                  }}
                >
                  {String(gd.address)}
                </Text>
              )}
            </View>
          )}

          <View style={{ flexDirection: "row", gap: 12, marginBottom: 10 }}>
            <View style={{ flex: 1 }}>
              {metaLine("Document No", docNumber || "—")}
              {metaLine("Date", gd.date || "—")}
              {metaLine("Currency", currency)}
            </View>
            <View style={{ flex: 1, paddingLeft: 24 }}>
              {metaLine("Status", gd.status || "—")}
              {!!gd.dueDate && metaLine("Needed By", gd.dueDate)}
              {!!gd.journalEntryNumber &&
                metaLine("Journal Entry", gd.journalEntryNumber)}
            </View>
          </View>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 10,
            }}
          />

          <View>
            <View style={s.tableHeader}>
              <Text style={s.colSn}>SN</Text>
              <Text style={s.colDesc}>Description</Text>
              <Text style={s.colQty}>Qty</Text>
              <Text style={s.colPrice}>Rate</Text>
              <Text style={s.colTotal}>Amount</Text>
            </View>
            {items.map((item, i) => (
              <View key={i} style={s.row} wrap={false}>
                <Text style={s.colSn}>{i + 1}</Text>
                <Text style={s.colDesc}>{String(item.desc || "")}</Text>
                <Text style={s.colQty}>{String(item.qty ?? "")}</Text>
                <Text style={s.colPrice}>
                  {currency} {formatAmount(Number(item.price || 0))}
                </Text>
                <Text style={s.colTotal}>
                  {currency} {formatAmount(Number(item.total || 0))}
                </Text>
              </View>
            ))}
            <View style={s.row} wrap={false}>
              <Text style={s.colSn} />
              <Text style={s.colDesc} />
              <Text style={s.colQty} />
              <Text style={s.colPrice}>{totalLabel}</Text>
              <Text style={s.colTotal}>
                {currency} {formatAmount(total)}
              </Text>
            </View>
          </View>

          {!!gd.notes && (
            <View style={{ marginTop: 12, marginBottom: 10 }}>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#334155"),
                  lineHeight: 1.6,
                }}
              >
                {String(gd.notes)}
              </Text>
            </View>
          )}

          <View style={s.signatureBlock}>
            <View>
              <View style={s.sigLine} />
              <Text>{sigLeft}</Text>
            </View>
            <View>
              <View style={s.sigLine} />
              <Text>{sigRight}</Text>
            </View>
          </View>

          <View wrap={false} style={{ marginTop: 10 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={gd}
              companyName={companyName}
              legalFooterLine1={`This is a computer-generated document issued by ${companyName}.`}
              legalFooterLine2={buildFooterContactLine(
                config,
                gd as Record<string, unknown>,
              )}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }

  if (type === "SUPPLIER_PAYMENT") {
    const sp = data as SupplierPaymentDoc;
    const isCancelled = isCancelledStatus(sp.status, sp);
    const spNumber = String((sp as any).paymentNumber || sp.paymentId);
    // Display status mirrors the public verification mapping so the printed
    // receipt and the portal always agree (Cleared/Paid -> PAID).
    const spStatusDisplay = (() => {
      const s = String((sp as any).status || "")
        .toLowerCase()
        .trim();
      if (["void", "voided", "cancelled", "canceled"].includes(s))
        return "VOID";
      if (["paid", "cleared", "completed", ""].includes(s)) return "PAID";
      return String((sp as any).status).toUpperCase();
    })();
    return (
      <Document
        title={`Supplier Payment Receipt - ${spNumber}`}
        author={companyName}
      >
        <Page size="A4" style={[s.page, pageStyle]}>
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <PaginationFurniture
            colorMode={mode}
            identity={paginationIdentity(
              type,
              sp as unknown as Record<string, unknown>,
              resolvedRecipientName || "",
            )}
            companyName={companyName}
          />

          {/* Formal company header — logo at left margin alongside company details */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            {!!logo && (
              <View
                style={{
                  maxWidth: Math.min(templateSettings.logoWidth || 100, 108),
                  marginRight: 14,
                  alignItems: "flex-start",
                  justifyContent: "center",
                }}
              >
                <Image
                  src={logo}
                  style={{
                    maxWidth: Math.min(templateSettings.logoWidth || 100, 108),
                    maxHeight: 54,
                    objectFit: "contain",
                  }}
                />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontSize: contractPreambleNameFontSize,
                  fontWeight: "bold",
                  color: monoText(mode, "#0f172a"),
                  lineHeight: 1.15,
                  marginBottom: 2,
                }}
              >
                {companyName}
              </Text>
              {!!companyAddress && (
                <Text
                  style={{
                    fontSize: scaledFont(9),
                    color: monoText(mode, "#334155"),
                    lineHeight: 1.3,
                  }}
                >
                  {companyAddress}
                </Text>
              )}
              {!!([formattedPhone, companyEmail].filter(Boolean).join(" | ") || companyContact) && (
                <Text
                  style={{
                    fontSize: scaledFont(9),
                    color: monoText(mode, "#64748b"),
                    lineHeight: 1.3,
                    marginTop: 1,
                  }}
                >
                  {[formattedPhone, companyEmail].filter(Boolean).join(" | ") || companyContact}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              fontSize: contractPreambleTitleFontSize,
              fontWeight: "bold",
              color: monoText(mode, "#0f172a"),
              textAlign: "center",
              marginTop: 4,
              marginBottom: 10,
            }}
          >
            Supplier Payment Receipt
          </Text>
          <View
            style={{
              height: 0.8,
              backgroundColor: monoLine(mode, "#cbd5e1"),
              marginBottom: 10,
            }}
          />

          {/* Paid To */}
          <View style={{ marginBottom: 8 }}>
            <Text
              style={{
                fontSize: 10 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#64748b"),
                textTransform: "uppercase",
                marginBottom: 4,
              }}
            >
              Paid To
            </Text>
            <Text
              style={{
                fontSize: 12 * fontScale,
                fontWeight: "bold",
                color: monoText(mode, "#111111"),
              }}
            >
              <Text style={{ fontWeight: "bold" }}>Supplier Name: </Text>
              {sp.supplierName}
            </Text>
          </View>

          {/* Two-column metadata block — mirrors the payment receipt */}
          <View style={{ flexDirection: "row", gap: 12, marginBottom: 10 }}>
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Payment No: </Text>
                {spNumber}
              </Text>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Reference: </Text>
                {(sp.appliedInvoices || []).join(", ") || "—"}
              </Text>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Currency: </Text>
                {currency}
              </Text>
            </View>
            <View style={{ flex: 1, paddingLeft: 24 }}>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Date: </Text>
                {sp.date}
              </Text>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Method: </Text>
                {sp.paymentMethod}
              </Text>
              <Text
                style={{
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  marginBottom: 4,
                }}
              >
                <Text style={{ fontWeight: "bold" }}>Status: </Text>
                {spStatusDisplay}
              </Text>
            </View>
          </View>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 10,
            }}
          />

          {/* Payment Details table */}
          <Text
            style={{
              fontSize: 11 * fontScale,
              fontWeight: "bold",
              color: monoText(mode, "#111111"),
              marginBottom: 6,
            }}
          >
            Payment Details
          </Text>
          <View
            style={{
              borderWidth: 0.5,
              borderColor: monoLine(mode, "#9ca3af"),
              marginBottom: 10,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                borderBottomWidth: 0.5,
                borderColor: monoLine(mode, "#9ca3af"),
              }}
            >
              <Text
                style={{
                  flex: 3,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  padding: 5,
                  borderRightWidth: 0.5,
                  borderColor: monoLine(mode, "#9ca3af"),
                }}
              >
                Description
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  padding: 5,
                  textAlign: "right",
                }}
              >
                Amount Paid
              </Text>
            </View>
            <View
              style={{
                flexDirection: "row",
                borderBottomWidth: 0.5,
                borderColor: monoLine(mode, "#9ca3af"),
              }}
            >
              <Text
                style={{
                  flex: 3,
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  padding: 5,
                  borderRightWidth: 0.5,
                  borderColor: monoLine(mode, "#9ca3af"),
                }}
              >
                Payment to {sp.supplierName}
                {(sp.appliedInvoices || []).length > 0
                  ? ` — ${(sp.appliedInvoices || []).join(", ")}`
                  : ""}
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontSize: 11 * fontScale,
                  color: monoText(mode, "#111111"),
                  padding: 5,
                  textAlign: "right",
                }}
              >
                {currency} {formatAmount(sp.amountPaid)}
              </Text>
            </View>
            <View style={{ flexDirection: "row", padding: 5 }}>
              <Text
                style={{
                  flex: 3,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  textAlign: "right",
                }}
              >
                Total Paid
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontSize: 11 * fontScale,
                  fontWeight: "bold",
                  color: monoText(mode, "#111111"),
                  textAlign: "right",
                }}
              >
                {currency} {formatAmount(sp.amountPaid)}
              </Text>
            </View>
          </View>
          <View
            style={{
              height: 1,
              backgroundColor: monoLine(mode, "#9ca3af"),
              marginBottom: 10,
            }}
          />

          {/* Narrative */}
          <View style={{ marginTop: 4, marginBottom: 10 }}>
            <Text
              style={{
                fontSize: 11 * fontScale,
                color: monoText(mode, "#334155"),
                lineHeight: 1.6,
              }}
            >
              {sp.narrative ||
                `This voucher confirms payment of ${currency} ${formatAmount(sp.amountPaid)} to ${sp.supplierName}.`}
            </Text>
          </View>

          <View style={s.footerContainer} wrap={false}>
            <Text style={[s.thankYouText, { fontSize: scaledFont(12) }]}>
              Authorized by{" "}
              <Text style={{ fontWeight: "bold", fontSize: scaledFont(14) }}>
                {companyName}
              </Text>
            </Text>
          </View>

          <View wrap={false} style={{ marginTop: 10 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={sp}
              companyName={companyName}
              legalFooterLine1={`This is a computer-generated supplier payment voucher issued by ${companyName}.`}
              legalFooterLine2={buildFooterContactLine(config, sp as unknown as Record<string, unknown>)}
              fontScale={fontScale}
              flowing
            />
          </View>
        </Page>
      </Document>
    );
  }
  if (type === "POS_RECEIPT") {
    const r = data as PosReceiptDoc;
    const isCancelled = isCancelledStatus((r as { status?: string }).status, r);

    // POS sizing follows the invoice template settings (bodyFontSize, like every
    // other document via fontScale) plus a 30% uplift for receipt readability.
    // The page already uses templateSettings.fontFamily, matching invoices.
    const scale = 1.3 * (templateSettings.bodyFontSize / 12);
    const baseFontSize = 7.6 * scale;
    const largeFontSize = 10 * scale;
    const smallFontSize = 6.4 * scale;
    const mediumFontSize = 8.4 * scale;
    // Address is the street line only (no city/country suffix). Fall back to
    // the issuer address resolved from the document's company snapshot when
    // the stored PDF config carries no street line (POS previews pass the
    // company via the document, not the stored config).
    const posReceiptAddress = buildReceiptCompanyAddress(config) || companyAddress;

    return (
      <Document title={`Receipt - ${r.receiptNumber}`} author={companyName}>
        <Page
          size="A4"
          style={[
            s.page,
            pageStyle,
            {
              padding: 0,
              backgroundColor: monoFill(mode, "#f9fafb"),
              fontFamily: templateSettings.fontFamily,
            },
          ]}
        >
          {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
          {isCancelled && <CancelledWatermark colorMode={mode} />}
          <View
            style={[
              s.posA4Wrapper,
              {
                width: 250 * scale,
                paddingVertical: 24 * scale,
                paddingHorizontal: 8 * scale,
              },
            ]}
          >
            <View style={{ alignItems: "center", marginBottom: 12 * scale }}>
              {/* POS receipts intentionally print no company logo — the
                  company name, address and contact line head the slip. */}
              <Text
                style={{
                  fontWeight: "bold",
                  fontSize: 14 * scale,
                  textAlign: "center",
                  marginBottom: 3 * scale,
                  color: "#000",
                }}
              >
                {companyName}
              </Text>
              {!!posReceiptAddress && (
                <Text
                  style={{
                    fontSize: baseFontSize,
                    textAlign: "center",
                    marginBottom: 2 * scale,
                    color: "#000",
                  }}
                >
                  {posReceiptAddress}
                </Text>
              )}
              <Text
                style={{
                  fontSize: baseFontSize,
                  textAlign: "center",
                  color: "#000",
                }}
              >
                {companyContact}
              </Text>
            </View>

            <View
              style={{
                marginBottom: 12 * scale,
                borderBottomWidth: 1,
                borderBottomColor: "#000",
                borderBottomStyle: "dashed",
                paddingBottom: 8 * scale,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginBottom: 2 * scale,
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Date:
                </Text>
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  {r.date}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginBottom: 2 * scale,
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Receipt #:
                </Text>
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: baseFontSize,
                    color: "#000",
                  }}
                >
                  {r.receiptNumber}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginBottom: 2 * scale,
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Cashier:
                </Text>
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  {(() => {
                    const cashier = String(r.cashierName || "").trim();
                    const isUuid =
                      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                        cashier,
                      );
                    return cashier && !isUuid ? cashier : "System User";
                  })()}
                </Text>
              </View>
              {!!r.customerName && (
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    Customer:
                  </Text>
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    {classicRecipientIdentity.hasBranchOrDepartment
                      ? classicRecipientIdentity.billToName
                      : r.customerName}
                  </Text>
                </View>
              )}
              {classicRecipientIdentity.hasBranchOrDepartment && (
                <>
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                    }}
                  >
                    <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                      Dept / Branch:
                    </Text>
                    <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                      {classicRecipientIdentity.branchDepartmentName}
                    </Text>
                  </View>
                  {!!classicRecipientIdentity.branchAccountCode && (
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                      }}
                    >
                      <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                        Branch Acct:
                      </Text>
                      <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                        {classicRecipientIdentity.branchAccountCode}
                      </Text>
                    </View>
                  )}
                </>
              )}
              {!!((r as any).customerAddress || (r as any).address) && (
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    Address:
                  </Text>
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    {String((r as any).customerAddress || (r as any).address)}
                  </Text>
                </View>
              )}
              {!!((r as any).customerPhone || (r as any).phone) && (
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    Contact:
                  </Text>
                  <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                    {formatPhone(String((r as any).customerPhone || (r as any).phone))}
                  </Text>
                </View>
              )}
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "center",
                  marginTop: 6 * scale,
                }}
              >
                <View
                  style={{
                    paddingVertical: 3 * scale,
                    paddingHorizontal: 8 * scale,
                    borderRadius: 3 * scale,
                    borderWidth: 1,
                    borderColor: "#000",
                    backgroundColor: "#fff",
                  }}
                >
                  <Text
                    style={{
                      fontSize: baseFontSize,
                      color: "#000",
                      fontWeight: "bold",
                      letterSpacing: 1 * scale,
                    }}
                  >
                    PAID
                  </Text>
                </View>
              </View>
            </View>

            <View style={{ marginBottom: 15 * scale }}>
              <View
                style={{
                  flexDirection: "row",
                  borderBottomWidth: 0.5,
                  borderBottomColor: "#000",
                  paddingBottom: 3 * scale,
                  marginBottom: 5 * scale,
                }}
              >
                <Text
                  style={{
                    flex: 3,
                    fontWeight: "bold",
                    fontSize: baseFontSize,
                    color: "#000",
                  }}
                >
                  Description
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontWeight: "bold",
                    fontSize: baseFontSize,
                    textAlign: "right",
                    color: "#000",
                  }}
                >
                  Total
                </Text>
              </View>
              {r.items.map((item: any, i: number) => {
                // Quick Photocopy: name stays plain; qty shows entered pages
                // ("13 pgs") and the rate appears exactly once ("K 150.00/sht").
                // Row structure/columns are unchanged.
                const receiptQP = isQuickPhotocopyItem(item)
                  ? getQuickPhotocopyLineDisplay(item, currency)
                  : null;
                return (
                  <View key={i} style={{ marginBottom: 6 * scale }}>
                    <Text
                      style={{
                        fontSize: mediumFontSize,
                        fontWeight: "normal",
                        color: "#000",
                      }}
                    >
                      {receiptQP ? receiptQP.name : item.desc}
                    </Text>
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        marginTop: 1 * scale,
                      }}
                    >
                      <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                        {receiptQP
                          ? `${receiptQP.qty} x ${receiptQP.rate}`
                          : `${item.qty} x ${formatAmount(item.price)}`}
                      </Text>
                      <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                        {formatAmount(item.total)}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>

            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: "#000",
                borderTopStyle: "dashed",
                paddingTop: 8 * scale,
                gap: 3 * scale,
              }}
            >
              {(() => {
                const posDiscount = toFiniteMoney(r.discount, 0);
                const posOtherCharges = toFiniteMoney(r.otherCharges, 0);
                const posTax = toFiniteMoney(r.tax, 0);
                const posDiscountLabel = formatDiscountLabel(
                  r.discountType,
                  r.discountValue,
                );
                return (
                  <>
                    {hasSubtotalAdjustments(
                      r.subtotal,
                      r.totalAmount,
                      posDiscount,
                      posTax,
                      0,
                      posOtherCharges,
                    ) && (
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                        }}
                      >
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          Subtotal
                        </Text>
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          {formatAmount(r.subtotal)}
                        </Text>
                      </View>
                    )}
                    {posDiscount > 0 && (
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                        }}
                      >
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          {posDiscountLabel}
                        </Text>
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          -{formatAmount(posDiscount)}
                        </Text>
                      </View>
                    )}
                    {posOtherCharges > 0 && (
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                        }}
                      >
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          Other Charges
                        </Text>
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          {formatAmount(posOtherCharges)}
                        </Text>
                      </View>
                    )}
                    {posTax > 0 && (
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                        }}
                      >
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          Tax
                        </Text>
                        <Text style={{ fontSize: mediumFontSize, color: "#000" }}>
                          {formatAmount(posTax)}
                        </Text>
                      </View>
                    )}
                  </>
                );
              })()}
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  marginTop: 6 * scale,
                  paddingTop: 4 * scale,
                  borderTopWidth: 0.5,
                  borderTopColor: "#000",
                }}
              >
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: largeFontSize,
                    color: "#000",
                  }}
                >
                  TOTAL
                </Text>
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: largeFontSize,
                    color: "#000",
                  }}
                >
                  {currency} {formatAmount(r.totalAmount)}
                </Text>
              </View>
            </View>

            <View
              style={{
                marginTop: 12 * scale,
                borderTopWidth: 1,
                borderTopColor: "#000",
                borderTopStyle: "dashed",
                paddingTop: 8 * scale,
                gap: 3 * scale,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Method
                </Text>
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  {r.paymentMethod}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Cash Tendered
                </Text>
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  {formatAmount(r.amountTendered)}
                </Text>
              </View>
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: baseFontSize, color: "#000" }}>
                  Change Given
                </Text>
                <Text
                  style={{
                    fontWeight: "bold",
                    fontSize: baseFontSize,
                    color: "#000",
                  }}
                >
                  {formatAmount(r.changeGiven)}
                </Text>
              </View>
            </View>

            <View style={{ marginTop: 18 * scale, alignItems: "center" }}>
              <Text
                style={{
                  fontWeight: "bold",
                  textAlign: "center",
                  fontSize: mediumFontSize,
                  color: "#000",
                }}
              >
                Thank you for your business!
              </Text>
              <Text
                style={{
                  textAlign: "center",
                  fontSize: smallFontSize,
                  marginTop: 6 * scale,
                  color: "#000",
                  textTransform: "uppercase",
                  letterSpacing: 0.6 * scale,
                }}
              >
                Powered by Prime PRINTING
              </Text>
            </View>

            {/* Compact verification QR only (thermal-printer friendly): the QR
                encodes the receipt verification URL. Deliberately NOT the full
                invoice-style security footer — QR + caption only. */}
            {!!resolvePdfQrCodeSource(
              String((r as any).securityQrCodeDataUrl || ""),
            ) && (
              <View
                style={{
                  marginTop: 10 * scale,
                  borderTopWidth: 1,
                  borderTopColor: "#000",
                  borderTopStyle: "dashed",
                  paddingTop: 10 * scale,
                  alignItems: "center",
                }}
              >
                {renderQrImage(
                  String((r as any).securityQrCodeDataUrl || ""),
                  VERIFICATION_QR_SIZE,
                )}
              </View>
            )}
          </View>
        </Page>
      </Document>
    );
  }

  if (
    (type === "ACCOUNT_STATEMENT_SUMMARY" || type === "ACCOUNT_STATEMENT") &&
    "finalBalance" in data
  ) {
    return (
      <StatementSummaryTemplate
        data={data as StatementDoc}
        configOverride={config}
        channel={channel}
        colorMode={mode}
      />
    );
  }

  const isConverted = "isConverted" in data && data.isConverted;
  const conversionDetails =
    isConverted && "conversionDetails" in data
      ? (dataAny.conversionDetails as Record<string, unknown>) || null
      : null;
  const normalizedSourceType = String(conversionDetails?.sourceType || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "");
  const isFromOrder =
    normalizedSourceType === "order" ||
    normalizedSourceType === "joborder" ||
    normalizedSourceType === "salesorder";
  const isFromQuotation = normalizedSourceType === "quotation";
  const isConvertedOrder =
    (type === "INVOICE" ||
      (type as string) === "SALES_ORDER" ||
      type === "ORDER") &&
    isConverted;

  let title: string;
  if (type === "FISCAL_REPORT" && "reportName" in data) {
    title = String(dataAny.reportName);
  } else if (type === "INVOICE" || (isConvertedOrder && isFromOrder)) {
    title = "Invoice";
  } else {
    switch (type as string) {
      case "BILL":
        title = "Supplier Bill";
        break;
      case "CREDIT_MEMO":
        title = "Credit Memo";
        break;
      case "SALES_RECEIPT":
        title = "Sales Receipt";
        break;
      case "ORDER":
        title = "Sales Order";
        break;
      case "SALES_ORDER":
        title = "Sales Order";
        break;
      case "SUBSCRIPTION":
        title = "Recurring Invoice";
        break;
      case "QUOTATION":
        title = "Quotation";
        break;
      case "PO":
        title = "Purchase Order";
        break;
      case "EXAMINATION_INVOICE":
        title = "Exam Invoice";
        break;
      default:
        title = toTitleCase(type);
        break;
    }
  }

  const isCancelled = isCancelledStatus(readStatus(dataAny.status), dataAny);

  // Global pagination framing (shared document-layout capability; for
  // INVOICE it reproduces the proven reference strings byte-identically).
  const paginated = isPaginatedDocumentType(type);
  const paginationId = paginated
    ? paginationIdentity(type, dataAny, resolvedRecipientName || "")
    : null;

  return (
    <Document
      title={`${title} - ${"number" in data ? data.number : "receiptNumber" in data ? data.receiptNumber : "clientName" in data ? data.clientName : "DOC"}`}
      author={companyName}
      subject="ERP Generated Document"
      creator="Prime PRINTING"
      keywords={`${type}, ERP, Business Document`}
    >
      <Page
        size="A4"
        style={{
          ...s.page,
          ...pageStyle,
          ...(type === "INVOICE" ? { paddingBottom: 64 } : {}),
        }}
      >
        {channel === "portal" && <PortalCopyWatermark colorMode={mode} />}
        {isCancelled && <CancelledWatermark colorMode={mode} />}
        {/* Pagination furniture (presentation only — dynamic page info
            comes from React-PDF's render prop, never hard-coded). */}
        {paginated && paginationId && (
          <PaginationFurniture
            colorMode={mode}
            identity={paginationId}
            companyName={companyName}
            showPageNumber={
              type !== "INVOICE" &&
              type !== "ACCOUNT_STATEMENT" &&
              type !== "ACCOUNT_STATEMENT_SUMMARY"
            }
          />
        )}
        <View style={[s.headerSection, { marginBottom: 10 }]}>
          {isRightAligned ? (
            <>
              <View style={s.headerLeft}>
                <Text
                  style={{
                    ...s.title,
                    ...titleStyle,
                    ...(type === "INVOICE"
                      ? { fontSize: 22 * fontScale, height: "auto" }
                      : {}),
                  }}
                >
                  {title}
                </Text>
                <View style={s.infoText}>
                  {type === "INVOICE" ? (
                    <>
                      <Text>
                        Invoice No.{" "}
                        {String(
                          ("invoiceNumber" in data && dataAny.invoiceNumber) ||
                            ("number" in data ? dataAny.number : "INV"),
                        )}
                      </Text>
                      <Text>
                        Invoice Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      {Boolean(showDueDate) &&
                        "dueDate" in data &&
                        !!data.dueDate && (
                          <Text>
                            Due Date: {formatDateOnly(String(data.dueDate))}
                          </Text>
                        )}
                      {showConversionHistory &&
                        isFromQuotation &&
                        conversionDetails?.sourceNumber &&
                        conversionDetails.sourceNumber !== "N/A" && (
                        <Text
                          style={{
                            fontSize: 8,
                            color: monoText(mode, "#64748b"),
                            marginTop: 2,
                          }}
                        >
                          Order Ref: {String(conversionDetails.sourceNumber)}
                        </Text>
                      )}
                      {showConversionHistory &&
                        isFromOrder &&
                        conversionDetails?.sourceNumber &&
                        conversionDetails.sourceNumber !== "N/A" && (
                        <Text
                          style={{
                            fontSize: 8,
                            color: monoText(mode, "#64748b"),
                            marginTop: 2,
                          }}
                        >
                          Original Order: {String(conversionDetails.sourceNumber)}
                        </Text>
                      )}
                    </>
                  ) : type === "ORDER" ? (
                    <>
                      <Text>
                        Order No.{" "}
                        {String(
                          ("orderNumber" in data && dataAny.orderNumber) ||
                            ("number" in data ? dataAny.number : "ORD"),
                        )}
                      </Text>
                      <Text>
                        Order Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      <Text
                        style={{
                          fontSize: 8,
                          color: monoText(mode, "#64748b"),
                          marginTop: 2,
                        }}
                      >
                        Order Ref:{" "}
                        {String(
                          showConversionHistory &&
                            isFromQuotation &&
                            conversionDetails?.sourceNumber
                            ? conversionDetails.sourceNumber
                            : ("orderNumber" in data && dataAny.orderNumber) ||
                                "N/A",
                        )}
                      </Text>
                      {Boolean(showDueDate) &&
                        "dueDate" in data &&
                        !!data.dueDate && (
                          <Text>
                            Due Date: {formatDateOnly(String(data.dueDate))}
                          </Text>
                        )}
                    </>
                  ) : (type as string) === "SALES_ORDER" ? (
                    <>
                      <Text>
                        Sales Order No.{" "}
                        {String(
                          ("orderNumber" in data && dataAny.orderNumber) ||
                            ("number" in data ? dataAny.number : "SO"),
                        )}
                      </Text>
                      <Text>
                        Sales Order Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      {Boolean(showDueDate) &&
                        "dueDate" in data &&
                        !!data.dueDate && (
                          <Text>
                            Due Date: {formatDateOnly(String(data.dueDate))}
                          </Text>
                        )}
                    </>
                  ) : type === "EXAMINATION_INVOICE" ? (
                    <>
                      <Text>
                        Exam Invoice No.{" "}
                        {String("number" in data ? dataAny.number : "INV")}
                      </Text>
                      <Text>
                        Exam Invoice Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      {Boolean(showDueDate) &&
                        "dueDate" in data &&
                        !!data.dueDate && (
                          <Text>
                            Due Date: {formatDateOnly(String(data.dueDate))}
                          </Text>
                        )}
                    </>
                  ) : type === "SUBSCRIPTION" ? (
                    <>
                      <Text>
                        Recurring Inv. No.{" "}
                        {String("number" in data ? dataAny.number : "SUB")}
                      </Text>
                      <Text>
                        Issue Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      {"billingPeriodStart" in data &&
                        "billingPeriodEnd" in data &&
                        !!dataAny.billingPeriodStart &&
                        !!dataAny.billingPeriodEnd && (
                          <Text style={{ marginTop: 2 }}>
                            Period: {String(dataAny.billingPeriodStart)} to{" "}
                            {String(dataAny.billingPeriodEnd)}
                          </Text>
                        )}
                      {"frequency" in data && !!dataAny.frequency && (
                        <Text>
                          Frequency: {toTitleCase(String(dataAny.frequency))}
                        </Text>
                      )}
                      {"nextRunDate" in data && !!dataAny.nextRunDate && (
                        <Text style={{ marginTop: 2, fontWeight: "bold" }}>
                          Next Run: {String(dataAny.nextRunDate)}
                        </Text>
                      )}
                    </>
                  ) : (
                    <>
                      <Text>
                        {toTitleCase(type)} No.{" "}
                        {String(
                          "number" in data
                            ? dataAny.number
                            : "receiptNumber" in data
                              ? dataAny.receiptNumber
                              : "STATEMENT",
                        )}
                      </Text>
                      <Text>
                        {toTitleCase(type)} Date:{" "}
                        {String("date" in data ? dataAny.date : "N/A")}
                      </Text>
                      {type === "QUOTATION" &&
                        Boolean(showDueDate) &&
                        "dueDate" in data &&
                        !!data.dueDate && (
                          <Text>
                            Valid Until: {formatDateOnly(String(data.dueDate))}
                          </Text>
                        )}
                    </>
                  )}
                </View>
              </View>
              <View style={s.headerRight}>{renderBrandMark("right")}</View>
            </>
          ) : (
            <>
              <View style={[s.headerLeft, { alignItems: "flex-start" }]}>
                {renderBrandMark("left")}
                <Text style={[s.title, titleStyle]}>{title}</Text>
                {type !== "FISCAL_REPORT" && (
                  <View style={s.infoText}>
                    <Text>
                      {toTitleCase(type)} No.{" "}
                      {String(
                        "number" in data
                          ? dataAny.number
                          : "receiptNumber" in data
                            ? dataAny.receiptNumber
                            : "STATEMENT",
                      )}
                    </Text>
                    <Text>
                      {toTitleCase(type)} Date:{" "}
                      {String("date" in data ? dataAny.date : "N/A")}
                    </Text>
                  </View>
                )}
              </View>
              <View style={s.headerRight}></View>
            </>
          )}
        </View>

        {/* Logo (Optional, keep if needed or remove if strictly following snippet) */}
        {/* <View style={{ position: 'absolute', top: 40, right: 40, textAlign: 'right' }}>
          <Text style={{ fontWeight: 'bold', fontSize: 13.5 }}>PRIME</Text>
          <Text style={{ fontWeight: 'bold', fontSize: 13.5 }}>LOGO</Text>
        </View> */}

        {/* RECIPIENT SECTION */}
        {shouldRenderRecipientSection && (
          <View
            style={[
              s.billingSection,
              s.recipientSectionTight,
              { alignItems: "flex-start", justifyContent: "space-between" },
            ]}
          >
            {type !== "PO" &&
            type !== "BILL" &&
            classicRecipientIdentity.hasBranchOrDepartment ? (
              <View style={{ flex: 1, flexDirection: "row", gap: 20 }}>
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 8.5 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#64748b"),
                      textTransform: "uppercase",
                      marginBottom: 3,
                      letterSpacing: 0.8,
                    }}
                  >
                    BILL TO
                  </Text>
                  {!!classicRecipientIdentity.billToName && (
                    <Text style={s.recipientName}>
                      {classicRecipientIdentity.billToName}
                    </Text>
                  )}
                  {!!classicRecipientIdentity.billToAddress && (
                    <Text style={s.recipientDetail}>
                      {classicRecipientIdentity.billToAddress}
                    </Text>
                  )}
                  {!!classicRecipientIdentity.billToPhone && (
                    <Text style={s.recipientPhone}>
                      {formatPhone(classicRecipientIdentity.billToPhone)}
                    </Text>
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 8.5 * fontScale,
                      fontWeight: "bold",
                      color: monoText(mode, "#64748b"),
                      textTransform: "uppercase",
                      marginBottom: 3,
                      letterSpacing: 0.8,
                    }}
                  >
                    DEPARTMENT / BRANCH
                  </Text>
                  {!!classicRecipientIdentity.branchDepartmentName && (
                    <Text style={s.recipientName}>
                      {classicRecipientIdentity.branchDepartmentName}
                    </Text>
                  )}
                  {!!classicRecipientIdentity.branchAccountCode && (
                    <Text style={s.recipientDetail}>
                      Branch Account: {classicRecipientIdentity.branchAccountCode}
                    </Text>
                  )}
                  {!!classicRecipientIdentity.branchAddress &&
                    classicRecipientIdentity.branchAddress.toLowerCase() !==
                      classicRecipientIdentity.billToAddress.toLowerCase() && (
                      <Text style={s.recipientDetail}>
                        {classicRecipientIdentity.branchAddress}
                      </Text>
                    )}
                  {!!classicRecipientIdentity.branchPhone &&
                    classicRecipientIdentity.branchPhone !==
                      classicRecipientIdentity.billToPhone && (
                      <Text style={s.recipientPhone}>
                        {formatPhone(classicRecipientIdentity.branchPhone)}
                      </Text>
                    )}
                </View>
              </View>
            ) : (
              <View style={{ flex: 1, flexDirection: "row" }}>
                <Text style={{ width: 80, fontWeight: "bold" }}>
                  {recipientLabel}
                </Text>
                <View style={s.recipientInfoText}>
                  {!!resolvedRecipientName && (
                    <Text style={s.recipientName}>
                      {resolvedRecipientName}
                    </Text>
                  )}
                  {(type === "PO" || type === "BILL") &&
                    !!classicRecipientIdentity.departmentLabel && (
                      <Text style={s.recipientDetail}>
                        Department: {classicRecipientIdentity.departmentLabel}
                      </Text>
                    )}
                  {(type === "PO" || type === "BILL") &&
                    !!classicRecipientIdentity.parentSchoolLabel && (
                      <Text style={s.recipientDetail}>
                        Institution: {classicRecipientIdentity.parentSchoolLabel}
                      </Text>
                    )}
                  {(type === "PO" || type === "BILL") &&
                    !!classicRecipientIdentity.accountCode && (
                      <Text style={s.recipientDetail}>
                        Account #: {classicRecipientIdentity.accountCode}
                      </Text>
                    )}
                  {!!resolvedRecipientAddress && (
                    <Text style={s.recipientDetail}>
                      {resolvedRecipientAddress}
                    </Text>
                  )}
                  {!!resolvedRecipientPhone && (
                    <Text style={s.recipientPhone}>
                      {resolvedRecipientPhone}
                    </Text>
                  )}
                  {(type === "PO" || type === "BILL") &&
                    !!classicRecipientIdentity.email && (
                      <Text style={s.recipientDetail}>
                        {classicRecipientIdentity.email}
                      </Text>
                    )}
                  {(type === "PO" || type === "BILL") &&
                    !!classicRecipientIdentity.taxId && (
                      <Text style={s.recipientDetail}>
                        Tax ID: {classicRecipientIdentity.taxId}
                      </Text>
                    )}
                </View>
              </View>
            )}

            {/* Conversion Details Box */}
            {/* Conversion / Acceptance Details Box */}
            {showConversionHistory &&
              "isConverted" in data &&
              !!data.isConverted &&
              (!!conversionDetails || type === "QUOTATION") && (
                <View
                  wrap={false}
                  style={[s.conversionBox, { marginLeft: 20 }]}
                >
                  <Text style={s.conversionTitle}>
                    {type === "QUOTATION"
                      ? "Acceptance Details"
                      : "Conversion History"}
                  </Text>
                  {type === "QUOTATION" && "date" in data ? (
                    <>
                      <Text>
                        Accepted on {formatDateOnly(String(dataAny.date || ""))}{" "}
                        by {resolvedRecipientName || "N/A"}
                      </Text>
                    </>
                  ) : conversionDetails ? (
                    <>
                      <Text>
                        Converted from {resolveConversionSourceNumber(dataAny)}{" "}
                        on {formatDateOnly(String(conversionDetails.date))} as
                        accepted by{" "}
                        {String(
                          conversionDetails.acceptedBy ||
                            resolvedRecipientName ||
                            "N/A",
                        )}
                      </Text>
                    </>
                  ) : null}
                </View>
              )}
          </View>
        )}

        {/* TABLE SECTION */}
        {type !== "DELIVERY_NOTE" &&
          type !== "WORK_ORDER" &&
          type !== "ACCOUNT_STATEMENT" &&
          type !== "EXAMINATION_INVOICE" && (
            <>
              {/* Case: INVOICE / PO */}
              {isFinancial && (
                <View style={s.tableSectionTight}>
                  {/* 1. Restored Table Header with 2px border */}
                  <View style={s.tableHeader}>
                    <Text style={s.colSn}>SN</Text>
                    <Text style={s.colDesc}>Description</Text>
                    <Text style={s.colQty}>Qty</Text>
                    <Text style={s.colPrice}>Price</Text>
                    <Text style={s.colTotal}>Amount</Text>
                  </View>

                  {/* 2. Item Rows with consistent 13px spacing */}
                  {/* For Invoice, Order, Quotation: Service items show simplified format */}
                  {/* For POS: All items show standard format */}
                  {(
                    ("items" in data ? dataAny.items : []) as Array<
                      Record<string, unknown>
                    >
                  ).map((item: Record<string, unknown>, i: number) => {
                    // Quick Photocopy first (strict photocopy only): Qty "13 pgs",
                    // Price per-sheet (never divided), Amount stored total.
                    // Rate appears exactly once (Price column) — never in the name.
                    const isQPDefault = isQuickPhotocopyItem(item);
                    if (isQPDefault) {
                      const qp = getQuickPhotocopyTotals(item);
                      const qpDisplay = getQuickPhotocopyLineDisplay(
                        item,
                        currency,
                      );
                      return (
                        <View
                          key={i}
                          style={{
                            ...s.row,
                            ...(paginated ? { paddingVertical: 4 } : {}),
                            }}
                          wrap={paginated ? false : undefined}
                        >
                          <Text style={s.colSn}>{i + 1}</Text>
                          <Text style={s.colDesc}>{qpDisplay.name}</Text>
                          <Text style={s.colQty}>{qpDisplay.qty}</Text>
                          <Text style={s.colPrice}>{qpDisplay.rate}</Text>
                          <Text style={s.colTotal}>
                            {currency}{" "}
                            {formatAmount(
                              Number(item.total) > 0
                                ? Number(item.total)
                                : qp.lineTotal,
                            )}
                          </Text>
                        </View>
                      );
                    }
                    // Check if this is a service-type item (category, type, or isService flag)
                    const isService =
                      item.category === "service" ||
                      item.type === "service" ||
                      item.isService === true;

                    // Check if current document type should use simplified service format
                    const useSimplifiedFormat =
                      isService &&
                      (type === "INVOICE" ||
                        type === "ORDER" ||
                        (type as string) === "SALES_ORDER" ||
                        type === "QUOTATION");

                    // Format description based on item type and document type
                    let formattedDesc = String(
                      item.name ||
                        item.productName ||
                        item.product_name ||
                        item.itemName ||
                        item.item_name ||
                        item.title ||
                        item.label ||
                        item.desc ||
                        item.description ||
                        "",
                    );
                    if (useSimplifiedFormat) {
                      const totalPages = Number(
                        item.totalPages || item.pages || 0,
                      );
                      const copies = Number(item.copies || item.qty || 1);
                      const itemName = String(
                        item.name ||
                          item.productName ||
                          item.product_name ||
                          item.itemName ||
                          item.item_name ||
                          item.title ||
                          item.label ||
                          item.desc ||
                          item.description ||
                          "Service",
                      );
                      formattedDesc = `${itemName} (${totalPages} pages × ${copies} copies)`;
                    }

                    return (
                      <View
                        key={i}
                        style={{
                          ...s.row,
                          ...(paginated ? { paddingVertical: 4 } : {}),
                          }}
                        wrap={paginated ? false : undefined}
                      >
                        <Text style={s.colSn}>{i + 1}</Text>
                        <Text style={s.colDesc}>{formattedDesc}</Text>
                        <Text style={s.colQty}>{Number(item.qty)}</Text>
                        <Text style={s.colPrice}>
                          {currency} {formatAmount(Number(item.price))}
                        </Text>
                        <Text style={s.colTotal}>
                          {currency} {formatAmount(Number(item.total))}
                        </Text>
                      </View>
                    );
                  })}

                  {/* 3. The Masterpiece Summary Box (Restoring Source 1 Layout) */}
                  <View
                    style={{
                      ...s.summaryContainer,
                      ...(type === "QUOTATION"
                        ? { justifyContent: "flex-end" }
                        : {}),
                      ...(type === "PO" ? { justifyContent: "flex-end" } : {}),
                    }}
                  >
                    {/* Left Side: Invoice Status for INVOICE/ORDER types */}
                    {(type === "INVOICE" ||
                      type === "ORDER" ||
                      (type as string) === "SALES_ORDER" ||
                      type === "SUBSCRIPTION") &&
                      "status" in data &&
                      !!data.status && (
                        <View style={s.summaryLeft}>
                          {/* INVOICE STATUS TITLE REMOVED */}
                          <View
                            style={[
                              s.statusBox,
                              {
                                borderLeftColor: monoLine(
                                  mode,
                                  getStatusTone(data.status, mode).border,
                                ),
                              },
                            ]}
                          >
                            <Text
                              style={{
                                fontSize: 16,
                                fontWeight: "bold",
                                color: monoText(
                                  mode,
                                  getStatusTone(data.status, mode).text,
                                ),
                              }}
                            >
                              {data.status.toUpperCase()}
                            </Text>
                          </View>
                        </View>
                      )}

                    {/* Right Side: Summary Values */}
                    <View style={s.summaryRight}>
                      <View
                        style={s.summaryBox}
                        wrap={paginated ? false : undefined}
                      >
                        {(() => {
                          const itemsArr = (
                            "items" in data ? data.items : []
                          ) as Array<Record<string, unknown>>;
                          const itemsSum =
                            itemsArr.length > 0
                              ? itemsArr.reduce(
                                  (sum: number, item: Record<string, unknown>) =>
                                    sum + Number(item.total || 0),
                                  0,
                                )
                              : null;
                          const displaySubtotal =
                            "subtotal" in data &&
                            dataAny.subtotal !== undefined &&
                            dataAny.subtotal !== null
                              ? toFiniteMoney(dataAny.subtotal, 0)
                              : itemsSum ?? 0;
                          const displayDiscount =
                            "discount" in data
                              ? toFiniteMoney(dataAny.discount, 0)
                              : 0;
                          const displayOtherCharges = toFiniteMoney(
                            dataAny.otherCharges,
                            0,
                          );
                          const displayTax = toFiniteMoney(
                            dataAny.taxAmount ?? dataAny.tax,
                            0,
                          );
                          const displayTaxRateText = formatRateLabel(dataAny.taxRate);
                          const rawDisplayTotal = dataAny.totalAmount ?? dataAny.total;
                          const displayTotal =
                            rawDisplayTotal !== undefined &&
                            rawDisplayTotal !== null &&
                            String(rawDisplayTotal).trim() !== ""
                              ? toFiniteMoney(rawDisplayTotal, 0)
                              : Math.max(0, displaySubtotal - displayDiscount + displayOtherCharges + displayTax);
                          const displayAmountPaid = toFiniteMoney(
                            dataAny.amountPaid,
                            0,
                          );
                          const displayBalanceDue = Math.max(
                            0,
                            displayTotal - displayAmountPaid,
                          );
                          const displayDiscountLabel = formatDiscountLabel(
                            dataAny.discountType,
                            dataAny.discountValue,
                          );
                          const showBalanceRows =
                            type !== "QUOTATION" &&
                            type !== "PO" &&
                            type !== "SUBSCRIPTION";

                          return (
                            <>
                              {hasSubtotalAdjustments(
                                displaySubtotal,
                                displayTotal,
                                displayDiscount,
                                displayTax,
                                0,
                                displayOtherCharges,
                              ) && (
                                <View style={s.summaryRow}>
                                  <Text style={{ flex: 1, fontWeight: "bold" }}>
                                    Subtotal
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    {currency} {formatAmount(displaySubtotal)}
                                  </Text>
                                </View>
                              )}

                              {displayDiscount > 0 && (
                                <View style={s.summaryRow}>
                                  <Text style={{ flex: 1 }}>
                                    {displayDiscountLabel}
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    -{currency} {formatAmount(displayDiscount)}
                                  </Text>
                                </View>
                              )}

                              {displayOtherCharges > 0 && (
                                <View style={s.summaryRow}>
                                  <Text style={{ flex: 1 }}>
                                    Other Charges
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    {currency} {formatAmount(displayOtherCharges)}
                                  </Text>
                                </View>
                              )}

                              {displayTax > 0 && (
                                <View style={s.summaryRow}>
                                  <Text style={{ flex: 1 }}>
                                    {displayTaxRateText
                                      ? `Tax (${displayTaxRateText})`
                                      : "Tax"}
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    {currency} {formatAmount(displayTax)}
                                  </Text>
                                </View>
                              )}

                              {type === "QUOTATION" ? (
                                <View style={s.totalRow}>
                                  <Text style={{ flex: 1, flexShrink: 0, fontWeight: "bold" }}>
                                    Quoted Amount:
                                  </Text>
                                  <Text
                                    style={{
                                      textAlign: "right",
                                      paddingLeft: 8,
                                    }}
                                  >
                                    {currency} {formatAmount(displayTotal)}
                                  </Text>
                                </View>
                              ) : type === "SUBSCRIPTION" ? (
                                <View style={s.totalRow}>
                                  <Text style={{ flex: 1, fontWeight: "bold" }}>
                                    Recurring Total
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    {currency} {formatAmount(displayTotal)}
                                  </Text>
                                </View>
                              ) : (
                                <View style={s.summaryRow}>
                                  <Text style={{ flex: 1, fontWeight: "bold" }}>
                                    {type === "CREDIT_MEMO"
                                      ? "Credit Total"
                                      : "Total Amount"}
                                  </Text>
                                  <Text style={{ textAlign: "right" }}>
                                    {currency} {formatAmount(displayTotal)}
                                  </Text>
                                </View>
                              )}

                              {showBalanceRows && type !== "CREDIT_MEMO" && (
                                <>
                                  <View style={s.summaryRow}>
                                    <Text
                                      style={{ flex: 1, fontWeight: "bold" }}
                                    >
                                      Amount Paid
                                    </Text>
                                    <Text style={{ textAlign: "right" }}>
                                      {currency}{" "}
                                      {formatAmount(displayAmountPaid)}
                                    </Text>
                                  </View>
                                  <View style={s.totalRow}>
                                    <Text style={{ flex: 1 }}>
                                      Due Balance
                                    </Text>
                                    <Text style={{ textAlign: "right" }}>
                                      {currency}{" "}
                                      {formatAmount(displayBalanceDue)}
                                    </Text>
                                  </View>
                                </>
                              )}
                            </>
                          );
                        })()}
                      </View>
                    </View>
                  </View>

                  {/* Outstanding Balance Statement */}
                  {type === "INVOICE" &&
                    showInvoiceBalances &&
                    Number(dataAny?.totalCustomerOutstanding || 0) > 0 &&
                    (() => {
                      const totalOutstanding = Number(
                        dataAny.totalCustomerOutstanding || 0,
                      );
                      const todayStr = new Date().toLocaleDateString("en-GB", {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      });
                      return (
                        <View
                          style={{
                            marginTop: type === "INVOICE" ? 10 : 15,
                            padding: 8,
                            backgroundColor: monoFill(mode, "#f0f9ff"),
                            borderRadius: 4,
                            borderLeftWidth: 3,
                            borderLeftColor: monoLine(mode, "#0ea5e9"),
                          }}
                          wrap={false}
                        >
                          <Text
                            style={{
                              fontSize: scaledFont(10),
                              color: monoText(mode, "#0369a1"),
                              lineHeight: 1.4,
                            }}
                          >
                            {"Your overall outstanding balance is "}
                            <Text style={{ fontWeight: "bold" }}>
                              {currency}{" "}
                              {totalOutstanding.toLocaleString("en-US", {
                                minimumFractionDigits: 2,
                              })}
                            </Text>
                            {` as of ${todayStr}`}
                          </Text>
                        </View>
                      );
                    })()}

                  {/* Thank You Note */}
                  <View
                    wrap={false}
                    style={{
                      marginTop: type === "INVOICE" ? 10 : 15,
                      alignItems: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: scaledFont(12),
                        color: monoText(mode, "#334155"),
                      }}
                    >
                      Thank you for choosing{" "}
                      <Text style={{ fontWeight: "bold" }}>{companyName}</Text>
                    </Text>
                  </View>

                  {/* Quotation Note */}
                  {type === "QUOTATION" && (
                    <View
                      wrap={false}
                      style={{
                        marginTop: 15,
                        padding: 8,
                        backgroundColor: monoFill(mode, "#f0f9ff"),
                        borderRadius: 4,
                        borderLeftWidth: 3,
                        borderLeftColor: monoLine(mode, "#0ea5e9"),
                      }}
                    >
                      <Text
                        style={{
                          fontSize: scaledFont(9),
                          color: monoText(mode, "#0369a1"),
                          lineHeight: 1.4,
                        }}
                      >
                        Note: Acceptance of this quotation converts it into a
                        formal Sales Order subject to our standard terms and
                        conditions.
                      </Text>
                    </View>
                  )}

                  {Boolean(showPaymentTerms) && !!paymentTermsLabel && (
                    <View
                      wrap={false}
                      style={{
                        marginTop: 14,
                        padding: 10,
                        backgroundColor: monoFill(mode, "#f8fafc"),
                        borderRadius: 6,
                        borderLeftWidth: 3,
                        borderLeftColor: monoLine(
                          mode,
                          templateSettings.accentColor,
                        ),
                      }}
                    >
                      <Text
                        style={{
                          fontSize: scaledFont(9),
                          fontWeight: "bold",
                          color: monoText(mode, "#475569"),
                          textTransform: "uppercase",
                        }}
                      >
                        Payment Terms
                      </Text>
                      <Text
                        style={{
                          fontSize: scaledFont(10),
                          color: monoText(mode, "#334155"),
                          marginTop: 4,
                          lineHeight: 1.45,
                        }}
                      >
                        {paymentTermsLabel}
                        {showDueDate && dataAny?.dueDate
                          ? ` | Due by ${formatDateOnly(String(dataAny.dueDate))}`
                          : ""}
                      </Text>
                    </View>
                  )}
                </View>
              )}

              {/* Non-financial cases (original logic) */}
              {!isFinancial && (
                <>
                  <View style={s.tableHeader}>
                    <Text style={s.colSn}>SN</Text>
                    <Text style={s.colDesc}>Description / Instructions</Text>
                    <Text style={s.colQty}>Qty</Text>
                  </View>

                  {("items" in data ? data.items : []).map((item, i) => (
                    <View key={i} style={s.row}>
                      <Text style={s.colSn}>{i + 1}</Text>
                      <Text style={s.colDesc}>{item.desc}</Text>
                      <Text style={s.colQty}>{("qty" in item) ? item.qty : item.qtyReturned}</Text>
                    </View>
                  ))}
                </>
              )}
            </>
          )}

        {/* WORK_ORDER Case */}
        {type === "WORK_ORDER" && (
          <View style={{ marginTop: 20 }}>
            {/* Job Header Info */}
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                marginBottom: 15,
                padding: 10,
                backgroundColor: monoFill(mode, "#f8fafc"),
                borderRadius: 4,
                borderLeftWidth: 3,
                borderLeftColor: monoLine(
                  mode,
                  dataAny.priority === "Critical"
                    ? "#e11d48"
                    : dataAny.priority === "High"
                      ? "#f59e0b"
                      : "#3b82f6",
                ),
              }}
            >
              <View>
                <Text
                  style={{
                    fontSize: 10,
                    color: monoText(mode, "#64748b"),
                    fontWeight: "bold",
                    textTransform: "uppercase",
                  }}
                >
                  Priority Level
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "bold",
                    color: monoText(
                      mode,
                      dataAny.priority === "Critical" ? "#e11d48" : "#0f172a",
                    ),
                  }}
                >
                  {String(dataAny.priority || "Normal")}
                </Text>
              </View>
              {"technician" in data && !!data.technician && (
                <View style={{ textAlign: "right" }}>
                  <Text
                    style={{
                      fontSize: 10,
                      color: monoText(mode, "#64748b"),
                      fontWeight: "bold",
                      textTransform: "uppercase",
                    }}
                  >
                    Technician
                  </Text>
                  <Text style={{ fontSize: 12, fontWeight: "bold" }}>
                    {String(data.technician)}
                  </Text>
                </View>
              )}
            </View>

            {/* Technical Specifications Grid */}
            {"technicalSpecs" in data &&
              !!data.technicalSpecs &&
              Object.keys(data.technicalSpecs).length > 0 && (
                <View style={{ marginBottom: 20 }}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "bold",
                      marginBottom: 8,
                      color: monoText(mode, "#475569"),
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    Technical Specifications
                  </Text>
                  <View
                    style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}
                  >
                    {Object.entries(data.technicalSpecs).map(
                      ([key, value], i) => (
                        <View
                          key={i}
                          style={{
                            width: "30%",
                            padding: 8,
                            backgroundColor: "#fff",
                            borderWidth: 0.5,
                            borderColor: monoLine(mode, "#e2e8f0"),
                            borderRadius: 4,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 8,
                              color: monoText(mode, "#94a3b8"),
                              fontWeight: "bold",
                              textTransform: "uppercase",
                              marginBottom: 2,
                            }}
                          >
                            {key}
                          </Text>
                          <Text
                            style={{
                              fontSize: 10,
                              fontWeight: "bold",
                              color: monoText(mode, "#1e293b"),
                            }}
                          >
                            {String(value)}
                          </Text>
                        </View>
                      ),
                    )}
                  </View>
                </View>
              )}

            {/* Production Instructions */}
            <View
              style={{
                backgroundColor: monoFill(mode, "#f1f5f9"),
                padding: 12,
                marginBottom: 20,
                borderRadius: 4,
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "bold",
                  marginBottom: 5,
                  color: monoText(mode, "#475569"),
                  textTransform: "uppercase",
                }}
              >
                Manufacturing Instructions:
              </Text>
              <Text
                style={{
                  fontSize: 11,
                  color: monoText(mode, "#334155"),
                  lineHeight: 1.4,
                }}
              >
                {("instructions" in data ? data.instructions : null) ||
                  "Standard operating procedure required. Ensure quality check before release."}
              </Text>
            </View>

            {/* Materials Checklist */}
            {"materialChecklist" in data &&
              Array.isArray(data.materialChecklist) &&
              data.materialChecklist.length > 0 && (
                <View style={{ marginBottom: 20 }}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "bold",
                      marginBottom: 8,
                      color: monoText(mode, "#475569"),
                      textTransform: "uppercase",
                      letterSpacing: 1,
                    }}
                  >
                    Materials Checklist
                  </Text>
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderColor: monoLine(mode, "#e2e8f0"),
                    }}
                  >
                    {data.materialChecklist.map((m, i) => (
                      <View
                        key={i}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          paddingVertical: 6,
                          borderBottomWidth: 0.5,
                          borderColor: monoLine(mode, "#f1f5f9"),
                        }}
                      >
                        <View
                          style={{
                            width: 12,
                            height: 12,
                            borderWidth: 1,
                            borderColor: monoLine(mode, "#cbd5e1"),
                            marginRight: 10,
                            borderRadius: 2,
                          }}
                        />
                        <Text
                          style={{
                            fontSize: 10,
                            color: monoText(mode, "#334155"),
                          }}
                        >
                          {m}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              )}

            {/* Service Tasks */}
            <Text
              style={{
                fontSize: 10,
                fontWeight: "bold",
                marginBottom: 8,
                color: monoText(mode, "#475569"),
                textTransform: "uppercase",
                letterSpacing: 1,
              }}
            >
              Production Checklist
            </Text>
            <View style={s.tableHeader}>
              <Text style={s.colSn}>SN</Text>
              <Text style={s.colDesc}>Service / Process Details</Text>
              <Text style={s.colQty}>Completion</Text>
            </View>

            {("items" in data ? data.items : []).map((item, i) => (
              <View key={i} style={s.row}>
                <Text style={s.colSn}>{i + 1}</Text>
                <Text style={s.colDesc}>{item.desc}</Text>
                <View
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <View
                    style={{
                      width: 12,
                      height: 12,
                      borderWidth: 1,
                      borderColor: "#000",
                      marginRight: 5,
                    }}
                  />
                  <Text style={{ fontSize: 9 }}>Initial</Text>
                </View>
              </View>
            ))}
          </View>
        )}

        {/* DELIVERY_NOTE Case */}
        {type === "DELIVERY_NOTE" && (
          <View style={{ marginTop: 20 }}>
            <Text
              style={{ fontSize: 12, fontWeight: "bold", marginBottom: 10 }}
            >
              DELIVERY ITEMS CHECKLIST
            </Text>
            <View style={s.tableHeader}>
              <Text style={s.colSn}>SN</Text>
              <Text style={s.colDesc}>Description</Text>
              <Text style={s.colQty}>Qty Shipped</Text>
            </View>

            {("items" in data ? data.items : []).map((item: any, i: number) => {
              // Quick Photocopy delivery: show pages ("13 pgs"), not sheets.
              // Description uses the shared QP display name (customName-aware).
              const isQPDN = isQuickPhotocopyItem(item);
              const qpDN = isQPDN ? getQuickPhotocopyTotals(item) : null;
              return (
                <View key={i} style={s.row}>
                  <Text style={s.colSn}>{i + 1}</Text>
                  <Text style={s.colDesc}>
                    {isQPDN && qpDN
                      ? getQuickPhotocopyLineDisplay(item, currency).name
                      : item.desc}
                  </Text>
                  <Text style={s.colQty}>
                    {isQPDN && qpDN
                      ? formatQuickPhotocopyQty(qpDN.totalPages)
                      : item.qty}
                  </Text>
                </View>
              );
            })}

            {/* Receiver's Remarks Box */}
            <View style={s.remarksBox}>
              <Text style={s.remarksTitle}>Receiver's Remarks</Text>
              <Text style={{ fontSize: 9, color: monoText(mode, "#666") }}>
                {String(
                  dataAny.notes ||
                    pod?.remarks ||
                    pod?.notes ||
                    "Please note any discrepancies or comments regarding the delivery here...",
                )}
              </Text>
            </View>
          </View>
        )}

        {/* Case: ACCOUNT_STATEMENT */}
        {type === "ACCOUNT_STATEMENT" && "transactions" in data && (
          <View style={{ marginTop: 16 }}>
            {/* Statement Title */}
            <View style={{ alignItems: "center", marginBottom: 16 }}>
              <Text
                style={{
                  fontSize: 16,
                  fontWeight: "bold",
                  color: monoText(mode, "#0f172a"),
                  letterSpacing: 1,
                  textTransform: "uppercase",
                }}
              >
                Customer Statement
              </Text>
              {data.statementNumber && (
                <Text
                  style={{
                    fontSize: 9,
                    color: monoText(mode, "#64748b"),
                    marginTop: 2,
                  }}
                >
                  Statement No. {data.statementNumber}
                </Text>
              )}
            </View>

            {/* Company & Customer Info Grid */}
            <View style={{ flexDirection: "row", marginBottom: 16, gap: 12 }}>
              <View
                style={{
                  flex: 1,
                  padding: 10,
                  backgroundColor: monoFill(mode, "#f8fafc"),
                  borderRadius: 6,
                  borderLeftWidth: 3,
                  borderLeftColor: monoLine(mode, "#1f8577"),
                }}
              >
                <Text
                  style={{
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#64748b"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                    marginBottom: 4,
                  }}
                >
                  Statement To
                </Text>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: "bold",
                    color: monoText(mode, "#0f172a"),
                  }}
                >
                  {data.customerName}
                </Text>
                {data.address && (
                  <Text
                    style={{
                      fontSize: 9,
                      color: monoText(mode, "#475569"),
                      marginTop: 2,
                    }}
                  >
                    {data.address}
                  </Text>
                )}
                {data.phone && (
                  <Text
                    style={{
                      fontSize: 9,
                      color: monoText(mode, "#475569"),
                      marginTop: 1,
                    }}
                  >
                    Tel: {data.phone}
                  </Text>
                )}
              </View>
              <View
                style={{
                  flex: 1,
                  padding: 10,
                  backgroundColor: monoFill(mode, "#f8fafc"),
                  borderRadius: 6,
                  borderLeftWidth: 3,
                  borderLeftColor: monoLine(mode, "#64748b"),
                }}
              >
                <Text
                  style={{
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#64748b"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                    marginBottom: 4,
                  }}
                >
                  Statement Details
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginBottom: 3,
                  }}
                >
                  <Text
                    style={{ fontSize: 9, color: monoText(mode, "#64748b") }}
                  >
                    Statement Date:
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "600",
                      color: monoText(mode, "#0f172a"),
                    }}
                  >
                    {data.date}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginBottom: 3,
                  }}
                >
                  <Text
                    style={{ fontSize: 9, color: monoText(mode, "#64748b") }}
                  >
                    Period:
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "600",
                      color: monoText(mode, "#0f172a"),
                    }}
                  >
                    {data.startDate} to {data.endDate}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginBottom: 3,
                  }}
                >
                  <Text
                    style={{ fontSize: 9, color: monoText(mode, "#64748b") }}
                  >
                    Opening Balance:
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#0f172a"),
                    }}
                  >
                    {currency}
                    {formatAmount(data.openingBalance)}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <Text
                    style={{ fontSize: 9, color: monoText(mode, "#64748b") }}
                  >
                    Currency:
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "600",
                      color: monoText(mode, "#0f172a"),
                    }}
                  >
                    {currency}
                  </Text>
                </View>
              </View>
            </View>

            {/* Ledger Table */}
            <View
              style={{
                borderWidth: 1,
                borderColor: monoLine(mode, "#e2e8f0"),
                borderRadius: 6,
                overflow: "hidden",
              }}
            >
              {/* Header */}
              <View
                style={{
                  flexDirection: "row",
                  backgroundColor: monoFill(mode, "#0f172a"),
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                }}
              >
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Date
                </Text>
                <Text
                  style={{
                    flex: 2.5,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Particulars
                </Text>
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Voucher No.
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Ref No.
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Type
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                    textAlign: "right",
                  }}
                >
                  Debit
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                    textAlign: "right",
                  }}
                >
                  Credit
                </Text>
                <Text
                  style={{
                    flex: 1.3,
                    fontSize: 8,
                    fontWeight: "bold",
                    color: monoText(mode, "#fff"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                    textAlign: "right",
                  }}
                >
                  Balance
                </Text>
              </View>

              {/* Opening Balance Row */}
              <View
                style={{
                  flexDirection: "row",
                  paddingVertical: 7,
                  paddingHorizontal: 10,
                  backgroundColor: monoFill(mode, "#f1f5f9"),
                  borderBottomWidth: 1,
                  borderBottomColor: monoLine(mode, "#e2e8f0"),
                }}
              >
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 9,
                    fontWeight: "600",
                    color: monoText(mode, "#475569"),
                  }}
                >
                  {data.startDate}
                </Text>
                <Text
                  style={{
                    flex: 2.5,
                    fontSize: 9,
                    fontWeight: "bold",
                    color: monoText(mode, "#1e293b"),
                  }}
                >
                  Opening Balance
                </Text>
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 9,
                    color: monoText(mode, "#94a3b8"),
                  }}
                >
                  —
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 9,
                    color: monoText(mode, "#94a3b8"),
                  }}
                >
                  —
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 9,
                    color: monoText(mode, "#94a3b8"),
                  }}
                >
                  —
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: 9,
                    color: monoText(mode, "#94a3b8"),
                    textAlign: "right",
                  }}
                >
                  —
                </Text>
                <Text
                  style={{
                    flex: 1.1,
                    fontSize: 9,
                    color: monoText(mode, "#94a3b8"),
                    textAlign: "right",
                  }}
                >
                  —
                </Text>
                <Text
                  style={{
                    flex: 1.3,
                    fontSize: 9,
                    fontWeight: "bold",
                    color: monoText(mode, "#1e293b"),
                    textAlign: "right",
                  }}
                >
                  {currency}
                  {formatAmount(data.openingBalance)}
                </Text>
              </View>

              {/* Transaction Rows */}
              {data.transactions.map((txn: any, i: number) => {
                const txnDesc = String(txn.description || txn.memo || txn.reference || "—");
                const txnBal = txn.balance ?? txn.runningBalance ?? 0;
                const txnType = String(txn.type || txn.transactionType || (txn.debit > 0 ? "Debit" : txn.credit > 0 ? "Credit" : "—"));
                const txnRef = String(txn.reference || txn.refNo || "—");
                return (
                <View
                  key={i}
                  style={{
                    flexDirection: "row",
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    borderBottomWidth: i < data.transactions.length - 1 ? 1 : 0,
                    borderBottomColor: monoLine(mode, "#f1f5f9"),
                    backgroundColor: monoFill(
                      mode,
                      i % 2 === 0 ? "#fff" : "#fafafa",
                    ),
                  }}
                >
                  <Text
                    style={{
                      flex: 1.2,
                      fontSize: 9,
                      color: monoText(mode, "#334155"),
                    }}
                  >
                    {txn.date}
                  </Text>
                  <Text
                    style={{
                      flex: 2.5,
                      fontSize: 9,
                      color: monoText(mode, "#1e293b"),
                    }}
                  >
                    {txnDesc}
                  </Text>
                  <Text
                    style={{
                      flex: 1.2,
                      fontSize: 8,
                      fontFamily: "Courier",
                      color: monoText(mode, "#334155"),
                    }}
                  >
                    {txnRef}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 8,
                      fontFamily: "Courier",
                      color: monoText(mode, "#475569"),
                    }}
                  >
                    {txnRef}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 8,
                      color: monoText(mode, "#64748b"),
                    }}
                  >
                    {txnType}
                  </Text>
                  <Text
                    style={{
                      flex: 1.1,
                      fontSize: 9,
                      color: monoText(mode, "#dc2626"),
                      textAlign: "right",
                      fontWeight: "600",
                    }}
                  >
                    {txn.debit > 0 ? currency + formatAmount(txn.debit) : "—"}
                  </Text>
                  <Text
                    style={{
                      flex: 1.1,
                      fontSize: 9,
                      color: monoText(mode, "#16a34a"),
                      textAlign: "right",
                      fontWeight: "600",
                    }}
                  >
                    {txn.credit > 0 ? currency + formatAmount(txn.credit) : "—"}
                  </Text>
                  <Text
                    style={{
                      flex: 1.3,
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#0f172a"),
                      textAlign: "right",
                    }}
                  >
                    {currency}
                    {formatAmount(Number(txnBal))}
                  </Text>
                </View>
                );
              })}

              {/* Totals Row */}
              <View
                style={{
                  flexDirection: "row",
                  paddingVertical: 10,
                  paddingHorizontal: 10,
                  backgroundColor: monoFill(mode, "#0f172a"),
                  borderTopWidth: 2,
                  borderTopColor: monoLine(mode, "#334155"),
                }}
              >
                <View
                  style={{
                    flex: 5.7,
                    flexDirection: "row",
                    justifyContent: "space-between",
                    paddingRight: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#fff"),
                      textTransform: "uppercase",
                      letterSpacing: 0.5,
                    }}
                  >
                    Totals
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#f87171"),
                    }}
                  >
                    DR: {currency}
                    {formatAmount(
                      Number(
                        dataAny.totalDebit ?? dataAny.totalInvoiced ?? 0,
                      ),
                    )}
                  </Text>
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#4ade80"),
                    }}
                  >
                    CR: {currency}
                    {formatAmount(
                      Number(
                        dataAny.totalCredit ?? dataAny.totalReceived ?? 0,
                      ),
                    )}
                  </Text>
                </View>
                <View style={{ flex: 1.3, alignItems: "flex-end" }}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "black",
                      color: monoText(
                        mode,
                        Number(dataAny.closingBalance ?? dataAny.finalBalance ?? 0) >
                          0
                          ? "#f87171"
                          : "#4ade80",
                      ),
                    }}
                  >
                    {currency}
                    {formatAmount(
                      Number(dataAny.closingBalance ?? dataAny.finalBalance ?? 0),
                    )}
                  </Text>
                </View>
              </View>

              {/* Closing Balance Row */}
              <View
                style={{
                  flexDirection: "row",
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  backgroundColor: monoFill(mode, "#fef08a"),
                  borderTopWidth: 2,
                  borderTopColor: monoLine(mode, "#ca8a04"),
                }}
              >
                <Text
                  style={{
                    flex: 7.7,
                    fontSize: 10,
                    fontWeight: "black",
                    color: monoText(mode, "#1e293b"),
                    textTransform: "uppercase",
                    letterSpacing: 0.5,
                  }}
                >
                  Closing Balance
                </Text>
                <Text
                  style={{
                    flex: 1.3,
                    fontSize: 11,
                    fontWeight: "black",
                    color: monoText(mode, "#1e293b"),
                    textAlign: "right",
                  }}
                >
                  {currency}
                  {formatAmount(
                    Number(dataAny.closingBalance ?? dataAny.finalBalance ?? 0),
                  )}
                </Text>
              </View>
            </View>

            {/* Footer Note */}
            <View style={{ marginTop: 12, alignItems: "center" }}>
              <Text style={{ fontSize: 8, color: monoText(mode, "#94a3b8") }}>
                Generated by Prime PRINTING — {companyName}
              </Text>
            </View>
          </View>
        )}

        {/* Case: FISCAL_REPORT - Professional Financial Report Layout */}
        {type === "FISCAL_REPORT" && "sections" in data && (
          <View>
            {/* Report Title (right-aligned to differentiate from page header) */}
            <View
              style={{
                marginBottom: 14,
                paddingBottom: 10,
                borderBottomWidth: 1,
                borderBottomColor: monoLine(mode, "#e2e8f0"),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "flex-end",
                }}
              >
                <View>
                  <Text
                    style={{
                      fontSize: 7,
                      color: monoText(mode, "#64748b"),
                      textTransform: "uppercase",
                      letterSpacing: 2,
                      fontWeight: "bold",
                    }}
                  >
                    Report Period
                  </Text>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "bold",
                      color: monoText(mode, "#0f172a"),
                      marginTop: 2,
                    }}
                  >
                    {data.period}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text
                    style={{ fontSize: 7, color: monoText(mode, "#64748b") }}
                  >
                    Currency: {currency}
                  </Text>
                </View>
              </View>
            </View>

            {/* Report Sections - Professional Table Layout */}
            {data.sections.map((section, idx) => (
              <View key={idx} style={{ marginBottom: 16 }}>
                {/* Section Header */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    backgroundColor: monoFill(mode, "#0f172a"),
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 9,
                      fontWeight: "bold",
                      color: monoText(mode, "#ffffff"),
                      textTransform: "uppercase",
                      letterSpacing: 1.2,
                      flex: 1,
                    }}
                  >
                    {section.title}
                  </Text>
                </View>

                {/* Column Header Row */}
                <View
                  style={{
                    flexDirection: "row",
                    paddingVertical: 5,
                    paddingHorizontal: 10,
                    backgroundColor: monoFill(mode, "#e2e8f0"),
                    borderBottomWidth: 1,
                    borderBottomColor: monoLine(mode, "#cbd5e1"),
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 7,
                      fontWeight: "bold",
                      color: monoText(mode, "#475569"),
                      textTransform: "uppercase",
                      letterSpacing: 0.5,
                    }}
                  >
                    Account / Description
                  </Text>
                  {data.sections.some((s) =>
                    s.rows.some((r) => r.prevAmount !== undefined),
                  ) && (
                    <Text
                      style={{
                        width: 70,
                        fontSize: 7,
                        fontWeight: "bold",
                        color: monoText(mode, "#475569"),
                        textTransform: "uppercase",
                        letterSpacing: 0.5,
                        textAlign: "right",
                      }}
                    >
                      Prior Period
                    </Text>
                  )}
                  <Text
                    style={{
                      width: 80,
                      fontSize: 7,
                      fontWeight: "bold",
                      color: monoText(mode, "#475569"),
                      textTransform: "uppercase",
                      letterSpacing: 0.5,
                      textAlign: "right",
                    }}
                  >
                    Amount ({currency})
                  </Text>
                </View>

                {/* Section Rows */}
                {section.rows.map((row, rowIdx) => (
                  <View
                    key={rowIdx}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      paddingVertical: row.isTotal ? 6 : 4,
                      paddingHorizontal: 10,
                      backgroundColor: monoFill(
                        mode,
                        row.isTotal
                          ? "#f1f5f9"
                          : rowIdx % 2 === 0
                            ? "#ffffff"
                            : "#fafbfc",
                      ),
                      borderBottomWidth: row.isTotal ? 2 : 1,
                      borderColor: monoLine(
                        mode,
                        row.isTotal ? "#0f172a" : "#f1f5f9",
                      ),
                      borderTopWidth: row.isTotal ? 2 : 0,
                      marginTop: row.isTotal ? 3 : 0,
                    }}
                    wrap={false}
                  >
                    <View style={{ flex: 1, marginLeft: row.indent ? 14 : 0 }}>
                      <Text
                        style={{
                          fontSize: row.isTotal ? 9 : 8.5,
                          fontWeight: row.isTotal ? "bold" : "normal",
                          color: monoText(
                            mode,
                            row.isTotal ? "#0f172a" : "#334155",
                          ),
                        }}
                      >
                        {row.label}
                      </Text>
                      {!!row.subText && (
                        <Text
                          style={{
                            fontSize: 7,
                            color: monoText(mode, "#94a3b8"),
                            marginTop: 1,
                          }}
                        >
                          {row.subText}
                        </Text>
                      )}
                    </View>
                    {data.sections.some((s) =>
                      s.rows.some((r) => r.prevAmount !== undefined),
                    ) && (
                      <Text
                        style={{
                          width: 70,
                          fontSize: row.isTotal ? 9 : 8,
                          color: monoText(
                            mode,
                            row.isTotal ? "#475569" : "#94a3b8",
                          ),
                          textAlign: "right",
                        }}
                      >
                        {row.prevAmount !== undefined
                          ? `${formatAmount(row.prevAmount)}`
                          : "—"}
                      </Text>
                    )}
                    <Text
                      style={{
                        width: 80,
                        fontSize: row.isTotal ? 9 : 8.5,
                        fontWeight: row.isTotal ? "bold" : "normal",
                        color: monoText(
                          mode,
                          row.isTotal ? "#0f172a" : "#1e293b",
                        ),
                        textAlign: "right",
                      }}
                    >
                      {row.amount < 0
                        ? `(${formatAmount(Math.abs(row.amount))})`
                        : `${formatAmount(row.amount)}`}
                    </Text>
                  </View>
                ))}
              </View>
            ))}

            {/* Net Performance / Key Metric Banner */}
            {!!data.netPerformance && (
              <View
                style={{
                  marginTop: 20,
                  padding: 12,
                  backgroundColor: monoFill(mode, "#0f172a"),
                  borderTopWidth: 3,
                  borderTopColor: monoLine(mode, "#2563eb"),
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <View>
                    <Text
                      style={{
                        color: monoText(mode, "#94a3b8"),
                        fontSize: 7,
                        textTransform: "uppercase",
                        letterSpacing: 1.5,
                        fontWeight: "bold",
                      }}
                    >
                      Key Performance Indicator
                    </Text>
                    <Text
                      style={{
                        color: monoText(mode, "#ffffff"),
                        fontSize: 11,
                        fontWeight: "bold",
                        marginTop: 3,
                      }}
                    >
                      {data.netPerformance.label}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    {data.netPerformance.prevAmount !== undefined && (
                      <Text
                        style={{
                          color: monoText(mode, "#94a3b8"),
                          fontSize: 8,
                          marginBottom: 3,
                        }}
                      >
                        Prior: {formatAmount(data.netPerformance.prevAmount)}
                      </Text>
                    )}
                    <Text
                      style={{
                        color: monoText(
                          mode,
                          data.netPerformance.amount >= 0
                            ? "#4ade80"
                            : "#f87171",
                        ),
                        fontSize: 14,
                        fontWeight: "bold",
                        textAlign: "right",
                      }}
                    >
                      {data.netPerformance.amount < 0
                        ? `(${formatAmount(Math.abs(data.netPerformance.amount))})`
                        : `${formatAmount(data.netPerformance.amount)}`}
                    </Text>
                  </View>
                </View>
              </View>
            )}

            {/* Report Footer */}
            <View
              style={{
                marginTop: 20,
                paddingTop: 8,
                borderTopWidth: 1,
                borderTopColor: monoLine(mode, "#e2e8f0"),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <View>
                  <Text
                    style={{ fontSize: 7, color: monoText(mode, "#94a3b8") }}
                  >
                    Generated:{" "}
                    {new Date().toLocaleString("en-US", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Text>
                  <Text
                    style={{
                      fontSize: 7,
                      color: monoText(mode, "#94a3b8"),
                      marginTop: 1,
                    }}
                  >
                    Prime PRINTING — Financial Reporting Module
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text
                    style={{ fontSize: 7, color: monoText(mode, "#94a3b8") }}
                  >
                    {data.reportName}
                  </Text>
                  <Text
                    style={{
                      fontSize: 7,
                      color: monoText(mode, "#94a3b8"),
                      marginTop: 1,
                      fontStyle: "italic",
                    }}
                  >
                    All amounts in {currency}
                  </Text>
                </View>
              </View>
            </View>
          </View>
        )}

        {/* Case: EXAMINATION_INVOICE */}
        {type === "EXAMINATION_INVOICE" && (
          <View style={{ marginTop: 20 }}>
            <View style={s.tableHeader}>
              <Text style={{ width: 44, textAlign: "center" }}>SN</Text>
              <Text style={{ flex: 3 }}>Description</Text>
              <Text style={{ flex: 1, textAlign: "right" }}>Qty</Text>
              <Text style={{ flex: 1, textAlign: "right" }}>Price</Text>
              <Text style={{ flex: 1.5, textAlign: "right" }}>Amount</Text>
            </View>

            {(
              ("items" in data ? dataAny.items : []) as Array<
                Record<string, unknown>
              >
            ).map((item: Record<string, unknown>, i: number) => (
              <View key={i} style={s.row}>
                <Text style={{ width: 44, textAlign: "center", fontSize: 12 }}>
                  {i + 1}
                </Text>
                <View style={{ flex: 3 }}>
                  <Text style={{ fontWeight: "normal", fontSize: 12 }}>
                    {String(item.desc)}
                  </Text>
                </View>
                <Text style={{ flex: 1, textAlign: "right", fontSize: 12 }}>
                  {Number(item.qty)}
                </Text>
                <Text style={{ flex: 1, textAlign: "right", fontSize: 12 }}>
                  {formatAmount(Number(item.price))}
                </Text>
                <Text style={{ flex: 1.5, textAlign: "right", fontSize: 12 }}>
                  {formatAmount(Number(item.total))}
                </Text>
              </View>
            ))}

            <View style={s.summaryContainer}>
              {"status" in data && !!data.status && (
                <View style={s.summaryLeft}>
                  {/* INVOICE STATUS TITLE REMOVED */}
                  <View
                    style={[
                      s.statusBox,
                      {
                        borderLeftColor: monoLine(
                          mode,
                          getStatusTone(data.status, mode).border,
                        ),
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 16,
                        fontWeight: "bold",
                        color: monoText(
                          mode,
                          getStatusTone(data.status, mode).text,
                        ),
                      }}
                    >
                      {data.status.toUpperCase()}
                    </Text>
                  </View>
                </View>
              )}

              <View style={s.summaryRight}>
                <View style={s.summaryBox}>
                  {(() => {
                    const examSubtotal = Number(
                      dataAny.preRoundingTotalAmount || dataAny.subtotal || 0,
                    );
                    const examTotal = Number(
                      "totalAmount" in data ? dataAny.totalAmount : 0,
                    );
                    const examDiscount = toFiniteMoney(dataAny.discount, 0);
                    const examOtherCharges = toFiniteMoney(
                      dataAny.otherCharges,
                      0,
                    );
                    const examTax = toFiniteMoney(
                      dataAny.taxAmount ?? dataAny.tax,
                      0,
                    );
                    const examDiscountLabel = formatDiscountLabel(
                      dataAny.discountType,
                      dataAny.discountValue,
                    );
                    return (
                      <>
                        {hasSubtotalAdjustments(
                          examSubtotal,
                          examTotal,
                          examDiscount,
                          examTax,
                          Number(dataAny.roundingDifference || 0),
                          examOtherCharges,
                        ) && (
                          <View style={s.summaryRow}>
                            <Text style={{ fontWeight: "bold" }}>Subtotal</Text>
                            <Text>
                              {currency} {formatAmount(examSubtotal)}
                            </Text>
                          </View>
                        )}

                        {examDiscount > 0 && (
                          <View style={s.summaryRow}>
                            <Text>{examDiscountLabel}</Text>
                            <Text>
                              -{currency} {formatAmount(examDiscount)}
                            </Text>
                          </View>
                        )}

                        {examOtherCharges > 0 && (
                          <View style={s.summaryRow}>
                            <Text>Other Charges</Text>
                            <Text>
                              {currency} {formatAmount(examOtherCharges)}
                            </Text>
                          </View>
                        )}

                        {examTax > 0 && (
                          <View style={s.summaryRow}>
                            <Text>Tax</Text>
                            <Text>
                              {currency} {formatAmount(examTax)}
                            </Text>
                          </View>
                        )}

                        {dataAny.roundingDifference ? (
                          <View style={s.summaryRow}>
                            <Text style={{ fontWeight: "bold" }}>
                              Rounding
                              {String(
                                dataAny.roundingMethod
                                  ? ` (${String(dataAny.roundingMethod)})`
                                  : "",
                              )}
                            </Text>
                            <Text>
                              {currency}{" "}
                              {formatAmount(Number(dataAny.roundingDifference))}
                            </Text>
                          </View>
                        ) : null}

                        <View
                          style={[
                            s.summaryRow,
                            {
                              borderTopWidth: 1,
                              borderTopColor: monoLine(mode, "#e2e8f0"),
                              paddingTop: 4,
                              marginTop: 4,
                            },
                          ]}
                        >
                          <Text style={{ fontWeight: "bold" }}>Grand Total</Text>
                          <Text>
                            {currency} {formatAmount(examTotal)}
                          </Text>
                        </View>
                      </>
                    );
                  })()}
                  <View style={s.summaryRow}>
                    <Text style={{ fontWeight: "bold" }}>Amount Paid</Text>
                    <Text>
                      {currency}{" "}
                      {formatAmount(
                        Number("amountPaid" in data ? dataAny.amountPaid : 0),
                      )}
                    </Text>
                  </View>
                  <View style={s.totalRow}>
                    <Text>Balance Due</Text>
                    <Text>
                      {currency}{" "}
                      {formatAmount(
                        Number(
                          "totalAmount" in data ? dataAny.totalAmount : 0,
                        ) -
                          Number("amountPaid" in data ? dataAny.amountPaid : 0),
                      )}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            <View wrap={false} style={{ marginTop: 12, alignItems: "center" }}>
              <Text
                style={{
                  fontSize: scaledFont(12),
                  color: monoText(mode, "#334155"),
                }}
              >
                Thank you for choosing{" "}
                <Text style={{ fontWeight: "bold" }}>{companyName}</Text>
              </Text>
            </View>

            {Boolean(showPaymentTerms) && !!paymentTermsLabel && (
              <View
                wrap={false}
                style={{
                  marginTop: 14,
                  padding: 10,
                  backgroundColor: monoFill(mode, "#f8fafc"),
                  borderRadius: 6,
                  borderLeftWidth: 3,
                  borderLeftColor: monoLine(mode, templateSettings.accentColor),
                }}
              >
                <Text
                  style={{
                    fontSize: scaledFont(9),
                    fontWeight: "bold",
                    color: monoText(mode, "#475569"),
                    textTransform: "uppercase",
                  }}
                >
                  Payment Terms
                </Text>
                <Text
                  style={{
                    fontSize: scaledFont(10),
                    color: monoText(mode, "#334155"),
                    marginTop: 4,
                    lineHeight: 1.45,
                  }}
                >
                  {paymentTermsLabel}
                  {showDueDate && dataAny?.dueDate
                    ? ` | Due by ${formatDateOnly(String(dataAny.dueDate))}`
                    : ""}
                </Text>
              </View>
            )}
          </View>
        )}

        {/* DYNAMIC FOOTER (Signatures for Delivery/Work Orders) */}
        {!isFinancial &&
          type !== "DELIVERY_NOTE" &&
          type !== "EXAMINATION_INVOICE" && (
            <View style={s.signatureBlock}>
              <View>
                <View style={s.sigLine} />
                <Text>Issued By (Prime)</Text>
              </View>
              <View>
                <View style={s.sigLine} />
                <Text>Received By (Client)</Text>
              </View>
            </View>
          )}

        {/* Delivery Signature Block */}
        {type === "DELIVERY_NOTE" && (
          <View
            style={[
              s.signatureBlock,
              { marginTop: 40, alignItems: "flex-start" },
            ]}
          >
            <View style={{ flex: 1, alignItems: "flex-start" }}>
              <Text
                style={{ fontSize: 10, fontWeight: "bold", marginBottom: 5 }}
              >
                Logistics Details
              </Text>
              <Text style={{ fontSize: 9, marginBottom: 3 }}>
                Driver Name:{" "}
                {"driverName" in data
                  ? data.driverName
                  : "____________________"}
              </Text>
              <Text style={{ fontSize: 9, marginBottom: 3 }}>
                Vehicle No:{" "}
                {"vehicleNo" in data ? data.vehicleNo : "____________________"}
              </Text>
              {(() => {
                const locStamp = (conversionDetails?.locationStamp ||
                  pod?.locationStamp) as Record<string, unknown> | undefined;
                const lat = Number(locStamp?.lat);
                const lng = Number(locStamp?.lng);
                if (lat || lng) {
                  return (
                    <Text
                      style={{
                        fontSize: 7,
                        color: monoText(mode, "#666"),
                        marginTop: 5,
                      }}
                    >
                      GPS: {lat.toFixed(4)}, {lng.toFixed(4)}
                    </Text>
                  );
                }
                return null;
              })()}
            </View>
            <View style={{ flex: 1, alignItems: "flex-end" }}>
              <View
                style={{
                  position: "relative",
                  width: 180,
                  height: 45,
                  marginBottom: 5,
                }}
              >
                <View
                  style={{
                    position: "absolute",
                    bottom: 0,
                    left: 0,
                    right: 0,
                    borderTopWidth: 1,
                    borderColor: "#000",
                  }}
                />
                {(() => {
                  const raw = String(
                    dataAny.signatureDataUrl ||
                      (pod as any)?.signatureDataUrl ||
                      "",
                  );
                  const validated = normalizeSignatureDataUrl(raw);
                  const mime = (
                    validated?.match(/^data:([^;]+);base64,/i)?.[1] || ""
                  ).toLowerCase();
                  const renderable =
                    validated &&
                    (mime === "image/png" ||
                      mime === "image/jpeg" ||
                      mime === "image/jpg")
                      ? validated
                      : null;
                  return renderable ? (
                    <Image
                      src={renderable}
                      style={{
                        position: "absolute",
                        bottom: 0,
                        // Center the 100-wide signature over the 180-wide
                        // signature line: (180 - 100) / 2 = 40.
                        left: 40,
                        width: 100,
                        height: 40,
                        objectFit: "contain",
                      }}
                    />
                  ) : null;
                })()}
              </View>
              <Text style={{ fontSize: 9 }}>
                Received By:{" "}
                {String(
                  dataAny.receivedBy ||
                    pod?.receivedBy ||
                    conversionDetails?.acceptedBy ||
                    "____________________",
                )}
              </Text>
              <Text style={{ fontSize: 7, color: monoText(mode, "#666") }}>
                Stamp & Signature
              </Text>
            </View>
          </View>
        )}

        {/* Standard Receipt Signature */}

        {/* DYNAMIC CENTERED FOOTER (Movable). Skipped for paginated
            documents: the flowing security footer already carries its own
            top border, so this rule would strike through content. */}
        {!paginated && (
          <View style={s.footerContainer} wrap={false}>
            <View style={s.footerLine} />
          </View>
        )}

        {/* STATIC LEGAL FOOTER (Fixed at the bottom of every page — except
            paginated documents, which flow it once after the final content
            so the QR security block appears only on the final page). */}
        {paginated ? (
          <View wrap={false} style={{ marginTop: 10 }}>
            <VerificationLabel fontScale={fontScale} />
            <SecurityFooter
              colorMode={mode}
              data={dataAny}
              companyName={companyName}
              legalFooterLine1={legalFooterLine1}
              legalFooterLine2={legalFooterLine2}
              fontScale={fontScale}
              flowing
            />
          </View>
        ) : (
          <SecurityFooter
            colorMode={mode}
            data={dataAny}
            companyName={companyName}
            legalFooterLine1={legalFooterLine1}
            legalFooterLine2={legalFooterLine2}
            fontScale={fontScale}
          />
        )}
      </Page>
    </Document>
  );
};
