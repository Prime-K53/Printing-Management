const stripCustomerCodePrefix = (value?: string | null): string => {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length > 1 && /^CUST-\d+$/i.test(lines[0])) {
    return lines.slice(1).join(' ');
  }
  return raw;
};

export const resolveCustomerNameForDocument = (
  docOrName: any,
  customersOrSchoolName?: string | any[]
): string => {
  if (typeof docOrName === 'string' || docOrName == null) {
    const candidate = stripCustomerCodePrefix(docOrName);
    const schoolFallback = typeof customersOrSchoolName === 'string'
      ? stripCustomerCodePrefix(customersOrSchoolName)
      : '';
    if (candidate && !/^CUST-\d+$/i.test(candidate)) {
      return candidate;
    }
    return schoolFallback || candidate;
  }
  if (typeof docOrName !== 'object') return '';
  const direct = stripCustomerCodePrefix(
    docOrName.customerName ||
    docOrName.clientName ||
    docOrName.counterparty?.name ||
    docOrName.billTo?.name ||
    ''
  );
  if (direct && !/^CUST-\d+$/i.test(direct)) return direct;

  const custId = docOrName.customerId || docOrName.schoolCustomerId || docOrName.counterparty?.id;
  if (custId != null && Array.isArray(customersOrSchoolName)) {
    const match = customersOrSchoolName.find(c => String(c?.id) === String(custId));
    if (match) {
      return String(match.companyName || match.name || '').trim();
    }
  }
  return direct || (typeof docOrName.schoolName === 'string' ? stripCustomerCodePrefix(docOrName.schoolName) : '');
};

export const resolveSchoolNameForDocument = (
  docOrSchoolName: any,
  customers: any[] = []
): string => {
  if (typeof docOrSchoolName === 'string' || docOrSchoolName == null) {
    return stripCustomerCodePrefix(docOrSchoolName);
  }
  if (typeof docOrSchoolName !== 'object') return '';
  const explicit = stripCustomerCodePrefix(
    docOrSchoolName.parentSchoolName ||
    docOrSchoolName.counterparty?.parentSchoolName ||
    docOrSchoolName.schoolName ||
    ''
  );
  if (explicit) return explicit;
  return resolveCustomerNameForDocument(docOrSchoolName, customers);
};