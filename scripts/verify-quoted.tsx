import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { pdf } from '@react-pdf/renderer';
import { PrimeDocument } from '../src/pdf/PrimeDocument';
import type { CompanyConfig } from '../src/pdf/stubs/types';

const toBuffer = async (el: React.ReactElement): Promise<Buffer> => {
  const result: any = await pdf(el as any).toBuffer();
  if (Buffer.isBuffer(result)) return result;
  if (result instanceof Uint8Array) return Buffer.from(result);
  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    result.on('data', (c: any) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    result.on('end', () => resolve(Buffer.concat(chunks)));
    result.on('error', reject);
  });
};

const baseConfig: CompanyConfig = {
  companyName: 'Copperbelt Academic Press Ltd',
  address: 'Plot 412, Independence Avenue',
  cityStateZip: 'Kitwe, Zambia',
  phone: '+260 212 555 010',
  email: 'billing@copperbeltpress.example',
  currencySymbol: 'MWK',
  baseCurrency: 'MWK',
};

const data: any = {
  type: 'QUOTATION',
  number: 'QT-001',
  date: '2026-11-22',
  dueDate: '2026-12-22',
  status: 'sent',
  clientName: 'Mathematics Department',
  customerName: 'Mathematics Department',
  address: 'Private Bag 4, Kafue',
  phone: '+260 977 111 222',
  currency: 'MWK',
  items: [{ desc: 'Term 3 Question Papers', qty: 100, price: 12345.6789, total: 1234567.89 }],
  subtotal: 1234567.89,
  taxRate: 0,
  taxAmount: 0,
  totalAmount: 1234567.89,
  amountPaid: 0,
  balanceDue: 1234567.89,
};

const outDir = process.env.TEMP || '.';
for (const engine of ['Classic', 'Clean', 'Professional', 'Modern'] as const) {
  const cfg: CompanyConfig = {
    ...baseConfig,
    invoiceTemplates: { engine, showCompanyLogo: true },
  };
  const buf = await toBuffer(
    React.createElement(PrimeDocument, { type: 'QUOTATION', data, configOverride: cfg })
  );
  const file = path.join(outDir, `quoted-${engine}.pdf`);
  fs.writeFileSync(file, buf);
  console.log(file, buf.length);
}
