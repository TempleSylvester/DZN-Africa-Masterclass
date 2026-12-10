import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { PortalSessionData } from '../types';
import { TicketGenerator } from './TicketGenerator';

interface ParticipantPortalProps {
  initialToken: string | null;
  onBackHome: () => void;
  backLabel?: string;
}

export function ParticipantPortal({
  initialToken,
  onBackHome,
  backLabel = 'Back to Home',
}: ParticipantPortalProps) {
  const [tokenInput, setTokenInput] = useState(initialToken || '');
  const [activeToken, setActiveToken] = useState<string | null>(initialToken);
  const [loading, setLoading] = useState(Boolean(initialToken));
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PortalSessionData | null>(null);

  const loadPortal = async (token: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/portal/session', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'We could not open your portal with that access code.');
        setData(null);
        return;
      }
      setData(json as PortalSessionData);
      setActiveToken(token);
    } catch {
      setError('Could not connect right now. Please check your internet connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialToken) {
      loadPortal(initialToken);
    }
  }, [initialToken]);

  const handleTokenSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (cleaned.length < 20) {
      setError('Please paste the full access code from your confirmation email.');
      return;
    }
    loadPortal(cleaned);
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900]">
      <header className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex items-center justify-between gap-6 border-b border-[#E5D9C5]">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#291B0A] hover:text-[#100900] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{backLabel}</span>
          </button>
          <div className="bg-[#100900] rounded-lg px-2.5 py-1.5">
            <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-7 w-auto object-contain" />
          </div>
        </div>
        <span className="text-xs font-semibold text-[#845522]">Student Class Portal</span>
      </header>

      <main className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        {loading && (
          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-12 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
            <p className="text-sm text-[#291B0A]">Opening your class portal...</p>
          </div>
        )}

        {!loading && !data && (
          <div className="max-w-lg mx-auto rounded-2xl bg-white border border-[#E5D9C5] p-8">
            <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center mb-4">
              <KeyRound className="w-5 h-5" />
            </div>
            <h1 className="font-display text-2xl font-bold text-[#100900]">Open Your Class Portal</h1>
            <p className="text-sm text-[#291B0A]/80 mt-2 leading-relaxed">
              Click the link from your confirmation email, or paste your personal access code below.
            </p>

            <form onSubmit={handleTokenSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="portal-token-input" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                  Your Access Code
                </label>
                <input
                  id="portal-token-input"
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste your access code here"
                  className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-sm font-mono focus:outline-none focus:border-[#845522]"
                />
              </div>
              {error && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
                  {error}
                </div>
              )}
              <button
                type="submit"
                className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-bold text-sm px-5 py-3 transition-colors cursor-pointer"
              >
                Open Class Portal
              </button>
            </form>
          </div>
        )}

        {!loading && data && (
          <>
            {data.participant.is_test && (
              <div className="rounded-xl bg-[#F5A623] text-[#100900] px-5 py-3 text-sm font-semibold">
                Test Mode Preview: You are viewing a sample student portal.
              </div>
            )}

            {/* Confirmed Seat Banner */}
            <section className="rounded-2xl bg-[#100900] text-[#F1E5D2] p-6 sm:p-8 border border-[#845522]/40">
              <div className="flex flex-wrap items-start justify-between gap-6">
                <div>
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#F5A623]">
                    <ShieldCheck className="w-4 h-4" />
                    <span>{data.participant.status} · Seat Confirmed</span>
                  </div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#F1E5D2] mt-2">
                    Welcome, {data.participant.full_name}
                  </h1>
                  <p className="text-sm text-[#F1E5D2]/80 mt-1">
                    {data.event.title} · {data.event.date_range} · {data.event.time_label}
                  </p>
                </div>

                <div className="rounded-xl bg-[#291B0A] border border-[#845522]/40 px-5 py-3.5 text-right">
                  <p className="text-xs text-[#F1E5D2]/65">Ticket Number</p>
                  <p className="font-mono text-lg font-bold text-[#F5A623] tabular-nums mt-0.5">
                    {data.participant.ticket_serial}
                  </p>
                  <p className="font-mono text-[11px] text-[#F1E5D2]/60 mt-1">
                    Payment Ref: {data.participant.tx_ref}
                  </p>
                </div>
              </div>
              {activeToken && (
                <p className="mt-5 pt-4 border-t border-[#845522]/30 text-xs text-[#F1E5D2]/65">
                  Keep this portal link private. Reminder: {data.event.device_note}
                </p>
              )}
            </section>

            {/* Class Community Groups */}
            <section className="rounded-2xl bg-white border border-[#E5D9C5] p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5D9C5] pb-4 mb-6">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#845522]">
                    <Users className="w-4 h-4" />
                    <span>Class Community</span>
                  </div>
                  <h2 className="font-display text-xl font-bold text-[#100900] mt-1">
                    Join Your Class Group
                  </h2>
                </div>
                <span className="text-xs text-[#845522]">Open groups ready to join</span>
              </div>

              {data.community_links.length === 0 ? (
                <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-6 text-sm text-[#291B0A]">
                  Class group links will appear here as soon as they are shared by the organizers.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {data.community_links.map((link) => (
                    <div
                      key={link.id}
                      className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-5 flex items-center justify-between gap-4"
                    >
                      <div>
                        <p className="text-xs font-semibold text-[#845522]">
                          {link.platform} · {link.status}
                        </p>
                        <h3 className="font-display font-bold text-[#100900] mt-0.5">{link.name}</h3>
                      </div>
                      <a
                        href={link.invite_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-semibold text-xs px-4 py-2.5 transition-colors whitespace-nowrap shrink-0"
                      >
                        <span>Join Group</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Instructions & Class Materials */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 rounded-2xl bg-white border border-[#E5D9C5] p-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#845522] mb-2">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Before We Start</span>
                </div>
                <h2 className="font-display text-lg font-bold text-[#100900] mb-3">How to Get Ready</h2>
                <p className="text-sm text-[#291B0A]/85 leading-relaxed whitespace-pre-line">
                  {data.event.instructions || 'Join a class group above to receive your daily session links.'}
                </p>
              </div>

              <div className="lg:col-span-7 rounded-2xl bg-white border border-[#E5D9C5] p-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#845522] mb-2">
                  <BookOpen className="w-4 h-4" />
                  <span>Class Materials</span>
                </div>
                <h2 className="font-display text-lg font-bold text-[#100900] mb-4">Guides &amp; Links</h2>
                {data.event.resources.length === 0 ? (
                  <p className="text-sm text-[#291B0A]/75">No extra class materials uploaded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {data.event.resources.map((resItem) => (
                      <div
                        key={resItem.id}
                        className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 flex items-center justify-between gap-4"
                      >
                        <div>
                          <p className="font-semibold text-sm text-[#100900]">{resItem.title}</p>
                          <p className="text-xs text-[#291B0A]/75 mt-0.5">{resItem.description}</p>
                        </div>
                        {resItem.url && (
                          <a
                            href={resItem.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-bold text-[#845522] hover:text-[#100900] shrink-0"
                          >
                            <span>Open</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Attendance Ticket Generator */}
            <TicketGenerator
              participantName={data.participant.full_name}
              eventTitle={data.event.title}
              dateRange={data.event.date_range}
              timeLabel={data.event.time_label}
              ticketSerial={data.participant.ticket_serial}
              registrationUrl={data.share_registration_url}
              verifyUrl={data.verify_url}
              isTest={data.participant.is_test}
            />
          </>
        )}
      </main>
    </div>
  );
}
