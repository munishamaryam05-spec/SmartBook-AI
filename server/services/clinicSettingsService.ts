import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CLINIC_ID, type AdapterId, type ClinicFaqItem, type ClinicSettings } from '../../shared/types';
import { isValidIsoDate, normalizeTimeHHMM, timeToMinutes } from '../lib/time';
import { DomainError } from '../repositories/types';

export function buildDefaultClinicSettings(): ClinicSettings {
  return {
    clinic_name: 'SmartBook Multispecialty Clinic',
    logo_url: '',
    primary_color: '#0f766e',
    welcome_message:
      'Hello! Book an appointment, check doctor availability, or manage your visit.',
    widget_position: 'bottom-right',
    public_api_base_url: '',
    reception_phone: '+91 80 4123 9900',
    selected_adapter_id: 'local-clinic',
    google_calendar_id: '',
    fhir_base_url: '',
    working_hours_start: '09:00',
    working_hours_end: '19:00',
    working_days: [0, 1, 2, 3, 4, 5, 6], // Sun-Sat open by default until customized
    holiday_dates: [],
    default_fee_inr: 500,
    service_fees_inr: {},
    require_payment_before_confirm: false,
    require_otp_before_confirm: false,
    allow_rescheduling: true,
    allow_cancellation: true,
    reschedule_cutoff_hours: 2,
    cancellation_cutoff_hours: 2,
    faqs: [
      {
        id: 'faq-parking',
        question: 'Is parking available at the clinic?',
        answer: 'Yes, free basement and visitor parking is available for all clinic patients.',
      },
      {
        id: 'faq-documents',
        question: 'What documents should I bring to my appointment?',
        answer: 'Please carry a valid photo ID, prior prescriptions, and your booking reference (SB-...).',
      },
      {
        id: 'faq-hours',
        question: 'What are the clinic consultation timings?',
        answer: 'Our clinic is open from 9:00 AM to 7:00 PM on working days. Use our schedule checker for live doctor slots.',
      },
    ],
    updated_at: new Date().toISOString(),
  };
}

function sanitizeSafeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed;
  }
  throw new DomainError(
    'INVALID_URL',
    'URLs must start with https://, http://, or /.',
    400
  );
}

export class ClinicSettingsService {
  private settings: ClinicSettings;
  private persistPath: string | null;
  private supabase: SupabaseClient | null;
  private clinicId: string;

  constructor(
    persistPath: string | null = path.resolve(process.cwd(), 'server/data/clinic-settings.json'),
    options?: { supabase?: SupabaseClient | null; clinicId?: string }
  ) {
    this.persistPath = persistPath;
    this.supabase = options?.supabase || null;
    this.clinicId = options?.clinicId || DEFAULT_CLINIC_ID;
    if (!this.supabase && persistPath && fs.existsSync(persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf-8')) as Partial<ClinicSettings>;
        this.settings = { ...buildDefaultClinicSettings(), ...parsed };
      } catch {
        this.settings = buildDefaultClinicSettings();
      }
    } else {
      this.settings = buildDefaultClinicSettings();
    }
  }

  private save(): void {
    if (this.supabase || !this.persistPath) return;
    fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
    fs.writeFileSync(this.persistPath, JSON.stringify(this.settings, null, 2), 'utf-8');
  }

  async syncFromSupabase(): Promise<ClinicSettings> {
    if (!this.supabase) return this.getSettings();
    const { data, error } = await this.supabase
      .from('clinic_settings')
      .select('*')
      .eq('clinic_id', this.clinicId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to load clinic settings: ${error.message}`, 500);
    }
    if (data) {
      const defaults = buildDefaultClinicSettings();
      const row = data as Record<string, unknown>;
      this.settings = {
        ...defaults,
        clinic_name: typeof row.clinic_name === 'string' ? row.clinic_name : defaults.clinic_name,
        logo_url: typeof row.logo_url === 'string' ? row.logo_url : defaults.logo_url,
        primary_color: typeof row.primary_color === 'string' ? row.primary_color : defaults.primary_color,
        welcome_message: typeof row.welcome_message === 'string' ? row.welcome_message : defaults.welcome_message,
        widget_position: row.widget_position === 'bottom-left' ? 'bottom-left' : 'bottom-right',
        public_api_base_url: typeof row.public_api_base_url === 'string' ? row.public_api_base_url : '',
        reception_phone: typeof row.reception_phone === 'string' ? row.reception_phone : defaults.reception_phone,
        selected_adapter_id: (row.selected_adapter_id as AdapterId) || defaults.selected_adapter_id,
        google_calendar_id: typeof row.google_calendar_id === 'string' ? row.google_calendar_id : '',
        fhir_base_url: typeof row.fhir_base_url === 'string' ? row.fhir_base_url : '',
        working_hours_start: typeof row.working_hours_start === 'string' ? row.working_hours_start : defaults.working_hours_start,
        working_hours_end: typeof row.working_hours_end === 'string' ? row.working_hours_end : defaults.working_hours_end,
        working_days: Array.isArray(row.working_days) ? (row.working_days as number[]) : defaults.working_days,
        holiday_dates: Array.isArray(row.holiday_dates) ? (row.holiday_dates as string[]) : defaults.holiday_dates,
        default_fee_inr: typeof row.default_fee_inr === 'number' ? row.default_fee_inr : defaults.default_fee_inr,
        service_fees_inr:
          row.service_fees_inr && typeof row.service_fees_inr === 'object'
            ? (row.service_fees_inr as Record<string, number>)
            : defaults.service_fees_inr,
        require_payment_before_confirm: Boolean(row.require_payment_before_confirm),
        require_otp_before_confirm: Boolean(row.require_otp_before_confirm),
        allow_rescheduling: row.allow_rescheduling !== false,
        allow_cancellation: row.allow_cancellation !== false,
        reschedule_cutoff_hours:
          typeof row.reschedule_cutoff_hours === 'number'
            ? row.reschedule_cutoff_hours
            : defaults.reschedule_cutoff_hours,
        cancellation_cutoff_hours:
          typeof row.cancellation_cutoff_hours === 'number'
            ? row.cancellation_cutoff_hours
            : defaults.cancellation_cutoff_hours,
        faqs: Array.isArray(row.faqs) ? (row.faqs as ClinicFaqItem[]) : defaults.faqs,
        updated_at: typeof row.updated_at === 'string' ? row.updated_at : defaults.updated_at,
      };
    }
    return this.getSettings();
  }

  async updateSettingsAsync(patch: Partial<ClinicSettings>): Promise<ClinicSettings> {
    const updated = this.updateSettings(patch);
    if (this.supabase) {
      const { error } = await this.supabase.from('clinic_settings').upsert(
        {
          clinic_id: this.clinicId,
          ...updated,
        },
        { onConflict: 'clinic_id' }
      );
      if (error) {
        throw new DomainError('DATABASE_ERROR', `Failed to save clinic settings: ${error.message}`, 500);
      }
    }
    return updated;
  }

  getSettings(): ClinicSettings {
    return {
      ...this.settings,
      working_days: [...this.settings.working_days],
      holiday_dates: [...this.settings.holiday_dates],
      service_fees_inr: { ...this.settings.service_fees_inr },
      faqs: (this.settings.faqs || []).map((f) => ({ ...f })),
    };
  }

  updateSettings(patch: Partial<ClinicSettings>): ClinicSettings {
    const next = this.getSettings();

    if (patch.clinic_name !== undefined) {
      const name = String(patch.clinic_name).trim();
      if (name.length < 2 || name.length > 80) {
        throw new DomainError('INVALID_CLINIC_NAME', 'Clinic name must be 2–80 characters.');
      }
      next.clinic_name = name;
    }

    if (patch.logo_url !== undefined) {
      next.logo_url = sanitizeSafeUrl(String(patch.logo_url));
    }

    if (patch.primary_color !== undefined) {
      const color = String(patch.primary_color).trim();
      if (!/^#[0-9a-fA-F]{3,6}$/.test(color)) {
        throw new DomainError('INVALID_COLOR', 'Primary color must be a valid hex code (e.g. #0f766e).');
      }
      next.primary_color = color;
    }

    if (patch.welcome_message !== undefined) {
      next.welcome_message = String(patch.welcome_message).trim().slice(0, 240);
    }

    if (patch.widget_position !== undefined) {
      next.widget_position =
        patch.widget_position === 'bottom-left' ? 'bottom-left' : 'bottom-right';
    }

    if (patch.public_api_base_url !== undefined) {
      next.public_api_base_url = sanitizeSafeUrl(String(patch.public_api_base_url)).replace(/\/$/, '');
    }

    if (patch.reception_phone !== undefined) {
      const phone = String(patch.reception_phone).trim();
      if (phone.length < 6) {
        throw new DomainError('INVALID_PHONE', 'Reception phone must be at least 6 characters.');
      }
      next.reception_phone = phone;
    }

    if (patch.selected_adapter_id !== undefined) {
      const id = String(patch.selected_adapter_id) as AdapterId;
      if (!['local-clinic', 'google-calendar', 'fhir-rest'].includes(id)) {
        throw new DomainError('ADAPTER_NOT_FOUND', `Unsupported adapter "${id}".`);
      }
      next.selected_adapter_id = id;
    }

    if (patch.google_calendar_id !== undefined) {
      next.google_calendar_id = String(patch.google_calendar_id).trim();
    }

    if (patch.fhir_base_url !== undefined) {
      next.fhir_base_url = sanitizeSafeUrl(String(patch.fhir_base_url)).replace(/\/$/, '');
    }

    if (patch.working_hours_start !== undefined) {
      const t = normalizeTimeHHMM(String(patch.working_hours_start));
      if (!t) throw new DomainError('INVALID_TIME', 'Working hours start must be HH:MM.');
      next.working_hours_start = t;
    }

    if (patch.working_hours_end !== undefined) {
      const t = normalizeTimeHHMM(String(patch.working_hours_end));
      if (!t) throw new DomainError('INVALID_TIME', 'Working hours end must be HH:MM.');
      next.working_hours_end = t;
    }

    if (timeToMinutes(next.working_hours_start) >= timeToMinutes(next.working_hours_end)) {
      throw new DomainError(
        'INVALID_WORKING_HOURS',
        'Working hours end time must be after start time.'
      );
    }

    if (patch.working_days !== undefined) {
      if (!Array.isArray(patch.working_days) || patch.working_days.length === 0) {
        throw new DomainError('INVALID_WORKING_DAYS', 'Select at least one working day.');
      }
      const validDays = Array.from(
        new Set(patch.working_days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
      ).sort();
      if (validDays.length === 0) {
        throw new DomainError('INVALID_WORKING_DAYS', 'Working days must be integers 0–6.');
      }
      next.working_days = validDays;
    }

    if (patch.holiday_dates !== undefined) {
      if (!Array.isArray(patch.holiday_dates)) {
        throw new DomainError('INVALID_HOLIDAYS', 'holiday_dates must be an array.');
      }
      const cleaned: string[] = [];
      for (const dt of patch.holiday_dates) {
        const s = String(dt).trim();
        if (!isValidIsoDate(s)) {
          throw new DomainError('INVALID_DATE', `Invalid holiday date "${s}". Use YYYY-MM-DD.`);
        }
        if (!cleaned.includes(s)) cleaned.push(s);
      }
      next.holiday_dates = cleaned.sort();
    }

    if (patch.default_fee_inr !== undefined) {
      const fee = Number(patch.default_fee_inr);
      if (!Number.isFinite(fee) || fee < 0 || fee > 100000) {
        throw new DomainError('INVALID_FEE', 'Default fee must be between 0 and 100000 INR.');
      }
      next.default_fee_inr = Math.round(fee);
    }

    if (patch.service_fees_inr !== undefined && patch.service_fees_inr !== null) {
      const cleanFees: Record<string, number> = {};
      for (const [svcId, rawFee] of Object.entries(patch.service_fees_inr)) {
        const fee = Number(rawFee);
        if (!Number.isFinite(fee) || fee < 0 || fee > 100000) {
          throw new DomainError('INVALID_FEE', `Invalid fee for service ${svcId}.`);
        }
        cleanFees[svcId] = Math.round(fee);
      }
      next.service_fees_inr = cleanFees;
    }

    if (patch.require_payment_before_confirm !== undefined) {
      next.require_payment_before_confirm = Boolean(patch.require_payment_before_confirm);
    }
    if (patch.require_otp_before_confirm !== undefined) {
      next.require_otp_before_confirm = Boolean(patch.require_otp_before_confirm);
    }
    if (patch.allow_rescheduling !== undefined) {
      next.allow_rescheduling = Boolean(patch.allow_rescheduling);
    }
    if (patch.allow_cancellation !== undefined) {
      next.allow_cancellation = Boolean(patch.allow_cancellation);
    }
    if (patch.reschedule_cutoff_hours !== undefined) {
      next.reschedule_cutoff_hours = Math.max(0, Math.min(72, Number(patch.reschedule_cutoff_hours) || 0));
    }
    if (patch.cancellation_cutoff_hours !== undefined) {
      next.cancellation_cutoff_hours = Math.max(0, Math.min(72, Number(patch.cancellation_cutoff_hours) || 0));
    }

    if (patch.faqs !== undefined) {
      if (!Array.isArray(patch.faqs)) {
        throw new DomainError('INVALID_FAQS', 'faqs must be an array.');
      }
      const cleanFaqs: ClinicFaqItem[] = [];
      for (const item of patch.faqs.slice(0, 30)) {
        const q = String(item?.question || '').trim().slice(0, 200);
        const a = String(item?.answer || '').trim().slice(0, 500);
        if (!q || !a) {
          throw new DomainError('INVALID_FAQ_ITEM', 'Each FAQ requires both a question and an answer.');
        }
        cleanFaqs.push({
          id: String(item?.id || '').trim() || `faq-${crypto.randomUUID().slice(0, 8)}`,
          question: q,
          answer: a,
        });
      }
      next.faqs = cleanFaqs;
    }

    next.updated_at = new Date().toISOString();
    this.settings = next;
    this.save();
    return this.getSettings();
  }

  isDateOpen(isoDate: string): { open: boolean; reason?: string } {
    if (!isValidIsoDate(isoDate)) {
      return { open: false, reason: 'Invalid date format.' };
    }
    if (this.settings.holiday_dates.includes(isoDate)) {
      return {
        open: false,
        reason: `Clinic is closed on ${isoDate} (scheduled holiday). Please pick another date.`,
      };
    }
    const [y, m, d] = isoDate.split('-').map(Number);
    const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (!this.settings.working_days.includes(dayOfWeek)) {
      return {
        open: false,
        reason: `Clinic is closed on ${isoDate} (outside working days). Please pick another date.`,
      };
    }
    return { open: true };
  }

  isWithinWorkingHours(startTimeHHMM: string): boolean {
    const startMin = timeToMinutes(startTimeHHMM);
    return (
      startMin >= timeToMinutes(this.settings.working_hours_start) &&
      startMin <= timeToMinutes(this.settings.working_hours_end)
    );
  }

  resolveServiceFee(serviceId: string, serviceFeeInr?: number, durationMinutes?: number): number {
    if (typeof this.settings.service_fees_inr[serviceId] === 'number') {
      return this.settings.service_fees_inr[serviceId];
    }
    if (typeof serviceFeeInr === 'number' && serviceFeeInr >= 0) {
      return serviceFeeInr;
    }
    if (durationMinutes && durationMinutes >= 60) return 900;
    if (durationMinutes && durationMinutes >= 45) return 800;
    return this.settings.default_fee_inr;
  }

  assertPolicyAllowsBooking(appointmentDate: string, startTime: string): void {
    const dateCheck = this.isDateOpen(appointmentDate);
    if (!dateCheck.open) {
      throw new DomainError('CLINIC_CLOSED', dateCheck.reason || 'Clinic is closed on this date.', 409);
    }
    if (!this.isWithinWorkingHours(startTime)) {
      throw new DomainError(
        'OUTSIDE_WORKING_HOURS',
        `Selected time ${startTime} is outside clinic working hours (${this.settings.working_hours_start}–${this.settings.working_hours_end}).`,
        409
      );
    }
  }

  assertPolicyAllowsModification(
    kind: 'reschedule' | 'cancel',
    appointmentDate: string,
    startTime: string
  ): void {
    if (kind === 'cancel' && !this.settings.allow_cancellation) {
      throw new DomainError(
        'CANCELLATION_DISABLED',
        `Self-service cancellation is disabled by clinic policy. Please call reception at ${this.settings.reception_phone}.`,
        403
      );
    }
    if (kind === 'reschedule' && !this.settings.allow_rescheduling) {
      throw new DomainError(
        'RESCHEDULING_DISABLED',
        `Self-service rescheduling is disabled by clinic policy. Please call reception at ${this.settings.reception_phone}.`,
        403
      );
    }

    const cutoffHours =
      kind === 'cancel'
        ? this.settings.cancellation_cutoff_hours
        : this.settings.reschedule_cutoff_hours;
    if (cutoffHours > 0) {
      const apptMs = new Date(`${appointmentDate}T${normalizeTimeHHMM(startTime)}:00`).getTime();
      const diffHours = (apptMs - Date.now()) / (1000 * 60 * 60);
      if (Number.isFinite(diffHours) && diffHours < cutoffHours) {
        throw new DomainError(
          'CUTOFF_WINDOW_PASSED',
          `Appointments cannot be ${kind === 'cancel' ? 'cancelled' : 'rescheduled'} within ${cutoffHours} hours of the scheduled time. Please call reception at ${this.settings.reception_phone}.`,
          409
        );
      }
    }
  }

  matchFaq(query: string): ClinicFaqItem | null {
    const faqs = this.settings.faqs || [];
    if (faqs.length === 0) return null;

    const stopWords = new Set([
      'what', 'when', 'where', 'which', 'how', 'does', 'is', 'are', 'the', 'for', 'and', 'with',
      'you', 'your', 'our', 'can', 'should', 'have', 'clinic', 'appointment', 'there', 'any', 'do', 'to', 'at', 'in', 'of', 'my', 'i',
    ]);
    const tokenize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w));

    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return null;

    let best: { item: ClinicFaqItem; score: number } | null = null;
    for (const faq of faqs) {
      const qTokens = tokenize(faq.question);
      const aTokens = tokenize(faq.answer);
      let hits = 0;
      for (const qt of queryTokens) {
        if (qTokens.some((t) => t === qt || t.includes(qt) || qt.includes(t))) {
          hits += 2;
        } else if (aTokens.some((t) => t === qt)) {
          hits += 1;
        }
      }
      if (hits >= 2 && (!best || hits > best.score)) {
        best = { item: faq, score: hits };
      }
    }
    return best ? best.item : null;
  }
}
