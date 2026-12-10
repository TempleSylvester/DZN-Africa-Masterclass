import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  BookOpen,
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
  Users,
} from 'lucide-react';
import type { PortalSessionData } from '../types';
import { TicketGenerator } from './TicketGenerator';
import { clearPortalSession, loadPortalSession, savePortalSession } from '../utils/portalStorage';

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
  const [tokenInput, setTokenInput] = useState('');
  const [hydrating, setHydrating] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PortalSessionData | null>(null);
  const [savedAccessCode, setSavedAccessCode] = useState<string | null>(() => loadPortalSession()?.accessCode || null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [rotatingCode, setRotatingCode] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  // Code lookup & regeneration state when bulk email delivery fails
  const [showLookup, setShowLookup] = useState(false);
  const [lookupEmail, setLookupEmail] = useState('');
  const [lookupVerifier, setLookupVerifier] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [recoveredInfo, setRecoveredInfo] = useState<{
    full_name: string;
    event_title: string;
    ticket_serial: string;
    access_code: string;
  } | null>(null);

  // Hydrate persisted session BEFORE ever rendering the access code gate
  useEffect(() => {
    let cancelled = false;

    const initPortal = async () => {
      setHydrating(true);
      setError(null);

      try {
        if (initialToken && initialToken.trim()) {
          const rawCode = initialToken.trim();
          const res = await fetch('/api/portal/login', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ access_code: rawCode }),
          });
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok) {
            setData(null);
            setError(json.error || 'We could not open your portal with that link or access code.');
            return;
          }
          const portalData = json as PortalSessionData;
          savePortalSession({
            sessionToken: portalData.session_token,
            expiresAt: portalData.session_expires_at,
            accessCode: rawCode,
          });
          setSavedAccessCode(rawCode);
          setData(portalData);
          return;
        }

        const stored = loadPortalSession();
        const headers: Record<string, string> = {};
        if (stored?.sessionToken) {
          headers.Authorization = `Bearer ${stored.sessionToken}`;
        }

        const res = await fetch('/api/portal/session', {
          method: 'GET',
          credentials: 'include',
          headers,
        });
        const json = await res.json();
        if (cancelled) return;

        if (!res.ok) {
          clearPortalSession();
          setSavedAccessCode(null);
          setData(null);
          if (res.status !== 401 && json?.error) {
            setError(json.error);
          }
          return;
        }

        const portalData = json as PortalSessionData;
        savePortalSession({
          sessionToken: portalData.session_token || stored?.sessionToken,
          expiresAt: portalData.session_expires_at || stored?.expiresAt,
        });
        setSavedAccessCode(loadPortalSession()?.accessCode || null);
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
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'We could not verify that access code.');
        setData(null);
        return;
      }

      const portalData = json as PortalSessionData;
      savePortalSession({
        sessionToken: portalData.session_token,
        expiresAt: portalData.session_expires_at,
        accessCode: cleaned,
      });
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

  const handleLogout = async () => {
    try {
      await fetch('/api/portal/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Clear local session regardless of network state
    }
    clearPortalSession();
    setSavedAccessCode(null);
    setData(null);
    setTokenInput('');
    setError(null);
    setRecoveredInfo(null);
    setRotateError(null);
  };

  const handleRotateCode = async () => {
    setRotatingCode(true);
    setRotateError(null);
    try {
      const stored = loadPortalSession();
      const headers: Record<string, string> = {};
      if (stored?.sessionToken) {
        headers.Authorization = `Bearer ${stored.sessionToken}`;
      }
      const res = await fetch('/api/portal/rotate-code', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      const json = await res.json();
      if (!res.ok) {
        setRotateError(json.error || 'Could not generate a new access code right now.');
        return;
      }
      savePortalSession({
        sessionToken: json.session_token,
        expiresAt: json.session_expires_at,
        accessCode: json.access_code,
      });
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

  const handleRecoverCode = async (e: FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setRecoveredInfo(null);
    setLookupLoading(true);
    try {
      const res = await fetch('/api/portal/recover-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: lookupEmail.trim(),
          verifier: lookupVerifier.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setLookupError(json.error || 'Could not find a paid ticket with those details.');
        return;
      }
      if (json.session_token && json.session_expires_at) {
        savePortalSession({
          sessionToken: json.session_token,
          expiresAt: json.session_expires_at,
          accessCode: json.access_code || null,
        });
      }
      setRecoveredInfo(json);
      setTokenInput(json.access_code || '');
    } catch {
      setLookupError('Could not connect right now. Please try again in a moment.');
    } finally {
      setLookupLoading(false);
    }
  };

  const copyCode = (code: string) => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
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
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-[#845522]">Student Class Portal</span>
          {!hydrating && data && (
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5D9C5] bg-white hover:bg-[#F1E5D2]/60 px-3 py-1.5 text-xs font-semibold text-[#100900] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 text-[#845522]" />
              <span>Switch Account / Log Out</span>
            </button>
          )}
        </div>
      </header>

      <main className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
        {(hydrating || submitting) && (
          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-12 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
            <p className="text-sm text-[#291B0A]">
              {submitting ? 'Verifying your access code...' : 'Checking your saved class session...'}
            </p>
          </div>
        )}

        {!hydrating && !submitting && !data && (
          <div className="max-w-lg mx-auto space-y-5">
            <div className="rounded-2xl bg-white border border-[#E5D9C5] p-8">
              <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center mb-4">
                <KeyRound className="w-5 h-5" />
              </div>
              <h1 className="font-display text-2xl font-bold text-[#100900]">Open Your Class Portal</h1>
              <p className="text-sm text-[#291B0A]/80 mt-2 leading-relaxed">
                Paste the personal <strong>Class Portal Access Code</strong> shown after your payment or inside your confirmation email. Once verified, this browser stays signed in across reloads.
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
                    Didn&apos;t get your confirmation email? Generate a new access code
                  </span>
                </div>
                <span className="text-xs font-bold text-[#845522] shrink-0">
                  {showLookup ? 'Hide' : 'Find Ticket'}
                </span>
              </button>

              {showLookup && (
                <form onSubmit={handleRecoverCode} className="mt-4 pt-4 border-t border-[#E5D9C5] space-y-3">
                  <p className="text-xs text-[#291B0A]/80">
                    Enter the email address and phone number (or payment reference) you used when paying to verify your paid seat and generate a new access code right here.
                  </p>
                  <div>
                    <label htmlFor="recover-email" className="block text-xs font-semibold text-[#291B0A] mb-1">
                      Registered Email Address
                    </label>
                    <input
                      id="recover-email"
                      type="email"
                      required
                      value={lookupEmail}
                      onChange={(e) => setLookupEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#845522]"
                    />
                  </div>
                  <div>
                    <label htmlFor="recover-verifier" className="block text-xs font-semibold text-[#291B0A] mb-1">
                      Phone Number or Payment Reference (DZN-...)
                    </label>
                    <input
                      id="recover-verifier"
                      type="text"
                      required
                      value={lookupVerifier}
                      onChange={(e) => setLookupVerifier(e.target.value)}
                      placeholder="+234 800 000 0000 or DZN-..."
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
                    {lookupLoading ? 'Verifying Payment Record...' : 'Verify Seat & Generate Access Code'}
                  </button>

                  {recoveredInfo && (
                    <div className="rounded-xl bg-[#100900] text-[#F1E5D2] p-4 space-y-2.5 mt-3">
                      <p className="text-xs text-[#F5A623] font-semibold">
                        Ticket Verified for {recoveredInfo.full_name}
                      </p>
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span className="text-[#F1E5D2]/70">Ticket Number</span>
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
                        onClick={() => submitAccessCode(recoveredInfo.access_code)}
                        className="w-full rounded-lg bg-[#F5A623] text-[#100900] font-bold text-xs py-2.5 mt-1 cursor-pointer"
                      >
                        Enter Class Portal Now
                      </button>
                    </div>
                  )}
                </form>
              )}
            </div>
          </div>
        )}

        {!hydrating && !submitting && data && (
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
                Your Class Portal session is saved on this browser for the masterclass duration so refreshes and tab reloads bring you straight back here. Reminder: {data.event.device_note}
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
