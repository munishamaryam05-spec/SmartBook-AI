import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CLINIC_ID,
  type AdminDoctorQueueEntry,
  type AdminDoctorQueueSummary,
  type BookingWithDetails,
  type OpdQueueEntry,
  type OpdQueueStatus,
  type PatientLiveQueueItem,
  type Provider,
  type Service,
} from '../../shared/types';
import { DomainError } from '../repositories/types';

const ALLOWED_TRANSITIONS: Record<OpdQueueStatus, OpdQueueStatus[]> = {
  waiting: ['in_consultation', 'completed', 'no_show'],
  in_consultation: ['completed', 'no_show'],
  completed: [],
  no_show: [],
};

interface OpdQueueDbState {
  entries: OpdQueueEntry[];
}

export class OpdQueueService {
  private entries: OpdQueueEntry[] = [];
  private persistPath: string | null;
  private supabase: SupabaseClient | null;

  constructor(
    persistPath: string | null = path.resolve(process.cwd(), 'server/data/opd-queue.json'),
    supabase: SupabaseClient | null = null
  ) {
    this.persistPath = persistPath;
    this.supabase = supabase;

    if (!this.supabase && persistPath && fs.existsSync(persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf-8')) as OpdQueueDbState;
        this.entries = Array.isArray(parsed.entries) ? parsed.entries : [];
      } catch {
        this.entries = [];
      }
    }
  }

  private save(): void {
    if (this.supabase || !this.persistPath) return;
    fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
    fs.writeFileSync(this.persistPath, JSON.stringify({ entries: this.entries }, null, 2), 'utf-8');
  }

  private mapRow(row: Record<string, unknown>): OpdQueueEntry {
    return {
      id: String(row.id),
      clinic_id: String(row.clinic_id),
      booking_id: String(row.booking_id),
      booking_reference: String(row.booking_reference),
      provider_id: String(row.provider_id),
      provider_name: String(row.provider_name),
      service_id: String(row.service_id),
      service_name: String(row.service_name),
      appointment_date: String(row.appointment_date).slice(0, 10),
      start_time: String(row.start_time).slice(0, 5),
      queue_token: String(row.queue_token),
      token_number: Number(row.token_number),
      queue_status: row.queue_status as OpdQueueStatus,
      avg_consultation_minutes: Number(row.avg_consultation_minutes || 15),
      checked_in_at: String(row.checked_in_at),
      consultation_started_at: row.consultation_started_at
        ? String(row.consultation_started_at)
        : undefined,
      consultation_ended_at: row.consultation_ended_at
        ? String(row.consultation_ended_at)
        : undefined,
      updated_at: String(row.updated_at),
    };
  }

  private async listEntriesByClinic(
    clinicId: string,
    appointmentDate?: string,
    providerId?: string
  ): Promise<OpdQueueEntry[]> {
    if (!this.supabase) {
      return this.entries
        .filter(
          (e) =>
            e.clinic_id === clinicId &&
            (!appointmentDate || e.appointment_date === appointmentDate) &&
            (!providerId || e.provider_id === providerId)
        )
        .sort((a, b) => a.token_number - b.token_number)
        .map((e) => ({ ...e }));
    }

    let query = this.supabase
      .from('opd_queue_entries')
      .select('*')
      .eq('clinic_id', clinicId)
      .order('token_number', { ascending: true });
    if (appointmentDate) query = query.eq('appointment_date', appointmentDate);
    if (providerId) query = query.eq('provider_id', providerId);

    const { data, error } = await query;
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to load OPD queue: ${error.message}`, 500);
    }
    return ((data || []) as Record<string, unknown>[]).map((r) => this.mapRow(r));
  }

  private async getEntryById(entryId: string): Promise<OpdQueueEntry | null> {
    if (!this.supabase) {
      const found = this.entries.find((e) => e.id === entryId);
      return found ? { ...found } : null;
    }
    const { data, error } = await this.supabase
      .from('opd_queue_entries')
      .select('*')
      .eq('id', entryId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to fetch queue entry: ${error.message}`, 500);
    }
    return data ? this.mapRow(data as Record<string, unknown>) : null;
  }

  private async getEntryByBookingId(bookingId: string): Promise<OpdQueueEntry | null> {
    if (!this.supabase) {
      const found = this.entries.find((e) => e.booking_id === bookingId);
      return found ? { ...found } : null;
    }
    const { data, error } = await this.supabase
      .from('opd_queue_entries')
      .select('*')
      .eq('booking_id', bookingId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to check existing queue entry: ${error.message}`, 500);
    }
    return data ? this.mapRow(data as Record<string, unknown>) : null;
  }

  private async persistUpdate(entry: OpdQueueEntry): Promise<OpdQueueEntry> {
    if (!this.supabase) {
      const idx = this.entries.findIndex((e) => e.id === entry.id);
      if (idx >= 0) this.entries[idx] = { ...entry };
      this.save();
      return { ...entry };
    }

    const { data, error } = await this.supabase
      .from('opd_queue_entries')
      .update({
        queue_status: entry.queue_status,
        consultation_started_at: entry.consultation_started_at || null,
        consultation_ended_at: entry.consultation_ended_at || null,
        updated_at: entry.updated_at,
      })
      .eq('id', entry.id)
      .select('*')
      .single();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to update queue entry: ${error.message}`, 500);
    }
    return this.mapRow(data as Record<string, unknown>);
  }

  private computeAverageMinutes(entries: OpdQueueEntry[], defaultMinutes = 15): number {
    const durations = entries
      .filter(
        (e) =>
          e.queue_status === 'completed' &&
          e.consultation_started_at &&
          e.consultation_ended_at
      )
      .map((e) => {
        const diffMs =
          new Date(e.consultation_ended_at!).getTime() -
          new Date(e.consultation_started_at!).getTime();
        return Math.round(diffMs / 60000);
      })
      .filter((m) => Number.isFinite(m) && m >= 5 && m <= 90);

    if (durations.length === 0) return Math.max(5, defaultMinutes || 15);
    const sum = durations.reduce((acc, m) => acc + m, 0);
    return Math.round(sum / durations.length);
  }

  private resolveDoctorStatus(activeEntries: OpdQueueEntry[]): string {
    if (activeEntries.some((e) => e.queue_status === 'in_consultation')) {
      return 'In Consultation';
    }
    if (activeEntries.some((e) => e.queue_status === 'waiting')) {
      return 'Active Queue (Waiting Patients)';
    }
    if (activeEntries.some((e) => e.queue_status === 'completed')) {
      return 'Available (Consultation Completed)';
    }
    return 'Awaiting Check-In';
  }

  async checkInPatient(booking: BookingWithDetails): Promise<OpdQueueEntry> {
    if (booking.status !== 'confirmed') {
      throw new DomainError(
        'INVALID_BOOKING_FOR_CHECKIN',
        `Only confirmed appointments can be checked in (current status: ${booking.status}).`,
        409
      );
    }

    const existing = await this.getEntryByBookingId(booking.id);
    if (existing) {
      throw new DomainError(
        'DUPLICATE_CHECK_IN',
        `Booking ${booking.booking_reference} is already checked in with token ${existing.queue_token}.`,
        409
      );
    }

    const clinicId = booking.service.clinic_id || DEFAULT_CLINIC_ID;
    const sameDayQueue = await this.listEntriesByClinic(
      clinicId,
      booking.appointment_date,
      booking.provider_id
    );
    const nextTokenNum =
      sameDayQueue.reduce((max, e) => Math.max(max, e.token_number), 0) + 1;
    const queueToken = `Q-${String(nextTokenNum).padStart(3, '0')}`;
    const now = new Date().toISOString();

    const entry: OpdQueueEntry = {
      id: crypto.randomUUID(),
      clinic_id: clinicId,
      booking_id: booking.id,
      booking_reference: booking.booking_reference,
      provider_id: booking.provider_id,
      provider_name: booking.provider.provider_name,
      service_id: booking.service_id,
      service_name: booking.service.service_name,
      appointment_date: booking.appointment_date,
      start_time: booking.start_time,
      queue_token: queueToken,
      token_number: nextTokenNum,
      queue_status: 'waiting',
      avg_consultation_minutes: this.computeAverageMinutes(
        sameDayQueue,
        booking.service.duration_minutes || 15
      ),
      checked_in_at: now,
      updated_at: now,
    };

    if (!this.supabase) {
      this.entries.push(entry);
      this.save();
      return { ...entry };
    }

    const { data, error } = await this.supabase
      .from('opd_queue_entries')
      .insert(entry)
      .select('*')
      .single();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to check in patient: ${error.message}`, 500);
    }
    return this.mapRow(data as Record<string, unknown>);
  }

  async updateQueueStatus(
    clinicId: string,
    entryId: string,
    nextStatus: OpdQueueStatus
  ): Promise<OpdQueueEntry> {
    const entry = await this.getEntryById(entryId);
    if (!entry) {
      throw new DomainError('QUEUE_ENTRY_NOT_FOUND', 'Queue entry not found.', 404);
    }
    if (entry.clinic_id !== clinicId) {
      throw new DomainError(
        'CLINIC_ACCESS_DENIED',
        'You do not have permission to manage another clinic’s queue.',
        403
      );
    }

    if (entry.queue_status === nextStatus) {
      return entry;
    }
    if (!ALLOWED_TRANSITIONS[entry.queue_status].includes(nextStatus)) {
      throw new DomainError(
        'INVALID_QUEUE_TRANSITION',
        `Cannot transition queue status from "${entry.queue_status}" to "${nextStatus}".`,
        409
      );
    }

    if (nextStatus === 'in_consultation') {
      const sameQueue = await this.listEntriesByClinic(
        entry.clinic_id,
        entry.appointment_date,
        entry.provider_id
      );
      const alreadyInConsult = sameQueue.find(
        (e) => e.id !== entry.id && e.queue_status === 'in_consultation'
      );
      if (alreadyInConsult) {
        throw new DomainError(
          'CONSULTATION_IN_PROGRESS',
          `Token ${alreadyInConsult.queue_token} is currently in consultation. Complete or advance it first.`,
          409
        );
      }
      entry.consultation_started_at = new Date().toISOString();
    }

    if (nextStatus === 'completed') {
      if (!entry.consultation_started_at) {
        entry.consultation_started_at = entry.checked_in_at;
      }
      entry.consultation_ended_at = new Date().toISOString();
    }

    entry.queue_status = nextStatus;
    entry.updated_at = new Date().toISOString();
    return this.persistUpdate(entry);
  }

  async advanceDoctorQueue(
    clinicId: string,
    providerId: string,
    appointmentDate: string,
    cancelledBookingIds: Set<string> = new Set()
  ): Promise<{
    completedEntry: OpdQueueEntry | null;
    startedEntry: OpdQueueEntry | null;
  }> {
    const queue = await this.listEntriesByClinic(clinicId, appointmentDate, providerId);
    const active = queue.filter((e) => !cancelledBookingIds.has(e.booking_id));
    const current = active.find((e) => e.queue_status === 'in_consultation') || null;
    const nextWaiting = active.find((e) => e.queue_status === 'waiting') || null;

    if (!current && !nextWaiting) {
      throw new DomainError(
        'QUEUE_EMPTY',
        'No active patients waiting or in consultation for this doctor.',
        409
      );
    }

    let completedEntry: OpdQueueEntry | null = null;
    let startedEntry: OpdQueueEntry | null = null;

    if (current) {
      completedEntry = await this.updateQueueStatus(clinicId, current.id, 'completed');
    }
    if (nextWaiting) {
      startedEntry = await this.updateQueueStatus(clinicId, nextWaiting.id, 'in_consultation');
    }

    return { completedEntry, startedEntry };
  }

  async getAdminDoctorQueues(params: {
    clinicId: string;
    appointmentDate: string;
    providers: Provider[];
    services: Service[];
    bookings: BookingWithDetails[];
    providerId?: string;
  }): Promise<AdminDoctorQueueSummary[]> {
    const { clinicId, appointmentDate, providers, services, bookings, providerId } = params;
    const serviceMap = new Map(services.map((s) => [s.id, s]));
    const bookingMap = new Map(bookings.map((b) => [b.id, b]));
    const allEntries = await this.listEntriesByClinic(clinicId, appointmentDate, providerId);

    const targetProviders = providers.filter(
      (p) =>
        p.is_active &&
        (p.clinic_id || DEFAULT_CLINIC_ID) === clinicId &&
        (!providerId || p.id === providerId)
    );

    return targetProviders.map((prov) => {
      const svc = serviceMap.get(prov.service_id);
      const provEntries = allEntries.filter((e) => {
        if (e.provider_id !== prov.id) return false;
        const b = bookingMap.get(e.booking_id);
        return !b || b.status !== 'cancelled';
      });
      const checkedInBookingIds = new Set(allEntries.map((e) => e.booking_id));
      const avgMinutes = this.computeAverageMinutes(
        provEntries,
        svc?.duration_minutes || 15
      );

      const adminEntries: AdminDoctorQueueEntry[] = provEntries.map((e) => {
        const b = bookingMap.get(e.booking_id);
        return {
          ...e,
          patient_name: b?.customer.full_name || 'Patient',
          patient_phone: b?.customer.phone || '',
        };
      });

      const eligible = bookings
        .filter(
          (b) =>
            b.provider_id === prov.id &&
            b.appointment_date === appointmentDate &&
            b.status === 'confirmed' &&
            !checkedInBookingIds.has(b.id)
        )
        .map((b) => ({
          booking_id: b.id,
          booking_reference: b.booking_reference,
          patient_name: b.customer.full_name,
          start_time: b.start_time,
          service_name: b.service.service_name,
        }));

      const lastUpdated =
        provEntries.reduce(
          (latest, e) => (e.updated_at > latest ? e.updated_at : latest),
          ''
        ) || new Date().toISOString();

      return {
        provider_id: prov.id,
        provider_name: prov.provider_name,
        service_name: svc?.service_name || 'Consultation',
        appointment_date: appointmentDate,
        doctor_status: this.resolveDoctorStatus(provEntries),
        waiting_count: provEntries.filter((e) => e.queue_status === 'waiting').length,
        in_consultation_count: provEntries.filter((e) => e.queue_status === 'in_consultation')
          .length,
        completed_count: provEntries.filter((e) => e.queue_status === 'completed').length,
        no_show_count: provEntries.filter((e) => e.queue_status === 'no_show').length,
        avg_consultation_minutes: avgMinutes,
        entries: adminEntries,
        eligible_appointments: eligible,
        last_updated_at: lastUpdated,
      };
    });
  }

  async getPatientLiveQueue(params: {
    ownBookings: BookingWithDetails[];
    allClinicBookingsByClinic: Map<string, BookingWithDetails[]>;
  }): Promise<PatientLiveQueueItem[]> {
    const activeBookings = params.ownBookings.filter((b) => b.status === 'confirmed');
    const items: PatientLiveQueueItem[] = [];

    for (const b of activeBookings) {
      const clinicId = b.service.clinic_id || DEFAULT_CLINIC_ID;
      const clinicBookings = params.allClinicBookingsByClinic.get(clinicId) || [];
      const cancelledIds = new Set(
        clinicBookings.filter((cb) => cb.status === 'cancelled').map((cb) => cb.id)
      );

      const dayEntries = (
        await this.listEntriesByClinic(clinicId, b.appointment_date, b.provider_id)
      ).filter((e) => !cancelledIds.has(e.booking_id));

      const mine = dayEntries.find((e) => e.booking_id === b.id);
      const avgMinutes = this.computeAverageMinutes(
        dayEntries,
        b.service.duration_minutes || 15
      );
      const doctorStatus = this.resolveDoctorStatus(dayEntries);
      const hasInConsult = dayEntries.some((e) => e.queue_status === 'in_consultation');
      const lastUpdated =
        dayEntries.reduce((latest, e) => (e.updated_at > latest ? e.updated_at : latest), '') ||
        new Date().toISOString();

      if (!mine) {
        const activeAhead = dayEntries.filter(
          (e) => e.queue_status === 'waiting' || e.queue_status === 'in_consultation'
        ).length;
        items.push({
          booking_reference: b.booking_reference,
          provider_id: b.provider_id,
          provider_name: b.provider.provider_name,
          service_name: b.service.service_name,
          appointment_date: b.appointment_date,
          start_time: b.start_time,
          checked_in: false,
          patients_ahead: activeAhead,
          doctor_status: doctorStatus,
          estimated_wait_minutes: activeAhead * avgMinutes,
          is_estimate: true,
          turn_approaching: false,
          last_updated_at: lastUpdated,
        });
        continue;
      }

      if (mine.queue_status === 'completed' || mine.queue_status === 'no_show') {
        items.push({
          booking_reference: b.booking_reference,
          provider_id: b.provider_id,
          provider_name: b.provider.provider_name,
          service_name: b.service.service_name,
          appointment_date: b.appointment_date,
          start_time: b.start_time,
          checked_in: true,
          queue_token: mine.queue_token,
          queue_status: mine.queue_status,
          patients_ahead: 0,
          doctor_status: doctorStatus,
          estimated_wait_minutes: 0,
          is_estimate: true,
          turn_approaching: false,
          last_updated_at: mine.updated_at,
        });
        continue;
      }

      if (mine.queue_status === 'in_consultation') {
        items.push({
          booking_reference: b.booking_reference,
          provider_id: b.provider_id,
          provider_name: b.provider.provider_name,
          service_name: b.service.service_name,
          appointment_date: b.appointment_date,
          start_time: b.start_time,
          checked_in: true,
          queue_token: mine.queue_token,
          queue_status: mine.queue_status,
          patients_ahead: 0,
          doctor_status: doctorStatus,
          estimated_wait_minutes: 0,
          is_estimate: true,
          turn_approaching: true,
          last_updated_at: mine.updated_at,
        });
        continue;
      }

      const waitingAhead = dayEntries.filter(
        (e) => e.queue_status === 'waiting' && e.token_number < mine.token_number
      ).length;
      const estimatedWait = (waitingAhead + (hasInConsult ? 1 : 0)) * avgMinutes;

      items.push({
        booking_reference: b.booking_reference,
        provider_id: b.provider_id,
        provider_name: b.provider.provider_name,
        service_name: b.service.service_name,
        appointment_date: b.appointment_date,
        start_time: b.start_time,
        checked_in: true,
        queue_token: mine.queue_token,
        queue_status: mine.queue_status,
        patients_ahead: waitingAhead,
        doctor_status: doctorStatus,
        estimated_wait_minutes: estimatedWait,
        is_estimate: true,
        turn_approaching: waitingAhead <= 1,
        last_updated_at: lastUpdated,
      });
    }

    return items;
  }
}
