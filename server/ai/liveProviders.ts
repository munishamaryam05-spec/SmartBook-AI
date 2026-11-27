import { normalizeLanguage, SUPPORTED_LANGUAGES } from '../../shared/languages';
import type {
  AvailableSlotOption,
  BookingWithDetails,
  ChatDraftContext,
  PendingConfirmation,
} from '../../shared/types';
import type { AppConfig } from '../config';
import { getTodayIso } from '../lib/time';
import type { ClinicIntegrationAdapter } from '../integrations/types';
import type { BookingRepository } from '../repositories/types';
import type { AgentTurnResult } from './deterministicAgent';
import { AI_TOOL_DEFINITIONS, executeToolCall } from './tools';

function buildSystemPrompt(context: ChatDraftContext): string {
  const lang = SUPPORTED_LANGUAGES[normalizeLanguage(context.language)];
  return [
    `You are SmartBook AI, a helpful, concise virtual appointment receptionist.`,
    `Today's date is ${getTodayIso()}.`,
    `Active response language: ${lang.name} (${lang.nativeName}). You MUST understand user messages in ${lang.name} (and English) and respond naturally in ${lang.name}, while ALWAYS keeping backend tool arguments (UUIDs, YYYY-MM-DD dates, HH:MM 24h times, SB- references) in canonical format.`,
    `Rules you MUST follow:`,
    `1. Always call list_services / check_availability before mentioning services or available slots. NEVER invent slots, providers, or booking references.`,
    `2. Maintain conversation context; do not re-ask details the user already gave.`,
    `3. If a request is ambiguous by speciality (e.g., "I need a dentist"), first list matching doctors and the exact service each provides from list_services, and ask for clarification (which service/doctor, or Next Available Doctor) before checking slots across different services.`,
    `4. Before calling create_booking, reschedule_booking, or cancel_booking, ALWAYS present the exact summary and wait for explicit user confirmation (or call prepare_booking_confirmation first).`,
    `5. Never claim a booking is confirmed/rescheduled/cancelled unless the tool actually returned success.`,
    `6. Never provide medical diagnoses, prescriptions, or clinical advice. Collect only name, email, and phone—do not ask for unnecessary medical records.`,
    `7. If the user describes an emergency (e.g., chest pain, breathing difficulty, heavy bleeding), do NOT schedule a routine slot as emergency care; immediately direct them to call 108 or 112 or go to the nearest emergency room.`,
    `Current extracted context: ${JSON.stringify(context)}`,
  ].join('\n');
}

interface CapturedUiArtifacts {
  suggestedSlots?: AvailableSlotOption[];
  pendingConfirmation?: PendingConfirmation;
  bookingResult?: BookingWithDetails;
  bookingsList?: BookingWithDetails[];
  toolsExecuted: string[];
}

function captureToolArtifact(
  name: string,
  result: unknown,
  artifacts: CapturedUiArtifacts
): void {
  artifacts.toolsExecuted.push(name);
  if (!result || typeof result !== 'object') return;
  const obj = result as Record<string, unknown>;

  if (name === 'check_availability') {
    const slots = Array.isArray(obj.slots) ? (obj.slots as AvailableSlotOption[]) : [];
    const alts = Array.isArray(obj.alternativeSlots)
      ? (obj.alternativeSlots as AvailableSlotOption[])
      : [];
    artifacts.suggestedSlots = slots.length > 0 ? slots : alts;
  } else if (name === 'prepare_booking_confirmation' && obj.available === true && obj.slot) {
    const slot = obj.slot as AvailableSlotOption;
    artifacts.pendingConfirmation = {
      type: 'create_booking',
      service_id: slot.service_id,
      service_name: slot.service_name,
      provider_id: slot.provider_id,
      provider_name: slot.provider_name,
      slot_id: slot.slot_id,
      appointment_date: slot.slot_date,
      start_time: slot.start_time,
      end_time: slot.end_time,
      full_name: String(obj.full_name || ''),
      email: String(obj.email || ''),
      phone: String(obj.phone || ''),
      summary: `Book ${slot.service_name} with ${slot.provider_name} on ${slot.slot_date} at ${slot.start_time} for ${obj.full_name}?`,
    };
  } else if (
    name === 'create_booking' ||
    name === 'reschedule_booking' ||
    name === 'cancel_booking'
  ) {
    if (obj.booking_reference) {
      artifacts.bookingResult = obj as unknown as BookingWithDetails;
      artifacts.pendingConfirmation = undefined;
    }
  } else if (name === 'lookup_booking' && Array.isArray(result)) {
    artifacts.bookingsList = result as BookingWithDetails[];
  }
}

export async function runGeminiToolLoop(
  config: AppConfig,
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  context: ChatDraftContext
): Promise<AgentTurnResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    config.geminiModel
  )}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;

  const contents: Array<Record<string, unknown>> = messages.slice(-12).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const artifacts: CapturedUiArtifacts = { toolsExecuted: [] };

  for (let step = 0; step < 5; step++) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemPrompt(context) }] },
        contents,
        tools: [
          {
            functionDeclarations: AI_TOOL_DEFINITIONS.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          },
        ],
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini API error (${resp.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await resp.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
    };

    const parts = data.candidates?.[0]?.content?.parts || [];
    const fnCalls = parts.filter((p) => p.functionCall);

    if (fnCalls.length === 0) {
      const reply = parts
        .map((p) => p.text || '')
        .join('')
        .trim();
      return {
        reply: reply || 'How can I help you with your appointment today?',
        context: {
          ...context,
          pending_confirmation: artifacts.pendingConfirmation,
        },
        suggestedSlots: artifacts.suggestedSlots,
        pendingConfirmation: artifacts.pendingConfirmation,
        bookingResult: artifacts.bookingResult,
        bookingsList: artifacts.bookingsList,
        toolsExecuted: artifacts.toolsExecuted,
      };
    }

    contents.push({ role: 'model', parts });
    const responseParts: Array<Record<string, unknown>> = [];

    for (const part of fnCalls) {
      const call = part.functionCall!;
      let toolOutput: unknown;
      try {
        toolOutput = await executeToolCall(adapterOrRepo, call.name, call.args || {});
        captureToolArtifact(call.name, toolOutput, artifacts);
      } catch (err) {
        toolOutput = { error: err instanceof Error ? err.message : 'Tool execution failed' };
      }

      responseParts.push({
        functionResponse: {
          name: call.name,
          response: { result: toolOutput },
        },
      });
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  throw new Error('AI tool loop exceeded maximum turns');
}

export async function runOpenAIToolLoop(
  config: AppConfig,
  adapterOrRepo: ClinicIntegrationAdapter | BookingRepository,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  context: ChatDraftContext
): Promise<AgentTurnResult> {
  const endpoint = `${config.openaiBaseUrl.replace(/\/$/, '')}/chat/completions`;
  const chatMessages: Array<Record<string, unknown>> = [
    { role: 'system', content: buildSystemPrompt(context) },
    ...messages.slice(-12).map((m) => ({ role: m.role, content: m.content })),
  ];

  const artifacts: CapturedUiArtifacts = { toolsExecuted: [] };

  for (let step = 0; step < 5; step++) {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: config.openaiModel,
        messages: chatMessages,
        tools: AI_TOOL_DEFINITIONS.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        })),
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI API error (${resp.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('Empty response from OpenAI-compatible provider');

    const toolCalls = msg.tool_calls || [];
    if (toolCalls.length === 0) {
      return {
        reply: (msg.content || '').trim() || 'How can I assist with your booking?',
        context: {
          ...context,
          pending_confirmation: artifacts.pendingConfirmation,
        },
        suggestedSlots: artifacts.suggestedSlots,
        pendingConfirmation: artifacts.pendingConfirmation,
        bookingResult: artifacts.bookingResult,
        bookingsList: artifacts.bookingsList,
        toolsExecuted: artifacts.toolsExecuted,
      };
    }

    chatMessages.push({
      role: 'assistant',
      content: msg.content || '',
      tool_calls: toolCalls,
    });

    for (const tc of toolCalls) {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}');
      } catch {
        parsedArgs = {};
      }

      let toolOutput: unknown;
      try {
        toolOutput = await executeToolCall(adapterOrRepo, tc.function.name, parsedArgs);
        captureToolArtifact(tc.function.name, toolOutput, artifacts);
      } catch (err) {
        toolOutput = { error: err instanceof Error ? err.message : 'Tool execution failed' };
      }

      chatMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolOutput),
      });
    }
  }

  throw new Error('AI tool loop exceeded maximum turns');
}
