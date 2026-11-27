import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_CLINIC_ID,
  type AdminStats,
  type AvailabilityResult,
  type AvailabilitySlot,
  type AvailableSlotOption,
  type Booking,
  type BookingWithDetails,
  type Customer,
  type Provider,
  type Service,
  type SlotHold,
  type SlotStatus,
} from '../../shared/types';
import {
  addDaysIso,
  addMinutesToTime,
  generateBookingReference,
  getTodayIso,
  isPastDateTime,
  isValidEmail,
  isValidIsoDate,
  isValidPhone,
  matchesTimeOfDay,
  normalizeTimeHHMM,
  timeRangesOverlap,
  timeToMinutes,
} from '../lib/time';
import {
  DomainError,
  type BookingRepository,
  type CreateBookingInput,
  type HoldSlotRepoInput,
  type RescheduleBookingInput,
} from './types';

interface DemoDbState {
  customers: Customer[];
  services: Service[];
  providers: Provider[];
  availability_slots: AvailabilitySlot[];
  bookings: Booking[];
  slot_holds?: SlotHold[];
}

function buildSeedState(): DemoDbState {
  const services: Service[] = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      service_name: 'Dental Checkup',
      description: 'Comprehensive oral exam, digital screening, and care plan.',
      duration_minutes: 30,
      is_active: true,
      category: 'Dental',
      fee_inr: 500,
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      service_name: 'Teeth Cleaning',
      description: 'Ultrasonic scaling, polishing, and preventive gum care.',
      duration_minutes: 45,
      is_active: true,
      category: 'Dental',
      fee_inr: 800,
    },
    {
      id: '11111111-1111-4111-8111-111111111103',
      service_name: 'Root Canal Consultation',
      description: 'Endodontic diagnostic evaluation and pain-relief planning.',
      duration_minutes: 45,
      is_active: true,
      category: 'Dental',
      fee_inr: 1000,
    },
    {
      id: '11111111-1111-4111-8111-111111111104',
      service_name: 'General Health Consultation',
      description: 'Primary care consultation for acute or routine concerns.',
      duration_minutes: 30,
      is_active: true,
      category: 'Primary Care',
      fee_inr: 600,
    },
    {
      id: '11111111-1111-4111-8111-111111111105',
      service_name: 'Physiotherapy Session',
      description: 'Mobility assessment, guided therapy, and recovery plan.',
      duration_minutes: 60,
      is_active: true,
      category: 'Rehabilitation',
      fee_inr: 900,
    },
    {
      id: '11111111-1111-4111-8111-111111111201',
      clinic_id: '00000000-0000-4000-8000-000000000002',
      service_name: 'Indiranagar Dental Exam',
      description: 'Comprehensive dental screening at Indiranagar Dental & Wellness.',
      duration_minutes: 30,
      is_active: true,
      category: 'Dental',
      fee_inr: 650,
    },
  ];

  const providers: Provider[] = [
    {
      id: '22222222-2222-4222-8222-222222222201',
      provider_name: 'Dr. Meera Nair',
      service_id: '11111111-1111-4111-8111-111111111101',
      is_active: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222202',
      provider_name: 'Dr. Arjun Rao',
      service_id: '11111111-1111-4111-8111-111111111102',
      is_active: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222203',
      provider_name: 'Dr. Kavya Iyer',
      service_id: '11111111-1111-4111-8111-111111111103',
      is_active: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222204',
      provider_name: 'Dr. Rohan Kulkarni',
      service_id: '11111111-1111-4111-8111-111111111104',
      is_active: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222205',
      provider_name: 'Dr. Sneha Hegde',
      service_id: '11111111-1111-4111-8111-111111111105',
      is_active: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222206',
      clinic_id: '00000000-0000-4000-8000-000000000002',
      provider_name: 'Dr. Vikram Shetty',
      service_id: '11111111-1111-4111-8111-111111111201',
      is_active: true,
    },
  ];

  const today = getTodayIso();
  const availability_slots: AvailabilitySlot[] = [];

  const scheduleTemplate: Array<{ providerId: string; times: Array<[string, string]> }> = [
    {
      providerId: '22222222-2222-4222-8222-222222222201',
      times: [
        ['09:30', '10:00'],
        ['11:00', '11:30'],
        ['14:30', '15:00'],
        ['17:30', '18:00'],
        ['18:30', '19:00'],
      ],
    },
    {
      providerId: '22222222-2222-4222-8222-222222222202',
      times: [
        ['09:00', '09:45'],
        ['11:30', '12:15'],
        ['15:00', '15:45'],
        ['17:30', '18:15'],
      ],
    },
    {
      providerId: '22222222-2222-4222-8222-222222222203',
      times: [
        ['10:00', '10:45'],
        ['14:00', '14:45'],
        ['17:00', '17:45'],
        ['18:15', '19:00'],
      ],
    },
    {
      providerId: '22222222-2222-4222-8222-222222222204',
      times: [
        ['10:00', '10:30'],
        ['12:00', '12:30'],
        ['16:00', '16:30'],
        ['18:00', '18:30'],
      ],
    },
    {
      providerId: '22222222-2222-4222-8222-222222222205',
      times: [
        ['09:00', '10:00'],
        ['11:00', '12:00'],
        ['15:00', '16:00'],
        ['17:30', '18:30'],
      ],
    },
    {
      providerId: '22222222-2222-4222-8222-222222222206',
      times: [
        ['10:00', '10:30'],
        ['12:00', '12:30'],
        ['16:00', '16:30'],
      ],
    },
  ];

  for (let offset = 1; offset <= 7; offset++) {
    const slot_date = addDaysIso(today, offset);
    for (const entry of scheduleTemplate) {
      for (const [start_time, end_time] of entry.times) {
        availability_slots.push({
          id: crypto.randomUUID(),
          provider_id: entry.providerId,
          slot_date,
          start_time,
          end_time,
          status: 'available',
        });
      }
    }
  }

  const tomorrow = addDaysIso(today, 1);
  const sampleCustomer: Customer = {
    id: '33333333-3333-4333-8333-333333333301',
    full_name: 'Ananya Sharma',
    email: 'ananya@example.com',
    phone: '+91 9876543210',
    created_at: new Date().toISOString(),
  };

  const bookedSlot = availability_slots.find(
    (s) =>
      s.provider_id === '22222222-2222-4222-8222-222222222201' &&
      s.slot_date === tomorrow &&
      s.start_time === '11:00'
  );
  if (bookedSlot) {
    bookedSlot.status = 'booked';
  }

  const sampleBooking: Booking = {
    id: '44444444-4444-4444-8444-444444444401',
    booking_reference: 'SB-1001',
    customer_id: sampleCustomer.id,
    service_id: '11111111-1111-4111-8111-111111111101',
    provider_id: '22222222-2222-4222-8222-222222222201',
    appointment_date: tomorrow,
    start_time: '11:00',
    end_time: '11:30',
    status: 'confirmed',
    created_at: new Date().toISOString(),
  };

  return {
    customers: [sampleCustomer],
    services,
    providers,
    availability_slots,
    bookings: [sampleBooking],
    slot_holds: [],
  };
}

export class DemoBookingRepository implements BookingRepository {
  private state: DemoDbState;
  private persistPath: string | null;
  private mutex: Promise<void> = Promise.resolve();

  constructor(persistPath: string | null = path.resolve(process.cwd(), 'server/data/demo-db.json')) {
    this.persistPath = persistPath;
    if (persistPath && fs.existsSync(persistPath)) {
      try {
        const raw = fs.readFileSync(persistPath, 'utf-8');
        this.state = JSON.parse(raw) as DemoDbState;
        if (!Array.isArray(this.state.slot_holds)) {
          this.state.slot_holds = [];
        }
      } catch {
        this.state = buildSeedState();
        this.save();
      }
    } else {
      this.state = buildSeedState();
      this.save();
    }
  }

  private save(): void {
    if (!this.persistPath) return;
    fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
    fs.writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), 'utf-8');
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.mutex.then(() => fn());
    this.mutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private hydrateBooking(b: Booking): BookingWithDetails {
    const customer = this.state.customers.find((c) => c.id === b.customer_id);
    const service = this.state.services.find((s) => s.id === b.service_id);
    const provider = this.state.providers.find((p) => p.id === b.provider_id);
    if (!customer || !service || !provider) {
      throw new DomainError('DATA_INTEGRITY', 'Booking references missing entity', 500);
    }
    return { ...b, customer, service, provider };
  }

  private purgeExpiredHoldsSync(nowMs = Date.now()): number {
    if (!this.state.slot_holds) {
      this.state.slot_holds = [];
      return 0;
    }
    let expired = 0;
    for (const hold of this.state.slot_holds) {
      if (hold.status === 'active' && new Date(hold.expires_at).getTime() <= nowMs) {
        hold.status = 'expired';
        expired += 1;
      }
    }
    return expired;
  }

  private hasActiveHoldConflict(
    slot: AvailabilitySlot,
    service: Service,
    excludeHoldId?: string
  ): boolean {
    if (!this.state.slot_holds?.length) return false;
    const computedEnd = addMinutesToTime(slot.start_time, service.duration_minutes);
    return this.state.slot_holds.some(
      (h) =>
        h.status === 'active' &&
        h.id !== excludeHoldId &&
        h.provider_id === slot.provider_id &&
        h.appointment_date === slot.slot_date &&
        (h.slot_id === slot.id ||
          timeRangesOverlap(h.start_time, h.end_time, slot.start_time, computedEnd))
    );
  }

  private slotFitsAndNoOverlap(
    slot: AvailabilitySlot,
    service: Service,
    excludeBookingId?: string,
    excludeHoldId?: string
  ): boolean {
    if (slot.status !== 'available') return false;
    if (isPastDateTime(slot.slot_date, slot.start_time)) return false;

    const computedEnd = addMinutesToTime(slot.start_time, service.duration_minutes);
    if (!computedEnd || timeToMinutes(slot.end_time) < timeToMinutes(computedEnd)) {
      return false;
    }

    const overlaps = this.state.bookings.some(
      (b) =>
        b.id !== excludeBookingId &&
        b.status === 'confirmed' &&
        b.provider_id === slot.provider_id &&
        b.appointment_date === slot.slot_date &&
        timeRangesOverlap(b.start_time, b.end_time, slot.start_time, computedEnd)
    );
    if (overlaps) return false;

    return !this.hasActiveHoldConflict(slot, service, excludeHoldId);
  }

  private buildSlotOption(slot: AvailabilitySlot, provider: Provider, service: Service): AvailableSlotOption {
    return {
      slot_id: slot.id,
      provider_id: provider.id,
      provider_name: provider.provider_name,
      service_id: service.id,
      service_name: service.service_name,
      duration_minutes: service.duration_minutes,
      slot_date: slot.slot_date,
      start_time: slot.start_time,
      end_time: addMinutesToTime(slot.start_time, service.duration_minutes),
    };
  }

  async listServices(clinicId?: string): Promise<{ services: Service[]; providers: Provider[] }> {
    const targetClinic = clinicId || DEFAULT_CLINIC_ID;
    const matchClinic = (c?: string) => targetClinic === '*' || (c || DEFAULT_CLINIC_ID) === targetClinic;
    return {
      services: this.state.services.filter((s) => s.is_active && matchClinic(s.clinic_id)),
      providers: this.state.providers.filter((p) => p.is_active && matchClinic(p.clinic_id)),
    };
  }

  async checkAvailability(params: {
    clinicId?: string;
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult> {
    if (this.purgeExpiredHoldsSync() > 0) {
      this.save();
    }
    const requestedDate = params.date || addDaysIso(getTodayIso(), 1);
    if (!isValidIsoDate(requestedDate)) {
      throw new DomainError('INVALID_DATE', `Invalid date format "${requestedDate}". Use YYYY-MM-DD.`);
    }
    if (requestedDate < getTodayIso()) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot check or book appointments for a past date.');
    }

    const targetClinic = params.clinicId || DEFAULT_CLINIC_ID;
    const activeServices = this.state.services.filter(
      (s) => s.is_active && (targetClinic === '*' || (s.clinic_id || DEFAULT_CLINIC_ID) === targetClinic)
    );
    const service = params.serviceId
      ? this.state.services.find((s) => s.is_active && s.id === params.serviceId)
      : activeServices[0];

    if (!service) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Requested service was not found.', 404);
    }

    const matchingProviders = this.state.providers.filter(
      (p) =>
        p.is_active &&
        p.service_id === service.id &&
        (!params.providerId || p.id === params.providerId)
    );

    const matchingSlots: AvailableSlotOption[] = [];
    for (const slot of this.state.availability_slots) {
      if (slot.slot_date !== requestedDate) continue;
      const provider = matchingProviders.find((p) => p.id === slot.provider_id);
      if (!provider) continue;
      if (!this.slotFitsAndNoOverlap(slot, service)) continue;
      if (!matchesTimeOfDay(slot.start_time, params.timeOfDay)) continue;
      matchingSlots.push(this.buildSlotOption(slot, provider, service));
    }

    matchingSlots.sort((a, b) => a.start_time.localeCompare(b.start_time));

    // If none found (either date has none or time-of-day filter had none), find alternatives
    const alternativeSlots: AvailableSlotOption[] = [];
    if (matchingSlots.length === 0) {
      const sameDayAllTimes: AvailableSlotOption[] = [];
      const upcomingDays: AvailableSlotOption[] = [];

      for (const slot of this.state.availability_slots) {
        const provider = matchingProviders.find((p) => p.id === slot.provider_id);
        if (!provider) continue;
        if (!this.slotFitsAndNoOverlap(slot, service)) continue;
        const opt = this.buildSlotOption(slot, provider, service);
        if (slot.slot_date === requestedDate) {
          sameDayAllTimes.push(opt);
        } else if (slot.slot_date > requestedDate) {
          upcomingDays.push(opt);
        }
      }

      sameDayAllTimes.sort((a, b) => a.start_time.localeCompare(b.start_time));
      upcomingDays.sort((a, b) =>
        a.slot_date === b.slot_date
          ? a.start_time.localeCompare(b.start_time)
          : a.slot_date.localeCompare(b.slot_date)
      );

      alternativeSlots.push(...sameDayAllTimes.slice(0, 4), ...upcomingDays.slice(0, 4));
    }

    return {
      requestedDate,
      service,
      slots: matchingSlots,
      alternativeSlots: alternativeSlots.slice(0, 6),
    };
  }

  async createBooking(input: CreateBookingInput): Promise<BookingWithDetails> {
    return this.withLock(() => {
      if (this.purgeExpiredHoldsSync() > 0) {
        this.save();
      }
      if (!input.full_name?.trim() || input.full_name.trim().length < 2) {
        throw new DomainError('MISSING_CUSTOMER_INFO', 'Please provide your full name (at least 2 characters).');
      }
      if (!input.email || !isValidEmail(input.email)) {
        throw new DomainError('INVALID_EMAIL', 'Please provide a valid email address.');
      }
      if (!input.phone || !isValidPhone(input.phone)) {
        throw new DomainError('INVALID_PHONE', 'Please provide a valid phone number (at least 7 digits).');
      }
      if (!isValidIsoDate(input.appointment_date)) {
        throw new DomainError('INVALID_DATE', 'Invalid appointment date format.');
      }

      const startTime = normalizeTimeHHMM(input.start_time);
      if (!startTime) {
        throw new DomainError('INVALID_TIME', 'Invalid appointment start time.');
      }
      if (isPastDateTime(input.appointment_date, startTime)) {
        throw new DomainError('PAST_APPOINTMENT', 'Cannot book an appointment in the past.');
      }

      const service = this.state.services.find((s) => s.id === input.service_id && s.is_active);
      if (!service) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Selected service is not available.', 404);
      }

      const provider = this.state.providers.find(
        (p) => p.id === input.provider_id && p.service_id === service.id && p.is_active
      );
      if (!provider) {
        throw new DomainError('PROVIDER_NOT_FOUND', 'Selected provider does not match the service.', 404);
      }

      let matchedHold: SlotHold | undefined;
      if (input.hold_id) {
        matchedHold = (this.state.slot_holds || []).find((h) => h.id === input.hold_id);
        if (!matchedHold) {
          throw new DomainError('HOLD_NOT_FOUND', 'Temporary slot hold was not found.', 404);
        }
        if (matchedHold.status === 'expired') {
          throw new DomainError(
            'HOLD_EXPIRED',
            'Your temporary slot hold expired. Please select a new available slot.',
            409
          );
        }
        if (matchedHold.status === 'released') {
          throw new DomainError(
            'HOLD_RELEASED',
            'This slot hold was released because verification or payment was not completed.',
            409
          );
        }
        if (matchedHold.status === 'converted') {
          throw new DomainError('HOLD_ALREADY_USED', 'This slot hold has already been confirmed.', 409);
        }
        if (
          matchedHold.provider_id !== provider.id ||
          matchedHold.service_id !== service.id ||
          matchedHold.appointment_date !== input.appointment_date ||
          normalizeTimeHHMM(matchedHold.start_time) !== startTime ||
          (input.slot_id && matchedHold.slot_id !== input.slot_id)
        ) {
          throw new DomainError('HOLD_MISMATCH', 'Slot hold does not match booking details.', 409);
        }
      }

      // Immediate availability recheck right before booking
      const slot = input.slot_id
        ? this.state.availability_slots.find((s) => s.id === input.slot_id)
        : this.state.availability_slots.find(
            (s) =>
              s.provider_id === provider.id &&
              s.slot_date === input.appointment_date &&
              normalizeTimeHHMM(s.start_time) === startTime
          );

      if (!slot) {
        throw new DomainError('SLOT_NOT_FOUND', 'Requested time slot does not exist.', 404);
      }
      if (
        slot.provider_id !== provider.id ||
        slot.slot_date !== input.appointment_date ||
        normalizeTimeHHMM(slot.start_time) !== startTime
      ) {
        throw new DomainError('SLOT_MISMATCH', 'Slot does not match requested provider, date, or time.', 400);
      }
      if (slot.status !== 'available') {
        throw new DomainError('SLOT_UNAVAILABLE', 'This time slot was just taken or blocked. Please choose another slot.', 409);
      }
      if (this.hasActiveHoldConflict(slot, service, matchedHold?.id)) {
        throw new DomainError(
          'SLOT_HELD',
          'This slot is currently being held by another patient checkout. Please choose another time.',
          409
        );
      }

      const endTime = addMinutesToTime(startTime, service.duration_minutes);
      if (timeToMinutes(slot.end_time) < timeToMinutes(endTime)) {
        throw new DomainError('DURATION_EXCEEDS_SLOT', 'Slot window is shorter than service duration.', 400);
      }

      // Upsert customer
      const cleanEmail = input.email.trim().toLowerCase();
      let customer = this.state.customers.find((c) => c.email.toLowerCase() === cleanEmail);
      if (!customer) {
        customer = {
          id: crypto.randomUUID(),
          full_name: input.full_name.trim(),
          email: cleanEmail,
          phone: input.phone.trim(),
          created_at: new Date().toISOString(),
        };
        this.state.customers.push(customer);
      } else {
        customer.full_name = input.full_name.trim();
        customer.phone = input.phone.trim();
      }

      // Duplicate booking check
      const duplicate = this.state.bookings.some(
        (b) =>
          b.customer_id === customer.id &&
          b.service_id === service.id &&
          b.appointment_date === input.appointment_date &&
          normalizeTimeHHMM(b.start_time) === startTime &&
          b.status === 'confirmed'
      );
      if (duplicate) {
        throw new DomainError(
          'DUPLICATE_BOOKING',
          'You already have a confirmed booking for this service at that date and time.',
          409
        );
      }

      // Overlap protection
      const overlaps = this.state.bookings.some(
        (b) =>
          b.provider_id === provider.id &&
          b.appointment_date === input.appointment_date &&
          b.status === 'confirmed' &&
          timeRangesOverlap(b.start_time, b.end_time, startTime, endTime)
      );
      if (overlaps) {
        throw new DomainError(
          'SLOT_OVERLAP',
          'Provider already has an overlapping confirmed appointment.',
          409
        );
      }

      let ref = generateBookingReference();
      while (this.state.bookings.some((b) => b.booking_reference === ref)) {
        ref = generateBookingReference();
      }

      slot.status = 'booked';
      if (matchedHold) {
        matchedHold.status = 'converted';
      }
      for (const h of this.state.slot_holds || []) {
        if (h.status === 'active' && h.slot_id === slot.id) {
          h.status = 'converted';
        }
      }

      const booking: Booking = {
        id: crypto.randomUUID(),
        booking_reference: ref,
        customer_id: customer.id,
        service_id: service.id,
        provider_id: provider.id,
        appointment_date: input.appointment_date,
        start_time: startTime,
        end_time: endTime,
        status: 'confirmed',
        created_at: new Date().toISOString(),
      };
      this.state.bookings.push(booking);
      this.save();

      return this.hydrateBooking(booking);
    });
  }

  async lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<BookingWithDetails[]> {
    const ref = query.bookingReference?.trim().toUpperCase();
    const contact = query.contact?.trim().toLowerCase();

    if (!ref && !contact) {
      throw new DomainError('MISSING_QUERY', 'Provide a booking reference or email/phone.');
    }

    if (ref) {
      const found = this.state.bookings.filter((b) => b.booking_reference.toUpperCase() === ref);
      if (found.length === 0) {
        throw new DomainError('BOOKING_NOT_FOUND', `No booking found with reference "${ref}".`, 404);
      }
      return found.map((b) => this.hydrateBooking(b));
    }

    const contactDigits = contact!.replace(/\D/g, '');
    const matchingCustomerIds = new Set(
      this.state.customers
        .filter((c) => {
          const emailMatch = c.email.toLowerCase() === contact;
          const phoneMatch =
            contactDigits.length >= 7 && c.phone.replace(/\D/g, '').includes(contactDigits);
          return emailMatch || phoneMatch;
        })
        .map((c) => c.id)
    );

    const bookings = this.state.bookings
      .filter((b) => matchingCustomerIds.has(b.customer_id))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    return bookings.map((b) => this.hydrateBooking(b));
  }

  async rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails> {
    return this.withLock(() => {
      const ref = input.booking_reference.trim().toUpperCase();
      const booking = this.state.bookings.find((b) => b.booking_reference.toUpperCase() === ref);
      if (!booking) {
        throw new DomainError('BOOKING_NOT_FOUND', `Booking "${ref}" was not found.`, 404);
      }
      if (booking.status === 'cancelled') {
        throw new DomainError('BOOKING_CANCELLED', 'Cancelled appointments cannot be rescheduled.');
      }
      if (!isValidIsoDate(input.appointment_date)) {
        throw new DomainError('INVALID_DATE', 'Invalid target date format.');
      }

      const startTime = normalizeTimeHHMM(input.start_time);
      if (!startTime) {
        throw new DomainError('INVALID_TIME', 'Invalid target start time.');
      }
      if (isPastDateTime(input.appointment_date, startTime)) {
        throw new DomainError('PAST_APPOINTMENT', 'Cannot reschedule to a past date or time.');
      }

      const service = this.state.services.find((s) => s.id === booking.service_id);
      if (!service) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Associated service no longer exists.', 404);
      }

      const targetProviderId = input.provider_id || booking.provider_id;
      const provider = this.state.providers.find(
        (p) => p.id === targetProviderId && p.service_id === service.id && p.is_active
      );
      if (!provider) {
        throw new DomainError('PROVIDER_NOT_FOUND', 'Target provider cannot perform this service.', 404);
      }

      const newSlot = input.slot_id
        ? this.state.availability_slots.find((s) => s.id === input.slot_id)
        : this.state.availability_slots.find(
            (s) =>
              s.provider_id === targetProviderId &&
              s.slot_date === input.appointment_date &&
              normalizeTimeHHMM(s.start_time) === startTime
          );

      if (!newSlot || !this.slotFitsAndNoOverlap(newSlot, service, booking.id)) {
        throw new DomainError('SLOT_UNAVAILABLE', 'Selected reschedule slot is unavailable.', 409);
      }

      // Free old slot
      const oldSlot = this.state.availability_slots.find(
        (s) =>
          s.provider_id === booking.provider_id &&
          s.slot_date === booking.appointment_date &&
          normalizeTimeHHMM(s.start_time) === normalizeTimeHHMM(booking.start_time) &&
          s.status === 'booked'
      );
      if (oldSlot) {
        oldSlot.status = 'available';
      }

      // Occupy new slot
      newSlot.status = 'booked';
      booking.provider_id = targetProviderId;
      booking.appointment_date = input.appointment_date;
      booking.start_time = startTime;
      booking.end_time = addMinutesToTime(startTime, service.duration_minutes);
      booking.status = 'confirmed';

      this.save();
      return this.hydrateBooking(booking);
    });
  }

  async cancelBooking(bookingReference: string): Promise<BookingWithDetails> {
    return this.withLock(() => {
      const ref = bookingReference.trim().toUpperCase();
      const booking = this.state.bookings.find((b) => b.booking_reference.toUpperCase() === ref);
      if (!booking) {
        throw new DomainError('BOOKING_NOT_FOUND', `Booking "${ref}" was not found.`, 404);
      }
      if (booking.status === 'cancelled') {
        throw new DomainError('ALREADY_CANCELLED', `Booking "${ref}" is already cancelled.`);
      }

      booking.status = 'cancelled';

      const slot = this.state.availability_slots.find(
        (s) =>
          s.provider_id === booking.provider_id &&
          s.slot_date === booking.appointment_date &&
          normalizeTimeHHMM(s.start_time) === normalizeTimeHHMM(booking.start_time) &&
          s.status === 'booked'
      );
      if (slot) {
        slot.status = 'available';
      }

      this.save();
      return this.hydrateBooking(booking);
    });
  }

  async getAdminDashboard(clinicId?: string): Promise<{
    stats: AdminStats;
    bookings: BookingWithDetails[];
    slots: Array<AvailabilitySlot & { provider_name: string; service_name: string }>;
    providers: Provider[];
    services: Service[];
  }> {
    const today = getTodayIso();
    const targetClinic = clinicId || DEFAULT_CLINIC_ID;
    const matchClinic = (c?: string) => targetClinic === '*' || (c || DEFAULT_CLINIC_ID) === targetClinic;

    const clinicServices = this.state.services.filter((s) => matchClinic(s.clinic_id));
    const clinicProviders = this.state.providers.filter((p) => matchClinic(p.clinic_id));
    const providerIds = new Set(clinicProviders.map((p) => p.id));

    const bookings = this.state.bookings
      .filter((b) => providerIds.has(b.provider_id))
      .map((b) => this.hydrateBooking(b))
      .sort((a, b) =>
        a.appointment_date === b.appointment_date
          ? a.start_time.localeCompare(b.start_time)
          : b.appointment_date.localeCompare(a.appointment_date)
      );

    const stats: AdminStats = {
      total: bookings.length,
      confirmed: bookings.filter((b) => b.status === 'confirmed').length,
      completed: bookings.filter((b) => b.status === 'completed').length,
      cancelled: bookings.filter((b) => b.status === 'cancelled').length,
      upcoming: bookings.filter((b) => b.status === 'confirmed' && b.appointment_date >= today).length,
      today: bookings.filter((b) => b.status !== 'cancelled' && b.appointment_date === today).length,
    };

    const slots = this.state.availability_slots
      .filter((slot) => providerIds.has(slot.provider_id))
      .map((slot) => {
        const provider = clinicProviders.find((p) => p.id === slot.provider_id);
        const service = provider
          ? clinicServices.find((s) => s.id === provider.service_id)
          : undefined;
        return {
          ...slot,
          provider_name: provider?.provider_name || 'Unknown Provider',
          service_name: service?.service_name || 'Unknown Service',
        };
      })
      .sort((a, b) =>
        a.slot_date === b.slot_date
          ? a.start_time.localeCompare(b.start_time)
          : a.slot_date.localeCompare(b.slot_date)
      );

    return {
      stats,
      bookings,
      slots,
      providers: clinicProviders,
      services: clinicServices,
    };
  }

  async updateSlotStatus(slotId: string, status: SlotStatus): Promise<AvailabilitySlot> {
    return this.withLock(() => {
      const slot = this.state.availability_slots.find((s) => s.id === slotId);
      if (!slot) {
        throw new DomainError('SLOT_NOT_FOUND', 'Availability slot not found.', 404);
      }
      if (slot.status === 'booked' && status !== 'booked') {
        throw new DomainError(
          'SLOT_BOOKED',
          'Cannot modify a booked slot directly. Cancel or reschedule the appointment instead.',
          409
        );
      }
      slot.status = status;
      this.save();
      return { ...slot };
    });
  }

  async createSlot(input: {
    provider_id: string;
    slot_date: string;
    start_time: string;
    end_time: string;
  }): Promise<AvailabilitySlot> {
    return this.withLock(() => {
      if (!isValidIsoDate(input.slot_date)) {
        throw new DomainError('INVALID_DATE', 'Invalid slot date format.');
      }
      const startTime = normalizeTimeHHMM(input.start_time);
      const endTime = normalizeTimeHHMM(input.end_time);
      if (!startTime || !endTime || timeToMinutes(endTime) <= timeToMinutes(startTime)) {
        throw new DomainError('INVALID_TIME', 'End time must be after start time.');
      }
      if (isPastDateTime(input.slot_date, startTime)) {
        throw new DomainError('PAST_APPOINTMENT', 'Cannot create availability slots in the past.');
      }

      const provider = this.state.providers.find((p) => p.id === input.provider_id);
      if (!provider) {
        throw new DomainError('PROVIDER_NOT_FOUND', 'Provider not found.', 404);
      }

      const overlaps = this.state.availability_slots.some(
        (s) =>
          s.provider_id === input.provider_id &&
          s.slot_date === input.slot_date &&
          timeRangesOverlap(s.start_time, s.end_time, startTime, endTime)
      );
      if (overlaps) {
        throw new DomainError('SLOT_OVERLAP', 'This slot overlaps an existing slot for the provider.', 409);
      }

      const slot: AvailabilitySlot = {
        id: crypto.randomUUID(),
        provider_id: input.provider_id,
        slot_date: input.slot_date,
        start_time: startTime,
        end_time: endTime,
        status: 'available',
      };
      this.state.availability_slots.push(slot);
      this.save();
      return { ...slot };
    });
  }

  async createService(input: {
    clinic_id?: string;
    service_name: string;
    description: string;
    duration_minutes: number;
  }): Promise<Service> {
    return this.withLock(() => {
      const targetClinic = input.clinic_id || DEFAULT_CLINIC_ID;
      const name = input.service_name.trim();
      if (name.length < 2) {
        throw new DomainError('INVALID_SERVICE', 'Service name must be at least 2 characters.');
      }
      if (!Number.isFinite(input.duration_minutes) || input.duration_minutes < 10 || input.duration_minutes > 240) {
        throw new DomainError('INVALID_DURATION', 'Duration must be between 10 and 240 minutes.');
      }
      if (
        this.state.services.some(
          (s) =>
            (s.clinic_id || DEFAULT_CLINIC_ID) === targetClinic &&
            s.service_name.toLowerCase() === name.toLowerCase()
        )
      ) {
        throw new DomainError('DUPLICATE_SERVICE', `Service "${name}" already exists.`, 409);
      }

      const service: Service = {
        id: crypto.randomUUID(),
        clinic_id: targetClinic,
        service_name: name,
        description: input.description.trim() || `${name} clinic consultation`,
        duration_minutes: Math.round(input.duration_minutes),
        is_active: true,
        category: 'Clinic',
      };
      this.state.services.push(service);
      this.save();
      return { ...service };
    });
  }

  async toggleServiceActive(serviceId: string, isActive: boolean): Promise<Service> {
    return this.withLock(() => {
      const svc = this.state.services.find((s) => s.id === serviceId);
      if (!svc) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Service not found.', 404);
      }
      svc.is_active = isActive;
      this.save();
      return { ...svc };
    });
  }

  async createProvider(input: {
    provider_name: string;
    service_id: string;
  }): Promise<Provider> {
    return this.withLock(() => {
      const name = input.provider_name.trim();
      if (name.length < 2) {
        throw new DomainError('INVALID_PROVIDER', 'Doctor/provider name must be at least 2 characters.');
      }
      const svc = this.state.services.find((s) => s.id === input.service_id);
      if (!svc) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Selected service not found.', 404);
      }
      const dup = this.state.providers.some(
        (p) =>
          p.provider_name.toLowerCase() === name.toLowerCase() &&
          p.service_id === input.service_id
      );
      if (dup) {
        throw new DomainError(
          'DUPLICATE_PROVIDER',
          `${name} is already assigned to ${svc.service_name}.`,
          409
        );
      }

      const provider: Provider = {
        id: crypto.randomUUID(),
        clinic_id: svc.clinic_id || DEFAULT_CLINIC_ID,
        provider_name: name,
        service_id: input.service_id,
        is_active: true,
      };
      this.state.providers.push(provider);
      this.save();
      return { ...provider };
    });
  }

  async toggleProviderActive(providerId: string, isActive: boolean): Promise<Provider> {
    return this.withLock(() => {
      const prov = this.state.providers.find((p) => p.id === providerId);
      if (!prov) {
        throw new DomainError('PROVIDER_NOT_FOUND', 'Provider not found.', 404);
      }
      prov.is_active = isActive;
      this.save();
      return { ...prov };
    });
  }

  async adminUpdateBookingStatus(
    bookingReference: string,
    status: 'completed' | 'cancelled'
  ): Promise<BookingWithDetails> {
    if (status === 'cancelled') {
      return this.cancelBooking(bookingReference);
    }
    return this.withLock(() => {
      const ref = bookingReference.trim().toUpperCase();
      const booking = this.state.bookings.find((b) => b.booking_reference.toUpperCase() === ref);
      if (!booking) {
        throw new DomainError('BOOKING_NOT_FOUND', `Booking "${ref}" was not found.`, 404);
      }
      if (booking.status === 'cancelled') {
        throw new DomainError('BOOKING_CANCELLED', 'Cancelled bookings cannot be marked completed.');
      }
      booking.status = 'completed';
      this.save();
      return this.hydrateBooking(booking);
    });
  }

  async holdSlot(input: HoldSlotRepoInput): Promise<SlotHold> {
    return this.withLock(() => {
      this.purgeExpiredHoldsSync();

      if (!isValidIsoDate(input.appointment_date)) {
        throw new DomainError('INVALID_DATE', 'Invalid appointment date format.');
      }
      const startTime = normalizeTimeHHMM(input.start_time);
      if (!startTime) {
        throw new DomainError('INVALID_TIME', 'Invalid appointment start time.');
      }
      if (isPastDateTime(input.appointment_date, startTime)) {
        throw new DomainError('PAST_APPOINTMENT', 'Cannot hold an appointment slot in the past.');
      }

      const service = this.state.services.find((s) => s.id === input.service_id && s.is_active);
      if (!service) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Selected service is not available.', 404);
      }
      const provider = this.state.providers.find(
        (p) => p.id === input.provider_id && p.service_id === service.id && p.is_active
      );
      if (!provider) {
        throw new DomainError('PROVIDER_NOT_FOUND', 'Selected doctor is not available.', 404);
      }

      const slot = input.slot_id
        ? this.state.availability_slots.find((s) => s.id === input.slot_id)
        : this.state.availability_slots.find(
            (s) =>
              s.provider_id === provider.id &&
              s.slot_date === input.appointment_date &&
              normalizeTimeHHMM(s.start_time) === startTime
          );

      if (!slot) {
        throw new DomainError('SLOT_NOT_FOUND', 'Requested time slot does not exist.', 404);
      }
      if (
        slot.provider_id !== provider.id ||
        slot.slot_date !== input.appointment_date ||
        normalizeTimeHHMM(slot.start_time) !== startTime
      ) {
        throw new DomainError('SLOT_MISMATCH', 'Slot does not match provider, date, or time.', 400);
      }
      if (!this.slotFitsAndNoOverlap(slot, service)) {
        throw new DomainError(
          'SLOT_UNAVAILABLE',
          'This slot is already booked, blocked, or held by another patient.',
          409
        );
      }

      const ttlSeconds = Math.max(1, Number(input.ttl_seconds ?? 300));
      const now = Date.now();
      const hold: SlotHold = {
        id: crypto.randomUUID(),
        slot_id: slot.id,
        provider_id: provider.id,
        service_id: service.id,
        appointment_date: slot.slot_date,
        start_time: startTime,
        end_time: addMinutesToTime(startTime, service.duration_minutes),
        status: 'active',
        session_id: input.session_id,
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + ttlSeconds * 1000).toISOString(),
      };

      if (!this.state.slot_holds) {
        this.state.slot_holds = [];
      }
      this.state.slot_holds.push(hold);
      this.save();
      return { ...hold };
    });
  }

  async releaseHold(holdId: string): Promise<SlotHold | null> {
    return this.withLock(() => {
      this.purgeExpiredHoldsSync();
      const hold = (this.state.slot_holds || []).find((h) => h.id === holdId);
      if (!hold) return null;
      if (hold.status === 'active') {
        hold.status = 'released';
        this.save();
      }
      return { ...hold };
    });
  }

  async getHold(holdId: string): Promise<SlotHold | null> {
    return this.withLock(() => {
      if (this.purgeExpiredHoldsSync() > 0) {
        this.save();
      }
      const hold = (this.state.slot_holds || []).find((h) => h.id === holdId);
      return hold ? { ...hold } : null;
    });
  }

  async purgeExpiredHolds(): Promise<number> {
    return this.withLock(() => {
      const count = this.purgeExpiredHoldsSync();
      if (count > 0) this.save();
      return count;
    });
  }

  async findOrCreateCustomer(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<{ id: string; full_name: string; email: string; phone: string; created: boolean }> {
    return this.withLock(() => {
      if (!input.full_name?.trim() || input.full_name.trim().length < 2) {
        throw new DomainError('MISSING_CUSTOMER_INFO', 'Please provide your full name.');
      }
      if (!input.email || !isValidEmail(input.email)) {
        throw new DomainError('INVALID_EMAIL', 'Please provide a valid email address.');
      }
      if (!input.phone || !isValidPhone(input.phone)) {
        throw new DomainError('INVALID_PHONE', 'Please provide a valid phone number.');
      }
      const cleanEmail = input.email.trim().toLowerCase();
      const existing = this.state.customers.find((c) => c.email.toLowerCase() === cleanEmail);
      if (existing) {
        existing.full_name = input.full_name.trim();
        existing.phone = input.phone.trim();
        this.save();
        return {
          id: existing.id,
          full_name: existing.full_name,
          email: existing.email,
          phone: existing.phone,
          created: false,
        };
      }
      const customer: Customer = {
        id: crypto.randomUUID(),
        full_name: input.full_name.trim(),
        email: cleanEmail,
        phone: input.phone.trim(),
        created_at: new Date().toISOString(),
      };
      this.state.customers.push(customer);
      this.save();
      return {
        id: customer.id,
        full_name: customer.full_name,
        email: customer.email,
        phone: customer.phone,
        created: true,
      };
    });
  }

  async getEntityClinicId(
    entityType: 'slot' | 'service' | 'provider' | 'booking',
    idOrRef: string
  ): Promise<string | null> {
    if (entityType === 'service') {
      const s = this.state.services.find((x) => x.id === idOrRef);
      return s ? s.clinic_id || DEFAULT_CLINIC_ID : null;
    }
    if (entityType === 'provider') {
      const p = this.state.providers.find((x) => x.id === idOrRef);
      return p ? p.clinic_id || DEFAULT_CLINIC_ID : null;
    }
    if (entityType === 'slot') {
      const sl = this.state.availability_slots.find((x) => x.id === idOrRef);
      if (!sl) return null;
      const p = this.state.providers.find((x) => x.id === sl.provider_id);
      return p ? p.clinic_id || DEFAULT_CLINIC_ID : DEFAULT_CLINIC_ID;
    }
    const ref = idOrRef.trim().toUpperCase();
    const b = this.state.bookings.find((x) => x.booking_reference.toUpperCase() === ref);
    if (!b) return null;
    const p = this.state.providers.find((x) => x.id === b.provider_id);
    return p ? p.clinic_id || DEFAULT_CLINIC_ID : DEFAULT_CLINIC_ID;
  }

  async getAllBookings(): Promise<BookingWithDetails[]> {
    return this.state.bookings.map((b) => {
      const hydrated = this.hydrateBooking(b);
      return {
        ...hydrated,
        service: {
          ...hydrated.service,
          clinic_id: hydrated.service.clinic_id || DEFAULT_CLINIC_ID,
        },
        provider: {
          ...hydrated.provider,
          clinic_id: hydrated.provider.clinic_id || DEFAULT_CLINIC_ID,
        },
      };
    });
  }
}
