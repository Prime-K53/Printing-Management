import React from 'react';
import QRCode from 'qrcode';
import { View, Text, Image, Svg, Path, Rect } from '@react-pdf/renderer';
import { monoText, monoFill, monoLine, monoInk } from './pdfPrintMode.ts';
import type { PrimeColorMode } from './pdfPrintMode.ts';
import { formatDocumentFingerprint } from './documentIdentity.ts';
import { resolvePdfQrCodeSource } from './companyAssetUtils';

export interface VerificationFooterBoxProps {
  companyName: string;
  companyPhone?: string;
  companyWebsite?: string;
  documentNumber?: string;
  documentHash?: string | null;
  qrDataUrl?: string;
  qrPayload?: string;
  verificationUrl?: string;
  fontScale?: number;
  colorMode?: PrimeColorMode;
  unverifiableDraft?: boolean;
  variant?: 'default' | 'compact';
}

interface VectorQrGrid {
  viewSize: number;
  pathData: string;
}

function buildVectorQr(payload: string): VectorQrGrid | null {
  const clean = String(payload || '').trim();
  if (!clean) return null;
  try {
    // Use 'M' for short payloads and 'L' for long signed verification URLs so
    // module squares stay thicker and reliably scannable even at ~42pt.
    const level = clean.length > 100 ? 'L' : 'M';
    const qr = QRCode.create(clean, { errorCorrectionLevel: level });
    const count = qr.modules.size;
    const quiet = 2;
    const viewSize = count + quiet * 2;
    let d = '';
    for (let r = 0; r < count; r += 1) {
      let c = 0;
      while (c < count) {
        if (!qr.modules.get(r, c)) {
          c += 1;
          continue;
        }
        const startC = c;
        while (c < count && qr.modules.get(r, c)) {
          c += 1;
        }
        const width = c - startC;
        d += `M${startC + quiet} ${r + quiet}h${width}v1h-${width}z`;
      }
    }
    return { viewSize, pathData: d };
  } catch {
    return null;
  }
}

function extractVerifyHost(rawUrl?: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const withProto = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    const parsed = new URL(withProto);
    const host = parsed.host.replace(/^www\./i, '');
    if (!host || host.length > 32) return '';
    return host;
  } catch {
    return '';
  }
}

function resolveVerifyDisplayUrl(
  verificationUrl?: string,
  qrPayload?: string,
  companyWebsite?: string,
  unverifiableDraft = false,
): string {
  if (unverifiableDraft) return 'Offline preview';
  for (const candidate of [verificationUrl, qrPayload]) {
    const clean = String(candidate || '').trim();
    if (/^https?:\/\//i.test(clean)) {
      const host = extractVerifyHost(clean);
      if (host) return `${host}/verify`;
    }
  }
  const websiteHost = extractVerifyHost(companyWebsite);
  if (websiteHost) return `${websiteHost}/verify`;
  return '/verify';
}

/**
 * Compact horizontal security footer:
 * - Top-left pill ("Digitally verified") + signature notice on one row
 * - Bottom-left metadata columns ("Reference", "Issued by" = company name only,
 *   "Fingerprint") in a small non-wrapping font
 * - Right side: vertical hairline divider, "Scan to verify" + verification path,
 *   and a compact crisp vector QR code so the footer stays slim and scannable.
 */
export const VerificationFooterBox = ({
  companyName,
  companyWebsite,
  documentNumber,
  documentHash,
  qrDataUrl,
  qrPayload,
  verificationUrl,
  fontScale = 1,
  colorMode = 'brand',
  unverifiableDraft = false,
  variant = 'default',
}: VerificationFooterBoxProps) => {
  const mode: PrimeColorMode = colorMode ?? 'brand';
  const accent = unverifiableDraft ? '#b45309' : '#1f7a55';
  const dividerColor = monoLine(mode, '#d9e3dc');
  const issuedBy = String(companyName || '').trim() || 'Prime Printing';
  const referenceDisplay = String(documentNumber || '').trim() || '—';

  const hash = String(documentHash || '').trim();
  const formattedFingerprint = hash ? formatDocumentFingerprint(hash, 'verified') : '';
  const hasRealFingerprint =
    !unverifiableDraft && /^[A-Z2-7]{4}·[A-Z2-7]{4}$/.test(formattedFingerprint);
  const fingerprint = hasRealFingerprint
    ? `${formattedFingerprint.slice(0, 4)} · ${formattedFingerprint.slice(5, 9)}`
    : '—';

  const rawQrText = String(qrPayload || verificationUrl || '').trim();
  const vectorQr = rawQrText ? buildVectorQr(rawQrText) : null;
  const qrSource = resolvePdfQrCodeSource(String(qrDataUrl || '').trim());
  const verifyDisplay = resolveVerifyDisplayUrl(
    verificationUrl,
    qrPayload,
    companyWebsite,
    unverifiableDraft,
  );

  // Keep font sizes comfortably legible while ensuring every label and value stays on one row.
  const fs = Math.min(1.06, Math.max(0.92, fontScale));
  const labelSize = Number((7.5 * fs).toFixed(2));
  const valueSize = Number((8.5 * fs).toFixed(2));
  const pillSize = Number((8.4 * fs).toFixed(2));
  const scanSize = Number((7.6 * fs).toFixed(2));

  const qrBoxSize = variant === 'compact' ? 44 : 46;
  const qrInnerSize = qrBoxSize - 2;

  const metaColumn = (label: string, value: string, flex: number, mono = false) => (
    <View style={{ flex, minWidth: 0 }}>
      <Text
        style={{
          fontSize: labelSize,
          color: monoText(mode, '#6b7c73'),
          lineHeight: 1.2,
          maxLines: 1,
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          fontSize: valueSize,
          fontWeight: 500,
          color: monoText(mode, '#1c2b24'),
          marginTop: 1.5,
          lineHeight: 1.2,
          maxLines: 1,
          textOverflow: 'ellipsis',
          ...(mono ? { fontFamily: 'Courier' } : {}),
        }}
      >
        {value}
      </Text>
    </View>
  );

  return (
    <View
      wrap={false}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTopWidth: 0.5,
        borderTopColor: dividerColor,
        paddingTop: variant === 'compact' ? 5 : 6,
        paddingBottom: 1,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 3.5,
              borderRadius: 999,
              backgroundColor: unverifiableDraft
                ? monoFill(mode, '#fef3c7')
                : monoFill(mode, '#e3f3eb'),
              paddingHorizontal: 6.5,
              paddingVertical: 2,
              flexShrink: 0,
            }}
          >
            <Svg width={9.5} height={9.5} viewBox="0 0 24 24">
              <Path
                d="M12 2.5 L19.5 5.5 V11.2 C19.5 16.2 16.2 20.1 12 21.5 C7.8 20.1 4.5 16.2 4.5 11.2 V5.5 Z"
                stroke={monoInk(mode, accent)}
                strokeWidth={2}
                strokeLinejoin="round"
                fill="none"
              />
              <Path
                d="M8.8 12.1 L11 14.3 L15.4 9.7"
                stroke={monoInk(mode, accent)}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </Svg>
            <Text
              style={{
                fontSize: pillSize,
                fontWeight: 'bold',
                color: monoText(mode, accent),
                lineHeight: 1.15,
                maxLines: 1,
              }}
            >
              {unverifiableDraft ? 'Unverified draft' : 'Digitally verified'}
            </Text>
          </View>
          <Text
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: pillSize,
              color: monoText(mode, '#33463d'),
              lineHeight: 1.15,
              maxLines: 1,
              textOverflow: 'ellipsis',
            }}
          >
            {unverifiableDraft
              ? 'Offline draft — not machine-verifiable'
              : 'Valid without a handwritten signature'}
          </Text>
        </View>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 9,
            marginTop: 4.5,
          }}
        >
          {metaColumn('Reference', referenceDisplay, 0.85)}
          {metaColumn('Issued by', issuedBy, 1.8)}
          {metaColumn('Fingerprint', fingerprint, 0.8, true)}
        </View>
      </View>

      <View
        style={{
          width: 0.5,
          backgroundColor: dividerColor,
          alignSelf: 'stretch',
          marginVertical: 2,
        }}
      />

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          paddingLeft: 10,
          flexShrink: 0,
        }}
      >
        <View style={{ alignItems: 'flex-end', justifyContent: 'center' }}>
          <Text
            style={{
              fontSize: scanSize,
              color: monoText(mode, '#5f6f66'),
              textAlign: 'right',
              lineHeight: 1.25,
              maxLines: 1,
            }}
          >
            Scan to verify
          </Text>
          <Text
            style={{
              fontSize: scanSize,
              color: monoText(mode, '#5f6f66'),
              textAlign: 'right',
              lineHeight: 1.25,
              maxLines: 1,
            }}
          >
            {verifyDisplay}
          </Text>
        </View>

        <View
          style={{
            width: qrBoxSize,
            height: qrBoxSize,
            backgroundColor: '#ffffff',
            padding: 1,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {vectorQr ? (
            <Svg
              width={qrInnerSize}
              height={qrInnerSize}
              viewBox={`0 0 ${vectorQr.viewSize} ${vectorQr.viewSize}`}
            >
              <Rect
                x={0}
                y={0}
                width={vectorQr.viewSize}
                height={vectorQr.viewSize}
                fill="#ffffff"
              />
              <Path d={vectorQr.pathData} fill="#000000" />
            </Svg>
          ) : qrSource ? (
            <Image src={qrSource} style={{ width: qrInnerSize, height: qrInnerSize }} />
          ) : (
            <View
              style={{
                width: qrInnerSize,
                height: qrInnerSize,
                backgroundColor: monoFill(mode, '#f1f5f9'),
              }}
            />
          )}
        </View>
      </View>
    </View>
  );
};
