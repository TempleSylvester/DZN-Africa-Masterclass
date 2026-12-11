import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, Loader2, Ticket, XCircle } from 'lucide-react';
import type { MasterclassEvent, PublicBootstrap } from './types';
import { PAYSTACK_CURRENCY_CODES } from '../shared/currencies';
import { PublicLanding } from './components/PublicLanding';
import { copyTextSafely } from './utils/clipboard';
import { upsertTicketSession } from './utils/portalStorage';

const ParticipantPortal = lazy(() =>
  import('./components/ParticipantPortal').then((m) => ({ default: m.ParticipantPortal })),
);
const TicketVerifyView = lazy(() =>
  import('./components/TicketVerifyView').then((m) => ({ default: m.TicketVerifyView })),
);
const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard })),
);
const LegalPageView = lazy(() =>
  import('./components/LegalPages').then((m) => ({ default: m.LegalPageView })),
);

const INITIAL_DEFAULT_EVENT: MasterclassEvent = {
  id: 'evt_ai_apps_jan_2027',
  slug: 'learn-how-to-build-apps-websites-using-ai',
  title: 'Learn How to Build Apps/Websites Using AI',
  subtitle: '7-Day Intensive Masterclass by DZN Africa',
  description:
    'A structured 7-day practical training focused on building professional websites, functional web applications, portfolios, and publishing finished projects live—accessible using either a smartphone or a PC.',
  duration: '7 days',
  date_range: '10–16 January 2027',
  time_label: '9 PM WAT',
  timezone: 'WAT (UTC+1)',
  ngn_price: 7000,
  usd_price: 6,
  accepted_currencies: [...PAYSTACK_CURRENCY_CODES],
  device_note:
    'Participants can follow the entire training using either a smartphone or a PC. A PC is not compulsory.',
  learning_outcomes: [
    'Build professional websites from clear prompts and practical layouts',
    'Build functional web applications with real user flows and working logic',
    'Create strong personal and client portfolios ready to showcase online',
    'Publish and launch completed projects live to the web',
  ],
  schedule_items: [],
  resources: [],
  instructions:
    'Join the active community group below for daily session links at 9 PM WAT. Remember to generate and download your attendance ticket.',
  flyer_image_url: '/assets/aistudio/dzn_logo_3f0e2196.jpg',
  website_url: '',
  support_email: '',
  status: 'published',
  registration_open: true,
  is_featured: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const INITIAL_BOOTSTRAP: PublicBootstrap = {
  testing_mode: false,
  paystack_mode: 'live',
  paystack_configured: true,
  paystack_public_key: '',
  paystack_supported_currencies: null,
  exchange_rates: {
    base: 'NGN',
    available: true,
    provider: 'fallback',
    updated_at: '2026-01-01T00:00:00.000Z',
    rates: {
      NGN: 1,
      USD: 0.00065,
      GHS: 0.0095,
      KES: 0.084,
      ZAR: 0.012,
      XOF: 0.39,
    },
  },
  email_configured: true,
  support_email: '',
  events: [INITIAL_DEFAULT_EVENT],
};

function ViewFallback() {
  return (
    <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center">
      <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
    </div>
  );
}

type AppView = 'landing' | 'portal' | 'verify' | 'admin' | 'payment-callback' | 'privacy' | 'terms';

function getNormalizedPath(): string {
  return window.location.pathname.replace(/\/+$/, '').toLowerCase();
}

function isAdminPath(): boolean {
  const path = getNormalizedPath();
  return path === '/admin' || path.endsWith('/admin');
}

function isPrivacyPath(): boolean {
  const path = getNormalizedPath();
  return path === '/privacy' || path.endsWith('/privacy');
}

function isTermsPath(): boolean {
  const path = getNormalizedPath();
  return path === '/terms' || path.endsWith('/terms');
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<PublicBootstrap>(INITIAL_BOOTSTRAP);
  const [selectedEvent, setSelectedEvent] = useState<MasterclassEvent | null>(INITIAL_DEFAULT_EVENT);

  const [view, setView] = useState<AppView>(() => {
    const params = new URLSearchParams(window.location.search);
    const vp = params.get('view');
    if (isAdminPath() || vp === 'admin') return 'admin';
    if (isPrivacyPath() || vp === 'privacy') return 'privacy';
    if (isTermsPath() || vp === 'terms') return 'terms';
    if (vp === 'portal') return 'portal';
    if (vp === 'verify') return 'verify';
    if (vp === 'payment-callback') return 'payment-callback';
    return 'landing';
  });
  const [portalToken, setPortalToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'portal' ? params.get('token') : null;
  });
  const [verifySerial, setVerifySerial] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'verify' ? params.get('serial') : null;
  });
  const [resumeTxRef, setResumeTxRef] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('resume');
  });

  // Payment confirmation check state
  const [callbackState, setCallbackState] = useState<{
    loading: boolean;
    verified: boolean;
    status: string;
    ticket_serial?: string;
    full_name?: string;
    event_title?: string;
    portal_token?: string | null;
    has_session?: boolean;
    error?: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const loadBootstrap = useCallback(async () => {
    try {
      const res = await fetch('/api/public/bootstrap');
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Could not connect to the class page right now. Please refresh in a moment.');
      }
      const data = (await res.json()) as PublicBootstrap & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Could not load class details.');
      setBootstrap(data);

      const params = new URLSearchParams(window.location.search);
      const eventSlug = params.get('event');
      const matched =
        (eventSlug && data.events.find((e) => e.slug === eventSlug || e.id === eventSlug)) ||
        data.events[0] ||
        null;
      setSelectedEvent(matched);
    } catch {
      // Keep bundled default event active so initial landing page never blocks on network latency
    }
  }, []);

  useEffect(() => {
    loadBootstrap();

    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view');
    const tokenParam = params.get('token');
    const serialParam = params.get('serial');
    const resumeParam = params.get('resume');

    if (resumeParam) setResumeTxRef(resumeParam);

    if (isAdminPath() || viewParam === 'admin') {
      setView('admin');
      return;
    }

    if (isPrivacyPath() || viewParam === 'privacy') {
      setView('privacy');
      return;
    }

    if (isTermsPath() || viewParam === 'terms') {
      setView('terms');
      return;
    }

    if (viewParam === 'portal') {
      setView('portal');
      if (tokenParam) {
        setPortalToken(tokenParam);
        const basePath = import.meta.env.BASE_URL || '/';
        window.history.replaceState({}, '', `${basePath}?view=portal`);
      }
    } else if (viewParam === 'verify') {
      setView('verify');
      if (serialParam) setVerifySerial(serialParam);
    } else if (viewParam === 'payment-callback') {
      setView('payment-callback');
      const reference = params.get('reference') || params.get('trxref') || params.get('tx_ref') || '';
      const status = params.get('status') || '';

      setCallbackState({ loading: true, verified: false, status: 'Checking payment...' });
      fetch('/api/payments/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference, status }),
      })
        .then(async (r) => {
          const ct = r.headers.get('content-type') || '';
          if (!ct.includes('application/json')) {
            throw new Error('We could not confirm your payment right now. Please try again shortly.');
          }
          const j = await r.json();
          return { ok: r.ok, j };
        })
        .then(({ j }) => {
          const hasSession = Boolean(
            j.verified && j.session_token && j.session_expires_at && j.ticket_serial,
          );
          if (hasSession) {
            upsertTicketSession({
              ticketSerial: j.ticket_serial,
              participantName: j.full_name,
              eventTitle: j.event_title,
              sessionToken: j.session_token,
              expiresAt: j.session_expires_at,
              accessCode: j.portal_token || null,
              makeActive: true,
            });
          }
          setCallbackState({
            loading: false,
            verified: Boolean(j.verified),
            status: j.status || 'Unknown',
            ticket_serial: j.ticket_serial,
            full_name: j.full_name,
            event_title: j.event_title,
            portal_token: j.portal_token || null,
            has_session: hasSession,
            error: j.error,
          });
        })
        .catch(() => {
          setCallbackState({
            loading: false,
            verified: false,
            status: 'Could Not Confirm Payment',
            error: 'Please check your internet connection and refresh to check your payment again.',
          });
        });
    }
  }, [loadBootstrap]);

  useEffect(() => {
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const vp = params.get('view');
      setResumeTxRef(params.get('resume'));
      if (isAdminPath() || vp === 'admin') setView('admin');
      else if (isPrivacyPath() || vp === 'privacy') setView('privacy');
      else if (isTermsPath() || vp === 'terms') setView('terms');
      else if (vp === 'portal') {
        setPortalToken(params.get('token'));
        setView('portal');
      } else if (vp === 'verify') {
        setVerifySerial(params.get('serial'));
        setView('verify');
      } else setView('landing');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (
    nextView: 'landing' | 'portal' | 'admin' | 'verify' | 'privacy' | 'terms',
    params?: Record<string, string>,
  ) => {
    setView(nextView);
    const basePath = import.meta.env.BASE_URL || '/';
    const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
    if (nextView === 'landing') {
      window.history.pushState({}, '', normalizedBase);
    } else if (nextView === 'privacy' || nextView === 'terms') {
      window.history.pushState({}, '', `${normalizedBase}${nextView}`);
    } else {
      const qs = new URLSearchParams({ view: nextView, ...(params || {}) });
      window.history.pushState({}, '', `${normalizedBase}?${qs.toString()}`);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (view === 'privacy' || view === 'terms') {
    return (
      <Suspense fallback={<ViewFallback />}>
        <LegalPageView
          page={view}
          supportEmail={bootstrap?.support_email}
          onNavigate={navigate}
        />
      </Suspense>
    );
  }

  if (view === 'admin') {
    return (
      <Suspense fallback={<ViewFallback />}>
        <AdminDashboard
          onBackHome={() => navigate('landing')}
          onBootstrapChanged={loadBootstrap}
        />
      </Suspense>
    );
  }

  if (view === 'portal') {
    return (
      <Suspense fallback={<ViewFallback />}>
        <ParticipantPortal
          initialToken={portalToken}
          onBackHome={() => {
            setPortalToken(null);
            navigate('landing');
          }}
          backLabel="Back to Home"
        />
      </Suspense>
    );
  }

  if (view === 'verify') {
    return (
      <Suspense fallback={<ViewFallback />}>
        <TicketVerifyView initialSerial={verifySerial} onBackHome={() => navigate('landing')} />
      </Suspense>
    );
  }

  if (view === 'payment-callback' && callbackState) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-2xl bg-white border border-[#E5D9C5] p-8 text-center space-y-4">
          {callbackState.loading ? (
            <>
              <Loader2 className="w-8 h-8 animate-spin text-[#845522] mx-auto" />
              <h1 className="font-display text-xl font-bold text-[#100900]">
                Confirming Your Payment...
              </h1>
              <p className="text-sm text-[#291B0A]/80">
                Please wait a moment while we confirm your payment and prepare your ticket.
              </p>
            </>
          ) : callbackState.verified ? (
            (() => {
              const generatedAccessCode = callbackState.portal_token || null;
              return (
                <>
                  <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                  <h1 className="font-display text-2xl font-bold text-[#100900]">You&apos;re In!</h1>
                  <p className="text-sm text-[#291B0A]">
                    Your payment is confirmed{callbackState.full_name ? `, ${callbackState.full_name}` : ''}. Your seat and Class Portal are ready.
                  </p>

                  {/* Prominent Ticket & Access Code Receipt Card */}
                  <div className="rounded-2xl bg-[#100900] text-[#F1E5D2] border border-[#845522]/50 p-5 text-left space-y-4 shadow-sm">
                    <div className="flex items-center justify-between gap-2 border-b border-[#845522]/30 pb-3">
                      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#F5A623]">
                        <Ticket className="w-4 h-4" />
                        <span>Ticket &amp; Access Code Receipt</span>
                      </div>
                      {callbackState.full_name && (
                        <span className="text-xs font-medium text-[#F1E5D2]/80 truncate max-w-[160px]">
                          {callbackState.full_name}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-[#F1E5D2]/70">Ticket ID</span>
                      <span className="font-mono text-base font-extrabold text-[#F5A623] tracking-wide">
                        {callbackState.ticket_serial}
                      </span>
                    </div>

                    <div className="pt-3 border-t border-[#845522]/30 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-[#F1E5D2]">Personal Access Code</p>
                          <p className="text-[11px] text-[#F1E5D2]/65">
                            {generatedAccessCode
                              ? 'Use this code to unlock your portal on any device'
                              : 'Session unlocked on this browser'}
                          </p>
                        </div>
                        {generatedAccessCode && (
                          <button
                            type="button"
                            onClick={() => {
                              void copyTextSafely(generatedAccessCode).then((ok) => {
                                if (ok) {
                                  setCopiedCode(true);
                                  setTimeout(() => setCopiedCode(false), 2000);
                                }
                              });
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5A623] hover:bg-[#F5A623]/90 px-3 py-1.5 text-xs font-bold text-[#100900] cursor-pointer shrink-0 transition-colors"
                          >
                            {copiedCode ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Copied!</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>Copy Code</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {generatedAccessCode && (
                        <div className="rounded-xl bg-[#291B0A] border border-[#845522]/40 text-[#F5A623] font-mono text-xs font-bold px-3.5 py-3 break-all select-all">
                          {generatedAccessCode}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-left text-xs text-[#291B0A] leading-relaxed">
                    <strong className="text-[#100900]">Sharing this device?</strong> Copy or take a screenshot of your <strong>Ticket ID</strong> and <strong>Access Code</strong> right now before navigating away or letting someone else register on this browser.
                  </div>

                  <div className="pt-1 flex flex-wrap justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setPortalToken(callbackState.has_session ? null : generatedAccessCode);
                        navigate('portal');
                      }}
                      className="rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-bold text-sm px-6 py-3 cursor-pointer transition-colors"
                    >
                      Open Class Portal
                    </button>
                  </div>
                </>
              );
            })()
          ) : (
            <>
              <XCircle className="w-10 h-10 text-red-600 mx-auto" />
              <h1 className="font-display text-2xl font-bold text-[#100900]">{callbackState.status}</h1>
              <p className="text-sm text-[#291B0A]/80">
                {callbackState.error || 'Your payment was not completed, so no ticket has been issued yet.'}
              </p>
              <button
                type="button"
                onClick={() => navigate('landing')}
                className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-sm px-6 py-3 cursor-pointer"
              >
                Back to Sign Up
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!selectedEvent) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center p-6">
        <div className="max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 text-center space-y-4">
          <h1 className="font-display text-xl font-bold">No Classes Open Right Now</h1>
          <p className="text-sm text-[#845522]">Publish a class from the Admin Console to show it here.</p>
          <button
            type="button"
            onClick={() => navigate('admin')}
            className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-sm px-5 py-2.5 cursor-pointer"
          >
            Admin Console
          </button>
        </div>
      </div>
    );
  }

  return (
    <PublicLanding
      bootstrap={bootstrap}
      selectedEvent={selectedEvent}
      onSelectEvent={setSelectedEvent}
      onNavigate={navigate}
      resumeTxRef={resumeTxRef}
    />
  );
}
