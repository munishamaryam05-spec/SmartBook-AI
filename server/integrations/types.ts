import type {
  AdapterId,
  AvailabilityResult,
  BookingWithDetails,
  ClinicIntegrationAdapterInfo,
  Provider,
  Service,
  SlotHold,
} from '../../shared/types';
import type { CreateBookingInput, RescheduleBookingInput } from '../repositories/types';

export interface HoldSlotInput {
  slot_id?: string;
  provider_id: string;
  service_id: string;
  appointment_date: string;
  start_time: string;
  session_id?: string;
  ttl_seconds?: number;
}

export interface PatientRecordSummary {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  created: boolean;
}

/**
 * Unified integration contract so the AI agent interacts with any clinic backend
 * (Local/Supabase clinic repo, Google Calendar, or FHIR R4 REST API) through one
 * consistent set of scheduling operations without coupling prompts to storage details.
 */
export interface ClinicIntegrationAdapter {
  readonly id: AdapterId;
  readonly info: ClinicIntegrationAdapterInfo;

  listServices(clinicId?: string): Promise<{ services: Service[]; providers: Provider[] }>;

  getAvailableSlots(params: {
    clinicId?: string;
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult>;

  holdSlot(input: HoldSlotInput): Promise<SlotHold>;

  releaseHold(holdId: string, reason?: string): Promise<SlotHold | null>;

  findOrCreatePatient(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<PatientRecordSummary>;

  confirmBooking(input: CreateBookingInput): Promise<BookingWithDetails>;

  rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails>;

  cancelBooking(bookingReference: string): Promise<BookingWithDetails>;

  lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<BookingWithDetails[]>;
}
