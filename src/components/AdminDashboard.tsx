import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  Copy,
  Download,
  FileBarChart2,
  FlaskConical,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
  Waypoints,
} from 'lucide-react';
import type { CommunityLink, MasterclassEvent, RegistrationStatus } from '../types';

interface AdminDashboardProps {
  onBackHome: () => void;
  onOpenPortal: (token: string) => void;
  onBootstrapChanged: () => void;
}

type AdminTab =
  | 'overview'
  | 'events'
  | 'participants'
  | 'community'
  | 'emails'
  | 'reports'
  | 'testing'
  | 'audit';

interface AuthStatus {
  initialized: boolean;
  env_passcode_active: boolean;
  authenticated: boolean;
  admin: { email: string; role: string } | null;
}

const REGISTRATION_STATUSES: RegistrationStatus[] = [
  'Registration Started',
  'Checkout Initiated',
  'Payment Pending',
  'Payment Successful',
  'Payment Failed',
  'Payment Cancelled',
  'Payment Abandoned',
  'Refunded',
];

export function AdminDashboard({ onBackHome, onOpenPortal, onBootstrapChanged }: AdminDashboardProps) {
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Login / Setup fields
  const [loginName, setLoginName] = useState('DZN Africa Admin');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Dashboard state
  const [tab, setTab] = useState<AdminTab>('overview');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Data stores
  const [overview, setOverview] = useState<any>(null);
  const [events, setEvents] = useState<MasterclassEvent[]>([]);
  const [editingEvent, setEditingEvent] = useState<MasterclassEvent | null>(null);
  const [creatingEvent, setCreatingEvent] = useState(false);

  const [participants, setParticipants] = useState<any[]>([]);
  const [pSearch, setPSearch] = useState('');
  const [pEventFilter, setPEventFilter] = useState('');
  const [pStatusFilter, setPStatusFilter] = useState('');
  const [pIncludeTest, setPIncludeTest] = useState(false);

  const [communityLinks, setCommunityLinks] = useState<CommunityLink[]>([]);
  const [newLink, setNewLink] = useState({
    event_id: '',
    name: '',
    platform: 'WhatsApp',
    invite_url: '',
    status: 'Active',
    display_order: 1,
  });
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);

  const [emailData, setEmailData] = useState<any>(null);
  const [testEmailAddr, setTestEmailAddr] = useState('');
  const [testEmailType, setTestEmailType] = useState<'purchase_confirmation' | 'incomplete_payment_reminder'>('purchase_confirmation');

  const [reportsData, setReportsData] = useState<any>(null);
  const [testingData, setTestingData] = useState<any>(null);
  const [simForm, setSimForm] = useState({
    event_id: '',
    full_name: 'Adaeze Okafor (Test)',
    email: 'test.participant@example.com',
    phone: '+2348012345678',
    currency: 'NGN',
    outcome: 'Payment Successful',
  });
  const [lastSimPortalToken, setLastSimPortalToken] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);

  const notify = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4500);
  };

  const apiFetch = useCallback(
    async (url: string, options: RequestInit = {}) => {
      const headers = new Headers(options.headers || {});
      if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
      if (options.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(url, { ...options, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401) {
          setAuthToken(null);
        }
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      return data;
    },
    [authToken],
  );

  const checkAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const res = await fetch('/api/admin/auth/status', {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
      const json = (await res.json()) as AuthStatus;
      setAuthStatus(json);
    } catch {
      setAuthError('Unable to reach authentication service.');
    } finally {
      setAuthLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    checkAuthStatus();
  }, [checkAuthStatus]);

  const loadTabData = useCallback(async () => {
    if (!authToken) return;
    try {
      if (tab === 'overview') {
        const d = await apiFetch('/api/admin/overview');
        setOverview(d);
      } else if (tab === 'events') {
        const d = await apiFetch('/api/admin/events');
        setEvents(d.events || []);
      } else if (tab === 'participants') {
        const [evData, pData] = await Promise.all([
          apiFetch('/api/admin/events'),
          apiFetch(
            `/api/admin/participants?search=${encodeURIComponent(pSearch)}&event_id=${encodeURIComponent(pEventFilter)}&status=${encodeURIComponent(pStatusFilter)}&include_test=${pIncludeTest ? '1' : '0'}`,
          ),
        ]);
        setEvents(evData.events || []);
        setParticipants(pData.participants || []);
      } else if (tab === 'community') {
        const [evData, cData] = await Promise.all([
          apiFetch('/api/admin/events'),
          apiFetch('/api/admin/community-links'),
        ]);
        setEvents(evData.events || []);
        setCommunityLinks(cData.links || []);
        if (!newLink.event_id && evData.events?.[0]?.id) {
          setNewLink((prev) => ({ ...prev, event_id: evData.events[0].id }));
        }
      } else if (tab === 'emails') {
        const [evData, eData] = await Promise.all([
          apiFetch('/api/admin/events'),
          apiFetch('/api/admin/emails?include_test=1'),
        ]);
        setEvents(evData.events || []);
        setEmailData(eData);
      } else if (tab === 'reports') {
        const [evData, rData] = await Promise.all([
          apiFetch('/api/admin/events'),
          apiFetch('/api/admin/reports'),
        ]);
        setEvents(evData.events || []);
        setReportsData(rData);
      } else if (tab === 'testing') {
        const [evData, tData] = await Promise.all([
          apiFetch('/api/admin/events'),
          apiFetch('/api/admin/testing/records'),
        ]);
        setEvents(evData.events || []);
        setTestingData(tData);
        if (!simForm.event_id && evData.events?.[0]?.id) {
          setSimForm((prev) => ({ ...prev, event_id: evData.events[0].id }));
        }
      } else if (tab === 'audit') {
        const aData = await apiFetch('/api/admin/audit-logs');
        setAuditLogs(aData.logs || []);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load data');
    }
  }, [authToken, tab, apiFetch, pSearch, pEventFilter, pStatusFilter, pIncludeTest, newLink.event_id, simForm.event_id]);

  useEffect(() => {
    if (authToken) {
      loadTabData();
    }
  }, [authToken, tab, loadTabData]);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint =
        authStatus && !authStatus.initialized && !authStatus.env_passcode_active
          ? '/api/admin/auth/setup'
          : '/api/admin/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: loginName,
          email: loginEmail,
          password: loginPassword,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Authentication failed.');
        return;
      }
      setAuthToken(json.token);
      setLoginPassword('');
      setAuthStatus({
        initialized: true,
        env_passcode_active: Boolean(authStatus?.env_passcode_active),
        authenticated: true,
        admin: json.admin,
      });
    } catch {
      setAuthError('Network error during login.');
    }
  };

  const handleDownloadCsv = async () => {
    if (!authToken) return;
    try {
      const res = await fetch(
        `/api/admin/exports/participants.csv?event_id=${encodeURIComponent(pEventFilter)}&include_test=${pIncludeTest ? '1' : '0'}`,
        { headers: { Authorization: `Bearer ${authToken}` } },
      );
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'dzn-masterclass-participants.csv';
      a.click();
      URL.revokeObjectURL(url);
      notify('ok', 'CSV report downloaded.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Export failed');
    }
  };

  // Auth Gate Render
  if (authLoading && !authStatus) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
      </div>
    );
  }

  if (!authToken) {
    const needsSetup = authStatus && !authStatus.initialized && !authStatus.env_passcode_active;
    return (
      <div className="min-h-screen bg-[#FAF7F2] text-[#100900] flex flex-col">
        <header className="max-w-[960px] w-full mx-auto px-4 py-5 flex items-center justify-between border-b border-[#E5D9C5]">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[#291B0A] hover:text-[#100900] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Public Site</span>
          </button>
          <div className="bg-[#100900] rounded-lg px-2.5 py-1.5">
            <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-7 w-auto object-contain" />
          </div>
        </header>

        <div className="flex-1 flex items-center justify-center p-4">
          <form
            onSubmit={handleAuthSubmit}
            className="w-full max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 space-y-5"
          >
            <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold text-[#100900]">
                {needsSetup ? 'Claim Administrator Account' : 'Admin Dashboard Sign In'}
              </h1>
              <p className="text-sm text-[#291B0A]/80 mt-1">
                {needsSetup
                  ? 'First-run setup: create your primary administrator credentials. Once claimed, this setup route locks automatically.'
                  : 'Protected management console for events, Paystack verification, community links, emails, and reports.'}
              </p>
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-semibold text-[#291B0A] mb-1.5">Admin Name</label>
                <input
                  type="text"
                  required
                  value={loginName}
                  onChange={(e) => setLoginName(e.target.value)}
                  className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2.5 text-sm"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                Administrator Email
              </label>
              <input
                type="email"
                required={!authStatus?.env_passcode_active}
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="admin@dznafrica.com"
                className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                {authStatus?.env_passcode_active ? 'Password or Admin Passcode' : 'Password'}
              </label>
              <input
                type="password"
                required
                minLength={needsSetup ? 8 : 1}
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder={needsSetup ? 'Minimum 8 characters' : 'Enter password'}
                className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2.5 text-sm"
              />
            </div>

            {authError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800">
                {authError}
              </div>
            )}

            <button
              type="submit"
              className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-bold text-sm px-5 py-3 transition-colors cursor-pointer"
            >
              {needsSetup ? 'Claim & Open Dashboard' : 'Sign In to Dashboard'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const navItems: { id: AdminTab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'events', label: 'Events', icon: CalendarDays },
    { id: 'participants', label: 'Participants & Payments', icon: Users },
    { id: 'community', label: 'Community Access', icon: Waypoints },
    { id: 'emails', label: 'Automated Emails', icon: Mail },
    { id: 'reports', label: 'Reports & CSV', icon: FileBarChart2 },
    { id: 'testing', label: 'Website Testing Mode', icon: FlaskConical },
    { id: 'audit', label: 'Audit Log', icon: ShieldAlert },
  ];

  const isTestingBannerOn = overview?.testing_mode || testingData?.testing_mode;

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900] flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-[260px] bg-[#100900] text-[#F1E5D2] shrink-0 flex flex-col justify-between p-5 border-b lg:border-b-0 lg:border-r border-[#845522]/30">
        <div>
          <div className="flex items-center justify-between gap-3 pb-5 border-b border-[#845522]/30">
            <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-8 w-auto rounded object-contain" />
            <button
              type="button"
              onClick={onBackHome}
              className="text-xs text-[#F5A623] hover:underline cursor-pointer"
            >
              Public Site
            </button>
          </div>

          <nav className="mt-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-1 gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs font-medium text-left transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#F5A623] text-[#100900] font-bold'
                      : 'text-[#F1E5D2]/80 hover:bg-[#291B0A]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="mt-6 pt-4 border-t border-[#845522]/30 flex items-center justify-between text-xs">
          <span className="truncate text-[#F1E5D2]/70">{authStatus?.admin?.email}</span>
          <button
            type="button"
            onClick={() => setAuthToken(null)}
            className="inline-flex items-center gap-1 text-[#F5A623] hover:underline cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-5 sm:p-8 space-y-6">
        {isTestingBannerOn && (
          <div className="rounded-xl bg-[#F5A623] text-[#100900] px-5 py-3 text-xs sm:text-sm font-bold flex flex-wrap items-center justify-between gap-3">
            <span>WEBSITE TESTING MODE ENABLED — Test records are strictly excluded from live revenue &amp; live sales.</span>
            <button
              type="button"
              onClick={() => setTab('testing')}
              className="underline cursor-pointer"
            >
              Manage Test Controls
            </button>
          </div>
        )}

        {toast && (
          <div
            className={`rounded-xl px-4 py-3 text-sm font-medium border ${
              toast.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {toast.text}
          </div>
        )}

        {/* OVERVIEW TAB */}
        {tab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold text-[#100900]">Platform Overview</h1>
                <p className="text-xs text-[#845522]">Live production metrics (test records excluded)</p>
              </div>
              <button
                type="button"
                onClick={loadTabData}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white border border-[#E5D9C5] px-4 py-2 text-xs font-semibold hover:border-[#845522] cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="rounded-xl bg-white border border-[#E5D9C5] p-5">
                <p className="text-xs text-[#845522]">Total Events</p>
                <p className="font-display text-2xl font-bold tabular-nums mt-1">{overview.events.total_events}</p>
                <p className="text-xs text-[#291B0A]/70 mt-1">{overview.events.published_events} published</p>
              </div>
              <div className="rounded-xl bg-white border border-[#E5D9C5] p-5">
                <p className="text-xs text-[#845522]">Live Registrations</p>
                <p className="font-display text-2xl font-bold tabular-nums mt-1">{overview.registrations.total_registrations || 0}</p>
                <p className="text-xs text-[#291B0A]/70 mt-1">{overview.registrations.pending_payments || 0} pending/initiated</p>
              </div>
              <div className="rounded-xl bg-[#100900] text-[#F1E5D2] border border-[#100900] p-5">
                <p className="text-xs text-[#F5A623]">Paid Participants</p>
                <p className="font-display text-2xl font-bold tabular-nums mt-1">{overview.registrations.paid_participants || 0}</p>
                <p className="text-xs text-[#F1E5D2]/70 mt-1">
                  {overview.registrations.failed_cancelled_abandoned || 0} failed/cancelled · {overview.registrations.refunds || 0} refunded
                </p>
              </div>
              <div className="rounded-xl bg-white border border-[#E5D9C5] p-5">
                <p className="text-xs text-[#845522]">Emails Sent (Live)</p>
                <p className="font-display text-2xl font-bold tabular-nums mt-1">{overview.email_stats.total_emails || 0}</p>
                <p className="text-xs text-[#291B0A]/70 mt-1">
                  {overview.email_stats.confirmations_sent || 0} receipts · {overview.email_stats.reminders_sent || 0} reminders
                </p>
              </div>
            </div>

            {/* Revenue Grouped Strictly by Currency */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] p-6">
              <h2 className="font-display text-base font-bold text-[#100900] mb-3">
                Verified Revenue Grouped by Currency
              </h2>
              <p className="text-xs text-[#845522] mb-4">
                Currencies are never summed together without an explicit exchange rate.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {['NGN', 'USD'].map((curr) => {
                  const found = (overview.revenue_by_currency || []).find((r: any) => r.currency === curr);
                  const total = found ? Number(found.total_amount) : 0;
                  const count = found ? Number(found.count) : 0;
                  return (
                    <div key={curr} className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 flex items-center justify-between">
                      <div>
                        <p className="text-xs font-semibold text-[#845522]">{curr} Verified Sales</p>
                        <p className="font-display text-2xl font-bold tabular-nums text-[#100900] mt-1">
                          {curr === 'NGN' ? `₦${total.toLocaleString('en-NG')}` : `$${total.toLocaleString('en-US')}`}
                        </p>
                      </div>
                      <span className="text-xs font-mono text-[#291B0A] tabular-nums">{count} paid</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Recent Live Registrations */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-hidden">
              <div className="px-6 py-4 border-b border-[#E5D9C5] flex items-center justify-between">
                <h2 className="font-display text-base font-bold">Recent Live Activity</h2>
                <button type="button" onClick={() => setTab('participants')} className="text-xs font-semibold text-[#845522] cursor-pointer">
                  View All
                </button>
              </div>
              {overview.recent_registrations.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#845522]">
                  No live registrations yet. Use Website Testing Mode to simulate end-to-end flows safely.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                      <tr>
                        <th className="py-3 px-4">Participant</th>
                        <th className="py-3 px-4">Event</th>
                        <th className="py-3 px-4">Amount</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Ticket Serial</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5D9C5]">
                      {overview.recent_registrations.map((r: any) => (
                        <tr key={r.id}>
                          <td className="py-3 px-4 font-medium">{r.full_name}<div className="text-[#845522]">{r.email}</div></td>
                          <td className="py-3 px-4">{r.event_title}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">{r.currency} {r.expected_amount}</td>
                          <td className="py-3 px-4 font-semibold">{r.status}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">{r.ticket_serial || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* EVENTS TAB */}
        {tab === 'events' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold">Event Management</h1>
                <p className="text-xs text-[#845522]">Create, edit, duplicate, publish, unpublish, or archive masterclasses without code changes.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCreatingEvent(true);
                  setEditingEvent({
                    id: '',
                    slug: '',
                    title: '',
                    subtitle: '',
                    description: '',
                    duration: '7 days',
                    date_range: '',
                    time_label: '9 PM WAT',
                    timezone: 'WAT (UTC+1)',
                    ngn_price: 7000,
                    usd_price: 6,
                    accepted_currencies: ['NGN', 'USD'],
                    device_note: 'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
                    learning_outcomes: ['Build professional websites', 'Build functional web applications'],
                    schedule_items: [{ day: 'Day 1', title: 'Foundations', summary: 'Getting started.' }],
                    resources: [],
                    instructions: '',
                    flyer_image_url: `${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`,
                    website_url: '',
                    support_email: '',
                    status: 'draft',
                    registration_open: true,
                    is_featured: false,
                    created_at: '',
                    updated_at: '',
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New Event</span>
              </button>
            </div>

            {editingEvent && (
              <EventEditorForm
                event={editingEvent}
                isNew={creatingEvent}
                onCancel={() => {
                  setEditingEvent(null);
                  setCreatingEvent(false);
                }}
                onSave={async (payload) => {
                  try {
                    if (creatingEvent) {
                      await apiFetch('/api/admin/events', { method: 'POST', body: JSON.stringify(payload) });
                      notify('ok', 'Event created.');
                    } else {
                      await apiFetch(`/api/admin/events/${editingEvent.id}`, { method: 'PUT', body: JSON.stringify(payload) });
                      notify('ok', 'Event updated.');
                    }
                    setEditingEvent(null);
                    setCreatingEvent(false);
                    await loadTabData();
                    onBootstrapChanged();
                  } catch (err) {
                    notify('err', err instanceof Error ? err.message : 'Save failed');
                  }
                }}
              />
            )}

            <div className="grid grid-cols-1 gap-4">
              {events.map((ev) => (
                <div key={ev.id} className="rounded-xl bg-white border border-[#E5D9C5] p-6 flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="text-xs font-semibold text-[#845522]">
                      Status: <span className="uppercase text-[#100900]">{ev.status}</span> · {ev.date_range} · {ev.duration} · {ev.time_label}
                    </div>
                    <h3 className="font-display text-lg font-bold text-[#100900] mt-1">{ev.title}</h3>
                    <p className="text-xs text-[#291B0A]/80 mt-1">
                      Pricing: ₦{ev.ngn_price.toLocaleString('en-NG')} / ${ev.usd_price} · Registration: {ev.registration_open ? 'Open' : 'Closed'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCreatingEvent(false);
                        setEditingEvent(ev);
                      }}
                      className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/admin/events/${ev.id}/duplicate`, { method: 'POST' });
                        notify('ok', 'Event duplicated as draft.');
                        loadTabData();
                      }}
                      className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextStatus = ev.status === 'published' ? 'draft' : 'published';
                        await apiFetch(`/api/admin/events/${ev.id}`, {
                          method: 'PUT',
                          body: JSON.stringify({ status: nextStatus }),
                        });
                        notify('ok', `Event set to ${nextStatus}.`);
                        loadTabData();
                        onBootstrapChanged();
                      }}
                      className="rounded-lg bg-[#100900] text-[#F5A623] px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      {ev.status === 'published' ? 'Unpublish' : 'Publish'}
                    </button>
                    {ev.status !== 'archived' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/events/${ev.id}`, {
                            method: 'PUT',
                            body: JSON.stringify({ status: 'archived', registration_open: false }),
                          });
                          notify('ok', 'Event archived.');
                          loadTabData();
                          onBootstrapChanged();
                        }}
                        className="rounded-lg bg-red-50 text-red-800 border border-red-200 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                      >
                        Archive
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PARTICIPANTS & PAYMENTS TAB */}
        {tab === 'participants' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold">Participants &amp; Payments</h1>
                <p className="text-xs text-[#845522]">Search by name, email, phone, ticket serial, or tx_ref. Unverified payments cannot be forced to paid.</p>
              </div>
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex items-center gap-2 rounded-xl bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Export CSV</span>
              </button>
            </div>

            <div className="rounded-xl bg-white border border-[#E5D9C5] p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-center">
              <input
                type="text"
                value={pSearch}
                onChange={(e) => setPSearch(e.target.value)}
                placeholder="Search name, email, phone, serial..."
                className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
              />
              <select
                value={pEventFilter}
                onChange={(e) => setPEventFilter(e.target.value)}
                className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
              >
                <option value="">All Events</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>{ev.title}</option>
                ))}
              </select>
              <select
                value={pStatusFilter}
                onChange={(e) => setPStatusFilter(e.target.value)}
                className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
              >
                <option value="">All Statuses</option>
                {REGISTRATION_STATUSES.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={pIncludeTest}
                  onChange={(e) => setPIncludeTest(e.target.checked)}
                />
                <span>Include Testing Mode rows</span>
              </label>
            </div>

            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-x-auto">
              {participants.length === 0 ? (
                <div className="p-10 text-center text-sm text-[#845522]">No matching participant records found.</div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                    <tr>
                      <th className="py-3 px-4">Participant</th>
                      <th className="py-3 px-4">Event</th>
                      <th className="py-3 px-4">Amount</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Ticket / Ref</th>
                      <th className="py-3 px-4">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D9C5]">
                    {participants.map((p) => (
                      <tr key={p.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#100900]">{p.full_name} {p.is_test ? '(TEST)' : ''}</div>
                          <div className="text-[#845522]">{p.email} · {p.phone}</div>
                        </td>
                        <td className="py-3 px-4">{p.event_title}</td>
                        <td className="py-3 px-4 font-mono tabular-nums">{p.currency} {p.expected_amount}</td>
                        <td className="py-3 px-4">
                          <span className="font-semibold">{p.status}</span>
                          {p.verification_source && (
                            <div className="text-[11px] text-[#845522]">{p.verification_source}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums">
                          <div>{p.ticket_serial || '—'}</div>
                          <div className="text-[11px] text-[#845522]">{p.tx_ref}</div>
                        </td>
                        <td className="py-3 px-4 space-x-2 whitespace-nowrap">
                          {p.status === 'Payment Successful' && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  await apiFetch(`/api/admin/emails/resend-confirmation/${p.id}`, { method: 'POST' });
                                  notify('ok', 'Confirmation email resent with refreshed portal link.');
                                }}
                                className="text-[#845522] hover:text-[#100900] font-semibold cursor-pointer"
                              >
                                Resend Receipt
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!window.confirm('Mark this confirmed registration as Refunded and revoke ticket access?')) return;
                                  await apiFetch(`/api/admin/participants/${p.id}/status-action`, {
                                    method: 'POST',
                                    body: JSON.stringify({ action: 'mark_refunded' }),
                                  });
                                  notify('ok', 'Marked as Refunded.');
                                  loadTabData();
                                }}
                                className="text-red-700 hover:underline font-semibold cursor-pointer"
                              >
                                Refund
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* COMMUNITY ACCESS MANAGER TAB */}
        {tab === 'community' && (
          <div className="space-y-6">
            <div>
              <h1 className="font-display text-2xl font-bold">Community Access Manager</h1>
              <p className="text-xs text-[#845522] mt-1">
                Platform-independent invitation link manager (WhatsApp, Telegram, Discord, Facebook Groups, Custom). Only Active and Nearly Full links are displayed inside verified participant portals. Rotate or replace links anytime if shared externally.
              </p>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  if (editingLinkId) {
                    await apiFetch(`/api/admin/community-links/${editingLinkId}`, {
                      method: 'PUT',
                      body: JSON.stringify(newLink),
                    });
                    notify('ok', 'Community link updated.');
                    setEditingLinkId(null);
                  } else {
                    await apiFetch('/api/admin/community-links', {
                      method: 'POST',
                      body: JSON.stringify(newLink),
                    });
                    notify('ok', 'Community link added.');
                  }
                  setNewLink((prev) => ({ ...prev, name: '', invite_url: '' }));
                  loadTabData();
                } catch (err) {
                  notify('err', err instanceof Error ? err.message : 'Failed to save link');
                }
              }}
              className="rounded-xl bg-white border border-[#E5D9C5] p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-semibold mb-1">Event</label>
                <select
                  value={newLink.event_id}
                  onChange={(e) => setNewLink({ ...newLink, event_id: e.target.value })}
                  className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Community Name</label>
                <input
                  type="text"
                  required
                  value={newLink.name}
                  onChange={(e) => setNewLink({ ...newLink, name: e.target.value })}
                  placeholder="Cohort 1 Group A"
                  className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Platform</label>
                <select
                  value={newLink.platform}
                  onChange={(e) => setNewLink({ ...newLink, platform: e.target.value })}
                  className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                >
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Telegram">Telegram</option>
                  <option value="Discord">Discord</option>
                  <option value="Facebook Group">Facebook Group</option>
                  <option value="Custom">Custom Platform</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold mb-1">Invitation URL</label>
                <input
                  type="url"
                  required
                  value={newLink.invite_url}
                  onChange={(e) => setNewLink({ ...newLink, invite_url: e.target.value })}
                  placeholder="https://chat.whatsapp.com/..."
                  className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                />
              </div>
              <div className="flex gap-2">
                <select
                  value={newLink.status}
                  onChange={(e) => setNewLink({ ...newLink, status: e.target.value })}
                  className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-2 py-2 text-xs"
                >
                  <option value="Active">Active</option>
                  <option value="Nearly Full">Nearly Full</option>
                  <option value="Full">Full</option>
                  <option value="Inactive">Inactive</option>
                </select>
                <button
                  type="submit"
                  className="rounded-lg bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2 cursor-pointer whitespace-nowrap"
                >
                  {editingLinkId ? 'Save' : 'Add Link'}
                </button>
              </div>
            </form>

            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-hidden">
              {communityLinks.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#845522]">
                  No community invitation links configured yet. Add your WhatsApp, Telegram, Discord, Facebook, or custom URL above.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                    <tr>
                      <th className="py-3 px-4">Order</th>
                      <th className="py-3 px-4">Name &amp; Platform</th>
                      <th className="py-3 px-4">Invitation URL</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D9C5]">
                    {communityLinks.map((l) => (
                      <tr key={l.id}>
                        <td className="py-3 px-4 font-mono tabular-nums">{l.display_order}</td>
                        <td className="py-3 px-4">
                          <div className="font-semibold">{l.name}</div>
                          <div className="text-[#845522]">{l.platform} · {l.event_title}</div>
                        </td>
                        <td className="py-3 px-4 font-mono max-w-[240px] truncate">{l.invite_url}</td>
                        <td className="py-3 px-4">
                          <select
                            value={l.status}
                            onChange={async (e) => {
                              await apiFetch(`/api/admin/community-links/${l.id}`, {
                                method: 'PUT',
                                body: JSON.stringify({ status: e.target.value }),
                              });
                              notify('ok', 'Link status updated.');
                              loadTabData();
                            }}
                            className="rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-2 py-1 text-xs font-semibold"
                          >
                            <option value="Active">Active</option>
                            <option value="Nearly Full">Nearly Full</option>
                            <option value="Full">Full</option>
                            <option value="Inactive">Inactive</option>
                          </select>
                        </td>
                        <td className="py-3 px-4 space-x-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLinkId(l.id);
                              setNewLink({
                                event_id: l.event_id,
                                name: l.name,
                                platform: l.platform,
                                invite_url: l.invite_url,
                                status: l.status,
                                display_order: l.display_order,
                              });
                            }}
                            className="font-semibold text-[#845522] hover:text-[#100900] cursor-pointer"
                          >
                            Edit / Rotate
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm('Delete this community link?')) return;
                              await apiFetch(`/api/admin/community-links/${l.id}`, { method: 'DELETE' });
                              notify('ok', 'Community link deleted.');
                              loadTabData();
                            }}
                            className="text-red-700 hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* AUTOMATED EMAILS TAB */}
        {tab === 'emails' && emailData && (
          <div className="space-y-6">
            <h1 className="font-display text-2xl font-bold">Automated Email Workflows</h1>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiFetch('/api/admin/email-settings', {
                    method: 'PUT',
                    body: JSON.stringify(emailData.settings),
                  });
                  notify('ok', 'Email workflow settings saved.');
                  onBootstrapChanged();
                }}
                className="lg:col-span-7 rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-4"
              >
                <h2 className="font-display text-base font-bold">Sender &amp; Reminder Configuration</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold mb-1">Sender Name</label>
                    <input
                      type="text"
                      value={emailData.settings.sender_name}
                      onChange={(e) =>
                        setEmailData({ ...emailData, settings: { ...emailData.settings, sender_name: e.target.value } })
                      }
                      className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1">Configured Support Email</label>
                    <input
                      type="email"
                      value={emailData.settings.support_email}
                      onChange={(e) =>
                        setEmailData({ ...emailData, settings: { ...emailData.settings, support_email: e.target.value } })
                      }
                      placeholder="support@yourdomain.com"
                      className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Confirmation Email Subject</label>
                  <input
                    type="text"
                    value={emailData.settings.confirmation_subject}
                    onChange={(e) =>
                      setEmailData({ ...emailData, settings: { ...emailData.settings, confirmation_subject: e.target.value } })
                    }
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  />
                </div>

                <div className="pt-3 border-t border-[#E5D9C5] space-y-3">
                  <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(emailData.settings.reminder_enabled)}
                      onChange={(e) =>
                        setEmailData({
                          ...emailData,
                          settings: { ...emailData.settings, reminder_enabled: e.target.checked ? 1 : 0 },
                        })
                      }
                    />
                    <span>Enable Incomplete Payment Follow-up Reminders</span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold mb-1">Delay After Checkout Starts</label>
                      <select
                        value={emailData.settings.reminder_delay_minutes}
                        onChange={(e) =>
                          setEmailData({
                            ...emailData,
                            settings: { ...emailData.settings, reminder_delay_minutes: Number(e.target.value) },
                          })
                        }
                        className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                      >
                        <option value={30}>30 minutes</option>
                        <option value={60}>1 hour (Default)</option>
                        <option value={180}>3 hours</option>
                        <option value={1440}>24 hours</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold mb-1">Max Reminders Per Registration</label>
                      <input
                        type="number"
                        min={1}
                        max={3}
                        value={emailData.settings.reminder_max_count}
                        onChange={(e) =>
                          setEmailData({
                            ...emailData,
                            settings: { ...emailData.settings, reminder_max_count: Number(e.target.value) },
                          })
                        }
                        className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold mb-1">Incomplete Reminder Subject</label>
                    <input
                      type="text"
                      value={emailData.settings.reminder_subject}
                      onChange={(e) =>
                        setEmailData({ ...emailData, settings: { ...emailData.settings, reminder_subject: e.target.value } })
                      }
                      className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <button type="submit" className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-xs px-5 py-2.5 cursor-pointer">
                  Save Email Settings
                </button>
              </form>

              {/* Test Template Box */}
              <div className="lg:col-span-5 rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-4">
                <h2 className="font-display text-base font-bold">Test Email Template</h2>
                <p className="text-xs text-[#845522]">
                  Sends a clearly marked [TEST] preview via Resend if configured, or records a safe simulated test log.
                </p>
                <div>
                  <label className="block text-xs font-semibold mb-1">Template Type</label>
                  <select
                    value={testEmailType}
                    onChange={(e) => setTestEmailType(e.target.value as any)}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  >
                    <option value="purchase_confirmation">Successful Payment Confirmation</option>
                    <option value="incomplete_payment_reminder">Incomplete Payment Reminder</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Test Recipient Email</label>
                  <input
                    type="email"
                    value={testEmailAddr}
                    onChange={(e) => setTestEmailAddr(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const out = await apiFetch('/api/admin/emails/test-template', {
                        method: 'POST',
                        body: JSON.stringify({
                          recipient_email: testEmailAddr,
                          template_type: testEmailType,
                          event_id: events[0]?.id,
                        }),
                      });
                      notify('ok', `Template test recorded (${out.status}).`);
                      loadTabData();
                    } catch (err) {
                      notify('err', err instanceof Error ? err.message : 'Test failed');
                    }
                  }}
                  className="w-full rounded-xl bg-[#F5A623] text-[#100900] font-bold text-xs px-4 py-2.5 cursor-pointer"
                >
                  Send Template Test
                </button>
              </div>
            </div>

            {/* Email Logs Table */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-x-auto">
              <div className="px-5 py-3.5 border-b border-[#E5D9C5] font-display text-sm font-bold">
                Email Delivery History &amp; Provider Status
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                  <tr>
                    <th className="py-2.5 px-4">Recipient</th>
                    <th className="py-2.5 px-4">Workflow</th>
                    <th className="py-2.5 px-4">Provider Status</th>
                    <th className="py-2.5 px-4">Message ID / Error</th>
                    <th className="py-2.5 px-4">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D9C5]">
                  {(emailData.logs || []).map((log: any) => (
                    <tr key={log.id}>
                      <td className="py-2.5 px-4">{log.recipient_email} {log.is_test ? '(TEST)' : ''}</td>
                      <td className="py-2.5 px-4 font-mono">{log.email_type}</td>
                      <td className="py-2.5 px-4 font-semibold">{log.provider_status}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px]">{log.provider_message_id || log.failure_reason || '—'}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums">{log.sent_at || log.created_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* REPORTS & CSV TAB */}
        {tab === 'reports' && reportsData && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold">Scheduled Sales Reports &amp; Exports</h1>
                <p className="text-xs text-[#845522]">Default timezone: Africa/Lagos (WAT). Test-mode records are excluded.</p>
              </div>
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex items-center gap-2 rounded-xl bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download Full CSV</span>
              </button>
            </div>

            {(reportsData.schedules || []).map((sched: any) => (
              <ReportScheduleCard
                key={sched.id}
                schedule={sched}
                events={events}
                onSave={async (updated) => {
                  await apiFetch(`/api/admin/reports/schedules/${sched.id}`, {
                    method: 'PUT',
                    body: JSON.stringify(updated),
                  });
                  notify('ok', 'Report schedule updated.');
                  loadTabData();
                }}
                onRunNow={async () => {
                  const res = await apiFetch(`/api/admin/reports/run-now/${sched.id}`, { method: 'POST' });
                  notify('ok', `Report generated (${res.status}).`);
                  loadTabData();
                }}
              />
            ))}
          </div>
        )}

        {/* WEBSITE TESTING MODE TAB */}
        {tab === 'testing' && testingData && (
          <div className="space-y-6">
            <div className="rounded-xl bg-white border border-[#E5D9C5] p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold">Website Testing Mode</h1>
                <p className="text-xs text-[#845522] mt-1">
                  Safely simulate registrations, Paystack outcomes, ticket serials, participant portals, and automated email reminders without touching live sales.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/admin/testing/toggle', {
                      method: 'POST',
                      body: JSON.stringify({ enabled: !testingData.testing_mode }),
                    });
                    notify('ok', `Testing Mode ${!testingData.testing_mode ? 'enabled' : 'disabled'}.`);
                    loadTabData();
                    onBootstrapChanged();
                  }}
                  className={`rounded-xl font-bold text-xs px-4 py-2.5 cursor-pointer ${
                    testingData.testing_mode ? 'bg-[#F5A623] text-[#100900]' : 'bg-[#100900] text-[#F1E5D2]'
                  }`}
                >
                  {testingData.testing_mode ? 'Testing Mode: ON' : 'Testing Mode: OFF'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!window.confirm('Clear all Website Testing Mode records? Live production records will remain untouched.')) return;
                    await apiFetch('/api/admin/testing/reset', { method: 'POST' });
                    setLastSimPortalToken(null);
                    notify('ok', 'All test records cleared.');
                    loadTabData();
                  }}
                  className="rounded-xl bg-red-50 border border-red-200 text-red-800 font-bold text-xs px-4 py-2.5 cursor-pointer"
                >
                  Reset Test Data
                </button>
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  const res = await apiFetch('/api/admin/testing/simulate', {
                    method: 'POST',
                    body: JSON.stringify(simForm),
                  });
                  if (res.portal_token) {
                    setLastSimPortalToken(res.portal_token);
                  }
                  notify('ok', `Simulated ${simForm.outcome}${res.ticket_serial ? ` · ${res.ticket_serial}` : ''}`);
                  loadTabData();
                } catch (err) {
                  notify('err', err instanceof Error ? err.message : 'Simulation failed');
                }
              }}
              className="rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-4"
            >
              <h2 className="font-display text-base font-bold">Simulate Sample Registration &amp; Payment</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">Event</label>
                  <select
                    value={simForm.event_id}
                    onChange={(e) => setSimForm({ ...simForm, event_id: e.target.value })}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  >
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>{ev.title}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Participant Name</label>
                  <input
                    type="text"
                    value={simForm.full_name}
                    onChange={(e) => setSimForm({ ...simForm, full_name: e.target.value })}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Test Email</label>
                  <input
                    type="email"
                    value={simForm.email}
                    onChange={(e) => setSimForm({ ...simForm, email: e.target.value })}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Currency</label>
                  <select
                    value={simForm.currency}
                    onChange={(e) => setSimForm({ ...simForm, currency: e.target.value })}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  >
                    <option value="NGN">NGN</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Simulated Payment Outcome</label>
                  <select
                    value={simForm.outcome}
                    onChange={(e) => setSimForm({ ...simForm, outcome: e.target.value })}
                    className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
                  >
                    <option value="Payment Successful">Payment Successful</option>
                    <option value="Payment Pending">Payment Pending</option>
                    <option value="Payment Failed">Payment Failed</option>
                    <option value="Payment Cancelled">Payment Cancelled</option>
                    <option value="Payment Abandoned">Payment Abandoned</option>
                    <option value="Checkout Initiated">Checkout Initiated (Incomplete)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
                  >
                    Run Simulation
                  </button>
                </div>
              </div>

              {lastSimPortalToken && (
                <div className="rounded-xl bg-[#F1E5D2] border border-[#845522]/30 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="font-bold">Test Portal Ready!</span> Inspect the participant portal, ticket generator, and community links:
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(lastSimPortalToken);
                        notify('ok', 'Test portal token copied.');
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-white border border-[#E5D9C5] px-3 py-1.5 font-semibold cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Token</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenPortal(lastSimPortalToken)}
                      className="rounded-lg bg-[#100900] text-[#F5A623] px-4 py-1.5 font-bold cursor-pointer"
                    >
                      Open Test Participant Portal
                    </button>
                  </div>
                </div>
              )}
            </form>

            {/* Test Records List */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-x-auto">
              <div className="px-5 py-3.5 border-b border-[#E5D9C5] font-display text-sm font-bold">
                Simulated Test Registrations ({(testingData.registrations || []).length})
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                  <tr>
                    <th className="py-2.5 px-4">Name &amp; Email</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Test Serial</th>
                    <th className="py-2.5 px-4">Reminders</th>
                    <th className="py-2.5 px-4">Test Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D9C5]">
                  {(testingData.registrations || []).map((r: any) => (
                    <tr key={r.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold">{r.full_name}</div>
                        <div className="text-[#845522]">{r.email}</div>
                      </td>
                      <td className="py-2.5 px-4 font-semibold">{r.status}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums">{r.ticket_serial || '—'}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums">{r.reminder_count}</td>
                      <td className="py-2.5 px-4 space-x-3 whitespace-nowrap">
                        {r.status !== 'Payment Successful' && (
                          <>
                            <button
                              type="button"
                              onClick={async () => {
                                const out = await apiFetch(`/api/admin/testing/transition/${r.id}`, {
                                  method: 'POST',
                                  body: JSON.stringify({ action: 'trigger_reminder' }),
                                });
                                notify('ok', `Reminder result: ${out.status}${out.reason ? ` (${out.reason})` : ''}`);
                                loadTabData();
                              }}
                              className="font-semibold text-[#845522] hover:text-[#100900] cursor-pointer"
                            >
                              Trigger Reminder
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const out = await apiFetch(`/api/admin/testing/transition/${r.id}`, {
                                  method: 'POST',
                                  body: JSON.stringify({ action: 'promote_paid' }),
                                });
                                if (out.portal_token) setLastSimPortalToken(out.portal_token);
                                notify('ok', `Promoted to Paid · ${out.ticket_serial}`);
                                loadTabData();
                              }}
                              className="font-bold text-emerald-700 hover:underline cursor-pointer"
                            >
                              Simulate Payment Success
                            </button>
                          </>
                        )}
                        {r.status === 'Payment Successful' && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Confirmed
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* AUDIT LOG TAB */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <h1 className="font-display text-2xl font-bold">Administrative Audit Log</h1>
            <div className="rounded-xl bg-white border border-[#E5D9C5] overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                  <tr>
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-4">Action</th>
                    <th className="py-2.5 px-4">Entity</th>
                    <th className="py-2.5 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5D9C5]">
                  {auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2.5 px-4 font-mono tabular-nums">{a.created_at}</td>
                      <td className="py-2.5 px-4">{a.actor}</td>
                      <td className="py-2.5 px-4 font-semibold">{a.action}</td>
                      <td className="py-2.5 px-4 font-mono">{a.entity_type}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] max-w-xs truncate">{a.details || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function EventEditorForm({
  event,
  isNew,
  onCancel,
  onSave,
}: {
  event: MasterclassEvent;
  isNew: boolean;
  onCancel: () => void;
  onSave: (payload: Partial<MasterclassEvent>) => Promise<void>;
}) {
  const [form, setForm] = useState<MasterclassEvent>(event);
  const [outcomesText, setOutcomesText] = useState(event.learning_outcomes.join('\n'));
  const [saving, setSaving] = useState(false);

  const toggleCurrency = (c: 'NGN' | 'USD') => {
    const exists = form.accepted_currencies.includes(c);
    const next = exists ? form.accepted_currencies.filter((x) => x !== c) : [...form.accepted_currencies, c];
    if (next.length > 0) setForm({ ...form, accepted_currencies: next });
  };

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        await onSave({
          ...form,
          learning_outcomes: outcomesText
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
        });
        setSaving(false);
      }}
      className="rounded-2xl bg-white border border-[#845522]/40 p-6 space-y-4"
    >
      <div className="flex items-center justify-between border-b border-[#E5D9C5] pb-3">
        <h2 className="font-display text-lg font-bold">{isNew ? 'Create Masterclass Event' : `Edit: ${event.title}`}</h2>
        <button type="button" onClick={onCancel} className="text-xs font-semibold text-[#845522] cursor-pointer">
          Cancel
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold mb-1">Event Title</label>
          <input
            type="text"
            required
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Dates</label>
          <input
            type="text"
            required
            value={form.date_range}
            onChange={(e) => setForm({ ...form, date_range: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Duration</label>
          <input
            type="text"
            value={form.duration}
            onChange={(e) => setForm({ ...form, duration: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Time &amp; Timezone</label>
          <input
            type="text"
            value={form.time_label}
            onChange={(e) => setForm({ ...form, time_label: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">NGN Price (₦)</label>
          <input
            type="number"
            min={0}
            value={form.ngn_price}
            onChange={(e) => setForm({ ...form, ngn_price: Number(e.target.value) })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs tabular-nums"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">USD Price ($)</label>
          <input
            type="number"
            min={0}
            value={form.usd_price}
            onChange={(e) => setForm({ ...form, usd_price: Number(e.target.value) })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs tabular-nums"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-6 text-xs">
        <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={form.accepted_currencies.includes('NGN')}
            onChange={() => toggleCurrency('NGN')}
          />
          <span>Accept NGN</span>
        </label>
        <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={form.accepted_currencies.includes('USD')}
            onChange={() => toggleCurrency('USD')}
          />
          <span>Accept USD</span>
        </label>
        <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={form.registration_open}
            onChange={(e) => setForm({ ...form, registration_open: e.target.checked })}
          />
          <span>Registration Open</span>
        </label>
      </div>

      <div>
        <label className="block text-xs font-semibold mb-1">Description</label>
        <textarea
          rows={3}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold mb-1">Device Compatibility Note</label>
        <input
          type="text"
          value={form.device_note}
          onChange={(e) => setForm({ ...form, device_note: e.target.value })}
          className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold mb-1">Learning Outcomes (one per line)</label>
        <textarea
          rows={4}
          value={outcomesText}
          onChange={(e) => setOutcomesText(e.target.value)}
          className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold mb-1">Participant Portal Instructions</label>
        <textarea
          rows={2}
          value={form.instructions}
          onChange={(e) => setForm({ ...form, instructions: e.target.value })}
          className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
        />
      </div>

      <div className="flex justify-end gap-3">
        <button type="button" onClick={onCancel} className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2 text-xs font-semibold cursor-pointer">
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-xl bg-[#100900] text-[#F5A623] font-bold text-xs px-5 py-2 cursor-pointer"
        >
          {saving ? 'Saving...' : 'Save Event'}
        </button>
      </div>
    </form>
  );
}

function ReportScheduleCard({
  schedule,
  events,
  onSave,
  onRunNow,
}: {
  schedule: any;
  events: MasterclassEvent[];
  onSave: (payload: any) => Promise<void>;
  onRunNow: () => Promise<void>;
}) {
  const [form, setForm] = useState(schedule);

  return (
    <div className="rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-base font-bold">{form.name}</h2>
        <button
          type="button"
          onClick={onRunNow}
          className="rounded-lg bg-[#F5A623] text-[#100900] font-bold text-xs px-4 py-2 cursor-pointer"
        >
          Run &amp; Send Now
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <label className="inline-flex items-center gap-2 text-xs font-semibold pb-2 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.enabled)}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked ? 1 : 0 })}
          />
          <span>Enable Scheduled Report</span>
        </label>
        <div>
          <label className="block text-xs font-semibold mb-1">Frequency</label>
          <select
            value={form.frequency}
            onChange={(e) => setForm({ ...form, frequency: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Delivery Time (WAT)</label>
          <input
            type="time"
            value={form.delivery_time_hhmm}
            onChange={(e) => setForm({ ...form, delivery_time_hhmm: e.target.value })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Event Scope</label>
          <select
            value={form.event_id || ''}
            onChange={(e) => setForm({ ...form, event_id: e.target.value || null })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          >
            <option value="">All Events (Aggregate)</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.title}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold mb-1">Recipient Emails</label>
          <input
            type="text"
            value={form.recipient_emails}
            onChange={(e) => setForm({ ...form, recipient_emails: e.target.value })}
            placeholder="ops@domain.com, founder@domain.com"
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs"
          />
        </div>
      </div>

      <div className="flex items-center justify-between pt-2">
        <span className="text-xs text-[#845522]">
          Last run: {form.last_run_at || 'Never'} · Timezone: {form.timezone}
        </span>
        <button
          type="button"
          onClick={() => onSave(form)}
          className="rounded-lg bg-[#100900] text-[#F5A623] font-bold text-xs px-4 py-2 cursor-pointer"
        >
          Save Schedule
        </button>
      </div>
    </div>
  );
}
