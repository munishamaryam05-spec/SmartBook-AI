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

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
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
  adminLogin(email: string, password: string): Promise<{ token: string; email: string; authMode: 'supabase' | 'demo' }> {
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
    return request('/api/admin/dashboard', {
      headers: { Authorization: `Bearer ${token}` },
    });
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
  }): Promise<{ token: string; patient: PatientAccount }> {
    return request('/api/patient/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  patientLogin(email: string, password: string): Promise<{ token: string; patient: PatientAccount }> {
    return request('/api/patient/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  getPatientMe(token: string): Promise<{ patient: PatientAccount }> {
    return request('/api/patient/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  updatePatientMe(
    token: string,
    patch: Partial<Pick<PatientAccount, 'full_name' | 'phone' | 'preferred_language' | 'notifications_enabled'>>
  ): Promise<{ patient: PatientAccount }> {
    return request('/api/patient/me', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` },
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
    return request('/api/patient/appointments', {
      headers: { Authorization: `Bearer ${token}` },
    });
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
    return request(`/api/patient/appointments/${encodeURIComponent(bookingReference)}/reschedule`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
  },

  patientCancelAppointment(
    token: string,
    bookingReference: string
  ): Promise<{ booking: BookingWithDetails }> {
    return request(`/api/patient/appointments/${encodeURIComponent(bookingReference)}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  getPatientPayments(token: string): Promise<{ payments: PatientPaymentSummary[] }> {
    return request('/api/patient/payments', {
      headers: { Authorization: `Bearer ${token}` },
    });
  },

  // Workspace 3: Super Admin
  superAdminLogin(
    email: string,
    password: string
  ): Promise<{ token: string; email: string; role: 'super_admin'; authMode: 'supabase' | 'demo' }> {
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
