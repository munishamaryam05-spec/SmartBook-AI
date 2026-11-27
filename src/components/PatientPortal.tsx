import React, { useEffect, useState } from 'react';
import {
  UserCheck,
  Calendar,
  CreditCard,
  Bell,
  User,
  Loader2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  MessageSquare,
  Clock,
} from 'lucide-react';
import type {
  AvailableSlotOption,
  BookingWithDetails,
  PatientAccount,
  PatientLiveQueueItem,
  PatientPaymentSummary,
  SystemCapabilities,
  Service,
  Provider,
} from '../../shared/types';
import { LANGUAGE_LIST, type SupportedLanguage } from '../../shared/languages';
import { api } from '../lib/api';
import { formatDateReadable, formatTime12, getTomorrowIsoDate } from '../lib/format';
import { BookingCard } from './BookingCard';
import { DirectBooking } from './DirectBooking';

interface PatientPortalProps {
  capabilities?: SystemCapabilities | null;
  services: Service[];
  providers: Provider[];
  onStartBooking: (initialPrompt?: string) => void;
}

export const PatientPortal: React.FC<PatientPortalProps> = ({
  capabilities,
  services,
  providers,
  onStartBooking,
}) => {
  const isSupabaseAuth = capabilities?.authMode === 'supabase';
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem('smartbook_patient_token')
  );
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [emailInput, setEmailInput] = useState(() =>
    capabilities?.authMode === 'supabase' ? '' : 'ananya@example.com'
  );
  const [passwordInput, setPasswordInput] = useState(() =>
    capabilities?.authMode === 'supabase' ? '' : 'patient-demo-123'
  );
  const [fullNameInput, setFullNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [patient, setPatient] = useState<PatientAccount | null>(null);
  const [appointments, setAppointments] = useState<BookingWithDetails[]>([]);
  const [payments, setPayments] = useState<PatientPaymentSummary[]>([]);
  const [liveQueue, setLiveQueue] = useState<PatientLiveQueueItem[]>([]);
  const [notifications, setNotifications] = useState<
    Array<{ id: string; booking_reference: string; status: string; message: string; created_at: string }>
  >([]);
  const [tab, setTab] = useState<'appointments' | 'book' | 'queue' | 'payments' | 'notifications' | 'profile'>('appointments');
  const [apptFilter, setApptFilter] = useState<'all' | 'upcoming' | 'completed' | 'cancelled'>('all');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Reschedule modal/inline state
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingWithDetails | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState(getTomorrowIsoDate());
  const [rescheduleSlots, setRescheduleSlots] = useState<AvailableSlotOption[]>([]);
  const [loadingReschedSlots, setLoadingReschedSlots] = useState(false);

  // Profile form state
  const [profileName, setProfileName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileLang, setProfileLang] = useState<SupportedLanguage>('en');
  const [profileNotifs, setProfileNotifs] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);

  const handleLogout = () => {
    localStorage.removeItem('smartbook_patient_token');
    window.dispatchEvent(new Event('smartbook-auth-changed'));
    setToken(null);
    setPatient(null);
    setAppointments([]);
    setPayments([]);
    setLiveQueue([]);
    setNotifications([]);
  };

  const loadPortalData = async (authToken: string) => {
    setLoading(true);
    try {
      const [meRes, apptRes, payRes, queueRes] = await Promise.all([
        api.getPatientMe(authToken),
        api.getPatientAppointments(authToken),
        api.getPatientPayments(authToken),
        api.getPatientQueue(authToken),
      ]);
      setPatient(meRes.patient);
      setProfileName(meRes.patient.full_name);
      setProfilePhone(meRes.patient.phone);
      setProfileLang((meRes.patient.preferred_language as SupportedLanguage) || 'en');
      setProfileNotifs(meRes.patient.notifications_enabled);
      setAppointments(apptRes.appointments);
      setLiveQueue(queueRes.queue);
      setNotifications([...queueRes.notifications, ...apptRes.notifications]);
      setPayments(payRes.payments);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load Patient Portal';
      if (msg.toLowerCase().includes('token') || msg.toLowerCase().includes('unauthorized')) {
        handleLogout();
      }
      setBanner({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isSupabaseAuth && emailInput === 'ananya@example.com' && passwordInput === 'patient-demo-123') {
      setEmailInput('');
      setPasswordInput('');
    }
  }, [isSupabaseAuth]);

  useEffect(() => {
    if (token) {
      loadPortalData(token);
    }
  }, [token]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res =
        authMode === 'login'
          ? await api.patientLogin(emailInput.trim(), passwordInput)
          : await api.patientRegister({
              full_name: fullNameInput.trim(),
              email: emailInput.trim(),
              phone: phoneInput.trim(),
              password: passwordInput,
            });
      localStorage.setItem('smartbook_patient_token', res.token);
      window.dispatchEvent(new Event('smartbook-auth-changed'));
      setToken(res.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthLoading(false);
    }
  };

  const startReschedule = async (b: BookingWithDetails) => {
    setRescheduleTarget(b);
    setRescheduleDate(b.appointment_date);
    setLoadingReschedSlots(true);
    try {
      const res = await api.getAvailability({
        serviceId: b.service_id,
        date: b.appointment_date,
      });
      setRescheduleSlots(res.slots.length > 0 ? res.slots : res.alternativeSlots);
    } catch {
      setRescheduleSlots([]);
    } finally {
      setLoadingReschedSlots(false);
    }
  };

  const executeReschedule = async (slot: AvailableSlotOption) => {
    if (!token || !rescheduleTarget) return;
    try {
      const res = await api.patientRescheduleAppointment(token, rescheduleTarget.booking_reference, {
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
      });
      setBanner({
        type: 'ok',
        text: `Appointment ${res.booking.booking_reference} rescheduled to ${formatDateReadable(
          res.booking.appointment_date
        )} at ${formatTime12(res.booking.start_time)}.`,
      });
      setRescheduleTarget(null);
      await loadPortalData(token);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Reschedule failed',
      });
    }
  };

  const executeCancel = async (b: BookingWithDetails) => {
    if (!token) return;
    try {
      const res = await api.patientCancelAppointment(token, b.booking_reference);
      setBanner({
        type: 'ok',
        text: `Appointment ${res.booking.booking_reference} cancelled.`,
      });
      await loadPortalData(token);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Cancellation failed',
      });
    }
  };

  if (!token) {
    return (
      <div className="mx-auto max-w-md px-4 py-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0f213d] text-teal-400">
              <UserCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#0f213d]">Patient Portal</h1>
              <p className="text-xs text-slate-500">
                Sign in to view your private appointments, payment receipts, and profile.
              </p>
            </div>
          </div>

          <div className="mt-4 flex gap-2 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setAuthMode('login')}
              className={`flex-1 rounded-lg py-1.5 ${
                authMode === 'login' ? 'bg-white text-[#0f213d] shadow-sm' : 'text-slate-600'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('register')}
              className={`flex-1 rounded-lg py-1.5 ${
                authMode === 'register' ? 'bg-white text-[#0f213d] shadow-sm' : 'text-slate-600'
              }`}
            >
              Create Account
            </button>
          </div>

          {authMode === 'login' && !isSupabaseAuth && (
            <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50/70 p-3 text-xs text-teal-900">
              <strong>Demo Patient Pre-filled:</strong> <code>ananya@example.com</code> /{' '}
              <code>patient-demo-123</code> (linked to sample booking <code>SB-1001</code>)
            </div>
          )}

          {authMode === 'login' && isSupabaseAuth && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <strong>Supabase Auth Mode:</strong> Sign in with your registered patient email and
              password, or switch to <strong>Create Account</strong>.
            </div>
          )}

          {authError && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="mt-4 space-y-3">
            {authMode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullNameInput}
                    onChange={(e) => setFullNameInput(e.target.value)}
                    placeholder="Priya Nair"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Phone</label>
                  <input
                    type="tel"
                    required
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="+91 9876543210"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700">Email</label>
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Password</label>
              <input
                type="password"
                required
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={authLoading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f213d] py-2.5 text-sm font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
            >
              {authLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {authMode === 'login' ? 'Sign In to Patient Portal' : 'Register Patient Account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const filteredAppointments = appointments.filter((b) => {
    if (apptFilter === 'upcoming') return b.status === 'confirmed' && b.appointment_date >= todayIso;
    if (apptFilter === 'completed') return b.status === 'completed';
    if (apptFilter === 'cancelled') return b.status === 'cancelled';
    return true;
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-200">
            <UserCheck className="h-3.5 w-3.5" />
            Private Patient Workspace
          </span>
          <h1 className="mt-2 font-display text-2xl font-bold text-[#0f213d]">
            Welcome, {patient?.full_name || 'Patient'}
          </h1>
          <p className="text-xs text-slate-500">
            Signed in as {patient?.email} • Only your own records are accessible.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onStartBooking('I would like to book an appointment')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Book with AI Receptionist
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            banner.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="font-bold">
            &times;
          </button>
        </div>
      )}

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          ['appointments', `Appointments (${appointments.length})`, <Calendar className="h-3.5 w-3.5" />],
          ['book', 'Book Appointment', <Calendar className="h-3.5 w-3.5" />],
          ['queue', `Live Queue (${liveQueue.length})`, <Clock className="h-3.5 w-3.5" />],
          ['payments', `Payments (${payments.length})`, <CreditCard className="h-3.5 w-3.5" />],
          ['notifications', `Notifications (${notifications.length})`, <Bell className="h-3.5 w-3.5" />],
          ['profile', 'Profile & Settings', <User className="h-3.5 w-3.5" />],
        ].map(([id, label, icon]) => (
          <button
            key={String(id)}
            type="button"
            onClick={() => setTab(id as typeof tab)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              tab === id
                ? 'bg-[#0f213d] text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
            }`}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>

      {loading && !patient ? (
        <div className="flex items-center justify-center py-12 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-teal-600" />
          Loading your Patient Portal...
        </div>
      ) : tab === 'appointments' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(['all', 'upcoming', 'completed', 'cancelled'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setApptFilter(f)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize ${
                  apptFilter === f
                    ? 'bg-teal-700 text-white'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200'
                }`}
              >
                {f}
              </button>
            ))}
          </div>

          {rescheduleTarget && (
            <div className="rounded-2xl border border-teal-200 bg-white p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-[#0f213d]">
                  Reschedule {rescheduleTarget.booking_reference} ({rescheduleTarget.service.service_name})
                </p>
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  className="text-xs font-semibold text-slate-500"
                >
                  Close
                </button>
              </div>
              <input
                type="date"
                value={rescheduleDate}
                onChange={async (e) => {
                  const dt = e.target.value;
                  setRescheduleDate(dt);
                  setLoadingReschedSlots(true);
                  try {
                    const res = await api.getAvailability({
                      serviceId: rescheduleTarget.service_id,
                      date: dt,
                    });
                    setRescheduleSlots(res.slots.length > 0 ? res.slots : res.alternativeSlots);
                  } finally {
                    setLoadingReschedSlots(false);
                  }
                }}
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
              {loadingReschedSlots ? (
                <p className="text-xs text-slate-500">Checking available slots...</p>
              ) : rescheduleSlots.length === 0 ? (
                <p className="text-xs text-amber-700">No slots open on selected date.</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-3">
                  {rescheduleSlots.slice(0, 6).map((sl) => (
                    <button
                      key={sl.slot_id}
                      type="button"
                      onClick={() => executeReschedule(sl)}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-left text-xs hover:border-teal-600"
                    >
                      <strong>{formatTime12(sl.start_time)}</strong> • {sl.slot_date}
                      <br />
                      <span className="text-slate-500">{sl.provider_name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {filteredAppointments.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No appointments found under &ldquo;{apptFilter}&rdquo;.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {filteredAppointments.map((b) => (
                <BookingCard
                  key={b.id}
                  booking={b}
                  onReschedule={startReschedule}
                  onCancel={executeCancel}
                />
              ))}
            </div>
          )}
        </div>
      ) : tab === 'book' ? (
        <DirectBooking
          services={services}
          providers={providers}
          patient={{ full_name: patient?.full_name || profileName, email: patient?.email || emailInput, phone: patient?.phone || profilePhone }}
          onBooked={(newBooking) => { setAppointments((current) => [newBooking, ...current]); setBanner({ type: 'ok', text: `Appointment ${newBooking.booking_reference} confirmed. Sandbox payment successful.` }); }}
        />
      ) : tab === 'payments' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-display text-lg font-bold text-[#0f213d]">Payment History</h2>
          {payments.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              No online sandbox payments recorded for your appointments yet.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Order ID</th>
                    <th className="py-2 pr-3">Booking Ref</th>
                    <th className="py-2 pr-3">Amount</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 pr-3 font-mono">{p.order_id}</td>
                      <td className="py-2.5 pr-3 font-semibold">{p.booking_reference || '—'}</td>
                      <td className="py-2.5 pr-3">INR {p.amount_inr}</td>
                      <td className="py-2.5 pr-3 uppercase">{p.status}</td>
                      <td className="py-2.5">{new Date(p.created_at).toLocaleDateString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : tab === 'queue' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#0f213d]">
                Live OPD Queue &amp; Doctor Availability
              </h2>
              <p className="text-xs text-slate-500">
                Shows only your own appointments. Waiting times are estimates based on clinic consultation pace.
              </p>
            </div>
            <button
              type="button"
              onClick={() => token && loadPortalData(token)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Refresh Queue
            </button>
          </div>

          {liveQueue.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              No active confirmed appointments in the OPD queue.
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {liveQueue.map((q) => (
                <div
                  key={q.booking_reference}
                  className={`rounded-xl border p-4 space-y-2.5 ${
                    q.turn_approaching
                      ? 'border-teal-300 bg-teal-50/60'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-500">{q.booking_reference}</p>
                      <h3 className="text-sm font-bold text-[#0f213d]">{q.provider_name}</h3>
                      <p className="text-xs text-slate-600">
                        {q.service_name} &middot; {formatDateReadable(q.appointment_date)} at{' '}
                        {formatTime12(q.start_time)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                        q.checked_in
                          ? 'bg-[#0f213d] text-white'
                          : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {q.checked_in ? `Token ${q.queue_token}` : 'Not Checked In'}
                    </span>
                  </div>

                  {q.turn_approaching && (
                    <div className="rounded-lg bg-teal-100 px-3 py-1.5 text-xs font-semibold text-teal-900">
                      {q.queue_status === 'in_consultation'
                        ? 'Your consultation is active now. Please proceed to the doctor room.'
                        : 'Your turn is approaching! Please stay near the OPD waiting area.'}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                      <p className="text-[11px] text-slate-500">Checked-In Ahead</p>
                      <p className="font-bold text-[#0f213d]">{q.patients_ahead} patient(s)</p>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                      <p className="text-[11px] text-slate-500">Estimated Wait (Estimate)</p>
                      <p className="font-bold text-[#0f213d]">~{q.estimated_wait_minutes} min</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1">
                    <span>
                      Doctor Status: <strong className="text-slate-700">{q.doctor_status}</strong>
                    </span>
                    <span>Updated: {new Date(q.last_updated_at).toLocaleTimeString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'notifications' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-2.5">
          <h2 className="font-display text-lg font-bold text-[#0f213d]">Appointment Notifications</h2>
          {notifications.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">No notifications yet.</p>
          ) : (
            notifications.map((n) => (
              <div key={n.id} className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <span className="font-bold text-[#0f213d]">{n.booking_reference}</span> — {n.message}
              </div>
            ))
          )}
        </div>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!token) return;
            setSavingProfile(true);
            try {
              const res = await api.updatePatientMe(token, {
                full_name: profileName,
                phone: profilePhone,
                preferred_language: profileLang,
                notifications_enabled: profileNotifs,
              });
              setPatient(res.patient);
              setBanner({ type: 'ok', text: 'Patient profile and preferences updated.' });
            } catch (err) {
              setBanner({
                type: 'err',
                text: err instanceof Error ? err.message : 'Unable to save profile',
              });
            } finally {
              setSavingProfile(false);
            }
          }}
          className="max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
        >
          <h2 className="font-display text-lg font-bold text-[#0f213d]">Profile &amp; Preferences</h2>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Full Name</label>
            <input
              type="text"
              required
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Phone</label>
            <input
              type="tel"
              required
              value={profilePhone}
              onChange={(e) => setProfilePhone(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Preferred Language</label>
            <select
              value={profileLang}
              onChange={(e) => setProfileLang(e.target.value as SupportedLanguage)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            >
              {LANGUAGE_LIST.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName} ({l.name})
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={profileNotifs}
              onChange={(e) => setProfileNotifs(e.target.checked)}
            />
            Receive appointment confirmation &amp; reminder notifications
          </label>
          <button
            type="submit"
            disabled={savingProfile}
            className="rounded-xl bg-[#0f213d] px-4 py-2 text-xs font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
          >
            {savingProfile ? 'Saving...' : 'Save Profile'}
          </button>
        </form>
      )}
    </div>
  );
};
