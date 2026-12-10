import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileBarChart2,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Waypoints,
} from 'lucide-react';
import type { CommunityLink, MasterclassEvent, RegistrationStatus } from '../types';
import {
  PAYSTACK_CURRENCIES,
  PAYSTACK_CURRENCY_CODES,
  formatCurrencyAmount,
  normalizeAcceptedCurrencies,
  type SupportedCurrency,
} from '../../shared/currencies';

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
  | 'access'
  | 'audit';

interface AdminIdentity {
  email: string;
  name?: string;
  role: string;
  is_master: boolean;
}

interface ManagedAdminUser {
  id: string;
  email: string;
  name: string;
  role: string;
  is_master: boolean;
  is_active: boolean;
  added_by: string | null;
  created_at: string;
}

interface AuthStatus {
  authenticated: boolean;
  stage: 'unauthenticated' | 'passcode_pending' | 'authenticated';
  admin: AdminIdentity | null;
  pending_admin: AdminIdentity | null;
  primary_email: string;
  has_backup_email: boolean;
  backup_email_masked: string | null;
  google_client_id: string;
  supabase_url: string;
  supabase_publishable_key: string;
  google_signin_configured: boolean;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            element: HTMLElement,
            options: { theme?: string; size?: string; width?: number | string; text?: string; shape?: string },
          ) => void;
        };
      };
    };
  }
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

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64UrlEncodeBytes(random);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncodeBytes(new Uint8Array(digest));
  return { verifier, challenge };
}

export function AdminDashboard({ onBackHome, onOpenPortal, onBootstrapChanged }: AdminDashboardProps) {
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [pendingAdmin, setPendingAdmin] = useState<AdminIdentity | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Layer 2: Admin Passcode input (never hardcoded or stored in client)
  const [passcodeInput, setPasscodeInput] = useState('');
  const gsiButtonRef = useRef<HTMLDivElement | null>(null);
  const [gsiReady, setGsiReady] = useState(false);

  // Passcode recovery fields
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryTarget, setRecoveryTarget] = useState<'primary' | 'backup'>('primary');
  const [recoveryCodeSent, setRecoveryCodeSent] = useState(false);
  const [recoveryRecipientMasked, setRecoveryRecipientMasked] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryNewPassword, setRecoveryNewPassword] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);

  // Master-only Admin Access & Backup Management state
  const [backupEmailInput, setBackupEmailInput] = useState('');
  const [savedBackupEmail, setSavedBackupEmail] = useState('');
  const [backupAdminEnabled, setBackupAdminEnabled] = useState(false);
  const [managedAdmins, setManagedAdmins] = useState<ManagedAdminUser[]>([]);
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [savingSecurity, setSavingSecurity] = useState(false);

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

  const resetSessionToGoogleSignIn = useCallback(() => {
    setAuthToken(null);
    setChallengeToken(null);
    setPendingAdmin(null);
    setPasscodeInput('');
  }, []);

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
          resetSessionToGoogleSignIn();
        }
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      return data;
    },
    [authToken, resetSessionToGoogleSignIn],
  );

  const checkAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const activeBearer = authToken || challengeToken;
      const res = await fetch('/api/admin/auth/status', {
        headers: activeBearer ? { Authorization: `Bearer ${activeBearer}` } : {},
      });
      const json = (await res.json()) as AuthStatus;
      setAuthStatus(json);
      if (json.stage === 'unauthenticated') {
        setAuthToken(null);
        setChallengeToken(null);
        setPendingAdmin(null);
      }
    } catch {
      setAuthError('Unable to reach authentication service.');
    } finally {
      setAuthLoading(false);
    }
  }, [authToken, challengeToken]);

  useEffect(() => {
    checkAuthStatus();
  }, [checkAuthStatus]);

  const submitGoogleCredential = useCallback(
    async (payload: { id_token?: string; supabase_access_token?: string }) => {
      setAuthError(null);
      setAuthInfo(null);
      setAuthBusy(true);
      try {
        const res = await fetch('/api/admin/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (!res.ok) {
          setAuthError(json.error || 'Google Sign-In was not authorized.');
          return;
        }
        setChallengeToken(json.challenge_token);
        setPendingAdmin(json.pending_admin);
        setPasscodeInput('');
      } catch {
        setAuthError('Network error while verifying Google account.');
      } finally {
        setAuthBusy(false);
      }
    },
    [],
  );

  // Load Google Identity Services button whenever on Stage 1 Google Sign-In screen
  useEffect(() => {
    const clientId = authStatus?.google_client_id?.trim();
    if (authToken || challengeToken || recoveryMode || !clientId) return;

    let cancelled = false;
    const renderBtn = () => {
      if (cancelled || !gsiButtonRef.current || !window.google?.accounts?.id) return;
      gsiButtonRef.current.innerHTML = '';
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => {
          if (response?.credential) {
            submitGoogleCredential({ id_token: response.credential });
          } else {
            setAuthError('Google Sign-In did not return a credential.');
          }
        },
      });
      window.google.accounts.id.renderButton(gsiButtonRef.current, {
        theme: 'filled_black',
        size: 'large',
        width: 340,
        text: 'signin_with',
        shape: 'rectangular',
      });
      setGsiReady(true);
    };

    if (window.google?.accounts?.id) {
      renderBtn();
      return () => {
        cancelled = true;
      };
    }

    const existing = document.querySelector<HTMLScriptElement>('script[data-dzn-gsi="true"]');
    if (existing) {
      existing.addEventListener('load', renderBtn);
      return () => {
        cancelled = true;
        existing.removeEventListener('load', renderBtn);
      };
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.dznGsi = 'true';
    script.onload = renderBtn;
    document.head.appendChild(script);

    return () => {
      cancelled = true;
    };
  }, [authStatus?.google_client_id, authToken, challengeToken, recoveryMode, submitGoogleCredential]);

  const handleSupabaseGoogleSignIn = async () => {
    if (!authStatus?.supabase_url || !authStatus?.supabase_publishable_key) return;
    setAuthError(null);
    setAuthInfo(null);
    setAuthBusy(true);

    try {
      const { verifier, challenge } = await createPkcePair();
      const redirectTo = `${window.location.origin}/auth/callback`;
      const authorizeUrl = new URL(`${authStatus.supabase_url}/auth/v1/authorize`);
      authorizeUrl.searchParams.set('provider', 'google');
      authorizeUrl.searchParams.set('redirect_to', redirectTo);
      authorizeUrl.searchParams.set('code_challenge', challenge);
      authorizeUrl.searchParams.set('code_challenge_method', 's256');
      authorizeUrl.searchParams.set('prompt', 'select_account');

      const width = 520;
      const height = 640;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      const popup = window.open(
        authorizeUrl.toString(),
        'dzn_google_oauth',
        `width=${width},height=${height},left=${left},top=${top},popup=yes`,
      );

      if (!popup) {
        setAuthBusy(false);
        setAuthError('Pop-up was blocked by your browser. Allow pop-ups for this site and try again.');
        return;
      }

      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        window.clearInterval(closedTimer);
      };

      const closedTimer = window.setInterval(() => {
        if (popup.closed) {
          cleanup();
          setAuthBusy(false);
        }
      }, 400);

      const onMessage = async (event: MessageEvent) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data as {
          type?: string;
          code?: string;
          access_token?: string;
          error?: string;
        };
        if (!data || data.type !== 'DZN_GOOGLE_OAUTH_CALLBACK') return;
        cleanup();
        try {
          if (!popup.closed) popup.close();
        } catch {
          // Ignore popup close errors
        }

        if (data.error) {
          setAuthBusy(false);
          setAuthError(data.error);
          return;
        }

        let accessToken = data.access_token || '';
        if (!accessToken && data.code) {
          const tokenRes = await fetch(`${authStatus.supabase_url}/auth/v1/token?grant_type=pkce`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: authStatus.supabase_publishable_key,
            },
            body: JSON.stringify({
              auth_code: data.code,
              code_verifier: verifier,
            }),
          });
          const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
            access_token?: string;
            error_description?: string;
            msg?: string;
          };
          if (!tokenRes.ok || !tokenJson.access_token) {
            setAuthBusy(false);
            setAuthError(tokenJson.error_description || tokenJson.msg || 'Google sign-in could not be completed.');
            return;
          }
          accessToken = tokenJson.access_token;
        }

        if (!accessToken) {
          setAuthBusy(false);
          setAuthError('No Google session token was received.');
          return;
        }

        await submitGoogleCredential({ supabase_access_token: accessToken });
      };

      window.addEventListener('message', onMessage);
    } catch {
      setAuthBusy(false);
      setAuthError('Could not start Google Sign-In.');
    }
  };

  const handlePasscodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!challengeToken) {
      setAuthError('Please sign in with Google first.');
      return;
    }
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await fetch('/api/admin/auth/passcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${challengeToken}`,
        },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Passcode verification failed.');
        if (res.status === 403 || String(json.error || '').toLowerCase().includes('expired')) {
          setChallengeToken(null);
          setPendingAdmin(null);
        }
        return;
      }

      setAuthToken(json.token);
      setChallengeToken(null);
      setPendingAdmin(null);
      setPasscodeInput('');
      setAuthStatus((prev) =>
        prev
          ? {
              ...prev,
              authenticated: true,
              stage: 'authenticated',
              admin: json.admin,
              pending_admin: null,
            }
          : prev,
      );
    } catch {
      setAuthError('Network error while verifying Admin Passcode.');
    } finally {
      setAuthBusy(false);
    }
  };

  const applySecuritySettingsPayload = useCallback((sec: any) => {
    const backup = sec?.backup_email || '';
    setBackupEmailInput(backup);
    setSavedBackupEmail(backup);
    setBackupAdminEnabled(Boolean(sec?.backup_admin_enabled));
    setManagedAdmins(Array.isArray(sec?.admins) ? sec.admins : []);
    setAuthStatus((prev) =>
      prev
        ? {
            ...prev,
            has_backup_email: Boolean(sec?.has_backup_email),
            backup_email_masked: sec?.backup_email_masked || null,
          }
        : prev,
    );
  }, []);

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
      } else if (tab === 'access') {
        if (!authStatus?.admin?.is_master) {
          setTab('overview');
          return;
        }
        const sec = await apiFetch('/api/admin/security/settings');
        applySecuritySettingsPayload(sec);
      } else if (tab === 'audit') {
        const aData = await apiFetch('/api/admin/audit-logs');
        setAuditLogs(aData.logs || []);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load data');
    }
  }, [
    authToken,
    authStatus?.admin?.is_master,
    tab,
    apiFetch,
    applySecuritySettingsPayload,
    pSearch,
    pEventFilter,
    pStatusFilter,
    pIncludeTest,
    newLink.event_id,
    simForm.event_id,
  ]);

  useEffect(() => {
    if (authToken) {
      loadTabData();
    }
  }, [authToken, tab, loadTabData]);

  const handleRequestRecoveryCode = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setRecoveryMessage(null);
    setRecoveryBusy(true);
    try {
      const res = await fetch('/api/admin/auth/recovery/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: recoveryTarget }),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Unable to send recovery code.');
        return;
      }
      setRecoveryCodeSent(true);
      setRecoveryRecipientMasked(json.recipient_masked || '');
      setRecoveryMessage(`A 6-digit recovery code was sent to ${json.recipient_masked}.`);
    } catch {
      setAuthError('Network error while requesting recovery code.');
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleConfirmRecovery = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setRecoveryMessage(null);
    setRecoveryBusy(true);
    try {
      const res = await fetch('/api/admin/auth/recovery/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: recoveryCode.trim(),
          new_password: recoveryNewPassword,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Recovery verification failed.');
        return;
      }
      setRecoveryMode(false);
      setRecoveryCodeSent(false);
      setRecoveryCode('');
      setRecoveryNewPassword('');
      setRecoveryMessage(null);
      setPasscodeInput('');
      setAuthInfo(
        json.message || 'Admin Passcode updated. Sign in with Google and enter your new passcode to continue.',
      );
    } catch {
      setAuthError('Network error while confirming recovery code.');
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleSaveBackupEmail = async (nextEmail: string) => {
    setSavingSecurity(true);
    try {
      const res = await apiFetch('/api/admin/security/settings', {
        method: 'PUT',
        body: JSON.stringify({ backup_email: nextEmail }),
      });
      applySecuritySettingsPayload(res);
      notify(
        'ok',
        res.backup_email
          ? `Backup email saved (${res.backup_email}).`
          : 'Backup email removed.',
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to update backup email');
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleToggleBackupAdminAccess = async (enabled: boolean) => {
    setSavingSecurity(true);
    try {
      const res = await apiFetch('/api/admin/security/settings', {
        method: 'PUT',
        body: JSON.stringify({ backup_admin_enabled: enabled }),
      });
      applySecuritySettingsPayload(res);
      notify(
        'ok',
        enabled
          ? 'Backup email can now sign in with Google + Admin Passcode.'
          : 'Backup email switched back to recovery-only.',
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to update backup permission');
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleAddAdminUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!newAdminEmail.trim()) return;
    setSavingSecurity(true);
    try {
      const res = await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({ email: newAdminEmail.trim(), name: newAdminName.trim() }),
      });
      setManagedAdmins(Array.isArray(res.admins) ? res.admins : []);
      setNewAdminEmail('');
      setNewAdminName('');
      notify('ok', 'Administrator added.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to add administrator');
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleToggleAdminUser = async (userId: string, nextActive: boolean) => {
    setSavingSecurity(true);
    try {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setManagedAdmins(Array.isArray(res.admins) ? res.admins : []);
      notify('ok', nextActive ? 'Admin access restored.' : 'Admin access revoked immediately.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to update administrator');
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleRemoveAdminUser = async (userId: string, email: string) => {
    setSavingSecurity(true);
    try {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      });
      setManagedAdmins(Array.isArray(res.admins) ? res.admins : []);
      notify('ok', `Removed ${email} from administrators.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to remove administrator');
    } finally {
      setSavingSecurity(false);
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

  // Auth Gate Render (Strict 2-Stage Flow: Layer 1 Google Sign-In -> Layer 2 Server Admin Passcode)
  if (authLoading && !authStatus) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#845522]" />
      </div>
    );
  }

  if (!authToken) {
    const primaryEmail = authStatus?.primary_email || 'dznafrica@gmail.com';
    const hasBackup = Boolean(authStatus?.has_backup_email);
    const hasGisClientId = Boolean(authStatus?.google_client_id);
    const hasSupabaseOAuth = Boolean(authStatus?.supabase_url && authStatus?.supabase_publishable_key);
    const isStageTwo = Boolean(challengeToken && pendingAdmin);

    return (
      <div className="min-h-screen bg-[#FAF7F2] text-[#100900] flex flex-col">
        <header className="max-w-[960px] w-full mx-auto px-4 py-5 flex items-center justify-between border-b border-[#E5D9C5]">
          <div className="flex items-center gap-3">
            <div className="bg-[#100900] rounded-lg px-2.5 py-1.5">
              <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-7 w-auto object-contain" />
            </div>
            <span className="text-xs font-bold uppercase tracking-wider text-[#845522]">Admin Backend</span>
          </div>
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5D9C5] bg-white px-3.5 py-2 text-xs font-semibold text-[#291B0A] hover:text-[#100900] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Website</span>
          </button>
        </header>

        <div className="flex-1 flex items-center justify-center p-4">
          {recoveryMode ? (
            <div className="w-full max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 space-y-5">
              <div className="flex items-center justify-between">
                <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center">
                  <Mail className="w-5 h-5" />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAuthError(null);
                    setRecoveryMessage(null);
                    setRecoveryMode(false);
                  }}
                  className="text-xs font-semibold text-[#845522] hover:text-[#100900] cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>

              <div>
                <h1 className="font-display text-2xl font-bold text-[#100900]">Recover Admin Passcode</h1>
                <p className="text-sm text-[#291B0A]/80 mt-1">
                  Send an expiring 6-digit verification code to reset your Admin Passcode. Google Sign-In is still required afterwards.
                </p>
              </div>

              {!recoveryCodeSent ? (
                <form onSubmit={handleRequestRecoveryCode} className="space-y-4">
                  <div className="rounded-xl border border-[#100900] bg-[#FAF7F2] p-4">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-[#845522]">
                      {recoveryTarget === 'primary' ? 'Primary Master Account' : 'Designated Backup Email'}
                    </p>
                    <p className="text-sm font-bold text-[#100900] mt-1">
                      {recoveryTarget === 'primary'
                        ? primaryEmail
                        : authStatus?.backup_email_masked || 'Backup email'}
                    </p>
                  </div>

                  {hasBackup ? (
                    <button
                      type="button"
                      onClick={() =>
                        setRecoveryTarget((prev) => (prev === 'primary' ? 'backup' : 'primary'))
                      }
                      className="text-xs font-semibold text-[#845522] hover:text-[#100900] underline cursor-pointer"
                    >
                      {recoveryTarget === 'primary'
                        ? `Try another way — send to backup email (${authStatus?.backup_email_masked})`
                        : `Send to primary master email instead (${primaryEmail})`}
                    </button>
                  ) : (
                    <p className="text-xs text-[#845522]">
                      No backup Gmail address is assigned yet. The master account can add one inside Admin Access.
                    </p>
                  )}

                  {authError && (
                    <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800">
                      {authError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={recoveryBusy}
                    className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-sm px-5 py-3 transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
                  >
                    {recoveryBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Send 6-Digit Code</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={handleConfirmRecovery} className="space-y-4">
                  {recoveryMessage && (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs text-emerald-900">
                      {recoveryMessage}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                      6-Digit Verification Code {recoveryRecipientMasked ? `(${recoveryRecipientMasked})` : ''}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2.5 text-sm font-mono tracking-widest"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                      New Admin Passcode (minimum 6 characters)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={recoveryNewPassword}
                      onChange={(e) => setRecoveryNewPassword(e.target.value)}
                      placeholder="Enter new Admin Passcode"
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
                    disabled={recoveryBusy}
                    className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-sm px-5 py-3 transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
                  >
                    {recoveryBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Confirm &amp; Update Passcode</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setRecoveryCodeSent(false);
                      setRecoveryCode('');
                    }}
                    className="w-full text-xs font-semibold text-[#845522] hover:text-[#100900] cursor-pointer"
                  >
                    Try another way or resend code
                  </button>
                </form>
              )}
            </div>
          ) : isStageTwo && pendingAdmin ? (
            <form
              onSubmit={handlePasscodeSubmit}
              className="w-full max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 space-y-5"
            >
              <div className="flex items-center justify-between">
                <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center">
                  <KeyRound className="w-5 h-5" />
                </div>
                <span className="rounded-md bg-[#FAF7F2] border border-[#E5D9C5] px-2.5 py-1 text-[11px] font-bold text-[#845522]">
                  Step 2 of 2
                </span>
              </div>

              <div>
                <h1 className="font-display text-2xl font-bold text-[#100900]">Enter Admin Passcode</h1>
                <p className="text-sm text-[#291B0A]/80 mt-1">
                  Google verification succeeded. Enter the private Admin Passcode to open the backend.
                </p>
              </div>

              <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#100900] truncate">{pendingAdmin.email}</p>
                  <p className="text-[11px] text-[#845522]">
                    {pendingAdmin.is_master ? 'Master Account Verified' : 'Authorized Admin Verified'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setChallengeToken(null);
                    setPendingAdmin(null);
                    setPasscodeInput('');
                    setAuthError(null);
                  }}
                  className="text-xs font-semibold text-[#845522] hover:text-[#100900] underline shrink-0 cursor-pointer"
                >
                  Switch Google
                </button>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="admin-passcode-input" className="block text-xs font-semibold text-[#291B0A]">
                    Admin Passcode
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setRecoveryMessage(null);
                      setRecoveryCodeSent(false);
                      setRecoveryTarget('primary');
                      setRecoveryMode(true);
                    }}
                    className="text-xs font-semibold text-[#845522] hover:text-[#100900] underline cursor-pointer"
                  >
                    Forgot passcode?
                  </button>
                </div>
                <input
                  id="admin-passcode-input"
                  type="password"
                  required
                  autoFocus
                  autoComplete="off"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter private Admin Passcode"
                  className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-sm focus:outline-none focus:border-[#845522]"
                />
              </div>

              {authError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-sm px-5 py-3 transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
              >
                {authBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Verify &amp; Open Admin Console</span>
              </button>
            </form>
          ) : (
            <div className="w-full max-w-md rounded-2xl bg-white border border-[#E5D9C5] p-8 space-y-5">
              <div className="flex items-center justify-between">
                <div className="w-11 h-11 rounded-xl bg-[#100900] text-[#F5A623] flex items-center justify-center">
                  <Lock className="w-5 h-5" />
                </div>
                <span className="rounded-md bg-[#FAF7F2] border border-[#E5D9C5] px-2.5 py-1 text-[11px] font-bold text-[#845522]">
                  Step 1 of 2
                </span>
              </div>

              <div>
                <h1 className="font-display text-2xl font-bold text-[#100900]">Admin Sign In</h1>
                <p className="text-sm text-[#291B0A]/80 mt-1">
                  Sign in with an authorized Google account first, then confirm the private Admin Passcode.
                </p>
              </div>

              <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-3.5 text-xs space-y-1">
                <p className="font-semibold text-[#100900]">Authorized Accounts</p>
                <p className="text-[#845522]">
                  Master account: <span className="font-mono font-semibold text-[#100900]">{primaryEmail}</span>
                </p>
                <p className="text-[#291B0A]/75">
                  Additional admins can only sign in if explicitly authorized by the master account.
                </p>
              </div>

              {authInfo && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs text-emerald-900">
                  {authInfo}
                </div>
              )}

              {authError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800">
                  {authError}
                </div>
              )}

              {hasGisClientId && (
                <div className="space-y-2">
                  <div ref={gsiButtonRef} className="flex justify-center min-h-[44px]" />
                  {!gsiReady && (
                    <p className="text-center text-xs text-[#845522]">Loading Google Sign-In...</p>
                  )}
                </div>
              )}

              {hasSupabaseOAuth && (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={handleSupabaseGoogleSignIn}
                  className="w-full rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-sm px-5 py-3.5 transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
                >
                  {authBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                  <span>Continue with Google</span>
                </button>
              )}

              {!hasGisClientId && !hasSupabaseOAuth && (
                <div className="rounded-xl bg-amber-50 border border-amber-300 p-4 text-xs text-amber-950 space-y-2">
                  <p className="font-bold">Google Sign-In Environment Variable Required</p>
                  <p>
                    Set <span className="font-mono font-semibold">GOOGLE_CLIENT_ID</span> (or{' '}
                    <span className="font-mono font-semibold">SUPABASE_URL</span> +{' '}
                    <span className="font-mono font-semibold">SUPABASE_PUBLISHABLE_KEY</span> with Google OAuth enabled) in your server environment.
                  </p>
                </div>
              )}

              <div className="pt-2 border-t border-[#E5D9C5] flex items-center justify-between text-xs">
                <span className="text-[#291B0A]/70">Lost your Admin Passcode?</span>
                <button
                  type="button"
                  onClick={() => {
                    setAuthError(null);
                    setRecoveryMessage(null);
                    setRecoveryCodeSent(false);
                    setRecoveryTarget('primary');
                    setRecoveryMode(true);
                  }}
                  className="font-semibold text-[#845522] hover:text-[#100900] underline cursor-pointer"
                >
                  Recover passcode
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const isMasterAdmin = Boolean(authStatus?.admin?.is_master);

  const navItems: { id: AdminTab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'events', label: 'Events', icon: CalendarDays },
    { id: 'participants', label: 'Participants & Payments', icon: Users },
    { id: 'community', label: 'Community Access', icon: Waypoints },
    { id: 'emails', label: 'Automated Emails', icon: Mail },
    { id: 'reports', label: 'Reports & CSV', icon: FileBarChart2 },
    { id: 'testing', label: 'Website Testing Mode', icon: FlaskConical },
    ...(isMasterAdmin ? [{ id: 'access' as AdminTab, label: 'Admin Access & Backup', icon: KeyRound }] : []),
    { id: 'audit', label: 'Audit Log', icon: ShieldAlert },
  ];

  const isTestingBannerOn = overview?.testing_mode || testingData?.testing_mode;

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900] flex flex-col lg:flex-row">
      {/* Sidebar — strictly stays inside Admin Backend unless deliberate "Return to Website" is clicked */}
      <aside className="w-full lg:w-[260px] bg-[#100900] text-[#F1E5D2] shrink-0 flex flex-col justify-between p-5 border-b lg:border-b-0 lg:border-r border-[#845522]/30">
        <div>
          <div className="flex items-center justify-between gap-3 pb-5 border-b border-[#845522]/30">
            <button
              type="button"
              onClick={() => setTab('overview')}
              className="flex items-center gap-2.5 text-left cursor-pointer"
            >
              <img src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`} alt="DZN Africa" className="h-8 w-auto rounded object-contain" />
            </button>
            <span className="rounded bg-[#291B0A] border border-[#845522]/40 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#F5A623]">
              {isMasterAdmin ? 'Master Admin' : 'Admin'}
            </span>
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

        <div className="mt-6 pt-4 border-t border-[#845522]/30 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[#F1E5D2]/70">{authStatus?.admin?.email}</span>
            <button
              type="button"
              onClick={resetSessionToGoogleSignIn}
              className="inline-flex items-center gap-1 text-[#F5A623] hover:underline cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onBackHome}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#845522]/40 bg-[#291B0A]/60 hover:bg-[#291B0A] px-3 py-2 text-xs font-semibold text-[#F1E5D2] transition-colors cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5 text-[#F5A623]" />
            <span>Return to Website</span>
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
                Each currency total reflects actual verified Paystack collections derived from the fixed NGN base fee.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {PAYSTACK_CURRENCY_CODES.map((curr) => {
                  const found = (overview.revenue_by_currency || []).find((r: any) => r.currency === curr);
                  const total = found ? Number(found.total_amount) : 0;
                  const count = found ? Number(found.count) : 0;
                  return (
                    <div key={curr} className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 flex items-center justify-between">
                      <div>
                        <p className="text-xs font-semibold text-[#845522]">
                          {curr} ({PAYSTACK_CURRENCIES[curr].name})
                        </p>
                        <p className="font-display text-2xl font-bold tabular-nums text-[#100900] mt-1">
                          {formatCurrencyAmount(total, curr)}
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
                          <td className="py-3 px-4 font-mono tabular-nums">
                            {formatCurrencyAmount(Number(r.expected_amount || 0), r.currency)} ({r.currency})
                          </td>
                          <td className="py-3 px-4 font-semibold">{r.status}</td>
                          <td className="py-3 px-4 font-mono tabular-nums">{r.ticket_serial || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {isMasterAdmin && (
              <div className="rounded-xl bg-white border border-[#E5D9C5] p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-base font-bold text-[#100900]">
                    Master Access &amp; Backup Recovery Controls
                  </h2>
                  <p className="text-xs text-[#845522] mt-0.5">
                    Manage authorized administrator Gmail accounts, backup recovery email, and backup sign-in permissions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('access')}
                  className="rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-bold text-xs px-4 py-2.5 cursor-pointer"
                >
                  Manage Admin Access
                </button>
              </div>
            )}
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
                    usd_price: 0,
                    accepted_currencies: [...PAYSTACK_CURRENCY_CODES],
                    device_note: 'Participants can follow the training using either a smartphone or a PC. A PC is not compulsory.',
                    learning_outcomes: ['Build professional websites', 'Build functional web applications'],
                    schedule_items: [],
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
                      Base Fee: {formatCurrencyAmount(ev.ngn_price, 'NGN')} NGN · Currencies:{' '}
                      {ev.accepted_currencies.join(', ')} (live FX) · Registration: {ev.registration_open ? 'Open' : 'Closed'}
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
                        <td className="py-3 px-4 font-mono tabular-nums">
                          {formatCurrencyAmount(Number(p.expected_amount || 0), p.currency)} ({p.currency})
                        </td>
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
                    {PAYSTACK_CURRENCY_CODES.map((code) => (
                      <option key={code} value={code}>
                        {code} — {PAYSTACK_CURRENCIES[code].name} ({PAYSTACK_CURRENCIES[code].symbol})
                      </option>
                    ))}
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

        {/* MASTER-ONLY ADMIN ACCESS & BACKUP MANAGEMENT TAB */}
        {tab === 'access' && isMasterAdmin && (
          <div className="space-y-6">
            <div>
              <h1 className="font-display text-2xl font-bold text-[#100900]">Admin Access &amp; Backup Recovery</h1>
              <p className="text-xs text-[#845522] mt-1">
                Master-only controls for administrator Gmail access, backup recovery email, and backup sign-in permissions.
              </p>
            </div>

            {/* Primary Master Account Card */}
            <div className="rounded-xl bg-[#100900] text-[#F1E5D2] border border-[#845522]/40 p-6 flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#F5A623]">
                  Permanent Primary Master Account
                </p>
                <p className="font-mono text-lg font-bold text-[#F1E5D2] mt-1">
                  {authStatus?.primary_email || 'dznafrica@gmail.com'}
                </p>
                <p className="text-xs text-[#F1E5D2]/75 mt-1">
                  Holds exclusive control over admin authorizations, backup permissions, and account recovery. Cannot be altered or revoked by any delegated admin.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5A623] text-[#100900] px-3 py-1.5 text-xs font-bold">
                <ShieldCheck className="w-4 h-4" />
                <span>Master Owner</span>
              </span>
            </div>

            {/* Backup Gmail & Separate Admin Login Permission Toggle */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#100900]">
                    Backup Gmail Address
                  </h2>
                  <p className="text-xs text-[#845522] mt-1">
                    Assign a backup Gmail address for passcode recovery (&ldquo;Try another way&rdquo;). Saving a backup email keeps it recovery-only unless you turn on the separate permission below.
                  </p>
                </div>
                {savedBackupEmail && (
                  <span
                    className={`rounded-md px-2.5 py-1 text-[11px] font-bold ${
                      backupAdminEnabled
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-[#FAF7F2] text-[#845522] border border-[#E5D9C5]'
                    }`}
                  >
                    {backupAdminEnabled ? 'Recovery + Admin Sign-In' : 'Recovery Only'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  id="admin-backup-email"
                  type="email"
                  value={backupEmailInput}
                  onChange={(e) => setBackupEmailInput(e.target.value)}
                  placeholder="backup.gmail@gmail.com"
                  className="flex-1 min-w-[220px] rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-2.5 text-sm"
                />
                <button
                  type="button"
                  disabled={savingSecurity}
                  onClick={() => handleSaveBackupEmail(backupEmailInput.trim())}
                  className="rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-xs px-5 py-2.5 cursor-pointer"
                >
                  {savingSecurity ? 'Saving...' : 'Save Backup Email'}
                </button>
                {savedBackupEmail && (
                  <button
                    type="button"
                    disabled={savingSecurity}
                    onClick={() => handleSaveBackupEmail('')}
                    className="rounded-xl bg-white border border-[#E5D9C5] hover:border-red-300 text-red-700 font-semibold text-xs px-4 py-2.5 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>

              <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-4 flex flex-wrap items-center justify-between gap-4">
                <div className="max-w-xl">
                  <p className="text-xs font-bold text-[#100900]">
                    Grant Administrative Sign-In Access to Backup Email
                  </p>
                  <p className="text-xs text-[#291B0A]/75 mt-1">
                    When enabled, the backup Gmail account can sign in with Google and the Admin Passcode. It still cannot manage admins or alter master privileges.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={savingSecurity || !savedBackupEmail}
                    checked={Boolean(savedBackupEmail && backupAdminEnabled)}
                    onChange={(e) => handleToggleBackupAdminAccess(e.target.checked)}
                    className="w-4 h-4 accent-[#100900] cursor-pointer disabled:opacity-50"
                  />
                  <span className="text-xs font-bold text-[#100900]">
                    {backupAdminEnabled && savedBackupEmail ? 'Enabled' : 'Disabled'}
                  </span>
                </label>
              </div>
            </div>

            {/* Authorized Administrators Management */}
            <div className="rounded-xl bg-white border border-[#E5D9C5] p-6 space-y-5">
              <div>
                <h2 className="font-display text-base font-bold text-[#100900]">
                  Authorized Administrators
                </h2>
                <p className="text-xs text-[#845522] mt-1">
                  Only Google accounts listed here as Active (plus the backup email if enabled above) can pass Layer 1 Google Sign-In. Every administrator must still enter the private Admin Passcode.
                </p>
              </div>

              <form onSubmit={handleAddAdminUser} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-xs font-semibold text-[#291B0A] mb-1">
                    Gmail Address
                  </label>
                  <input
                    type="email"
                    required
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    placeholder="colleague@gmail.com"
                    className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-xs font-semibold text-[#291B0A] mb-1">
                    Display Name (optional)
                  </label>
                  <input
                    type="text"
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="Operations Lead"
                    className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    disabled={savingSecurity}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#100900] hover:bg-[#291B0A] disabled:opacity-60 text-[#F5A623] font-bold text-xs px-4 py-3 cursor-pointer"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Add Admin</span>
                  </button>
                </div>
              </form>

              <div className="rounded-xl border border-[#E5D9C5] overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#FAF7F2] text-[#845522] border-b border-[#E5D9C5]">
                    <tr>
                      <th className="py-2.5 px-4">Google Account</th>
                      <th className="py-2.5 px-4">Role</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Added By</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5D9C5]">
                    {managedAdmins.map((u) => (
                      <tr key={u.id}>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#100900]">{u.name}</div>
                          <div className="font-mono text-[11px] text-[#845522]">{u.email}</div>
                        </td>
                        <td className="py-3 px-4 font-semibold">
                          {u.is_master ? (
                            <span className="inline-flex items-center gap-1 rounded bg-[#100900] text-[#F5A623] px-2 py-0.5 text-[11px]">
                              <UserCheck className="w-3 h-3" /> Master
                            </span>
                          ) : (
                            <span>Admin</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          {u.is_active ? (
                            <span className="inline-block rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold px-2 py-0.5 text-[11px]">
                              Active
                            </span>
                          ) : (
                            <span className="inline-block rounded bg-red-50 border border-red-200 text-red-800 font-semibold px-2 py-0.5 text-[11px]">
                              Revoked
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-[#291B0A]/75 font-mono text-[11px]">
                          {u.added_by || (u.is_master ? 'System' : 'Master')}
                        </td>
                        <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                          {u.is_master ? (
                            <span className="text-[11px] text-[#845522] font-medium">Protected</span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={savingSecurity}
                                onClick={() => handleToggleAdminUser(u.id, !u.is_active)}
                                className="rounded-lg border border-[#E5D9C5] bg-white hover:border-[#845522] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                              >
                                {u.is_active ? 'Revoke Access' : 'Restore Access'}
                              </button>
                              <button
                                type="button"
                                disabled={savingSecurity}
                                onClick={() => handleRemoveAdminUser(u.id, u.email)}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Remove</span>
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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

  const toggleCurrency = (c: SupportedCurrency) => {
    if (c === 'NGN') return; // Fixed Naira base currency always enabled
    const exists = form.accepted_currencies.includes(c);
    const next = exists ? form.accepted_currencies.filter((x) => x !== c) : [...form.accepted_currencies, c];
    setForm({ ...form, accepted_currencies: normalizeAcceptedCurrencies(next) });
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
          <label className="block text-xs font-semibold mb-1">
            Fixed Base Masterclass Fee (NGN ₦)
          </label>
          <input
            type="number"
            min={0}
            value={form.ngn_price}
            onChange={(e) => setForm({ ...form, ngn_price: Number(e.target.value) })}
            className="w-full rounded-lg bg-[#FAF7F2] border border-[#E5D9C5] px-3 py-2 text-xs tabular-nums"
          />
          <p className="text-[11px] text-[#845522] mt-1">
            All selected Paystack currencies convert automatically from this NGN base price using live FX rates.
          </p>
        </div>
        <div className="flex items-end pb-1">
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={form.registration_open}
              onChange={(e) => setForm({ ...form, registration_open: e.target.checked })}
            />
            <span>Registration Open</span>
          </label>
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold mb-2">
          Enabled Paystack Checkout Currencies (converted live from NGN)
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
          {PAYSTACK_CURRENCY_CODES.map((code) => {
            const meta = PAYSTACK_CURRENCIES[code];
            const isChecked = code === 'NGN' || form.accepted_currencies.includes(code);
            return (
              <label
                key={code}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 font-semibold ${
                  code === 'NGN'
                    ? 'bg-[#F1E5D2]/60 border-[#E5D9C5] text-[#291B0A]'
                    : 'bg-[#FAF7F2] border-[#E5D9C5] cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  disabled={code === 'NGN'}
                  onChange={() => toggleCurrency(code)}
                />
                <span>
                  {code} ({meta.symbol}) · {meta.name}
                </span>
              </label>
            );
          })}
        </div>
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
