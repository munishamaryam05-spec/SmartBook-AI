# SmartBook AI — Appointment Booking Agent

An AI-powered virtual appointment receptionist built for **Hackathon PS1 (Foxwel.ai | Build 4 Karnataka)**.

## Features

- **Landing Page (Home)**: Product overview, live service catalog, quick-start prompts, and navigation.
- **AI Chat Assistant**: Multi-turn natural-language receptionist that understands clinic services, doctor/provider requests, dates, and time preferences, asks only for missing details, checks live availability, enforces explicit confirmation, and creates real bookings.
- **Medical Safety & Privacy**: Refuses medical diagnosis/prescription requests and immediately directs emergency cases (e.g. chest pain, breathing difficulty) to emergency services (`108` / `112`) instead of booking routine slots. Collects only minimal contact details (`name`, `email`, `phone`).
- **Voice Assistant (Web Speech API)**:
  - Microphone button in the AI Receptionist composer using browser `SpeechRecognition` / `webkitSpeechRecognition` (`en-IN`, `kn-IN`, `ml-IN`, `hi-IN`, `ta-IN`).
  - Transcribed speech is placed into the chat input box so users can review and edit before sending (never auto-submitted; recognition errors never trigger bookings).
  - Text-to-speech (`speechSynthesis`) speaks assistant replies aloud with **Voice/Mute** and **Stop Speaking** controls, plus clear **Listening**, **Processing**, and **Speaking** state indicators.
  - Graceful fallback to typed text chat when `SpeechRecognition` or a language voice is unavailable in the user's browser.
- **Multilingual Conversational Support**:
  - Language selector supporting **English**, **Kannada (`ಕನ್ನಡ`)**, **Malayalam (`മലയാളം`)**, **Hindi (`हिन्दी`)**, and **Tamil (`தமிழ்`)**.
  - Users can switch languages mid-conversation without losing their active booking context (`service`, `date`, `selected slot`, `customer info`, or `booking reference`).
  - Language-independent booking core: all languages resolve to the same canonical service IDs, provider IDs, slots, and backend validation rules.
- **Availability Engine**: Considers appointment duration, excludes booked/blocked slots, prevents overlapping provider bookings, suggests alternative slots, and rechecks availability immediately prior to confirmation.
- **Booking Management**: Retrieve appointments by booking reference (`SB-XXXXXX`) or email/phone, reschedule, and cancel with slot release.
- **Admin Dashboard**: Protected view with daily & overall KPIs (total, today's schedule, confirmed, upcoming, cancelled), search & status filters, appointment status controls (`Complete` / `Cancel`), availability slot creation & blocking, and **Services & Doctors** management (add/activate/deactivate).
- **Modular AI & Storage**: Supports **Live AI** (Gemini or OpenAI-compatible function calling) and **Supabase PostgreSQL**, plus a **Deterministic Demo Mode** when credentials are omitted.

## Supported Capabilities & Honest Limitations

- **Voice Recognition & TTS (`Web Speech API`)**:
  - Uses zero-cost browser-native `SpeechRecognition` / `webkitSpeechRecognition` and `speechSynthesis` (no paid speech API keys required).
  - Browser support varies by vendor and OS: Chromium-based browsers (Chrome/Edge) generally support `webkitSpeechRecognition` (which relies on the browser vendor's cloud speech service and requires microphone permission), while browsers without `SpeechRecognition` (such as headless environments or unsupported browsers) automatically fall back to text input with a clear notice.
  - Spoken TTS output for Kannada, Malayalam, Hindi, and Tamil depends on whether matching language voices (`kn-IN`, `ml-IN`, `hi-IN`, `ta-IN`) are installed in the user's OS/browser; if unavailable, SmartBook AI displays a fallback notice and continues in text mode.
- **Multilingual Understanding**:
  - **Demo Mode (`Deterministic Demo AI`)** natively handles typed/voiced appointment booking, availability checks, service listing, lookup, rescheduling, cancellation, Unicode numerals, and confirmation phrases in English, Kannada, Malayalam, Hindi, and Tamil.
  - Arbitrary open-ended regional phrasing outside standard booking/scheduling vocabulary requires enabling **Live AI** (`GEMINI_API_KEY` or `OPENAI_API_KEY` in `.env`).

## Technical Overview

- **Frontend (`src/`)**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, browser Web Speech API helpers (`src/lib/speech.ts`), API client (`src/lib/api.ts`).
- **Shared Contracts (`shared/`)**: Canonical entity types (`shared/types.ts`) and language configuration (`shared/languages.ts`).
- **Backend (`server/`)**:
  - Express API (`server/app.ts`, `server/index.ts`) keeping all API keys and privileged DB access strictly server-side.
  - Repository layer (`DemoBookingRepository` in `server/repositories/demoRepository.ts`, `SupabaseBookingRepository` in `server/repositories/supabaseRepository.ts`).
  - AI orchestration (`server/ai/orchestrator.ts`, `server/ai/multilingual.ts`, `server/ai/deterministicAgent.ts`, `server/ai/liveProviders.ts`, `server/ai/tools.ts`).
  - Admin authentication (`server/auth/adminAuth.ts`) supporting Supabase Auth JWTs and HMAC-signed demo sessions.
- **Database (`supabase/migrations/`)**: PostgreSQL schema (`001_initial_schema.sql`) with `btree_gist` exclusion constraints preventing overlapping confirmed bookings for the same provider, transactional PL/pgSQL RPCs (`book_appointment`, `reschedule_appointment`, `cancel_appointment`), and sample seed data (`002_seed_data.sql`).

## Local Development

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment (optional for Demo Mode)**
   ```bash
   cp .env.example .env
   ```
   - Leave `SUPABASE_URL`, `GEMINI_API_KEY`, and `OPENAI_API_KEY` empty to run in **Demo Mode** (clearly indicated in the UI header).
   - Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to connect to Supabase PostgreSQL.
   - Add `GEMINI_API_KEY` or `OPENAI_API_KEY` to enable **Live AI** tool calling. Secrets stay strictly on the Node backend and are never exposed to Vite frontend code.

3. **Apply Supabase SQL Migrations (when using Real User Mode)**
   Run the SQL files in exact order inside the Supabase SQL Editor:
   - [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql)
   - [`supabase/migrations/002_seed_data.sql`](supabase/migrations/002_seed_data.sql)
   - [`supabase/migrations/003_plug_and_play_extensions.sql`](supabase/migrations/003_plug_and_play_extensions.sql)
   - [`supabase/migrations/004_three_workspace_architecture.sql`](supabase/migrations/004_three_workspace_architecture.sql)
   - [`supabase/migrations/005_real_user_mode_persistence.sql`](supabase/migrations/005_real_user_mode_persistence.sql)
   - [`supabase/migrations/006_opd_queue_tracker.sql`](supabase/migrations/006_opd_queue_tracker.sql)
   - Note: Also ensure PostgreSQL `GRANT` privileges on `public` schema tables/sequences/functions are granted to `service_role` (and `SELECT` on public catalog tables `services`, `providers`, `availability_slots`, `clinic_settings` to `anon`, `authenticated`), and configure custom SMTP in Supabase Auth for production patient sign-ups.

4. **Run the application**
   ```bash
   npm run dev
   ```
   *(On Windows PowerShell with script execution restricted, use `npm.cmd run dev`.)*
   - Frontend: `http://localhost:5173`
   - Backend API: `http://localhost:3001`

5. **Run tests, typecheck & production build**
   ```bash
   npm test
   npm run typecheck
   npm run build
   ```

## Hackathon Demo Script

1. **Home Page (`http://localhost:5173`)**: Show SmartBook AI branding, live **Demo AI Mode / Local Demo DB** status badges, and click **Start Booking**.
2. **English Conversational Booking & Voice Input**:
   - Click the **Microphone** button (in Chrome/Edge with mic permission) and say *"Dental checkup tomorrow evening"*, review the transcript in the input box, and click **Send** (or click the quick prompt).
   - Assistant asks which dental service; reply *"Dental Checkup"*, select an available slot card (e.g. `5:30 PM` or `6:30 PM`), provide name/email/phone, and click **Confirm & Execute** to receive a unique `SB-...` reference.
3. **Multilingual & Mid-Conversation Language Switch**:
   - Switch the language dropdown to **Kannada (`ಕನ್ನಡ`)**, **Malayalam (`മലയാളം`)**, **Hindi (`हिन्दी`)**, or **Tamil (`தமிழ்`)**.
   - Click a localized quick prompt (e.g. `"मुझे कल शाम डेंटल चेकअप चाहिए"` or `"ನಾಳೆ ಸಂಜೆ ಹಲ್ಲಿನ ತಪಾಸಣೆ ಬೇಕು"`), select a slot, switch language mid-flow if desired (preserving context), and confirm to receive a canonical `SB-...` booking.
4. **Booking Management (`My Bookings`)**:
   - Look up `SB-1001` or the newly created booking, **Reschedule** to a different slot, then **Cancel Appointment**, and show the slot returning to **Live Availability**.
5. **Admin Dashboard (`Admin`)**:
   - Sign in with demo credentials (`admin@smartbook.ai` / `smartbook-admin`).
   - Show live KPI counts, search/filter appointments, add an availability slot, demonstrate HTTP 409 overlap validation on an existing time, and block/unblock a slot.
