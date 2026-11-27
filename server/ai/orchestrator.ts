import { normalizeLanguage } from '../../shared/languages';
import type {
  ChatApiRequest,
  ChatApiResponse,
  ChatDraftContext,
  PendingConfirmation,
} from '../../shared/types';
import { getCapabilities, type AppConfig } from '../config';
import { AdapterRegistry } from '../integrations/registry';
import { addDaysIso, getTodayIso } from '../lib/time';
import type { BookingRepository } from '../repositories/types';
import type { ClinicSettingsService } from '../services/clinicSettingsService';
import {
  executePendingConfirmation,
  findNextAvailableDoctorSlots,
  runDeterministicAgent,
} from './deterministicAgent';
import { runGeminiToolLoop, runOpenAIToolLoop } from './liveProviders';
import {
  buildSlotSelectedPrompt,
  format12,
  getServiceSpecialty,
  localizeText,
} from './multilingual';

export async function handleChatTurn(
  config: AppConfig,
  repo: BookingRepository,
  req: ChatApiRequest,
  registry?: AdapterRegistry,
  clinicSettings?: ClinicSettingsService
): Promise<ChatApiResponse> {
  const capabilities = getCapabilities(config);
  const adapterRegistry = registry ?? new AdapterRegistry(repo, config);
  const ctx: ChatDraftContext = { ...(req.context || {}) };
  const lang = normalizeLanguage(req.language || ctx.language);
  ctx.language = lang;
  const activeSettings = clinicSettings?.getSettings();
  const adapter = adapterRegistry.getAdapter(
    req.adapterId || ctx.adapter_id || activeSettings?.selected_adapter_id
  );
  ctx.adapter_id = adapter.id;

  const withPolicyMeta = (res: Omit<ChatApiResponse, 'capabilities'>): ChatApiResponse => {
    if (!clinicSettings) return { ...res, capabilities };
    const s = clinicSettings.getSettings();
    const svcId = res.pendingConfirmation?.service_id || res.context.service_id || '';
    const feeInr = svcId ? clinicSettings.resolveServiceFee(svcId) : s.default_fee_inr;
    return {
      ...res,
      capabilities,
      policyRequirements: {
        requireOtp: s.require_otp_before_confirm,
        requirePayment: s.require_payment_before_confirm,
        feeInr,
      },
    };
  };

  // Handle explicit UI consent action
  if (req.consent?.accepted === false) {
    return {
      reply:
        'Under the DPDP Act 2023, we cannot collect your personal contact details without your explicit consent. Please accept the privacy consent notice when you are ready to proceed, or call our reception desk at +91 80 4123 9900.',
      context: ctx,
      consentPromptRequired: true,
      handoverRecommended: true,
      capabilities,
      toolsExecuted: [],
    };
  }

  // Handle explicit UI actions (clicking slot card, confirm button, or cancel button)
  if (req.action?.type === 'grant_consent') {
    return {
      reply:
        'Thank you for confirming privacy consent. Please share your full name, email address, and phone number to complete your booking.',
      context: ctx,
      capabilities,
      toolsExecuted: [],
    };
  }

  if (req.action?.type === 'confirm_pending') {
    const result = await executePendingConfirmation(adapter, ctx);
    return withPolicyMeta(result);
  }

  if (req.action?.type === 'decline_pending') {
    const cancelledType = ctx.pending_confirmation?.type || 'action';
    delete ctx.pending_confirmation;
    if (ctx.active_hold?.id) {
      await adapter.releaseHold(ctx.active_hold.id, 'declined_pending').catch(() => undefined);
      delete ctx.active_hold;
    }
    return {
      reply: localizeText(lang, 'pendingCancelled', {
        type: cancelledType.replace('_', ' '),
      }),
      context: ctx,
      capabilities,
      toolsExecuted: [],
    };
  }

  if (req.action?.type === 'select_doctor') {
    const { services, providers } = await adapter.listServices();
    const toolsExecuted = ['list_services'];

    if (req.action.nextAvailable) {
      const targetSpecialty = req.action.specialty || ctx.specialty || 'Dental';
      const targetDate = ctx.preferred_date || addDaysIso(getTodayIso(), 1);
      ctx.specialty = targetSpecialty;
      ctx.preferred_date = targetDate;
      delete ctx.provider_id;
      delete ctx.provider_name;
      delete ctx.selected_slot;

      const nextRes = await findNextAvailableDoctorSlots(adapter, services, providers, {
        specialty: targetSpecialty,
        serviceId: ctx.service_id,
        date: targetDate,
        timeOfDay: ctx.preferred_time_of_day,
      });
      toolsExecuted.push('check_availability');

      if (nextRes.slots.length > 0) {
        return {
          reply: localizeText(lang, 'nextAvailableSlots', {
            specialty: targetSpecialty,
            date: targetDate,
          }),
          context: ctx,
          suggestedSlots: nextRes.slots,
          capabilities,
          toolsExecuted,
        };
      }
      if (nextRes.alternativeSlots.length > 0) {
        return {
          reply: localizeText(lang, 'nextAvailableNone', {
            specialty: targetSpecialty,
            date: targetDate,
          }),
          context: ctx,
          suggestedSlots: nextRes.alternativeSlots,
          capabilities,
          toolsExecuted,
        };
      }
      return {
        reply: localizeText(lang, 'noSlotsAtAll', {
          service: targetSpecialty,
          date: targetDate,
        }),
        context: ctx,
        capabilities,
        toolsExecuted,
      };
    }

    const targetProviderId = req.action.providerId;
    const provider = providers.find((p) => p.id === targetProviderId && p.is_active);
    const service = provider
      ? services.find((s) => s.id === provider.service_id && s.is_active)
      : undefined;

    if (!provider || !service) {
      return {
        reply: localizeText(lang, 'notFound'),
        context: ctx,
        capabilities,
        toolsExecuted,
      };
    }

    ctx.provider_id = provider.id;
    ctx.provider_name = provider.provider_name;
    ctx.service_id = service.id;
    ctx.service_name = service.service_name;
    ctx.specialty = getServiceSpecialty(service);
    delete ctx.selected_slot;

    if (!ctx.preferred_date) {
      return {
        reply: localizeText(lang, 'doctorSelectedAskDate', {
          provider: provider.provider_name,
          service: service.service_name,
        }),
        context: ctx,
        capabilities,
        toolsExecuted,
      };
    }

    const avail = await adapter.getAvailableSlots({
      serviceId: service.id,
      providerId: provider.id,
      date: ctx.preferred_date,
      timeOfDay: ctx.preferred_time_of_day,
    });
    toolsExecuted.push('check_availability');

    if (avail.slots.length > 0) {
      return {
        reply: localizeText(lang, 'availableSlots', {
          service: `${service.service_name} (${provider.provider_name})`,
          date: ctx.preferred_date,
        }),
        context: ctx,
        suggestedSlots: avail.slots,
        capabilities,
        toolsExecuted,
      };
    }
    if (avail.alternativeSlots.length > 0) {
      return {
        reply: localizeText(lang, 'alternativeSlots', {
          service: `${service.service_name} (${provider.provider_name})`,
          date: ctx.preferred_date,
        }),
        context: ctx,
        suggestedSlots: avail.alternativeSlots,
        capabilities,
        toolsExecuted,
      };
    }
    return {
      reply: localizeText(lang, 'noSlotsAtAll', {
        service: `${service.service_name} (${provider.provider_name})`,
        date: ctx.preferred_date,
      }),
      context: ctx,
      capabilities,
      toolsExecuted,
    };
  }

  if (req.action?.type === 'select_slot') {
    const slot = req.action.slot;
    ctx.selected_slot = slot;
    ctx.service_id = slot.service_id;
    ctx.service_name = slot.service_name;
    ctx.preferred_date = slot.slot_date;

    // Place a temporary hold for new bookings (release prior hold if switching slots)
    if (ctx.intent !== 'reschedule') {
      if (ctx.active_hold?.id && ctx.active_hold.slot_id !== slot.slot_id) {
        await adapter.releaseHold(ctx.active_hold.id, 'switched_slot').catch(() => undefined);
        delete ctx.active_hold;
      }
      if (!ctx.active_hold || ctx.active_hold.slot_id !== slot.slot_id) {
        ctx.active_hold = await adapter.holdSlot({
          slot_id: slot.slot_id,
          provider_id: slot.provider_id,
          service_id: slot.service_id,
          appointment_date: slot.slot_date,
          start_time: slot.start_time,
          ttl_seconds: config.defaultHoldTtlSeconds,
        });
      }
    }

    // If user is mid-reschedule, immediately propose reschedule confirmation
    if (ctx.intent === 'reschedule' && ctx.booking_reference) {
      const pending: PendingConfirmation = {
        type: 'reschedule_booking',
        booking_reference: ctx.booking_reference,
        service_id: slot.service_id,
        service_name: slot.service_name,
        provider_id: slot.provider_id,
        provider_name: slot.provider_name,
        slot_id: slot.slot_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        end_time: slot.end_time,
        summary: localizeText(lang, 'rescheduleSummary', {
          ref: ctx.booking_reference,
          date: slot.slot_date,
          time: format12(slot.start_time),
          provider: slot.provider_name,
        }),
      };
      ctx.pending_confirmation = pending;
      return {
        reply: localizeText(lang, 'readyReschedule', {
          ref: ctx.booking_reference,
          date: slot.slot_date,
          time: format12(slot.start_time),
          provider: slot.provider_name,
        }),
        context: ctx,
        pendingConfirmation: pending,
        capabilities,
        toolsExecuted: [],
      };
    }

    // Standard booking: check if customer details are already present
    if (ctx.full_name && ctx.email && ctx.phone) {
      const pending: PendingConfirmation = {
        type: 'create_booking',
        service_id: slot.service_id,
        service_name: slot.service_name,
        provider_id: slot.provider_id,
        provider_name: slot.provider_name,
        slot_id: slot.slot_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        end_time: slot.end_time,
        full_name: ctx.full_name,
        email: ctx.email,
        phone: ctx.phone,
        summary: localizeText(lang, 'confirmBookingSummary', {
          service: slot.service_name,
          provider: slot.provider_name,
          date: slot.slot_date,
          time: format12(slot.start_time),
          name: ctx.full_name,
          email: ctx.email,
          phone: ctx.phone,
        }),
      };
      ctx.pending_confirmation = pending;
      return {
        reply: localizeText(lang, 'confirmBookingPrompt', {
          service: slot.service_name,
          provider: slot.provider_name,
          date: slot.slot_date,
          time: format12(slot.start_time),
          name: ctx.full_name,
          email: ctx.email,
          phone: ctx.phone,
        }),
        context: ctx,
        pendingConfirmation: pending,
        activeHold: ctx.active_hold,
        capabilities,
        toolsExecuted: ctx.active_hold ? ['hold_slot'] : [],
      };
    }

    const missing: string[] = [];
    if (!ctx.full_name) missing.push(localizeText(lang, 'missingFullName'));
    if (!ctx.email) missing.push(localizeText(lang, 'missingEmail'));
    if (!ctx.phone) missing.push(localizeText(lang, 'missingPhone'));

    return withPolicyMeta({
      reply: buildSlotSelectedPrompt(lang, slot, missing),
      context: ctx,
      activeHold: ctx.active_hold,
      consentPromptRequired: !ctx.consent_record?.accepted,
      toolsExecuted: ctx.active_hold ? ['hold_slot'] : [],
    });
  }

  const lastUserMsg = [...(req.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
  if (!lastUserMsg.trim()) {
    return withPolicyMeta({
      reply: 'Please enter a message so I can assist you.',
      context: ctx,
      toolsExecuted: [],
    });
  }

  const faqMatcher = clinicSettings ? (q: string) => clinicSettings.matchFaq(q) : undefined;

  // Live AI mode vs Deterministic Demo AI mode
  if (capabilities.aiMode === 'live') {
    try {
      const result = capabilities.aiProvider.startsWith('Gemini')
        ? await runGeminiToolLoop(config, adapter, req.messages, ctx)
        : await runOpenAIToolLoop(config, adapter, req.messages, ctx);
      return withPolicyMeta(result);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown AI error';
      // Honest error reporting without pretending live AI succeeded, with clear fallback notice
      const fallback = await runDeterministicAgent(adapter, lastUserMsg, ctx, faqMatcher);
      return {
        ...withPolicyMeta(fallback),
        reply: `*(Live AI temporarily unavailable: ${reason}. Switched cleanly to deterministic receptionist mode.)*\n\n${fallback.reply}`,
        capabilities: {
          ...capabilities,
          aiMode: 'demo',
          aiProvider: 'Deterministic Demo Fallback',
        },
      };
    }
  }

  const result = await runDeterministicAgent(adapter, lastUserMsg, ctx, faqMatcher);
  return withPolicyMeta(result);
}
