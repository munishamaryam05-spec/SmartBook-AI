import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AdapterId, AuditEventType, AuditLogEntry, ConsentRecord } from '../../shared/types';
import { DomainError } from '../repositories/types';

export const DPDP_NOTICE_SUMMARY =
  'We collect your name, email, and phone solely to hold, verify, and manage your clinic appointment under the Digital Personal Data Protection (DPDP) Act, 2023. No medical diagnoses or card secrets are stored by the AI assistant.';

const REDACTED_KEYS = new Set([
  'otp',
  'test_otp',
  'otp_secret',
  'password',
  'secret',
  'token',
  'signature',
  'checkout_token',
  'email',
  'phone',
  'full_name',
]);

function sanitizeMetadata(
  raw?: Record<string, string | number | boolean | null | undefined>
): Record<string, string | number | boolean | null> {
  if (!raw) return {};
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = '[REDACTED]';
      continue;
    }
    clean[key] = val;
  }
  return clean;
}

export class PrivacyAuditService {
  private consents = new Map<string, ConsentRecord>();
  private logs: AuditLogEntry[] = [];
  private supabase: SupabaseClient | null;

  constructor(supabase: SupabaseClient | null = null) {
    this.supabase = supabase;
  }

  private async persistConsent(
    record: ConsentRecord,
    extra?: { clinic_id?: string; patient_account_id?: string }
  ): Promise<void> {
    if (!this.supabase) return;
    const { error } = await this.supabase.from('consent_records').insert({
      id: record.id,
      session_id: record.session_id || null,
      accepted: record.accepted,
      purpose: record.purpose,
      policy_version: record.policy_version,
      notice_summary: record.notice_summary,
      locale: record.locale || 'en',
      clinic_id: extra?.clinic_id || null,
      patient_account_id: extra?.patient_account_id || null,
      recorded_at: record.recorded_at,
    });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to persist consent record: ${error.message}`, 500);
    }
  }

  private async persistAuditLog(entry: AuditLogEntry): Promise<void> {
    if (!this.supabase) return;
    const { error } = await this.supabase.from('audit_logs').insert({
      id: entry.id,
      event_type: entry.event_type,
      actor: entry.actor,
      entity_type: entry.entity_type,
      entity_id: entry.entity_id || null,
      clinic_id: entry.clinic_id || null,
      adapter_id: entry.adapter_id || null,
      summary: entry.summary,
      metadata: entry.metadata,
      created_at: entry.created_at,
    });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to persist audit log: ${error.message}`, 500);
    }
  }

  recordConsent(input: {
    accepted: boolean;
    purpose?: string;
    session_id?: string;
    locale?: string;
  }): ConsentRecord {
    if (input.accepted !== true) {
      throw new DomainError(
        'CONSENT_REQUIRED',
        'Explicit patient consent is required before collecting personal contact details.',
        400
      );
    }

    const record: ConsentRecord = {
      id: crypto.randomUUID(),
      session_id: input.session_id,
      accepted: true,
      purpose:
        input.purpose?.trim() ||
        'Appointment scheduling, slot confirmation, and clinic reminders',
      policy_version: '2026-dpdp-v1',
      notice_summary: DPDP_NOTICE_SUMMARY,
      locale: input.locale || 'en',
      recorded_at: new Date().toISOString(),
    };
    this.consents.set(record.id, record);

    this.logEvent({
      event_type: 'consent_recorded',
      actor: 'patient',
      entity_type: 'consent',
      entity_id: record.id,
      summary: 'Explicit DPDP privacy consent recorded',
      metadata: {
        policy_version: record.policy_version,
        locale: record.locale || 'en',
        accepted: true,
      },
    });

    return { ...record };
  }

  async recordConsentAsync(input: {
    accepted: boolean;
    purpose?: string;
    session_id?: string;
    locale?: string;
    clinic_id?: string;
    patient_account_id?: string;
  }): Promise<ConsentRecord> {
    if (input.accepted !== true) {
      throw new DomainError(
        'CONSENT_REQUIRED',
        'Explicit patient consent is required before collecting personal contact details.',
        400
      );
    }

    const record: ConsentRecord = {
      id: crypto.randomUUID(),
      session_id: input.session_id,
      accepted: true,
      purpose:
        input.purpose?.trim() ||
        'Appointment scheduling, slot confirmation, and clinic reminders',
      policy_version: '2026-dpdp-v1',
      notice_summary: DPDP_NOTICE_SUMMARY,
      locale: input.locale || 'en',
      recorded_at: new Date().toISOString(),
    };
    this.consents.set(record.id, record);
    await this.persistConsent(record, {
      clinic_id: input.clinic_id,
      patient_account_id: input.patient_account_id,
    });
    await this.logEventAsync({
      event_type: 'consent_recorded',
      actor: 'patient',
      entity_type: 'consent',
      entity_id: record.id,
      clinic_id: input.clinic_id,
      summary: 'Explicit DPDP privacy consent recorded',
      metadata: {
        policy_version: record.policy_version,
        locale: record.locale || 'en',
        accepted: true,
      },
    });
    return { ...record };
  }

  assertValidConsent(consentId?: string): ConsentRecord {
    if (!consentId) {
      throw new DomainError(
        'CONSENT_REQUIRED',
        'Explicit consent must be recorded before confirming personal details.',
        400
      );
    }
    const found = this.consents.get(consentId);
    if (!found || !found.accepted) {
      throw new DomainError(
        'CONSENT_REQUIRED',
        'Recorded privacy consent was not found or was not accepted.',
        400
      );
    }
    return { ...found };
  }

  async assertValidConsentAsync(consentId?: string): Promise<ConsentRecord> {
    if (!consentId) {
      throw new DomainError(
        'CONSENT_REQUIRED',
        'Explicit consent must be recorded before confirming personal details.',
        400
      );
    }
    const cached = this.consents.get(consentId);
    if (cached?.accepted) {
      return { ...cached };
    }
    if (this.supabase) {
      const { data, error } = await this.supabase
        .from('consent_records')
        .select('id, session_id, accepted, purpose, policy_version, notice_summary, locale, recorded_at')
        .eq('id', consentId)
        .maybeSingle();
      if (error) {
        throw new DomainError('DATABASE_ERROR', `Failed to verify consent: ${error.message}`, 500);
      }
      if (data && data.accepted === true) {
        const record = data as ConsentRecord;
        this.consents.set(record.id, record);
        return { ...record };
      }
    }
    throw new DomainError(
      'CONSENT_REQUIRED',
      'Recorded privacy consent was not found or was not accepted.',
      400
    );
  }

  private buildAuditEntry(input: {
    event_type: AuditEventType;
    actor: AuditLogEntry['actor'];
    entity_type: AuditLogEntry['entity_type'];
    entity_id?: string;
    clinic_id?: string;
    adapter_id?: AdapterId;
    summary: string;
    metadata?: Record<string, string | number | boolean | null | undefined>;
  }): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: crypto.randomUUID(),
      event_type: input.event_type,
      actor: input.actor,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      clinic_id: input.clinic_id,
      adapter_id: input.adapter_id,
      summary: input.summary,
      metadata: sanitizeMetadata(input.metadata),
      created_at: new Date().toISOString(),
    };
    this.logs.unshift(entry);
    if (this.logs.length > 500) {
      this.logs.length = 500;
    }
    return entry;
  }

  logEvent(input: {
    event_type: AuditEventType;
    actor: AuditLogEntry['actor'];
    entity_type: AuditLogEntry['entity_type'];
    entity_id?: string;
    clinic_id?: string;
    adapter_id?: AdapterId;
    summary: string;
    metadata?: Record<string, string | number | boolean | null | undefined>;
  }): AuditLogEntry {
    const entry = this.buildAuditEntry(input);
    if (this.supabase) {
      void this.persistAuditLog(entry).catch(() => undefined);
    }
    return { ...entry };
  }

  async logEventAsync(input: {
    event_type: AuditEventType;
    actor: AuditLogEntry['actor'];
    entity_type: AuditLogEntry['entity_type'];
    entity_id?: string;
    clinic_id?: string;
    adapter_id?: AdapterId;
    summary: string;
    metadata?: Record<string, string | number | boolean | null | undefined>;
  }): Promise<AuditLogEntry> {
    const entry = this.buildAuditEntry(input);
    await this.persistAuditLog(entry);
    return { ...entry };
  }

  listLogs(filter?: { event_type?: string; limit?: number }): AuditLogEntry[] {
    const filtered = filter?.event_type
      ? this.logs.filter((l) => l.event_type === filter.event_type)
      : this.logs;
    const limit = Math.min(200, Math.max(1, Number(filter?.limit ?? 100)));
    return filtered.slice(0, limit).map((l) => ({ ...l, metadata: { ...l.metadata } }));
  }

  async listLogsAsync(filter?: {
    event_type?: string;
    clinic_id?: string;
    limit?: number;
  }): Promise<AuditLogEntry[]> {
    if (!this.supabase) {
      const list = this.listLogs(filter);
      return filter?.clinic_id
        ? list.filter((l) => !l.clinic_id || l.clinic_id === filter.clinic_id)
        : list;
    }
    const limit = Math.min(200, Math.max(1, Number(filter?.limit ?? 100)));
    let query = this.supabase
      .from('audit_logs')
      .select('id, event_type, actor, entity_type, entity_id, clinic_id, adapter_id, summary, metadata, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (filter?.event_type) {
      query = query.eq('event_type', filter.event_type);
    }
    if (filter?.clinic_id) {
      query = query.or(`clinic_id.eq.${filter.clinic_id},clinic_id.is.null`);
    }
    const { data, error } = await query;
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to load audit logs: ${error.message}`, 500);
    }
    return ((data || []) as AuditLogEntry[]).map((row) => ({
      ...row,
      metadata: sanitizeMetadata(row.metadata),
    }));
  }
}
