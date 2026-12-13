export const generateAccountSummary = (
  data: any,
  config?: { currencySymbol?: string; baseCurrency?: string } | null,
  customers: any[] = [],
): { statement: string } => {
  if (!data || typeof data !== 'object') return { statement: '' };

  const rawCurrency = String(
    data.currency || data.currencyCode || config?.currencySymbol || config?.baseCurrency || 'K'
  ).trim();
  const currency = rawCurrency.toUpperCase() === 'MWK' ? 'K' : rawCurrency;
  const fmt = (n: number) =>
    (Number.isFinite(n) ? n : 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const total = Number(data.totalAmount ?? data.total ?? 0) || 0;
  const paid = Number(data.amountPaid ?? 0) || 0;
  const balance =
    data.balanceDue !== undefined && data.balanceDue !== null
      ? Number(data.balanceDue) || 0
      : Math.max(0, total - paid);

  const clientName = String(
    data.clientName || data.customerName || data.supplierName || ''
  ).trim().toLowerCase();
  const matchedCustomer = Array.isArray(customers)
    ? customers.find(
        c =>
          String(c?.companyName || '').trim().toLowerCase() === clientName ||
          String(c?.name || '').trim().toLowerCase() === clientName
      )
    : undefined;

  const totalOutstanding =
    data.totalCustomerOutstanding !== undefined && data.totalCustomerOutstanding !== null
      ? Number(data.totalCustomerOutstanding)
      : matchedCustomer?.balance !== undefined
        ? Number(matchedCustomer.balance)
        : undefined;
  const walletBalance =
    data.walletBalance !== undefined && data.walletBalance !== null
      ? Number(data.walletBalance)
      : undefined;

  const parts: string[] = [];
  parts.push(`Document Total: ${currency} ${fmt(total)}`);
  if (paid > 0) parts.push(`Paid: ${currency} ${fmt(paid)}`);
  if (balance > 0) parts.push(`Balance Due: ${currency} ${fmt(balance)}`);
  if (totalOutstanding !== undefined && Number.isFinite(totalOutstanding)) {
    parts.push(`Total Account Outstanding: ${currency} ${fmt(totalOutstanding)}`);
  }
  if (walletBalance !== undefined && Number.isFinite(walletBalance) && walletBalance > 0) {
    parts.push(`Retainer / Wallet Credit: ${currency} ${fmt(walletBalance)}`);
  }

  return { statement: parts.join(' · ') };
};