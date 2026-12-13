import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  Eraser,
  LocateFixed,
  MapPin,
  PenTool,
  RefreshCw,
  ShieldAlert,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { GpsReadingPayload } from '../../services/v2Api';
import {
  enqueueAndTrySyncDeliveryOp,
  generateClientOpId,
} from '../../services/deliveryOfflineSync';

export interface DriverDeliveryConfirmationProps {
  open: boolean;
  companyId: number;
  note: {
    id: number;
    deliveryNumber: string;
    customerId: number;
    customerName?: string | null;
    deliveryAddress?: string | null;
    driverName?: string | null;
    vehicleReg?: string | null;
    dispatchedAt?: string | null;
  } | null;
  customerName?: string;
  customerAddress?: string | null;
  canOverrideGps: boolean;
  onClose: () => void;
  onSubmitted: (outcome: {
    status: 'synced' | 'queued_offline';
    clientOpId: string;
    deliveryNumber: string;
  }) => void;
}

function toLocalDateTimeInputValue(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function captureBrowserGps(timeoutMs = 12000): Promise<GpsReadingPayload> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Device location services (Geolocation) are unavailable on this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        const lat = Number(pos.coords.latitude);
        const lng = Number(pos.coords.longitude);
        const acc = Number(pos.coords.accuracy);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (Math.abs(lat) < 1e-7 && Math.abs(lng) < 1e-7)) {
          reject(new Error('Location service returned invalid GPS coordinates. Please retry outdoors or near a window.'));
          return;
        }
        resolve({
          latitude: Number(lat.toFixed(7)),
          longitude: Number(lng.toFixed(7)),
          accuracyMeters: Number.isFinite(acc) && acc >= 0 ? Math.round(acc * 10) / 10 : 50,
          capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
        });
      },
      err => {
        if (err.code === 1) {
          reject(new Error('Location permission denied. Enable location access in your browser settings and retry.'));
        } else if (err.code === 2) {
          reject(new Error('GPS position unavailable. Ensure device location/GPS is turned on and retry.'));
        } else if (err.code === 3) {
          reject(new Error('GPS lock timed out. Move to an area with clearer signal and retry.'));
        } else {
          reject(new Error(err.message || 'Unable to acquire GPS coordinates.'));
        }
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );
  });
}

async function compressDeliveryPhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (PNG, JPEG, or WEBP).');
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected photo.'));
    reader.readAsDataURL(file);
  });

  // Load into Image and downscale to <= 1200px wide/tall JPEG for fast mobile offline sync
  return await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1200;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable to process photo.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => reject(new Error('Selected file could not be decoded as an image.'));
    img.src = dataUrl;
  });
}

export const DriverDeliveryConfirmationModal: React.FC<DriverDeliveryConfirmationProps> = ({
  open,
  companyId,
  note,
  customerName,
  customerAddress,
  canOverrideGps,
  onClose,
  onSubmitted,
}) => {
  const [step, setStep] = useState<'capture' | 'review'>('capture');
  const [recipientName, setRecipientName] = useState('');
  const [deliveredAtLocal, setDeliveredAtLocal] = useState(() => toLocalDateTimeInputValue());
  const [remarks, setRemarks] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);

  // Signature state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const strokeDistanceRef = useRef(0);
  const [hasSignature, setHasSignature] = useState(false);
  const [signatureDataUrl, setSignatureDataUrl] = useState<string>('');

  // GPS state
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'acquiring' | 'locked' | 'error'>('idle');
  const [gps, setGps] = useState<GpsReadingPayload | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [useGpsException, setUseGpsException] = useState(false);
  const [exceptionReason, setExceptionReason] = useState('');

  // Submission state
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const clientOpIdRef = useRef<string>(generateClientOpId('pod'));

  const setupCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(280, Math.floor(rect.width || 480));
    const cssHeight = Math.max(150, Math.floor(rect.height || 170));
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    canvas.width = cssWidth * dpr;
    canvas.height = cssHeight * dpr;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cssWidth, cssHeight);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
  }, []);

  const refreshGps = useCallback(async () => {
    setGpsStatus('acquiring');
    setGpsError(null);
    try {
      const reading = await captureBrowserGps();
      setGps(reading);
      setGpsStatus('locked');
      setUseGpsException(false);
    } catch (err: any) {
      setGps(null);
      setGpsStatus('error');
      setGpsError(err?.message || 'Failed to capture GPS coordinates.');
    }
  }, []);

  useEffect(() => {
    if (!open || !note) return;
    setStep('capture');
    setRecipientName('');
    setDeliveredAtLocal(toLocalDateTimeInputValue());
    setRemarks('');
    setPhotoDataUrl(null);
    setHasSignature(false);
    setSignatureDataUrl('');
    strokeDistanceRef.current = 0;
    setUseGpsException(false);
    setExceptionReason('');
    setFormError(null);
    setSubmitting(false);
    clientOpIdRef.current = generateClientOpId(`pod-${note.id}`);

    const timer = setTimeout(() => {
      setupCanvas();
    }, 30);
    void refreshGps();

    return () => clearTimeout(timer);
  }, [open, note, setupCanvas, refreshGps]);

  const clearSignature = () => {
    strokeDistanceRef.current = 0;
    setHasSignature(false);
    setSignatureDataUrl('');
    setupCanvas();
  };

  const getPointerPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if unsupported
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getPointerPos(e);
    drawingRef.current = true;
    lastPointRef.current = pt;
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
    ctx.stroke();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !canvasRef.current) return;
    e.preventDefault();
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx || !lastPointRef.current) return;
    const pt = getPointerPos(e);
    const dx = pt.x - lastPointRef.current.x;
    const dy = pt.y - lastPointRef.current.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;

    strokeDistanceRef.current += dist;
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPointRef.current = pt;

    if (strokeDistanceRef.current >= 24 && !hasSignature) {
      setHasSignature(true);
    }
  };

  const finishStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    if (e && canvasRef.current) {
      try {
        canvasRef.current.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (strokeDistanceRef.current >= 24 && canvasRef.current) {
      setHasSignature(true);
      setSignatureDataUrl(canvasRef.current.toDataURL('image/png'));
    }
  };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFormError(null);
    try {
      const compressed = await compressDeliveryPhoto(file);
      setPhotoDataUrl(compressed);
    } catch (err: any) {
      setFormError(err?.message || 'Could not process selected photo.');
    }
    e.target.value = '';
  };

  const handleProceedToReview = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = recipientName.trim();
    if (trimmedName.length < 2) {
      setFormError("Recipient's full name is required (at least 2 characters).");
      return;
    }
    if (!hasSignature || strokeDistanceRef.current < 24 || !canvasRef.current) {
      setFormError("Recipient's digital signature is required. Please sign cleanly inside the box.");
      return;
    }
    const sigPng = canvasRef.current.toDataURL('image/png');
    setSignatureDataUrl(sigPng);

    if (!deliveredAtLocal) {
      setFormError('Actual delivery date and time is required.');
      return;
    }
    if (!gps && !useGpsException) {
      setFormError(
        canOverrideGps
          ? 'Live GPS coordinates are required. Wait/Retry GPS lock or enable Authorised GPS Exception with a reason.'
          : 'Live GPS coordinates are required to confirm delivery. Enable location services and tap Retry GPS.'
      );
      return;
    }
    if (useGpsException) {
      if (!canOverrideGps) {
        setFormError('Your role is not authorised to bypass GPS capture.');
        return;
      }
      if (exceptionReason.trim().length < 5) {
        setFormError('Enter an explanation (at least 5 characters) for the GPS exception override.');
        return;
      }
    }

    setStep('review');
  };

  const handleFinalSubmit = async () => {
    if (!note || submitting) return;
    setSubmitting(true);
    setFormError(null);

    try {
      const deliveredIso = new Date(deliveredAtLocal).toISOString();
      const deviceInfo =
        typeof navigator !== 'undefined'
          ? `${navigator.platform || 'Web'} · ${navigator.userAgent.slice(0, 120)}`
          : 'Web Client';

      const outcome = await enqueueAndTrySyncDeliveryOp({
        clientOpId: clientOpIdRef.current,
        companyId,
        opType: 'delivery.confirm_pod',
        entityId: note.id,
        capturedAt: deliveredIso,
        payload: {
          recipientName: recipientName.trim(),
          signatureDataUrl,
          photoDataUrl: photoDataUrl || null,
          remarks: remarks.trim() || null,
          deliveredAt: deliveredIso,
          gps: useGpsException ? null : gps,
          gpsException: useGpsException,
          exceptionReason: useGpsException ? exceptionReason.trim() : null,
          deviceInfo,
        },
      });

      onSubmitted({
        status: outcome.status,
        clientOpId: outcome.clientOpId,
        deliveryNumber: note.deliveryNumber,
      });
      onClose();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to submit proof of delivery.');
      setStep('capture');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open || !note) return null;

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const resolvedCustomer = customerName || note.customerName || `Customer #${note.customerId}`;
  const resolvedAddress = customerAddress || note.deliveryAddress || 'Address not specified';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Driver Delivery Confirmation"
        className="modal-themed flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <CheckCircle2 className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[20px] leading-tight tracking-[0.2px]">
                Driver Delivery Confirmation — {note.deliveryNumber}
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-85">
                {step === 'capture'
                  ? 'Capture recipient name, digital signature, GPS location, and delivery timestamp'
                  : 'Review and verify all proof-of-delivery details before locking'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 text-body space-y-4">
          {/* Context summary */}
          <div className="modal-paper rounded-xl p-3.5 flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-slate-900 dark:text-white">{resolvedCustomer}</div>
              <div className="flex items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-400">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>{resolvedAddress}</span>
              </div>
              {note.driverName && (
                <div className="text-2xs text-slate-500">
                  Driver: <span className="font-semibold text-slate-700 dark:text-slate-200">{note.driverName}</span>
                  {note.vehicleReg ? ` · Vehicle: ${note.vehicleReg}` : ''}
                </div>
              )}
            </div>
            {isOffline && (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                <WifiOff className="h-3.5 w-3.5" />
                Offline Mode — Will queue locally &amp; sync
              </span>
            )}
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200">
              {formError}
            </div>
          )}

          {step === 'capture' ? (
            <form id="driver-pod-form" onSubmit={handleProceedToReview} className="space-y-4">
              {/* Recipient + Actual Delivery Timestamp */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="pod-recipient-name" className="app-label">
                    Recipient&apos;s Full Name <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="pod-recipient-name"
                    type="text"
                    required
                    placeholder="e.g. Grace Banda"
                    value={recipientName}
                    onChange={e => setRecipientName(e.target.value)}
                    className="app-input"
                  />
                </div>
                <div>
                  <label htmlFor="pod-delivered-at" className="app-label">
                    Actual Delivery Date &amp; Time <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="pod-delivered-at"
                    type="datetime-local"
                    required
                    value={deliveredAtLocal}
                    onChange={e => setDeliveredAtLocal(e.target.value)}
                    className="app-input font-mono text-xs"
                  />
                </div>
              </div>

              {/* Digital Signature Pad */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="app-label mb-0 flex items-center gap-1.5">
                    <PenTool className="h-3.5 w-3.5 text-slate-500" />
                    Recipient Digital Signature <span className="text-rose-600">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={clearSignature}
                    className="inline-flex items-center gap-1 text-2xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  >
                    <Eraser className="h-3 w-3" />
                    Clear Signature
                  </button>
                </div>
                <div className="relative rounded-xl border-2 border-dashed border-slate-300 bg-white overflow-hidden dark:border-slate-700">
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={finishStroke}
                    onPointerCancel={finishStroke}
                    className="w-full h-40 cursor-crosshair block touch-none"
                    aria-label="Recipient digital signature pad"
                  />
                  {!hasSignature && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                      Sign here using finger, stylus, or mouse
                    </div>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{hasSignature ? 'Signature captured' : 'Blank signature cannot be submitted'}</span>
                </div>
              </div>

              {/* GPS Location Capture */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    <LocateFixed className="h-4 w-4 text-blue-600" />
                    <span>Delivery GPS Coordinates &amp; Accuracy</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshGps()}
                    disabled={gpsStatus === 'acquiring'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-2xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <RefreshCw className={`h-3 w-3 ${gpsStatus === 'acquiring' ? 'animate-spin' : ''}`} />
                    {gpsStatus === 'acquiring' ? 'Acquiring GPS…' : 'Retry / Refresh GPS'}
                  </button>
                </div>

                {gpsStatus === 'locked' && gps && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                    <div className="font-mono">
                      Lat: <strong>{gps.latitude.toFixed(6)}</strong> · Lng: <strong>{gps.longitude.toFixed(6)}</strong>{' '}
                      <span className="ml-1 text-[11px] opacity-85">(Accuracy ±{Math.round(gps.accuracyMeters)}m)</span>
                    </div>
                    <a
                      href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(String(gps.latitude))}&mlon=${encodeURIComponent(String(gps.longitude))}#map=16/${encodeURIComponent(String(gps.latitude))}/${encodeURIComponent(String(gps.longitude))}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-2xs font-semibold underline"
                    >
                      Verify on Map
                    </a>
                  </div>
                )}

                {gpsStatus === 'acquiring' && (
                  <div className="text-xs text-slate-500">
                    Waiting for high-accuracy GPS fix from device location services…
                  </div>
                )}

                {gpsStatus === 'error' && gpsError && (
                  <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                    <div className="font-semibold">GPS Location Unavailable</div>
                    <div className="mt-0.5">{gpsError}</div>
                  </div>
                )}

                {!gps && (
                  <div className="pt-1 border-t border-slate-200/80 dark:border-slate-700/80">
                    {canOverrideGps ? (
                      <div className="space-y-2">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={useGpsException}
                            onChange={e => setUseGpsException(e.target.checked)}
                            className="rounded border-slate-300"
                          />
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Use Authorised GPS Exception Workflow
                        </label>
                        {useGpsException && (
                          <div>
                            <label htmlFor="pod-gps-exc-reason" className="app-label">
                              Mandatory GPS Exception Explanation <span className="text-rose-600">*</span>
                            </label>
                            <input
                              id="pod-gps-exc-reason"
                              type="text"
                              placeholder="e.g. Underground loading bay — supervisor verified delivery by phone"
                              value={exceptionReason}
                              onChange={e => setExceptionReason(e.target.value)}
                              className="app-input"
                              required={useGpsException}
                            />
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500">
                        Live GPS lock is required. Only authorised supervisors/administrators can record a GPS exception.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Optional Photograph & Remarks */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="app-label flex items-center gap-1.5">
                    <Camera className="h-3.5 w-3.5 text-slate-500" />
                    Delivery Photograph (Optional)
                  </label>
                  {photoDataUrl ? (
                    <div className="relative rounded-lg border border-slate-200 overflow-hidden bg-slate-100 dark:border-slate-700">
                      <img
                        src={photoDataUrl}
                        alt="Captured delivery proof"
                        className="h-28 w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => setPhotoDataUrl(null)}
                        className="absolute right-2 top-2 rounded-md bg-slate-900/75 p-1 text-white hover:bg-rose-600"
                        title="Remove photo"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <label className="flex h-24 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-300">
                      <Camera className="h-5 w-5 mb-1 text-slate-400" />
                      <span>Take photo or upload image</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={handlePhotoChange}
                        className="hidden"
                      />
                    </label>
                  )}
                </div>

                <div>
                  <label htmlFor="pod-remarks" className="app-label">
                    Delivery Remarks (Optional)
                  </label>
                  <textarea
                    id="pod-remarks"
                    rows={4}
                    placeholder="e.g. Left 12 sealed cartons at main reception desk, all counts verified."
                    value={remarks}
                    onChange={e => setRemarks(e.target.value)}
                    className="app-input"
                  />
                </div>
              </div>
            </form>
          ) : (
            /* Step 2: Review Summary before Locking POD */
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3 dark:border-emerald-900/50 dark:bg-emerald-950/30">
                <div className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  Confirmation Summary
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">Recipient Name</div>
                    <div className="font-semibold text-slate-900 dark:text-white">{recipientName.trim()}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Actual Delivery Timestamp</div>
                    <div className="font-mono font-semibold text-slate-900 dark:text-white">
                      {new Date(deliveredAtLocal).toLocaleString()}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <div className="text-slate-500">GPS Verification</div>
                    {gps && !useGpsException ? (
                      <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                        {gps.latitude.toFixed(6)}, {gps.longitude.toFixed(6)} (±{Math.round(gps.accuracyMeters)}m accuracy)
                      </div>
                    ) : (
                      <div className="font-semibold text-amber-700 dark:text-amber-300">
                        Authorised GPS Exception — {exceptionReason.trim()}
                      </div>
                    )}
                  </div>
                  {remarks.trim() && (
                    <div className="sm:col-span-2">
                      <div className="text-slate-500">Remarks</div>
                      <div className="text-slate-800 dark:text-slate-200">{remarks.trim()}</div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 mb-1">Captured Signature</div>
                    <div className="rounded-lg border border-slate-200 bg-white p-2 flex items-center justify-center">
                      <img src={signatureDataUrl} alt="Recipient signature preview" className="max-h-24 object-contain" />
                    </div>
                  </div>
                  {photoDataUrl && (
                    <div>
                      <div className="text-[11px] font-semibold text-slate-500 mb-1">Delivery Photo</div>
                      <div className="rounded-lg border border-slate-200 bg-white p-1 flex items-center justify-center">
                        <img src={photoDataUrl} alt="Delivery proof preview" className="max-h-24 object-contain rounded" />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="text-2xs text-slate-500 dark:text-slate-400">
                Once submitted, this delivery will move to <strong>Delivered</strong> and its Proof of Delivery record will be permanently locked.
                {isOffline ? ' Because you are offline, it will be saved safely in local storage and synced automatically when reconnected.' : ''}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {step === 'capture'
              ? 'Step 1 of 2 · Capture proof of delivery'
              : 'Step 2 of 2 · Verify before final lock'}
          </span>
          <div className="flex items-center gap-2.5">
            {step === 'capture' ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-secondary modal-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  form="driver-pod-form"
                  className="btn modal-btn-primary"
                >
                  Review Confirmation
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setStep('capture')}
                  className="btn btn-secondary modal-btn-secondary inline-flex items-center gap-1"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Back to Edit
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleFinalSubmit()}
                  className="btn modal-btn-primary inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {submitting
                    ? 'Saving Proof…'
                    : isOffline
                    ? 'Save Offline POD'
                    : 'Confirm & Lock Delivery'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
