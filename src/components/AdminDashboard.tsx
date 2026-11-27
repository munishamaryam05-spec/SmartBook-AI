import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Calendar,
  CheckCircle2,
  XCircle,
  Clock,
  Lock,
  Unlock,
  Plus,
  LogOut,
  Loader2,
  AlertCircle,
  Users,
  Search,
  Stethoscope,
  CalendarClock,
  PhoneCall,
  CheckCheck,
  Settings,
  Copy,
  ExternalLink,
} from 'lucide-react';
import type {
  AdapterConnectionTestResult,
  AdapterId,
  AdminDoctorQueueSummary,
  AdminStats,
  AuditLogEntry,
  AvailabilitySlot,
  AvailableSlotOption,
  BookingWithDetails,
  ClinicIntegrationAdapterInfo,
  ClinicSettings,
  OpdQueueStatus,
  Provider,
  Service,
  SlotStatus,
  SystemCapabilities,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  formatDateReadable,
  formatTime12,
  getTodayIsoDate,
  getTomorrowIsoDate,
} from '../lib/format';

function isSlotInPast(slotDate: string, startTime: string): boolean {
  const today = getTodayIsoDate();
  if (slotDate < today) return true;
  if (slotDate > today) return false;
  const now = new Date();
  const [h, m] = startTime.slice(0, 5).split(':').map(Number);
  return h * 60 + m <= now.getHours() * 60 + now.getMinutes();
}

interface AdminDashboardProps {
  capabilities: SystemCapabilities | null;
  onCatalogChange?: () => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  capabilities,
  onCatalogChange,
}) => {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('smartbook_admin_token'));
  const [adminEmail, setAdminEmail] = useState<string>(() => localStorage.getItem('smartbook_admin_email') || '');

  // Login form
  const [emailInput, setEmailInput] = useState('admin@smartbook.ai');
  const [passwordInput, setPasswordInput] = useState('smartbook-admin');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Dashboard data
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [bookings, setBookings] = useState<BookingWithDetails[]>([]);
  const [slots, setSlots] = useState<Array<AvailabilitySlot & { provider_name: string; service_name: string }>>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [scheduleDateFilter, setScheduleDateFilter] = useState<string>('');
  const [scheduleProviderFilter, setScheduleProviderFilter] = useState<string>('all');
  const [slotDateFilter, setSlotDateFilter] = useState<string>('');
  const [slotProviderFilter, setSlotProviderFilter] = useState<string>('all');
  const [slotStatusFilter, setSlotStatusFilter] = useState<string>('all');
  const [adminTab, setAdminTab] = useState<'operations' | 'queue' | 'catalog' | 'audit' | 'setup'>('operations');
  const [doctorQueues, setDoctorQueues] = useState<AdminDoctorQueueSummary[]>([]);
  const [queueDate, setQueueDate] = useState<string>(getTomorrowIsoDate());
  const [queueProviderFilter, setQueueProviderFilter] = useState<string>('all');
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [clinicSettings, setClinicSettings] = useState<ClinicSettings | null>(null);
  const [adaptersList, setAdaptersList] = useState<ClinicIntegrationAdapterInfo[]>([]);
  const [secretsStatus, setSecretsStatus] = useState<Record<string, boolean>>({});
  const [savingSettings, setSavingSettings] = useState(false);
  const [testingAdapter, setTestingAdapter] = useState(false);
  const [adapterTestResult, setAdapterTestResult] = useState<AdapterConnectionTestResult | null>(null);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newFaqQuestion, setNewFaqQuestion] = useState('');
  const [newFaqAnswer, setNewFaqAnswer] = useState('');
  const [embedTab, setEmbedTab] = useState<'html' | 'react' | 'wordpress'>('html');
  const [copiedEmbed, setCopiedEmbed] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Manual Walk-In / Telephone Booking state
  const [showWalkInForm, setShowWalkInForm] = useState(false);
  const [walkInProviderId, setWalkInProviderId] = useState('');
  const [walkInDate, setWalkInDate] = useState(getTomorrowIsoDate());
  const [walkInSlots, setWalkInSlots] = useState<AvailableSlotOption[]>([]);
  const [walkInLoadingSlots, setWalkInLoadingSlots] = useState(false);
  const [walkInSelectedSlotId, setWalkInSelectedSlotId] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [walkInEmail, setWalkInEmail] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [walkInSubmitting, setWalkInSubmitting] = useState(false);

  // Add slot form
  const [newProviderId, setNewProviderId] = useState('');
  const [newSlotDate, setNewSlotDate] = useState(getTomorrowIsoDate());
  const [newStartTime, setNewStartTime] = useState('10:00');
  const [newEndTime, setNewEndTime] = useState('10:30');
  const [addingSlot, setAddingSlot] = useState(false);

  // Add service & provider forms
  const [newServiceName, setNewServiceName] = useState('');
  const [newServiceDesc, setNewServiceDesc] = useState('');
  const [newServiceDuration, setNewServiceDuration] = useState('30');
  const [newDoctorName, setNewDoctorName] = useState('');
  const [newDoctorServiceId, setNewDoctorServiceId] = useState('');

  const suggestNextFreeWindow = (
    providerId: string,
    dateStr: string,
    allSlots: Array<AvailabilitySlot & { provider_name: string; service_name: string }>,
    allProviders: Provider[],
    allServices: Service[]
  ): { start: string; end: string } | null => {
    const provider = allProviders.find((p) => p.id === providerId);
    const service = provider ? allServices.find((s) => s.id === provider.service_id) : undefined;
    const duration = service?.duration_minutes || 30;
    const existing = allSlots
      .filter((s) => s.provider_id === providerId && s.slot_date === dateStr)
      .map((s) => {
        const [sh, sm] = s.start_time.slice(0, 5).split(':').map(Number);
        const [eh, em] = s.end_time.slice(0, 5).split(':').map(Number);
        return { start: sh * 60 + sm, end: eh * 60 + em };
      });

    for (let startMin = 9 * 60; startMin + duration <= 20 * 60; startMin += 30) {
      const endMin = startMin + duration;
      const overlaps = existing.some((ex) => ex.start < endMin && startMin < ex.end);
      if (!overlaps) {
        const sh = String(Math.floor(startMin / 60)).padStart(2, '0');
        const sm = String(startMin % 60).padStart(2, '0');
        const eh = String(Math.floor(endMin / 60)).padStart(2, '0');
        const em = String(endMin % 60).padStart(2, '0');
        return { start: `${sh}:${sm}`, end: `${eh}:${em}` };
      }
    }
    return null;
  };

  const loadDashboard = async (authToken: string, preserveBanner = false) => {
    setLoading(true);
    if (!preserveBanner) {
      setBanner(null);
    }
    try {
      const [data, auditRes, settingsRes] = await Promise.all([
        api.getAdminDashboard(authToken),
        api.getAdminAuditLogs(authToken, 60).catch(() => ({ logs: [] })),
        api.getAdminClinicSettings(authToken).catch(() => null),
      ]);
      setStats(data.stats);
      setBookings(data.bookings);
      setSlots(data.slots);
      setProviders(data.providers);
      setServices(data.services);
      setAuditLogs(auditRes.logs);
      if (settingsRes) {
        setClinicSettings(settingsRes.settings);
        setAdaptersList(settingsRes.adapters);
        setSecretsStatus(settingsRes.secretsStatus);
      }
      const targetProviderId = newProviderId || data.providers[0]?.id || '';
      if (!newProviderId && targetProviderId) {
        setNewProviderId(targetProviderId);
      }
      if (targetProviderId) {
        const nextWin = suggestNextFreeWindow(
          targetProviderId,
          newSlotDate,
          data.slots,
          data.providers,
          data.services
        );
        if (nextWin) {
          setNewStartTime(nextWin.start);
          setNewEndTime(nextWin.end);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load admin dashboard';
      if (msg.toLowerCase().includes('unauthorized') || msg.toLowerCase().includes('token')) {
        handleLogout();
      }
      setBanner({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      loadDashboard(token);
    }
  }, [token]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await api.adminLogin(emailInput.trim(), passwordInput);
      localStorage.setItem('smartbook_admin_token', res.token);
      localStorage.setItem('smartbook_admin_email', res.email);
      setToken(res.token);
      setAdminEmail(res.email);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid credentials');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('smartbook_admin_token');
    localStorage.removeItem('smartbook_admin_email');
    setToken(null);
    setAdminEmail('');
    setStats(null);
  };

  const handleToggleBlock = async (slot: AvailabilitySlot) => {
    if (!token || slot.status === 'booked') return;
    const nextStatus: SlotStatus = slot.status === 'blocked' ? 'available' : 'blocked';
    try {
      await api.updateSlotStatus(token, slot.id, nextStatus);
      setBanner({
        type: 'ok',
        text: `Slot on ${formatDateReadable(slot.slot_date)} at ${formatTime12(slot.start_time)} marked ${nextStatus}.`,
      });
      await loadDashboard(token, true);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update slot',
      });
    }
  };

  const handleCreateSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !newProviderId) return;
    setAddingSlot(true);
    setBanner(null);
    try {
      await api.createSlot(token, {
        provider_id: newProviderId,
        slot_date: newSlotDate,
        start_time: newStartTime,
        end_time: newEndTime,
      });
      setBanner({
        type: 'ok',
        text: `Added open slot on ${formatDateReadable(newSlotDate)} (${formatTime12(newStartTime)} – ${formatTime12(newEndTime)}).`,
      });
      await loadDashboard(token, true);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not create slot',
      });
    } finally {
      setAddingSlot(false);
    }
  };

  const handleBookingStatusAction = async (
    bookingReference: string,
    status: 'completed' | 'cancelled'
  ) => {
    if (!token) return;
    try {
      await api.adminUpdateBookingStatus(token, bookingReference, status);
      setBanner({
        type: 'ok',
        text: `Booking ${bookingReference} marked as ${status}.`,
      });
      await loadDashboard(token, true);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update booking status',
      });
    }
  };

  const handleCreateService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !newServiceName.trim()) return;
    try {
      const res = await api.createService(token, {
        service_name: newServiceName.trim(),
        description: newServiceDesc.trim(),
        duration_minutes: Number(newServiceDuration || 30),
      });
      setNewServiceName('');
      setNewServiceDesc('');
      setBanner({ type: 'ok', text: `Service "${res.service.service_name}" created.` });
      await loadDashboard(token, true);
      onCatalogChange?.();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not add service',
      });
    }
  };

  const handleToggleService = async (svc: Service) => {
    if (!token) return;
    try {
      await api.toggleServiceActive(token, svc.id, !svc.is_active);
      setBanner({
        type: 'ok',
        text: `Service "${svc.service_name}" is now ${!svc.is_active ? 'active' : 'inactive'}.`,
      });
      await loadDashboard(token, true);
      onCatalogChange?.();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update service',
      });
    }
  };

  const handleCreateProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSvcId = newDoctorServiceId || services[0]?.id;
    if (!token || !newDoctorName.trim() || !targetSvcId) return;
    try {
      const res = await api.createProvider(token, {
        provider_name: newDoctorName.trim(),
        service_id: targetSvcId,
      });
      setNewDoctorName('');
      setBanner({ type: 'ok', text: `Provider "${res.provider.provider_name}" added.` });
      await loadDashboard(token, true);
      onCatalogChange?.();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not add provider',
      });
    }
  };

  const handleToggleProvider = async (prov: Provider) => {
    if (!token) return;
    try {
      await api.toggleProviderActive(token, prov.id, !prov.is_active);
      setBanner({
        type: 'ok',
        text: `${prov.provider_name} marked ${!prov.is_active ? 'active' : 'inactive'}.`,
      });
      await loadDashboard(token, true);
      onCatalogChange?.();
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update provider',
      });
    }
  };

  const loadWalkInAvailability = async (
    providerId: string,
    dateStr: string,
    preferredSlotId?: string
  ) => {
    const prov = providers.find((p) => p.id === providerId && p.is_active);
    const svc = prov ? services.find((s) => s.id === prov.service_id && s.is_active) : undefined;
    if (!prov || !svc || !dateStr) {
      setWalkInSlots([]);
      setWalkInSelectedSlotId('');
      return;
    }
    setWalkInLoadingSlots(true);
    try {
      const res = await api.getAvailability({
        serviceId: svc.id,
        providerId: prov.id,
        date: dateStr,
      });
      setWalkInSlots(res.slots);
      const matchedPreferred = preferredSlotId
        ? res.slots.find((s) => s.slot_id === preferredSlotId)?.slot_id
        : undefined;
      setWalkInSelectedSlotId(matchedPreferred || res.slots[0]?.slot_id || '');
    } catch (err) {
      setWalkInSlots([]);
      setWalkInSelectedSlotId('');
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not check availability for walk-in booking',
      });
    } finally {
      setWalkInLoadingSlots(false);
    }
  };

  const openWalkInBooking = (preferredProviderId?: string, preferredDate?: string, preferredSlotId?: string) => {
    const activeProviders = providers.filter((p) => {
      const svc = services.find((s) => s.id === p.service_id);
      return p.is_active && svc?.is_active;
    });
    const currentStillActive = activeProviders.some((p) => p.id === walkInProviderId);
    const targetProvider =
      preferredProviderId || (currentStillActive ? walkInProviderId : '') || activeProviders[0]?.id || '';
    const targetDate = preferredDate || walkInDate || getTomorrowIsoDate();
    setAdminTab('operations');
    setShowWalkInForm(true);
    setWalkInProviderId(targetProvider);
    setWalkInDate(targetDate);
    setBanner(null);
    if (targetProvider) {
      loadWalkInAvailability(targetProvider, targetDate, preferredSlotId);
    }
  };

  const handleWalkInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const chosenSlot = walkInSlots.find((s) => s.slot_id === walkInSelectedSlotId);
    if (!chosenSlot) {
      setBanner({ type: 'err', text: 'Please select an available time slot first.' });
      return;
    }
    setWalkInSubmitting(true);
    setBanner(null);
    try {
      const res = await api.createBooking({
        service_id: chosenSlot.service_id,
        provider_id: chosenSlot.provider_id,
        slot_id: chosenSlot.slot_id,
        appointment_date: chosenSlot.slot_date,
        start_time: chosenSlot.start_time,
        full_name: walkInName.trim(),
        email: walkInEmail.trim(),
        phone: walkInPhone.trim(),
        is_walk_in: true,
      });
      setBanner({
        type: 'ok',
        text: `Walk-in / phone appointment confirmed! Reference: ${res.booking.booking_reference} (${res.booking.customer.full_name} with ${res.booking.provider.provider_name} on ${formatDateReadable(res.booking.appointment_date)} at ${formatTime12(res.booking.start_time)}).`,
      });
      setWalkInName('');
      setWalkInEmail('');
      setWalkInPhone('');
      setShowWalkInForm(false);
      await loadDashboard(token, true);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to create appointment',
      });
    } finally {
      setWalkInSubmitting(false);
    }
  };

  if (!token) {
    return (
      <div className="mx-auto max-w-md px-4 py-14">
        <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0f213d] text-teal-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#0f213d]">Admin Sign In</h1>
              <p className="text-xs text-slate-500">
                {capabilities?.authMode === 'supabase'
                  ? 'Authenticated via Supabase Auth'
                  : 'Demo Auth Mode (server-signed session)'}
              </p>
            </div>
          </div>

          {capabilities?.authMode !== 'supabase' && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <strong>Demo credentials pre-filled:</strong> <code>admin@smartbook.ai</code> /{' '}
              <code>smartbook-admin</code>
            </div>
          )}

          {authError && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700">Admin Email</label>
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Password</label>
              <input
                type="password"
                required
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-teal-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={authLoading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f213d] py-2.5 text-sm font-semibold text-white transition hover:bg-[#163057] disabled:opacity-50"
            >
              {authLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              Sign In to Admin Dashboard
            </button>
          </form>
        </div>
      </div>
    );
  }

  const todayIso = getTodayIsoDate();
  const tomorrowIso = getTomorrowIsoDate();

  const filteredBookings = bookings
    .filter((b) => {
      const matchesStatus = statusFilter === 'all' || b.status === statusFilter;
      const matchesDate = !scheduleDateFilter || b.appointment_date === scheduleDateFilter;
      const matchesProvider =
        scheduleProviderFilter === 'all' || b.provider_id === scheduleProviderFilter;
      const q = searchQuery.trim().toLowerCase();
      const qDigits = q.replace(/\D/g, '');
      const phoneDigits = b.customer.phone.replace(/\D/g, '');
      const matchesSearch =
        !q ||
        b.booking_reference.toLowerCase().includes(q) ||
        b.customer.full_name.toLowerCase().includes(q) ||
        b.customer.email.toLowerCase().includes(q) ||
        b.customer.phone.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && phoneDigits.includes(qDigits)) ||
        b.provider.provider_name.toLowerCase().includes(q) ||
        b.service.service_name.toLowerCase().includes(q);
      return matchesStatus && matchesDate && matchesProvider && matchesSearch;
    })
    .sort((a, b) => {
      // Chronological ordering for daily / doctor-wise schedule view
      if (scheduleDateFilter || scheduleProviderFilter !== 'all') {
        return a.appointment_date === b.appointment_date
          ? a.start_time.localeCompare(b.start_time)
          : a.appointment_date.localeCompare(b.appointment_date);
      }
      return a.appointment_date === b.appointment_date
        ? a.start_time.localeCompare(b.start_time)
        : b.appointment_date.localeCompare(a.appointment_date);
    });

  type EffectiveSlotStatus = 'available' | 'booked' | 'blocked' | 'unavailable';

  const slotsWithEffectiveStatus = slots.map((s) => {
    const prov = providers.find((p) => p.id === s.provider_id);
    const svc = prov ? services.find((sv) => sv.id === prov.service_id) : undefined;
    let effectiveStatus: EffectiveSlotStatus = s.status;
    if (s.status === 'available') {
      if (!prov?.is_active || !svc?.is_active || isSlotInPast(s.slot_date, s.start_time)) {
        effectiveStatus = 'unavailable';
      }
    }
    return { ...s, effectiveStatus };
  });

  const filteredSlots = slotsWithEffectiveStatus.filter((s) => {
    const matchesDate = !slotDateFilter || s.slot_date === slotDateFilter;
    const matchesProvider = slotProviderFilter === 'all' || s.provider_id === slotProviderFilter;
    const matchesStatus = slotStatusFilter === 'all' || s.effectiveStatus === slotStatusFilter;
    return matchesDate && matchesProvider && matchesStatus;
  });

  const doctorSnapshots = providers.map((prov) => {
    const svc = services.find((s) => s.id === prov.service_id);
    const isDoctorAvailable = prov.is_active && Boolean(svc?.is_active);
    const nextSlot = isDoctorAvailable
      ? slotsWithEffectiveStatus.find(
          (s) => s.provider_id === prov.id && s.effectiveStatus === 'available'
        )
      : undefined;
    const todayBookedCount = bookings.filter(
      (b) => b.provider_id === prov.id && b.appointment_date === todayIso && b.status !== 'cancelled'
    ).length;
    return {
      provider: prov,
      service: svc,
      isDoctorAvailable,
      nextSlot,
      todayBookedCount,
    };
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0f213d]">Admin Dashboard</h1>
          <p className="text-sm text-slate-500">
            Signed in as <span className="font-medium text-slate-700">{adminEmail}</span> •{' '}
            {services.length} active services, {providers.length} providers
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              showWalkInForm ? setShowWalkInForm(false) : openWalkInBooking()
            }
            className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800"
          >
            <PhoneCall className="h-3.5 w-3.5" />
            {showWalkInForm ? 'Close Walk-In Form' : 'New Walk-In / Phone Booking'}
          </button>
          <button
            onClick={() => token && loadDashboard(token)}
            className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Refresh
          </button>
          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-2xl border p-3.5 text-sm ${
            banner.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="rounded px-1.5 py-0.5 text-xs font-semibold opacity-70 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[
            { label: "Today's Appointments", value: stats.today, sub: `Total: ${stats.total}`, icon: <CalendarClock className="h-5 w-5 text-indigo-600" /> },
            { label: 'Confirmed', value: stats.confirmed, sub: `Upcoming: ${stats.upcoming}`, icon: <CheckCircle2 className="h-5 w-5 text-emerald-600" /> },
            { label: 'Completed', value: stats.completed, icon: <CheckCheck className="h-5 w-5 text-teal-600" /> },
            { label: 'Cancelled', value: stats.cancelled, icon: <XCircle className="h-5 w-5 text-rose-600" /> },
            { label: 'Total Bookings', value: stats.total, icon: <Users className="h-5 w-5 text-[#0f213d]" /> },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {kpi.label}
                </p>
                <p className="mt-1 font-display text-3xl font-bold text-[#0f213d]">{kpi.value}</p>
                {kpi.sub && <p className="mt-0.5 text-[11px] text-slate-500">{kpi.sub}</p>}
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100">
                {kpi.icon}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Admin View Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setAdminTab('operations')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            adminTab === 'operations'
              ? 'bg-[#0f213d] text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
          }`}
        >
          <Calendar className="h-3.5 w-3.5" />
          Appointments &amp; Slots
        </button>
        <button
          type="button"
          onClick={() => setAdminTab('catalog')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            adminTab === 'catalog'
              ? 'bg-[#0f213d] text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
          }`}
        >
          <Stethoscope className="h-3.5 w-3.5" />
          Services &amp; Doctors ({services.length} / {providers.length})
        </button>
        <button
          type="button"
          onClick={() => {
            setAdminTab('queue');
            if (token) {
              setLoadingQueue(true);
              api
                .getAdminQueue(token, queueDate, queueProviderFilter === 'all' ? undefined : queueProviderFilter)
                .then((r) => setDoctorQueues(r.queues))
                .catch((err) => setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load OPD queue' }))
                .finally(() => setLoadingQueue(false));
            }
          }}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            adminTab === 'queue'
              ? 'bg-[#0f213d] text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          OPD Queue
        </button>
        <button
          type="button"
          onClick={() => {
            setAdminTab('audit');
            if (token) {
              api.getAdminAuditLogs(token, 60).then((r) => setAuditLogs(r.logs)).catch(() => undefined);
            }
          }}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            adminTab === 'audit'
              ? 'bg-[#0f213d] text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          Audit Trail ({auditLogs.length})
        </button>
        <button
          type="button"
          onClick={() => setAdminTab('setup')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
            adminTab === 'setup'
              ? 'bg-[#0f213d] text-white'
              : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
          }`}
        >
          <Settings className="h-3.5 w-3.5" />
          Setup &amp; Widget
        </button>
      </div>

      {loading && !stats ? (
        <div className="flex items-center justify-center py-16 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-teal-600" />
          Loading admin operations...
        </div>
      ) : adminTab === 'catalog' ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Clinic Services Management */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="font-display text-lg font-bold text-[#0f213d]">Clinic Services</h2>
              <p className="text-xs text-slate-500">Add new services or toggle availability.</p>
            </div>

            <form onSubmit={handleCreateService} className="space-y-2.5 rounded-xl bg-slate-50 p-3.5">
              <p className="text-xs font-semibold text-[#0f213d]">Add Clinic Service</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  required
                  value={newServiceName}
                  onChange={(e) => setNewServiceName(e.target.value)}
                  placeholder="Service name"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                />
                <input
                  type="number"
                  min={10}
                  max={240}
                  required
                  value={newServiceDuration}
                  onChange={(e) => setNewServiceDuration(e.target.value)}
                  placeholder="Mins"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <input
                type="text"
                value={newServiceDesc}
                onChange={(e) => setNewServiceDesc(e.target.value)}
                placeholder="Short patient-friendly description"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-700 py-2 text-xs font-semibold text-white hover:bg-teal-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Service
              </button>
            </form>

            <div className="space-y-2">
              {services.map((svc) => (
                <div
                  key={svc.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <div className="font-semibold text-[#0f213d]">
                      {svc.service_name} ({svc.duration_minutes} mins)
                    </div>
                    <div className="text-[11px] text-slate-500">{svc.description}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleService(svc)}
                    className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                      svc.is_active
                        ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100'
                        : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200 hover:bg-slate-200'
                    }`}
                  >
                    {svc.is_active ? 'Active' : 'Inactive'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Doctors & Providers Management */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="font-display text-lg font-bold text-[#0f213d]">
                Doctors &amp; Providers
              </h2>
              <p className="text-xs text-slate-500">Assign providers to clinic services.</p>
            </div>

            <form onSubmit={handleCreateProvider} className="space-y-2.5 rounded-xl bg-slate-50 p-3.5">
              <p className="text-xs font-semibold text-[#0f213d]">Add Doctor / Provider</p>
              <input
                type="text"
                required
                value={newDoctorName}
                onChange={(e) => setNewDoctorName(e.target.value)}
                placeholder="e.g. Dr. Priya Sharma"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
              <select
                value={newDoctorServiceId || services[0]?.id || ''}
                onChange={(e) => setNewDoctorServiceId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                {services.map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    {svc.service_name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0f213d] py-2 text-xs font-semibold text-white hover:bg-[#163057]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Provider
              </button>
            </form>

            <div className="space-y-2">
              {providers.map((prov) => {
                const svc = services.find((s) => s.id === prov.service_id);
                return (
                  <div
                    key={prov.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#0f213d]">{prov.provider_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {svc?.service_name || 'Assigned service'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleProvider(prov)}
                      className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                        prov.is_active
                          ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100'
                          : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200 hover:bg-slate-200'
                      }`}
                    >
                      {prov.is_active ? 'Active' : 'Inactive'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : adminTab === 'audit' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#0f213d]">
                Privacy-Conscious Audit Trail
              </h2>
              <p className="text-xs text-slate-500">
                Structured log of consent, slot holds, OTP checks, payments, and bookings (OTPs, secrets &amp; PII redacted).
              </p>
            </div>
          </div>
          {auditLogs.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-500">
              No audit events recorded in this session yet.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Event</th>
                    <th className="py-2 pr-3">Actor</th>
                    <th className="py-2 pr-3">Adapter</th>
                    <th className="py-2">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] text-slate-500">
                        {new Date(entry.created_at).toLocaleTimeString()}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#0f213d]">
                          {entry.event_type}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-slate-600">{entry.actor}</td>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-slate-500">
                        {entry.adapter_id || '—'}
                      </td>
                      <td className="py-2.5 text-slate-700">{entry.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : adminTab === 'queue' ? (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="font-display text-lg font-bold text-[#0f213d]">
                Doctor Queue Management (Live OPD)
              </h2>
              <p className="text-xs text-slate-500">
                Check in arrived patients, update consultation status, and advance doctor queues separately from booking status.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const d = getTodayIsoDate();
                  setQueueDate(d);
                  if (token) {
                    setLoadingQueue(true);
                    api
                      .getAdminQueue(token, d, queueProviderFilter === 'all' ? undefined : queueProviderFilter)
                      .then((r) => setDoctorQueues(r.queues))
                      .finally(() => setLoadingQueue(false));
                  }
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => {
                  const d = getTomorrowIsoDate();
                  setQueueDate(d);
                  if (token) {
                    setLoadingQueue(true);
                    api
                      .getAdminQueue(token, d, queueProviderFilter === 'all' ? undefined : queueProviderFilter)
                      .then((r) => setDoctorQueues(r.queues))
                      .finally(() => setLoadingQueue(false));
                  }
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Tomorrow
              </button>
              <input
                type="date"
                value={queueDate}
                onChange={(e) => {
                  const d = e.target.value;
                  setQueueDate(d);
                  if (token && d) {
                    setLoadingQueue(true);
                    api
                      .getAdminQueue(token, d, queueProviderFilter === 'all' ? undefined : queueProviderFilter)
                      .then((r) => setDoctorQueues(r.queues))
                      .finally(() => setLoadingQueue(false));
                  }
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
              />
              <select
                value={queueProviderFilter}
                onChange={(e) => {
                  const pid = e.target.value;
                  setQueueProviderFilter(pid);
                  if (token) {
                    setLoadingQueue(true);
                    api
                      .getAdminQueue(token, queueDate, pid === 'all' ? undefined : pid)
                      .then((r) => setDoctorQueues(r.queues))
                      .finally(() => setLoadingQueue(false));
                  }
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Doctors</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.provider_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingQueue ? (
            <p className="py-8 text-center text-xs text-slate-500">Loading doctor queues...</p>
          ) : doctorQueues.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">No active doctors found for this clinic.</p>
          ) : (
            <div className="space-y-5">
              {doctorQueues.map((dq) => (
                <div key={dq.provider_id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#0f213d]">
                        {dq.provider_name} <span className="font-normal text-slate-500">({dq.service_name})</span>
                      </h3>
                      <p className="text-xs text-slate-600">
                        Status: <strong>{dq.doctor_status}</strong> &middot; Waiting: <strong>{dq.waiting_count}</strong> &middot; In Consultation: <strong>{dq.in_consultation_count}</strong> &middot; Completed: <strong>{dq.completed_count}</strong> &middot; Avg: <strong>{dq.avg_consultation_minutes} min</strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={dq.waiting_count === 0 && dq.in_consultation_count === 0}
                      onClick={async () => {
                        if (!token) return;
                        try {
                          await api.advanceAdminQueue(token, dq.provider_id, queueDate);
                          const refreshed = await api.getAdminQueue(
                            token,
                            queueDate,
                            queueProviderFilter === 'all' ? undefined : queueProviderFilter
                          );
                          setDoctorQueues(refreshed.queues);
                          setBanner({ type: 'ok', text: `Advanced OPD queue for ${dq.provider_name}.` });
                        } catch (err) {
                          setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Unable to advance queue' });
                        }
                      }}
                      className="rounded-lg bg-[#0f213d] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                      Advance Queue
                    </button>
                  </div>

                  {dq.eligible_appointments.length > 0 && (
                    <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Booked Appointments Ready for Check-In ({dq.eligible_appointments.length})
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {dq.eligible_appointments.map((appt) => (
                          <div
                            key={appt.booking_id}
                            className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                          >
                            <span className="font-mono font-semibold text-[#0f213d]">{appt.booking_reference}</span>
                            <span>{appt.patient_name}</span>
                            <span className="text-slate-500">({formatTime12(appt.start_time)})</span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!token) return;
                                try {
                                  await api.checkInQueuePatient(token, appt.booking_reference);
                                  const refreshed = await api.getAdminQueue(
                                    token,
                                    queueDate,
                                    queueProviderFilter === 'all' ? undefined : queueProviderFilter
                                  );
                                  setDoctorQueues(refreshed.queues);
                                  setBanner({ type: 'ok', text: `Checked in ${appt.booking_reference}.` });
                                } catch (err) {
                                  setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Check-in failed' });
                                }
                              }}
                              className="rounded bg-teal-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-teal-700"
                            >
                              Mark Arrived / Check In
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {dq.entries.length === 0 ? (
                    <p className="text-xs text-slate-500">No checked-in patients yet for {queueDate}.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="py-1.5 pr-3">Token</th>
                            <th className="py-1.5 pr-3">Ref</th>
                            <th className="py-1.5 pr-3">Patient</th>
                            <th className="py-1.5 pr-3">Status</th>
                            <th className="py-1.5">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {dq.entries.map((entry) => (
                            <tr key={entry.id}>
                              <td className="py-2 pr-3 font-mono font-bold text-[#0f213d]">{entry.queue_token}</td>
                              <td className="py-2 pr-3 font-mono">{entry.booking_reference}</td>
                              <td className="py-2 pr-3">{entry.patient_name}</td>
                              <td className="py-2 pr-3 uppercase font-semibold">{entry.queue_status}</td>
                              <td className="py-2 flex flex-wrap gap-1.5">
                                {entry.queue_status === 'waiting' && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!token) return;
                                      try {
                                        await api.updateAdminQueueStatus(token, entry.id, 'in_consultation');
                                        const refreshed = await api.getAdminQueue(
                                          token,
                                          queueDate,
                                          queueProviderFilter === 'all' ? undefined : queueProviderFilter
                                        );
                                        setDoctorQueues(refreshed.queues);
                                      } catch (err) {
                                        setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed' });
                                      }
                                    }}
                                    className="rounded bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                                  >
                                    In Consultation
                                  </button>
                                )}
                                {(entry.queue_status === 'waiting' || entry.queue_status === 'in_consultation') && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!token) return;
                                        try {
                                          await api.updateAdminQueueStatus(token, entry.id, 'completed' as OpdQueueStatus);
                                          const refreshed = await api.getAdminQueue(
                                            token,
                                            queueDate,
                                            queueProviderFilter === 'all' ? undefined : queueProviderFilter
                                          );
                                          setDoctorQueues(refreshed.queues);
                                        } catch (err) {
                                          setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed' });
                                        }
                                      }}
                                      className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
                                    >
                                      Complete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!token) return;
                                        try {
                                          await api.updateAdminQueueStatus(token, entry.id, 'no_show' as OpdQueueStatus);
                                          const refreshed = await api.getAdminQueue(
                                            token,
                                            queueDate,
                                            queueProviderFilter === 'all' ? undefined : queueProviderFilter
                                          );
                                          setDoctorQueues(refreshed.queues);
                                        } catch (err) {
                                          setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed' });
                                        }
                                      }}
                                      className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-rose-700"
                                    >
                                      No-Show
                                    </button>
                                  </>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : adminTab === 'setup' && clinicSettings ? (
        <div className="space-y-6">
          {/* 1. Clinic Onboarding & Branding */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Clinic Onboarding &amp; Branding
                </h2>
                <p className="text-xs text-slate-500">
                  Configure your clinic identity for the AI receptionist and embeddable widget.
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Clinic Name</label>
                <input
                  type="text"
                  value={clinicSettings.clinic_name}
                  onChange={(e) =>
                    setClinicSettings({ ...clinicSettings, clinic_name: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Primary Color</label>
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      type="color"
                      value={clinicSettings.primary_color}
                      onChange={(e) =>
                        setClinicSettings({ ...clinicSettings, primary_color: e.target.value })
                      }
                      className="h-9 w-12 cursor-pointer rounded border border-slate-300"
                    />
                    <input
                      type="text"
                      value={clinicSettings.primary_color}
                      onChange={(e) =>
                        setClinicSettings({ ...clinicSettings, primary_color: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Widget Position</label>
                  <select
                    value={clinicSettings.widget_position}
                    onChange={(e) =>
                      setClinicSettings({
                        ...clinicSettings,
                        widget_position:
                          e.target.value === 'bottom-left' ? 'bottom-left' : 'bottom-right',
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  >
                    <option value="bottom-right">Bottom Right</option>
                    <option value="bottom-left">Bottom Left</option>
                  </select>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Logo URL (optional)</label>
                  <input
                    type="text"
                    placeholder="https://clinic.example/logo.png"
                    value={clinicSettings.logo_url}
                    onChange={(e) =>
                      setClinicSettings({ ...clinicSettings, logo_url: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Reception Phone</label>
                  <input
                    type="text"
                    value={clinicSettings.reception_phone}
                    onChange={(e) =>
                      setClinicSettings({ ...clinicSettings, reception_phone: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Welcome Message</label>
                <textarea
                  rows={2}
                  value={clinicSettings.welcome_message}
                  onChange={(e) =>
                    setClinicSettings({ ...clinicSettings, welcome_message: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            {/* 2. Integration Adapter Configuration */}
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="border-b border-slate-100 pb-3">
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Integration Adapter Configuration
                </h2>
                <p className="text-xs text-slate-500">
                  Choose where appointments sync and verify adapter connectivity (secrets remain server-side).
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Active Adapter</label>
                <select
                  value={clinicSettings.selected_adapter_id}
                  onChange={(e) =>
                    setClinicSettings({
                      ...clinicSettings,
                      selected_adapter_id: e.target.value as AdapterId,
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium"
                >
                  {adaptersList.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.mode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Google Calendar ID (optional)
                </label>
                <input
                  type="text"
                  placeholder="clinic@group.calendar.google.com"
                  value={clinicSettings.google_calendar_id}
                  onChange={(e) =>
                    setClinicSettings({ ...clinicSettings, google_calendar_id: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  FHIR R4 Base URL (optional)
                </label>
                <input
                  type="text"
                  placeholder="https://fhir-sandbox.example.org/r4"
                  value={clinicSettings.fhir_base_url}
                  onChange={(e) =>
                    setClinicSettings({ ...clinicSettings, fhir_base_url: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                  Google Token: {secretsStatus.googleCalendarTokenConfigured ? 'Configured' : 'Sandbox Mode'}
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                  Razorpay Keys: {secretsStatus.razorpayConfigured ? 'Configured' : 'Sandbox Mode'}
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                  Storage: {secretsStatus.supabaseConfigured ? 'Supabase' : 'Demo Store'}
                </span>
              </div>
              <div className="pt-1">
                <button
                  type="button"
                  disabled={testingAdapter}
                  onClick={async () => {
                    if (!token) return;
                    setTestingAdapter(true);
                    try {
                      const { result } = await api.testAdminIntegration(token, {
                        adapter_id: clinicSettings.selected_adapter_id,
                        google_calendar_id: clinicSettings.google_calendar_id,
                        fhir_base_url: clinicSettings.fhir_base_url,
                      });
                      setAdapterTestResult(result);
                    } catch (err) {
                      setBanner({
                        type: 'err',
                        text: err instanceof Error ? err.message : 'Connection test failed',
                      });
                    } finally {
                      setTestingAdapter(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-[#0f213d] hover:bg-slate-100 disabled:opacity-50"
                >
                  {testingAdapter ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Test Connection
                </button>
                {adapterTestResult && (
                  <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
                    <strong>{adapterTestResult.status}</strong> ({adapterTestResult.mode}):{' '}
                    {adapterTestResult.message}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 3. Clinic Booking Settings */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Clinic Booking Policies, Hours, Holidays &amp; Fees
                </h2>
                <p className="text-xs text-slate-500">
                  Enforced across availability checks, widget bookings, rescheduling, and cancellations.
                </p>
              </div>
              <button
                type="button"
                disabled={savingSettings}
                onClick={async () => {
                  if (!token) return;
                  setSavingSettings(true);
                  try {
                    const { settings } = await api.updateAdminClinicSettings(token, clinicSettings);
                    setClinicSettings(settings);
                    setBanner({ type: 'ok', text: 'Clinic onboarding & booking settings saved.' });
                  } catch (err) {
                    setBanner({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Unable to save settings',
                    });
                  } finally {
                    setSavingSettings(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {savingSettings ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Save All Settings
              </button>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Working Hours</label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="time"
                    value={clinicSettings.working_hours_start}
                    onChange={(e) =>
                      setClinicSettings({ ...clinicSettings, working_hours_start: e.target.value })
                    }
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                  />
                  <span className="text-xs text-slate-500">to</span>
                  <input
                    type="time"
                    value={clinicSettings.working_hours_end}
                    onChange={(e) =>
                      setClinicSettings({ ...clinicSettings, working_hours_end: e.target.value })
                    }
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Default Fee (INR) &amp; Cutoffs
                </label>
                <div className="mt-1 grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    min={0}
                    title="Default Fee INR"
                    value={clinicSettings.default_fee_inr}
                    onChange={(e) =>
                      setClinicSettings({
                        ...clinicSettings,
                        default_fee_inr: Number(e.target.value || 0),
                      })
                    }
                    className="rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    max={72}
                    title="Reschedule Cutoff Hours"
                    value={clinicSettings.reschedule_cutoff_hours}
                    onChange={(e) =>
                      setClinicSettings({
                        ...clinicSettings,
                        reschedule_cutoff_hours: Number(e.target.value || 0),
                      })
                    }
                    className="rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    max={72}
                    title="Cancel Cutoff Hours"
                    value={clinicSettings.cancellation_cutoff_hours}
                    onChange={(e) =>
                      setClinicSettings({
                        ...clinicSettings,
                        cancellation_cutoff_hours: Number(e.target.value || 0),
                      })
                    }
                    className="rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                  />
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  INR Fee / Reschedule hrs / Cancel hrs
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Holidays</label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="date"
                    value={newHolidayDate}
                    onChange={(e) => setNewHolidayDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        newHolidayDate &&
                        !clinicSettings.holiday_dates.includes(newHolidayDate)
                      ) {
                        setClinicSettings({
                          ...clinicSettings,
                          holiday_dates: [...clinicSettings.holiday_dates, newHolidayDate].sort(),
                        });
                        setNewHolidayDate('');
                      }
                    }}
                    className="rounded-xl bg-[#0f213d] px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Add
                  </button>
                </div>
                {clinicSettings.holiday_dates.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {clinicSettings.holiday_dates.map((dt) => (
                      <button
                        key={dt}
                        type="button"
                        onClick={() =>
                          setClinicSettings({
                            ...clinicSettings,
                            holiday_dates: clinicSettings.holiday_dates.filter((d) => d !== dt),
                          })
                        }
                        className="rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200"
                      >
                        {dt} &times;
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              {[
                ['Sun', 0],
                ['Mon', 1],
                ['Tue', 2],
                ['Wed', 3],
                ['Thu', 4],
                ['Fri', 5],
                ['Sat', 6],
              ].map(([label, dayIdx]) => {
                const active = clinicSettings.working_days.includes(Number(dayIdx));
                return (
                  <label
                    key={String(dayIdx)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ring-1 ${
                      active
                        ? 'bg-teal-50 text-teal-800 ring-teal-200'
                        : 'bg-slate-50 text-slate-500 ring-slate-200'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => {
                        const idx = Number(dayIdx);
                        const nextDays = active
                          ? clinicSettings.working_days.filter((d) => d !== idx)
                          : [...clinicSettings.working_days, idx].sort();
                        if (nextDays.length > 0) {
                          setClinicSettings({ ...clinicSettings, working_days: nextDays });
                        }
                      }}
                    />
                    {label}
                  </label>
                );
              })}
            </div>

            <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={clinicSettings.require_payment_before_confirm}
                  onChange={(e) =>
                    setClinicSettings({
                      ...clinicSettings,
                      require_payment_before_confirm: e.target.checked,
                    })
                  }
                />
                Require Payment Before Confirm
              </label>
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={clinicSettings.require_otp_before_confirm}
                  onChange={(e) =>
                    setClinicSettings({
                      ...clinicSettings,
                      require_otp_before_confirm: e.target.checked,
                    })
                  }
                />
                Require OTP Before Confirm
              </label>
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={clinicSettings.allow_rescheduling}
                  onChange={(e) =>
                    setClinicSettings({
                      ...clinicSettings,
                      allow_rescheduling: e.target.checked,
                    })
                  }
                />
                Allow Rescheduling
              </label>
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={clinicSettings.allow_cancellation}
                  onChange={(e) =>
                    setClinicSettings({
                      ...clinicSettings,
                      allow_cancellation: e.target.checked,
                    })
                  }
                />
                Allow Cancellation
              </label>
            </div>
          </div>

          {/* 3B. Clinic FAQs Management */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Clinic FAQs ({(clinicSettings.faqs || []).length})
                </h2>
                <p className="text-xs text-slate-500">
                  Add, edit, or delete clinic FAQs. The AI receptionist answers matching questions before escalating to staff (never overriding emergency/medical guardrails).
                </p>
              </div>
              <button
                type="button"
                disabled={savingSettings}
                onClick={async () => {
                  if (!token) return;
                  setSavingSettings(true);
                  try {
                    const { settings } = await api.updateAdminClinicSettings(token, {
                      faqs: clinicSettings.faqs || [],
                    });
                    setClinicSettings(settings);
                    setBanner({ type: 'ok', text: 'Clinic FAQs saved.' });
                  } catch (err) {
                    setBanner({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Unable to save FAQs',
                    });
                  } finally {
                    setSavingSettings(false);
                  }
                }}
                className="rounded-xl bg-[#0f213d] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
              >
                Save FAQs
              </button>
            </div>

            <div className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-12">
              <input
                type="text"
                placeholder="Question (e.g. Is parking available?)"
                value={newFaqQuestion}
                onChange={(e) => setNewFaqQuestion(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-5"
              />
              <input
                type="text"
                placeholder="Answer..."
                value={newFaqAnswer}
                onChange={(e) => setNewFaqAnswer(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-5"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newFaqQuestion.trim() || !newFaqAnswer.trim()) return;
                  setClinicSettings({
                    ...clinicSettings,
                    faqs: [
                      ...(clinicSettings.faqs || []),
                      {
                        id: `faq-${Date.now()}`,
                        question: newFaqQuestion.trim(),
                        answer: newFaqAnswer.trim(),
                      },
                    ],
                  });
                  setNewFaqQuestion('');
                  setNewFaqAnswer('');
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 sm:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" />
                Add FAQ
              </button>
            </div>

            <div className="space-y-2">
              {(clinicSettings.faqs || []).map((faq, idx) => (
                <div
                  key={faq.id}
                  className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-12"
                >
                  <input
                    type="text"
                    value={faq.question}
                    onChange={(e) => {
                      const next = [...(clinicSettings.faqs || [])];
                      next[idx] = { ...faq, question: e.target.value };
                      setClinicSettings({ ...clinicSettings, faqs: next });
                    }}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-[#0f213d] sm:col-span-5"
                  />
                  <input
                    type="text"
                    value={faq.answer}
                    onChange={(e) => {
                      const next = [...(clinicSettings.faqs || [])];
                      next[idx] = { ...faq, answer: e.target.value };
                      setClinicSettings({ ...clinicSettings, faqs: next });
                    }}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 sm:col-span-6"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = (clinicSettings.faqs || []).filter((f) => f.id !== faq.id);
                      setClinicSettings({ ...clinicSettings, faqs: next });
                    }}
                    className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 sm:col-span-1"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* 4. Widget Installation Guide */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Embeddable Widget Installation
                </h2>
                <p className="text-xs text-slate-500">
                  Generated live from your clinic branding above. Uses Shadow DOM for CSS isolation.
                </p>
              </div>
              <a
                href="/clinic-embed-demo.html"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-[#0f213d] hover:bg-slate-100"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open External Demo Page
              </a>
            </div>

            <div className="flex gap-2">
              {(['html', 'react', 'wordpress'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setEmbedTab(t)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold uppercase ${
                    embedTab === t
                      ? 'bg-[#0f213d] text-white'
                      : 'bg-slate-100 text-slate-600 hover:text-[#0f213d]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {(() => {
              const apiBase =
                clinicSettings.public_api_base_url || 'http://localhost:3001';
              const snippet =
                embedTab === 'html'
                  ? `<script\n  src="${apiBase}/widget.js"\n  data-api-base="${apiBase}"\n  data-clinic-name="${clinicSettings.clinic_name}"\n  data-primary-color="${clinicSettings.primary_color}"\n  data-position="${clinicSettings.widget_position}"\n  data-adapter-id="${clinicSettings.selected_adapter_id}"\n></script>`
                  : embedTab === 'react'
                  ? `useEffect(() => {\n  const script = document.createElement('script');\n  script.src = '${apiBase}/widget.js';\n  script.dataset.autoInit = 'false';\n  script.onload = () => {\n    window.SmartBookWidget?.init({\n      apiBase: '${apiBase}',\n      clinicName: '${clinicSettings.clinic_name}',\n      primaryColor: '${clinicSettings.primary_color}',\n      position: '${clinicSettings.widget_position}',\n      adapterId: '${clinicSettings.selected_adapter_id}',\n    });\n  };\n  document.body.appendChild(script);\n  return () => script.remove();\n}, []);`
                  : `<div id="smartbook-wp-booking"></div>\n<script\n  src="${apiBase}/widget.js"\n  data-api-base="${apiBase}"\n  data-clinic-name="${clinicSettings.clinic_name}"\n  data-primary-color="${clinicSettings.primary_color}"\n  data-container="#smartbook-wp-booking"\n  data-adapter-id="${clinicSettings.selected_adapter_id}"\n></script>`;

              return (
                <div className="relative">
                  <pre className="overflow-x-auto rounded-xl bg-slate-900 p-4 text-xs text-slate-100">
                    {snippet}
                  </pre>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(snippet);
                      setCopiedEmbed(true);
                      setTimeout(() => setCopiedEmbed(false), 1800);
                    }}
                    className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-700"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedEmbed ? 'Copied' : 'Copy'}
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Manual Walk-In / Telephone Booking Panel */}
          {showWalkInForm && (
            <form
              onSubmit={handleWalkInSubmit}
              className="rounded-2xl border border-teal-200 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#0f213d]">
                    New Walk-In / Telephone Appointment
                  </h2>
                  <p className="text-xs text-slate-500">
                    Uses live backend availability and prevents double bookings automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowWalkInForm(false)}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800"
                >
                  Close
                </button>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-12">
                <div className="space-y-3 md:col-span-5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Doctor &amp; Service
                    </label>
                    <select
                      value={walkInProviderId}
                      onChange={(e) => {
                        const nextProv = e.target.value;
                        setWalkInProviderId(nextProv);
                        loadWalkInAvailability(nextProv, walkInDate);
                      }}
                      className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-teal-600 focus:outline-none"
                    >
                      {providers
                        .filter((p) => {
                          const svc = services.find((s) => s.id === p.service_id);
                          return p.is_active && svc?.is_active;
                        })
                        .map((p) => {
                          const svc = services.find((s) => s.id === p.service_id);
                          return (
                            <option key={p.id} value={p.id}>
                              {p.provider_name} — {svc?.service_name} ({svc?.duration_minutes}m)
                            </option>
                          );
                        })}
                    </select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-semibold text-slate-700">Date</label>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setWalkInDate(todayIso);
                            loadWalkInAvailability(walkInProviderId, todayIso);
                          }}
                          className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
                        >
                          Today
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setWalkInDate(tomorrowIso);
                            loadWalkInAvailability(walkInProviderId, tomorrowIso);
                          }}
                          className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
                        >
                          Tomorrow
                        </button>
                      </div>
                    </div>
                    <input
                      type="date"
                      min={todayIso}
                      value={walkInDate}
                      onChange={(e) => {
                        const nextDt = e.target.value;
                        setWalkInDate(nextDt);
                        loadWalkInAvailability(walkInProviderId, nextDt);
                      }}
                      required
                      className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-teal-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Available Slot
                    </label>
                    {walkInLoadingSlots ? (
                      <div className="mt-1 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                        Checking live slots...
                      </div>
                    ) : walkInSlots.length === 0 ? (
                      <p className="mt-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                        No available slots on {formatDateReadable(walkInDate)}.
                      </p>
                    ) : (
                      <select
                        value={walkInSelectedSlotId}
                        onChange={(e) => setWalkInSelectedSlotId(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-teal-600 focus:outline-none"
                      >
                        {walkInSlots.map((slot) => (
                          <option key={slot.slot_id} value={slot.slot_id}>
                            {formatTime12(slot.start_time)} – {formatTime12(slot.end_time)} (
                            {slot.provider_name})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <div className="space-y-3 md:col-span-7">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700">
                        Patient Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={walkInName}
                        onChange={(e) => setWalkInName(e.target.value)}
                        placeholder="e.g. Suresh Kulkarni"
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Patient Email
                      </label>
                      <input
                        type="email"
                        required
                        value={walkInEmail}
                        onChange={(e) => setWalkInEmail(e.target.value)}
                        placeholder="patient@example.com"
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Patient Phone
                      </label>
                      <input
                        type="tel"
                        required
                        value={walkInPhone}
                        onChange={(e) => setWalkInPhone(e.target.value)}
                        placeholder="9876543210"
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-teal-600 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={walkInSubmitting || walkInSlots.length === 0 || !walkInSelectedSlotId}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f213d] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[#163057] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {walkInSubmitting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-teal-400" />
                      )}
                      Confirm Walk-In / Phone Booking
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}

          {/* Doctor Snapshot Cards (Next Available Slot & Doctor Status) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-base font-bold text-[#0f213d]">
                  Doctor Schedules &amp; Next Available Slot
                </h2>
                <p className="text-xs text-slate-500">
                  Quick overview of each doctor&apos;s status and earliest verified open slot.
                </p>
              </div>
              {scheduleProviderFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    setScheduleProviderFilter('all');
                    setSlotProviderFilter('all');
                  }}
                  className="text-xs font-semibold text-teal-700 hover:underline"
                >
                  Show All Doctors
                </button>
              )}
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {doctorSnapshots.map(({ provider, service, isDoctorAvailable, nextSlot, todayBookedCount }) => {
                const isSelected = scheduleProviderFilter === provider.id;
                return (
                  <div
                    key={provider.id}
                    className={`flex flex-col justify-between rounded-xl border p-3.5 text-xs transition ${
                      isSelected
                        ? 'border-teal-600 bg-teal-50/40 ring-1 ring-teal-600/30'
                        : 'border-slate-200 bg-slate-50/60'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-bold text-[#0f213d]">{provider.provider_name}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            !isDoctorAvailable
                              ? 'bg-rose-100 text-rose-700'
                              : nextSlot
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {!isDoctorAvailable
                            ? 'Unavailable'
                            : nextSlot
                              ? 'Available'
                              : 'No Open Slots'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] font-medium text-slate-600">
                        {service?.service_name || 'Assigned service'}
                      </div>
                      <div className="mt-2 text-[11px] text-slate-500">
                        Today: <strong className="text-slate-700">{todayBookedCount}</strong> booked
                      </div>
                      <div className="mt-1 text-[11px]">
                        {nextSlot ? (
                          <span className="font-semibold text-teal-700">
                            Next: {formatDateReadable(nextSlot.slot_date).split(',')[0]}{' '}
                            {formatTime12(nextSlot.start_time)}
                          </span>
                        ) : (
                          <span className="text-slate-400">No upcoming free slots</span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setScheduleProviderFilter(isSelected ? 'all' : provider.id);
                          setSlotProviderFilter(isSelected ? 'all' : provider.id);
                        }}
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-teal-600"
                      >
                        {isSelected ? 'All Docs' : 'Schedule'}
                      </button>
                      {isDoctorAvailable && nextSlot && (
                        <button
                          type="button"
                          onClick={() =>
                            openWalkInBooking(provider.id, nextSlot.slot_date, nextSlot.id)
                          }
                          className="rounded-lg bg-[#0f213d] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
                        >
                          Book
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
          {/* Daily & Doctor-Wise Appointments Schedule */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7">
            <div className="space-y-3 border-b border-slate-100 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-bold text-[#0f213d]">
                  Appointment Schedule ({filteredBookings.length})
                </h2>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'All Dates', value: '' },
                    { label: 'Today', value: todayIso },
                    { label: 'Tomorrow', value: tomorrowIso },
                  ].map((pill) => (
                    <button
                      key={pill.label}
                      type="button"
                      onClick={() => setScheduleDateFilter(pill.value)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                        scheduleDateFilter === pill.value
                          ? 'bg-[#0f213d] text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                  <input
                    type="date"
                    aria-label="Filter appointments by date"
                    value={scheduleDateFilter}
                    onChange={(e) => setScheduleDateFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-[11px] text-slate-700 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ref, name, phone, email, doctor..."
                    className="w-full rounded-xl border border-slate-300 py-1.5 pr-3 pl-8 text-xs text-slate-700 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <select
                  aria-label="Filter appointments by doctor"
                  value={scheduleProviderFilter}
                  onChange={(e) => setScheduleProviderFilter(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:outline-none"
                >
                  <option value="all">All Doctors</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.provider_name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter appointments by status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 focus:border-teal-600 focus:outline-none"
                >
                  <option value="all">All Statuses</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="pb-2 font-semibold">Ref</th>
                    <th className="pb-2 font-semibold">Customer</th>
                    <th className="pb-2 font-semibold">Service / Provider</th>
                    <th className="pb-2 font-semibold">Date &amp; Time</th>
                    <th className="pb-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBookings.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/80">
                      <td className="py-3 pr-2 font-mono font-semibold text-[#0f213d]">
                        {b.booking_reference}
                      </td>
                      <td className="py-3 pr-2">
                        <div className="font-semibold text-slate-800">{b.customer.full_name}</div>
                        <div className="text-[11px] text-slate-500">{b.customer.email}</div>
                        <div className="text-[11px] text-slate-500">{b.customer.phone}</div>
                      </td>
                      <td className="py-3 pr-2">
                        <div className="font-medium text-slate-800">{b.service.service_name}</div>
                        <div className="text-[11px] text-slate-500">{b.provider.provider_name}</div>
                      </td>
                      <td className="py-3 pr-2">
                        <div className="font-medium text-slate-800">
                          {formatDateReadable(b.appointment_date)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatTime12(b.start_time)} – {formatTime12(b.end_time)}
                        </div>
                      </td>
                      <td className="py-3">
                        <div className="flex flex-col items-start gap-1.5">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${
                              b.status === 'confirmed'
                                ? 'bg-emerald-50 text-emerald-700'
                                : b.status === 'cancelled'
                                  ? 'bg-rose-50 text-rose-700'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {b.status}
                          </span>
                          {b.status === 'confirmed' && (
                            <div className="flex gap-1">
                              <button
                                type="button"
                                onClick={() => handleBookingStatusAction(b.booking_reference, 'completed')}
                                className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-teal-50 hover:text-teal-700"
                              >
                                Complete
                              </button>
                              <button
                                type="button"
                                onClick={() => handleBookingStatusAction(b.booking_reference, 'cancelled')}
                                className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredBookings.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        No appointments match the selected filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Availability & Slot Blocking Panel */}
          <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="font-display text-lg font-bold text-[#0f213d]">
                Availability &amp; Slot Controls
              </h2>
              <p className="text-xs text-slate-500">
                Add new time slots or block/unblock open slots.
              </p>
            </div>

            <form onSubmit={handleCreateSlot} className="space-y-2.5 rounded-xl bg-slate-50 p-3.5">
              <p className="text-xs font-semibold text-[#0f213d]">Add Availability Slot</p>
              <select
                value={newProviderId}
                onChange={(e) => {
                  const nextProv = e.target.value;
                  setNewProviderId(nextProv);
                  setBanner(null);
                  const nextWin = suggestNextFreeWindow(
                    nextProv,
                    newSlotDate,
                    slots,
                    providers,
                    services
                  );
                  if (nextWin) {
                    setNewStartTime(nextWin.start);
                    setNewEndTime(nextWin.end);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.provider_name}
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="date"
                  value={newSlotDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setNewSlotDate(nextDate);
                    setBanner(null);
                    const nextWin = suggestNextFreeWindow(
                      newProviderId,
                      nextDate,
                      slots,
                      providers,
                      services
                    );
                    if (nextWin) {
                      setNewStartTime(nextWin.start);
                      setNewEndTime(nextWin.end);
                    }
                  }}
                  required
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
                <input
                  type="time"
                  value={newStartTime}
                  onChange={(e) => {
                    setNewStartTime(e.target.value);
                    if (banner?.type === 'err') setBanner(null);
                  }}
                  required
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
                <input
                  type="time"
                  value={newEndTime}
                  onChange={(e) => {
                    setNewEndTime(e.target.value);
                    if (banner?.type === 'err') setBanner(null);
                  }}
                  required
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
              </div>
              {newProviderId && newSlotDate && (
                <p className="text-[11px] text-slate-500">
                  Existing on {formatDateReadable(newSlotDate)}:{' '}
                  {slots
                    .filter((s) => s.provider_id === newProviderId && s.slot_date === newSlotDate)
                    .map((s) => `${formatTime12(s.start_time)}–${formatTime12(s.end_time)}`)
                    .join(', ') || 'None yet'}
                </p>
              )}
              <button
                type="submit"
                disabled={addingSlot}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-700 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Open Slot
              </button>
            </form>

            <div>
              <div className="mb-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-600">
                    Slots ({filteredSlots.length})
                  </span>
                  <input
                    type="date"
                    aria-label="Filter slots by date"
                    value={slotDateFilter}
                    onChange={(e) => setSlotDateFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    aria-label="Filter slots by doctor"
                    value={slotProviderFilter}
                    onChange={(e) => setSlotProviderFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                  >
                    <option value="all">All Doctors</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.provider_name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter slots by status"
                    value={slotStatusFilter}
                    onChange={(e) => setSlotStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                  >
                    <option value="all">All Statuses</option>
                    <option value="available">Available</option>
                    <option value="booked">Booked</option>
                    <option value="blocked">Blocked</option>
                    <option value="unavailable">Unavailable</option>
                  </select>
                </div>
              </div>
              <div className="scrollbar-thin max-h-96 space-y-2 overflow-y-auto pr-1">
                {filteredSlots.map((slot) => (
                  <div
                    key={slot.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#0f213d]">
                        {formatDateReadable(slot.slot_date)} •{' '}
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-teal-600" />
                          {formatTime12(slot.start_time)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {slot.provider_name} ({slot.service_name})
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                          slot.effectiveStatus === 'available'
                            ? 'bg-emerald-50 text-emerald-700'
                            : slot.effectiveStatus === 'booked'
                              ? 'bg-slate-200 text-slate-700'
                              : slot.effectiveStatus === 'blocked'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {slot.effectiveStatus}
                      </span>
                      {slot.effectiveStatus !== 'booked' && slot.effectiveStatus !== 'unavailable' && (
                        <button
                          onClick={() => handleToggleBlock(slot)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-teal-600"
                        >
                          {slot.status === 'blocked' ? (
                            <>
                              <Unlock className="h-3 w-3 text-emerald-600" />
                              Unblock
                            </>
                          ) : (
                            <>
                              <Lock className="h-3 w-3 text-amber-600" />
                              Block
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {filteredSlots.length === 0 && (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No slots match the selected filters.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
        </div>
      )}
    </div>
  );
};
