import React from 'react';
import QRCode from 'qrcode';
import { View, Text, Image, Svg, Path, Rect } from '@react-pdf/renderer';
import { monoText, monoFill, monoLine, monoInk } from './pdfPrintMode.ts';
import type { PrimeColorMode } from './pdfPrintMode.ts';
import {
  formatFingerprintSummary,
  formatSealedTimestamp,
  formatVerificationCode,
} from './documentIdentity.ts';
import { resolvePdfQrCodeSource } from './companyAssetUtils';

export interface VerificationFooterBoxProps {
  companyName: string;
  companyPhone?: string;
  companyWebsite?: string;
  documentNumber?: string;
  documentHash?: string | null;
  sealedAt?: string | null;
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
    // module squares stay thicker and reliably scannable even at ~44pt.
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
    if (!host || host.length > 36) return '';
    return host;
  } catch {
    return '';
  }
}

function resolveVerifyDisplayUrl(
  verificationUrl?: string,
  qrPayload?: string,
  companyWebsite?: string,
): string {
  for (const candidate of [verificationUrl, qrPayload]) {
    const clean = String(candidate || '').trim();
    if (/^https?:\/\//i.test(clean)) {
      const host = extractVerifyHost(clean);
      if (host) {
        return host.toLowerCase().startsWith('verify.') ? host : `${host}/verify`;
      }
    }
  }
  const websiteHost = extractVerifyHost(companyWebsite);
  if (websiteHost) {
    return websiteHost.toLowerCase().startsWith('verify.') ? websiteHost : `${websiteHost}/verify`;
  }
  return '/verify';
}

/**
 * Compact horizontal security footer with two explicit states:
 * - Sealed (`!unverifiableDraft`): dashed top rule, emerald "Digitally verified"
 *   shield pill, bold ref + issuer name, fingerprint preview + sealed timestamp
 *   + "Valid without a signature.", dashed vertical rule, "Scan the QR Code" over
 *   dark forest-green verification code badge (XXXX-XXXX-XXXX), and crisp QR.
 * - Not sealed yet (`unverifiableDraft`): dashed top rule, amber "Not sealed yet"
 *   shield pill, bold ref + issuer name, "No fingerprint recorded. Seal before
 *   printing.", dashed vertical rule, verification URL over muted "---- ---- ----"
 *   badge, and a "Seal to get QR" placeholder frame.
 */
export const VerificationFooterBox = ({
  companyName,
  companyWebsite,
  documentNumber,
  documentHash,
  sealedAt,
  qrDataUrl,
  qrPayload,
  verificationUrl,
  fontScale = 1,
  colorMode = 'brand',
  unverifiableDraft = false,
  variant = 'default',
}: VerificationFooterBoxProps) => {
  const mode: PrimeColorMode = colorMode ?? 'brand';
  const isUnsealed = Boolean(unverifiableDraft);

  const badgeTextColor = isUnsealed ? '#9a5b08' : '#166b4c';
  const badgeBgColor = isUnsealed ? '#fdf3dc' : '#e6f4ee';
  const badgeBorderColor = isUnsealed ? '#e5bc63' : '#8dd0b3';
  const dividerColor = monoLine(mode, '#cbd5e1');

  const issuedBy = String(companyName || '').trim() || 'Prime Printing';
  const referenceDisplay = String(documentNumber || '').trim();

  const hash = String(documentHash || '').trim();
  const fingerprintDisplay = !isUnsealed && hash ? formatFingerprintSummary(hash) || '—' : '—';
  const verificationCode = !isUnsealed && hash ? formatVerificationCode(hash, 'verified') : '';
  const sealedDisplay = !isUnsealed ? formatSealedTimestamp(sealedAt) : '';

  const rawQrText = !isUnsealed ? String(qrPayload || verificationUrl || '').trim() : '';
  const vectorQr = rawQrText ? buildVectorQr(rawQrText) : null;
  const qrSource = !isUnsealed ? resolvePdfQrCodeSource(String(qrDataUrl || '').trim()) : '';
  // Sealed documents point at the QR code itself — the raw verify URL is
  // never printed (it leaks dev origins such as localhost:3000). Unsealed
  // drafts have no QR yet, so they keep showing the verification address.
  const verifyDisplay = isUnsealed
    ? resolveVerifyDisplayUrl(verificationUrl, qrPayload, companyWebsite)
    : 'Scan the QR Code';

  const fs = Math.min(1.06, Math.max(0.92, fontScale));
  const pillSize = Number((8.2 * fs).toFixed(2));
  const refSize = Number((8.6 * fs).toFixed(2));
  const metaSize = Number((7.6 * fs).toFixed(2));
  const metaSizeLarge = metaSize + 1; // sealed meta row renders 1pt larger
  const urlSize = Number((7.5 * fs).toFixed(2));
  const codeSize = Number((8.0 * fs).toFixed(2));

  const qrBoxSize = variant === 'compact' ? 44 : 46;
  const qrInnerSize = qrBoxSize - 4;

  return (
    <View
      wrap={false}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTopWidth: 0.75,
        borderTopStyle: 'dashed',
        borderTopColor: dividerColor,
        paddingTop: variant === 'compact' ? 6 : 7,
        paddingBottom: 1,
      }}
    >
      {/* Left: status badge + reference/issuer row, fingerprint/sealed row */}
      <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 3.5,
              borderRadius: 999,
              borderWidth: 0.75,
              borderColor: monoLine(mode, badgeBorderColor),
              backgroundColor: monoFill(mode, badgeBgColor),
              paddingHorizontal: 6.5,
              paddingVertical: 2,
              flexShrink: 0,
            }}
          >
            <Svg width={9.5} height={9.5} viewBox="0 0 24 24">
              <Path
                d="M12 2.5 L19.5 5.5 V11.2 C19.5 16.2 16.2 20.1 12 21.5 C7.8 20.1 4.5 16.2 4.5 11.2 V5.5 Z"
                stroke={monoInk(mode, badgeTextColor)}
                strokeWidth={2}
                strokeLinejoin="round"
                fill="none"
              />
              {isUnsealed ? (
                <>
                  <Path
                    d="M12 8.2 V13.2"
                    stroke={monoInk(mode, badgeTextColor)}
                    strokeWidth={2}
                    strokeLinecap="round"
                    fill="none"
                  />
                  <Path
                    d="M12 16.3 L12.01 16.3"
                    stroke={monoInk(mode, badgeTextColor)}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    fill="none"
                  />
                </>
              ) : (
                <Path
                  d="M8.8 12.1 L11 14.3 L15.4 9.7"
                  stroke={monoInk(mode, badgeTextColor)}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              )}
            </Svg>
            <Text
              style={{
                fontSize: pillSize,
                fontWeight: 'bold',
                color: monoText(mode, badgeTextColor),
                lineHeight: 1.15,
                maxLines: 1,
              }}
            >
              {isUnsealed ? 'Not sealed yet' : 'Digitally verified'}
            </Text>
          </View>

          {referenceDisplay ? (
            <Text
              style={{
                fontFamily: 'Courier',
                fontWeight: 'bold',
                fontSize: refSize,
                color: monoText(mode, '#0f172a'),
                lineHeight: 1.15,
                maxLines: 1,
                flexShrink: 0,
              }}
            >
              {referenceDisplay}
            </Text>
          ) : null}

          <Text
            style={{
              flex: 1,
              minWidth: 0,
              fontWeight: 'bold',
              fontSize: refSize,
              color: monoText(mode, '#0f172a'),
              lineHeight: 1.15,
              maxLines: 1,
              textOverflow: 'ellipsis',
            }}
          >
            {issuedBy}
          </Text>
        </View>

        <View style={{ marginTop: 4.5 }}>
          {isUnsealed ? (
            <Text
              style={{
                fontSize: metaSize,
                color: monoText(mode, '#5b6b63'),
                lineHeight: 1.25,
                maxLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              No fingerprint recorded. Seal before printing.
            </Text>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: monoText(mode, '#5b6b63'),
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                }}
              >
                {`Fingerprint ${fingerprintDisplay}`}
              </Text>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: monoText(mode, '#5b6b63'),
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                  textAlign: 'center',
                }}
              >
                {sealedDisplay ? `Sealed ${sealedDisplay}` : ''}
              </Text>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: monoText(mode, '#5b6b63'),
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                  textAlign: 'right',
                }}
              >
                Valid without a signature.
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Center: dashed vertical divider */}
      <View
        style={{
          width: 0,
          borderLeftWidth: 0.75,
          borderLeftStyle: 'dashed',
          borderLeftColor: dividerColor,
          alignSelf: 'stretch',
          marginVertical: 1,
        }}
      />

      {/* Right: verification host + code pill + QR / placeholder */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingLeft: 10,
          flexShrink: 0,
        }}
      >
        <View style={{ alignItems: 'center', justifyContent: 'center', gap: 3.5 }}>
          <Text
            style={{
              fontSize: urlSize,
              color: monoText(mode, '#475569'),
              textAlign: 'center',
              lineHeight: 1.2,
              maxLines: 1,
            }}
          >
            {verifyDisplay}
          </Text>

          <View
            style={{
              borderRadius: 3.5,
              backgroundColor: isUnsealed
                ? monoFill(mode, '#e2e8f0')
                : monoFill(mode, '#103b31'),
              paddingHorizontal: 6.5,
              paddingVertical: 2.2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontFamily: 'Courier',
                fontWeight: 'bold',
                fontSize: codeSize,
                letterSpacing: 0.4,
                color: isUnsealed ? monoText(mode, '#64748b') : '#ffffff',
                lineHeight: 1.15,
                maxLines: 1,
              }}
            >
              {isUnsealed ? '---- ---- ----' : verificationCode || 'VERIFIED'}
            </Text>
          </View>
        </View>

        {isUnsealed ? (
          <View
            style={{
              width: qrBoxSize,
              height: qrBoxSize,
              backgroundColor: monoFill(mode, '#f8fafc'),
              borderWidth: 0.75,
              borderColor: monoLine(mode, '#cbd5e1'),
              borderRadius: 4,
              padding: 3,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontSize: 6.8,
                color: monoText(mode, '#64748b'),
                textAlign: 'center',
                lineHeight: 1.25,
              }}
            >
              Seal to
            </Text>
            <Text
              style={{
                fontSize: 6.8,
                color: monoText(mode, '#64748b'),
                textAlign: 'center',
                lineHeight: 1.25,
              }}
            >
              get QR
            </Text>
          </View>
        ) : (
          <View
            style={{
              width: qrBoxSize,
              height: qrBoxSize,
              backgroundColor: '#ffffff',
              borderWidth: 0.5,
              borderColor: monoLine(mode, '#e2e8f0'),
              borderRadius: 3,
              padding: 1.5,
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
        )}
      </View>
    </View>
  );
};
