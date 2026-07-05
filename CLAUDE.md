# Hearth — Agent Steering Guide

> A shared-household app for students and roommates: the main roommate creates a household, invites the others, and assigns recurring chores that show up on everyone's Google Calendar.

Live URL: **https://hearth.tnmlabs.com**

---

## Tech Stack

| Concern    | Choice                                            |
|------------|---------------------------------------------------|
| Framework  | Next.js (App Router, TypeScript)                  |
| Frontend   | React + Tailwind CSS                              |
| Database   | Supabase Postgres — raw SQL via `postgres` (postgres-js)  |
| Auth       | Google OAuth via Supabase Auth ("Sign in with Google" + Google Calendar scope) |
| Calendar   | Google Calendar API — two-way sync (app ↔ each assignee's calendar)             |
| Deployment | Vercel (`vercel --prod`)                          |

---

## Golden Principles

**Universal — always enforced:**

- Every mutation input is **validated** with the entity's zod schema in `src/lib/validation.ts` before it touches the DB; invalid input is rejected with a clear error.
- Every async UI renders **loading, empty, and error** states using the shared primitives in `src/components/states/`. API logic is wrapped so failures return a structured error, never an unhandled 500 (see `src/lib/api.ts`).
- Every feature ships a **test** for its core path plus at least one failure case (invalid input rejected). A feature is done only when the **Quality Gate** passes (see CONTRIBUTING.md), plus the smoke check.
- No new npm dependencies without explicit user approval — exhaust existing packages first.
- Monetary amounts stored as **cents** (integers) — never floats.
- All DB access through `src/db/index.ts` only — never import the `postgres` client elsewhere; import `sql` from `@/db`.
- Protected API routes (user-owned entities): `createClient()` + `getUser()` → return 401 if no session; scope every query to the current user.

- **Auth contract (Google OAuth variant — Hearth uses Google, NOT email/password; no `/login` page):**
  1. `src/lib/supabase/client.ts` (browser) and `src/lib/supabase/server.ts` (server) are wrappers around `@supabase/ssr`.
  2. There is **no `/login` page**. The marketing landing (`src/app/page.tsx`) is the sign-in surface: its CTAs render `src/components/GoogleSignIn.tsx`, which calls `supabase.auth.signInWithOAuth({ provider: 'google', options: { scopes: 'https://www.googleapis.com/auth/calendar', queryParams: { access_type: 'offline', prompt: 'consent' }, redirectTo: <origin>/auth/callback } })`. `access_type=offline` + `prompt=consent` are required to receive a `provider_refresh_token`.
  3. `src/app/auth/callback/route.ts` — exchanges the auth code for a session AND captures `session.provider_refresh_token`; encrypts it (see Calendar rules) and upserts it onto the user's profile row. On success → redirect to `/`.
  4. `src/middleware.ts` keeps `/` and `/auth/callback` public and redirects every other unauthenticated request to `/`. API routes enforce auth themselves and return JSON `401` rather than redirecting.
  5. `Navbar.tsx` is a server component: reads session via server client. Logged-out visitors see the landing's "Sign in with Google" CTAs; logged-in users get the avatar + email + a Settings dropdown with Logout. Logout calls `supabase.auth.signOut()` and redirects to `/`.
  6. `@supabase/ssr` is already in `package.json`.
  7. The Google provider must be enabled in the Supabase project with the Google Cloud OAuth client ID/secret, and the Calendar API enabled on that Google Cloud project (provisioning step — see docs/SPEC.md "External services").

**Domain-specific:**

- **Roles:** one `admin` per household (the creator); everyone else is a `member`. Only the admin creates/edits/deletes chores and removes members. Members view chores assigned to them and mark occurrences done. Enforce role in the API, not just the UI.
- **Household scoping:** every Household/Chore/Membership query is scoped to households the current user belongs to. A member sees only chores assigned to them. Never leak cross-household data.
- **Recurrence is an RRULE** (RFC 5545) string, stored verbatim on `Chore.rrule` and passed straight to the Google Calendar API `recurrence` field — one representation drives both the in-app schedule and the calendar event. Validate it as a well-formed RRULE in `validation.ts`.
- **Shared-chore completion = any-one-marks-it.** A `ChoreLog` is unique per `(chore_id, occurrence_date)`; any assignee marking an occurrence completes it for everyone. A repeat mark is idempotent, not an error.
- **Calendar sync is one-way (app → calendar) and best-effort.** Chore create/edit/delete writes/updates/deletes a recurring event on each *connected* assignee's calendar; the `external_event_id` lives on `CalendarLink` per `(user_id, chore_id)`. A failed or skipped write (member hasn't connected Google) NEVER blocks chore persistence and NEVER returns a 500 — it is queued/retryable. All Google Calendar calls go through one server-only module (`src/lib/calendar.ts`); no other file talks to the Calendar API directly.
- **Refresh tokens are encrypted at rest.** `User.google_refresh_token_enc` is encrypted with a server-only key (`TOKEN_ENC_KEY` env var) via a helper in `src/lib/crypto.ts`; it is never sent to the client.
- **No monetary fields in V1** — bills/expense splitting are later SCOPE phases. (The "money as cents" rule applies only when those arrive.)

---

## Directory Map

Updates as files are created with short description.

| Path | Purpose |
|------|---------|
| `src/app/(app)/` | App pages |
| `src/app/api/` | API route handlers |
| `src/app/page.tsx` | Marketing landing — also the sign-in surface (CTAs launch Google directly; no `/login` page) |
| `src/components/GoogleSignIn.tsx` | "Sign in with Google" CTA — calls `signInWithOAuth` |
| `src/app/auth/callback/` | OAuth callback — exchanges code, captures + encrypts the Google refresh token |
| `src/lib/calendar.ts` | **Only** module that calls the Google Calendar API (create/update/delete events) |
| `src/lib/crypto.ts` | Encrypt/decrypt the Google refresh token at rest (`TOKEN_ENC_KEY`) |
| `src/lib/email.ts` | **Only** module that sends email (Resend) — best-effort; `RESEND_API_KEY`/`EMAIL_FROM` |
| `src/lib/notifications.ts` | Notification recipient/digest logic (announcement recipients, due-chore digests) |
| `src/components/` | Shared UI components |
| `src/components/states/` | Loading / Empty / Error UI primitives (reuse everywhere) |
| `src/lib/types.ts` | Shared types / data shapes — **frozen after Sprint 0** |
| `src/lib/validation.ts` | zod schemas per entity (create/update) |
| `src/lib/api.ts` | Consistent JSON response + error-handling helpers for routes |
| `src/lib/utils.ts` | Shared utilities |
| `src/lib/supabase/` | Supabase client helpers (client.ts + server.ts) |
| `src/middleware.ts` | Route protection — redirects unauthed users to `/` (landing) |
| `src/db/index.ts` | `sql` client (raw SQL via `postgres`) — single entry point. Row shapes' source of truth is `src/lib/types.ts` (frozen after Sprint 0) |
| `migrations/` | Hand-authored SQL migrations, applied via `npm run db:migrate` (`scripts/migrate.mjs`) |
| `src/app/error.tsx` · `loading.tsx` · `not-found.tsx` | App-level error boundary / loading / 404 |
| `src/test/` | Test setup + cross-cutting tests (feature tests may colocate) |
| `.github/workflows/ci.yml` | CI: typecheck + lint + test + build on every PR and on push to `main` |

---

`CLAUDE.md` is the shared memory across all terminals.
