import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  HelpCircle,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Trash2,
  Users,
} from 'lucide-react';
import type { PortalSessionData, RecoveryTicketMatch } from '../types';
import { TicketGenerator } from './TicketGenerator';
import {
  getActiveTicketSession,
  getPortalStoreState,
  getTicketSessionBySerial,
  listSavedTicketSessions,
  removeTicketSession,
  setActiveTicketSerial,
  upsertTicketSession,
  type StoredTicketSession,
} from '../utils/portalStorage';
import { copyTextSafely, getSafeExternalUrl } from '../utils/clipboard';

interface ParticipantPortalProps {
  initialToken: string | null;
  onBackHome: () => void;
  backLabel?: string;
}

function formatPaidDate(iso: string | null | undefined): string {
  if (!iso) return 'Confirmed';
  const normalized = iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function ParticipantPortal({
  initialToken,
  onBackHome,
  backLabel = 'Back to Home',
}: ParticipantPortalProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [hydrating, setHydrating] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PortalSessionData | null>(null);
  const [savedAccessCode, setSavedAccessCode] = useState<string | null>(
    () => getActiveTicketSession()?.accessCode || null,
  );
  const [savedSessions, setSavedSessions] = useState<StoredTicketSession[]>(() => listSavedTicketSessions());
  const [copiedCode, setCopiedCode] = useState(false);
  const [rotatingCode, setRotatingCode] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  // Multi-ticket lookup & recovery state (email and/or phone, no timestamp required)
  const [showLookup, setShowLookup] = useState(false);
  const [lookupEmail, setLookupEmail] = useState('');
  const [lookupPhone, setLookupPhone] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupMatches, setLookupMatches] = useState<RecoveryTicketMatch[] | null>(null);
  const [lookupMultiple, setLookupMultiple] = useState(false);
  const [selectedMatch, setSelectedMatch] = useState<RecoveryTicketMatch | null>(null);
  const [confirmMode, setConfirmMode] = useState<'details' | 'code'>('details');
  const [confirmEmail, setConfirmEmail] = useState('');
  const [confirmPhone, setConfirmPhone] = useState('');
  const [confirmAccessCode, setConfirmAccessCode] = useState('');
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [recoveredInfo, setRecoveredInfo] = useState<{
    full_name: string;
    event_title: string;
    ticket_serial: string;
    confirmed_at?: string;
    access_code: string;
    portalData?: PortalSessionData;
  } | null>(null);

  const syncSavedSessions = () => {
    setSavedSessions(listSavedTicketSessions());
  };

  // Hydrate persisted per-ticket session BEFORE ever rendering the access code gate
  useEffect(() => {
    let cancelled = false;

    const initPortal = async () => {
      setHydrating(true);
      setError(null);
      syncSavedSessions();

      try {
        if (initialToken && initialToken.trim()) {
          const rawCode = initialToken.trim();
          const res = await fetch('/api/portal/login', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ access_code: rawCode }),
          });
          const json = await res.json().catch(() => ({}));
          if (cancelled) return;
          if (!res.ok) {
            setData(null);
            setError(json.error || 'We could not open your portal with that link or access code.');
            return;
          }
          const portalData = json as PortalSessionData;
          upsertTicketSession({
            ticketSerial: portalData.participant.ticket_serial,
            participantName: portalData.participant.full_name,
            eventTitle: portalData.event.title,
            sessionToken: portalData.session_token,
            expiresAt: portalData.session_expires_at,
            accessCode: rawCode,
            makeActive: true,
          });
          syncSavedSessions();
          setSavedAccessCode(rawCode);
          setData(portalData);
          return;
        }

        const storeState = getPortalStoreState();
        const active = getActiveTicketSession();

        // User explicitly chose "Switch Ticket" or logged out on this shared device:
        // stay on the code gate (showing saved sessions) rather than auto-reopening via cookie.
        if (storeState.initialized && !active) {
          setData(null);
          setSavedAccessCode(null);
          return;
        }

        const headers: Record<string, string> = {};
        if (active?.sessionToken) {
          headers.Authorization = `Bearer ${active.sessionToken}`;
        }

        const res = await fetch('/api/portal/session', {
          method: 'GET',
          credentials: 'include',
          headers,
        });
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;

        if (!res.ok) {
          if (active) {
            removeTicketSession(active.ticketSerial);
            syncSavedSessions();
          }
          setSavedAccessCode(null);
          setData(null);
          if (res.status !== 401 && json?.error) {
            setError(json.error);
          }
          return;
        }

        const portalData = json as PortalSessionData;
        upsertTicketSession({
          ticketSerial: portalData.participant.ticket_serial,
          participantName: portalData.participant.full_name,
          eventTitle: portalData.event.title,
          sessionToken: portalData.session_token || active?.sessionToken,
          expiresAt: portalData.session_expires_at || active?.expiresAt,
          makeActive: true,
        });
        syncSavedSessions();
        const storedForTicket = getTicketSessionBySerial(portalData.participant.ticket_serial);
        setSavedAccessCode(storedForTicket?.accessCode || null);
        setData(portalData);
      } catch {
        if (!cancelled) {
          setError('Could not connect right now. Please check your internet connection and refresh.');
        }
      } finally {
        if (!cancelled) {
          setHydrating(false);
        }
      }
    };

    initPortal();
    return () => {
      cancelled = true;
    };
  }, [initialToken]);

  const submitAccessCode = async (rawCode: string) => {
    const cleaned = rawCode.trim();
    if (!cleaned) {
      setError('Please enter the access code from your confirmation screen or email.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/portal/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_code: cleaned }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error || 'We could not verify that access code.');
        setData(null);
        return;
      }

      const portalData = json as PortalSessionData;
      upsertTicketSession({
        ticketSerial: portalData.participant.ticket_serial,
        participantName: portalData.participant.full_name,
        eventTitle: portalData.event.title,
        sessionToken: portalData.session_token,
        expiresAt: portalData.session_expires_at,
        accessCode: cleaned,
        makeActive: true,
      });
      syncSavedSessions();
      setSavedAccessCode(cleaned);
      setData(portalData);
      setTokenInput('');
    } catch {
      setError('Could not connect right now. Please check your internet connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTokenSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitAccessCode(tokenInput);
  };

  const switchToSavedSession = async (session: StoredTicketSession) => {
    setSubmitting(true);
    setError(null);
    setRotateError(null);
    try {
      const res = await fetch('/api/portal/session', {
        method: 'GET',
        credentials: 'include',
        headers: { Authorization: `Bearer ${session.sessionToken}` },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        removeTicketSession(session.ticketSerial);
        syncSavedSessions();
        setData(null);
        setError(json.error || `Session for ${session.ticketSerial} expired. Please verify that ticket again.`);
        return;
      }

      const portalData = json as PortalSessionData;
      upsertTicketSession({
        ticketSerial: portalData.participant.ticket_serial,
        participantName: portalData.participant.full_name,
        eventTitle: portalData.event.title,
        sessionToken: portalData.session_token || session.sessionToken,
        expiresAt: portalData.session_expires_at || session.expiresAt,
        makeActive: true,
      });
      syncSavedSessions();
      const storedForTicket = getTicketSessionBySerial(portalData.participant.ticket_serial);
      setSavedAccessCode(storedForTicket?.accessCode || null);
      setData(portalData);
    } catch {
      setError('Could not switch ticket right now. Please check your internet connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchTicketGate = () => {
    setActiveTicketSerial(null);
    setData(null);
    setSavedAccessCode(null);
    setError(null);
    setRotateError(null);
    setRecoveredInfo(null);
    syncSavedSessions();
  };

  const removeSavedSessionFromDevice = async (ticketSerial: string) => {
    const removingCurrent =
      data?.participant.ticket_serial &&
      data.participant.ticket_serial.toUpperCase() === ticketSerial.toUpperCase();
    removeTicketSession(ticketSerial);
    syncSavedSessions();

    if (removingCurrent) {
      try {
        await fetch('/api/portal/logout', { method: 'POST', credentials: 'include' });
      } catch {
        // Ignore network failure during logout cleanup
      }
      setSavedAccessCode(null);
      setData(null);
      setTokenInput('');
      setError(null);
      setRotateError(null);
    }
  };

  const handleLogout = async () => {
    const activeSerial = data?.participant.ticket_serial || getActiveTicketSession()?.ticketSerial;
    try {
      await fetch('/api/portal/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Clear local session regardless of network state
    }
    if (activeSerial) {
      removeTicketSession(activeSerial);
    } else {
      setActiveTicketSerial(null);
    }
    syncSavedSessions();
    setSavedAccessCode(null);
    setData(null);
    setTokenInput('');
    setError(null);
    setRecoveredInfo(null);
    setRotateError(null);
  };

  const handleRotateCode = async () => {
    if (!data) return;
    setRotatingCode(true);
    setRotateError(null);
    try {
      const stored =
        getTicketSessionBySerial(data.participant.ticket_serial) || getActiveTicketSession();
      const headers: Record<string, string> = {};
      if (stored?.sessionToken) {
        headers.Authorization = `Bearer ${stored.sessionToken}`;
      }
      const res = await fetch('/api/portal/rotate-code', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRotateError(json.error || 'Could not generate a new access code right now.');
        return;
      }
      upsertTicketSession({
        ticketSerial: data.participant.ticket_serial,
        participantName: data.participant.full_name,
        eventTitle: data.event.title,
        sessionToken: json.session_token,
        expiresAt: json.session_expires_at,
        accessCode: json.access_code,
        makeActive: true,
      });
      syncSavedSessions();
      setSavedAccessCode(json.access_code);
      setData((prev) =>
        prev
          ? {
              ...prev,
              participant: {
                ...prev.participant,
                token_hint: json.token_hint || prev.participant.token_hint,
              },
            }
          : prev,
      );
    } catch {
      setRotateError('Could not connect right now. Please try again.');
    } finally {
      setRotatingCode(false);
    }
  };

  const handleRecoverLookup = async (e: FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setRecoveredInfo(null);
    setLookupMatches(null);
    setLookupMultiple(false);
    setSelectedMatch(null);
    setConfirmError(null);
    setConfirmAccessCode('');

    const emailVal = lookupEmail.trim();
    const phoneVal = lookupPhone.trim();
    if (!emailVal && !phoneVal) {
      setLookupError('Enter your email address, your phone number, or both to find your ticket.');
      return;
    }

    setLookupLoading(true);
    try {
      const res = await fetch('/api/portal/recover-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailVal,
          phone: phoneVal,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLookupError(json.error || 'Could not find a paid ticket with those details.');
        return;
      }

      if (json.verified && json.access_code) {
        const portalData = json.participant ? (json as PortalSessionData) : undefined;
        upsertTicketSession({
          ticketSerial: json.ticket_serial,
          participantName: json.full_name,
          eventTitle: json.event_title,
          sessionToken: json.session_token,
          expiresAt: json.session_expires_at,
          accessCode: json.access_code,
          makeActive: true,
        });
        syncSavedSessions();
        setRecoveredInfo({
          full_name: json.full_name,
          event_title: json.event_title || 'DZN Africa Masterclass',
          ticket_serial: json.ticket_serial,
          confirmed_at: json.confirmed_at,
          access_code: json.access_code,
          portalData,
        });
        setTokenInput(json.access_code);
        return;
      }

      // Single-factor or multi-match: render safe list for selection + confirmation
      const matches = Array.isArray(json.matches) ? (json.matches as RecoveryTicketMatch[]) : [];
      setLookupMatches(matches);
      setLookupMultiple(Boolean(json.multiple || matches.length > 1));
      setConfirmEmail(emailVal);
      setConfirmPhone(phoneVal);
      setConfirmMode('details');
      if (matches.length === 1) {
        setSelectedMatch(matches[0]);
      }
    } catch {
      setLookupError('Could not connect right now. Please try again in a moment.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSelectRecoveryTicket = (match: RecoveryTicketMatch) => {
    setSelectedMatch(match);
    setConfirmError(null);
    setConfirmAccessCode('');
    if (!confirmEmail && lookupEmail.trim()) setConfirmEmail(lookupEmail.trim());
    if (!confirmPhone && lookupPhone.trim()) setConfirmPhone(lookupPhone.trim());
  };

  const handleConfirmSelectedTicket = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedMatch) return;

    setConfirmError(null);
    if (confirmMode === 'code' && !confirmAccessCode.trim()) {
      setConfirmError(`Paste the access code for ticket ${selectedMatch.ticket_serial}.`);
      return;
    }
    if (confirmMode === 'details' && (!confirmEmail.trim() || !confirmPhone.trim())) {
      setConfirmError('Enter both your registered email address and phone number to confirm this ticket.');
      return;
    }

    setConfirmLoading(true);
    try {
      const payload =
        confirmMode === 'code'
          ? {
              ticket_serial: selectedMatch.ticket_serial,
              access_code: confirmAccessCode.trim(),
            }
          : {
              ticket_serial: selectedMatch.ticket_serial,
              email: confirmEmail.trim(),
              phone: confirmPhone.trim(),
            };

      const res = await fetch('/api/portal/recover-confirm', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setConfirmError(json.error || `Could not verify ticket ${selectedMatch.ticket_serial}.`);
        return;
      }

      const portalData = json as PortalSessionData & { access_code: string; rotated?: boolean };
      upsertTicketSession({
        ticketSerial: portalData.participant.ticket_serial,
        participantName: portalData.participant.full_name,
        eventTitle: portalData.event.title,
        sessionToken: portalData.session_token,
        expiresAt: portalData.session_expires_at,
        accessCode: portalData.access_code,
        makeActive: true,
      });
      syncSavedSessions();

      if (confirmMode === 'code') {
        setSavedAccessCode(portalData.access_code);
        setData(portalData);
        setLookupMatches(null);
        setSelectedMatch(null);
      } else {
        setRecoveredInfo({
          full_name: portalData.participant.full_name,
          event_title: portalData.event.title,
          ticket_serial: portalData.participant.ticket_serial,
          confirmed_at: portalData.participant.confirmed_at || undefined,
          access_code: portalData.access_code,
          portalData,
        });
        setTokenInput(portalData.access_code);
      }
    } catch {
      setConfirmError('Could not connect right now. Please try again in a moment.');
    } finally {
      setConfirmLoading(false);
    }
  };

  const openRecoveredPortal = () => {
    if (!recoveredInfo) return;
    if (recoveredInfo.portalData) {
      setSavedAccessCode(recoveredInfo.access_code);
      setData(recoveredInfo.portalData);
      return;
    }
    submitAccessCode(recoveredInfo.access_code);
  };

  const copyCode = (code: string) => {
    void copyTextSafely(code).then((ok) => {
      if (ok) {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
      }
    });
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900]">
      <header className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-wrap items-center justify-between gap-4 border-b border-[#E5D9C5]">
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
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold text-[#845522]">Student Class Portal</span>
          {!hydrating && data && (
            <>
              <button
                type="button"
                onClick={handleSwitchTicketGate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5D9C5] bg-white hover:bg-[#F1E5D2]/60 px-3 py-1.5 text-xs font-semibold text-[#100900] cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5 text-[#845522]" />
                <span>Switch Ticket</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5D9C5] bg-white hover:bg-[#F1E5D2]/60 px-3 py-1.5 text-xs font-semibold text-[#100900] cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 text-[#845522]" />
                <span>Log Out</span>
              </button>
            </>
          )}
        </div>
      </header>

      <main className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        {(hydrating || submitting) && (
          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-12 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
            <p className="text-sm text-[#291B0A]">
              {submitting ? 'Opening your ticket session...' : 'Checking your saved class session...'}
            </p>
          </div>
        )}

        {!hydrating && !submitting && !data && (
          <div className="max-w-lg mx-auto space-y-5">
            {savedSessions.length > 0 && (
              <div className="rounded-2xl bg-white border border-[#E5D9C5] p-6 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Ticket className="w-4 h-4 text-[#845522]" />
                    <h2 className="font-display text-base font-bold text-[#100900]">
                      Saved Tickets on This Device
                    </h2>
                  </div>
                  <span className="text-[11px] font-semibold text-[#845522]">
                    {savedSessions.length} verified
                  </span>
                </div>
                <p className="text-xs text-[#291B0A]/80">
                  Sharing a phone or laptop? Tap your own ticket below to jump straight back into class without overwriting anyone else&apos;s session.
                </p>
                <div className="space-y-2">
                  {savedSessions.map((session) => (
                    <div
                      key={session.ticketSerial}
                      className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-3 flex items-center justify-between gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => switchToSavedSession(session)}
                        className="flex-1 text-left cursor-pointer group"
                      >
                        <p className="font-mono text-xs font-bold text-[#845522] group-hover:text-[#100900]">
                          {session.ticketSerial}
                        </p>
                        <p className="text-sm font-semibold text-[#100900]">
                          {session.participantName}
                        </p>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => switchToSavedSession(session)}
                          className="rounded-lg bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] text-xs font-bold px-3 py-1.5 cursor-pointer"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSavedSessionFromDevice(session.ticketSerial)}
                          title={`Remove ${session.ticketSerial} from this device`}
                          className="rounded-lg border border-[#E5D9C5] bg-white hover:bg-red-50 text-[#291B0A]/70 hover:text-red-700 p-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-white border border-[#E5D9C5] p-8">
              <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center mb-4">
                <KeyRound className="w-5 h-5" />
              </div>
              <h1 className="font-display text-2xl font-bold text-[#100900]">Open Your Class Portal</h1>
              <p className="text-sm text-[#291B0A]/80 mt-2 leading-relaxed">
                Paste the personal <strong>Class Portal Access Code</strong> shown after your payment or inside your confirmation email. Each verified ticket is saved separately on this browser.
              </p>

              <form onSubmit={handleTokenSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="portal-token-input" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                    Personal Portal Access Code
                  </label>
                  <input
                    id="portal-token-input"
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Paste your access code here"
                    autoComplete="off"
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

            <div className="rounded-2xl bg-white border border-[#E5D9C5] p-6">
              <button
                type="button"
                onClick={() => setShowLookup((v) => !v)}
                className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <HelpCircle className="w-4 h-4 text-[#845522] shrink-0" />
                  <span className="text-sm font-semibold text-[#100900]">
                    Lost your access code or didn&apos;t receive the email? Find your ticket
                  </span>
                </div>
                <span className="text-xs font-bold text-[#845522] shrink-0">
                  {showLookup ? 'Hide' : 'Find Ticket'}
                </span>
              </button>

              {showLookup && (
                <div className="mt-4 pt-4 border-t border-[#E5D9C5] space-y-4">
                  <form onSubmit={handleRecoverLookup} className="space-y-3">
                    <p className="text-xs text-[#291B0A]/80 leading-relaxed">
                      Search by the <strong>email address</strong> and/or <strong>phone number</strong> used when paying—no payment timestamp or reference needed. If multiple tickets share your details, you can pick your exact ticket below.
                    </p>
                    <div>
                      <label htmlFor="recover-email" className="block text-xs font-semibold text-[#291B0A] mb-1">
                        Email Address <span className="font-normal text-[#291B0A]/65">(or search by phone below)</span>
                      </label>
                      <input
                        id="recover-email"
                        type="email"
                        value={lookupEmail}
                        onChange={(e) => setLookupEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#845522]"
                      />
                    </div>
                    <div>
                      <label htmlFor="recover-phone" className="block text-xs font-semibold text-[#291B0A] mb-1">
                        Phone Number <span className="font-normal text-[#291B0A]/65">(optional if email entered)</span>
                      </label>
                      <input
                        id="recover-phone"
                        type="text"
                        value={lookupPhone}
                        onChange={(e) => setLookupPhone(e.target.value)}
                        placeholder="+234 800 000 0000"
                        className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#845522]"
                      />
                    </div>
                    {lookupError && (
                      <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
                        {lookupError}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={lookupLoading}
                      className="w-full rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 disabled:opacity-60 text-[#100900] font-bold text-xs px-4 py-2.5 transition-colors cursor-pointer"
                    >
                      {lookupLoading ? 'Searching Paid Tickets...' : 'Look Up Paid Ticket'}
                    </button>
                  </form>

                  {lookupMatches && lookupMatches.length > 0 && !recoveredInfo && (
                    <div className="space-y-3 pt-2 border-t border-[#E5D9C5]">
                      <div className="space-y-1">
                        <p className="text-xs font-bold text-[#100900]">
                          {lookupMultiple
                            ? `We found ${lookupMatches.length} paid registrations matching those details`
                            : 'We found 1 matching paid registration'}
                        </p>
                        <p className="text-xs text-[#291B0A]/75">
                          {lookupMultiple
                            ? 'Select your Ticket ID and date paid below, then verify to open your seat.'
                            : 'Select this ticket below and confirm your details or access code to open your portal.'}
                        </p>
                      </div>

                      <div className="space-y-2">
                        {lookupMatches.map((match) => {
                          const isSelected = selectedMatch?.ticket_serial === match.ticket_serial;
                          return (
                            <button
                              key={match.ticket_serial}
                              type="button"
                              onClick={() => handleSelectRecoveryTicket(match)}
                              className={`w-full text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#100900] text-[#F1E5D2] border-[#100900]'
                                  : 'bg-[#FAF7F2] text-[#100900] border-[#E5D9C5] hover:border-[#845522]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-3">
                                <span
                                  className={`font-mono text-xs font-bold ${
                                    isSelected ? 'text-[#F5A623]' : 'text-[#845522]'
                                  }`}
                                >
                                  {match.ticket_serial}
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1 text-[11px] ${
                                    isSelected ? 'text-[#F1E5D2]/80' : 'text-[#291B0A]/70'
                                  }`}
                                >
                                  <Calendar className="w-3 h-3" />
                                  Paid {formatPaidDate(match.confirmed_at)}
                                </span>
                              </div>
                              <p className="text-sm font-bold mt-1">{match.full_name}</p>
                              <p
                                className={`text-xs mt-0.5 ${
                                  isSelected ? 'text-[#F1E5D2]/75' : 'text-[#291B0A]/75'
                                }`}
                              >
                                {match.event_title}
                              </p>
                            </button>
                          );
                        })}
                      </div>

                      {selectedMatch && (
                        <form
                          onSubmit={handleConfirmSelectedTicket}
                          className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#100900]">
                              Verify Ticket {selectedMatch.ticket_serial}
                            </span>
                            <div className="inline-flex rounded-lg bg-white border border-[#E5D9C5] p-0.5 text-[11px] font-semibold">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmMode('details');
                                  setConfirmError(null);
                                }}
                                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                                  confirmMode === 'details'
                                    ? 'bg-[#100900] text-[#F5A623]'
                                    : 'text-[#291B0A]'
                                }`}
                              >
                                Email &amp; Phone
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmMode('code');
                                  setConfirmError(null);
                                }}
                                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                                  confirmMode === 'code'
                                    ? 'bg-[#100900] text-[#F5A623]'
                                    : 'text-[#291B0A]'
                                }`}
                              >
                                Have Code
                              </button>
                            </div>
                          </div>

                          {confirmMode === 'details' ? (
                            <div className="space-y-2.5">
                              <p className="text-[11px] text-[#291B0A]/75">
                                Confirm both the email and phone number used to purchase{' '}
                                <strong>{selectedMatch.ticket_serial}</strong> to issue a new access code for just this ticket.
                              </p>
                              <input
                                type="email"
                                required
                                value={confirmEmail}
                                onChange={(e) => setConfirmEmail(e.target.value)}
                                placeholder="Registered email address"
                                className="w-full rounded-lg bg-white border border-[#E5D9C5] px-3 py-2 text-xs focus:outline-none focus:border-[#845522]"
                              />
                              <input
                                type="text"
                                required
                                value={confirmPhone}
                                onChange={(e) => setConfirmPhone(e.target.value)}
                                placeholder="Registered phone number"
                                className="w-full rounded-lg bg-white border border-[#E5D9C5] px-3 py-2 text-xs focus:outline-none focus:border-[#845522]"
                              />
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <p className="text-[11px] text-[#291B0A]/75">
                                Paste the access code previously generated for{' '}
                                <strong>{selectedMatch.ticket_serial}</strong>.
                              </p>
                              <input
                                type="text"
                                required
                                value={confirmAccessCode}
                                onChange={(e) => setConfirmAccessCode(e.target.value)}
                                placeholder="Paste ticket access code"
                                autoComplete="off"
                                className="w-full rounded-lg bg-white border border-[#E5D9C5] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#845522]"
                              />
                            </div>
                          )}

                          {confirmError && (
                            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
                              {confirmError}
                            </div>
                          )}

                          <button
                            type="submit"
                            disabled={confirmLoading}
                            className="w-full rounded-lg bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
                          >
                            {confirmLoading
                              ? 'Verifying Ticket...'
                              : confirmMode === 'code'
                                ? `Unlock ${selectedMatch.ticket_serial}`
                                : `Verify & Get Code for ${selectedMatch.ticket_serial}`}
                          </button>
                        </form>
                      )}
                    </div>
                  )}

                  {recoveredInfo && (
                    <div className="rounded-xl bg-[#100900] text-[#F1E5D2] p-4 space-y-2.5 mt-3">
                      <p className="text-xs text-[#F5A623] font-semibold">
                        Ticket Verified for {recoveredInfo.full_name}
                      </p>
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span className="text-[#F1E5D2]/70">Ticket ID</span>
                        <span className="font-mono font-bold text-[#F1E5D2]">{recoveredInfo.ticket_serial}</span>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-[#F1E5D2]/70">New Access Code</span>
                          <button
                            type="button"
                            onClick={() => copyCode(recoveredInfo.access_code)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#845522]/60 px-2 py-1 text-[11px] font-semibold text-[#F5A623] cursor-pointer"
                          >
                            {copiedCode ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                        <div className="rounded-lg bg-[#291B0A] text-[#F5A623] font-mono text-xs font-bold px-3 py-2 break-all select-all">
                          {recoveredInfo.access_code}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={openRecoveredPortal}
                        className="w-full rounded-lg bg-[#F5A623] text-[#100900] font-bold text-xs py-2.5 mt-1 cursor-pointer"
                      >
                        Enter Class Portal Now
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {!hydrating && !submitting && data && (
          <>

            {savedSessions.length > 1 && (
              <section className="rounded-2xl bg-white border border-[#E5D9C5] px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#291B0A]">
                  <ArrowRightLeft className="w-4 h-4 text-[#845522] shrink-0" />
                  <span>Saved Tickets on This Device:</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {savedSessions.map((session) => {
                    const isCurrent =
                      session.ticketSerial.toUpperCase() ===
                      data.participant.ticket_serial.toUpperCase();
                    return (
                      <div
                        key={session.ticketSerial}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs ${
                          isCurrent
                            ? 'bg-[#100900] text-[#F5A623] border-[#100900] font-bold'
                            : 'bg-[#FAF7F2] text-[#100900] border-[#E5D9C5]'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={isCurrent}
                          onClick={() => switchToSavedSession(session)}
                          className={`inline-flex items-center gap-1.5 ${
                            isCurrent ? 'cursor-default' : 'hover:text-[#845522] cursor-pointer'
                          }`}
                        >
                          <span className="font-mono">{session.ticketSerial}</span>
                          <span>· {session.participantName.split(' ')[0]}</span>
                        </button>
                        {!isCurrent && (
                          <button
                            type="button"
                            onClick={() => removeSavedSessionFromDevice(session.ticketSerial)}
                            title={`Remove ${session.ticketSerial}`}
                            className="text-[#291B0A]/60 hover:text-red-700 cursor-pointer ml-1"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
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

                <div className="rounded-xl bg-[#291B0A] border border-[#845522]/40 px-5 py-3.5 text-right space-y-2.5 max-w-full sm:max-w-sm">
                  <div>
                    <p className="text-xs text-[#F1E5D2]/65">Ticket Number</p>
                    <p className="font-mono text-lg font-bold text-[#F5A623] tabular-nums mt-0.5">
                      {data.participant.ticket_serial}
                    </p>
                  </div>
                  <div className="pt-2 border-t border-[#845522]/30 text-left space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-[11px] text-[#F1E5D2]/70">Portal Access Code</p>
                      <div className="flex items-center gap-1.5">
                        {savedAccessCode && (
                          <button
                            type="button"
                            onClick={() => copyCode(savedAccessCode)}
                            className="rounded-lg border border-[#845522]/50 bg-[#100900] hover:bg-[#100900]/80 px-2 py-1 text-[11px] font-semibold text-[#F5A623] inline-flex items-center gap-1 cursor-pointer"
                          >
                            {copiedCode ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleRotateCode}
                          disabled={rotatingCode}
                          title="Generate a new access code"
                          className="rounded-lg border border-[#845522]/50 bg-[#100900] hover:bg-[#100900]/80 disabled:opacity-60 px-2 py-1 text-[11px] font-semibold text-[#F1E5D2] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${rotatingCode ? 'animate-spin' : ''}`} />
                          <span>{savedAccessCode ? 'New Code' : 'Generate Code'}</span>
                        </button>
                      </div>
                    </div>
                    {savedAccessCode ? (
                      <p className="font-mono text-[11px] font-bold text-[#F1E5D2] bg-[#100900] rounded-lg px-2.5 py-1.5 break-all select-all">
                        {savedAccessCode}
                      </p>
                    ) : (
                      <p className="font-mono text-xs text-[#F1E5D2]/80">
                        {data.participant.token_hint ? `${data.participant.token_hint}••••••••` : 'Session active'} · click Generate Code to copy a fresh code
                      </p>
                    )}
                    {rotateError && <p className="text-[11px] text-red-300">{rotateError}</p>}
                  </div>
                  <p className="font-mono text-[11px] text-[#F1E5D2]/60 text-left">
                    Payment Ref: {data.participant.tx_ref}
                  </p>
                </div>
              </div>
              <p className="mt-5 pt-4 border-t border-[#845522]/30 text-xs text-[#F1E5D2]/75">
                This ticket session is saved under {data.participant.ticket_serial} on this browser without overwriting other tickets on shared devices. Use <strong>Switch Ticket</strong> above whenever someone else wants to open their seat. Reminder: {data.event.device_note}
              </p>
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
                  {data.community_links.map((link) => {
                    const safeInviteUrl = getSafeExternalUrl(link.invite_url);
                    return (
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
                        {safeInviteUrl && (
                          <a
                            href={safeInviteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-semibold text-xs px-4 py-2.5 transition-colors whitespace-nowrap shrink-0"
                          >
                            <span>Join Group</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    );
                  })}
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
                    {data.event.resources.map((resItem) => {
                      const safeResourceUrl = getSafeExternalUrl(resItem.url);
                      return (
                        <div
                          key={resItem.id}
                          className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 flex items-center justify-between gap-4"
                        >
                          <div>
                            <p className="font-semibold text-sm text-[#100900]">{resItem.title}</p>
                            <p className="text-xs text-[#291B0A]/75 mt-0.5">{resItem.description}</p>
                          </div>
                          {safeResourceUrl && (
                            <a
                              href={safeResourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-bold text-[#845522] hover:text-[#100900] shrink-0"
                            >
                              <span>Open</span>
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      );
                    })}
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
            />
          </>
        )}
      </main>
    </div>
  );
}
