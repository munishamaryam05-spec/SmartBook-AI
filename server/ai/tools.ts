import { LocalClinicAdapter } from '../integrations/localClinicAdapter';
import type { ClinicIntegrationAdapter } from '../integrations/types';
import type { BookingRepository } from '../repositories/types';

function toIntegrationAdapter(
  target: ClinicIntegrationAdapter | BookingRepository
): ClinicIntegrationAdapter {
  if ('confirmBooking' in target && 'getAvailableSlots' in target && 'holdSlot' in target) {
    return target as ClinicIntegrationAdapter;
  }
  return new LocalClinicAdapter(target as BookingRepository);
}

export const AI_TOOL_DEFINITIONS = [
  {
    name: 'list_services',
    description: 'List all active services and their durations and providers.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'check_availability',
    description:
      'Check real available appointment slots for a service and date. Never invent slots; always call this tool.',
    parameters: {
      type: 'object',
      properties: {
        service_id: { type: 'string', description: 'UUID of the service' },
        provider_id: { type: 'string', description: 'Optional UUID of a specific doctor/provider' },
        date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
        time_of_day: {
          type: 'string',
          enum: ['morning', 'afternoon', 'evening'],
          description: 'Optional preferred time of day',
        },
      },
      required: ['service_id', 'date'],
    },
  },
  {
    name: 'lookup_booking',
    description: 'Look up existing appointments by booking reference (SB-...) or customer email/phone.',
    parameters: {
      type: 'object',
      properties: {
        booking_reference: { type: 'string', description: 'Booking reference like SB-1001' },
        contact: { type: 'string', description: 'Customer email or phone number' },
      },
    },
  },
  {
    name: 'prepare_booking_confirmation',
    description:
      'Verify slot availability and prepare an explicit confirmation summary before creating a booking. Do not call create_booking without user confirmation.',
    parameters: {
      type: 'object',
      properties: {
        service_id: { type: 'string' },
        provider_id: { type: 'string' },
        slot_id: { type: 'string' },
        appointment_date: { type: 'string', description: 'YYYY-MM-DD' },
        start_time: { type: 'string', description: 'HH:MM in 24-hour format' },
        full_name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      required: [
        'service_id',
        'provider_id',
        'appointment_date',
        'start_time',
        'full_name',
        'email',
        'phone',
      ],
    },
  },
  {
    name: 'create_booking',
    description:
      'Create and persist a confirmed appointment ONLY after the user explicitly confirmed the booking summary.',
    parameters: {
      type: 'object',
      properties: {
        service_id: { type: 'string' },
        provider_id: { type: 'string' },
        slot_id: { type: 'string' },
        appointment_date: { type: 'string' },
        start_time: { type: 'string' },
        full_name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      required: [
        'service_id',
        'provider_id',
        'appointment_date',
        'start_time',
        'full_name',
        'email',
        'phone',
      ],
    },
  },
  {
    name: 'reschedule_booking',
    description:
      'Reschedule an existing appointment ONLY after the user explicitly confirmed the new date and time.',
    parameters: {
      type: 'object',
      properties: {
        booking_reference: { type: 'string' },
        appointment_date: { type: 'string' },
        start_time: { type: 'string' },
        provider_id: { type: 'string' },
        slot_id: { type: 'string' },
      },
      required: ['booking_reference', 'appointment_date', 'start_time'],
    },
  },
  {
    name: 'hold_slot',
    description:
      'Place a temporary slot hold while collecting consent, OTP verification, or payment confirmation.',
    parameters: {
      type: 'object',
      properties: {
        service_id: { type: 'string' },
        provider_id: { type: 'string' },
        slot_id: { type: 'string' },
        appointment_date: { type: 'string', description: 'YYYY-MM-DD' },
        start_time: { type: 'string', description: 'HH:MM in 24-hour format' },
        ttl_seconds: { type: 'number' },
      },
      required: ['service_id', 'provider_id', 'appointment_date', 'start_time'],
    },
  },
  {
    name: 'cancel_booking',
    description:
      'Cancel an existing appointment ONLY after the user explicitly confirmed cancellation.',
    parameters: {
      type: 'object',
      properties: {
        booking_reference: { type: 'string' },
      },
      required: ['booking_reference'],
    },
  },
] as const;

export async function executeToolCall(
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const adapter = toIntegrationAdapter(adapterOrRepo);

  switch (name) {
    case 'list_services':
      return adapter.listServices();

    case 'check_availability':
      return adapter.getAvailableSlots({
        serviceId: args.service_id ? String(args.service_id) : undefined,
        date: args.date ? String(args.date) : undefined,
        providerId: args.provider_id ? String(args.provider_id) : undefined,
        timeOfDay: args.time_of_day ? String(args.time_of_day) : undefined,
      });

    case 'hold_slot':
      return adapter.holdSlot({
        service_id: String(args.service_id),
        provider_id: String(args.provider_id),
        slot_id: args.slot_id ? String(args.slot_id) : undefined,
        appointment_date: String(args.appointment_date),
        start_time: String(args.start_time),
        ttl_seconds: args.ttl_seconds ? Number(args.ttl_seconds) : undefined,
      });

    case 'lookup_booking':
      return adapter.lookupBookings({
        bookingReference: args.booking_reference ? String(args.booking_reference) : undefined,
        contact: args.contact ? String(args.contact) : undefined,
      });

    case 'prepare_booking_confirmation': {
      const availability = await adapter.getAvailableSlots({
        serviceId: String(args.service_id),
        date: String(args.appointment_date),
        providerId: args.provider_id ? String(args.provider_id) : undefined,
      });
      const match = availability.slots.find(
        (s) =>
          (args.slot_id && s.slot_id === String(args.slot_id)) ||
          s.start_time === String(args.start_time).slice(0, 5)
      );
      if (!match) {
        return {
          available: false,
          error: 'Requested slot is no longer available.',
          alternativeSlots: availability.alternativeSlots,
        };
      }
      return {
        available: true,
        slot: match,
        full_name: String(args.full_name),
        email: String(args.email),
        phone: String(args.phone),
      };
    }

    case 'create_booking': {
      await adapter.findOrCreatePatient({
        full_name: String(args.full_name),
        email: String(args.email),
        phone: String(args.phone),
      });
      return adapter.confirmBooking({
        service_id: String(args.service_id),
        provider_id: String(args.provider_id),
        slot_id: args.slot_id ? String(args.slot_id) : undefined,
        hold_id: args.hold_id ? String(args.hold_id) : undefined,
        appointment_date: String(args.appointment_date),
        start_time: String(args.start_time),
        full_name: String(args.full_name),
        email: String(args.email),
        phone: String(args.phone),
      });
    }

    case 'reschedule_booking':
      return adapter.rescheduleBooking({
        booking_reference: String(args.booking_reference),
        appointment_date: String(args.appointment_date),
        start_time: String(args.start_time),
        provider_id: args.provider_id ? String(args.provider_id) : undefined,
        slot_id: args.slot_id ? String(args.slot_id) : undefined,
      });

    case 'cancel_booking':
      return adapter.cancelBooking(String(args.booking_reference));

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
