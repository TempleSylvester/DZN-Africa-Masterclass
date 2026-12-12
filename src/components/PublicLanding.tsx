import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Globe,
  Laptop,
  Loader2,
  Menu,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Ticket,
  X,
} from 'lucide-react';
import {
  PAYSTACK_CURRENCIES,
  PAYSTACK_CURRENCY_CODES,
  convertFromNgnBase,
  formatCurrencyAmount,
  normalizeSupportedCurrency,
  type ExchangeRatesSnapshot,
  type SupportedCurrency,
} from '../../shared/currencies';
import type { MasterclassEvent, PublicBootstrap } from '../types';
import { isSafeEmailAddress, isSafePaystackCheckoutUrl } from '../utils/urlSafety';

interface PublicLandingProps {
  bootstrap: PublicBootstrap;
  selectedEvent: MasterclassEvent;
  onSelectEvent: (event: MasterclassEvent) => void;
  onNavigate: (
    view: 'landing' | 'portal' | 'admin' | 'verify' | 'privacy' | 'terms',
    params?: Record<string, string>,
  ) => void;
  resumeTxRef?: string | null;
}

export function PublicLanding({
  bootstrap,
  selectedEvent,
  onSelectEvent,
  onNavigate,
  resumeTxRef,
}: PublicLandingProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [currency, setCurrency] = useState<SupportedCurrency>(
    selectedEvent.accepted_currencies.includes('NGN')
      ? 'NGN'
      : selectedEvent.accepted_currencies[0] || 'NGN',
  );
  const [exchangeRates, setExchangeRates] = useState<ExchangeRatesSnapshot>(bootstrap.exchange_rates);
  const [refreshingRates, setRefreshingRates] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [checkoutInfo, setCheckoutInfo] = useState<{
    tx_ref: string;
    expected_amount: number;
    currency: SupportedCurrency;
    gateway_configured: boolean;
    checkout_url: string | null;
    paystack_mode: string;
    message?: string;
  } | null>(null);

  const acceptedCurrencies: SupportedCurrency[] = selectedEvent.accepted_currencies.filter(
    (c): c is SupportedCurrency => (PAYSTACK_CURRENCY_CODES as readonly string[]).includes(c),
  );
  const availableCurrencies: SupportedCurrency[] =
    acceptedCurrencies.length > 0 ? acceptedCurrencies : ['NGN'];

  useEffect(() => {
    setExchangeRates(bootstrap.exchange_rates);
  }, [bootstrap.exchange_rates]);

  useEffect(() => {
    if (!availableCurrencies.includes(currency)) {
      setCurrency(availableCurrencies[0] || 'NGN');
    }
  }, [selectedEvent, currency, availableCurrencies]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!resumeTxRef) return;
    fetch(`/api/registrations/resume/${encodeURIComponent(resumeTxRef)}`)
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((data) => {
        if (data?.registration) {
          setFullName(data.registration.full_name || '');
          const resumedEmail = String(data.registration.email || '').trim();
          if (resumedEmail && !resumedEmail.includes('***') && isSafeEmailAddress(resumedEmail)) {
            setEmail(resumedEmail);
          }
          const resumedCurrency = normalizeSupportedCurrency(data.registration.currency);
          if (resumedCurrency) {
            setCurrency(resumedCurrency);
          }
          const safeCheckoutUrl = isSafePaystackCheckoutUrl(data.registration.checkout_url)
            ? data.registration.checkout_url
            : null;
          if (safeCheckoutUrl) {
            setCheckoutInfo({
              tx_ref: resumeTxRef,
              expected_amount: data.registration.expected_amount,
              currency: resumedCurrency || 'NGN',
              gateway_configured: true,
              checkout_url: safeCheckoutUrl,
              paystack_mode: bootstrap.paystack_mode,
              message: resumedEmail
                ? `We loaded your saved sign-up (${resumedEmail}). Click below to finish your payment.`
                : 'We loaded your saved sign-up. Click below to finish your payment.',
            });
          }
        }
      })
      .catch(() => {});
  }, [resumeTxRef, bootstrap.paystack_mode]);

  const handleRefreshRates = async () => {
    setRefreshingRates(true);
    try {
      const res = await fetch('/api/public/exchange-rates?refresh=1');
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json().catch(() => null);
        if (json?.exchange_rates) {
          setExchangeRates(json.exchange_rates);
        }
      }
    } catch {
      // Keep previous snapshot
    } finally {
      setRefreshingRates(false);
    }
  };

  const baseNgnLabel = formatCurrencyAmount(selectedEvent.ngn_price, 'NGN');
  const convertedAmount = convertFromNgnBase(selectedEvent.ngn_price, currency, exchangeRates.rates);
  const activePriceLabel =
    convertedAmount !== null ? formatCurrencyAmount(convertedAmount, currency) : 'Rate unavailable';
  const activeCurrencyMeta = PAYSTACK_CURRENCIES[currency];
  const activeFxRate = exchangeRates.rates[currency];
  const merchantSupportedCurrencies = bootstrap.paystack_supported_currencies;
  const isMerchantCurrencyUnsupported = Boolean(
    merchantSupportedCurrencies && !merchantSupportedCurrencies.includes(currency),
  );
  const canProceedToPay = selectedEvent.registration_open && convertedAmount !== null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setCheckoutInfo(null);

    if (convertedAmount === null) {
      setFormError(`Today's rate for ${currency} is unavailable. Choose NGN or tap "Update rate".`);
      return;
    }

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const trimmedPhone = phone.trim();

    if (trimmedName.length < 2) {
      setFormError('Please enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid email address.');
      return;
    }
    if (trimmedPhone.replace(/[\s\-()+]/g, '').length < 7) {
      setFormError('Please enter a valid phone number.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: selectedEvent.id,
          full_name: trimmedName,
          email: trimmedEmail,
          phone: trimmedPhone,
          currency,
        }),
      });
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        setFormError('Could not reach the registration service right now. Please try again shortly.');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(data.error || 'Could not start your sign-up. Please try again.');
        return;
      }

      const safeCheckoutUrl = isSafePaystackCheckoutUrl(data.checkout_url)
        ? data.checkout_url
        : null;
      if (data.checkout_url && !safeCheckoutUrl) {
        setFormError('Received an unexpected checkout link from the payment service. Please try again.');
        return;
      }
      if (safeCheckoutUrl) {
        window.location.assign(safeCheckoutUrl);
        return;
      }

      setCheckoutInfo({
        tx_ref: data.tx_ref,
        expected_amount: data.expected_amount,
        currency: normalizeSupportedCurrency(data.currency) || currency,
        gateway_configured: Boolean(data.gateway_configured),
        checkout_url: safeCheckoutUrl,
        paystack_mode: data.paystack_mode,
        message: data.message,
      });
    } catch {
      setFormError('We could not reach the server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900]">
      {/* Top Navigation */}
      <header className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-4">
        <div className="flex items-center justify-between gap-3 sm:gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setMobileMenuOpen(false);
              onNavigate('landing');
            }}
            className="inline-flex items-center shrink-0 bg-[#100900] rounded-lg px-2.5 py-1.5"
          >
            <img
              src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
              alt="DZN Africa"
              fetchPriority="high"
              decoding="async"
              className="h-7 sm:h-8 w-auto object-contain"
            />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#291B0A]">
            <a href="#outcomes" className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0">
              What You&apos;ll Learn
            </a>
            <a href="#compatibility" className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0">
              Phone or Laptop
            </a>
            <button
              type="button"
              onClick={() => onNavigate('portal')}
              className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Class Portal
            </button>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <a
              href="#register"
              onClick={() => setMobileMenuOpen(false)}
              className="inline-flex items-center justify-center rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-semibold text-xs sm:text-sm px-3.5 sm:px-5 py-2 sm:py-2.5 transition-colors whitespace-nowrap shrink-0"
            >
              Join the Class
            </a>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((open) => !open)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="md:hidden inline-flex items-center justify-center rounded-xl border border-[#E5D9C5] bg-white hover:bg-[#F1E5D2]/60 text-[#100900] p-2 transition-colors cursor-pointer shrink-0"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Smooth Mobile Navigation Drawer */}
        <div
          id="mobile-nav-drawer"
          aria-hidden={!mobileMenuOpen}
          className={`md:hidden grid transition-all duration-200 ease-out ${
            mobileMenuOpen ? 'grid-rows-[1fr] opacity-100 mt-3' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden">
            <nav className="rounded-2xl bg-white border border-[#E5D9C5] p-3 shadow-sm flex flex-col gap-1 text-sm font-medium text-[#291B0A]">
              <a
                href="#outcomes"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-xl px-3.5 py-2.5 hover:bg-[#FAF7F2] hover:text-[#845522] transition-colors"
              >
                What You&apos;ll Learn
              </a>
              <a
                href="#compatibility"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-xl px-3.5 py-2.5 hover:bg-[#FAF7F2] hover:text-[#845522] transition-colors"
              >
                Phone or Laptop
              </a>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigate('portal');
                }}
                className="w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-left font-semibold text-[#100900] bg-[#FAF7F2] hover:bg-[#F1E5D2]/70 border border-[#E5D9C5] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Ticket className="w-4 h-4 text-[#845522]" />
                  <span>Class Portal</span>
                </span>
                <ArrowRight className="w-4 h-4 text-[#845522]" />
              </button>
              <a
                href="#register"
                onClick={() => setMobileMenuOpen(false)}
                className="mt-1 inline-flex items-center justify-center rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-semibold px-4 py-2.5 transition-colors"
              >
                Join the Class
              </a>
            </nav>
          </div>
        </div>
      </header>

      {/* Optional Multi-Event Switcher */}
      {bootstrap.events.length > 1 && (
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pb-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#845522] font-medium mr-1">Open Classes:</span>
            {bootstrap.events.map((evt) => (
              <button
                key={evt.id}
                type="button"
                onClick={() => onSelectEvent(evt)}
                className={`px-3.5 py-1.5 rounded-lg font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  evt.id === selectedEvent.id
                    ? 'bg-[#100900] text-[#F5A623]'
                    : 'bg-[#F1E5D2] text-[#291B0A] hover:bg-[#E5D9C5]'
                }`}
              >
                {evt.title}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Hero Section */}
      <section id="top" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pb-16">
        <div className="relative rounded-[28px] bg-[#100900] text-[#F1E5D2] overflow-hidden border border-[#845522]/30">
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                'radial-gradient(60% 50% at 50% 95%, rgba(245, 166, 35, 0.22), transparent 70%), radial-gradient(40% 35% at 15% 15%, rgba(132, 85, 34, 0.25), transparent 70%)',
            }}
          />

          <div className="relative px-6 sm:px-10 lg:px-14 pt-12 lg:pt-16 pb-10">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
              <div className="lg:col-span-7">
                <p className="text-xs sm:text-sm font-medium text-[#F5A623] mb-4">
                  DZN Africa Masterclass · {selectedEvent.date_range} · {selectedEvent.time_label}
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-[#F1E5D2] leading-[1.08]"
                  style={{ fontSize: 'clamp(2.25rem, 4.2vw, 3.65rem)', textWrap: 'balance' }}
                >
                  {selectedEvent.title}
                </h1>
              </div>

              <div className="lg:col-span-5 lg:pt-6">
                <p className="text-base text-[#F1E5D2]/80 leading-relaxed mb-7">
                  {selectedEvent.description}
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <a
                    href="#register"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 text-[#100900] font-bold text-sm px-6 py-3.5 transition-colors whitespace-nowrap"
                  >
                    <span>Book Your Seat · {convertedAmount !== null ? activePriceLabel : baseNgnLabel}</span>
                    <ArrowRight className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => onNavigate('portal')}
                    className="md:hidden inline-flex items-center gap-1.5 text-xs font-semibold text-[#F1E5D2]/90 hover:text-[#F5A623] underline underline-offset-4 cursor-pointer"
                  >
                    <Ticket className="w-3.5 h-3.5 text-[#F5A623]" />
                    <span>Open Class Portal</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Layered 3-card showcase */}
            <div className="mt-12 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-4 rounded-2xl bg-[#291B0A]/90 border border-[#845522]/40 p-6 flex flex-col justify-between min-h-[190px]">
                <div className="flex items-center justify-between text-xs text-[#F1E5D2]/70">
                  <span>Dates &amp; Time</span>
                  <span className="font-mono text-[#F5A623] tabular-nums">{selectedEvent.duration}</span>
                </div>
                <div className="mt-6">
                  <p className="font-display text-xl font-bold text-[#F1E5D2]">{selectedEvent.date_range}</p>
                  <p className="text-sm text-[#F1E5D2]/75 mt-1">
                    Live classes at {selectedEvent.time_label} ({selectedEvent.timezone})
                  </p>
                </div>
              </div>

              <div className="md:col-span-4 rounded-2xl bg-gradient-to-br from-[#845522] via-[#291B0A] to-[#100900] border border-[#F5A623]/50 p-7 flex flex-col justify-between min-h-[225px] shadow-xl">
                <div className="flex items-center justify-between gap-2">
                  <img
                    src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
                    alt="DZN Africa"
                    decoding="async"
                    className="h-8 w-auto rounded object-contain"
                  />
                  <select
                    aria-label="Choose your currency"
                    value={currency}
                    onChange={(e) => {
                      const next = normalizeSupportedCurrency(e.target.value);
                      if (next) setCurrency(next);
                    }}
                    className="rounded-lg bg-[#100900]/90 border border-[#F5A623]/50 text-[#F5A623] font-mono text-xs font-semibold px-2.5 py-1.5 focus:outline-none focus:border-[#F5A623] cursor-pointer"
                  >
                    {availableCurrencies.map((code) => {
                      const meta = PAYSTACK_CURRENCIES[code];
                      return (
                        <option key={code} value={code} className="bg-[#100900] text-[#F1E5D2]">
                          {meta.code} ({meta.symbol})
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="mt-6">
                  <p className="text-xs text-[#F1E5D2]/80">
                    Class Fee · {activeCurrencyMeta.name}
                  </p>
                  <p className="font-display text-3xl font-extrabold text-[#F5A623] mt-1 tabular-nums">
                    {activePriceLabel}
                  </p>
                  <p className="text-xs text-[#F1E5D2]/80 mt-2">
                    {currency === 'NGN'
                      ? `Base price: ${baseNgnLabel} NGN · Switch currency above anytime`
                      : `Converted from ${baseNgnLabel} NGN · Includes ticket & class group access`}
                  </p>
                </div>
              </div>

              <div className="md:col-span-4 rounded-2xl bg-[#F1E5D2] text-[#100900] border border-[#E5D9C5] p-6 flex flex-col justify-between min-h-[190px]">
                <div className="flex items-center justify-between text-xs text-[#845522] font-semibold">
                  <span>What You Need</span>
                  <Smartphone className="w-4 h-4 text-[#100900]" />
                </div>
                <div className="mt-6">
                  <p className="font-display text-xl font-bold text-[#100900]">Phone or Laptop</p>
                  <p className="text-sm text-[#291B0A] mt-1">
                    No laptop required—join and build everything right from your phone.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="relative flex justify-center pb-5">
            <a
              href="#outcomes"
              className="inline-flex items-center gap-2 rounded-full bg-[#FAF7F2] text-[#100900] px-5 py-2 text-xs font-bold tracking-wide shadow-md hover:bg-[#F1E5D2] transition-colors"
            >
              <span>See What You&apos;ll Build</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </section>

      {/* Section 01: What You'll Learn */}
      <section id="outcomes" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          <div className="lg:col-span-5">
            <span className="font-display text-5xl font-extrabold text-[#845522]/30 tabular-nums block mb-3">
              01
            </span>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#845522] mb-2">
              What You&apos;ll Learn
            </p>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#100900] leading-tight" style={{ textWrap: 'balance' }}>
              Real skills and finished projects in 7 days
            </h2>
            <p className="text-base text-[#291B0A]/85 leading-relaxed mt-4 mb-8">
              Each evening at 9 PM WAT, we walk you step-by-step from simple AI instructions to real websites, working web apps, and a portfolio you can proudly share.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <a
                href="#register"
                className="inline-flex items-center gap-2 rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F1E5D2] font-semibold text-sm px-6 py-3 transition-colors whitespace-nowrap"
              >
                Sign Up Now
              </a>
              <button
                type="button"
                onClick={() => onNavigate('verify')}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#845522] hover:text-[#100900] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Ticket className="w-4 h-4" />
                <span>Check a Ticket</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {selectedEvent.learning_outcomes.map((outcome, idx) => {
              const isHighlighted = idx === 1;
              return (
                <div
                  key={idx}
                  className={`rounded-2xl p-7 border transition-colors ${
                    isHighlighted
                      ? 'bg-[#100900] text-[#F1E5D2] border-[#100900]'
                      : 'bg-white text-[#100900] border-[#E5D9C5]'
                  }`}
                >
                  <div className="flex items-center justify-between mb-5">
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        isHighlighted ? 'text-[#F5A623]' : 'text-[#845522]'
                      }`}
                    >
                      0{idx + 1}
                    </span>
                    <CheckCircle2
                      className={`w-5 h-5 ${isHighlighted ? 'text-[#F5A623]' : 'text-[#845522]'}`}
                    />
                  </div>
                  <h3 className="font-display text-lg font-bold leading-snug">{outcome}</h3>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Section 02: Device Accessibility */}
      <section id="compatibility" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-end mb-12">
          <div className="lg:col-span-6">
            <span className="font-display text-5xl font-extrabold text-[#845522]/30 tabular-nums block mb-3">
              02
            </span>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#845522] mb-2">
              Join From Anywhere
            </p>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#100900] leading-tight" style={{ textWrap: 'balance' }}>
              Use your phone or your laptop
            </h2>
          </div>
          <div className="lg:col-span-6">
            <p className="text-base text-[#291B0A]/85 leading-relaxed">
              {selectedEvent.device_note}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Phone Friendly</span>
              <Smartphone className="w-4 h-4" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900]">No Laptop Required</p>
            <p className="text-sm text-[#291B0A]/75 mt-2">
              Follow every live lesson and build real projects right from your smartphone browser.
            </p>
          </div>

          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Class Dates</span>
              <Laptop className="w-4 h-4" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900] tabular-nums">
              {selectedEvent.duration}
            </p>
            <p className="text-sm text-[#291B0A]/75 mt-2">
              {selectedEvent.date_range} · Live at {selectedEvent.time_label}
            </p>
          </div>

          <div className="rounded-2xl bg-[#F1E5D2] border border-[#845522]/25 p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Instant Confirmation ({currency})</span>
              <ShieldCheck className="w-4 h-4 text-[#100900]" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900] tabular-nums">
              {activePriceLabel}
            </p>
            <p className="text-sm text-[#291B0A]/85 mt-2">
              {currency === 'NGN'
                ? 'One fixed class fee · Instant access to your ticket and student group.'
                : `Today's equivalent of ${baseNgnLabel} NGN · Instant ticket & student group access.`}
            </p>
          </div>
        </div>
      </section>

      {/* Section 03: Sign Up & Paystack Checkout */}
      <section id="register" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="rounded-[28px] bg-[#100900] text-[#F1E5D2] p-6 sm:p-10 lg:p-12 border border-[#845522]/40">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5">
              <span className="font-display text-4xl font-extrabold text-[#F5A623]/40 tabular-nums block mb-2">
                03
              </span>
              <h2 className="font-display text-3xl font-bold text-[#F1E5D2]" style={{ textWrap: 'balance' }}>
                Join {selectedEvent.title}
              </h2>
              <p className="text-sm text-[#F1E5D2]/80 mt-3 leading-relaxed">
                Fill in your details below to book your spot. You&apos;ll pay safely with Paystack, and your ticket number and class group links will unlock right away once payment goes through.
              </p>

              <div className="mt-7 space-y-3 border-t border-[#845522]/30 pt-6 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Dates</span>
                  <span className="font-semibold text-[#F1E5D2]">{selectedEvent.date_range}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Length &amp; Time</span>
                  <span className="font-semibold text-[#F1E5D2]">
                    {selectedEvent.duration} · {selectedEvent.time_label}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Standard Fee</span>
                  <span className="font-semibold text-[#F1E5D2] tabular-nums">{baseNgnLabel} NGN</span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-[#F1E5D2]/70">Your Total ({currency})</span>
                  <span className="font-display text-2xl font-bold text-[#F5A623] tabular-nums">
                    {activePriceLabel}
                  </span>
                </div>
              </div>

              <div className="mt-6 rounded-xl bg-[#291B0A] border border-[#845522]/30 p-4 text-xs text-[#F1E5D2]/80 flex items-start gap-3">
                <Globe className="w-4 h-4 text-[#F5A623] shrink-0 mt-0.5" />
                <span>
                  Every seat costs the same {baseNgnLabel} NGN base fee. Other currencies automatically adjust using today&apos;s live exchange rate.
                </span>
              </div>
            </div>

            <div className="lg:col-span-7">
              <form
                onSubmit={handleSubmit}
                className="rounded-2xl bg-[#FAF7F2] text-[#100900] p-6 sm:p-8 space-y-5"
              >
                {!selectedEvent.registration_open && (
                  <div className="rounded-xl bg-amber-100 border border-amber-300 px-4 py-3 text-sm text-[#100900]">
                    Sign-ups for this class are currently closed.
                  </div>
                )}

                <div className="rounded-xl bg-white border border-[#E5D9C5] p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="reg-currency" className="block text-xs font-semibold text-[#291B0A]">
                      Choose Your Payment Currency
                    </label>
                    <button
                      type="button"
                      onClick={handleRefreshRates}
                      disabled={refreshingRates}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#845522] hover:text-[#100900] cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingRates ? 'animate-spin' : ''}`} />
                      <span>{refreshingRates ? 'Updating rate...' : 'Update rate'}</span>
                    </button>
                  </div>

                  <select
                    id="reg-currency"
                    value={currency}
                    onChange={(e) => {
                      const next = normalizeSupportedCurrency(e.target.value);
                      if (next) {
                        setCurrency(next);
                        setFormError(null);
                      }
                    }}
                    className="w-full rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-sm font-semibold text-[#100900] focus:outline-none focus:border-[#845522] cursor-pointer"
                  >
                    {availableCurrencies.map((code) => {
                      const meta = PAYSTACK_CURRENCIES[code];
                      const val = convertFromNgnBase(selectedEvent.ngn_price, code, exchangeRates.rates);
                      const pricePreview =
                        val !== null ? formatCurrencyAmount(val, code) : 'Rate unavailable';
                      return (
                        <option key={code} value={code}>
                          {meta.name} ({meta.code} {meta.symbol}) — {pricePreview}
                        </option>
                      );
                    })}
                  </select>

                  <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-semibold text-[#845522] uppercase tracking-wide">
                        You Pay ({activeCurrencyMeta.code})
                      </p>
                      <p className="font-display text-2xl font-extrabold text-[#100900] tabular-nums mt-0.5">
                        {activePriceLabel}
                      </p>
                    </div>
                    <div className="text-right text-xs text-[#291B0A]/80">
                      <p className="font-semibold text-[#100900]">
                        Base Fee: {baseNgnLabel} NGN
                      </p>
                      {currency !== 'NGN' && activeFxRate ? (
                        <p className="font-mono text-[11px] text-[#845522] mt-0.5">
                          Today&apos;s rate: 1 NGN = {activeFxRate.toFixed(6)} {currency}
                        </p>
                      ) : (
                        <p className="text-[11px] text-[#845522] mt-0.5">
                          Standard Nigerian Naira fee
                        </p>
                      )}
                    </div>
                  </div>

                  {convertedAmount === null && (
                    <div className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="space-y-1.5">
                        <p>
                          Today&apos;s exchange rate for <strong>{currency}</strong> isn&apos;t available right now. Tap &ldquo;Update rate&rdquo; or pay in Naira ({baseNgnLabel}) instead.
                        </p>
                        <button
                          type="button"
                          onClick={() => setCurrency('NGN')}
                          className="rounded-lg bg-[#100900] text-[#F5A623] font-bold px-3 py-1.5 text-[11px] cursor-pointer"
                        >
                          Switch to NGN ({baseNgnLabel})
                        </button>
                      </div>
                    </div>
                  )}

                  {isMerchantCurrencyUnsupported && convertedAmount !== null && (
                    <div className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] px-4 py-3 text-xs text-[#291B0A]">
                      <p>
                        Estimated total: <strong>{activePriceLabel} ({currency})</strong>. Paystack checkout charges the{' '}
                        <strong>{baseNgnLabel} NGN</strong> equivalent, and your bank or card converts it automatically.
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="reg-full-name" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                    Full Name (this goes on your class ticket)
                  </label>
                  <input
                    id="reg-full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Chinedu Okafor"
                    className="w-full rounded-xl bg-white border border-[#E5D9C5] px-4 py-3 text-sm text-[#100900] focus:outline-none focus:border-[#845522]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="reg-email" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                      Email Address
                    </label>
                    <input
                      id="reg-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-xl bg-white border border-[#E5D9C5] px-4 py-3 text-sm text-[#100900] focus:outline-none focus:border-[#845522]"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-phone" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                      Phone Number (WhatsApp preferred)
                    </label>
                    <input
                      id="reg-phone"
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+234 800 000 0000"
                      className="w-full rounded-xl bg-white border border-[#E5D9C5] px-4 py-3 text-sm text-[#100900] focus:outline-none focus:border-[#845522]"
                    />
                  </div>
                </div>

                {formError && (
                  <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
                    {formError}
                  </div>
                )}

                {checkoutInfo && (
                  <div className="rounded-xl bg-[#F1E5D2] border border-[#845522]/30 p-4 text-sm text-[#100900] space-y-2">
                    <p className="font-semibold">
                      Details Saved · Ref <span className="font-mono">{checkoutInfo.tx_ref}</span>
                    </p>
                    <p className="text-xs text-[#291B0A]">{checkoutInfo.message}</p>
                    {isSafePaystackCheckoutUrl(checkoutInfo.checkout_url) && (
                      <a
                        href={checkoutInfo.checkout_url}
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg bg-[#100900] text-[#F5A623] px-4 py-2 text-xs font-bold"
                      >
                        <span>Continue to Payment</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !canProceedToPay}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 disabled:opacity-60 text-[#100900] font-bold text-sm px-6 py-4 transition-colors cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Opening Payment Page...</span>
                    </>
                  ) : (
                    <>
                      <CreditCard className="w-4 h-4" />
                      <span>
                        {convertedAmount !== null
                          ? isMerchantCurrencyUnsupported && currency !== 'NGN'
                            ? `Pay ${baseNgnLabel} NGN (~${activePriceLabel}) with Paystack`
                            : `Pay ${activePriceLabel} (${currency}) with Paystack`
                          : 'Choose an Available Currency to Pay'}
                      </span>
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>
        </div>
      </section>

      {/* Footer (Admin Console link lives strictly in footer) */}
      <footer className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-10 border-t border-[#E5D9C5] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 text-sm text-[#291B0A]">
        <div className="flex items-center gap-3">
          <div className="bg-[#100900] rounded-lg px-2.5 py-1.5">
            <img
              src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
              alt="DZN Africa"
              className="h-7 w-auto object-contain"
            />
          </div>
          <div>
            <p className="font-semibold text-[#100900]">DZN Africa Masterclass</p>
            {isSafeEmailAddress(bootstrap.support_email) ? (
              <p className="text-xs text-[#845522]">
                Need help?{' '}
                <a href={`mailto:${bootstrap.support_email.trim()}`} className="underline">
                  {bootstrap.support_email.trim()}
                </a>
              </p>
            ) : (
              <p className="text-xs text-[#845522]">Official Class Registration &amp; Student Portal</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-[#291B0A]">
          <button type="button" onClick={() => onNavigate('portal')} className="hover:text-[#845522] cursor-pointer">
            Class Portal
          </button>
          <button type="button" onClick={() => onNavigate('verify')} className="hover:text-[#845522] cursor-pointer">
            Check a Ticket
          </button>
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('privacy');
            }}
            className="hover:text-[#845522] cursor-pointer"
          >
            Privacy Policy
          </a>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('terms');
            }}
            className="hover:text-[#845522] cursor-pointer"
          >
            Terms of Service
          </a>
          <button type="button" onClick={() => onNavigate('admin')} className="hover:text-[#845522] cursor-pointer">
            Admin Console
          </button>
        </div>
      </footer>
    </div>
  );
}
