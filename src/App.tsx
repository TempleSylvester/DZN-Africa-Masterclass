import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { MasterclassEvent, PublicBootstrap } from './types';
import { PublicLanding } from './components/PublicLanding';
import { ParticipantPortal } from './components/ParticipantPortal';
import { TicketVerifyView } from './components/TicketVerifyView';
import { AdminDashboard } from './components/AdminDashboard';

type AppView = 'landing' | 'portal' | 'verify' | 'admin' | 'payment-callback';

function isAdminPath(): boolean {
  const path = window.location.pathname.replace(/\/+$/, '').toLowerCase();
  return path === '/admin' || path.endsWith('/admin');
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<PublicBootstrap | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<MasterclassEvent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [view, setView] = useState<AppView>(() => {
    const params = new URLSearchParams(window.location.search);
    if (isAdminPath() || params.get('view') === 'admin') return 'admin';
    return 'landing';
  });
  const [portalToken, setPortalToken] = useState<string | null>(null);
  const [portalOpenedFromAdmin, setPortalOpenedFromAdmin] = useState(false);
  const [verifySerial, setVerifySerial] = useState<string | null>(null);
  const [resumeTxRef, setResumeTxRef] = useState<string | null>(null);

  // Payment confirmation check state
  const [callbackState, setCallbackState] = useState<{
    loading: boolean;
    verified: boolean;
    status: string;
    ticket_serial?: string;
    portal_token?: string | null;
    error?: string;
  } | null>(null);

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
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Something went wrong while loading this page.');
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
          setCallbackState({
            loading: false,
            verified: Boolean(j.verified),
            status: j.status || 'Unknown',
            ticket_serial: j.ticket_serial,
            portal_token: j.portal_token,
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

  const navigate = (nextView: 'landing' | 'portal' | 'admin' | 'verify', params?: Record<string, string>) => {
    setPortalOpenedFromAdmin(false);
    setView(nextView);
    const basePath = import.meta.env.BASE_URL || '/';
    if (nextView === 'landing') {
      window.history.replaceState({}, '', basePath);
    } else {
      const qs = new URLSearchParams({ view: nextView, ...(params || {}) });
      window.history.replaceState({}, '', `${basePath}?${qs.toString()}`);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (loadError) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center p-6">
        <div className="max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 text-center">
          <p className="font-display font-bold text-lg text-[#100900]">Page Unavailable</p>
          <p className="text-sm text-[#845522] mt-2">{loadError}</p>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-[#845522]" />
      </div>
    );
  }

  if (view === 'admin') {
    return (
      <AdminDashboard
        onBackHome={() => navigate('landing')}
        onOpenPortal={(token) => {
          setPortalToken(token);
          setPortalOpenedFromAdmin(true);
          setView('portal');
        }}
        onBootstrapChanged={loadBootstrap}
      />
    );
  }

  if (view === 'portal') {
    return (
      <ParticipantPortal
        initialToken={portalToken}
        onBackHome={() => navigate(portalOpenedFromAdmin ? 'admin' : 'landing')}
        backLabel={portalOpenedFromAdmin ? 'Back to Admin Console' : 'Back to Home'}
      />
    );
  }

  if (view === 'verify') {
    return <TicketVerifyView initialSerial={verifySerial} onBackHome={() => navigate('landing')} />;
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
            <>
              <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
              <h1 className="font-display text-2xl font-bold text-[#100900]">You&apos;re In!</h1>
              <p className="text-sm text-[#291B0A]">
                Your ticket number is{' '}
                <span className="font-mono font-bold text-[#100900]">{callbackState.ticket_serial}</span>.
                We&apos;ve also sent your confirmation details to your email.
              </p>
              <div className="pt-3 flex flex-wrap justify-center gap-3">
                {callbackState.portal_token ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPortalToken(callbackState.portal_token || null);
                      navigate('portal');
                    }}
                    className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-sm px-6 py-3 cursor-pointer"
                  >
                    Open Class Portal
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigate('portal')}
                    className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-sm px-6 py-3 cursor-pointer"
                  >
                    Go to Class Portal
                  </button>
                )}
              </div>
            </>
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
