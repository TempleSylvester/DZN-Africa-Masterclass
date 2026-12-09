import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, ImagePlus, Move, Share2, ZoomIn } from 'lucide-react';

interface TicketGeneratorProps {
  participantName: string;
  eventTitle: string;
  dateRange: string;
  timeLabel: string;
  ticketSerial: string;
  registrationUrl: string;
  verifyUrl: string;
  isTest?: boolean;
}

export function TicketGenerator({
  participantName,
  eventTitle,
  dateRange,
  timeLabel,
  ticketSerial,
  registrationUrl,
  verifyUrl,
  isTest = false,
}: TicketGeneratorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [photoImg, setPhotoImg] = useState<HTMLImageElement | null>(null);
  const [logoImg, setLogoImg] = useState<HTMLImageElement | null>(null);
  const [qrImg, setQrImg] = useState<HTMLImageElement | null>(null);

  const [zoom, setZoom] = useState(1.1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  // Load official DZN Africa logo once
  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setLogoImg(img);
    img.src = `${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`;
  }, []);

  // Generate QR code image for ticket verification URL
  useEffect(() => {
    QRCode.toDataURL(verifyUrl, {
      width: 240,
      margin: 1,
      color: { dark: '#100900', light: '#F1E5D2' },
    })
      .then((dataUrl) => {
        const img = new Image();
        img.onload = () => setQrImg(img);
        img.src = dataUrl;
      })
      .catch(() => {});
  }, [verifyUrl]);

  const handlePhotoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const img = new Image();
      img.onload = () => {
        setPhotoImg(img);
        setZoom(1.05);
        setOffsetX(0);
        setOffsetY(0);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const renderTicket = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 1080;
    const H = 1350;
    canvas.width = W;
    canvas.height = H;

    // 1. Espresso Background
    ctx.fillStyle = '#100900';
    ctx.fillRect(0, 0, W, H);

    // Subtle warm radial glow behind portrait area
    const grad = ctx.createRadialGradient(W / 2, 540, 40, W / 2, 540, 560);
    grad.addColorStop(0, 'rgba(245, 166, 35, 0.22)');
    grad.addColorStop(0.55, 'rgba(132, 85, 34, 0.14)');
    grad.addColorStop(1, 'rgba(16, 9, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Outer bronze border frame
    ctx.strokeStyle = '#845522';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(36, 36, W - 72, H - 72, 32);
    ctx.stroke();

    // Inner subtle hairline
    ctx.strokeStyle = 'rgba(245, 166, 35, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(54, 54, W - 108, H - 108, 24);
    ctx.stroke();

    // 2. Top Header: Official Logo + Serial Tag
    if (logoImg) {
      const targetH = 74;
      const ratio = logoImg.naturalWidth / Math.max(1, logoImg.naturalHeight);
      const targetW = targetH * ratio;
      ctx.drawImage(logoImg, 84, 86, targetW, targetH);
    } else {
      ctx.fillStyle = '#F1E5D2';
      ctx.font = 'bold 34px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('DZN Africa', 84, 134);
    }

    // Serial block top-right
    ctx.textAlign = 'right';
    ctx.fillStyle = '#F5A623';
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText('ATTENDANCE PASS', W - 84, 108);
    ctx.fillStyle = '#F1E5D2';
    ctx.font = 'bold 26px "JetBrains Mono", monospace';
    ctx.fillText(ticketSerial, W - 84, 144);
    ctx.textAlign = 'left';

    // 3. "I'll Be Attending!" Banner Text
    ctx.fillStyle = '#F5A623';
    ctx.font = '800 54px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText("I'll Be Attending!", W / 2, 246);

    // 4. Portrait Photo Frame (Square rounded with gold rim)
    const boxSize = 420;
    const boxX = (W - boxSize) / 2;
    const boxY = 290;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxSize, boxSize, 36);
    ctx.clip();

    ctx.fillStyle = '#291B0A';
    ctx.fillRect(boxX, boxY, boxSize, boxSize);

    if (photoImg) {
      const imgAspect = photoImg.naturalWidth / Math.max(1, photoImg.naturalHeight);
      let drawW = boxSize;
      let drawH = boxSize;
      if (imgAspect > 1) {
        drawH = boxSize * zoom;
        drawW = drawH * imgAspect;
      } else {
        drawW = boxSize * zoom;
        drawH = drawW / imgAspect;
      }
      const dx = boxX + (boxSize - drawW) / 2 + offsetX * 2;
      const dy = boxY + (boxSize - drawH) / 2 + offsetY * 2;
      ctx.drawImage(photoImg, dx, dy, drawW, drawH);
    } else {
      ctx.fillStyle = 'rgba(241, 229, 210, 0.35)';
      ctx.font = '600 22px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Upload Your Photo', W / 2, boxY + boxSize / 2 - 8);
      ctx.font = '400 18px "DM Sans", sans-serif';
      ctx.fillStyle = 'rgba(241, 229, 210, 0.25)';
      ctx.fillText('Processed locally in your browser', W / 2, boxY + boxSize / 2 + 24);
    }
    ctx.restore();

    // Gold border around photo
    ctx.strokeStyle = '#F5A623';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxSize, boxSize, 36);
    ctx.stroke();

    // 5. Participant Name
    ctx.textAlign = 'center';
    ctx.fillStyle = '#F1E5D2';
    ctx.font = '800 46px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(participantName.slice(0, 32), W / 2, 790);

    // Divider bar
    ctx.fillStyle = '#845522';
    ctx.fillRect(W / 2 - 80, 816, 160, 3);

    // 6. Event Title (wrapped cleanly across up to 2 lines)
    ctx.fillStyle = '#F5A623';
    ctx.font = '700 32px "Plus Jakarta Sans", sans-serif';
    const words = eventTitle.split(' ');
    const lines: string[] = [];
    let currentLine = '';
    for (const w of words) {
      const test = currentLine ? `${currentLine} ${w}` : w;
      if (ctx.measureText(test).width > W - 180) {
        lines.push(currentLine);
        currentLine = w;
      } else {
        currentLine = test;
      }
    }
    if (currentLine) lines.push(currentLine);
    lines.slice(0, 2).forEach((line, idx) => {
      ctx.fillText(line, W / 2, 876 + idx * 42);
    });

    // 7. Bottom Cream Info Strip + QR Code
    const footerY = 1000;
    ctx.fillStyle = '#F1E5D2';
    ctx.beginPath();
    ctx.roundRect(80, footerY, W - 160, 240, 24);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#845522';
    ctx.font = '700 18px "DM Sans", sans-serif';
    ctx.fillText('DATES & TIME', 116, footerY + 54);

    ctx.fillStyle = '#100900';
    ctx.font = '800 28px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(`${dateRange} · ${timeLabel}`, 116, footerY + 94);

    ctx.fillStyle = '#291B0A';
    ctx.font = '500 20px "DM Sans", sans-serif';
    ctx.fillText('Smartphone or PC Supported · Verified Participant', 116, footerY + 136);

    if (registrationUrl) {
      ctx.fillStyle = '#845522';
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.fillText(registrationUrl.replace(/^https?:\/\//, '').slice(0, 44), 116, footerY + 188);
    } else {
      ctx.fillStyle = '#845522';
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.fillText(`Serial: ${ticketSerial}`, 116, footerY + 188);
    }

    if (qrImg) {
      ctx.drawImage(qrImg, W - 275, footerY + 32, 164, 164);
      ctx.fillStyle = '#291B0A';
      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('SCAN TO VERIFY', W - 193, footerY + 216);
      ctx.textAlign = 'left';
    }

    if (isTest) {
      ctx.save();
      ctx.fillStyle = 'rgba(245, 166, 35, 0.9)';
      ctx.font = '700 16px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('WEBSITE TESTING MODE SAMPLE TICKET', W / 2, H - 58);
      ctx.restore();
    }
  }, [dateRange, eventTitle, isTest, logoImg, offsetX, offsetY, participantName, photoImg, qrImg, registrationUrl, ticketSerial, timeLabel, zoom]);

  useEffect(() => {
    renderTicket();
  }, [renderTicket]);

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `DZN-Africa-Ticket-${ticketSerial}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const shareCaption = `I'll be attending "${eventTitle}" with DZN Africa (${dateRange} at ${timeLabel})! Verified Ticket: ${ticketSerial}. Register here: ${registrationUrl}`;

  const handleWebShare = async () => {
    setShareFeedback(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob && navigator.share) {
        const file = new File([blob], `DZN-Africa-Ticket-${ticketSerial}.png`, { type: 'image/png' });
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
      setShareFeedback('Direct file sharing is not supported in this browser. Download the PNG or copy the caption below.');
    } catch {
      // User cancelled share
    }
  };

  return (
    <div className="rounded-2xl bg-white border border-[#E5D9C5] p-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E5D9C5] pb-5 mb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#845522]">
            Official Attendance Ticket Generator
          </p>
          <h3 className="font-display text-2xl font-bold text-[#100900] mt-1">
            Personalize &amp; Download Your Pass
          </h3>
          <p className="text-sm text-[#291B0A]/80 mt-1">
            Your photo is processed locally on your device—it is never uploaded to or stored on our server.
          </p>
        </div>
        <span className="font-mono text-xs font-semibold text-[#100900] bg-[#F1E5D2] px-3 py-1.5 rounded-lg tabular-nums">
          {ticketSerial}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Controls Column */}
        <div className="lg:col-span-5 space-y-5">
          <div>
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
              accept="image/*"
              onChange={handlePhotoUpload}
              className="hidden"
            />
          </div>

          <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 space-y-4">
            <div>
              <div className="flex items-center justify-between text-xs font-semibold text-[#291B0A] mb-1.5">
                <span className="inline-flex items-center gap-1.5">
                  <ZoomIn className="w-3.5 h-3.5" /> Zoom
                </span>
                <span className="font-mono tabular-nums">{zoom.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min="0.8"
                max="2.5"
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
                min="-120"
                max="120"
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
                min="-120"
                max="120"
                step="2"
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                className="w-full accent-[#100900]"
              />
            </div>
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
                    navigator.clipboard.writeText(shareCaption);
                    setCopiedCaption(true);
                    setTimeout(() => setCopiedCaption(false), 2000);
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
                  navigator.clipboard.writeText(registrationUrl);
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 2000);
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
          <div className="w-full max-w-[440px] rounded-2xl overflow-hidden border border-[#E5D9C5] bg-[#100900] shadow-lg">
            <canvas ref={canvasRef} className="w-full h-auto block" />
          </div>
        </div>
      </div>
    </div>
  );
}
