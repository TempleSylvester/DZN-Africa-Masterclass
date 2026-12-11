# DZN Africa Masterclass Platform — Setup, Testing & Deployment Handover

## 1. Architecture Overview
- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (`src/`)
- **Backend & Real-Time Server**: Node.js + Express + WebSocket (`server.ts`, `server/`)
  - Relational SQLite persistence (`data/dzn_masterclass.db`) with foreign keys, unique constraints, atomic serial generation, and idempotent payment promotion
  - Live Speech-to-Speech Translation WebSocket bridge using `gemini-4-live-translate` (`@google/genai` `v1beta`)
  - Background scheduler (`server/scheduler.ts`) for incomplete-payment follow-up reminders and WAT scheduled sales reports
- **External Provider Handover Artifacts**:
  - `supabase/migrations/001_schema.sql`: PostgreSQL schema, RLS policies, and `allocate_ticket_serial` atomic RPC
  - `wrangler.toml` (and `cloudflare/wrangler.toml`): Cloudflare Workers static assets configuration (`./dist`, worker name `dzn-africa-masterclass`)

---

## 2. External Credentials You Must Configure

### A. Gemini API (Live Speech-to-Speech Translation)
- **Variable**: `GEMINI_API_KEY`
- Automatically injected via AI Studio **Settings > Secrets** in preview, or set in your hosting provider secrets.

### B. Paystack (Live Production)
1. Log in to your **Paystack Dashboard** (`https://dashboard.paystack.com`) and navigate to **Settings > API Keys & Webhooks**.
2. Copy your Live credentials:
   - **Public Key** (`PAYSTACK_PUBLIC_KEY`): `pk_live_...`
   - **Secret Key** (`PAYSTACK_SECRET_KEY`): `sk_live_...` — strictly server-side only; never expose to client bundles.
3. Under **Settings > API Keys & Webhooks**:
   - Set **Webhook URL** to: `https://<your-domain>/api/webhooks/paystack`
   - Paystack signs every webhook with HMAC-SHA512 (`x-paystack-signature`) using your `PAYSTACK_SECRET_KEY`; no separate webhook hash variable is needed.
   - Optionally set **Callback URL** (the backend also passes `https://<your-domain>/?view=payment-callback` per transaction).
4. **Currency Check**: Verify in your Paystack Merchant settings which currencies (e.g., `NGN`, `USD`) are enabled on your Paystack integration before activating them per event in the Admin Dashboard.

### C. Brevo (Transactional Emails)
1. Create a Brevo account and verify your sending domain/sender address in **Senders, Domains & Dedicated IPs**.
2. Generate a transactional API key (`SMTP & API > API Keys`) and set `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (e.g., `noreply@yourdomain.com`), and `BREVO_SENDER_NAME` (e.g., `DZN Africa`) in server-side secrets.
3. All payment confirmations, ticket IDs, and access codes are sent through `POST https://api.brevo.com/v3/smtp/email` with non-blocking error handling, while keeping the post-payment receipt card and Class Portal recovery available if email delivery fails.

### D. Administrator Security
- On first launch when `ADMIN_PASSCODE` is unset, visit `/?view=admin` to claim your primary administrator account (password hashed via `scrypt`).
- Optionally set `ADMIN_PASSCODE` in server secrets to enforce an environment passcode override.

---

## 3. Deployment Guide (Cloudflare Pages + Supabase + GitHub)
1. **GitHub**: Push this repository to GitHub (`.env` and `data/*.db` are ignored; `.env.example` contains variable names only).
2. **Supabase**: Run `supabase/migrations/001_schema.sql` in the Supabase SQL Editor. Store `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`), and optionally `SUPABASE_JWKS_URL` strictly in server-side secrets.
3. **Static Frontend Hosting (Cloudflare Workers / Cloudflare Pages)**:
   - Build command: `bun run build` (or `npm run build`)
   - Output directory: `dist`
   - Cloudflare Workers deploy from root: `npx wrangler deploy` (uses root `wrangler.toml`)
4. **Backend / Scheduled Jobs**:
   - Deploy `server.ts` on a Node.js container (e.g., Cloud Run / Fly.io) for persistent WebSocket + SQLite/Postgres support, OR port `/api/*` handlers to a Worker `main` entrypoint alongside `[triggers]` in `wrangler.toml`.

---

## 4. Production Launch Checklist
- [ ] Sign in to `/?view=admin` via Google OAuth and verify Admin Passcode (`ADMIN_PASSCODE`).
- [ ] Configure Live Paystack keys (`PAYSTACK_PUBLIC_KEY=pk_live_...` and `PAYSTACK_SECRET_KEY=sk_live_...`) and set the Paystack Live Webhook URL to `https://<your-domain>/api/webhooks/paystack`.
- [ ] Configure verified Brevo sender credentials (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`) in server secrets.
- [ ] Add real Community Access links (WhatsApp, Telegram, Discord, etc.) and confirm `Full` / `Inactive` links are hidden from portals.
- [ ] Verify live checkout initialization, `x-paystack-signature` HMAC-SHA512 webhook verification, portal access recovery, PNG ticket export (`MC-2027-XXXX`), and QR verification at `/?view=verify`.
