import React from 'react';
import { Document, Page, Text, View, Image } from '@react-pdf/renderer';
import { StatementDoc } from './schemas.ts';
import { docStyles, docStylesMono } from './styles.ts';
import type { PrimeColorMode } from './pdfPrintMode.ts';
import { monoText, monoFill, monoLine, monoInk } from './pdfPrintMode.ts';
import { CompanyConfig } from './stubs/types.ts';
import { resolvePdfLogoSource, resolvePdfQrCodeSource } from './companyAssetUtils';
import {
  getStoredCompanyConfig,
  resolvePrimeTemplateSettings,
} from './templateSettings.ts';
import { PortalCopyWatermark } from './PortalCopyWatermark.tsx';
import {
  PaginationFurniture,
  VerificationLabel,
  paginationIdentity,
} from './documentPagination.tsx';
import {
  resolveIssuerIdentity,
  buildConfiguredFooterContactLine,
  resolveDocumentCurrency,
  resolveRecipientIdentity,
} from './documentIdentity.ts';
import { VerificationFooterBox } from './VerificationFooter.tsx';
import { stripTransportReserveFields } from '../shared/transportReserveSanitizer.ts';

// Format amount helper
const formatAmount = (amount: number) => {
  return (amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

// DD/MM/YYYY, mirroring the statement screen's safeFormatDate. Snapshot
// dates are ISO (yyyy-MM-dd); anything else passes through untouched.
const formatStatementDate = (value: unknown): string => {
  const s = String(value ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return s || '—';
};

const pickFirstText = (...values: Array<unknown>) => {
  for (const value of values) {
    const normalized = String(value ?? '').trim();
    if (normalized) return normalized;
  }
  return '';
};

export const StatementSummaryTemplate: React.FC<{ data: StatementDoc; configOverride?: CompanyConfig | null; channel?: 'erp' | 'portal'; colorMode?: PrimeColorMode }> = ({ data: rawData, configOverride = null, channel = 'erp', colorMode = 'brand' }) => {
  const data = stripTransportReserveFields(rawData);
  const mode: PrimeColorMode = colorMode ?? 'brand';
  const s = mode === 'mono' ? docStylesMono : docStyles;
  const dataAny = data as unknown as Record<string, any>;
  const config = configOverride || getStoredCompanyConfig();
  const currency = resolveDocumentCurrency(dataAny, config);
  const templateSettings = resolvePrimeTemplateSettings(config);
  const pageStyle = {
    fontFamily: templateSettings.fontFamily,
    fontSize: templateSettings.bodyFontSize,
  };
  const issuer = resolveIssuerIdentity(config, dataAny);
  const companyName = issuer.companyName || 'Prime PRINTING';
  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const fontScale = templateSettings.bodyFontSize / 12;
  const isUnverifiableDraft =
    String(dataAny?.qrSecurityStatus || '').trim() === 'UNVERIFIABLE_OFFLINE_DRAFT' ||
    !String(dataAny?.verificationToken || '').trim();
  const recipient = resolveRecipientIdentity(dataAny);

  const totalDebit = Number(dataAny.totalDebit ?? dataAny.totalInvoiced ?? 0);
  const totalCredit = Number(dataAny.totalCredit ?? dataAny.totalReceived ?? 0);
  const closingBalance = Number(dataAny.closingBalance ?? dataAny.finalBalance ?? 0);
  const statementNumber = pickFirstText(dataAny.statementNumber, dataAny.number);
  const transactions = Array.isArray(data.transactions) ? data.transactions : [];
  const computedLogoWidth = Math.min(200, Math.round(templateSettings.logoWidth * 1.12));

  const statementType = String(dataAny.statementType || dataAny.statementScope || '').toLowerCase();
  const isConsolidated = statementType === 'consolidated';
  const accountBreakdowns: any[] = isConsolidated && Array.isArray(dataAny.accounts) ? dataAny.accounts : [];
  const scopeSubtitle = isConsolidated
    ? 'Consolidated Institution Statement — All Billing Accounts'
    : dataAny.statementScope === 'head_office' || dataAny.branchLabel === 'Head Office'
      ? 'Head Office Billing Account'
      : '';

  const isCancelled =
    String(data.status || dataAny.transactionStatus || '').toLowerCase() === 'cancelled' ||
    String(data.status || dataAny.transactionStatus || '').toLowerCase() === 'canceled' ||
    String(data.status || dataAny.transactionStatus || '').toLowerCase() === 'voided' ||
    dataAny.isCancelled === true ||
    dataAny.cancelled === true;

  const colStyles = isConsolidated
    ? {
        date: { width: '10.5%', paddingRight: 4 },
        account: { width: '15.5%', paddingRight: 5 },
        ref: { width: '13.5%', paddingRight: 5 },
        desc: { width: '25.5%', paddingRight: 6 },
        debit: { width: '11%', textAlign: 'right' as const, paddingLeft: 3 },
        credit: { width: '11%', textAlign: 'right' as const, paddingLeft: 3 },
        balance: { width: '13%', textAlign: 'right' as const, paddingLeft: 3 },
      }
    : {
        date: { width: '12%', paddingRight: 4 },
        account: { width: '0%', paddingRight: 0 },
        ref: { width: '15.5%', paddingRight: 6 },
        desc: { width: '29.5%', paddingRight: 8 },
        debit: { width: '13.5%', textAlign: 'right' as const, paddingLeft: 4 },
        credit: { width: '13.5%', textAlign: 'right' as const, paddingLeft: 4 },
        balance: { width: '16%', textAlign: 'right' as const, paddingLeft: 4 },
      };

  return (
    <Document
      title={`Statement - ${data.customerName}`}
      author={companyName}
      subject="Account Statement Summary"
      creator="Prime PRINTING"
    >
      <Page
        size="A4"
        style={[
          s.page,
          pageStyle,
          {
            paddingTop: 36,
            paddingHorizontal: 38,
            paddingBottom: 56,
          },
        ]}
      >
        {channel === 'portal' && <PortalCopyWatermark colorMode={mode} />}
        {/* Global pagination framing (shared capability; presentation only). */}
        <PaginationFurniture
          colorMode={mode}
          identity={paginationIdentity('ACCOUNT_STATEMENT', dataAny, data.customerName || '')}
          companyName={companyName}
          showPageNumber={false}
        />
        {isCancelled && (
          <View style={s.watermarkContainer} fixed>
            <Text style={s.watermarkText}>CANCELLED</Text>
          </View>
        )}
        {/* Conversion History for Statement (if applicable) */}
        {templateSettings.showConversionHistory !== false && 'isConverted' in data && !!dataAny.isConverted && !!dataAny.conversionDetails && (
          <View style={[s.conversionBox, { position: 'absolute', top: 36, right: 38, zIndex: 10 }]}>
            <Text style={s.conversionTitle}>Conversion History</Text>
            <Text>Converted from {dataAny.conversionDetails.sourceType} {dataAny.conversionDetails.sourceNumber}</Text>
            <Text>on {dataAny.conversionDetails.date}</Text>
          </View>
        )}

        {/* Header Section — issuer identity pinned left, statement identity aligned right */}
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            paddingBottom: 14,
            marginBottom: 16,
            borderBottomWidth: 1.5,
            borderBottomColor: monoLine(mode, '#e2e8f0'),
          }}
        >
          <View style={[s.companySide, { flex: 1, paddingRight: 18, alignItems: 'flex-start', paddingLeft: 0, marginLeft: 0 }]}>
            {logo ? (
              <Image
                src={logo}
                style={{
                  marginBottom: 6,
                  marginLeft: 0,
                  paddingLeft: 0,
                  width: computedLogoWidth,
                  maxHeight: 62,
                  objectFit: 'contain',
                  alignSelf: 'flex-start',
                }}
              />
            ) : (
              <Text
                style={{
                  fontSize: Math.max(18, templateSettings.companyNameFontSize),
                  fontWeight: 'bold',
                  color: monoText(mode, '#0f172a'),
                  marginBottom: 4,
                }}
              >
                {companyName}
              </Text>
            )}
            {!!issuer.legalName && (
              <Text style={{ fontSize: 9, color: monoText(mode, '#475569'), lineHeight: 1.3 }}>
                {issuer.legalName}
              </Text>
            )}
            {!!issuer.taxId && (
              <Text style={{ fontSize: 8.5, color: monoText(mode, '#64748b'), marginTop: 2 }}>
                Tax ID / TPIN: {issuer.taxId}
              </Text>
            )}
          </View>

          <View style={{ width: 255, alignItems: 'flex-end' }}>
            <Text
              style={{
                fontSize: isConsolidated ? 20 : 25,
                fontWeight: 'bold',
                color: monoText(mode, '#0f172a'),
                lineHeight: 1.15,
                marginBottom: 4,
                textAlign: 'right',
              }}
            >
              {isConsolidated ? 'Consolidated Statement' : 'Account Statement'}
            </Text>
            {Boolean(scopeSubtitle) && (
              <Text style={{ fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#2563eb'), marginBottom: 4, textAlign: 'right' }}>
                {scopeSubtitle}
              </Text>
            )}
            {Boolean(statementNumber) && (
              <Text style={{ fontSize: 9.5, color: monoText(mode, '#64748b'), marginBottom: 2.5, textAlign: 'right' }}>
                Statement No.:{' '}
                <Text style={{ fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>
                  {statementNumber}
                </Text>
              </Text>
            )}
            <Text style={{ fontSize: 9.5, color: monoText(mode, '#64748b'), marginBottom: 2, textAlign: 'right' }}>
              Period:{' '}
              <Text style={{ fontWeight: 'bold', color: monoText(mode, '#334155') }}>
                {formatStatementDate(data.startDate)} — {formatStatementDate(data.endDate)}
              </Text>
            </Text>
            {Boolean(data.date) && (
              <Text style={{ fontSize: 8.5, color: monoText(mode, '#64748b'), textAlign: 'right' }}>
                Issued: {formatStatementDate(data.date)}
              </Text>
            )}
          </View>
        </View>

        {/* Customer "Statement For" & Account Summary Row */}
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 20,
            marginBottom: 18,
          }}
        >
          <View
            style={{
              flex: 1,
              paddingLeft: 10,
              borderLeftWidth: 3,
              borderLeftColor: monoLine(mode, '#2563eb'),
              paddingVertical: 2,
            }}
          >
            <Text
              style={{
                fontSize: 8.5,
                fontWeight: 'bold',
                color: monoText(mode, '#64748b'),
                textTransform: 'uppercase',
                letterSpacing: 0.8,
                marginBottom: 4,
              }}
            >
              {isConsolidated ? 'Institution Statement For' : 'Statement For'}
            </Text>
            {isConsolidated ? (
              <View>
                <Text style={{ fontSize: 13.5, fontWeight: 'bold', color: monoText(mode, '#0f172a'), lineHeight: 1.25 }}>
                  {data.customerName || recipient.name}
                </Text>
                {!!recipient.accountCode && (
                  <Text style={{ fontSize: 9, color: monoText(mode, '#64748b'), marginTop: 1.5 }}>
                    Institution Code: {recipient.accountCode}
                  </Text>
                )}
                {!!recipient.address && (
                  <Text style={{ fontSize: 9.5, color: monoText(mode, '#475569'), marginTop: 2.5, lineHeight: 1.35 }}>
                    {recipient.address}
                  </Text>
                )}
                <Text style={{ fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#2563eb'), marginTop: 4 }}>
                  Combined Reporting View ({accountBreakdowns.length || 'All'} Billing Accounts)
                </Text>
              </View>
            ) : recipient.hasBranchOrDepartment ? (
              <View>
                <Text style={{ fontSize: 13, fontWeight: 'bold', color: monoText(mode, '#0f172a'), lineHeight: 1.25 }}>
                  {recipient.billToName}
                </Text>
                {!!recipient.billToAddress && (
                  <Text style={{ fontSize: 9.5, color: monoText(mode, '#475569'), marginTop: 2, lineHeight: 1.35 }}>
                    {recipient.billToAddress}
                  </Text>
                )}
                <View style={{ marginTop: 6, paddingTop: 5, borderTopWidth: 0.5, borderTopColor: monoLine(mode, '#cbd5e1') }}>
                  <Text
                    style={{
                      fontSize: 7.5,
                      fontWeight: 'bold',
                      color: monoText(mode, '#64748b'),
                      textTransform: 'uppercase',
                      letterSpacing: 0.8,
                      marginBottom: 2,
                    }}
                  >
                    Department / Branch
                  </Text>
                  <Text style={{ fontSize: 11, fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>
                    {recipient.branchDepartmentName}
                  </Text>
                  {!!recipient.branchAccountCode && (
                    <Text style={{ fontSize: 9, color: monoText(mode, '#475569'), marginTop: 1.5 }}>
                      Branch Account: {recipient.branchAccountCode}
                    </Text>
                  )}
                </View>
              </View>
            ) : (
              <>
                <Text style={{ fontSize: 13.5, fontWeight: 'bold', color: monoText(mode, '#0f172a'), lineHeight: 1.25 }}>
                  {data.customerName || recipient.name}
                </Text>
                {!!recipient.parentSchoolLabel && (
                  <Text style={{ fontSize: 9.5, color: monoText(mode, '#334155'), marginTop: 2 }}>
                    {recipient.parentSchoolLabel}
                  </Text>
                )}
                {!!recipient.departmentLabel &&
                  recipient.departmentLabel.toLowerCase() !== String(data.customerName || '').trim().toLowerCase() && (
                    <Text style={{ fontSize: 9.5, color: monoText(mode, '#475569'), marginTop: 1.5 }}>
                      Account: {recipient.departmentLabel}
                    </Text>
                  )}
                {!!recipient.accountCode && (
                  <Text style={{ fontSize: 9, color: monoText(mode, '#64748b'), marginTop: 1.5 }}>
                    Account Code: {recipient.accountCode}
                  </Text>
                )}
                {!!recipient.address && (
                  <Text style={{ fontSize: 9.5, color: monoText(mode, '#475569'), marginTop: 3, lineHeight: 1.35 }}>
                    {recipient.address}
                  </Text>
                )}
              </>
            )}
            {!!recipient.phone && (
              <Text style={{ fontSize: 9.5, color: monoText(mode, '#475569'), marginTop: 2 }}>
                {recipient.phone}
              </Text>
            )}
            {!!recipient.email && (
              <Text style={{ fontSize: 9, color: monoText(mode, '#64748b'), marginTop: 1.5 }}>
                {recipient.email}
              </Text>
            )}
            {Boolean(dataAny.scopeAmbiguous) && (
              <Text style={{ fontSize: 8, color: monoText(mode, '#64748b'), marginTop: 3 }}>
                Note: earlier entries in this period predate branch tagging.
              </Text>
            )}
          </View>

          {/* Account Financial Summary */}
          <View
            style={{
              width: 245,
              borderTopWidth: 1.5,
              borderTopColor: monoLine(mode, '#0f172a'),
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingVertical: 5,
                paddingHorizontal: 6,
                borderBottomWidth: 0.5,
                borderBottomColor: monoLine(mode, '#e2e8f0'),
              }}
            >
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: monoText(mode, '#475569') }}>
                Opening Balance
              </Text>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: monoText(mode, '#0f172a'), textAlign: 'right' }}>
                {currency} {formatAmount(data.openingBalance)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingVertical: 5,
                paddingHorizontal: 6,
                borderBottomWidth: 0.5,
                borderBottomColor: monoLine(mode, '#e2e8f0'),
              }}
            >
              <Text style={{ fontSize: 10, color: monoText(mode, '#475569') }}>
                Invoiced / Charges
              </Text>
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  color: monoText(mode, totalDebit > 0 ? '#be123c' : '#334155'),
                  textAlign: 'right',
                }}
              >
                {currency} {formatAmount(totalDebit)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingVertical: 5,
                paddingHorizontal: 6,
                borderBottomWidth: 0.5,
                borderBottomColor: monoLine(mode, '#e2e8f0'),
              }}
            >
              <Text style={{ fontSize: 10, color: monoText(mode, '#475569') }}>
                Payments / Credits
              </Text>
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  color: monoText(mode, totalCredit > 0 ? '#047857' : '#334155'),
                  textAlign: 'right',
                }}
              >
                {currency} {formatAmount(totalCredit)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: 2,
                paddingVertical: 7,
                paddingHorizontal: 6,
                backgroundColor: monoFill(mode, '#f8fafc'),
                borderTopWidth: 1.5,
                borderTopColor: monoLine(mode, '#0f172a'),
              }}
            >
              <Text style={{ fontSize: 10.5, fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>
                {isConsolidated ? 'Total Institution Balance' : 'Balance Due'}
              </Text>
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: 'bold',
                  color: monoText(mode, '#2563eb'),
                  textAlign: 'right',
                }}
              >
                {currency} {formatAmount(closingBalance)}
              </Text>
            </View>
          </View>
        </View>

        {/* Consolidated Per-Account Subtotals Table */}
        {isConsolidated && accountBreakdowns.length > 0 && (
          <View style={{ marginBottom: 14 }}>
            <Text
              style={{
                fontSize: 9.5,
                fontWeight: 'bold',
                color: monoText(mode, '#0f172a'),
                textTransform: 'uppercase',
                letterSpacing: 0.8,
                marginBottom: 5,
              }}
            >
              Billing Account Breakdown
            </Text>
            <View
              style={{
                borderWidth: 0.75,
                borderColor: monoLine(mode, '#cbd5e1'),
                borderRadius: 4,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  backgroundColor: monoFill(mode, '#f1f5f9'),
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderBottomWidth: 0.75,
                  borderBottomColor: monoLine(mode, '#cbd5e1'),
                }}
              >
                <Text style={{ width: '32%', fontSize: 8, fontWeight: 'bold', color: monoText(mode, '#334155') }}>
                  Billing Account
                </Text>
                <Text style={{ width: '17%', fontSize: 8, fontWeight: 'bold', color: monoText(mode, '#334155'), textAlign: 'right' }}>
                  Opening
                </Text>
                <Text style={{ width: '17%', fontSize: 8, fontWeight: 'bold', color: monoText(mode, '#334155'), textAlign: 'right' }}>
                  Charges
                </Text>
                <Text style={{ width: '17%', fontSize: 8, fontWeight: 'bold', color: monoText(mode, '#334155'), textAlign: 'right' }}>
                  Payments / Credits
                </Text>
                <Text style={{ width: '17%', fontSize: 8, fontWeight: 'bold', color: monoText(mode, '#0f172a'), textAlign: 'right' }}>
                  Outstanding
                </Text>
              </View>
              {accountBreakdowns.map((acct: any, idx: number) => {
                const acctCredits = Number(acct.totalPaid || 0) + Number(acct.totalCredits || 0);
                return (
                  <View
                    key={acct.accountKey || idx}
                    wrap={false}
                    style={{
                      flexDirection: 'row',
                      paddingHorizontal: 8,
                      paddingVertical: 4.5,
                      borderBottomWidth: 0.5,
                      borderBottomColor: monoLine(mode, '#e2e8f0'),
                    }}
                  >
                    <Text style={{ width: '32%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>
                      {acct.accountLabel}
                      {acct.branchCode ? ` (${acct.branchCode})` : ''}
                    </Text>
                    <Text style={{ width: '17%', fontSize: 8.5, color: monoText(mode, '#334155'), textAlign: 'right' }}>
                      {formatAmount(Number(acct.openingBalance || 0))}
                    </Text>
                    <Text style={{ width: '17%', fontSize: 8.5, color: monoText(mode, '#334155'), textAlign: 'right' }}>
                      {formatAmount(Number(acct.totalInvoiced || 0))}
                    </Text>
                    <Text style={{ width: '17%', fontSize: 8.5, color: monoText(mode, '#047857'), textAlign: 'right' }}>
                      {formatAmount(acctCredits)}
                    </Text>
                    <Text style={{ width: '17%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#0f172a'), textAlign: 'right' }}>
                      {formatAmount(Number(acct.closingBalance || 0))}
                    </Text>
                  </View>
                );
              })}
              <View
                wrap={false}
                style={{
                  flexDirection: 'row',
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  backgroundColor: monoFill(mode, '#f8fafc'),
                }}
              >
                <Text style={{ width: '32%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>
                  Institution Total
                </Text>
                <Text style={{ width: '17%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#0f172a'), textAlign: 'right' }}>
                  {formatAmount(data.openingBalance)}
                </Text>
                <Text style={{ width: '17%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#0f172a'), textAlign: 'right' }}>
                  {formatAmount(totalDebit)}
                </Text>
                <Text style={{ width: '17%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#047857'), textAlign: 'right' }}>
                  {formatAmount(totalCredit)}
                </Text>
                <Text style={{ width: '17%', fontSize: 8.5, fontWeight: 'bold', color: monoText(mode, '#2563eb'), textAlign: 'right' }}>
                  {currency} {formatAmount(closingBalance)}
                </Text>
              </View>
            </View>
          </View>
        )}

        {/* Transactions Section Header */}
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            marginBottom: 8,
          }}
        >
          <Text
            style={{
              fontSize: 11,
              fontWeight: 'bold',
              color: monoText(mode, '#0f172a'),
              textTransform: 'uppercase',
              letterSpacing: 0.8,
            }}
          >
            {isConsolidated ? 'Consolidated Transaction History' : 'Transaction History'}
          </Text>
          <Text style={{ fontSize: 8.5, color: monoText(mode, '#64748b') }}>
            Currency: {currency}
          </Text>
        </View>

        {/* Transactions Table — header repeats across multi-page statements */}
        <View
          style={{
            borderWidth: 0.75,
            borderColor: monoLine(mode, '#cbd5e1'),
            borderRadius: 4,
          }}
        >
          <View
            fixed
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: monoFill(mode, '#0f172a'),
              paddingHorizontal: 10,
              paddingVertical: 8,
            }}
          >
            <Text style={[colStyles.date, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Date
            </Text>
            {isConsolidated && (
              <Text style={[colStyles.account, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
                Account
              </Text>
            )}
            <Text style={[colStyles.ref, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Reference
            </Text>
            <Text style={[colStyles.desc, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Description
            </Text>
            <Text style={[colStyles.debit, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Debit
            </Text>
            <Text style={[colStyles.credit, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Credit
            </Text>
            <Text style={[colStyles.balance, { fontSize: 9, fontWeight: 'bold', color: monoText(mode, '#ffffff') }]}>
              Balance
            </Text>
          </View>

          {transactions.length === 0 ? (
            <View style={{ paddingHorizontal: 10, paddingVertical: 14, alignItems: 'center' }}>
              <Text style={{ fontSize: 9.5, color: monoText(mode, '#64748b') }}>
                No transactions recorded during this statement period.
              </Text>
            </View>
          ) : (
            transactions.map((txn: any, i: number) => {
              const txnItems = Array.isArray(txn.items) ? txn.items : [];
              const txnOriginalDate = String(txn.originalDate ?? '').trim();
              const txnStatus = String(txn.status ?? '').trim();
              const txnRef = pickFirstText(txn.reference, txn.ref, txn.id) || '—';
              const txnDesc = pickFirstText(txn.description, txn.desc, txn.memo) || '—';
              const debitVal = Number(txn.debit || 0);
              const creditVal = Number(txn.credit || 0);
              const txnBal = Number(txn.balance ?? txn.runningBalance ?? 0);
              const rowBg = i % 2 === 1 ? monoFill(mode, '#f8fafc') : '#ffffff';
              const isLastRow = i === transactions.length - 1;

              return (
                <View
                  key={i}
                  wrap={txnItems.length > 8}
                  style={{
                    backgroundColor: rowBg,
                    borderBottomWidth: isLastRow ? 0 : 0.5,
                    borderBottomColor: monoLine(mode, '#e2e8f0'),
                  }}
                >
                  <View
                    wrap={false}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'flex-start',
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      minHeight: 26,
                    }}
                  >
                    <Text style={[colStyles.date, { fontSize: 9.5, lineHeight: 1.35, color: monoText(mode, '#334155') }]}>
                      {formatStatementDate(txn.date)}
                    </Text>
                    {isConsolidated && (
                      <Text style={[colStyles.account, { fontSize: 8.5, lineHeight: 1.35, fontWeight: 'bold', color: monoText(mode, '#1e3a8a') }]}>
                        {pickFirstText(txn.accountLabel, txn.branchName, 'Head Office')}
                      </Text>
                    )}
                    <Text
                      style={[
                        colStyles.ref,
                        { fontSize: 9.5, lineHeight: 1.35, fontWeight: 'bold', color: monoText(mode, '#0f172a') },
                      ]}
                    >
                      {txnRef}
                    </Text>
                    <Text style={[colStyles.desc, { fontSize: 9.5, lineHeight: 1.35, color: monoText(mode, '#334155') }]}>
                      {txnDesc}
                    </Text>
                    <Text
                      style={[
                        colStyles.debit,
                        {
                          fontSize: 9.5,
                          lineHeight: 1.35,
                          color: monoText(mode, debitVal > 0 ? '#be123c' : '#94a3b8'),
                        },
                      ]}
                    >
                      {debitVal > 0 ? formatAmount(debitVal) : '—'}
                    </Text>
                    <Text
                      style={[
                        colStyles.credit,
                        {
                          fontSize: 9.5,
                          lineHeight: 1.35,
                          color: monoText(mode, creditVal > 0 ? '#047857' : '#94a3b8'),
                        },
                      ]}
                    >
                      {creditVal > 0 ? formatAmount(creditVal) : '—'}
                    </Text>
                    <Text
                      style={[
                        colStyles.balance,
                        { fontSize: 9.5, lineHeight: 1.35, fontWeight: 'bold', color: monoText(mode, '#0f172a') },
                      ]}
                    >
                      {formatAmount(txnBal)}
                    </Text>
                  </View>

                  {Boolean(txnOriginalDate) && (
                    <View
                      wrap={false}
                      style={{
                        paddingHorizontal: 10,
                        paddingBottom: txnItems.length > 0 ? 2 : 5,
                        flexDirection: 'row',
                      }}
                    >
                      <Text style={{ flex: 1, fontSize: 8, color: monoText(mode, '#64748b'), fontStyle: 'italic' }}>
                        Original date: {formatStatementDate(txnOriginalDate)}
                      </Text>
                      <Text style={{ flex: 1, fontSize: 8, color: monoText(mode, '#64748b'), fontStyle: 'italic' }}>
                        Status: {txnStatus || '—'}
                      </Text>
                    </View>
                  )}

                  {txnItems.length > 0 && (
                    <View
                      style={{
                        marginHorizontal: 10,
                        marginBottom: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        backgroundColor: monoFill(mode, '#f1f5f9'),
                        borderRadius: 3,
                      }}
                    >
                      <View wrap={false} style={{ flexDirection: 'row', paddingVertical: 2 }}>
                        <Text style={{ flex: 3.5, fontSize: 7.5, fontWeight: 'bold', color: monoText(mode, '#64748b') }}>
                          Item Description
                        </Text>
                        <Text style={{ flex: 1, fontSize: 7.5, fontWeight: 'bold', color: monoText(mode, '#64748b'), textAlign: 'right' }}>
                          Qty
                        </Text>
                        <Text style={{ flex: 1.4, fontSize: 7.5, fontWeight: 'bold', color: monoText(mode, '#64748b'), textAlign: 'right' }}>
                          Price
                        </Text>
                        <Text style={{ flex: 1.4, fontSize: 7.5, fontWeight: 'bold', color: monoText(mode, '#64748b'), textAlign: 'right' }}>
                          Total
                        </Text>
                      </View>
                      {txnItems.map((line: any, li: number) => (
                        <View key={li} wrap={false} style={{ flexDirection: 'row', paddingVertical: 1.5 }}>
                          <Text style={{ flex: 3.5, fontSize: 8, color: monoText(mode, '#334155') }}>
                            {String(line?.description ?? '—')}
                          </Text>
                          <Text style={{ flex: 1, fontSize: 8, color: monoText(mode, '#475569'), textAlign: 'right' }}>
                            {line?.qty ?? '—'}
                          </Text>
                          <Text style={{ flex: 1.4, fontSize: 8, color: monoText(mode, '#475569'), textAlign: 'right' }}>
                            {line?.price != null ? `${currency} ${formatAmount(Number(line.price))}` : '—'}
                          </Text>
                          <Text style={{ flex: 1.4, fontSize: 8, color: monoText(mode, '#334155'), textAlign: 'right' }}>
                            {line?.total != null ? `${currency} ${formatAmount(Number(line.total))}` : '—'}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              );
            })
          )}
        </View>

        {/* Thank-you line & compact trust signature footer */}
        <View wrap={false} style={{ marginTop: 14, width: '100%' }}>
          <Text
            style={{
              fontSize: Number((10 * Math.min(1.15, Math.max(0.85, fontScale))).toFixed(2)),
              color: monoText(mode, '#475569'),
              textAlign: 'center',
              marginBottom: 8,
            }}
          >
            Thank you for choosing <Text style={{ fontWeight: 'bold', color: monoText(mode, '#0f172a') }}>{companyName}</Text>
          </Text>
          <VerificationFooterBox
            variant="compact"
            companyName={companyName}
            companyPhone={issuer.phone}
            companyWebsite={String(config?.website || config?.companyWebsite || dataAny?.companyWebsite || '')}
            documentNumber={statementNumber || undefined}
            documentHash={String(dataAny?.documentHash || '')}
            sealedAt={
              String(
                dataAny?.sealedAt ||
                  dataAny?.createdAtIso ||
                  dataAny?.createdAt ||
                  dataAny?.date ||
                  ''
              ).trim() || undefined
            }
            qrDataUrl={String(dataAny?.securityQrCodeDataUrl || '')}
            qrPayload={String(dataAny?.securityQrPayload || dataAny?.verificationUrl || '')}
            verificationUrl={String(dataAny?.verificationUrl || dataAny?.securityQrPayload || '')}
            fontScale={fontScale}
            colorMode={mode}
            unverifiableDraft={isUnverifiableDraft}
          />
        </View>
      </Page>
    </Document>
  );
};
