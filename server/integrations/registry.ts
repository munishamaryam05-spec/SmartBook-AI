import type {
  AdapterConnectionTestResult,
  AdapterId,
  ClinicIntegrationAdapterInfo,
} from '../../shared/types';
import type { AppConfig } from '../config';
import { DomainError, type BookingRepository } from '../repositories/types';
import { FhirRestAdapter } from './fhirRestAdapter';
import { GoogleCalendarAdapter } from './googleCalendarAdapter';
import { LocalClinicAdapter } from './localClinicAdapter';
import type { ClinicIntegrationAdapter } from './types';

export class AdapterRegistry {
  private adapters = new Map<AdapterId, ClinicIntegrationAdapter>();
  private storageMode: 'supabase' | 'demo';

  constructor(
    private repo: BookingRepository,
    private config: AppConfig
  ) {
    this.storageMode = config.supabaseUrl && config.supabaseServiceRoleKey ? 'supabase' : 'demo';
    const local = new LocalClinicAdapter(repo, this.storageMode);
    const gcal = new GoogleCalendarAdapter(
      repo,
      config.googleCalendarId,
      config.googleCalendarAccessToken
    );
    const fhir = new FhirRestAdapter(repo, config.fhirBaseUrl);

    this.adapters.set(local.id, local);
    this.adapters.set(gcal.id, gcal);
    this.adapters.set(fhir.id, fhir);
  }

  getAdapter(adapterId?: string): ClinicIntegrationAdapter {
    const id = (adapterId || 'local-clinic') as AdapterId;
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new DomainError(
        'ADAPTER_NOT_FOUND',
        `Integration adapter "${id}" is not registered.`,
        400
      );
    }
    return adapter;
  }

  listAdapters(): ClinicIntegrationAdapterInfo[] {
    return Array.from(this.adapters.values()).map((a) => a.info);
  }

  async testConnection(
    adapterId: AdapterId,
    override?: { google_calendar_id?: string; fhir_base_url?: string }
  ): Promise<AdapterConnectionTestResult> {
    const checked_at = new Date().toISOString();

    if (adapterId === 'local-clinic') {
      const { services } = await this.repo.listServices();
      return {
        adapter_id: 'local-clinic',
        mode: this.storageMode === 'supabase' ? 'live' : 'local',
        status: 'connected',
        message:
          this.storageMode === 'supabase'
            ? `Connected to Supabase clinic repository (${services.length} active services).`
            : `Local Clinic Demo repository active (${services.length} active services).`,
        checked_at,
      };
    }

    if (adapterId === 'google-calendar') {
      const calendarId = (override?.google_calendar_id ?? this.config.googleCalendarId).trim();
      const hasToken = Boolean(this.config.googleCalendarAccessToken);

      if (!hasToken) {
        return {
          adapter_id: 'google-calendar',
          mode: 'sandbox',
          status: 'sandbox_ready',
          message: calendarId
            ? `Calendar ID "${calendarId}" saved; running in Sandbox Mode because GOOGLE_CALENDAR_ACCESS_TOKEN is not configured.`
            : 'Running in Sandbox Mode (simulated free/busy & event sync). Set GOOGLE_CALENDAR_ID & GOOGLE_CALENDAR_ACCESS_TOKEN on backend for live sync.',
          checked_at,
        };
      }
      if (!calendarId) {
        return {
          adapter_id: 'google-calendar',
          mode: 'sandbox',
          status: 'invalid_config',
          message: 'Google Calendar ID is required when access token is configured.',
          checked_at,
        };
      }
      return {
        adapter_id: 'google-calendar',
        mode: 'live',
        status: 'connected',
        message: `Google Calendar credentials configured for "${calendarId}".`,
        checked_at,
      };
    }

    if (adapterId === 'fhir-rest') {
      const baseUrl = (override?.fhir_base_url ?? this.config.fhirBaseUrl).trim();
      if (!baseUrl) {
        return {
          adapter_id: 'fhir-rest',
          mode: 'sandbox',
          status: 'sandbox_ready',
          message:
            'Running in FHIR R4 Sandbox Mode (simulated Patient/Slot/Appointment server). Set FHIR_BASE_URL for an external FHIR endpoint.',
          checked_at,
        };
      }
      if (!/^https?:\/\//i.test(baseUrl)) {
        return {
          adapter_id: 'fhir-rest',
          mode: 'sandbox',
          status: 'invalid_config',
          message: 'FHIR Base URL must start with https:// or http://.',
          checked_at,
        };
      }
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const resp = await fetch(`${baseUrl.replace(/\/$/, '')}/metadata`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (resp.ok) {
          return {
            adapter_id: 'fhir-rest',
            mode: 'live',
            status: 'connected',
            message: `FHIR R4 endpoint responded (${resp.status}) at ${baseUrl}.`,
            checked_at,
          };
        }
        return {
          adapter_id: 'fhir-rest',
          mode: 'live',
          status: 'unreachable',
          message: `FHIR endpoint returned HTTP ${resp.status}. Falling back to sandbox until healthy.`,
          checked_at,
        };
      } catch {
        return {
          adapter_id: 'fhir-rest',
          mode: 'live',
          status: 'unreachable',
          message: `Could not reach ${baseUrl}/metadata. Check URL or network connectivity.`,
          checked_at,
        };
      }
    }

    throw new DomainError('ADAPTER_NOT_FOUND', `Unsupported adapter "${adapterId}".`, 400);
  }
}
