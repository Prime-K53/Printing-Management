import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  MapPin,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  publicContractsApi,
  type GpsPermissionStatus,
  type PublicSigningSession,
  type SignatoryRole,
} from '../../services/customerAgreementsApi';
import { SignaturePad } from './SignaturePad';

interface PublicContractSigningPageProps {
  token: string;
}

export const PublicContractSigningPage: React.FC<PublicContractSigningPageProps> = ({ token }) => {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<PublicSigningSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Signatory details
  const [fullLegalName, setFullLegalName] = useState('');
  const [positionTitle, setPositionTitle] = useState('Headteacher');
  const [signatoryRole, setSignatoryRole] = useState<SignatoryRole>('Headteacher');
  const [roleOtherDescription, setRoleOtherDescription] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [typedSignatureName, setTypedSignatureName] = useState('');
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);

  // Non-preselected legal checkboxes
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [esignConsentAccepted, setEsignConsentAccepted] = useState(false);
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);

  // OTP state
  const [otpChannel, setOtpChannel] = useState<'sms' | 'whatsapp'>('sms');
  const [otpCode, setOtpCode] = useState('');
  const [otpSentMsg, setOtpSentMsg] = useState<string | null>(null);
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);

  // Optional GPS evidence
  const [gpsStatus, setGpsStatus] = useState<GpsPermissionStatus>('not_requested');
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number; acc: number | null } | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    contractReference: string;
    status: string;
    signedAtUtc: string;
    signedAtLocal: string;
    contentSha256: string;
    executed: boolean;
    verifyRef: string | null;
  } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    publicContractsApi
      .getSigningSession(token)
      .then(data => {
        if (!active) return;
        setSession(data);
        setOtpVerified(data.otpVerified);
        publicContractsApi.recordViewed(token).catch(() => undefined);
      })
      .catch(err => {
        if (!active) return;
        setLoadError(err?.message || 'Unable to load this contract signing link.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleRequestOtp = async () => {
    setOtpBusy(true);
    setOtpError(null);
    setOtpSentMsg(null);
    try {
      const res = await publicContractsApi.requestOtp(token, {
        phone: phone.trim() || undefined,
        channel: otpChannel,
      });
      if (!res.sent) {
        setOtpError(res.message || 'SMS/WhatsApp verification is not configured on this server.');
      } else {
        setOtpSentMsg(
          `A 6-digit verification code was sent to ${res.maskedPhone || 'your phone'} via ${otpChannel.toUpperCase()}.`
        );
      }
    } catch (err: any) {
      setOtpError(err?.message || 'Failed to send verification code.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    setOtpBusy(true);
    setOtpError(null);
    try {
      await publicContractsApi.verifyOtp(token, otpCode.trim());
      setOtpVerified(true);
      setOtpSentMsg('Phone number verified.');
    } catch (err: any) {
      setOtpError(err?.message || 'Invalid verification code.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleCaptureLocation = () => {
    if (!navigator.geolocation) {
      setGpsStatus('unavailable');
      return;
    }
    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        const acc = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null;
        setGpsCoords({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          acc,
        });
        setGpsStatus(acc != null && acc > 150 ? 'inaccurate' : 'granted');
        setGpsBusy(false);
      },
      err => {
        setGpsStatus(err.code === 1 ? 'denied' : 'unavailable');
        setGpsBusy(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!termsAccepted || !esignConsentAccepted || !authorityConfirmed) {
      setSubmitError('Please tick all three acceptance and consent confirmations before signing.');
      return;
    }
    if (!signatureDataUrl) {
      setSubmitError('Please draw your signature in the signature box.');
      return;
    }
    if (session?.requireOtpVerification && !otpVerified) {
      setSubmitError('Please verify your phone number with the 6-digit code before signing.');
      return;
    }
    if (session?.gpsPolicy === 'required' && gpsStatus !== 'granted') {
      setSubmitError('Accurate GPS location is required by this contract policy.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await publicContractsApi.submitSignature(token, {
        fullLegalName: fullLegalName.trim(),
        positionTitle: positionTitle.trim(),
        signatoryRole,
        roleOtherDescription: signatoryRole === 'Other' ? roleOtherDescription.trim() : undefined,
        institutionName: session?.customerName,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        authorityConfirmed,
        termsAccepted,
        esignConsentAccepted,
        signatureDataUrl,
        typedSignatureName: typedSignatureName.trim(),
        clientDeviceTime: new Date().toISOString(),
        gpsPermissionStatus: gpsStatus,
        gpsLatitude: gpsCoords?.lat ?? null,
        gpsLongitude: gpsCoords?.lng ?? null,
        gpsAccuracyM: gpsCoords?.acc ?? null,
      });
      setReceipt(result);
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to submit signature. Please review your details.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
        <div className="flex items-center gap-3 rounded-2xl bg-white px-6 py-4 shadow-sm">
          <Loader2 className="h-5 w-5 animate-spin text-[#0f4c81]" />
          <span className="text-sm font-medium text-slate-700">Loading agreement...</span>
        </div>
      </div>
    );
  }

  if (loadError || !session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2.5 text-rose-700">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <h1 className="text-base font-bold">Signing Link Unavailable</h1>
          </div>
          <p className="mt-2 text-sm text-slate-600">{loadError || 'This link cannot be opened.'}</p>
          <p className="mt-3 text-xs text-slate-500">
            Contact Prime Printing Service (+265 992 528 222) if you need a fresh signing link.
          </p>
        </div>
      </div>
    );
  }

  if (receipt) {
    return (
      <div className="min-h-screen bg-slate-100 px-4 py-8">
        <div className="mx-auto max-w-lg overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm">
          <div className="bg-[#0f4c81] px-6 py-5 text-white">
            <p className="text-xs font-semibold uppercase tracking-wider opacity-85">
              Prime Printing Service
            </p>
            <h1 className="mt-1 text-xl font-bold">Signature Recorded</h1>
          </div>
          <div className="space-y-4 p-6">
            <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
              <div className="text-sm">
                <p className="font-semibold">
                  {receipt.executed
                    ? 'Contract fully executed and locked.'
                    : 'Your signature has been recorded. Waiting for supplier countersignature.'}
                </p>
                <p className="mt-1 text-xs text-emerald-800">
                  Reference: <strong>{receipt.contractReference}</strong>
                </p>
              </div>
            </div>
            <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-xs">
              <div className="flex justify-between gap-4 px-4 py-2.5">
                <dt className="text-slate-500">Signed (UTC)</dt>
                <dd className="font-mono font-medium text-slate-800">{receipt.signedAtUtc}</dd>
              </div>
              <div className="flex justify-between gap-4 px-4 py-2.5">
                <dt className="text-slate-500">Signed (Malawi Local)</dt>
                <dd className="font-medium text-slate-800">{receipt.signedAtLocal}</dd>
              </div>
              <div className="px-4 py-2.5">
                <dt className="text-slate-500">Document Fingerprint (SHA-256)</dt>
                <dd className="mt-1 break-all font-mono text-[11px] text-slate-700">
                  {receipt.contentSha256}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-slate-500">
              You may safely close this page. Prime Printing will share the final executed PDF once
              all required signatures are complete.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 pb-12">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-[#0f4c81] text-white shadow-sm">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3.5">
          <div>
            <div className="text-base font-bold tracking-tight">{session.supplierName}</div>
            <div className="text-[11px] text-sky-100">
              Secure Digital Signing &bull; {session.contractReference} ({session.versionLabel})
            </div>
          </div>
          <span className="rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-semibold">
            {session.customerName}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 pt-5">
        {/* Contract Document */}
        <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <div className="border-b border-slate-200 pb-4 text-center">
            <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
              {session.title}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              Customer / School: <strong className="text-slate-700">{session.customerName}</strong>
              {session.branchName ? ` — ${session.branchName}` : ''}
            </p>
          </div>

          <div className="mt-4 whitespace-pre-line rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-700">
            {session.preamble}
          </div>

          <div className="mt-5 space-y-4">
            {session.sections
              .filter(sec => sec.number !== 16)
              .map(sec => (
                <section key={sec.number} className="space-y-1.5">
                  <h2 className="text-sm font-bold text-[#0f4c81]">{sec.heading}</h2>
                  {sec.bodyParagraphs?.map((p, i) => (
                    <p key={i} className="text-xs leading-relaxed text-slate-700">
                      {p}
                    </p>
                  ))}
                  {sec.bullets && sec.bullets.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-700">
                      {sec.bullets.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  )}
                  {sec.numberedItems && sec.numberedItems.length > 0 && (
                    <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-slate-700">
                      {sec.numberedItems.map((n, i) => (
                        <li key={i}>{n}</li>
                      ))}
                    </ol>
                  )}
                  {sec.closingParagraphs?.map((c, i) => (
                    <p key={i} className="text-xs leading-relaxed text-slate-700">
                      {c}
                    </p>
                  ))}
                  {sec.legalReviewFlag && session.legalReviewFlagged && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                      <strong>Notice:</strong> Section 4.4 retains the source form late-payment fee (
                      {session.latePaymentFeePct}% per month) and is flagged for legal review.
                    </div>
                  )}
                </section>
              ))}
          </div>

          <div className="mt-5 rounded-lg bg-slate-50 px-3 py-2 font-mono text-[10px] text-slate-500">
            Document SHA-256: <span className="break-all">{session.contentSha256}</span>
          </div>
        </article>

        {session.alreadySignedByCustomer ? (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
            <div className="flex items-center gap-2 font-bold">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              Customer signature already recorded
            </div>
            <p className="mt-1 text-xs">
              This agreement has already been signed on behalf of {session.customerName}.
            </p>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7"
          >
            <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
              <ShieldCheck className="h-5 w-5 text-[#0f4c81]" />
              <h2 className="text-base font-bold text-slate-900">Complete & Sign Electronically</h2>
            </div>

            {/* Signatory Details */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Full Legal Name *</label>
                <input
                  type="text"
                  required
                  value={fullLegalName}
                  onChange={e => setFullLegalName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                  placeholder="e.g. Grace Banda"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Position / Title *</label>
                <input
                  type="text"
                  required
                  value={positionTitle}
                  onChange={e => setPositionTitle(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                  placeholder="e.g. Headteacher"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Signatory Authority Role *
                </label>
                <select
                  value={signatoryRole}
                  onChange={e => setSignatoryRole(e.target.value as SignatoryRole)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                >
                  {session.allowedRoles.map(role => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </div>
              {signatoryRole === 'Other' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Specify Role *</label>
                  <input
                    type="text"
                    required
                    value={roleOtherDescription}
                    onChange={e => setRoleOtherDescription(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                    placeholder="e.g. Bursar / PTA Chair"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Phone Number {session.maskedPhone ? `(${session.maskedPhone})` : ''}
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                  placeholder="+265..."
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Email (optional)</label>
                <input
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                  placeholder="name@school.mw"
                />
              </div>
            </div>

            {/* Phone OTP Verification */}
            {session.requireOtpVerification && (
              <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/70 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#0f4c81]">
                    <Smartphone className="h-4 w-4" />
                    Phone OTP Verification {otpVerified ? '(Verified)' : '(Required)'}
                  </div>
                  {otpVerified && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                </div>
                {!otpVerified && (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={otpChannel}
                        onChange={e => setOtpChannel(e.target.value as 'sms' | 'whatsapp')}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                      >
                        <option value="sms">SMS</option>
                        <option value="whatsapp">WhatsApp</option>
                      </select>
                      <button
                        type="button"
                        onClick={handleRequestOtp}
                        disabled={otpBusy}
                        className="rounded-lg bg-[#0f4c81] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0c3d68] disabled:opacity-50"
                      >
                        {otpBusy ? 'Sending...' : 'Send 6-Digit Code'}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={otpCode}
                        onChange={e => setOtpCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="Enter 6-digit code"
                        className="w-40 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm tracking-widest text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={handleVerifyOtp}
                        disabled={otpBusy || otpCode.length !== 6}
                        className="rounded-lg border border-[#0f4c81] bg-white px-3 py-1.5 text-xs font-semibold text-[#0f4c81] hover:bg-sky-50 disabled:opacity-50"
                      >
                        Verify Code
                      </button>
                    </div>
                  </>
                )}
                {otpSentMsg && <p className="text-xs text-emerald-700">{otpSentMsg}</p>}
                {otpError && <p className="text-xs text-rose-700">{otpError}</p>}
              </div>
            )}

            {/* Optional GPS Location Capture */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <MapPin className="h-4 w-4 text-slate-500" />
                  Location Evidence ({session.gpsPolicy === 'required' ? 'Required' : 'Optional'})
                </div>
                <button
                  type="button"
                  onClick={handleCaptureLocation}
                  disabled={gpsBusy}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  {gpsBusy ? 'Capturing...' : gpsStatus === 'granted' ? 'Location Captured' : 'Allow Location'}
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Privacy notice: Your approximate device location is used solely as signing verification
                evidence inside the contract record and is never shown on the public QR verification page.
              </p>
              <p className="text-[11px] font-medium text-slate-700">
                Status: <span className="uppercase">{gpsStatus.replace(/_/g, ' ')}</span>
                {gpsCoords?.acc != null ? ` (accuracy ~${Math.round(gpsCoords.acc)}m)` : ''}
              </p>
            </div>

            {/* Canvas + Typed Signature */}
            <div className="space-y-3">
              <SignaturePad onChange={setSignatureDataUrl} />
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Type Your Full Name as Electronic Signature *
                </label>
                <input
                  type="text"
                  required
                  value={typedSignatureName}
                  onChange={e => setTypedSignatureName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0f4c81] focus:outline-none"
                  placeholder="Must match your full legal name"
                />
              </div>
            </div>

            {/* Non-preselected acceptance checkboxes */}
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={e => setTermsAccepted(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0f4c81]"
                />
                <span>
                  I have read, understood, and agree to be bound by all terms of this Payment Agreement
                  Contract.
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={esignConsentAccepted}
                  onChange={e => setEsignConsentAccepted(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0f4c81]"
                />
                <span>
                  I consent to execute this agreement electronically and acknowledge my electronic
                  signature has the same effect as a handwritten signature.
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={authorityConfirmed}
                  onChange={e => setAuthorityConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0f4c81]"
                />
                <span>
                  I confirm that I am duly authorised to sign this agreement on behalf of{' '}
                  <strong>{session.customerName}</strong>.
                </span>
              </label>
            </div>

            {submitError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
                {submitError}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f4c81] px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-[#0c3d68] disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Recording Signature...
                </>
              ) : (
                'Sign & Submit Agreement'
              )}
            </button>
          </form>
        )}
      </main>
    </div>
  );
};
