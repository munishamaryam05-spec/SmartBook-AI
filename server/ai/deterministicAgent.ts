import { normalizeLanguage } from '../../shared/languages';
import type {
  AvailableSlotOption,
  BookingWithDetails,
  ChatDraftContext,
  ClinicFaqItem,
  DoctorDiscoveryOption,
  PendingConfirmation,
  Provider,
  Service,
} from '../../shared/types';
import { addDaysIso, getTodayIso, isValidEmail, isValidPhone, normalizeTimeHHMM } from '../lib/time';
import { DomainError, type BookingRepository } from '../repositories/types';
import { LocalClinicAdapter } from '../integrations/localClinicAdapter';
import type { ClinicIntegrationAdapter } from '../integrations/types';

function toIntegrationAdapter(
  target: ClinicIntegrationAdapter | BookingRepository
): ClinicIntegrationAdapter {
  if ('confirmBooking' in target && 'getAvailableSlots' in target && 'holdSlot' in target) {
    return target as ClinicIntegrationAdapter;
  }
  return new LocalClinicAdapter(target as BookingRepository);
}
import {
  buildSlotSelectedPrompt,
  detectMultilingualIntent,
  detectSpeciality,
  format12,
  formatBookingSummaryForConfirm,
  getServiceSpecialty,
  isConfirmMessage,
  isDeclineMessage,
  isEmergencyMessage,
  isMedicalDiagnosisQuestion,
  isNextAvailableRequest,
  localizeText,
  matchMultilingualService,
  matchProviderFromText,
  normalizeDigits,
  parseMultilingualDate,
  parseMultilingualTimeOfDay,
} from './multilingual';

export interface AgentTurnResult {
  reply: string;
  context: ChatDraftContext;
  suggestedDoctors?: DoctorDiscoveryOption[];
  specialtyDiscovery?: string;
  suggestedSlots?: AvailableSlotOption[];
  pendingConfirmation?: PendingConfirmation;
  bookingResult?: BookingWithDetails;
  bookingsList?: BookingWithDetails[];
  handoverRecommended?: boolean;
  consentPromptRequired?: boolean;
  toolsExecuted: string[];
}

function isUncertainStaffHandoverRequest(text: string): boolean {
  return /\b(talk to (?:a )?(?:human|staff|receptionist|person|agent)|speak to (?:a )?(?:human|staff|receptionist)|human agent|insurance claim|billing dispute|refund status|lab report|test results|prescription refill)\b/i.test(
    text
  );
}

export function buildDoctorsForSpeciality(
  specialty: string,
  services: Service[],
  providers: Provider[]
): DoctorDiscoveryOption[] {
  const matchingServices = services.filter(
    (s) => s.is_active && getServiceSpecialty(s).toLowerCase() === specialty.toLowerCase()
  );
  const svcMap = new Map(matchingServices.map((s) => [s.id, s]));
  const options: DoctorDiscoveryOption[] = [];

  for (const prov of providers) {
    if (!prov.is_active) continue;
    const svc = svcMap.get(prov.service_id);
    if (!svc) continue;
    options.push({
      provider_id: prov.id,
      provider_name: prov.provider_name,
      service_id: svc.id,
      service_name: svc.service_name,
      duration_minutes: svc.duration_minutes,
      specialty,
    });
  }
  return options;
}

export async function findNextAvailableDoctorSlots(
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  services: Service[],
  providers: Provider[],
  params: {
    specialty?: string;
    serviceId?: string;
    date: string;
    timeOfDay?: string;
  }
): Promise<{ slots: AvailableSlotOption[]; alternativeSlots: AvailableSlotOption[] }> {
  const adapter = toIntegrationAdapter(adapterOrRepo);
  const targetServiceIds = params.serviceId
    ? [params.serviceId]
    : buildDoctorsForSpeciality(params.specialty || '', services, providers)
        .map((d) => d.service_id)
        .filter((id, idx, arr) => arr.indexOf(id) === idx);

  const results = await Promise.all(
    targetServiceIds.map((svcId) =>
      adapter.getAvailableSlots({
        serviceId: svcId,
        date: params.date,
        timeOfDay: params.timeOfDay,
      })
    )
  );

  const sortSlots = (list: AvailableSlotOption[]) =>
    list.sort((a, b) =>
      a.slot_date === b.slot_date
        ? a.start_time.localeCompare(b.start_time)
        : a.slot_date.localeCompare(b.slot_date)
    );

  const slots = sortSlots(results.flatMap((r) => r.slots)).slice(0, 8);
  const alternativeSlots =
    slots.length === 0
      ? sortSlots(results.flatMap((r) => r.alternativeSlots)).slice(0, 6)
      : [];

  return { slots, alternativeSlots };
}

function parseExplicitTimeHHMM(
  rawText: string,
  timeOfDay?: 'morning' | 'afternoon' | 'evening'
): string | undefined {
  const text = normalizeDigits(rawText);
  const ampm = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = Number(ampm[2] || '0');
    const period = ampm[3].toLowerCase();
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (period === 'pm' && h < 12) h += 12;
      if (period === 'am' && h === 12) h = 0;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }

  const mil = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (mil) {
    let h = Number(mil[1]);
    const m = Number(mil[2]);
    if (h >= 1 && h <= 11 && (timeOfDay === 'evening' || (timeOfDay === 'afternoon' && h < 5))) {
      h += 12;
    }
    return normalizeTimeHHMM(`${h}:${String(m).padStart(2, '0')}`);
  }
  return undefined;
}

function extractCustomerDetails(rawText: string): {
  full_name?: string;
  email?: string;
  phone?: string;
} {
  const text = normalizeDigits(rawText);
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const email = emailMatch ? emailMatch[0].trim() : undefined;

  // Strip email before searching phone so numbers inside email don't match
  const withoutEmail = email ? text.replace(email, ' ') : text;
  const phoneMatch = withoutEmail.match(/(?:\+?\d[\d\s\-()]{6,16}\d)/);
  const phone = phoneMatch && isValidPhone(phoneMatch[0]) ? phoneMatch[0].trim() : undefined;

  let full_name: string | undefined;
  const explicitName = text.match(
    /(?:my name is|i am|i'm|name\s*[:=-]|ಹೆಸರು\s*[:=-]?|പേര്\s*[:=-]?|नाम\s*[:=-]?|பெயர்\s*[:=-]?)\s*([\p{L}][\p{L}\s.'-]{1,40})/iu
  );
  if (explicitName) {
    full_name = explicitName[1]
      .split(/[,;\n]/)[0]
      .replace(/\b(and|email|phone|my)\b.*$/i, '')
      .trim();
  } else if (email || phone) {
    // Handle comma-separated or freeform "Rahul Verma, rahul@example.com, 9876543210"
    const cleaned = withoutEmail
      .replace(phone || '', ' ')
      .replace(/[,;|]/g, ' ')
      .replace(
        /\b(email|phone|mobile|contact|number|is|my|name)\b|ಹೆಸರು|ಇಮೇಲ್|ಫೋನ್|പേര്|ഇമെയിൽ|ഫോൺ|नाम|ईमेल|फ़ोन|फोन|பெயர்|மின்னஞ்சல்|தொலைபேசி/gi,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2 && /^[\p{L}][\p{L}\s.'-]{1,40}$/u.test(cleaned)) {
      full_name = cleaned;
    }
  }

  return { full_name, email, phone };
}

export async function runDeterministicAgent(
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  userMessage: string,
  prevContext: ChatDraftContext,
  faqMatcher?: (query: string) => ClinicFaqItem | null
): Promise<AgentTurnResult> {
  const adapter = toIntegrationAdapter(adapterOrRepo);
  const toolsExecuted: string[] = [];
  const ctx: ChatDraftContext = { ...prevContext };
  const lang = normalizeLanguage(ctx.language);
  ctx.language = lang;

  const normalizedMessage = normalizeDigits(userMessage);

  // 0. Medical safety & non-diagnosis guardrails (FAQs NEVER override these)
  if (isEmergencyMessage(normalizedMessage)) {
    delete ctx.pending_confirmation;
    return {
      reply: localizeText(lang, 'emergencyNotice'),
      context: ctx,
      toolsExecuted,
    };
  }

  if (isMedicalDiagnosisQuestion(normalizedMessage)) {
    return {
      reply: localizeText(lang, 'noDiagnosisNotice'),
      context: ctx,
      toolsExecuted,
    };
  }

  const previewDetails = extractCustomerDetails(normalizedMessage);
  if (
    faqMatcher &&
    !ctx.pending_confirmation &&
    !previewDetails.email &&
    !previewDetails.phone &&
    !isConfirmMessage(normalizedMessage) &&
    !isDeclineMessage(normalizedMessage)
  ) {
    const matchedFaq = faqMatcher(normalizedMessage);
    if (matchedFaq) {
      return {
        reply: `**${matchedFaq.question}**\n${matchedFaq.answer}`,
        context: ctx,
        toolsExecuted,
      };
    }
  }

  if (isUncertainStaffHandoverRequest(normalizedMessage)) {
    return {
      reply:
        'I want to make sure a clinic staff member assists you properly with this request. Please contact our reception desk at **+91 80 4123 9900** (or use the Reception Handover option below) so our team can help you directly.',
      context: ctx,
      handoverRecommended: true,
      toolsExecuted,
    };
  }

  // 1. Check explicit confirmation / rejection if a pending confirmation exists
  if (ctx.pending_confirmation) {
    if (isConfirmMessage(normalizedMessage)) {
      return executePendingConfirmation(adapter, ctx, toolsExecuted);
    }
    if (isDeclineMessage(normalizedMessage)) {
      const cancelledType = ctx.pending_confirmation.type;
      delete ctx.pending_confirmation;
      return {
        reply: localizeText(lang, 'pendingCancelled', {
          type: cancelledType.replace('_', ' '),
        }),
        context: ctx,
        toolsExecuted,
      };
    }
  }

  // 2. Fetch canonical catalog (always language-independent)
  const { services, providers } = await adapter.listServices();
  toolsExecuted.push('list_services');

  // Check if user requested a specific doctor/provider (skip when a slot is already picked and contact info is being entered)
  const detailsPreview = extractCustomerDetails(normalizedMessage);
  if (!ctx.selected_slot || (!detailsPreview.email && !detailsPreview.phone)) {
    const provMatch = matchProviderFromText(normalizedMessage, providers, services);
    if (provMatch.provider) {
      ctx.provider_id = provMatch.provider.id;
      ctx.provider_name = provMatch.provider.provider_name;
      if (provMatch.service) {
        ctx.service_id = provMatch.service.id;
        ctx.service_name = provMatch.service.service_name;
      }
    }
  }

  // 3. Extract entities from current message without losing existing context
  const refMatch = normalizedMessage.match(/\b(SB-[A-Z0-9]{4,10})\b/i);
  if (refMatch) {
    ctx.booking_reference = refMatch[1].toUpperCase();
  }

  const parsedDate = parseMultilingualDate(normalizedMessage, lang);
  if (parsedDate.pastError) {
    return {
      reply: parsedDate.pastError,
      context: ctx,
      toolsExecuted,
    };
  }
  if (parsedDate.date) {
    ctx.preferred_date = parsedDate.date;
    if (ctx.selected_slot && ctx.selected_slot.slot_date !== parsedDate.date) {
      delete ctx.selected_slot;
    }
  }

  const tod = parseMultilingualTimeOfDay(normalizedMessage);
  if (tod) ctx.preferred_time_of_day = tod;

  const explicitTime = parseExplicitTimeHHMM(
    normalizedMessage,
    tod || (ctx.preferred_time_of_day as 'morning' | 'afternoon' | 'evening' | undefined)
  );
  if (explicitTime) {
    ctx.preferred_time = explicitTime;
    if (ctx.selected_slot && ctx.selected_slot.start_time !== explicitTime) {
      delete ctx.selected_slot;
    }
  }

  const details = extractCustomerDetails(normalizedMessage);
  if (details.full_name) ctx.full_name = details.full_name;
  if (details.email) ctx.email = details.email;
  if (details.phone) ctx.phone = details.phone;

  // Handle pure name reply when waiting for a name
  if (
    !ctx.full_name &&
    ctx.selected_slot &&
    !details.email &&
    !details.phone &&
    !refMatch &&
    !parsedDate.date &&
    /^[\p{L}][\p{L}\s.'-]{1,40}$/u.test(normalizedMessage.trim()) &&
    !/^(hi|hello|hey|help|book|cancel|reschedule|lookup|services)$/i.test(normalizedMessage.trim())
  ) {
    ctx.full_name = normalizedMessage.trim();
  }

  // 4. Determine intent across languages
  const detectedIntent = detectMultilingualIntent(normalizedMessage);
  if (detectedIntent === 'cancel') ctx.intent = 'cancel';
  else if (detectedIntent === 'reschedule') ctx.intent = 'reschedule';
  else if (detectedIntent === 'lookup') ctx.intent = 'lookup';
  else if (detectedIntent === 'services' && !ctx.service_id) {
    const listText = services
      .map((s) => `- **${s.service_name}** (${s.duration_minutes} mins): ${s.description}`)
      .join('\n');
    return {
      reply: localizeText(lang, 'servicesIntro', { list: listText }),
      context: ctx,
      toolsExecuted,
    };
  } else if (!ctx.intent || detectedIntent === 'book') {
    ctx.intent = 'book';
  }

  // 5. Handle Cancel / Lookup / Reschedule flows
  if (ctx.intent === 'lookup' || ctx.intent === 'cancel' || ctx.intent === 'reschedule') {
    const contact = ctx.email || ctx.phone;
    if (!ctx.booking_reference && !contact) {
      return {
        reply:
          ctx.intent === 'cancel'
            ? localizeText(lang, 'askRefCancel')
            : ctx.intent === 'reschedule'
              ? localizeText(lang, 'askRefReschedule')
              : localizeText(lang, 'askRefLookup'),
        context: ctx,
        toolsExecuted,
      };
    }

    try {
      const bookings = await adapter.lookupBookings({
        bookingReference: ctx.booking_reference,
        contact,
      });
      toolsExecuted.push('lookup_booking');

      if (bookings.length === 0) {
        return {
          reply: localizeText(lang, 'notFound'),
          context: ctx,
          toolsExecuted,
        };
      }

      const targetBooking = bookings[0];
      ctx.booking_reference = targetBooking.booking_reference;
      ctx.service_id = targetBooking.service_id;
      ctx.service_name = targetBooking.service.service_name;

      if (ctx.intent === 'lookup') {
        return {
          reply: localizeText(lang, 'foundBookings', { count: bookings.length }),
          context: ctx,
          bookingsList: bookings,
          toolsExecuted,
        };
      }

      if (ctx.intent === 'cancel') {
        if (targetBooking.status === 'cancelled') {
          return {
            reply: localizeText(lang, 'alreadyCancelled', { ref: targetBooking.booking_reference }),
            context: ctx,
            bookingsList: [targetBooking],
            toolsExecuted,
          };
        }
        const pending: PendingConfirmation = {
          type: 'cancel_booking',
          booking_reference: targetBooking.booking_reference,
          service_name: targetBooking.service.service_name,
          appointment_date: targetBooking.appointment_date,
          start_time: targetBooking.start_time,
          summary: formatBookingSummaryForConfirm(lang, targetBooking),
        };
        ctx.pending_confirmation = pending;
        return {
          reply: localizeText(lang, 'confirmCancelPrompt', {
            ref: targetBooking.booking_reference,
            service: targetBooking.service.service_name,
            date: targetBooking.appointment_date,
            time: format12(targetBooking.start_time),
          }),
          context: ctx,
          pendingConfirmation: pending,
          bookingsList: [targetBooking],
          toolsExecuted,
        };
      }

      // Reschedule flow
      const targetDate = ctx.preferred_date || targetBooking.appointment_date;
      const avail = await adapter.getAvailableSlots({
        serviceId: targetBooking.service_id,
        date: targetDate,
        timeOfDay: ctx.preferred_time_of_day,
      });
      toolsExecuted.push('check_availability');

      const slotsToShow = avail.slots.length > 0 ? avail.slots : avail.alternativeSlots;
      if (ctx.preferred_time) {
        const picked = slotsToShow.find((s) => s.start_time === ctx.preferred_time);
        if (picked) {
          ctx.selected_slot = picked;
        }
      }

      if (ctx.selected_slot) {
        const pending: PendingConfirmation = {
          type: 'reschedule_booking',
          booking_reference: targetBooking.booking_reference,
          service_id: targetBooking.service_id,
          service_name: targetBooking.service.service_name,
          provider_id: ctx.selected_slot.provider_id,
          provider_name: ctx.selected_slot.provider_name,
          slot_id: ctx.selected_slot.slot_id,
          appointment_date: ctx.selected_slot.slot_date,
          start_time: ctx.selected_slot.start_time,
          end_time: ctx.selected_slot.end_time,
          summary: localizeText(lang, 'rescheduleSummary', {
            ref: targetBooking.booking_reference,
            date: ctx.selected_slot.slot_date,
            time: format12(ctx.selected_slot.start_time),
            provider: ctx.selected_slot.provider_name,
          }),
        };
        ctx.pending_confirmation = pending;
        return {
          reply: localizeText(lang, 'readyReschedule', {
            ref: targetBooking.booking_reference,
            date: ctx.selected_slot.slot_date,
            time: format12(ctx.selected_slot.start_time),
            provider: ctx.selected_slot.provider_name,
          }),
          context: ctx,
          pendingConfirmation: pending,
          toolsExecuted,
        };
      }

      return {
        reply:
          avail.slots.length > 0
            ? localizeText(lang, 'rescheduleSlots', {
                ref: targetBooking.booking_reference,
                service: targetBooking.service.service_name,
                date: targetDate,
              })
            : localizeText(lang, 'rescheduleAlternatives', {
                date: targetDate,
                service: targetBooking.service.service_name,
              }),
        context: ctx,
        suggestedSlots: slotsToShow,
        toolsExecuted,
      };
    } catch (err) {
      if (err instanceof DomainError) {
        return { reply: err.message, context: ctx, toolsExecuted };
      }
      throw err;
    }
  }

  // 6. Standard Booking Flow (maps to canonical service_id)
  const svcMatch = matchMultilingualService(normalizedMessage, services);
  const requestedSpeciality = detectSpeciality(normalizedMessage);
  const wantsNextAvailable = isNextAvailableRequest(normalizedMessage);

  if (svcMatch.matched) {
    if (ctx.service_id && ctx.service_id !== svcMatch.matched.id) {
      delete ctx.provider_id;
      delete ctx.provider_name;
      delete ctx.selected_slot;
    }
    ctx.service_id = svcMatch.matched.id;
    ctx.service_name = svcMatch.matched.service_name;
    ctx.specialty = getServiceSpecialty(svcMatch.matched);
  } else if (!ctx.service_id) {
    const activeSpeciality = requestedSpeciality || (wantsNextAvailable ? ctx.specialty : null);

    if (activeSpeciality && wantsNextAvailable) {
      const targetDate = ctx.preferred_date || addDaysIso(getTodayIso(), 1);
      ctx.preferred_date = targetDate;
      ctx.specialty = activeSpeciality;
      const nextRes = await findNextAvailableDoctorSlots(adapter, services, providers, {
        specialty: activeSpeciality,
        date: targetDate,
        timeOfDay: ctx.preferred_time_of_day,
      });
      toolsExecuted.push('check_availability');

      if (nextRes.slots.length > 0) {
        return {
          reply: localizeText(lang, 'nextAvailableSlots', {
            specialty: activeSpeciality,
            date: targetDate,
          }),
          context: ctx,
          suggestedSlots: nextRes.slots,
          toolsExecuted,
        };
      }
      if (nextRes.alternativeSlots.length > 0) {
        return {
          reply: localizeText(lang, 'nextAvailableNone', {
            specialty: activeSpeciality,
            date: targetDate,
          }),
          context: ctx,
          suggestedSlots: nextRes.alternativeSlots,
          toolsExecuted,
        };
      }
    }

    if (activeSpeciality || svcMatch.ambiguousCategory === 'dental') {
      const specialtyName = activeSpeciality || 'Dental';
      const doctors = buildDoctorsForSpeciality(specialtyName, services, providers);
      if (doctors.length > 0) {
        ctx.specialty = specialtyName;
        const doctorsText = doctors
          .map(
            (d) =>
              `- **${d.provider_name}** — ${d.service_name} (${d.duration_minutes} mins)`
          )
          .join('\n');
        return {
          reply: localizeText(lang, 'specialtyDoctorClarify', {
            specialty: specialtyName,
            specialtyLower: specialtyName.toLowerCase(),
            doctors: doctorsText,
          }),
          context: ctx,
          suggestedDoctors: doctors,
          specialtyDiscovery: specialtyName,
          toolsExecuted,
        };
      }
    }

    return {
      reply: localizeText(lang, 'askService', {
        list: services
          .map((s) => `- **${s.service_name}** (${s.duration_minutes} mins)`)
          .join('\n'),
      }),
      context: ctx,
      toolsExecuted,
    };
  }

  // Ensure we have a date
  if (!ctx.preferred_date) {
    return {
      reply: localizeText(lang, 'askDate', { service: ctx.service_name || '' }),
      context: ctx,
      toolsExecuted,
    };
  }

  // Check real availability from canonical backend
  const availability = await adapter.getAvailableSlots({
    serviceId: ctx.service_id,
    date: ctx.preferred_date,
    providerId: ctx.provider_id,
    timeOfDay: ctx.preferred_time_of_day,
  });
  toolsExecuted.push('check_availability');

  const candidateSlots =
    availability.slots.length > 0 ? availability.slots : availability.alternativeSlots;

  // Try matching explicit time if user typed/spoke one
  if (ctx.preferred_time && !ctx.selected_slot) {
    const exact = availability.slots.find((s) => s.start_time === ctx.preferred_time);
    if (exact) {
      ctx.selected_slot = exact;
    } else {
      delete ctx.preferred_time;
      return {
        reply: localizeText(lang, 'timeUnavailable', {
          service: ctx.service_name || '',
          date: ctx.preferred_date,
        }),
        context: ctx,
        suggestedSlots: candidateSlots,
        toolsExecuted,
      };
    }
  }

  if (!ctx.selected_slot) {
    if (availability.slots.length > 0) {
      return {
        reply: localizeText(lang, 'availableSlots', {
          service: ctx.service_name || '',
          date: ctx.preferred_date,
        }),
        context: ctx,
        suggestedSlots: availability.slots,
        toolsExecuted,
      };
    }

    if (availability.alternativeSlots.length > 0) {
      return {
        reply: localizeText(lang, 'alternativeSlots', {
          service: ctx.service_name || '',
          date: ctx.preferred_date,
        }),
        context: ctx,
        suggestedSlots: availability.alternativeSlots,
        toolsExecuted,
      };
    }

    return {
      reply: localizeText(lang, 'noSlotsAtAll', {
        service: ctx.service_name || '',
        date: ctx.preferred_date,
      }),
      context: ctx,
      toolsExecuted,
    };
  }

  // Slot is selected! Collect missing customer details without re-asking provided ones
  const missing: string[] = [];
  if (!ctx.full_name) missing.push(localizeText(lang, 'missingFullName'));
  if (!ctx.email || !isValidEmail(ctx.email)) missing.push(localizeText(lang, 'missingEmail'));
  if (!ctx.phone || !isValidPhone(ctx.phone)) missing.push(localizeText(lang, 'missingPhone'));

  if (missing.length > 0) {
    return {
      reply: buildSlotSelectedPrompt(lang, ctx.selected_slot, missing),
      context: ctx,
      toolsExecuted,
    };
  }

  // Recheck availability immediately before proposing final confirmation (if not already held for us)
  if (!ctx.active_hold || ctx.active_hold.slot_id !== ctx.selected_slot.slot_id) {
    const recheck = await adapter.getAvailableSlots({
      serviceId: ctx.service_id,
      date: ctx.selected_slot.slot_date,
      providerId: ctx.selected_slot.provider_id,
    });
    toolsExecuted.push('check_availability');

    const stillOpen = recheck.slots.find((s) => s.slot_id === ctx.selected_slot?.slot_id);
    if (!stillOpen) {
      delete ctx.selected_slot;
      return {
        reply: localizeText(lang, 'slotJustTaken'),
        context: ctx,
        suggestedSlots: recheck.slots.length > 0 ? recheck.slots : recheck.alternativeSlots,
        toolsExecuted,
      };
    }
  }
  const stillOpen = ctx.selected_slot!;

  const pending: PendingConfirmation = {
    type: 'create_booking',
    service_id: stillOpen.service_id,
    service_name: stillOpen.service_name,
    provider_id: stillOpen.provider_id,
    provider_name: stillOpen.provider_name,
    slot_id: stillOpen.slot_id,
    appointment_date: stillOpen.slot_date,
    start_time: stillOpen.start_time,
    end_time: stillOpen.end_time,
    full_name: ctx.full_name,
    email: ctx.email,
    phone: ctx.phone,
    summary: localizeText(lang, 'confirmBookingSummary', {
      service: stillOpen.service_name,
      provider: stillOpen.provider_name,
      date: stillOpen.slot_date,
      time: format12(stillOpen.start_time),
      name: ctx.full_name || '',
      email: ctx.email || '',
      phone: ctx.phone || '',
    }),
  };
  ctx.pending_confirmation = pending;

  return {
    reply: localizeText(lang, 'confirmBookingPrompt', {
      service: stillOpen.service_name,
      provider: stillOpen.provider_name,
      date: stillOpen.slot_date,
      time: format12(stillOpen.start_time),
      name: ctx.full_name || '',
      email: ctx.email || '',
      phone: ctx.phone || '',
    }),
    context: ctx,
    pendingConfirmation: pending,
    toolsExecuted,
  };
}

export async function executePendingConfirmation(
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  ctx: ChatDraftContext,
  toolsExecuted: string[] = []
): Promise<AgentTurnResult> {
  const adapter = toIntegrationAdapter(adapterOrRepo);
  const lang = normalizeLanguage(ctx.language);
  const pending = ctx.pending_confirmation;
  if (!pending) {
    return {
      reply: localizeText(lang, 'noPending'),
      context: ctx,
      toolsExecuted,
    };
  }

  try {
    if (pending.type === 'create_booking') {
      await adapter.findOrCreatePatient({
        full_name: pending.full_name!,
        email: pending.email!,
        phone: pending.phone!,
      });
      const booking = await adapter.confirmBooking({
        service_id: pending.service_id!,
        provider_id: pending.provider_id!,
        slot_id: pending.slot_id,
        hold_id: ctx.active_hold?.id,
        consent_id: ctx.consent_record?.id,
        otp_verification_token: ctx.otp_verification_token,
        payment_transaction_id: ctx.payment_transaction_id,
        appointment_date: pending.appointment_date!,
        start_time: pending.start_time!,
        full_name: pending.full_name!,
        email: pending.email!,
        phone: pending.phone!,
      });
      toolsExecuted.push('create_booking');

      const nextCtx: ChatDraftContext = {
        language: lang,
        adapter_id: adapter.id,
        booking_reference: booking.booking_reference,
        full_name: booking.customer.full_name,
        email: booking.customer.email,
        phone: booking.customer.phone,
      };

      return {
        reply: localizeText(lang, 'bookingConfirmed', { ref: booking.booking_reference }),
        context: nextCtx,
        bookingResult: booking,
        toolsExecuted,
      };
    }

    if (pending.type === 'reschedule_booking') {
      const booking = await adapter.rescheduleBooking({
        booking_reference: pending.booking_reference!,
        appointment_date: pending.appointment_date!,
        start_time: pending.start_time!,
        provider_id: pending.provider_id,
        slot_id: pending.slot_id,
      });
      toolsExecuted.push('reschedule_booking');

      const nextCtx: ChatDraftContext = {
        language: lang,
        adapter_id: adapter.id,
        booking_reference: booking.booking_reference,
      };

      return {
        reply: localizeText(lang, 'rescheduleConfirmed', {
          ref: booking.booking_reference,
          date: booking.appointment_date,
          time: format12(booking.start_time),
          provider: booking.provider.provider_name,
        }),
        context: nextCtx,
        bookingResult: booking,
        toolsExecuted,
      };
    }

    if (pending.type === 'cancel_booking') {
      const booking = await adapter.cancelBooking(pending.booking_reference!);
      toolsExecuted.push('cancel_booking');

      const nextCtx: ChatDraftContext = {
        language: lang,
        adapter_id: adapter.id,
        booking_reference: booking.booking_reference,
      };

      return {
        reply: localizeText(lang, 'cancelConfirmed', { ref: booking.booking_reference }),
        context: nextCtx,
        bookingResult: booking,
        toolsExecuted,
      };
    }
  } catch (err) {
    delete ctx.pending_confirmation;
    if (err instanceof DomainError) {
      return {
        reply: `Unable to complete that request: ${err.message}`,
        context: ctx,
        toolsExecuted,
      };
    }
    throw err;
  }

  return {
    reply: 'Unsupported pending action.',
    context: ctx,
    toolsExecuted,
  };
}
