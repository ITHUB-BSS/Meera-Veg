import React, { useEffect, useRef, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, QrCode, Upload, X } from 'lucide-react';
import { db } from '../firebase';
import { type DiningTableDoc, PLATFORM_NAME } from '../types';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onVerifiedTable: (table: DiningTableDoc) => void;
}

export interface ParsedQrData {
  tableId?: string;
  token: string;
  restaurantId?: string;
  branchId?: string;
}

export function parseMeeraQrPayload(raw: string): ParsedQrData | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Full URL or query string: ...?mode=qr&table=table-03&token=...&restaurant=...&branch=...
  try {
    const candidate = trimmed.includes('://')
      ? trimmed
      : trimmed.startsWith('?')
        ? `https://myhotel.local/${trimmed}`
        : trimmed.includes('table=') || trimmed.includes('token=')
          ? `https://myhotel.local/?${trimmed.replace(/^\?/, '')}`
          : '';
    if (candidate) {
      const parsed = new URL(candidate);
      const tId = parsed.searchParams.get('table')?.trim();
      const tok = parsed.searchParams.get('token')?.trim();
      const restId = parsed.searchParams.get('restaurant')?.trim();
      const brId = parsed.searchParams.get('branch')?.trim();
      if (tok) {
        return {
          tableId: tId || undefined,
          token: tok,
          restaurantId: restId || undefined,
          branchId: brId || undefined,
        };
      }
    }
  } catch {
    // Fall through to token parsing
  }

  // 2. Delimited format: table-03|MV-T03-XXXX or table-03:MV-T03-XXXX
  const delimMatch = trimmed.match(/^(table-[a-z0-9_-]+)[|:,\s]+([A-Za-z0-9_-]{8,})$/i);
  if (delimMatch) {
    return {
      tableId: delimMatch[1].toLowerCase(),
      token: delimMatch[2],
    };
  }

  // 3. Raw token format: MV-T03-XXXXXX or MV03XXXXXXXX -> infer table-03
  const mvMatch = trimmed.match(/^MV(?:-?T)?(\d{2})(?:-?[A-Za-z0-9_-]+)$/i);
  if (mvMatch) {
    return {
      tableId: `table-${mvMatch[1].padStart(2, '0')}`,
      token: trimmed,
    };
  }

  if (trimmed.length >= 8) {
    return { token: trimmed };
  }
  return null;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  open,
  onClose,
  onVerifiedTable,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const verifyingRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  function stopCamera() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  async function verifyAndSelect(rawValue: string) {
    if (verifyingRef.current) return;
    const parsed = parseMeeraQrPayload(rawValue);
    if (!parsed) {
      setErrorMsg(`Unrecognized QR code. Please scan the ${PLATFORM_NAME} QR code placed on your dining table.`);
      return;
    }
    if (!parsed.tableId) {
      setErrorMsg('QR code is missing a table identifier. Please scan the full table QR code or paste the QR link.');
      return;
    }

    verifyingRef.current = true;
    setVerifying(true);
    setErrorMsg('');
    try {
      const snap = await getDoc(doc(db, 'tables', parsed.tableId));
      if (!snap.exists()) {
        setErrorMsg(`Table "${parsed.tableId}" was not found. Please scan a valid dining table QR code.`);
        return;
      }
      const data = { id: snap.id, ...snap.data() } as DiningTableDoc;
      if (!data.isEnabled) {
        setErrorMsg(`${data.label} is currently disabled. Please contact our floor staff.`);
        return;
      }
      if (data.qrToken !== parsed.token) {
        setErrorMsg('Invalid or expired QR token for this table. Please scan the current QR code on your table.');
        return;
      }
      stopCamera();
      onVerifiedTable(data);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to validate scanned QR code.');
    } finally {
      verifyingRef.current = false;
      setVerifying(false);
    }
  }

  async function startCamera() {
    setCameraError('');
    setErrorMsg('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is not available in this browser. Upload a QR photo or paste the QR link below.');
      return;
    }

    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);

      timerRef.current = window.setInterval(() => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2 || verifyingRef.current) return;
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!width || !height) return;

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const decoded = jsQR(imageData.data, width, height, { inversionAttempts: 'attemptBoth' });
        if (decoded && decoded.data) {
          void verifyAndSelect(decoded.data);
        }
      }, 220);
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access or upload a QR photo / paste the QR link below.'
          : 'Unable to start camera on this device. Upload a QR photo or paste the QR link below.';
      setCameraError(msg);
      stopCamera();
    }
  }

  useEffect(() => {
    if (open) {
      setErrorMsg('');
      setCameraError('');
      void startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [open]);

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = canvasRef.current || document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          setErrorMsg('Unable to read uploaded QR image.');
          return;
        }
        ctx.drawImage(img, 0, 0, img.width, img.height);
        const imageData = ctx.getImageData(0, 0, img.width, img.height);
        const decoded = jsQR(imageData.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
        if (decoded && decoded.data) {
          void verifyAndSelect(decoded.data);
        } else {
          setErrorMsg('No valid QR code found in that image. Try a clearer photo or paste the QR link.');
        }
      };
      img.onerror = () => setErrorMsg('Unable to decode selected image.');
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 pb-3 border-b border-zinc-200">
          <div className="flex items-center gap-2.5">
            <QrCode className="w-5 h-5 text-emerald-800 shrink-0" />
            <div>
              <h3 className="font-display text-lg font-bold text-zinc-900">Scan Table QR Code</h3>
              <p className="text-xs text-zinc-500">
                Point your camera at the {PLATFORM_NAME} QR sticker on your dining table
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Camera Viewfinder */}
        <div className="relative rounded-xl overflow-hidden bg-zinc-950 border border-zinc-200 aspect-[4/3] flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-20'}`}
          />
          <canvas ref={canvasRef} className="hidden" />

          {cameraActive && (
            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div className="w-48 h-48 border-2 border-emerald-400 rounded-2xl shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
            </div>
          )}

          {!cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center text-white space-y-3">
              <Camera className="w-8 h-8 text-amber-300" />
              <p className="text-xs text-zinc-200 max-w-xs leading-relaxed">
                {cameraError || 'Starting camera scanner...'}
              </p>
              <button
                type="button"
                onClick={() => void startCamera()}
                className="px-3.5 py-2 bg-white text-zinc-900 text-xs font-semibold rounded-lg hover:bg-zinc-100"
              >
                Retry Camera
              </button>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}

        {/* Fallback Options: Upload QR Image or Paste QR URL/Token */}
        <div className="space-y-3 pt-2 border-t border-zinc-200">
          <label className="w-full min-h-[40px] px-4 py-2 border border-zinc-300 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4 text-emerald-700" />
            <span>Scan from QR Photo / Screenshot</span>
            <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
          </label>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void verifyAndSelect(manualInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="Or paste QR link / token (e.g. MV-T01-...)"
              className="flex-1 px-3 py-2 text-xs border border-zinc-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-700"
            />
            <button
              type="submit"
              disabled={verifying || !manualInput.trim()}
              className="px-4 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{verifying ? 'Checking...' : 'Verify'}</span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
