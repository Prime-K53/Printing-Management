import React from 'react';
import { Document, Page, Text, View, StyleSheet, Font, Image } from '@react-pdf/renderer';
import { CompanyConfig } from './stubs/types.ts';
import { resolvePdfLogoSource, resolvePdfQrCodeSource } from './companyAssetUtils';
import { resolvePrimeTemplateSettings, getStoredCompanyConfig } from './templateSettings.ts';
import { getCustomerDisplayName } from './stubs/utils/customerDisplay.ts';
import {
  resolveIssuerIdentity,
  buildConfiguredFooterContactLine,
  resolveDocumentCurrency,
  formatMoneyAmount,
} from './documentIdentity.ts';
import { PaginationFurniture, paginationIdentity } from './documentPagination.tsx';
import { VerificationFooterBox } from './VerificationFooter.tsx';
import { stripTransportReserveFields } from '../shared/transportReserveSanitizer.ts';

Font.registerHyphenationCallback((word) => [word]);

export interface StatementEntry {
  date: string;
  id: string;
  memo: string;
  debit: number;
  credit: number;
  runningBalance: number;
}

export interface StatementData {
  customer: {
    businessName?: string;
    companyName?: string;
    legacyCustomerName?: string;
    departmentName?: string;
    departmentCode?: string;
    parentSchoolName?: string;
    address: string;
    cityStateZip: string;
    phone?: string;
    email?: string;
    taxId?: string;
  };
  statementNumber?: string;
  number?: string;
  openingBalance: number;
  closingBalance: number;
  startDate: string;
  endDate: string;
  currency: string;
  entries: StatementEntry[];
  /** Account scope label. A branch statement must render as the branch. */
  branchLabel?: string;
  branchKey?: string;
  subAccountId?: string;
  scopeAmbiguous?: boolean;
  verificationToken?: string;
  securityQrCodeDataUrl?: string;
  securityQrPayload?: string;
  documentHash?: string;
}

const styles = StyleSheet.create({
  page: {
    paddingTop: 40,
    paddingHorizontal: 40,
    paddingBottom: 70,
    fontFamily: 'Helvetica',
    fontSize: 9,
    color: '#0f172a',
    lineHeight: 1.4,
  },
  headerSection: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 15,
    borderBottomWidth: 2,
    borderBottomColor: '#0f172a',
    paddingBottom: 10,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    textTransform: 'uppercase',
  },
  companyInfo: {
    textAlign: 'right',
    maxWidth: '48%',
    fontSize: 8.5,
    color: '#475569',
  },
  customerSection: {
    marginBottom: 15,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 8.5,
    fontWeight: 'bold',
    marginBottom: 4,
    color: '#64748b',
    letterSpacing: 0.8,
  },
  periodSection: {
    textAlign: 'right',
  },
  summaryGrid: {
    flexDirection: 'row',
    backgroundColor: '#f8fafc',
    padding: 8,
    borderRadius: 4,
    marginBottom: 12,
    justifyContent: 'space-around',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  summaryItem: {
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 8,
    color: '#64748b',
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  summaryValue: {
    fontSize: 11,
    fontWeight: 'bold',
  },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: '#0f172a',
    color: '#ffffff',
    paddingVertical: 5,
    paddingHorizontal: 6,
    fontWeight: 'bold',
    fontSize: 8.5,
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingVertical: 6,
    paddingHorizontal: 6,
  },
  colDate: { width: '13%' },
  colRef: { width: '14%' },
  colDesc: { width: '27%' },
  colDebit: { width: '15%', textAlign: 'right' },
  colCredit: { width: '15%', textAlign: 'right' },
  colBalance: { width: '16%', textAlign: 'right' },
  securityFooter: {
    marginTop: 24,
    borderTopWidth: 1,
    borderTopColor: '#cbd5e1',
    paddingTop: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  footerMeta: {
    flex: 1,
    paddingRight: 12,
    fontSize: 8,
    color: '#64748b',
  },
  qrImage: {
    width: 64,
    height: 64,
  },
  logo: {
    width: 140,
    height: 40,
    marginBottom: 8,
    alignSelf: 'flex-start',
  },
});

export const StatementTemplate: React.FC<{ data: StatementData; configOverride?: CompanyConfig | null }> = ({
  data: rawData,
  configOverride = null,
}) => {
  const data = stripTransportReserveFields(rawData);
  const config = configOverride || getStoredCompanyConfig();
  const templateSettings = resolvePrimeTemplateSettings(config);
  const fontScale = templateSettings.bodyFontSize / 12;
  const issuer = resolveIssuerIdentity(config, data as any);
  const companyName = issuer.companyName || 'Prime PRINTING';
  const currency = resolveDocumentCurrency(data, config);
  const logo = resolvePdfLogoSource(config, templateSettings.showCompanyLogo);
  const qrSource = resolvePdfQrCodeSource(data.securityQrCodeDataUrl);
  const isUnverifiableDraft =
    String((data as any)?.qrSecurityStatus || '').trim() === 'UNVERIFIABLE_OFFLINE_DRAFT' ||
    !String(data.verificationToken || '').trim();

  const customerName = getCustomerDisplayName({
    businessName: data.customer.businessName,
    companyName: data.customer.companyName,
    legacyCustomerName: data.customer.legacyCustomerName,
  });
  const departmentLabel =
    data.customer.departmentName ||
    (data.branchLabel && data.branchLabel !== 'Main' ? data.branchLabel : '');
  const departmentDisplay =
    departmentLabel && data.customer.departmentCode
      ? `${departmentLabel} (${data.customer.departmentCode})`
      : departmentLabel;
  const parentSchoolLabel =
    data.customer.parentSchoolName &&
    data.customer.parentSchoolName.toLowerCase() !== customerName.toLowerCase()
      ? data.customer.parentSchoolName
      : '';

  const identity = paginationIdentity(
    'ACCOUNT_STATEMENT',
    {
      statementNumber: data.statementNumber || data.number || 'STMT',
      number: data.statementNumber || data.number || 'STMT',
    },
    customerName
  );

  return (
    <Document
      title={`Statement - ${customerName}`}
      author={companyName}
      subject="Customer Account Statement"
      creator={companyName}
    >
      <Page size="A4" style={[styles.page, { fontFamily: templateSettings.fontFamily, fontSize: 9 * fontScale }]}>
        <PaginationFurniture identity={identity} companyName={companyName} showPageNumber={false} />

        <View style={styles.headerSection}>
          <View>
            {logo ? <Image src={logo} style={styles.logo} /> : null}
            <Text style={[styles.title, { fontSize: 20 * fontScale }]}>Account Statement</Text>
            <Text style={{ fontSize: 8.5 * fontScale, color: '#475569' }}>
              Ref: {identity.number}
            </Text>
          </View>
          <View style={styles.companyInfo}>
            <Text style={{ fontSize: 10 * fontScale, fontWeight: 'bold', color: '#0f172a' }}>{companyName}</Text>
            {issuer.legalName ? <Text>{issuer.legalName}</Text> : null}
            {issuer.taxId ? <Text>Tax ID / TPIN: {issuer.taxId}</Text> : null}
          </View>
        </View>

        <View style={styles.customerSection}>
          <View style={{ maxWidth: '55%' }}>
            <Text style={[styles.sectionTitle, { fontSize: 8 * fontScale }]}>STATEMENT FOR:</Text>
            <Text style={{ fontSize: 11 * fontScale, fontWeight: 'bold' }}>
              {parentSchoolLabel || customerName}
            </Text>
            {data.customer.address ? <Text>{data.customer.address}</Text> : null}
            {data.customer.cityStateZip ? <Text>{data.customer.cityStateZip}</Text> : null}
            {data.customer.phone ? <Text>Tel: {data.customer.phone}</Text> : null}
          </View>
          <View style={styles.periodSection}>
            <Text style={styles.sectionTitle}>STATEMENT PERIOD:</Text>
            <Text>
              {data.startDate || 'Beginning'} — {data.endDate || 'Present'}
            </Text>
            <Text style={{ marginTop: 4 }}>Currency: {currency}</Text>
            <Text style={{ marginTop: 4 }}>
              {departmentDisplay ? `Department / Branch: ${departmentDisplay}` : 'Account: Main Account'}
            </Text>
            {data.scopeAmbiguous ? (
              <Text style={{ marginTop: 3, fontSize: 7.5, color: '#64748b' }}>
                Note: earlier entries in this period predate branch tagging.
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.summaryGrid}>
          <View style={styles.summaryItem}>
            <Text style={styles.summaryLabel}>Opening Balance</Text>
            <Text style={styles.summaryValue}>
              {currency} {formatMoneyAmount(data.openingBalance)}
            </Text>
          </View>
          <View style={styles.summaryItem}>
            <Text style={styles.summaryLabel}>Closing Balance</Text>
            <Text
              style={[
                styles.summaryValue,
                { color: data.closingBalance > 0 ? '#e11d48' : '#059669' },
              ]}
            >
              {currency} {formatMoneyAmount(data.closingBalance)}
            </Text>
          </View>
        </View>

        <View>
          <View fixed style={styles.tableHeader}>
            <Text style={styles.colDate}>Date</Text>
            <Text style={styles.colRef}>Reference</Text>
            <Text style={styles.colDesc}>Description</Text>
            <Text style={styles.colDebit}>Debit</Text>
            <Text style={styles.colCredit}>Credit</Text>
            <Text style={styles.colBalance}>Balance</Text>
          </View>
          {data.entries.map((entry, index) => (
            <View key={index} style={[styles.tableRow, index % 2 === 1 ? { backgroundColor: '#f8fafc' } : {}]} wrap={false}>
              <Text style={styles.colDate}>{entry.date}</Text>
              <Text style={styles.colRef}>{entry.id}</Text>
              <Text style={styles.colDesc}>{entry.memo}</Text>
              <Text style={styles.colDebit}>
                {entry.debit > 0 ? formatMoneyAmount(entry.debit) : '—'}
              </Text>
              <Text style={styles.colCredit}>
                {entry.credit > 0 ? formatMoneyAmount(entry.credit) : '—'}
              </Text>
              <Text style={styles.colBalance}>{formatMoneyAmount(entry.runningBalance)}</Text>
            </View>
          ))}
        </View>

        <View wrap={false} style={{ marginTop: 12, width: '100%' }}>
          <VerificationFooterBox
            variant="compact"
            companyName={companyName}
            companyPhone={issuer.phone}
            companyWebsite={String(config?.website || config?.companyWebsite || '')}
            documentNumber={identity.number}
            documentHash={data.documentHash}
            sealedAt={
              String(
                (data as any)?.sealedAt ||
                  (data as any)?.createdAtIso ||
                  (data as any)?.createdAt ||
                  (data as any)?.generatedAt ||
                  (data as any)?.endDate ||
                  ''
              ).trim() || undefined
            }
            qrDataUrl={qrSource}
            qrPayload={String(data.securityQrPayload || (data as any)?.verificationUrl || '')}
            verificationUrl={String((data as any)?.verificationUrl || data.securityQrPayload || '')}
            unverifiableDraft={isUnverifiableDraft}
          />
        </View>
      </Page>
    </Document>
  );
};