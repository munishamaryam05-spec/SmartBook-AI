import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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

function mapRpcError(error: { code?: string; message?: string }): never {
  const msg = error.message || 'Database error';
  const codeMatch = msg.match(/^([A-Z_]+):\s*(.+)$/);
  if (codeMatch) {
    const code = codeMatch[1];
    const cleanMsg = codeMatch[2];
    const status =
      code.includes('NOT_FOUND') ? 404 : code.includes('UNAVAILABLE') || code.includes('OVERLAP') || code.includes('DUPLICATE') ? 409 : 400;
    throw new DomainError(code, cleanMsg, status);
  }
  if (error.code === '23P01') {
    throw new DomainError('SLOT_OVERLAP', 'Provider already has an overlapping confirmed booking.', 409);
  }
  if (error.code === '23505') {
    throw new DomainError('DUPLICATE_BOOKING', 'Booking conflict detected.', 409);
  }
  throw new DomainError('DATABASE_ERROR', msg, 500);
}

export class SupabaseBookingRepository implements BookingRepository {
  private client: SupabaseClient;
  private localHoldsFallback = new Map<string, SlotHold>();

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async listServices(clinicId?: string): Promise<{ services: Service[]; providers: Provider[] }> {
    const [svcRes, provRes] = await Promise.all([
      this.client.from('services').select('*').eq('is_active', true).order('service_name'),
      this.client.from('providers').select('*').eq('is_active', true).order('provider_name'),
    ]);

    if (svcRes.error) throw new DomainError('DATABASE_ERROR', svcRes.error.message, 500);
    if (provRes.error) throw new DomainError('DATABASE_ERROR', provRes.error.message, 500);

    const targetClinic = clinicId || DEFAULT_CLINIC_ID;
    const matchClinic = (c?: string) => targetClinic === '*' || (c || DEFAULT_CLINIC_ID) === targetClinic;

    return {
      services: ((svcRes.data || []) as Service[]).filter((s) => matchClinic(s.clinic_id)),
      providers: ((provRes.data || []) as Provider[]).filter((p) => matchClinic(p.clinic_id)),
    };
  }

  async checkAvailability(params: {
    clinicId?: string;
    serviceId?: string;
    date?: string;
    providerId?: string;
    timeOfDay?: string;
  }): Promise<AvailabilityResult> {
    const requestedDate = params.date || addDaysIso(getTodayIso(), 1);
    if (!isValidIsoDate(requestedDate)) {
      throw new DomainError('INVALID_DATE', `Invalid date format "${requestedDate}". Use YYYY-MM-DD.`);
    }
    if (requestedDate < getTodayIso()) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot check or book appointments for a past date.');
    }

    const { services, providers } = await this.listServices(params.clinicId);
    const service = params.serviceId ? services.find((s) => s.id === params.serviceId) : services[0];
    if (!service) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Requested service was not found.', 404);
    }

    const matchingProviders = providers.filter(
      (p) => p.service_id === service.id && (!params.providerId || p.id === params.providerId)
    );
    const providerIds = matchingProviders.map((p) => p.id);
    if (providerIds.length === 0) {
      return { requestedDate, service, slots: [], alternativeSlots: [] };
    }

    const [slotsRes, bookingsRes] = await Promise.all([
      this.client
        .from('availability_slots')
        .select('*')
        .in('provider_id', providerIds)
        .eq('status', 'available')
        .gte('slot_date', requestedDate)
        .lte('slot_date', addDaysIso(requestedDate, 7))
        .order('slot_date')
        .order('start_time'),
      this.client
        .from('bookings')
        .select('*')
        .in('provider_id', providerIds)
        .eq('status', 'confirmed')
        .gte('appointment_date', requestedDate)
        .lte('appointment_date', addDaysIso(requestedDate, 7)),
    ]);

    if (slotsRes.error) throw new DomainError('DATABASE_ERROR', slotsRes.error.message, 500);
    if (bookingsRes.error) throw new DomainError('DATABASE_ERROR', bookingsRes.error.message, 500);

    const allSlots = (slotsRes.data || []) as AvailabilitySlot[];
    const confirmedBookings = (bookingsRes.data || []) as Booking[];
    await this.purgeExpiredHolds();

    const activeHoldSlotIds = new Set<string>();
    const activeHolds = await this.getActiveHoldsForProviders(providerIds, requestedDate);
    for (const h of activeHolds) {
      activeHoldSlotIds.add(h.slot_id);
    }

    const fitsAndFree = (slot: AvailabilitySlot): AvailableSlotOption | null => {
      if (activeHoldSlotIds.has(slot.id)) return null;
      const start = normalizeTimeHHMM(slot.start_time);
      const end = normalizeTimeHHMM(slot.end_time);
      if (isPastDateTime(slot.slot_date, start)) return null;
      const computedEnd = addMinutesToTime(start, service.duration_minutes);
      if (!computedEnd || timeToMinutes(end) < timeToMinutes(computedEnd)) return null;

      const overlaps = confirmedBookings.some(
        (b) =>
          b.provider_id === slot.provider_id &&
          b.appointment_date === slot.slot_date &&
          timeRangesOverlap(b.start_time, b.end_time, start, computedEnd)
      );
      if (overlaps) return null;

      const provider = matchingProviders.find((p) => p.id === slot.provider_id);
      if (!provider) return null;

      return {
        slot_id: slot.id,
        provider_id: provider.id,
        provider_name: provider.provider_name,
        service_id: service.id,
        service_name: service.service_name,
        duration_minutes: service.duration_minutes,
        slot_date: slot.slot_date,
        start_time: start,
        end_time: computedEnd,
      };
    };

    const validOptions = allSlots
      .map(fitsAndFree)
      .filter((x): x is AvailableSlotOption => x !== null);

    const slots = validOptions.filter(
      (o) => o.slot_date === requestedDate && matchesTimeOfDay(o.start_time, params.timeOfDay)
    );

    const alternativeSlots =
      slots.length === 0
        ? validOptions.filter((o) => !slots.some((s) => s.slot_id === o.slot_id)).slice(0, 6)
        : [];

    return {
      requestedDate,
      service,
      slots,
      alternativeSlots,
    };
  }

  private hydrateRpcResult(data: {
    booking: Booking;
    customer: Customer;
    service: Service;
    provider: Provider;
  }): BookingWithDetails {
    return {
      ...data.booking,
      start_time: normalizeTimeHHMM(data.booking.start_time),
      end_time: normalizeTimeHHMM(data.booking.end_time),
      customer: data.customer,
      service: data.service,
      provider: data.provider,
    };
  }

  async createBooking(input: CreateBookingInput): Promise<BookingWithDetails> {
    if (!input.full_name?.trim() || input.full_name.trim().length < 2) {
      throw new DomainError('MISSING_CUSTOMER_INFO', 'Please provide your full name.');
    }
    if (!input.email || !isValidEmail(input.email)) {
      throw new DomainError('INVALID_EMAIL', 'Please provide a valid email address.');
    }
    if (!input.phone || !isValidPhone(input.phone)) {
      throw new DomainError('INVALID_PHONE', 'Please provide a valid phone number.');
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

    await this.purgeExpiredHolds();
    if (input.hold_id) {
      const hold = await this.getHold(input.hold_id);
      if (!hold) {
        throw new DomainError('HOLD_NOT_FOUND', 'Temporary slot hold was not found.', 404);
      }
      if (hold.status === 'expired') {
        throw new DomainError(
          'HOLD_EXPIRED',
          'Your temporary slot hold expired. Please choose another available slot.',
          409
        );
      }
      if (hold.status === 'released') {
        throw new DomainError(
          'HOLD_RELEASED',
          'This slot hold was released because verification or payment did not complete.',
          409
        );
      }
      if (hold.status === 'converted') {
        throw new DomainError('HOLD_ALREADY_USED', 'This slot hold has already been confirmed.', 409);
      }
      if (
        hold.provider_id !== input.provider_id ||
        hold.service_id !== input.service_id ||
        hold.appointment_date !== input.appointment_date ||
        normalizeTimeHHMM(hold.start_time) !== startTime
      ) {
        throw new DomainError('HOLD_MISMATCH', 'Slot hold does not match booking details.', 409);
      }
    }

    const { data, error } = await this.client.rpc('book_appointment', {
      p_service_id: input.service_id,
      p_provider_id: input.provider_id,
      p_slot_id: input.slot_id || null,
      p_appointment_date: input.appointment_date,
      p_start_time: startTime,
      p_full_name: input.full_name.trim(),
      p_email: input.email.trim().toLowerCase(),
      p_phone: input.phone.trim(),
      p_booking_reference: generateBookingReference(),
    });

    if (error) mapRpcError(error);
    if (input.hold_id) {
      await this.markHoldConverted(input.hold_id);
    }
    return this.hydrateRpcResult(data);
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
      const { data, error } = await this.client
        .from('bookings')
        .select('*, customer:customers(*), service:services(*), provider:providers(*)')
        .eq('booking_reference', ref);

      if (error) throw new DomainError('DATABASE_ERROR', error.message, 500);
      if (!data || data.length === 0) {
        throw new DomainError('BOOKING_NOT_FOUND', `No booking found with reference "${ref}".`, 404);
      }
      return data.map((row: Record<string, unknown>) => ({
        ...(row as unknown as BookingWithDetails),
        start_time: normalizeTimeHHMM(String(row.start_time)),
        end_time: normalizeTimeHHMM(String(row.end_time)),
      }));
    }

    const { data: custData, error: custError } = await this.client
      .from('customers')
      .select('id, email, phone');
    if (custError) throw new DomainError('DATABASE_ERROR', custError.message, 500);

    const digits = contact!.replace(/\D/g, '');
    const matchingIds = (custData || [])
      .filter(
        (c: { id: string; email: string; phone: string }) =>
          c.email.toLowerCase() === contact ||
          (digits.length >= 7 && c.phone.replace(/\D/g, '').includes(digits))
      )
      .map((c: { id: string }) => c.id);

    if (matchingIds.length === 0) return [];

    const { data, error } = await this.client
      .from('bookings')
      .select('*, customer:customers(*), service:services(*), provider:providers(*)')
      .in('customer_id', matchingIds)
      .order('created_at', { ascending: false });

    if (error) throw new DomainError('DATABASE_ERROR', error.message, 500);

    return (data || []).map((row: Record<string, unknown>) => ({
      ...(row as unknown as BookingWithDetails),
      start_time: normalizeTimeHHMM(String(row.start_time)),
      end_time: normalizeTimeHHMM(String(row.end_time)),
    }));
  }

  async rescheduleBooking(input: RescheduleBookingInput): Promise<BookingWithDetails> {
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

    const { data, error } = await this.client.rpc('reschedule_appointment', {
      p_booking_reference: input.booking_reference,
      p_new_provider_id: input.provider_id || null,
      p_new_slot_id: input.slot_id || null,
      p_new_date: input.appointment_date,
      p_new_start_time: startTime,
    });

    if (error) mapRpcError(error);
    return this.hydrateRpcResult(data);
  }

  async cancelBooking(bookingReference: string): Promise<BookingWithDetails> {
    const { data, error } = await this.client.rpc('cancel_appointment', {
      p_booking_reference: bookingReference,
    });
    if (error) mapRpcError(error);
    return this.hydrateRpcResult(data);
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
    const [bookingsRes, slotsRes, allSvcsRes, allProvsRes] = await Promise.all([
      this.client
        .from('bookings')
        .select('*, customer:customers(*), service:services(*), provider:providers(*)')
        .order('appointment_date', { ascending: false })
        .order('start_time', { ascending: true }),
      this.client
        .from('availability_slots')
        .select('*')
        .order('slot_date', { ascending: true })
        .order('start_time', { ascending: true }),
      this.client.from('services').select('*').order('service_name'),
      this.client.from('providers').select('*').order('provider_name'),
    ]);

    if (bookingsRes.error) throw new DomainError('DATABASE_ERROR', bookingsRes.error.message, 500);
    if (slotsRes.error) throw new DomainError('DATABASE_ERROR', slotsRes.error.message, 500);
    if (allSvcsRes.error) throw new DomainError('DATABASE_ERROR', allSvcsRes.error.message, 500);
    if (allProvsRes.error) throw new DomainError('DATABASE_ERROR', allProvsRes.error.message, 500);

    const services = ((allSvcsRes.data || []) as Service[]).filter((s) => matchClinic(s.clinic_id));
    const providers = ((allProvsRes.data || []) as Provider[]).filter((p) => matchClinic(p.clinic_id));
    const providerIds = new Set(providers.map((p) => p.id));

    const bookings = (bookingsRes.data || [])
      .map((row: Record<string, unknown>) => ({
        ...(row as unknown as BookingWithDetails),
        start_time: normalizeTimeHHMM(String(row.start_time)),
        end_time: normalizeTimeHHMM(String(row.end_time)),
      }))
      .filter((b) => providerIds.has(b.provider_id));

    const stats: AdminStats = {
      total: bookings.length,
      confirmed: bookings.filter((b) => b.status === 'confirmed').length,
      completed: bookings.filter((b) => b.status === 'completed').length,
      cancelled: bookings.filter((b) => b.status === 'cancelled').length,
      upcoming: bookings.filter((b) => b.status === 'confirmed' && b.appointment_date >= today).length,
      today: bookings.filter((b) => b.status !== 'cancelled' && b.appointment_date === today).length,
    };

    const slots = ((slotsRes.data || []) as AvailabilitySlot[])
      .filter((s) => providerIds.has(s.provider_id))
      .map((s) => {
      const provider = providers.find((p) => p.id === s.provider_id);
      const service = provider ? services.find((sv) => sv.id === provider.service_id) : undefined;
      return {
        ...s,
        start_time: normalizeTimeHHMM(s.start_time),
        end_time: normalizeTimeHHMM(s.end_time),
        provider_name: provider?.provider_name || 'Unknown Provider',
        service_name: service?.service_name || 'Unknown Service',
      };
    });

    return {
      stats,
      bookings,
      slots,
      providers,
      services,
    };
  }

  async updateSlotStatus(slotId: string, status: SlotStatus): Promise<AvailabilitySlot> {
    const { data: existing, error: fetchErr } = await this.client
      .from('availability_slots')
      .select('*')
      .eq('id', slotId)
      .single();

    if (fetchErr || !existing) {
      throw new DomainError('SLOT_NOT_FOUND', 'Availability slot not found.', 404);
    }
    if (existing.status === 'booked' && status !== 'booked') {
      throw new DomainError(
        'SLOT_BOOKED',
        'Cannot modify a booked slot directly. Cancel or reschedule the appointment instead.',
        409
      );
    }

    const { data, error } = await this.client
      .from('availability_slots')
      .update({ status })
      .eq('id', slotId)
      .select()
      .single();

    if (error) throw new DomainError('DATABASE_ERROR', error.message, 500);
    return data as AvailabilitySlot;
  }

  async createSlot(input: {
    provider_id: string;
    slot_date: string;
    start_time: string;
    end_time: string;
  }): Promise<AvailabilitySlot> {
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

    const { data, error } = await this.client
      .from('availability_slots')
      .insert({
        provider_id: input.provider_id,
        slot_date: input.slot_date,
        start_time: startTime,
        end_time: endTime,
        status: 'available',
      })
      .select()
      .single();

    if (error) {
      if (error.code === '23P01' || error.code === '23505') {
        throw new DomainError('SLOT_OVERLAP', 'This slot overlaps an existing slot for the provider.', 409);
      }
      throw new DomainError('DATABASE_ERROR', error.message, 500);
    }

    return data as AvailabilitySlot;
  }

  async createService(input: {
    clinic_id?: string;
    service_name: string;
    description: string;
    duration_minutes: number;
  }): Promise<Service> {
    const name = input.service_name.trim();
    if (name.length < 2) {
      throw new DomainError('INVALID_SERVICE', 'Service name must be at least 2 characters.');
    }
    if (!Number.isFinite(input.duration_minutes) || input.duration_minutes < 10 || input.duration_minutes > 240) {
      throw new DomainError('INVALID_DURATION', 'Duration must be between 10 and 240 minutes.');
    }
    const insertRow: Record<string, unknown> = {
      service_name: name,
      description: input.description.trim() || `${name} clinic consultation`,
      duration_minutes: Math.round(input.duration_minutes),
      is_active: true,
    };
    if (input.clinic_id) {
      insertRow.clinic_id = input.clinic_id;
    }
    const { data, error } = await this.client
      .from('services')
      .insert(insertRow)
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new DomainError('DUPLICATE_SERVICE', `Service "${name}" already exists.`, 409);
      }
      throw new DomainError('DATABASE_ERROR', error.message, 500);
    }
    return data as Service;
  }

  async toggleServiceActive(serviceId: string, isActive: boolean): Promise<Service> {
    const { data, error } = await this.client
      .from('services')
      .update({ is_active: isActive })
      .eq('id', serviceId)
      .select()
      .single();

    if (error || !data) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Service not found.', 404);
    }
    return data as Service;
  }

  async createProvider(input: {
    provider_name: string;
    service_id: string;
  }): Promise<Provider> {
    const name = input.provider_name.trim();
    if (name.length < 2) {
      throw new DomainError('INVALID_PROVIDER', 'Doctor/provider name must be at least 2 characters.');
    }
    const { data: svc, error: svcErr } = await this.client
      .from('services')
      .select('id, clinic_id')
      .eq('id', input.service_id)
      .maybeSingle();

    if (svcErr || !svc) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Selected service not found.', 404);
    }

    const { data, error } = await this.client
      .from('providers')
      .insert({
        provider_name: name,
        service_id: input.service_id,
        clinic_id: (svc as { clinic_id?: string }).clinic_id || DEFAULT_CLINIC_ID,
        is_active: true,
      })
      .select()
      .single();

    if (error) {
      throw new DomainError('DATABASE_ERROR', error.message, 500);
    }
    return data as Provider;
  }

  async toggleProviderActive(providerId: string, isActive: boolean): Promise<Provider> {
    const { data, error } = await this.client
      .from('providers')
      .update({ is_active: isActive })
      .eq('id', providerId)
      .select()
      .single();

    if (error || !data) {
      throw new DomainError('PROVIDER_NOT_FOUND', 'Provider not found.', 404);
    }
    return data as Provider;
  }

  async adminUpdateBookingStatus(
    bookingReference: string,
    status: 'completed' | 'cancelled'
  ): Promise<BookingWithDetails> {
    if (status === 'cancelled') {
      return this.cancelBooking(bookingReference);
    }
    const ref = bookingReference.trim().toUpperCase();
    const { data: existing, error: fetchErr } = await this.client
      .from('bookings')
      .select('id, status')
      .eq('booking_reference', ref)
      .single();

    if (fetchErr || !existing) {
      throw new DomainError('BOOKING_NOT_FOUND', `Booking "${ref}" was not found.`, 404);
    }
    if (existing.status === 'cancelled') {
      throw new DomainError('BOOKING_CANCELLED', 'Cancelled bookings cannot be marked completed.');
    }

    const { data, error } = await this.client
      .from('bookings')
      .update({ status: 'completed' })
      .eq('id', existing.id)
      .select('*, customer:customers(*), service:services(*), provider:providers(*)')
      .single();

    if (error || !data) {
      throw new DomainError('DATABASE_ERROR', error?.message || 'Failed to update booking.', 500);
    }

    const row = data as unknown as BookingWithDetails;
    return {
      ...row,
      start_time: normalizeTimeHHMM(String(row.start_time)),
      end_time: normalizeTimeHHMM(String(row.end_time)),
    };
  }

  private purgeLocalExpiredHolds(nowMs = Date.now()): number {
    let count = 0;
    for (const hold of this.localHoldsFallback.values()) {
      if (hold.status === 'active' && new Date(hold.expires_at).getTime() <= nowMs) {
        hold.status = 'expired';
        count += 1;
      }
    }
    return count;
  }

  private async getActiveHoldsForProviders(
    providerIds: string[],
    fromDate: string
  ): Promise<SlotHold[]> {
    this.purgeLocalExpiredHolds();
    const localActive = Array.from(this.localHoldsFallback.values()).filter(
      (h) =>
        h.status === 'active' &&
        providerIds.includes(h.provider_id) &&
        h.appointment_date >= fromDate
    );

    const { data, error } = await this.client
      .from('slot_holds')
      .select('*')
      .in('provider_id', providerIds)
      .eq('status', 'active')
      .gte('appointment_date', fromDate)
      .gt('expires_at', new Date().toISOString());

    if (error || !data) {
      return localActive;
    }
    return (data as SlotHold[]).concat(localActive);
  }

  private async markHoldConverted(holdId: string): Promise<void> {
    const local = this.localHoldsFallback.get(holdId);
    if (local) {
      local.status = 'converted';
    }
    await this.client
      .from('slot_holds')
      .update({ status: 'converted' })
      .eq('id', holdId)
      .then(() => undefined, () => undefined);
  }

  async holdSlot(input: HoldSlotRepoInput): Promise<SlotHold> {
    await this.purgeExpiredHolds();
    const startTime = normalizeTimeHHMM(input.start_time);
    if (!startTime || !isValidIsoDate(input.appointment_date)) {
      throw new DomainError('INVALID_HOLD_INPUT', 'Invalid slot hold date or time.');
    }
    if (isPastDateTime(input.appointment_date, startTime)) {
      throw new DomainError('PAST_APPOINTMENT', 'Cannot hold an appointment slot in the past.');
    }

    const { services, providers } = await this.listServices();
    const service = services.find((s) => s.id === input.service_id);
    if (!service) throw new DomainError('SERVICE_NOT_FOUND', 'Service not found.', 404);
    const provider = providers.find((p) => p.id === input.provider_id && p.service_id === service.id);
    if (!provider) throw new DomainError('PROVIDER_NOT_FOUND', 'Provider not found.', 404);

    const avail = await this.checkAvailability({
      serviceId: service.id,
      date: input.appointment_date,
      providerId: provider.id,
    });
    const matched = avail.slots.find(
      (s) =>
        (input.slot_id && s.slot_id === input.slot_id) ||
        normalizeTimeHHMM(s.start_time) === startTime
    );
    if (!matched) {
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
      slot_id: matched.slot_id,
      provider_id: provider.id,
      service_id: service.id,
      appointment_date: matched.slot_date,
      start_time: matched.start_time,
      end_time: matched.end_time,
      status: 'active',
      session_id: input.session_id,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttlSeconds * 1000).toISOString(),
    };

    const { data, error } = await this.client
      .from('slot_holds')
      .insert({
        id: hold.id,
        slot_id: hold.slot_id,
        provider_id: hold.provider_id,
        service_id: hold.service_id,
        appointment_date: hold.appointment_date,
        start_time: hold.start_time,
        end_time: hold.end_time,
        status: hold.status,
        session_id: hold.session_id || null,
        expires_at: hold.expires_at,
      })
      .select()
      .single();

    if (error) {
      // Fallback to process store if 003 migration is pending on remote DB
      this.localHoldsFallback.set(hold.id, hold);
      return hold;
    }

    return {
      ...(data as SlotHold),
      start_time: normalizeTimeHHMM(String((data as SlotHold).start_time)),
      end_time: normalizeTimeHHMM(String((data as SlotHold).end_time)),
    };
  }

  async releaseHold(holdId: string): Promise<SlotHold | null> {
    this.purgeLocalExpiredHolds();
    const local = this.localHoldsFallback.get(holdId);
    if (local) {
      if (local.status === 'active') local.status = 'released';
      return { ...local };
    }
    const { data } = await this.client
      .from('slot_holds')
      .update({ status: 'released' })
      .eq('id', holdId)
      .eq('status', 'active')
      .select()
      .single();
    return data ? (data as SlotHold) : null;
  }

  async getHold(holdId: string): Promise<SlotHold | null> {
    this.purgeLocalExpiredHolds();
    const local = this.localHoldsFallback.get(holdId);
    if (local) return { ...local };
    const { data } = await this.client.from('slot_holds').select('*').eq('id', holdId).single();
    if (!data) return null;
    const hold = data as SlotHold;
    if (hold.status === 'active' && new Date(hold.expires_at).getTime() <= Date.now()) {
      hold.status = 'expired';
    }
    return hold;
  }

  async purgeExpiredHolds(): Promise<number> {
    const localCount = this.purgeLocalExpiredHolds();
    const { data } = await this.client
      .from('slot_holds')
      .update({ status: 'expired' })
      .eq('status', 'active')
      .lte('expires_at', new Date().toISOString())
      .select('id');
    return localCount + (data?.length || 0);
  }

  async findOrCreateCustomer(input: {
    full_name: string;
    email: string;
    phone: string;
  }): Promise<{ id: string; full_name: string; email: string; phone: string; created: boolean }> {
    const cleanEmail = input.email.trim().toLowerCase();
    const { data: existing } = await this.client
      .from('customers')
      .select('*')
      .eq('email', cleanEmail)
      .maybeSingle();

    if (existing) {
      await this.client
        .from('customers')
        .update({ full_name: input.full_name.trim(), phone: input.phone.trim() })
        .eq('id', existing.id);
      return {
        id: existing.id,
        full_name: input.full_name.trim(),
        email: cleanEmail,
        phone: input.phone.trim(),
        created: false,
      };
    }

    const { data: created, error } = await this.client
      .from('customers')
      .insert({
        full_name: input.full_name.trim(),
        email: cleanEmail,
        phone: input.phone.trim(),
      })
      .select()
      .single();

    if (error || !created) {
      throw new DomainError('DATABASE_ERROR', error?.message || 'Failed to create customer.', 500);
    }

    return {
      id: created.id,
      full_name: created.full_name,
      email: created.email,
      phone: created.phone,
      created: true,
    };
  }

  async getEntityClinicId(
    entityType: 'slot' | 'service' | 'provider' | 'booking',
    idOrRef: string
  ): Promise<string | null> {
    if (entityType === 'service') {
      const { data } = await this.client
        .from('services')
        .select('clinic_id')
        .eq('id', idOrRef)
        .maybeSingle();
      return data ? (data as { clinic_id?: string }).clinic_id || DEFAULT_CLINIC_ID : null;
    }
    if (entityType === 'provider') {
      const { data } = await this.client
        .from('providers')
        .select('clinic_id')
        .eq('id', idOrRef)
        .maybeSingle();
      return data ? (data as { clinic_id?: string }).clinic_id || DEFAULT_CLINIC_ID : null;
    }
    if (entityType === 'slot') {
      const { data } = await this.client
        .from('availability_slots')
        .select('provider:providers(clinic_id)')
        .eq('id', idOrRef)
        .maybeSingle();
      if (!data) return null;
      const prov = (data as { provider?: { clinic_id?: string } }).provider;
      return prov?.clinic_id || DEFAULT_CLINIC_ID;
    }
    const { data } = await this.client
      .from('bookings')
      .select('provider:providers(clinic_id)')
      .eq('booking_reference', idOrRef.trim().toUpperCase())
      .maybeSingle();
    if (!data) return null;
    const prov = (data as { provider?: { clinic_id?: string } }).provider;
    return prov?.clinic_id || DEFAULT_CLINIC_ID;
  }

  async getAllBookings(): Promise<BookingWithDetails[]> {
    const { data, error } = await this.client
      .from('bookings')
      .select('*, customer:customers(*), service:services(*), provider:providers(*)')
      .order('appointment_date', { ascending: false });
    if (error) throw new DomainError('DATABASE_ERROR', error.message, 500);
    return (data || []).map((row: Record<string, unknown>) => ({
      ...(row as unknown as BookingWithDetails),
      start_time: normalizeTimeHHMM(String(row.start_time)),
      end_time: normalizeTimeHHMM(String(row.end_time)),
    }));
  }
}
