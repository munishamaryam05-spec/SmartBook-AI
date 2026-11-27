import crypto from 'node:crypto';
import type {
  AvailabilityResult,
  AvailableSlotOption,
  BookingWithDetails,
  ClinicIntegrationAdapterInfo,
  Customer,
  Provider,
  Service,
  SlotHold,
} from '../../shared/types';
import {
  addDaysIso,
  addMinutesToTime,
  getTodayIso,
  isPastDateTime,
  isValidEmail,
  isValidIsoDate,
  isValidPhone,
  matchesTimeOfDay,
  normalizeTimeHHMM,
  timeRangesOverlap,
} from '../lib/time';
import {
  DomainError,
  type BookingRepository,
  type CreateBookingInput,
  type RescheduleBookingInput,
} from '../repositories/types';
import type {
  ClinicIntegrationAdapter,
  HoldSlotInput,
  PatientRecordSummary,
} from './types';

interface FhirAppointmentResource {
  resourceType: 'Appointment';
  id: string;
  identifier: string;
  status: 'booked' | 'cancelled';
  serviceId: string;
  practitionerId: string;
  date: string;
  startTime: string;
  endTime: string;
  patient: Customer;
  createdAt: string;
}

/**
 * HL7 FHIR R4 / External Clinic REST Adapter implementing ClinicIntegrationAdapter.
 * Connects to an external FHIR_BASE_URL when configured, or operates an isolated
 * in-memory FHIR R4 Appointment/Slot/Patient sandbox for plug-and-play portability tests.
 */
export class FhirRestAdapter implements ClinicIntegrationAdapter {
  readonly id = 'fhir-rest' as const;
  readonly info: ClinicIntegrationAdapterInfo;

  private appointments = new Map<string, FhirAppointmentResource>();
  private holds = new Map<string, SlotHold>();
  private patients = new Map<string, Customer>();

  constructor(
    private catalogRepo: BookingRepository,
    private fhirBaseUrl = ''
  ) {
    const isLive = Boolean(fhirBaseUrl);
    this.info = {
      id: 'fhir-rest',
      name: 'FHIR R4 / External Clinic REST Adapter',
      mode: isLive ? 'live' : 'sandbox',
      description: isLive
        ? `Connected FHIR R4 server (${fhirBaseUrl})`
        : 'Simulated FHIR R4 Patient/Slot/Appointment REST clinic server',
    };
  }

  private get isLive(): boolean {
    return Boolean(this.fhirBaseUrl);
  }

  private purgeExpiredHolds(nowMs = Date.now()): void {
    for (const hold of this.holds.values()) {
      if (hold.status === 'active' && new Date(hold.expires_at).getTime() <= nowMs) {
        hold.status = 'expired';
      }
    }
  }

  private hasConflict(
    practitionerId: string,
    date: string,
    startTime: string,
    endTime: string,
    excludeHoldId?: string,
    excludeRef?: string
  ): boolean {
    for (const appt of this.appointments.values()) {
      if (
        appt.status === 'booked' &&
        appt.identifier !== excludeRef &&
        appt.practitionerId === practitionerId &&
        appt.date === date &&
        timeRangesOverlap(appt.startTime, appt.endTime, startTime, endTime)
      ) {
        return true;
      }
    }
    for (const hold of this.holds.values()) {
      if (
        hold.status === 'active' &&
        hold.id !== excludeHoldId &&
        hold.provider_id === practitionerId &&
        hold.appointment_date === date &&
        timeRangesOverlap(hold.start_time, hold.end_time, startTime, endTime)
      ) {
        return true;
      }
    }
    return false;
  }

  async listServices(): Promise<{ services: Service[]; providers: Provider[] }> {
    return this.catalogRepo.listServices();
  }

  async getAvailableSlots(params: {
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult> {
    this.purgeExpiredHolds();
    const requestedDate = params.date || addDaysIso(getTodayIso(), 1);
    if (!isValidIsoDate(requestedDate)) {
      throw new DomainError('INVALID_DATE', `Invalid date format "${requestedDate}".`);
    }
    if (requestedDate < getTodayIso()) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot check past dates.');
    }

    const { services, providers } = await this.listServices();
    const service = params.serviceId ? services.find((s) => s.id === params.serviceId) : services[0];
    if (!service) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Service not found.', 404);
    }

    const matchingProviders = providers.filter(
      (p) => p.service_id === service.id && (!params.providerId || p.id === params.providerId)
    );
    const candidateTimes = ['09:30', '11:30', '14:30', '16:30'];

    const collectForDate = (date: string): AvailableSlotOption[] => {
      const list: AvailableSlotOption[] = [];
      for (const provider of matchingProviders) {
        for (const startTime of candidateTimes) {
          if (isPastDateTime(date, startTime)) continue;
          const endTime = addMinutesToTime(startTime, service.duration_minutes);
          if (this.hasConflict(provider.id, date, startTime, endTime)) continue;
          list.push({
            slot_id: `fhir-slot-${provider.id.slice(-4)}-${date}-${startTime.replace(':', '')}`,
            provider_id: provider.id,
            provider_name: provider.provider_name,
            service_id: service.id,
            service_name: service.service_name,
            duration_minutes: service.duration_minutes,
            slot_date: date,
            start_time: startTime,
            end_time: endTime,
          });
        }
      }
      return list;
    };

    const allOnDate = collectForDate(requestedDate);
    const slots = allOnDate.filter((s) => matchesTimeOfDay(s.start_time, params.timeOfDay));
    const alternativeSlots =
      slots.length === 0
        ? [...allOnDate.slice(0, 3), ...collectForDate(addDaysIso(requestedDate, 1)).slice(0, 3)].slice(0, 6)
        : [];

    return {
      requestedDate,
      service,
      slots,
      alternativeSlots,
    };
  }

  async holdSlot(input: HoldSlotInput): Promise<SlotHold> {
    this.purgeExpiredHolds();
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_HOLD_INPUT', 'Invalid FHIR slot hold input.');
    }
    if (isPastDateTime(input.appointment_date, startTime)) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot hold a past slot.');
    }
    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === input.service_id);
    const provider = providers.find((p) => p.id === input.provider_id && p.service_id === input.service_id);
    if (!service || !provider) {
      throw new DomainError('NOT_FOUND', 'Service or practitioner not found in FHIR catalog.', 404);
    }
    const endTime = addMinutesToTime(startTime, service.duration_minutes);
    if (this.hasConflict(provider.id, input.appointment_date, startTime, endTime)) {
      throw new DomainError('SLOT_UNAVAILABLE', 'FHIR Slot is busy or already held.', 409);
    }

    const now = Date.now();
    const ttlSeconds = Math.max(1, Number(input.ttl_seconds ?? 300));
    const hold: SlotHold = {
      id: `fhir-hold-${crypto.randomUUID()}`,
      slot_id:
        input.slot_id ||
        `fhir-slot-${provider.id.slice(-4)}-${input.appointment_date}-${startTime.replace(':', '')}`,
      provider_id: provider.id,
      service_id: service.id,
      appointment_date: input.appointment_date,
      start_time: startTime,
      end_time: endTime,
      status: 'active',
      session_id: input.session_id,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttlSeconds * 1000).toISOString(),
    };
    this.holds.set(hold.id, hold);
    return { ...hold };
  }

  async releaseHold(holdId: string): Promise<SlotHold | null> {
    this.purgeExpiredHolds();
    const hold = this.holds.get(holdId);
    if (!hold) return null;
    if (hold.status === 'active') hold.status = 'released';
    return { ...hold };
  }

  async findOrCreatePatient(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<PatientRecordSummary> {
    if (!input.full_name?.trim() || !isValidEmail(input.email) || !isValidPhone(input.phone)) {
      throw new DomainError('INVALID_PATIENT', 'Valid patient name, email, and phone required.');
    }
    const cleanEmail = input.email.trim().toLowerCase();
    const existing = this.patients.get(cleanEmail);
    if (existing) {
      existing.full_name = input.full_name.trim();
      existing.phone = input.phone.trim();
      return {
        id: existing.id,
        full_name: existing.full_name,
        email: existing.email,
        phone: existing.phone,
        created: false,
      };
    }

    const patient: Customer = {
      id: `fhir-patient-${crypto.randomUUID()}`,
      full_name: input.full_name.trim(),
      email: cleanEmail,
      phone: input.phone.trim(),
      created_at: new Date().toISOString(),
    };
    this.patients.set(cleanEmail, patient);
    return {
      id: patient.id,
      full_name: patient.full_name,
      email: patient.email,
      phone: patient.phone,
      created: true,
    };
  }

  async confirmBooking(input: CreateBookingInput): Promise<BookingWithDetails> {
    this.purgeExpiredHolds();
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_INPUT', 'Valid date and time required.');
    }
    if (input.hold_id) {
      const hold = this.holds.get(input.hold_id);
      if (!hold) throw new DomainError('HOLD_NOT_FOUND', 'FHIR slot hold not found.', 404);
      if (hold.status === 'expired') throw new DomainError('HOLD_EXPIRED', 'FHIR slot hold expired.', 409);
      if (hold.status === 'released') throw new DomainError('HOLD_RELEASED', 'FHIR slot hold released.', 409);
      if (hold.status === 'converted') throw new DomainError('HOLD_ALREADY_USED', 'FHIR slot hold already used.', 409);
    }

    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === input.service_id);
    const provider = providers.find((p) => p.id === input.provider_id && p.service_id === input.service_id);
    if (!service || !provider) {
      throw new DomainError('NOT_FOUND', 'Service or practitioner not found.', 404);
    }

    const endTime = addMinutesToTime(startTime, service.duration_minutes);
    if (this.hasConflict(provider.id, input.appointment_date, startTime, endTime, input.hold_id)) {
      throw new DomainError('SLOT_UNAVAILABLE', 'FHIR slot is no longer available.', 409);
    }

    const patient = await this.findOrCreatePatient({
      full_name: input.full_name,
      email: input.email,
      phone: input.phone,
    });

    const ref = `FH-${crypto.randomInt(1000, 9999)}`;
    let fhirId = `appt-${crypto.randomUUID().slice(0, 8)}`;

    if (this.isLive) {
      const resp = await fetch(`${this.fhirBaseUrl.replace(/\/$/, '')}/Appointment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/fhir+json' },
        body: JSON.stringify({
          resourceType: 'Appointment',
          status: 'booked',
          description: `${service.service_name} (${ref})`,
          start: `${input.appointment_date}T${startTime}:00+05:30`,
          end: `${input.appointment_date}T${endTime}:00+05:30`,
        }),
      });
      if (!resp.ok) {
        throw new DomainError('FHIR_REST_ERROR', 'External FHIR server rejected Appointment.', 502);
      }
      const created = (await resp.json()) as { id?: string };
      if (created.id) fhirId = created.id;
    }

    if (input.hold_id) {
      const hold = this.holds.get(input.hold_id);
      if (hold) hold.status = 'converted';
    }

    const appt: FhirAppointmentResource = {
      resourceType: 'Appointment',
      id: fhirId,
      identifier: ref,
      status: 'booked',
      serviceId: service.id,
      practitionerId: provider.id,
      date: input.appointment_date,
      startTime,
      endTime,
      patient: {
        id: patient.id,
        full_name: patient.full_name,
        email: patient.email,
        phone: patient.phone,
        created_at: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
    };
    this.appointments.set(ref, appt);

    return {
      id: appt.id,
      booking_reference: ref,
      customer_id: patient.id,
      service_id: service.id,
      provider_id: provider.id,
      appointment_date: appt.date,
      start_time: appt.startTime,
      end_time: appt.endTime,
      status: 'confirmed',
      created_at: appt.createdAt,
      customer: appt.patient,
      service,
      provider,
    };
  }

  async rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails> {
    const ref = input.booking_reference.trim().toUpperCase();
    const appt = this.appointments.get(ref);
    if (!appt) {
      throw new DomainError('BOOKING_NOT_FOUND', `FHIR appointment "${ref}" not found.`, 404);
    }
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_INPUT', 'Invalid new date or time.');
    }
    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === appt.serviceId)!;
    const provider = providers.find((p) => p.id === (input.provider_id || appt.practitionerId))!;
    const endTime = addMinutesToTime(startTime, service.duration_minutes);

    if (this.hasConflict(provider.id, input.appointment_date, startTime, endTime, undefined, ref)) {
      throw new DomainError('SLOT_UNAVAILABLE', 'Target FHIR slot is occupied.', 409);
    }

    appt.practitionerId = provider.id;
    appt.date = input.appointment_date;
    appt.startTime = startTime;
    appt.endTime = endTime;

    return {
      id: appt.id,
      booking_reference: ref,
      customer_id: appt.patient.id,
      service_id: service.id,
      provider_id: provider.id,
      appointment_date: appt.date,
      start_time: appt.startTime,
      end_time: appt.endTime,
      status: 'confirmed',
      created_at: appt.createdAt,
      customer: appt.patient,
      service,
      provider,
    };
  }

  async cancelBooking(bookingReference: string): Promise<BookingWithDetails> {
    const ref = bookingReference.trim().toUpperCase();
    const appt = this.appointments.get(ref);
    if (!appt) {
      throw new DomainError('BOOKING_NOT_FOUND', `FHIR appointment "${ref}" not found.`, 404);
    }
    appt.status = 'cancelled';
    const { services, providers } = await this.listServices();
    return {
      id: appt.id,
      booking_reference: ref,
      customer_id: appt.patient.id,
      service_id: appt.serviceId,
      provider_id: appt.practitionerId,
      appointment_date: appt.date,
      start_time: appt.startTime,
      end_time: appt.endTime,
      status: 'cancelled',
      created_at: appt.createdAt,
      customer: appt.patient,
      service: services.find((s) => s.id === appt.serviceId)!,
      provider: providers.find((p) => p.id === appt.practitionerId)!,
    };
  }

  async lookupBookings(query: {
    bookingReference?: string;
    contact?: string;
  }): Promise<BookingWithDetails[]> {
    const { services, providers } = await this.listServices();
    const ref = query.bookingReference?.trim().toUpperCase();
    const contact = query.contact?.trim().toLowerCase();
    const matches: BookingWithDetails[] = [];
    for (const appt of this.appointments.values()) {
      const refMatch = ref ? appt.identifier.toUpperCase() === ref : false;
      const contactMatch = contact
        ? appt.patient.email.toLowerCase() === contact || appt.patient.phone.includes(contact)
        : false;
      if (refMatch || contactMatch) {
        matches.push({
          id: appt.id,
          booking_reference: appt.identifier,
          customer_id: appt.patient.id,
          service_id: appt.serviceId,
          provider_id: appt.practitionerId,
          appointment_date: appt.date,
          start_time: appt.startTime,
          end_time: appt.endTime,
          status: appt.status === 'booked' ? 'confirmed' : 'cancelled',
          created_at: appt.createdAt,
          customer: appt.patient,
          service: services.find((s) => s.id === appt.serviceId)!,
          provider: providers.find((p) => p.id === appt.practitionerId)!,
        });
      }
    }
    if (matches.length === 0) {
      throw new DomainError('BOOKING_NOT_FOUND', 'No matching FHIR appointments found.', 404);
    }
    return matches;
  }
}
