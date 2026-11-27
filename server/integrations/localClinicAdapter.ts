import type {
  AvailabilityResult,
  BookingWithDetails,
  ClinicIntegrationAdapterInfo,
  Provider,
  Service,
  SlotHold,
} from '../../shared/types';
import type {
  BookingRepository,
  CreateBookingInput,
  RescheduleBookingInput,
} from '../repositories/types';
import type {
  ClinicIntegrationAdapter,
  HoldSlotInput,
  PatientRecordSummary,
} from './types';

export class LocalClinicAdapter implements ClinicIntegrationAdapter {
  readonly id = 'local-clinic' as const;
  readonly info: ClinicIntegrationAdapterInfo;

  constructor(
    private repo: BookingRepository,
    storageMode: 'supabase' | 'demo' = 'demo'
  ) {
    this.info = {
      id: 'local-clinic',
      name: 'SmartBook Clinic Repository',
      mode: storageMode === 'supabase' ? 'live' : 'local',
      description:
        storageMode === 'supabase'
          ? 'PostgreSQL / Supabase atomic clinic schedule'
          : 'Local clinic appointment & slot schedule',
    };
  }

  async listServices(clinicId?: string): Promise<{ services: Service[]; providers: Provider[] }> {
    return this.repo.listServices(clinicId);
  }

  async getAvailableSlots(params: {
    clinicId?: string;
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult> {
    return this.repo.checkAvailability(params);
  }

  async holdSlot(input: HoldSlotInput): Promise<SlotHold> {
    return this.repo.holdSlot(input);
  }

  async releaseHold(holdId: string): Promise<SlotHold | null> {
    return this.repo.releaseHold(holdId);
  }

  async findOrCreatePatient(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<PatientRecordSummary> {
    if (this.repo.findOrCreateCustomer) {
      return this.repo.findOrCreateCustomer(input);
    }
    return {
      id: `local-${Buffer.from(input.email.trim().toLowerCase()).toString('hex').slice(0, 12)}`,
      full_name: input.full_name.trim(),
      email: input.email.trim().toLowerCase(),
      phone: input.phone.trim(),
      created: false,
    };
  }

  async confirmBooking(input: CreateBookingInput): Promise<BookingWithDetails> {
    return this.repo.createBooking(input);
  }

  async rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails> {
    return this.repo.rescheduleBooking(input);
  }

  async cancelBooking(bookingReference: string): Promise<BookingWithDetails> {
    return this.repo.cancelBooking(bookingReference);
  }

  async lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<BookingWithDetails[]> {
    return this.repo.lookupBookings(query);
  }
}
