import type {
  AdminStats,
  AvailabilityResult,
  AvailabilitySlot,
  BookingWithDetails,
  Provider,
  Service,
  SlotHold,
  SlotStatus,
} from '../../shared/types';

export class DomainError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface CreateBookingInput {
  service_id: string;
  provider_id: string;
  slot_id?: string;
  hold_id?: string;
  consent_id?: string;
  otp_verification_token?: string;
  payment_transaction_id?: string;
  appointment_date: string;
  start_time: string;
  full_name: string;
  email: string;
  phone: string;
}

export interface HoldSlotRepoInput {
  slot_id?: string;
  provider_id: string;
  service_id: string;
  appointment_date: string;
  start_time: string;
  session_id?: string;
  ttl_seconds?: number;
}

export interface RescheduleBookingInput {
  booking_reference: string;
  appointment_date: string;
  start_time: string;
  provider_id?: string;
  slot_id?: string;
}

export interface BookingRepository {
  listServices(clinicId?: string): Promise<{ services: Service[]; providers: Provider[] }>;

  checkAvailability(params: {
    clinicId?: string;
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult>;

  createBooking(input: CreateBookingInput): Promise<BookingWithDetails>;

  lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<BookingWithDetails[]>;

  rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails>;

  cancelBooking(bookingReference: string): Promise<BookingWithDetails>;

  getAdminDashboard(clinicId?: string): Promise<{
    stats: AdminStats;
    bookings: BookingWithDetails[];
    slots: Array<AvailabilitySlot & { provider_name: string; service_name: string }>;
    providers: Provider[];
    services: Service[];
  }>;

  updateSlotStatus(slotId: string, status: SlotStatus): Promise<AvailabilitySlot>;

  createSlot(input: {
    provider_id: string;
    slot_date: string;
    start_time: string;
    end_time: string;
  }): Promise<AvailabilitySlot>;

  createService(input: {
    clinic_id?: string;
    service_name: string;
    description: string;
    duration_minutes: number;
  }): Promise<Service>;

  toggleServiceActive(serviceId: string, isActive: boolean): Promise<Service>;

  createProvider(input: {
    provider_name: string;
    service_id: string;
  }): Promise<Provider>;

  toggleProviderActive(providerId: string, isActive: boolean): Promise<Provider>;

  adminUpdateBookingStatus(
    bookingReference: string,
    status: 'completed' | 'cancelled'
  ): Promise<BookingWithDetails>;

  holdSlot(input: HoldSlotRepoInput): Promise<SlotHold>;

  releaseHold(holdId: string): Promise<SlotHold | null>;

  getHold(holdId: string): Promise<SlotHold | null>;

  purgeExpiredHolds(): Promise<number>;

  findOrCreateCustomer?(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<{ id: string; full_name: string; email: string; phone: string; created: boolean }>;

  getEntityClinicId?(
    entityType: 'slot' | 'service' | 'provider' | 'booking',
    idOrRef: string
  ): Promise<string | null>;

  getAllBookings?(): Promise<BookingWithDetails[]>;
}
