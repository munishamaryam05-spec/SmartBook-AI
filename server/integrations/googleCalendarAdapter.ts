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

interface SimulatedCalendarEvent {
  eventId: string;
  bookingReference: string;
  providerId: string;
  serviceId: string;
  date: string;
  startTime: string;
  endTime: string;
  status: 'confirmed' | 'cancelled';
  customer: Customer;
  createdAt: string;
}

/**
 * External Calendar Adapter implementing ClinicIntegrationAdapter.
 * Uses the Google Calendar REST API (freebusy + events) when GOOGLE_CALENDAR_ID
 * and GOOGLE_CALENDAR_ACCESS_TOKEN are configured, and falls back cleanly to a
 * deterministic sandbox store for local/hackathon testing.
 */
export class GoogleCalendarAdapter implements ClinicIntegrationAdapter {
  readonly id = 'google-calendar' as const;
  readonly info: ClinicIntegrationAdapterInfo;

  private sandboxEvents = new Map<string, SimulatedCalendarEvent>();
  private sandboxHolds = new Map<string, SlotHold>();
  private sandboxCustomers = new Map<string, Customer>();

  constructor(
    private catalogRepo: BookingRepository,
    private calendarId = '',
    private accessToken = ''
  ) {
    const isLive = Boolean(calendarId && accessToken);
    this.info = {
      id: 'google-calendar',
      name: 'Google Calendar Adapter',
      mode: isLive ? 'live' : 'sandbox',
      description: isLive
        ? `Live Google Calendar (${calendarId})`
        : 'Simulated Google Calendar free/busy & event sync',
    };
  }

  private get isLive(): boolean {
    return Boolean(this.calendarId && this.accessToken);
  }

  private purgeExpiredHolds(nowMs = Date.now()): void {
    for (const hold of this.sandboxHolds.values()) {
      if (hold.status === 'active' && new Date(hold.expires_at).getTime() <= nowMs) {
        hold.status = 'expired';
      }
    }
  }

  private isTimeBlockedByCalendar(
    providerId: string,
    date: string,
    startTime: string,
    endTime: string,
    excludeHoldId?: string,
    excludeBookingRef?: string
  ): boolean {
    for (const evt of this.sandboxEvents.values()) {
      if (
        evt.status === 'confirmed' &&
        evt.bookingReference !== excludeBookingRef &&
        evt.providerId === providerId &&
        evt.date === date &&
        timeRangesOverlap(evt.startTime, evt.endTime, startTime, endTime)
      ) {
        return true;
      }
    }
    for (const hold of this.sandboxHolds.values()) {
      if (
        hold.status === 'active' &&
        hold.id !== excludeHoldId &&
        hold.provider_id === providerId &&
        hold.appointment_date === date &&
        timeRangesOverlap(hold.start_time, hold.end_time, startTime, endTime)
      ) {
        return true;
      }
    }
    return false;
  }

  private async queryLiveGoogleBusyWindows(date: string): Promise<Array<{ start: string; end: string }>> {
    const timeMin = `${date}T00:00:00Z`;
    const timeMax = `${date}T23:59:59Z`;
    const resp = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.accessToken}`,
      },
      body: JSON.stringify({
        timeMin,
        timeMax,
        items: [{ id: this.calendarId }],
      }),
    });
    if (!resp.ok) {
      throw new DomainError(
        'GOOGLE_CALENDAR_ERROR',
        `Google Calendar freeBusy query failed (${resp.status}).`,
        502
      );
    }
    const payload = (await resp.json()) as {
      calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
    };
    return payload.calendars?.[this.calendarId]?.busy || [];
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

    const liveBusy = this.isLive ? await this.queryLiveGoogleBusyWindows(requestedDate) : [];
    const candidateTimes = ['09:00', '10:30', '12:00', '15:00', '17:00'];

    const buildDaySlots = (date: string): AvailableSlotOption[] => {
      const results: AvailableSlotOption[] = [];
      for (const provider of matchingProviders) {
        for (const startTime of candidateTimes) {
          if (isPastDateTime(date, startTime)) continue;
          const endTime = addMinutesToTime(startTime, service.duration_minutes);
          if (this.isTimeBlockedByCalendar(provider.id, date, startTime, endTime)) continue;
          if (date === requestedDate && liveBusy.some((b) => b.start.includes(`T${startTime}`))) {
            continue;
          }
          results.push({
            slot_id: `gcal-${provider.id.slice(-4)}-${date}-${startTime.replace(':', '')}`,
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
      return results;
    };

    const allOnDate = buildDaySlots(requestedDate);
    const slots = allOnDate.filter((s) => matchesTimeOfDay(s.start_time, params.timeOfDay));
    const alternativeSlots =
      slots.length === 0
        ? [
            ...allOnDate.slice(0, 3),
            ...buildDaySlots(addDaysIso(requestedDate, 1)).slice(0, 3),
          ].slice(0, 6)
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
      throw new DomainError('INVALID_HOLD_INPUT', 'Invalid date or time for calendar hold.');
    }
    if (isPastDateTime(input.appointment_date, startTime)) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot hold a past slot.');
    }
    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === input.service_id);
    const provider = providers.find((p) => p.id === input.provider_id && p.service_id === input.service_id);
    if (!service || !provider) {
      throw new DomainError('NOT_FOUND', 'Service or doctor not found for Google Calendar.', 404);
    }

    const endTime = addMinutesToTime(startTime, service.duration_minutes);
    if (this.isTimeBlockedByCalendar(provider.id, input.appointment_date, startTime, endTime)) {
      throw new DomainError('SLOT_UNAVAILABLE', 'Google Calendar slot is busy or already held.', 409);
    }

    const now = Date.now();
    const ttlSeconds = Math.max(1, Number(input.ttl_seconds ?? 300));
    const hold: SlotHold = {
      id: `gcal-hold-${crypto.randomUUID()}`,
      slot_id:
        input.slot_id ||
        `gcal-${provider.id.slice(-4)}-${input.appointment_date}-${startTime.replace(':', '')}`,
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
    this.sandboxHolds.set(hold.id, hold);
    return { ...hold };
  }

  async releaseHold(holdId: string): Promise<SlotHold | null> {
    this.purgeExpiredHolds();
    const hold = this.sandboxHolds.get(holdId);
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
      throw new DomainError('INVALID_CUSTOMER', 'Valid name, email, and phone are required.');
    }
    const cleanEmail = input.email.trim().toLowerCase();
    const existing = this.sandboxCustomers.get(cleanEmail);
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
    const customer: Customer = {
      id: `gcal-cust-${crypto.randomUUID()}`,
      full_name: input.full_name.trim(),
      email: cleanEmail,
      phone: input.phone.trim(),
      created_at: new Date().toISOString(),
    };
    this.sandboxCustomers.set(cleanEmail, customer);
    return {
      id: customer.id,
      full_name: customer.full_name,
      email: customer.email,
      phone: customer.phone,
      created: true,
    };
  }

  async confirmBooking(input: CreateBookingInput): Promise<BookingWithDetails> {
    this.purgeExpiredHolds();
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_INPUT', 'Valid appointment date and time are required.');
    }

    if (input.hold_id) {
      const hold = this.sandboxHolds.get(input.hold_id);
      if (!hold) throw new DomainError('HOLD_NOT_FOUND', 'Calendar slot hold not found.', 404);
      if (hold.status === 'expired') {
        throw new DomainError('HOLD_EXPIRED', 'Calendar slot hold expired.', 409);
      }
      if (hold.status === 'released') {
        throw new DomainError('HOLD_RELEASED', 'Calendar slot hold was released.', 409);
      }
      if (hold.status === 'converted') {
        throw new DomainError('HOLD_ALREADY_USED', 'Calendar slot hold already used.', 409);
      }
    }

    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === input.service_id);
    const provider = providers.find((p) => p.id === input.provider_id && p.service_id === input.service_id);
    if (!service || !provider) {
      throw new DomainError('NOT_FOUND', 'Service or doctor not found.', 404);
    }

    const endTime = addMinutesToTime(startTime, service.duration_minutes);
    if (
      this.isTimeBlockedByCalendar(
        provider.id,
        input.appointment_date,
        startTime,
        endTime,
        input.hold_id
      )
    ) {
      throw new DomainError('SLOT_UNAVAILABLE', 'Calendar time slot is already occupied.', 409);
    }

    const patient = await this.findOrCreatePatient({
      full_name: input.full_name,
      email: input.email,
      phone: input.phone,
    });

    const bookingRef = `GC-${crypto.randomInt(1000, 9999)}`;
    let externalEventId = `evt-${crypto.randomUUID().slice(0, 8)}`;

    if (this.isLive) {
      const resp = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}/events`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.accessToken}`,
          },
          body: JSON.stringify({
            summary: `${service.service_name} — ${provider.provider_name}`,
            description: `Booking Ref: ${bookingRef} | Patient: ${patient.full_name}`,
            start: { dateTime: `${input.appointment_date}T${startTime}:00+05:30` },
            end: { dateTime: `${input.appointment_date}T${endTime}:00+05:30` },
          }),
        }
      );
      if (!resp.ok) {
        throw new DomainError('GOOGLE_CALENDAR_ERROR', 'Failed to create Google Calendar event.', 502);
      }
      const created = (await resp.json()) as { id?: string };
      if (created.id) externalEventId = created.id;
    }

    if (input.hold_id) {
      const hold = this.sandboxHolds.get(input.hold_id);
      if (hold) hold.status = 'converted';
    }

    const evt: SimulatedCalendarEvent = {
      eventId: externalEventId,
      bookingReference: bookingRef,
      providerId: provider.id,
      serviceId: service.id,
      date: input.appointment_date,
      startTime,
      endTime,
      status: 'confirmed',
      customer: {
        id: patient.id,
        full_name: patient.full_name,
        email: patient.email,
        phone: patient.phone,
        created_at: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
    };
    this.sandboxEvents.set(bookingRef, evt);

    return {
      id: externalEventId,
      booking_reference: bookingRef,
      customer_id: patient.id,
      service_id: service.id,
      provider_id: provider.id,
      appointment_date: input.appointment_date,
      start_time: startTime,
      end_time: endTime,
      status: 'confirmed',
      created_at: evt.createdAt,
      customer: evt.customer,
      service,
      provider,
    };
  }

  async rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails> {
    const ref = input.booking_reference.trim().toUpperCase();
    const evt = this.sandboxEvents.get(ref);
    if (!evt) {
      throw new DomainError('BOOKING_NOT_FOUND', `Google Calendar booking "${ref}" not found.`, 404);
    }
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_INPUT', 'Invalid new date or time.');
    }
    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === evt.serviceId)!;
    const provider = providers.find((p) => p.id === (input.provider_id || evt.providerId))!;
    const endTime = addMinutesToTime(startTime, service.duration_minutes);

    if (
      this.isTimeBlockedByCalendar(
        provider.id,
        input.appointment_date,
        startTime,
        endTime,
        undefined,
        ref
      )
    ) {
      throw new DomainError('SLOT_UNAVAILABLE', 'Target calendar slot is occupied.', 409);
    }

    evt.providerId = provider.id;
    evt.date = input.appointment_date;
    evt.startTime = startTime;
    evt.endTime = endTime;

    return {
      id: evt.eventId,
      booking_reference: evt.bookingReference,
      customer_id: evt.customer.id,
      service_id: service.id,
      provider_id: provider.id,
      appointment_date: evt.date,
      start_time: evt.startTime,
      end_time: evt.endTime,
      status: evt.status,
      created_at: evt.createdAt,
      customer: evt.customer,
      service,
      provider,
    };
  }

  async cancelBooking(bookingReference: string): Promise<BookingWithDetails> {
    const ref = bookingReference.trim().toUpperCase();
    const evt = this.sandboxEvents.get(ref);
    if (!evt) {
      throw new DomainError('BOOKING_NOT_FOUND', `Google Calendar booking "${ref}" not found.`, 404);
    }
    evt.status = 'cancelled';
    const { services, providers } = await this.listServices();
    return {
      id: evt.eventId,
      booking_reference: evt.bookingReference,
      customer_id: evt.customer.id,
      service_id: evt.serviceId,
      provider_id: evt.providerId,
      appointment_date: evt.date,
      start_time: evt.startTime,
      end_time: evt.endTime,
      status: 'cancelled',
      created_at: evt.createdAt,
      customer: evt.customer,
      service: services.find((s) => s.id === evt.serviceId)!,
      provider: providers.find((p) => p.id === evt.providerId)!,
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

    for (const evt of this.sandboxEvents.values()) {
      const refMatch = ref ? evt.bookingReference.toUpperCase() === ref : false;
      const contactMatch = contact
        ? evt.customer.email.toLowerCase() === contact || evt.customer.phone.includes(contact)
        : false;
      if (refMatch || contactMatch) {
        matches.push({
          id: evt.eventId,
          booking_reference: evt.bookingReference,
          customer_id: evt.customer.id,
          service_id: evt.serviceId,
          provider_id: evt.providerId,
          appointment_date: evt.date,
          start_time: evt.startTime,
          end_time: evt.endTime,
          status: evt.status,
          created_at: evt.createdAt,
          customer: evt.customer,
          service: services.find((s) => s.id === evt.serviceId)!,
          provider: providers.find((p) => p.id === evt.providerId)!,
        });
      }
    }
    if (matches.length === 0) {
      throw new DomainError('BOOKING_NOT_FOUND', 'No matching Google Calendar bookings found.', 404);
    }
    return matches;
  }
}
