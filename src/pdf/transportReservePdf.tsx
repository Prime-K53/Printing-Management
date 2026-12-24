import React from 'react';
import { Document, Page, StyleSheet, Text, View, pdf } from '@react-pdf/renderer';
import { downloadBlob } from '../services/http';
import { formatCurrency } from '../utils/currency';
import type { TransportReserveReportType } from '../services/transportReserveApi';
import { getStoredCompanyConfig, resolvePrimeTemplateSettings } from './templateSettings';
import { VerificationFooterBox } from './VerificationFooter';

const styles = StyleSheet.create({
  page: {
    padding: 28,
    fontSize: 8.5,
    fontFamily: 'Helvetica',
    color: '#0f172a',
    backgroundColor: '#ffffff',
  },
  header: {
    marginBottom: 14,
    paddingBottom: 10,
    borderBottomWidth: 1.5,
    borderBottomColor: '#0f172a',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  companyName: {
    fontSize: 13,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
  },
  reportTitle: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: '#1e3a8a',
    marginTop: 2,
  },
  metaRight: {
    textAlign: 'right',
    fontSize: 8,
    color: '#475569',
  },
  summaryGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  summaryCard: {
    flex: 1,
    padding: 7,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 4,
    backgroundColor: '#f8fafc',
  },
  summaryLabel: {
    fontSize: 7,
    textTransform: 'uppercase',
    color: '#64748b',
    marginBottom: 2,
  },
  summaryValue: {
    fontSize: 10,
    fontFamily: 'Helvetica-Bold',
    color: '#0f172a',
  },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: '#0f172a',
    color: '#ffffff',
    paddingVertical: 5,
    paddingHorizontal: 6,
    fontFamily: 'Helvetica-Bold',
    fontSize: 7.5,
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    paddingVertical: 4.5,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  tableRowAlt: {
    backgroundColor: '#f8fafc',
  },
  cell: {
    paddingRight: 4,
  },
  numCell: {
    textAlign: 'right',
    paddingRight: 4,
  },
  footer: {
    position: 'absolute',
    bottom: 18,
    left: 28,
    right: 28,
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 7,
    color: '#64748b',
    borderTopWidth: 0.5,
    borderTopColor: '#cbd5e1',
    paddingTop: 4,
  },
});

const REPORT_TITLES: Record<TransportReserveReportType, string> = {
  'fund-statement': 'Transport Reserve Fund Statement',
  'monthly-summary': 'Monthly Contributions & Expenses Summary',
  'expense-details': 'Transport Expense Details Report',
  'sales-contributions': 'Sales Invoice Contributions Report',
};

interface PdfExportOptions {
  reportType: TransportReserveReportType;
  companyName: string;
  currency: string;
  startDate?: string;
  endDate?: string;
  reportData: any;
  documentNumber?: string;
  documentHash?: string | null;
  sealedAt?: string | null;
  securityQrCodeDataUrl?: string;
  verificationUrl?: string;
}

export const TransportReserveReportDoc: React.FC<PdfExportOptions> = ({
  reportType,
  companyName,
  currency,
  startDate,
  endDate,
  reportData,
  documentNumber,
  documentHash,
  sealedAt,
  securityQrCodeDataUrl,
  verificationUrl,
}) => {
  const rows: any[] = Array.isArray(reportData?.rows) ? reportData.rows : [];
  const generated = new Date().toISOString().slice(0, 10);
  const periodLabel = `${startDate || 'Beginning'} to ${endDate || 'Latest'}`;
  const fmt = (n: number) => formatCurrency(Number(n || 0), currency);
  const hasServerQr = Boolean(String(verificationUrl || '').trim() || String(securityQrCodeDataUrl || '').trim());

  const summaryItems: Array<{ label: string; value: string }> = [];
  if (reportType === 'fund-statement' && reportData?.overallSummary) {
    const s = reportData.overallSummary;
    summaryItems.push(
      { label: 'Net Sales Contributions', value: fmt(s.netContributions) },
      { label: 'Manual Additions / Adj.', value: fmt(s.netManualAdjustments) },
      { label: 'Approved Transport Spend', value: fmt(s.totalApprovedExpenses) },
      {
        label: s.isShortfall ? 'Fund Shortfall' : 'Available Balance',
        value: s.isShortfall ? `-${fmt(s.shortfallAmount)}` : fmt(s.availableBalance),
      }
    );
  } else if (reportType === 'monthly-summary' && reportData?.totals) {
    const t = reportData.totals;
    summaryItems.push(
      { label: 'Total Contributions', value: fmt(t.netContributions) },
      { label: 'Manual Additions / Adj.', value: fmt(t.manualAdditions + t.manualAdjustments) },
      { label: 'Approved Expenses', value: fmt(t.approvedExpenses) },
      { label: 'Net Fund Change', value: fmt(t.netChange) }
    );
  } else if (reportType === 'expense-details' && reportData?.totals) {
    const t = reportData.totals;
    summaryItems.push(
      { label: 'Approved Expenses', value: fmt(t.approvedAmount) },
      { label: 'Pending Approval', value: fmt(t.pendingAmount) },
      { label: 'Rejected Expenses', value: fmt(t.rejectedAmount) },
      { label: 'Records Shown', value: String(rows.length) }
    );
  } else if (reportType === 'sales-contributions' && reportData?.totals) {
    const t = reportData.totals;
    summaryItems.push(
      { label: 'Gross Contributions', value: fmt(t.totalContributions) },
      { label: 'Reversals / Credits', value: fmt(t.totalReversals) },
      { label: 'Net Contributions', value: fmt(t.netContributions) },
      { label: 'Transactions', value: String(rows.length) }
    );
  }

  const ts = resolvePrimeTemplateSettings(getStoredCompanyConfig());
  const fontScale = ts.bodyFontSize / 12;
  const boldFont =
    ts.fontFamily === 'Courier'
      ? 'Courier-Bold'
      : ts.fontFamily === 'Times-Roman'
        ? 'Times-Bold'
        : ts.fontFamily === 'Comic Sans MS'
          ? 'Comic Sans MS'
          : 'Helvetica-Bold';

  return (
    <Document>
      <Page size="A4" orientation="landscape" style={[styles.page, { fontFamily: ts.fontFamily, fontSize: 8.5 * fontScale }]}>
        <View style={styles.header}>
          <View>
            <Text style={[styles.companyName, { fontFamily: boldFont, fontSize: 13 * fontScale }]}>{companyName || 'Prime PRINTING'}</Text>
            <Text style={[styles.reportTitle, { fontFamily: boldFont, fontSize: 11 * fontScale }]}>{REPORT_TITLES[reportType]}</Text>
            <Text style={{ fontSize: 7, color: '#991b1b', fontFamily: boldFont, marginTop: 2 }}>
              INTERNAL DOCUMENT — NOT FOR EXTERNAL DISTRIBUTION
            </Text>
          </View>
          <View style={styles.metaRight}>
            <Text>Period: {periodLabel}</Text>
            <Text>Currency: {currency}</Text>
            <Text>Generated: {generated}</Text>
          </View>
        </View>

        {summaryItems.length > 0 && (
          <View style={styles.summaryGrid}>
            {summaryItems.map((item, idx) => (
              <View key={idx} style={styles.summaryCard}>
                <Text style={styles.summaryLabel}>{item.label}</Text>
                <Text style={styles.summaryValue}>{item.value}</Text>
              </View>
            ))}
          </View>
        )}

        {reportType === 'fund-statement' && (
          <>
            <View style={styles.tableHeader}>
              <Text style={[styles.cell, { width: '11%' }]}>Ref</Text>
              <Text style={[styles.cell, { width: '9%' }]}>Date</Text>
              <Text style={[styles.cell, { width: '14%' }]}>Type</Text>
              <Text style={[styles.cell, { width: '27%' }]}>Description</Text>
              <Text style={[styles.cell, { width: '11%' }]}>Source Ref</Text>
              <Text style={[styles.numCell, { width: '9%' }]}>Credit</Text>
              <Text style={[styles.numCell, { width: '9%' }]}>Debit</Text>
              <Text style={[styles.numCell, { width: '10%' }]}>Balance</Text>
            </View>
            {rows.map((r, i) => (
              <View key={r.id ?? i} style={[styles.tableRow, i % 2 === 1 ? styles.tableRowAlt : {}]}>
                <Text style={[styles.cell, { width: '11%' }]}>{r.txnReference}</Text>
                <Text style={[styles.cell, { width: '9%' }]}>{r.txnDate}</Text>
                <Text style={[styles.cell, { width: '14%' }]}>{String(r.txnType).replace(/_/g, ' ')}</Text>
                <Text style={[styles.cell, { width: '27%' }]}>{r.description}</Text>
                <Text style={[styles.cell, { width: '11%' }]}>{r.sourceReference || '-'}</Text>
                <Text style={[styles.numCell, { width: '9%' }]}>
                  {r.direction === 'credit' ? fmt(r.amount) : '-'}
                </Text>
                <Text style={[styles.numCell, { width: '9%' }]}>
                  {r.direction === 'debit' ? fmt(r.amount) : '-'}
                </Text>
                <Text style={[styles.numCell, { width: '10%' }]}>{fmt(r.runningBalance)}</Text>
              </View>
            ))}
          </>
        )}

        {reportType === 'monthly-summary' && (
          <>
            <View style={styles.tableHeader}>
              <Text style={[styles.cell, { width: '12%' }]}>Month</Text>
              <Text style={[styles.numCell, { width: '9%' }]}>Invoices</Text>
              <Text style={[styles.numCell, { width: '9%' }]}>Expenses #</Text>
              <Text style={[styles.numCell, { width: '14%' }]}>Contributions</Text>
              <Text style={[styles.numCell, { width: '14%' }]}>Reversals</Text>
              <Text style={[styles.numCell, { width: '14%' }]}>Manual Add/Adj</Text>
              <Text style={[styles.numCell, { width: '14%' }]}>Approved Spend</Text>
              <Text style={[styles.numCell, { width: '14%' }]}>Net Change</Text>
            </View>
            {rows.map((r, i) => (
              <View key={r.month ?? i} style={[styles.tableRow, i % 2 === 1 ? styles.tableRowAlt : {}]}>
                <Text style={[styles.cell, { width: '12%' }]}>{r.month}</Text>
                <Text style={[styles.numCell, { width: '9%' }]}>{r.invoiceCount}</Text>
                <Text style={[styles.numCell, { width: '9%' }]}>{r.expenseCount}</Text>
                <Text style={[styles.numCell, { width: '14%' }]}>{fmt(r.contributions)}</Text>
                <Text style={[styles.numCell, { width: '14%' }]}>{fmt(r.reversals)}</Text>
                <Text style={[styles.numCell, { width: '14%' }]}>
                  {fmt((r.manualAdditions || 0) + (r.manualAdjustments || 0))}
                </Text>
                <Text style={[styles.numCell, { width: '14%' }]}>{fmt(r.approvedExpenses)}</Text>
                <Text style={[styles.numCell, { width: '14%' }]}>{fmt(r.netChange)}</Text>
              </View>
            ))}
          </>
        )}

        {reportType === 'expense-details' && (
          <>
            <View style={styles.tableHeader}>
              <Text style={[styles.cell, { width: '11%' }]}>Expense #</Text>
              <Text style={[styles.cell, { width: '10%' }]}>Date</Text>
              <Text style={[styles.cell, { width: '16%' }]}>Category</Text>
              <Text style={[styles.cell, { width: '24%' }]}>Description</Text>
              <Text style={[styles.cell, { width: '15%' }]}>Supplier / Transporter</Text>
              <Text style={[styles.cell, { width: '12%' }]}>Status</Text>
              <Text style={[styles.numCell, { width: '12%' }]}>Amount</Text>
            </View>
            {rows.map((r, i) => (
              <View key={r.id ?? i} style={[styles.tableRow, i % 2 === 1 ? styles.tableRowAlt : {}]}>
                <Text style={[styles.cell, { width: '11%' }]}>{r.expenseNumber}</Text>
                <Text style={[styles.cell, { width: '10%' }]}>{r.expenseDate}</Text>
                <Text style={[styles.cell, { width: '16%' }]}>{r.categoryName}</Text>
                <Text style={[styles.cell, { width: '24%' }]}>{r.description}</Text>
                <Text style={[styles.cell, { width: '15%' }]}>
                  {r.transporterName || r.vendorName || '-'}
                </Text>
                <Text style={[styles.cell, { width: '12%' }]}>
                  {String(r.status).toUpperCase()}
                  {r.approvedWithShortfall ? ' (SHORTFALL)' : ''}
                </Text>
                <Text style={[styles.numCell, { width: '12%' }]}>{fmt(r.amount)}</Text>
              </View>
            ))}
          </>
        )}

        {reportType === 'sales-contributions' && (
          <>
            <View style={styles.tableHeader}>
              <Text style={[styles.cell, { width: '11%' }]}>Ref</Text>
              <Text style={[styles.cell, { width: '10%' }]}>Date</Text>
              <Text style={[styles.cell, { width: '14%' }]}>Type</Text>
              <Text style={[styles.cell, { width: '12%' }]}>Invoice #</Text>
              <Text style={[styles.cell, { width: '20%' }]}>Customer</Text>
              <Text style={[styles.numCell, { width: '13%' }]}>Subtotal Excl. Tax</Text>
              <Text style={[styles.numCell, { width: '8%' }]}>Rate %</Text>
              <Text style={[styles.numCell, { width: '12%' }]}>Contribution</Text>
            </View>
            {rows.map((r, i) => (
              <View key={r.id ?? i} style={[styles.tableRow, i % 2 === 1 ? styles.tableRowAlt : {}]}>
                <Text style={[styles.cell, { width: '11%' }]}>{r.txnReference}</Text>
                <Text style={[styles.cell, { width: '10%' }]}>{r.txnDate}</Text>
                <Text style={[styles.cell, { width: '14%' }]}>{String(r.txnType).replace(/_/g, ' ')}</Text>
                <Text style={[styles.cell, { width: '12%' }]}>{r.invoiceNumber || r.sourceReference || '-'}</Text>
                <Text style={[styles.cell, { width: '20%' }]}>{r.customerName || '-'}</Text>
                <Text style={[styles.numCell, { width: '13%' }]}>
                  {r.invoiceSubtotalExclTax != null ? fmt(r.invoiceSubtotalExclTax) : '-'}
                </Text>
                <Text style={[styles.numCell, { width: '8%' }]}>
                  {r.ratePercent != null ? `${r.ratePercent}%` : '-'}
                </Text>
                <Text style={[styles.numCell, { width: '12%' }]}>{fmt(r.signedAmount)}</Text>
              </View>
            ))}
          </>
        )}

        <View style={{ marginTop: 12 }} wrap={false}>
          <VerificationFooterBox
            companyName={companyName || 'Prime PRINTING'}
            documentNumber={documentNumber || `TR-${reportType.toUpperCase()}-${generated}`}
            documentHash={documentHash ?? null}
            sealedAt={sealedAt ?? null}
            qrDataUrl={securityQrCodeDataUrl}
            verificationUrl={verificationUrl}
            unverifiableDraft={!hasServerQr}
            variant="compact"
            fontScale={fontScale}
          />
        </View>

        <View style={styles.footer} fixed>
          <Text>Internal Document — Prime PRINTING Transport Reserve &amp; Allocation Module</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
};

export async function exportTransportReserveReportPdf(options: PdfExportOptions): Promise<void> {
  const blob = await pdf(<TransportReserveReportDoc {...options} />).toBlob();
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(blob, `transport-reserve-${options.reportType}-${stamp}.pdf`);
}
