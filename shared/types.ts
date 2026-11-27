import type { SupportedLanguage } from './languages';

export type SlotStatus = 'available' | 'booked' | 'blocked';
export type BookingStatus = 'confirmed' | 'cancelled' | 'rescheduled' | 'completed';

export interface Customer {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  created_at: string;
}

export interface Service {
  id: string;
  clinic_id?: string;
  service_name: string;
  description: string;
  duration_minutes: number;
  is_active: boolean;
  category?: string;
  fee_inr?: number;
}

export interface Provider {
  id: string;
  clinic_id?: string;
  provider_name: string;
  service_id: string;
  is_active: boolean;
  specialty?: string;
}

export interface AvailabilitySlot {
  id: string;
  provider_id: string;
  slot_date: string; // YYYY-MM-DD
  start_time: string; // HH:MM:SS or HH:MM
  end_time: string; // HH:MM:SS or HH:MM
  status: SlotStatus;
}

export interface Booking {
  id: string;
  booking_reference: string;
  customer_id: string;
  service_id: string;
  provider_id: string;
  appointment_date: string; // YYYY-MM-DD
  start_time: string; // HH:MM
  end_time: string; // HH:MM
  status: BookingStatus;
  created_at: string;
}

export interface BookingWithDetails extends Booking {
  customer: Customer;
  service: Service;
  provider: Provider;
}

export interface AvailableSlotOption {
  slot_id: string;
  provider_id: string;
  provider_name: string;
  service_id: string;
  service_name: string;
  duration_minutes: number;
  slot_date: string;
  start_time: string;
  end_time: string;
}

export interface DoctorDiscoveryOption {
  provider_id: string;
  provider_name: string;
  service_id: string;
  service_name: string;
  duration_minutes: number;
  specialty: string;
}

export interface AvailabilityResult {
  requestedDate: string;
  service?: Service;
  slots: AvailableSlotOption[];
  alternativeSlots: AvailableSlotOption[];
  message?: string;
}

export interface SystemCapabilities {
  aiMode: 'live' | 'demo';
  aiProvider: string;
  storageMode: 'supabase' | 'demo';
  authMode: 'supabase' | 'demo';
  adapters?: ClinicIntegrationAdapterInfo[];
  paymentSandboxEnabled?: boolean;
  otpTestModeEnabled?: boolean;
}

export type ChatIntent = 'book' | 'availability' | 'reschedule' | 'cancel' | 'lookup' | 'general';

export interface PendingConfirmation {
  type: 'create_booking' | 'reschedule_booking' | 'cancel_booking';
  summary: string;
  service_id?: string;
  service_name?: string;
  provider_id?: string;
  provider_name?: string;
  slot_id?: string;
  appointment_date?: string;
  start_time?: string;
  end_time?: string;
  full_name?: string;
  email?: string;
  phone?: string;
  booking_reference?: string;
}

export interface ChatDraftContext {
  language?: SupportedLanguage;
  intent?: ChatIntent;
  adapter_id?: AdapterId;
  specialty?: string;
  service_id?: string;
  service_name?: string;
  provider_id?: string;
  provider_name?: string;
  preferred_date?: string;
  preferred_time_of_day?: 'morning' | 'afternoon' | 'evening' | string;
  preferred_time?: string;
  selected_slot?: AvailableSlotOption;
  active_hold?: SlotHold;
  consent_record?: ConsentRecord;
  otp_verified?: boolean;
  otp_verification_token?: string;
  payment_transaction_id?: string;
  full_name?: string;
  email?: string;
  phone?: string;
  booking_reference?: string;
  pending_confirmation?: PendingConfirmation;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  suggestedDoctors?: DoctorDiscoveryOption[];
  specialtyDiscovery?: string;
  suggestedSlots?: AvailableSlotOption[];
  pendingConfirmation?: PendingConfirmation;
  bookingResult?: BookingWithDetails;
  bookingsList?: BookingWithDetails[];
  handoverRecommended?: boolean;
  consentPromptRequired?: boolean;
  activeHold?: SlotHold;
  error?: string;
}

export interface ChatApiRequest {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  context?: ChatDraftContext;
  language?: SupportedLanguage;
  adapterId?: AdapterId;
  consent?: {
    accepted: boolean;
    purpose?: string;
  };
  action?:
    | { type: 'select_slot'; slot: AvailableSlotOption }
    | { type: 'select_doctor'; providerId?: string; specialty?: string; nextAvailable?: boolean }
    | { type: 'confirm_pending' }
    | { type: 'decline_pending' }
    | { type: 'grant_consent' };
}

export interface ChatApiResponse {
  reply: string;
  context: ChatDraftContext;
  suggestedDoctors?: DoctorDiscoveryOption[];
  specialtyDiscovery?: string;
  suggestedSlots?: AvailableSlotOption[];
  pendingConfirmation?: PendingConfirmation;
  bookingResult?: BookingWithDetails;
  bookingsList?: BookingWithDetails[];
  handoverRecommended?: boolean;
  consentPromptRequired?: boolean;
  activeHold?: SlotHold;
  policyRequirements?: {
    requireOtp: boolean;
    requirePayment: boolean;
    feeInr?: number;
  };
  capabilities: SystemCapabilities;
  toolsExecuted?: string[];
}

export interface AdminStats {
  total: number;
  confirmed: number;
  completed: number;
  cancelled: number;
  upcoming: number;
  today: number;
}

export type HoldStatus = 'active' | 'converted' | 'released' | 'expired';

export interface SlotHold {
  id: string;
  slot_id: string;
  provider_id: string;
  service_id: string;
  appointment_date: string;
  start_time: string;
  end_time: string;
  status: HoldStatus;
  session_id?: string;
  expires_at: string;
  created_at: string;
}

export type AdapterId = 'local-clinic' | 'google-calendar' | 'fhir-rest';

export interface ClinicIntegrationAdapterInfo {
  id: AdapterId;
  name: string;
  mode: 'live' | 'sandbox' | 'local';
  description: string;
}

export interface OtpChallengeResult {
  challenge_id: string;
  destination_masked: string;
  expires_at: string;
  max_attempts: number;
  mode: 'test';
  test_otp?: string;
  hold_id?: string;
}

export interface OtpVerifyResult {
  verified: boolean;
  verification_token: string;
  expires_at: string;
  attempts_remaining: number;
  hold_id?: string;
}

export type PaymentStatus =
  | 'initiated'
  | 'succeeded'
  | 'failed'
  | 'timeout'
  | 'refunded';

export interface PaymentTransaction {
  id: string;
  gateway: 'razorpay_sandbox';
  order_id: string;
  payment_id?: string;
  amount_inr: number;
  currency: 'INR';
  status: PaymentStatus;
  hold_id?: string;
  service_id: string;
  booking_reference?: string;
  idempotency_key?: string;
  checkout_token: string;
  mode: 'sandbox';
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface ConsentRecord {
  id: string;
  session_id?: string;
  accepted: boolean;
  purpose: string;
  policy_version: string;
  notice_summary: string;
  locale?: string;
  recorded_at: string;
}

export type AuditEventType =
  | 'consent_recorded'
  | 'slot_held'
  | 'slot_hold_released'
  | 'slot_hold_expired'
  | 'otp_requested'
  | 'otp_verified'
  | 'otp_failed'
  | 'payment_initiated'
  | 'payment_succeeded'
  | 'payment_failed'
  | 'booking_created'
  | 'booking_rescheduled'
  | 'booking_cancelled'
  | 'admin_slot_updated'
  | 'admin_booking_updated'
  | 'admin_service_updated'
  | 'admin_provider_updated'
  | 'admin_settings_updated'
  | 'integration_error';

export interface ClinicFaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface ClinicSettings {
  clinic_name: string;
  logo_url: string;
  primary_color: string;
  welcome_message: string;
  widget_position: 'bottom-right' | 'bottom-left';
  public_api_base_url: string;
  reception_phone: string;
  selected_adapter_id: AdapterId;
  google_calendar_id: string;
  fhir_base_url: string;
  working_hours_start: string;
  working_hours_end: string;
  working_days: number[];
  holiday_dates: string[];
  default_fee_inr: number;
  service_fees_inr: Record<string, number>;
  require_payment_before_confirm: boolean;
  require_otp_before_confirm: boolean;
  allow_rescheduling: boolean;
  allow_cancellation: boolean;
  reschedule_cutoff_hours: number;
  cancellation_cutoff_hours: number;
  faqs: ClinicFaqItem[];
  updated_at: string;
}

export const DEFAULT_CLINIC_ID = '00000000-0000-4000-8000-000000000001';

export type WorkspaceRole = 'patient' | 'clinic_admin' | 'super_admin';

export type ClinicStatus = 'pending' | 'active' | 'suspended';
export type SubscriptionPlan = 'starter' | 'growth' | 'enterprise';
export type BillingStatus = 'trial' | 'active' | 'past_due' | 'cancelled';

export interface ClinicAccount {
  id: string;
  name: string;
  slug: string;
  city: string;
  contact_email: string;
  contact_phone: string;
  status: ClinicStatus;
  subscription_plan: SubscriptionPlan;
  billing_status: BillingStatus;
  created_at: string;
  updated_at: string;
}

export interface ClinicMembership {
  id: string;
  clinic_id: string;
  email: string;
  full_name: string;
  role: 'clinic_admin' | 'receptionist';
  is_active: boolean;
  created_at: string;
}

export interface PatientAccount {
  id: string;
  auth_user_id?: string;
  full_name: string;
  email: string;
  phone: string;
  preferred_language?: SupportedLanguage;
  notifications_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface PatientPaymentSummary {
  id: string;
  order_id: string;
  payment_id?: string;
  amount_inr: number;
  currency: 'INR';
  status: PaymentStatus;
  booking_reference?: string;
  service_id: string;
  mode: 'sandbox';
  created_at: string;
}

export interface SuperAdminOverview {
  platformStats: {
    totalClinics: number;
    activeClinics: number;
    pendingClinics: number;
    suspendedClinics: number;
    totalAppointments: number;
    confirmedAppointments: number;
    completedAppointments: number;
    cancelledAppointments: number;
    totalPatients: number;
    totalRevenueInr: number;
  };
  clinicStats: Array<{
    clinic: ClinicAccount;
    totalAppointments: number;
    confirmedAppointments: number;
    completedAppointments: number;
    cancelledAppointments: number;
    revenueInr: number;
    adminCount: number;
  }>;
}

export interface AdapterConnectionTestResult {
  adapter_id: AdapterId;
  mode: 'live' | 'sandbox' | 'local';
  status: 'connected' | 'sandbox_ready' | 'invalid_config' | 'unreachable';
  message: string;
  checked_at: string;
}

export interface AuditLogEntry {
  id: string;
  event_type: AuditEventType;
  actor: 'patient' | 'ai_agent' | 'admin' | 'system' | 'webhook';
  entity_type: 'slot_hold' | 'otp' | 'payment' | 'booking' | 'consent' | 'service' | 'provider' | 'slot';
  entity_id?: string;
  clinic_id?: string;
  adapter_id?: AdapterId;
  summary: string;
  metadata?: Record<string, string | number | boolean | null>;
  created_at: string;
}

export type OpdQueueStatus = 'waiting' | 'in_consultation' | 'completed' | 'no_show';

export interface OpdQueueEntry {
  id: string;
  clinic_id: string;
  booking_id: string;
  booking_reference: string;
  provider_id: string;
  provider_name: string;
  service_id: string;
  service_name: string;
  appointment_date: string;
  start_time: string;
  queue_token: string;
  token_number: number;
  queue_status: OpdQueueStatus;
  avg_consultation_minutes: number;
  checked_in_at: string;
  consultation_started_at?: string;
  consultation_ended_at?: string;
  updated_at: string;
}

export interface PatientLiveQueueItem {
  booking_reference: string;
  provider_id: string;
  provider_name: string;
  service_name: string;
  appointment_date: string;
  start_time: string;
  checked_in: boolean;
  queue_token?: string;
  queue_status?: OpdQueueStatus;
  patients_ahead: number;
  doctor_status: string;
  estimated_wait_minutes: number;
  is_estimate: true;
  turn_approaching: boolean;
  last_updated_at: string;
}

export interface AdminDoctorQueueEntry extends OpdQueueEntry {
  patient_name: string;
  patient_phone: string;
}

export interface AdminDoctorQueueSummary {
  provider_id: string;
  provider_name: string;
  service_name: string;
  appointment_date: string;
  doctor_status: string;
  waiting_count: number;
  in_consultation_count: number;
  completed_count: number;
  no_show_count: number;
  avg_consultation_minutes: number;
  entries: AdminDoctorQueueEntry[];
  eligible_appointments: Array<{
    booking_id: string;
    booking_reference: string;
    patient_name: string;
    start_time: string;
    service_name: string;
  }>;
  last_updated_at: string;
}
