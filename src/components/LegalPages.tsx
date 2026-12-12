import { ArrowLeft, FileText, ShieldCheck } from 'lucide-react';
import { isSafeEmailAddress } from '../utils/urlSafety';

interface LegalPageViewProps {
  page: 'privacy' | 'terms';
  supportEmail?: string;
  onNavigate: (view: 'landing' | 'portal' | 'verify' | 'privacy' | 'terms' | 'admin') => void;
}

export function LegalPageView({ page, supportEmail, onNavigate }: LegalPageViewProps) {
  const contactEmail = isSafeEmailAddress(supportEmail) ? supportEmail.trim() : 'dznafrica@gmail.com';
  const isPrivacy = page === 'privacy';

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#100900] flex flex-col">
      <header className="max-w-[960px] w-full mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-4 flex items-center justify-between gap-4 border-b border-[#E5D9C5]">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('landing');
          }}
          className="inline-flex items-center shrink-0 bg-[#100900] rounded-lg px-2.5 py-1.5"
        >
          <img
            src={`${import.meta.env.BASE_URL}assets/aistudio/dzn_logo_3f0e2196.jpg`}
            alt="DZN Africa"
            className="h-7 w-auto object-contain"
          />
        </a>

        <button
          type="button"
          onClick={() => onNavigate('landing')}
          className="inline-flex items-center gap-2 rounded-xl border border-[#E5D9C5] bg-white hover:bg-[#F1E5D2]/50 px-4 py-2 text-xs font-semibold text-[#100900] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Website</span>
        </button>
      </header>

      <main className="max-w-[960px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 flex-1">
        <div className="rounded-2xl bg-white border border-[#E5D9C5] p-6 sm:p-10 space-y-8">
          <div className="space-y-3 border-b border-[#E5D9C5] pb-6">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#845522]">
              {isPrivacy ? <ShieldCheck className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
              <span>DZN Africa Masterclass</span>
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#100900]">
              {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
            </h1>
            <p className="text-xs text-[#845522]">Last updated: December 2026</p>
          </div>

          {isPrivacy ? (
            <div className="space-y-6 text-sm leading-relaxed text-[#291B0A]">
              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  1. Information We Collect
                </h2>
                <p>
                  When you register for a DZN Africa Masterclass session, we collect your{' '}
                  <strong>full name</strong>, <strong>email address</strong>,{' '}
                  <strong>phone number</strong>, and <strong>payment confirmation details</strong>{' '}
                  solely for course enrollment, issuing your digital class ticket, and unlocking
                  your student portal.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  2. How We Use Your Information
                </h2>
                <p>
                  Your details are used strictly to register your seat, verify your payment,
                  deliver your ticket number and class access links by email, and share important
                  class updates. We do not sell, rent, or share your personal information with
                  unrelated third parties.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  3. Payment Processing
                </h2>
                <p>
                  All payments are handled securely by Paystack. DZN Africa Masterclass receives
                  only transaction verification and payment status confirmations—we never see or
                  store your card number, bank PIN, or banking passwords.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  4. Data Retention &amp; Requests
                </h2>
                <p>
                  We keep enrollment and ticket records only as long as needed to confirm your seat
                  and support class attendance. To update or request removal of your details, email{' '}
                  <a href={`mailto:${contactEmail}`} className="font-semibold text-[#845522] underline">
                    {contactEmail}
                  </a>
                  .
                </p>
              </section>
            </div>
          ) : (
            <div className="space-y-6 text-sm leading-relaxed text-[#291B0A]">
              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  1. Enrollment &amp; Class Tickets
                </h2>
                <p>
                  By registering and completing payment for DZN Africa Masterclass, you receive a
                  personal digital ticket and student portal link for the selected session. Each
                  ticket covers one participant and may not be resold or transferred without
                  approval.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  2. Pricing &amp; Payments
                </h2>
                <p>
                  The masterclass fee is anchored in Nigerian Naira (₦7,000 NGN). Currency
                  estimates displayed on the registration page use live exchange rates for
                  convenience, and final checkout is verified securely through Paystack before a
                  ticket is issued.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  3. Class Materials &amp; Student Conduct
                </h2>
                <p>
                  Class sessions, guides, community links, and downloadable resources shared in
                  the Class Portal are provided for your personal learning and may not be
                  republished or redistributed commercially. Participants agree to keep student
                  community spaces respectful and constructive.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-lg font-bold text-[#100900]">
                  4. Support &amp; Contact
                </h2>
                <p>
                  If you run into trouble confirming a payment, locating your ticket, or joining a
                  class session, please contact us at{' '}
                  <a href={`mailto:${contactEmail}`} className="font-semibold text-[#845522] underline">
                    {contactEmail}
                  </a>
                  .
                </p>
              </section>
            </div>
          )}
        </div>
      </main>

      <footer className="max-w-[960px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 border-t border-[#E5D9C5] flex flex-wrap items-center justify-between gap-4 text-xs font-medium text-[#291B0A]">
        <span className="text-[#845522]">DZN Africa Masterclass</span>
        <div className="flex flex-wrap items-center gap-6">
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('privacy');
            }}
            className={`hover:text-[#845522] ${isPrivacy ? 'font-bold text-[#100900] underline' : ''}`}
          >
            Privacy Policy
          </a>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('terms');
            }}
            className={`hover:text-[#845522] ${!isPrivacy ? 'font-bold text-[#100900] underline' : ''}`}
          >
            Terms of Service
          </a>
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="hover:text-[#845522] cursor-pointer"
          >
            Home
          </button>
        </div>
      </footer>
    </div>
  );
}
