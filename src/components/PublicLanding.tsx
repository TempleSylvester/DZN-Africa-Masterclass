import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Globe,
  Laptop,
  Languages,
  Loader2,
  ShieldCheck,
  Smartphone,
  Ticket,
} from 'lucide-react';
import type { MasterclassEvent, PublicBootstrap } from '../types';
import { LiveTranslationStudio } from './LiveTranslationStudio';

interface PublicLandingProps {
  bootstrap: PublicBootstrap;
  selectedEvent: MasterclassEvent;
  onSelectEvent: (event: MasterclassEvent) => void;
  onNavigate: (view: 'landing' | 'portal' | 'admin' | 'verify', params?: Record<string, string>) => void;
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
  const [currency, setCurrency] = useState<'NGN' | 'USD'>(
    selectedEvent.accepted_currencies.includes('NGN') ? 'NGN' : 'USD',
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [checkoutInfo, setCheckoutInfo] = useState<{
    tx_ref: string;
    expected_amount: number;
    currency: 'NGN' | 'USD';
    gateway_configured: boolean;
    checkout_url: string | null;
    paystack_mode: string;
    message?: string;
  } | null>(null);
  const [showLiveTranslator, setShowLiveTranslator] = useState(false);

  useEffect(() => {
    if (!selectedEvent.accepted_currencies.includes(currency)) {
      setCurrency(selectedEvent.accepted_currencies[0] || 'NGN');
    }
  }, [selectedEvent, currency]);

  useEffect(() => {
    if (!resumeTxRef) return;
    fetch(`/api/registrations/resume/${encodeURIComponent(resumeTxRef)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.registration) {
          setFullName(data.registration.full_name || '');
          setEmail(data.registration.email || '');
          if (data.registration.currency === 'USD' || data.registration.currency === 'NGN') {
            setCurrency(data.registration.currency);
          }
          if (data.registration.checkout_url) {
            setCheckoutInfo({
              tx_ref: resumeTxRef,
              expected_amount: data.registration.expected_amount,
              currency: data.registration.currency,
              gateway_configured: true,
              checkout_url: data.registration.checkout_url,
              paystack_mode: bootstrap.paystack_mode,
              message: 'Your incomplete registration was loaded. Continue to Paystack checkout below.',
            });
          }
        }
      })
      .catch(() => {});
  }, [resumeTxRef, bootstrap.paystack_mode]);

  const activePriceLabel =
    currency === 'NGN'
      ? `₦${selectedEvent.ngn_price.toLocaleString('en-NG')}`
      : `$${selectedEvent.usd_price.toLocaleString('en-US')}`;

  const dualPriceSummary = [
    selectedEvent.accepted_currencies.includes('NGN')
      ? `₦${selectedEvent.ngn_price.toLocaleString('en-NG')}`
      : null,
    selectedEvent.accepted_currencies.includes('USD')
      ? `$${selectedEvent.usd_price.toLocaleString('en-US')}`
      : null,
  ]
    .filter(Boolean)
    .join(' / ');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setCheckoutInfo(null);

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
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'Could not start registration.');
        return;
      }

      if (data.checkout_url) {
        window.location.assign(data.checkout_url);
        return;
      }

      setCheckoutInfo({
        tx_ref: data.tx_ref,
        expected_amount: data.expected_amount,
        currency: data.currency,
        gateway_configured: Boolean(data.gateway_configured),
        checkout_url: data.checkout_url,
        paystack_mode: data.paystack_mode,
        message: data.message,
      });
    } catch {
      setFormError('Network error while connecting to the registration server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900]">
      {bootstrap.testing_mode && (
        <div className="bg-[#F5A623] text-[#100900] text-xs font-semibold text-center py-2 px-4">
          Website Testing Mode is active in Admin. Public live checkout remains strictly separated from test simulations.
        </div>
      )}

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-4 flex items-center justify-between gap-8">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('landing');
          }}
          className="inline-flex items-center shrink-0 bg-[#100900] rounded-lg px-2.5 py-1.5"
        >
          <img
            src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
            alt="DZN Africa"
            className="h-8 w-auto object-contain"
          />
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#291B0A]">
          <a href="#outcomes" className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0">
            Outcomes
          </a>
          <a href="#compatibility" className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0">
            Compatibility
          </a>
          <a href="#schedule" className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0">
            Schedule
          </a>
          <button
            type="button"
            onClick={() => onNavigate('portal')}
            className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Participant Portal
          </button>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="hover:text-[#845522] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Admin
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <a
            href="#register"
            className="inline-flex items-center justify-center rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F5A623] font-semibold text-sm px-5 py-2.5 transition-colors whitespace-nowrap shrink-0"
          >
            Register Now
          </a>
        </div>
      </header>

      {/* Optional Multi-Event Switcher when >1 published event exists */}
      {bootstrap.events.length > 1 && (
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pb-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#845522] font-medium mr-1">Available Masterclasses:</span>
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

      {/* Hero Section (Guided by reference screenshot composition, using DZN Africa Espresso/Amber/Cream palette) */}
      <section id="top" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pb-16">
        <div className="relative rounded-[28px] bg-[#100900] text-[#F1E5D2] overflow-hidden border border-[#845522]/30">
          {/* Subtle warm radial glow */}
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
                <div className="flex flex-wrap items-center gap-3">
                  <a
                    href="#register"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 text-[#100900] font-bold text-sm px-6 py-3.5 transition-colors whitespace-nowrap"
                  >
                    <span>Reserve Seat · {dualPriceSummary}</span>
                    <ArrowRight className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowLiveTranslator((v) => !v)}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#291B0A] hover:bg-[#845522]/40 border border-[#845522]/40 text-[#F1E5D2] font-medium text-sm px-4 py-3.5 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Languages className="w-4 h-4 text-[#F5A623]" />
                    <span>Live Translation</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Layered 3-card showcase matching reference composition */}
            <div className="mt-12 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-4 rounded-2xl bg-[#291B0A]/90 border border-[#845522]/40 p-6 flex flex-col justify-between min-h-[190px]">
                <div className="flex items-center justify-between text-xs text-[#F1E5D2]/70">
                  <span>Training Schedule</span>
                  <span className="font-mono text-[#F5A623] tabular-nums">{selectedEvent.duration}</span>
                </div>
                <div className="mt-6">
                  <p className="font-display text-xl font-bold text-[#F1E5D2]">{selectedEvent.date_range}</p>
                  <p className="text-sm text-[#F1E5D2]/75 mt-1">
                    Live sessions at {selectedEvent.time_label} ({selectedEvent.timezone})
                  </p>
                </div>
              </div>

              <div className="md:col-span-4 rounded-2xl bg-gradient-to-br from-[#845522] via-[#291B0A] to-[#100900] border border-[#F5A623]/50 p-7 flex flex-col justify-between min-h-[225px] shadow-xl">
                <div className="flex items-center justify-between">
                  <img
                    src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
                    alt="DZN Africa"
                    className="h-8 w-auto rounded object-contain"
                  />
                  <span className="font-mono text-xs text-[#F5A623] tabular-nums">VERIFIED PASS</span>
                </div>
                <div className="mt-8">
                  <p className="text-xs text-[#F1E5D2]/80">Registration Fee</p>
                  <p className="font-display text-3xl font-extrabold text-[#F5A623] mt-1 tabular-nums">
                    {dualPriceSummary}
                  </p>
                  <p className="text-xs text-[#F1E5D2]/80 mt-2">
                    Includes verified attendance ticket, portal &amp; community access
                  </p>
                </div>
              </div>

              <div className="md:col-span-4 rounded-2xl bg-[#F1E5D2] text-[#100900] border border-[#E5D9C5] p-6 flex flex-col justify-between min-h-[190px]">
                <div className="flex items-center justify-between text-xs text-[#845522] font-semibold">
                  <span>Device Compatibility</span>
                  <Smartphone className="w-4 h-4 text-[#100900]" />
                </div>
                <div className="mt-6">
                  <p className="font-display text-xl font-bold text-[#100900]">Smartphone or PC</p>
                  <p className="text-sm text-[#291B0A] mt-1">
                    A PC is not compulsory—learn and build from either device.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom notch bridge inspired by reference screenshot */}
          <div className="relative flex justify-center pb-5">
            <a
              href="#outcomes"
              className="inline-flex items-center gap-2 rounded-full bg-[#FAF7F2] text-[#100900] px-5 py-2 text-xs font-bold tracking-wide shadow-md hover:bg-[#F1E5D2] transition-colors"
            >
              <span>Explore Curriculum</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </section>

      {/* Optional Live Speech Translation Drawer */}
      {showLiveTranslator && (
        <section className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 pb-12">
          <LiveTranslationStudio />
        </section>
      )}

      {/* Section 01: Learning Outcomes (Asymmetric Split + 2x2 Grid matching reference screenshot) */}
      <section id="outcomes" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          <div className="lg:col-span-5">
            <span className="font-display text-5xl font-extrabold text-[#845522]/30 tabular-nums block mb-3">
              01
            </span>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#845522] mb-2">
              Learning Outcomes
            </p>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#100900] leading-tight" style={{ textWrap: 'balance' }}>
              Practical outcomes built over 7 focused days
            </h2>
            <p className="text-base text-[#291B0A]/85 leading-relaxed mt-4 mb-8">
              Every session at 9 PM WAT moves step-by-step from clear AI prompting to real, published websites, functional applications, and a portfolio you can share.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <a
                href="#register"
                className="inline-flex items-center gap-2 rounded-xl bg-[#100900] hover:bg-[#291B0A] text-[#F1E5D2] font-semibold text-sm px-6 py-3 transition-colors whitespace-nowrap"
              >
                Register for Masterclass
              </a>
              <button
                type="button"
                onClick={() => onNavigate('verify')}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#845522] hover:text-[#100900] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Ticket className="w-4 h-4" />
                <span>Verify a Ticket Serial</span>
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

      {/* Section 02: Compatibility & Schedule */}
      <section id="compatibility" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-end mb-12">
          <div className="lg:col-span-6">
            <span className="font-display text-5xl font-extrabold text-[#845522]/30 tabular-nums block mb-3">
              02
            </span>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#845522] mb-2">
              Device Accessibility
            </p>
            <h2 className="font-display text-3xl sm:text-4xl font-bold text-[#100900] leading-tight" style={{ textWrap: 'balance' }}>
              Build with your Smartphone or PC
            </h2>
          </div>
          <div className="lg:col-span-6">
            <p className="text-base text-[#291B0A]/85 leading-relaxed">
              {selectedEvent.device_note}
            </p>
          </div>
        </div>

        {/* 3 bold highlight blocks inspired by reference screenshot */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-14">
          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Smartphone Ready</span>
              <Smartphone className="w-4 h-4" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900]">PC Not Compulsory</p>
            <p className="text-sm text-[#291B0A]/75 mt-2">
              Follow every demonstration and complete your projects directly from your phone browser.
            </p>
          </div>

          <div className="rounded-2xl bg-white border border-[#E5D9C5] p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Laptop / Desktop</span>
              <Laptop className="w-4 h-4" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900] tabular-nums">
              {selectedEvent.duration}
            </p>
            <p className="text-sm text-[#291B0A]/75 mt-2">
              {selectedEvent.date_range} · Daily at {selectedEvent.time_label}
            </p>
          </div>

          <div className="rounded-2xl bg-[#F1E5D2] border border-[#845522]/25 p-7">
            <div className="flex items-center justify-between text-xs text-[#845522] font-semibold mb-3">
              <span>Verified Access</span>
              <ShieldCheck className="w-4 h-4 text-[#100900]" />
            </div>
            <p className="font-display text-2xl font-extrabold text-[#100900] tabular-nums">
              {dualPriceSummary}
            </p>
            <p className="text-sm text-[#291B0A]/85 mt-2">
              Instant portal unlock, unique attendance ticket serial, and community links after payment verification.
            </p>
          </div>
        </div>

        {/* 7-Day Curriculum Roadmap */}
        <div id="schedule" className="rounded-2xl bg-white border border-[#E5D9C5] p-6 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5D9C5] pb-5 mb-6">
            <div>
              <h3 className="font-display text-xl font-bold text-[#100900]">Training Schedule &amp; Roadmap</h3>
              <p className="text-sm text-[#845522] mt-0.5">
                {selectedEvent.date_range} · {selectedEvent.time_label} ({selectedEvent.timezone})
              </p>
            </div>
            <a
              href="#register"
              className="text-sm font-semibold text-[#100900] hover:text-[#845522] inline-flex items-center gap-1"
            >
              <span>Proceed to registration</span>
              <ArrowRight className="w-4 h-4" />
            </a>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            {selectedEvent.schedule_items.map((item, idx) => (
              <div key={idx} className="rounded-xl bg-[#FAF7F2] border border-[#E5D9C5] p-5">
                <p className="font-mono text-xs font-semibold text-[#845522] tabular-nums">{item.day}</p>
                <h4 className="font-display font-bold text-[#100900] mt-2">{item.title}</h4>
                <p className="text-sm text-[#291B0A]/80 mt-2 leading-relaxed">{item.summary}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 03: Registration & Paystack Checkout */}
      <section id="register" className="max-w-[1240px] mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 border-t border-[#E5D9C5]">
        <div className="rounded-[28px] bg-[#100900] text-[#F1E5D2] p-6 sm:p-10 lg:p-12 border border-[#845522]/40">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5">
              <span className="font-display text-4xl font-extrabold text-[#F5A623]/40 tabular-nums block mb-2">
                03
              </span>
              <h2 className="font-display text-3xl font-bold text-[#F1E5D2]" style={{ textWrap: 'balance' }}>
                Register for {selectedEvent.title}
              </h2>
              <p className="text-sm text-[#F1E5D2]/80 mt-3 leading-relaxed">
                Complete your registration details below. You will be redirected to Paystack’s secure checkout to complete payment. Your seat, unique ticket serial, and community links unlock automatically once our backend verifies your payment.
              </p>

              <div className="mt-7 space-y-3 border-t border-[#845522]/30 pt-6 text-sm">
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Dates</span>
                  <span className="font-semibold text-[#F1E5D2]">{selectedEvent.date_range}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Duration &amp; Time</span>
                  <span className="font-semibold text-[#F1E5D2]">
                    {selectedEvent.duration} · {selectedEvent.time_label}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#F1E5D2]/70">Selected Fee</span>
                  <span className="font-display text-xl font-bold text-[#F5A623] tabular-nums">
                    {activePriceLabel} ({currency})
                  </span>
                </div>
              </div>

              <div className="mt-6 rounded-xl bg-[#291B0A] border border-[#845522]/30 p-4 text-xs text-[#F1E5D2]/80 flex items-start gap-3">
                <Globe className="w-4 h-4 text-[#F5A623] shrink-0 mt-0.5" />
                <span>
                  Payment confirmation is verified independently via Paystack on our server. Do not share your private portal link once issued.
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
                    Registration for this event is currently closed by the administrator.
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#291B0A] mb-2">
                    Select Payment Currency
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    {selectedEvent.accepted_currencies.map((curr) => (
                      <button
                        key={curr}
                        type="button"
                        onClick={() => setCurrency(curr)}
                        className={`rounded-xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                          currency === curr
                            ? 'bg-[#100900] text-[#F1E5D2] border-[#100900]'
                            : 'bg-white text-[#100900] border-[#E5D9C5] hover:border-[#845522]'
                        }`}
                      >
                        <div className="text-xs opacity-75">{curr === 'NGN' ? 'Nigerian Naira' : 'US Dollars'}</div>
                        <div className="font-display text-lg font-bold tabular-nums mt-0.5">
                          {curr === 'NGN'
                            ? `₦${selectedEvent.ngn_price.toLocaleString('en-NG')}`
                            : `$${selectedEvent.usd_price.toLocaleString('en-US')}`}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-full-name" className="block text-xs font-semibold text-[#291B0A] mb-1.5">
                    Full Name (appears on your Attendance Ticket)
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
                      Registration Saved · Ref <span className="font-mono">{checkoutInfo.tx_ref}</span>
                    </p>
                    <p className="text-xs text-[#291B0A]">{checkoutInfo.message}</p>
                    {checkoutInfo.checkout_url && (
                      <a
                        href={checkoutInfo.checkout_url}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#100900] text-[#F5A623] px-4 py-2 text-xs font-bold"
                      >
                        <span>Continue to Paystack Checkout</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !selectedEvent.registration_open}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F5A623] hover:bg-[#F5A623]/90 disabled:opacity-60 text-[#100900] font-bold text-sm px-6 py-4 transition-colors cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Preparing Paystack Checkout...</span>
                    </>
                  ) : (
                    <>
                      <CreditCard className="w-4 h-4" />
                      <span>Proceed to Pay {activePriceLabel} via Paystack</span>
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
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
            <p className="font-semibold text-[#100900]">DZN Africa Masterclass Platform</p>
            {bootstrap.support_email ? (
              <p className="text-xs text-[#845522]">
                Support:{' '}
                <a href={`mailto:${bootstrap.support_email}`} className="underline">
                  {bootstrap.support_email}
                </a>
              </p>
            ) : (
              <p className="text-xs text-[#845522]">Verified Registration &amp; Participant Portal</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-xs font-medium text-[#291B0A]">
          <button type="button" onClick={() => onNavigate('portal')} className="hover:text-[#845522] cursor-pointer">
            Participant Portal
          </button>
          <button type="button" onClick={() => onNavigate('verify')} className="hover:text-[#845522] cursor-pointer">
            Verify Ticket
          </button>
          <button type="button" onClick={() => onNavigate('admin')} className="hover:text-[#845522] cursor-pointer">
            Admin Console
          </button>
        </div>
      </footer>
    </div>
  );
}
