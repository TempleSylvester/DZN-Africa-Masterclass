import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ImagePlus,
  Move,
  RotateCw,
  RotateCcw,
  Share2,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import { copyTextSafely } from '../utils/clipboard';

export const TICKET_TEMPLATE_ASSET_PATH =
  'assets/aistudio/DZN_WEB_APP_TRAINING_FLYER_WEB_TICKET_187ed53b.jpg';

const TEMPLATE_WIDTH = 1600;
const TEMPLATE_HEIGHT = 2400;

// Exact photo slot geometry on DZN_WEB_APP_TRAINING_FLYER_WEB_TICKET_187ed53b.jpg (1600x2400)
const PHOTO_BOX = {
  x: 456,
  y: 575,
  size: 659,
  radius: 104,
  strokeColor: '#FB9C1C',
  interiorColor: '#291A07',
};

// Exact white QR container on the template
const QR_BOX = {
  x: 825,
  y: 1714,
  size: 351,
  pad: 12,
};

interface TicketGeneratorProps {
  participantName: string;
  eventTitle: string;
  dateRange: string;
  timeLabel: string;
  ticketSerial: string;
  registrationUrl: string;
  verifyUrl: string;
}

function patchRegionVertically(
  ctx: CanvasRenderingContext2D,
  srcData: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
) {
  const x0 = Math.max(0, Math.floor(rx));
  const y0 = Math.max(2, Math.floor(ry));
  const w = Math.min(imgW - x0, Math.ceil(rw));
  const h = Math.min(imgH - y0 - 2, Math.ceil(rh));
  if (w <= 0 || h <= 0) return;

  const patch = ctx.createImageData(w, h);
  const out = patch.data;

  for (let dx = 0; dx < w; dx++) {
    const x = x0 + dx;
    const topIdx1 = ((y0 - 2) * imgW + x) * 4;
    const topIdx2 = ((y0 - 1) * imgW + x) * 4;
    const botIdx1 = ((y0 + h) * imgW + x) * 4;
    const botIdx2 = ((y0 + h + 1) * imgW + x) * 4;

    const tr = (srcData[topIdx1] + srcData[topIdx2]) * 0.5;
    const tg = (srcData[topIdx1 + 1] + srcData[topIdx2 + 1]) * 0.5;
    const tb = (srcData[topIdx1 + 2] + srcData[topIdx2 + 2]) * 0.5;

    const br = (srcData[botIdx1] + srcData[botIdx2]) * 0.5;
    const bg = (srcData[botIdx1 + 1] + srcData[botIdx2 + 1]) * 0.5;
    const bb = (srcData[botIdx1 + 2] + srcData[botIdx2 + 2]) * 0.5;

    for (let dy = 0; dy < h; dy++) {
      const t = h > 1 ? dy / (h - 1) : 0;
      const outIdx = (dy * w + dx) * 4;
      out[outIdx] = Math.round(tr + (br - tr) * t);
      out[outIdx + 1] = Math.round(tg + (bg - tg) * t);
      out[outIdx + 2] = Math.round(tb + (bb - tb) * t);
      out[outIdx + 3] = 255;
    }
  }

  ctx.putImageData(patch, x0, y0);
}

export function TicketGenerator({
  participantName,
  eventTitle,
  dateRange,
  timeLabel,
  ticketSerial,
  registrationUrl,
  verifyUrl,
}: TicketGeneratorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const templateBufferRef = useRef<{
    img: HTMLImageElement;
    pixels: Uint8ClampedArray;
  } | null>(null);

  const [templateReady, setTemplateReady] = useState(false);
  const [fontsReadyTick, setFontsReadyTick] = useState(0);
  const [photoImg, setPhotoImg] = useState<HTMLImageElement | null>(null);
  const [qrImg, setQrImg] = useState<HTMLImageElement | null>(null);

  // Photo fitting controls
  const [zoom, setZoom] = useState(1.05);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [isDraggingPhoto, setIsDraggingPhoto] = useState(false);
  const dragStartRef = useRef<{
    pointerX: number;
    pointerY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);

  // Editable attendee display name (all other ticket details remain locked to verified pass)
  const [customName, setCustomName] = useState(participantName);

  const [copiedCaption, setCopiedCaption] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Sync attendee name when switching between verified tickets on a shared device
  useEffect(() => {
    setCustomName(participantName);
  }, [participantName, ticketSerial]);

  // Ensure web fonts have loaded before final canvas paint
  useEffect(() => {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => setFontsReadyTick((n) => n + 1)).catch(() => {});
    }
  }, []);

  // Load custom ticket template once and cache its pixel buffer for seamless text replacement
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const offscreen = document.createElement('canvas');
      offscreen.width = TEMPLATE_WIDTH;
      offscreen.height = TEMPLATE_HEIGHT;
      const offCtx = offscreen.getContext('2d');
      if (offCtx) {
        offCtx.drawImage(img, 0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT);
        try {
          const imgData = offCtx.getImageData(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT);
          templateBufferRef.current = { img, pixels: imgData.data };
        } catch {
          templateBufferRef.current = { img, pixels: new Uint8ClampedArray(0) };
        }
      }
      setTemplateReady(true);
    };
    img.src = `${import.meta.env.BASE_URL}${TICKET_TEMPLATE_ASSET_PATH}`;
    return () => {
      cancelled = true;
    };
  }, []);

  // Generate crisp QR code for ticket verification URL
  useEffect(() => {
    const cleanUrl = verifyUrl?.trim();
    if (!cleanUrl) {
      setQrImg(null);
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(cleanUrl, {
      width: 340,
      margin: 1,
      color: { dark: '#100900', light: '#FFFFFF' },
    })
      .then((dataUrl) => {
        if (cancelled) return;
        const img = new Image();
        img.onload = () => {
          if (!cancelled) setQrImg(img);
        };
        img.src = dataUrl;
      })
      .catch(() => {
        if (!cancelled) setQrImg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [verifyUrl]);

  const handlePhotoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    setUploadError(null);
    if (!file) return;

    const allowedMimes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowedExts = new Set(['jpg', 'jpeg', 'png', 'webp']);
    if (!allowedMimes.has(file.type) || !allowedExts.has(ext)) {
      inputEl.value = '';
      setUploadError('Please upload a JPG, PNG, or WebP image.');
      return;
    }

    const maxBytes = 5 * 1024 * 1024;
    if (file.size <= 0 || file.size > maxBytes) {
      inputEl.value = '';
      setUploadError('Photo size must be 5 MB or smaller.');
      return;
    }

    try {
      const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      const isJpeg = header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
      const isPng =
        header.length >= 8 &&
        header[0] === 0x89 &&
        header[1] === 0x50 &&
        header[2] === 0x4e &&
        header[3] === 0x47 &&
        header[4] === 0x0d &&
        header[5] === 0x0a &&
        header[6] === 0x1a &&
        header[7] === 0x0a;
      const isWebp =
        header.length >= 12 &&
        header[0] === 0x52 &&
        header[1] === 0x49 &&
        header[2] === 0x46 &&
        header[3] === 0x46 &&
        header[8] === 0x57 &&
        header[9] === 0x45 &&
        header[10] === 0x42 &&
        header[11] === 0x50;

      if (!isJpeg && !isPng && !isWebp) {
        inputEl.value = '';
        setUploadError('Selected file header does not match a valid JPG, PNG, or WebP image.');
        return;
      }
    } catch {
      inputEl.value = '';
      setUploadError('Could not read the selected file. Please choose another image.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      inputEl.value = '';
      if (typeof reader.result !== 'string') {
        setUploadError('Could not load the selected image.');
        return;
      }
      const img = new Image();
      img.onload = () => {
        setUploadError(null);
        setPhotoImg(img);
        setZoom(1.05);
        setOffsetX(0);
        setOffsetY(0);
        setRotation(0);
      };
      img.onerror = () => {
        setUploadError('Selected file could not be decoded as a valid image.');
      };
      img.src = reader.result;
    };
    reader.onerror = () => {
      inputEl.value = '';
      setUploadError('Failed to read image file.');
    };
    reader.readAsDataURL(file);
  };

  const handleResetPhotoFit = () => {
    setZoom(1.05);
    setOffsetX(0);
    setOffsetY(0);
    setRotation(0);
  };

  // Direct drag-to-pan on the preview canvas
  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!photoImg) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingPhoto(true);
    dragStartRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      startOffsetX: offsetX,
      startOffsetY: offsetY,
    };
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const start = dragStartRef.current;
    const canvas = canvasRef.current;
    if (!start || !canvas || !photoImg) return;
    const rect = canvas.getBoundingClientRect();
    const scale = TEMPLATE_WIDTH / Math.max(1, rect.width);
    const dx = ((e.clientX - start.pointerX) * scale) / 2;
    const dy = ((e.clientY - start.pointerY) * scale) / 2;
    setOffsetX(Math.max(-240, Math.min(240, Math.round(start.startOffsetX + dx))));
    setOffsetY(Math.max(-240, Math.min(240, Math.round(start.startOffsetY + dy))));
  };

  const handleCanvasPointerEnd = () => {
    setIsDraggingPhoto(false);
    dragStartRef.current = null;
  };

  const renderTicket = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = TEMPLATE_WIDTH;
    const H = TEMPLATE_HEIGHT;
    canvas.width = W;
    canvas.height = H;

    const buffer = templateBufferRef.current;
    if (buffer?.img) {
      ctx.drawImage(buffer.img, 0, 0, W, H);
    } else {
      ctx.fillStyle = '#100900';
      ctx.fillRect(0, 0, W, H);
    }

    const pixels = buffer?.pixels;
    const hasPixels = Boolean(pixels && pixels.length >= W * H * 4);

    // 1. Replace baked sample Ticket Serial (MC-2027-0009) top-right cleanly with locked ticketSerial
    if (hasPixels && pixels) {
      patchRegionVertically(ctx, pixels, W, H, 880, 325, 365, 48);
    }
    const serialText = ticketSerial.trim().slice(0, 28);
    if (serialText) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#FFFFFF';
      let serialFontSize = 40;
      ctx.font = `700 ${serialFontSize}px "JetBrains Mono", monospace`;
      while (serialFontSize > 24 && ctx.measureText(serialText).width > 348) {
        serialFontSize -= 2;
        ctx.font = `700 ${serialFontSize}px "JetBrains Mono", monospace`;
      }
      ctx.fillText(serialText, 1232, 360);
      ctx.textAlign = 'left';
    }

    // 2. Photo Slot (Rounded square with orange rim, clean clipping & rotation/zoom/pan)
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(
      PHOTO_BOX.x + 2,
      PHOTO_BOX.y + 2,
      PHOTO_BOX.size - 4,
      PHOTO_BOX.size - 4,
      PHOTO_BOX.radius - 2,
    );
    ctx.clip();

    ctx.fillStyle = PHOTO_BOX.interiorColor;
    ctx.fillRect(PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.size, PHOTO_BOX.size);

    if (photoImg) {
      const baseScale = Math.max(
        PHOTO_BOX.size / Math.max(1, photoImg.naturalWidth),
        PHOTO_BOX.size / Math.max(1, photoImg.naturalHeight),
      );
      const drawW = photoImg.naturalWidth * baseScale * zoom;
      const drawH = photoImg.naturalHeight * baseScale * zoom;
      const centerX = PHOTO_BOX.x + PHOTO_BOX.size / 2 + offsetX * 2;
      const centerY = PHOTO_BOX.y + PHOTO_BOX.size / 2 + offsetY * 2;

      ctx.translate(centerX, centerY);
      if (rotation !== 0) {
        ctx.rotate((rotation * Math.PI) / 180);
      }
      ctx.drawImage(photoImg, -drawW / 2, -drawH / 2, drawW, drawH);
    } else {
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(241, 229, 210, 0.36)';
      ctx.font = '700 36px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Upload your Photo', PHOTO_BOX.x + PHOTO_BOX.size / 2, PHOTO_BOX.y + PHOTO_BOX.size / 2 - 12);
      ctx.fillStyle = 'rgba(241, 229, 210, 0.25)';
      ctx.font = '500 22px "JetBrains Mono", monospace';
      ctx.fillText(
        'Processed locally in browser',
        PHOTO_BOX.x + PHOTO_BOX.size / 2,
        PHOTO_BOX.y + PHOTO_BOX.size / 2 + 30,
      );
    }
    ctx.restore();

    // Crisp orange border rim around photo box
    ctx.strokeStyle = PHOTO_BOX.strokeColor;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(PHOTO_BOX.x, PHOTO_BOX.y, PHOTO_BOX.size, PHOTO_BOX.size, PHOTO_BOX.radius);
    ctx.stroke();

    // 3. Replace baked Attendee Name (EMMANUEL JOHN) cleanly
    if (hasPixels && pixels) {
      patchRegionVertically(ctx, pixels, W, H, 340, 1276, 892, 78);
    }
    const nameText = (customName || participantName || 'PARTICIPANT').trim().toUpperCase().slice(0, 36);
    if (nameText) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#FFFFFF';
      let nameFontSize = 56;
      ctx.font = `800 ${nameFontSize}px "Plus Jakarta Sans", sans-serif`;
      while (nameFontSize > 28 && ctx.measureText(nameText).width > 790) {
        nameFontSize -= 2;
        ctx.font = `800 ${nameFontSize}px "Plus Jakarta Sans", sans-serif`;
      }
      ctx.fillText(nameText, 786, 1336);
    }

    // 4. Replace baked Event Title inside bottom-top pill cleanly with locked eventTitle
    if (hasPixels && pixels) {
      patchRegionVertically(ctx, pixels, W, H, 464, 1528, 646, 128);
    }
    const titleText = eventTitle.trim();
    if (titleText) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#F5A623';
      let titleFontSize = 40;
      const computeLines = (fontSize: number) => {
        ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        const words = titleText.split(/\s+/);
        const lines: string[] = [];
        let line = '';
        for (const word of words) {
          const next = line ? `${line} ${word}` : word;
          if (ctx.measureText(next).width > 616 && line) {
            lines.push(line);
            line = word;
          } else {
            line = next;
          }
        }
        if (line) lines.push(line);
        return lines;
      };
      let lines = computeLines(titleFontSize);
      while (lines.length > 2 && titleFontSize > 26) {
        titleFontSize -= 2;
        lines = computeLines(titleFontSize);
      }
      const renderedLines = lines.slice(0, 2);
      const lineStep = Math.round(titleFontSize * 1.32);
      const startY =
        renderedLines.length === 1 ? 1606 : 1592 - Math.round(lineStep * 0.28);
      renderedLines.forEach((ln, idx) => {
        ctx.fillText(ln, 791, startY + idx * lineStep);
      });
    }

    // 5. Replace Date & Time pills on the lower-left cleanly with locked dateRange & timeLabel
    if (hasPixels && pixels) {
      patchRegionVertically(ctx, pixels, W, H, 436, 1752, 314, 42);
      patchRegionVertically(ctx, pixels, W, H, 436, 1826, 318, 45);
    }
    const dateText = dateRange.trim().toUpperCase();
    const timeText = timeLabel.trim().toUpperCase();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#F1E5D2';
    if (dateText) {
      let fs = 28;
      ctx.font = `500 ${fs}px "JetBrains Mono", monospace`;
      while (fs > 17 && ctx.measureText(dateText).width > 296) {
        fs -= 1;
        ctx.font = `500 ${fs}px "JetBrains Mono", monospace`;
      }
      ctx.fillText(dateText, 446, 1782);
    }
    if (timeText) {
      let fs = 27;
      ctx.font = `500 ${fs}px "JetBrains Mono", monospace`;
      while (fs > 16 && ctx.measureText(timeText).width > 298) {
        fs -= 1;
        ctx.font = `500 ${fs}px "JetBrains Mono", monospace`;
      }
      ctx.fillText(timeText, 446, 1859);
    }

    // 6. QR Code box (always active, replaces white "Scan code" placeholder)
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(QR_BOX.x, QR_BOX.y, QR_BOX.size, QR_BOX.size);
    if (qrImg) {
      ctx.drawImage(
        qrImg,
        QR_BOX.x + QR_BOX.pad,
        QR_BOX.y + QR_BOX.pad,
        QR_BOX.size - QR_BOX.pad * 2,
        QR_BOX.size - QR_BOX.pad * 2,
      );
    } else {
      ctx.fillStyle = '#100900';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Preparing QR...',
        QR_BOX.x + QR_BOX.size / 2,
        QR_BOX.y + QR_BOX.size / 2 + 8,
      );
    }

    // 7. Bottom URL bar (always active with locked registrationUrl)
    if (hasPixels && pixels) {
      patchRegionVertically(ctx, pixels, W, H, 434, 2102, 736, 38);
    }
    if (registrationUrl) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#F1E5D2';
      let urlFontSize = 19;
      ctx.font = `500 ${urlFontSize}px "JetBrains Mono", monospace`;
      while (urlFontSize > 12 && ctx.measureText(registrationUrl).width > 712) {
        urlFontSize -= 0.5;
        ctx.font = `500 ${urlFontSize}px "JetBrains Mono", monospace`;
      }
      ctx.fillText(registrationUrl, 801, 2128);
    }

    ctx.textAlign = 'left';
  }, [
    customName,
    dateRange,
    eventTitle,
    fontsReadyTick,
    offsetX,
    offsetY,
    participantName,
    photoImg,
    qrImg,
    registrationUrl,
    rotation,
    templateReady,
    ticketSerial,
    timeLabel,
    zoom,
  ]);

  useEffect(() => {
    renderTicket();
  }, [renderTicket]);

  const handleDownloadPng = () => {
    setShareFeedback(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const link = document.createElement('a');
      link.download = `DZN-Africa-Ticket-${ticketSerial}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch {
      setShareFeedback('Could not export ticket image in this browser. Try taking a screenshot or switching browsers.');
    }
  };

  const shareCaption = `I'll be attending "${eventTitle}" with DZN Africa (${dateRange} at ${timeLabel})! Verified Ticket: ${ticketSerial}. Register here: ${registrationUrl}`;

  const handleWebShare = async () => {
    setShareFeedback(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob && navigator.share) {
        const file = new File([blob], `DZN-Africa-Ticket-${ticketSerial}.png`, {
          type: 'image/png',
        });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `${eventTitle} — Attendance Ticket`,
            text: shareCaption,
            files: [file],
          });
          setShareFeedback('Ticket shared successfully.');
          return;
        }
        await navigator.share({
          title: `${eventTitle} — Attendance Ticket`,
          text: shareCaption,
          url: registrationUrl,
        });
        setShareFeedback('Shared event details.');
        return;
      }
      setShareFeedback(
        'Direct file sharing is not supported in this browser. Download the PNG or copy the caption below.',
      );
    } catch {
      // User cancelled share
    }
  };

  return (
    <div className="rounded-2xl bg-white border border-[#E5D9C5] p-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E5D9C5] pb-5 mb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#845522]">
            Your Class Ticket
          </p>
          <h3 className="font-display text-2xl font-bold text-[#100900] mt-1">
            Add Your Photo &amp; Download Ticket
          </h3>
          <p className="text-sm text-[#291B0A]/80 mt-1">
            Your photo stays private on your device and is never saved online.
          </p>
        </div>
        <span className="font-mono text-xs font-semibold text-[#100900] bg-[#F1E5D2] px-3 py-1.5 rounded-lg tabular-nums">
          {ticketSerial}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Controls Column */}
        <div className="lg:col-span-5 space-y-5">
          <div className="space-y-2.5">
            <label
              htmlFor="ticket-photo-upload"
              className="flex items-center justify-center gap-2.5 w-full rounded-xl border-2 border-dashed border-[#845522]/40 hover:border-[#100900] bg-[#FAF7F2] px-4 py-5 cursor-pointer transition-colors"
            >
              <ImagePlus className="w-5 h-5 text-[#845522]" />
              <span className="text-sm font-semibold text-[#100900]">
                {photoImg ? 'Choose a Different Photo' : 'Select Photo from Gallery / Computer'}
              </span>
            </label>
            <input
              id="ticket-photo-upload"
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              onChange={handlePhotoUpload}
              className="hidden"
            />
            {uploadError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-800">
                {uploadError}
              </div>
            )}
            {photoImg && (
              <div className="flex items-center justify-between text-xs text-[#291B0A]/75 px-1">
                <span>Tip: Drag directly on the ticket preview to position your photo.</span>
                <button
                  type="button"
                  onClick={() => {
                    setPhotoImg(null);
                    setUploadError(null);
                    handleResetPhotoFit();
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-red-700 hover:text-red-800 cursor-pointer shrink-0 ml-2"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#845522]">
                Photo Fitting
              </span>
              <button
                type="button"
                onClick={handleResetPhotoFit}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#291B0A] hover:text-[#100900] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Fit</span>
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-[#291B0A] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <ZoomIn className="w-3.5 h-3.5" /> Zoom
                </span>
                <span className="font-mono tabular-nums">{zoom.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min="0.7"
                max="3"
                step="0.05"
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full accent-[#100900]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-[#291B0A] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <Move className="w-3.5 h-3.5" /> Horizontal Position
                </span>
                <span className="font-mono tabular-nums">{offsetX}</span>
              </div>
              <input
                type="range"
                min="-240"
                max="240"
                step="2"
                value={offsetX}
                onChange={(e) => setOffsetX(Number(e.target.value))}
                className="w-full accent-[#100900]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-[#291B0A] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <Move className="w-3.5 h-3.5" /> Vertical Position
                </span>
                <span className="font-mono tabular-nums">{offsetY}</span>
              </div>
              <input
                type="range"
                min="-240"
                max="240"
                step="2"
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                className="w-full accent-[#100900]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-[#291B0A] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <RotateCw className="w-3.5 h-3.5" /> Rotation
                </span>
                <span className="font-mono tabular-nums">{rotation}°</span>
              </div>
              <input
                type="range"
                min="-180"
                max="180"
                step="1"
                value={rotation}
                onChange={(e) => setRotation(Number(e.target.value))}
                className="w-full accent-[#100900]"
              />
            </div>
          </div>

          {/* Attendee Name (Only editable text field on the ticket) */}
          <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 space-y-2">
            <label htmlFor="ticket-name-input" className="block text-xs font-bold uppercase tracking-wider text-[#845522]">
              Attendee Name
            </label>
            <input
              id="ticket-name-input"
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder={participantName}
              maxLength={36}
              className="w-full rounded-lg bg-white border border-[#E5D9C5] px-3.5 py-2.5 text-sm font-semibold text-[#100900] focus:outline-none focus:border-[#845522]"
            />
            <p className="text-[11px] text-[#291B0A]/70">
              Updates live on your pass preview. Ticket ID and event details remain verified and locked.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-bold text-sm px-5 py-3.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Download PNG</span>
            </button>
            <button
              type="button"
              onClick={handleWebShare}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 text-[#100900] font-bold text-sm px-5 py-3.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Share2 className="w-4 h-4" />
              <span>Share Ticket</span>
            </button>
          </div>

          {shareFeedback && <p className="text-xs text-[#845522]">{shareFeedback}</p>}

          <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold text-[#291B0A]">Share Caption</span>
                <button
                  type="button"
                  onClick={() => {
                    void copyTextSafely(shareCaption).then((ok) => {
                      if (ok) {
                        setCopiedCaption(true);
                        setTimeout(() => setCopiedCaption(false), 2000);
                      }
                    });
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#845522] hover:text-[#100900] cursor-pointer"
                >
                  {copiedCaption ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCaption ? 'Copied' : 'Copy Caption'}</span>
                </button>
              </div>
              <p className="text-xs text-[#291B0A]/80 leading-relaxed">{shareCaption}</p>
            </div>

            <div className="pt-2 border-t border-[#E5D9C5] flex items-center justify-between gap-2">
              <span className="text-xs text-[#845522] truncate">{registrationUrl}</span>
              <button
                type="button"
                onClick={() => {
                  void copyTextSafely(registrationUrl).then((ok) => {
                    if (ok) {
                      setCopiedLink(true);
                      setTimeout(() => setCopiedLink(false), 2000);
                    }
                  });
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#100900] shrink-0 cursor-pointer"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedLink ? 'Copied' : 'Copy Link'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Live Canvas Preview Column */}
        <div className="lg:col-span-7 flex justify-center">
          <div className="w-full max-w-[440px] aspect-[2/3] rounded-2xl overflow-hidden border border-[#E5D9C5] bg-[#100900] shadow-lg">
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerEnd}
              onPointerCancel={handleCanvasPointerEnd}
              className={`w-full h-full block touch-none ${
                photoImg ? (isDraggingPhoto ? 'cursor-grabbing' : 'cursor-grab') : ''
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
