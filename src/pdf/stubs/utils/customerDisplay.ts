export const resolveCustomerDisplay = (input: unknown): string => {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    return String(
      obj.businessName ||
      obj.companyName ||
      obj.name ||
      obj.legacyCustomerName ||
      obj.customerName ||
      ''
    ).trim();
  }
  return '';
};

export const formatCustomerName = (name: string) => String(name ?? '').trim();

export const getCustomerDisplayName = (
  input?: string | { businessName?: string; companyName?: string; legacyCustomerName?: string; name?: string } | null
): string => resolveCustomerDisplay(input);
