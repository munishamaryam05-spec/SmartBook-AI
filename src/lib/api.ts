import type {
  AdapterConnectionTestResult,
  AdapterId,
  AdminDoctorQueueSummary,
  AdminStats,
  AuditLogEntry,
  AvailabilityResult,
  AvailabilitySlot,
  BillingStatus,
  BookingWithDetails,
  ChatApiRequest,
  ChatApiResponse,
  ClinicAccount,
  ClinicIntegrationAdapterInfo,
  ClinicMembership,
  ClinicSettings,
  ClinicStatus,
  ConsentRecord,
  OpdQueueEntry,
  OpdQueueStatus,
  OtpChallengeResult,
  OtpVerifyResult,
  PatientAccount,
  PatientLiveQueueItem,
  PatientPaymentSummary,
  PaymentTransaction,
  Provider,
  Service,
  SlotHold,
  SlotStatus,
  SubscriptionPlan,
  SuperAdminOverview,
  SystemCapabilities,
} from '../../shared/types';

const API_BASE = (
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL || '')
).trim().replace(/\/$/, '');

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type AuthRole = 'patient' | 'clinic_admin' | 'super_admin';

const TOKEN_STORAGE_KEYS: Record<AuthRole, { token: string; refresh: string }> = {
  patient: {
    token: 'smartbook_patient_token',
    refresh: 'smartbook_patient_refresh_token',
  },
  clinic_admin: {
    token: 'smartbook_admin_token',
    refresh: 'smartbook_admin_refresh_token',
  },
  super_admin: {
    token: 'smartbook_superadmin_token',
    refresh: 'smartbook_superadmin_refresh_token',
  },
};

const inFlightRefresh: Partial<Record<AuthRole, Promise<string | null>>> = {};

export function clearRoleSessionStorage(role: AuthRole): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(TOKEN_STORAGE_KEYS[role].token);
  localStorage.removeItem(TOKEN_STORAGE_KEYS[role].refresh);
  if (role === 'clinic_admin') {
    localStorage.removeItem('smartbook_admin_email');
  }
}

async function refreshRoleAccessToken(role: AuthRole): Promise<string | null> {
  if (typeof localStorage === 'undefined') return null;
  const refreshToken = localStorage.getItem(TOKEN_STORAGE_KEYS[role].refresh);
  if (!refreshToken) return null;

  if (!inFlightRefresh[role]) {
    inFlightRefresh[role] = (async () => {
      try {
        const refreshed = await request<{
          token: string;
          refresh_token?: string;
        }>('/api/auth/refresh', {
          method: 'POST',
          body: JSON.stringify({ role, refresh_token: refreshToken }),
        });
        localStorage.setItem(TOKEN_STORAGE_KEYS[role].token, refreshed.token);
        if (refreshed.refresh_token) {
          localStorage.setItem(TOKEN_STORAGE_KEYS[role].refresh, refreshed.refresh_token);
        }
        return refreshed.token;
      } catch {
        clearRoleSessionStorage(role);
        return null;
      } finally {
        delete inFlightRefresh[role];
      }
    })();
  }
  return inFlightRefresh[role]!;
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE}${url}`;
  let res: Response;
  try {
    res = await fetch(fullUrl, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new ApiError(
      'Unable to reach the SmartBook AI backend server. Please verify the API server is running on port 3001.',
      0,
      'NETWORK_ERROR'
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      data?.error || data?.message || `Request failed (${res.status})`,
      res.status,
      data?.code
    );
  }
  return data as T;
}

async function requestWithAuth<T>(
  role: AuthRole,
  token: string,
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const activeToken =
    (typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEYS[role].token) : null) ||
    token;
  try {
    return await request<T>(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${activeToken}`,
      },
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      const freshToken = await refreshRoleAccessToken(role);
      if (freshToken) {
        return request<T>(url, {
          ...options,
          headers: {
            ...(options.headers || {}),
            Authorization: `Bearer ${freshToken}`,
          },
        });
      }
      clearRoleSessionStorage(role);
    }
    throw err;
  }
}

export const api = {
  getCapabilities(): Promise<SystemCapabilities> {
    return request<SystemCapabilities>('/api/health');
  },

  getAdapters(): Promise<{ adapters: ClinicIntegrationAdapterInfo[] }> {
    return request<{ adapters: ClinicIntegrationAdapterInfo[] }>('/api/adapters');
  },

  holdSlot(payload: {
    slot_id?: string;
    provider_id: string;
    service_id: string;
    appointment_date: string;
    start_time: string;
    adapter_id?: string;
    ttl_seconds?: number;
  }): Promise<{ hold: SlotHold; adapter_id: string }> {
    return request<{ hold: SlotHold; adapter_id: string }>('/api/slots/hold', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  releaseHold(holdId: string, adapterId?: string): Promise<{ hold: SlotHold }> {
    const qs = adapterId ? `?adapterId=${encodeURIComponent(adapterId)}` : '';
    return request<{ hold: SlotHold }>(`/api/slots/hold/${encodeURIComponent(holdId)}${qs}`, {
      method: 'DELETE',
    });
  },

  recordConsent(payload: {
    accepted: boolean;
    purpose?: string;
    session_id?: string;
    locale?: string;
  }): Promise<{ consent: ConsentRecord }> {
    return request<{ consent: ConsentRecord }>('/api/consent', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  requestOtp(payload: {
    phone: string;
    hold_id?: string;
    adapter_id?: string;
    channel?: 'sms' | 'whatsapp';
  }): Promise<OtpChallengeResult> {
    return request<OtpChallengeResult>('/api/otp/request', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifyOtp(payload: { challenge_id: string; otp: string }): Promise<OtpVerifyResult> {
    return request<OtpVerifyResult>('/api/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  initiatePayment(payload: {
    service_id: string;
    hold_id?: string;
    adapter_id?: string;
    idempotency_key?: string;
  }): Promise<{ transaction: PaymentTransaction; reused: boolean; key_id: string }> {
    return request('/api/payments/initiate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sandboxCheckout(payload: {
    transaction_id: string;
    checkout_token: string;
    outcome: 'succeeded' | 'failed' | 'timeout';
    adapter_id?: string;
  }): Promise<{ transaction: PaymentTransaction; hold_released: boolean }> {
    return request('/api/payments/sandbox-checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getClinicSettings(): Promise<{ settings: ClinicSettings }> {
    return request<{ settings: ClinicSettings }>('/api/clinic/settings');
  },

  getServices(): Promise<{ services: Service[]; providers: Provider[] }> {
    return request<{ services: Service[]; providers: Provider[] }>('/api/services');
  },

  getAvailability(params: {
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult> {
    const qs = new URLSearchParams();
    if (params.serviceId) qs.set('serviceId', params.serviceId);
    if (params.date) qs.set('date', params.date);
    if (params.providerId) qs.set('providerId', params.providerId);
    if (params.timeOfDay) qs.set('timeOfDay', params.timeOfDay);
    return request<AvailabilityResult>(`/api/availability?${qs.toString()}`);
  },

  createBooking(payload: {
    service_id: string;
    provider_id: string;
    slot_id?: string;
    appointment_date: string;
    start_time: string;
    full_name: string;
    email: string;
    phone: string;
    is_walk_in?: boolean;
    hold_id?: string;
    payment_transaction_id?: string;
    require_payment?: boolean;
  }): Promise<{ booking: BookingWithDetails }> {
    return request<{ booking: BookingWithDetails }>('/api/bookings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<{ bookings: BookingWithDetails[] }> {
    const qs = new URLSearchParams();
    if (query.bookingReference) qs.set('reference', query.bookingReference);
    if (query.contact) qs.set('contact', query.contact);
    return request<{ bookings: BookingWithDetails[] }>(`/api/bookings/lookup?${qs.toString()}`);
  },

  rescheduleBooking(
    bookingReference: string,
    payload: {
      appointment_date: string;
      start_time: string;
      provider_id?: string;
      slot_id?: string;
    }
  ): Promise<{ booking: BookingWithDetails }> {
    return request<{ booking: BookingWithDetails }>(
      `/api/bookings/${encodeURIComponent(bookingReference)}/reschedule`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  cancelBooking(bookingReference: string): Promise<{ booking: BookingWithDetails }> {
    return request<{ booking: BookingWithDetails }>(
      `/api/bookings/${encodeURIComponent(bookingReference)}/cancel`,
      {
        method: 'POST',
      }
    );
  },

  sendChat(payload: ChatApiRequest): Promise<ChatApiResponse> {
    return request<ChatApiResponse>('/api/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Admin endpoints
  adminLogin(
    email: string,
    password: string
  ): Promise<{
    token: string;
    refresh_token?: string;
    expires_at?: number;
    email: string;
    clinic_id?: string;
    clinic_name?: string;
    authMode: 'supabase' | 'demo';
  }> {
    return request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  getAdminDashboard(token: string): Promise<{
    stats: AdminStats;
    bookings: BookingWithDetails[];
    slots: Array<AvailabilitySlot & { provider_name: string; service_name: string }>;
    providers: Provider[];
    services: Service[];
  }> {
    return requestWithAuth('clinic_admin', token, '/api/admin/dashboard');
  },

  updateSlotStatus(
    token: string,
    slotId: string,
    status: SlotStatus
  ): Promise<{ slot: AvailabilitySlot }> {
    return request(`/api/admin/slots/${encodeURIComponent(slotId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    });
  },

  createSlot(
    token: string,
    payload: {
      provider_id: string;
      slot_date: string;
      start_time: string;
      end_time: string;
    }
  ): Promise<{ slot: AvailabilitySlot }> {
    return request('/api/admin/slots', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  createService(
    token: string,
    payload: { service_name: string; description: string; duration_minutes: number }
  ): Promise<{ service: Service }> {
    return request('/api/admin/services', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  toggleServiceActive(token: string, serviceId: string, is_active: boolean): Promise<{ service: Service }> {
    return request(`/api/admin/services/${encodeURIComponent(serviceId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ is_active }),
    });
  },

  createProvider(
    token: string,
    payload: { provider_name: string; service_id: string }
  ): Promise<{ provider: Provider }> {
    return request('/api/admin/providers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  toggleProviderActive(token: string, providerId: string, is_active: boolean): Promise<{ provider: Provider }> {
    return request(`/api/admin/providers/${encodeURIComponent(providerId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ is_active }),
    });
  },

  adminUpdateBookingStatus(
    token: string,
    bookingReference: string,
    status: 'completed' | 'cancelled'
  ): Promise<{ booking: BookingWithDetails }> {
    return request(`/api/admin/bookings/${encodeURIComponent(bookingReference)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    });
  },

  getAdminAuditLogs(token: string, limit = 50): Promise<{ logs: AuditLogEntry[] }> {
    return request(`/api/admin/audit-logs?limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getAdminClinicSettings(token: string): Promise<{
    settings: ClinicSettings;
    adapters: ClinicIntegrationAdapterInfo[];
    secretsStatus: {
      supabaseConfigured: boolean;
      googleCalendarTokenConfigured: boolean;
      razorpayConfigured: boolean;
      geminiConfigured: boolean;
      openaiConfigured: boolean;
    };
  }> {
    return request('/api/admin/clinic/settings', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  updateAdminClinicSettings(
    token: string,
    patch: Partial<ClinicSettings>
  ): Promise<{ settings: ClinicSettings }> {
    return request('/api/admin/clinic/settings', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(patch),
    });
  },

  testAdminIntegration(
    token: string,
    payload: {
      adapter_id: AdapterId;
      google_calendar_id?: string;
      fhir_base_url?: string;
    }
  ): Promise<{ result: AdapterConnectionTestResult }> {
    return request('/api/admin/integrations/test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  // Workspace 1: Patient Portal
  patientRegister(payload: {
    full_name: string;
    email: string;
    phone: string;
    password: string;
  }): Promise<{
    token: string;
    refresh_token?: string;
    expires_at?: number;
    patient: PatientAccount;
    authMode?: 'supabase' | 'demo';
    requiresEmailConfirmation?: boolean;
  }> {
    return request('/api/patient/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  patientLogin(
    email: string,
    password: string
  ): Promise<{
    token: string;
    refresh_token?: string;
    expires_at?: number;
    patient: PatientAccount;
    authMode?: 'supabase' | 'demo';
  }> {
    return request('/api/patient/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  patientLogout(token: string): Promise<{ ok: boolean }> {
    return request('/api/patient/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getPatientMe(token: string): Promise<{ patient: PatientAccount }> {
    return requestWithAuth('patient', token, '/api/patient/me');
  },

  updatePatientMe(
    token: string,
    patch: Partial<Pick<PatientAccount, 'full_name' | 'phone' | 'preferred_language' | 'notifications_enabled'>>
  ): Promise<{ patient: PatientAccount }> {
    return requestWithAuth('patient', token, '/api/patient/me', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  getPatientAppointments(token: string): Promise<{
    appointments: BookingWithDetails[];
    upcoming: BookingWithDetails[];
    completed: BookingWithDetails[];
    cancelled: BookingWithDetails[];
    notifications: Array<{
      id: string;
      booking_reference: string;
      status: string;
      message: string;
      created_at: string;
    }>;
  }> {
    return requestWithAuth('patient', token, '/api/patient/appointments');
  },

  patientRescheduleAppointment(
    token: string,
    bookingReference: string,
    payload: {
      appointment_date: string;
      start_time: string;
      provider_id?: string;
      slot_id?: string;
    }
  ): Promise<{ booking: BookingWithDetails }> {
    return requestWithAuth(
      'patient',
      token,
      `/api/patient/appointments/${encodeURIComponent(bookingReference)}/reschedule`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  patientCancelAppointment(
    token: string,
    bookingReference: string
  ): Promise<{ booking: BookingWithDetails }> {
    return requestWithAuth(
      'patient',
      token,
      `/api/patient/appointments/${encodeURIComponent(bookingReference)}/cancel`,
      {
        method: 'POST',
      }
    );
  },

  getPatientPayments(token: string): Promise<{ payments: PatientPaymentSummary[] }> {
    return requestWithAuth('patient', token, '/api/patient/payments');
  },

  // Workspace 3: Super Admin
  superAdminLogin(
    email: string,
    password: string
  ): Promise<{
    token: string;
    refresh_token?: string;
    expires_at?: number;
    email: string;
    role: 'super_admin';
    authMode: 'supabase' | 'demo';
  }> {
    return request('/api/super-admin/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  getSuperAdminOverview(token: string): Promise<SuperAdminOverview> {
    return request('/api/super-admin/overview', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getSuperAdminClinics(
    token: string
  ): Promise<{ clinics: ClinicAccount[]; memberships: ClinicMembership[] }> {
    return request('/api/super-admin/clinics', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  createSuperAdminClinic(
    token: string,
    payload: {
      name: string;
      city: string;
      contact_email: string;
      contact_phone: string;
      subscription_plan?: SubscriptionPlan;
    }
  ): Promise<{ clinic: ClinicAccount; membership: ClinicMembership }> {
    return request('/api/super-admin/clinics', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  updateSuperAdminClinic(
    token: string,
    clinicId: string,
    patch: Partial<{
      name: string;
      city: string;
      status: ClinicStatus;
      subscription_plan: SubscriptionPlan;
      billing_status: BillingStatus;
    }>
  ): Promise<{ clinic: ClinicAccount }> {
    return request(`/api/super-admin/clinics/${encodeURIComponent(clinicId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(patch),
    });
  },

  addSuperAdminMembership(
    token: string,
    payload: {
      clinic_id: string;
      email: string;
      full_name: string;
      role: 'clinic_admin' | 'receptionist';
    }
  ): Promise<{ membership: ClinicMembership }> {
    return request('/api/super-admin/memberships', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  toggleSuperAdminMembership(
    token: string,
    membershipId: string,
    is_active: boolean
  ): Promise<{ membership: ClinicMembership }> {
    return request(`/api/super-admin/memberships/${encodeURIComponent(membershipId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ is_active }),
    });
  },

  getSuperAdminAuditLogs(token: string, limit = 80): Promise<{ logs: AuditLogEntry[] }> {
    return request(`/api/super-admin/audit-logs?limit=${limit}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  // Live OPD Queue & Doctor Availability Tracker
  getPatientQueue(token: string): Promise<{
    queue: PatientLiveQueueItem[];
    notifications: Array<{
      id: string;
      booking_reference: string;
      status: string;
      message: string;
      created_at: string;
    }>;
  }> {
    return request('/api/patient/queue', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getAdminQueue(
    token: string,
    date?: string,
    providerId?: string
  ): Promise<{ date: string; queues: AdminDoctorQueueSummary[] }> {
    const qs = new URLSearchParams();
    if (date) qs.set('date', date);
    if (providerId) qs.set('providerId', providerId);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/admin/queue${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  checkInQueuePatient(token: string, bookingReference: string): Promise<{ entry: OpdQueueEntry }> {
    return request('/api/admin/queue/check-in', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ booking_reference: bookingReference }),
    });
  },

  updateAdminQueueStatus(
    token: string,
    entryId: string,
    status: OpdQueueStatus
  ): Promise<{ entry: OpdQueueEntry }> {
    return request(`/api/admin/queue/${encodeURIComponent(entryId)}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status }),
    });
  },

  advanceAdminQueue(
    token: string,
    providerId: string,
    appointmentDate: string
  ): Promise<{ completedEntry: OpdQueueEntry | null; startedEntry: OpdQueueEntry | null }> {
    return request('/api/admin/queue/advance', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ provider_id: providerId, appointment_date: appointmentDate }),
    });
  },
};
