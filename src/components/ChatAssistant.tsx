import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  Bot,
  User,
  Calendar,
  Clock,
  CheckCircle2,
  XCircle,
  Sparkles,
  RotateCcw,
  AlertCircle,
  Stethoscope,
  Loader2,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Square,
  Languages,
} from 'lucide-react';
import {
  LANGUAGE_LIST,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from '../../shared/languages';
import type {
  AvailableSlotOption,
  ChatApiRequest,
  ChatDraftContext,
  ChatMessage,
  OtpChallengeResult,
  PaymentTransaction,
  Service,
  SystemCapabilities,
} from '../../shared/types';
import { api, ApiError } from '../lib/api';
import { formatDateReadable, formatTime12, getTomorrowIsoDate } from '../lib/format';
import {
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechRecognitionError,
  speakAssistantText,
  stopSpeaking,
  type BrowserSpeechRecognition,
} from '../lib/speech';
import { BookingCard } from './BookingCard';

interface ChatAssistantProps {
  services: Service[];
  capabilities: SystemCapabilities | null;
  initialPrompt?: string;
  onConsumeInitialPrompt?: () => void;
  onCapabilitiesUpdate?: (caps: SystemCapabilities) => void;
}

const WELCOME_MESSAGE: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    "Hello! I'm **SmartBook AI**, your virtual appointment receptionist. I can help you check real-time availability, book a new appointment, or retrieve, reschedule, or cancel an existing booking. What can I help you with today?",
  timestamp: new Date().toISOString(),
};

export const ChatAssistant: React.FC<ChatAssistantProps> = ({
  services,
  capabilities,
  initialPrompt,
  onConsumeInitialPrompt,
  onCapabilitiesUpdate,
}) => {
  const [language, setLanguage] = useState<SupportedLanguage>('en');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      ...WELCOME_MESSAGE,
      content: SUPPORTED_LANGUAGES.en.welcomeMessage,
    },
  ]);
  const [context, setContext] = useState<ChatDraftContext>({ language: 'en' });
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);

  // Policy-driven OTP & Sandbox Payment state
  const [policyReqs, setPolicyReqs] = useState<{
    requireOtp: boolean;
    requirePayment: boolean;
    feeInr?: number;
  }>({ requireOtp: false, requirePayment: false });
  const [otpChallenge, setOtpChallenge] = useState<OtpChallengeResult | null>(null);
  const [otpCodeInput, setOtpCodeInput] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [paymentTx, setPaymentTx] = useState<PaymentTransaction | null>(null);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  // Voice assistant state
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const speechInputSupported = isSpeechRecognitionSupported();
  const speechOutputSupported = isSpeechSynthesisSupported();

  // Interactive availability sidebar state
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>(getTomorrowIsoDate());
  const [sidebarSlots, setSidebarSlots] = useState<AvailableSlotOption[]>([]);
  const [alternativeSlots, setAlternativeSlots] = useState<AvailableSlotOption[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedServiceId && services.length > 0) {
      setSelectedServiceId(services[0].id);
    }
  }, [services, selectedServiceId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const handleStopSpeaking = () => {
    stopSpeaking();
    setIsSpeaking(false);
  };

  const speakIfEnabled = (replyText: string, activeLang: SupportedLanguage) => {
    if (voiceMuted || !speechOutputSupported) return;
    const langCfg = SUPPORTED_LANGUAGES[activeLang];
    const result = speakAssistantText(replyText, langCfg.speechLang, {
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false),
      onError: () => {
        setIsSpeaking(false);
      },
    });
    if (!result.voiceAvailable) {
      setVoiceNotice(
        `Browser text-to-speech voice for ${langCfg.name} (${langCfg.speechLang}) is unavailable on this device; responses are shown as text.`
      );
    }
  };

  const handleToggleListening = () => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceNotice(
        'Voice input (Web Speech API) is not supported in this browser. Please type your message below.'
      );
      return;
    }

    handleStopSpeaking();
    setVoiceNotice(null);

    const langCfg = SUPPORTED_LANGUAGES[language];
    const recognition = new Ctor();
    recognition.lang = langCfg.speechLang;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    const basePrefix = input.trim() ? `${input.trim()} ` : '';

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0]?.transcript || '';
      }
      // Put recognized text in the input box for review & editing (never auto-send)
      setInput(`${basePrefix}${transcript.trimStart()}`);
    };

    recognition.onerror = (event) => {
      setIsListening(false);
      setVoiceNotice(mapSpeechRecognitionError(event.error, langCfg.name));
    };

    recognition.onend = () => {
      setIsListening(false);
      recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setIsListening(false);
      setVoiceNotice('Could not start voice recognition. Please use text input.');
    }
  };

  const handleLanguageChange = (nextLang: SupportedLanguage) => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    handleStopSpeaking();
    setVoiceNotice(null);
    setLanguage(nextLang);
    // Preserve all existing booking context when switching languages
    setContext((prev) => ({ ...prev, language: nextLang }));
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].id.startsWith('welcome')) {
        return [
          {
            ...prev[0],
            content: SUPPORTED_LANGUAGES[nextLang].welcomeMessage,
            timestamp: new Date().toISOString(),
          },
        ];
      }
      const langCfg = SUPPORTED_LANGUAGES[nextLang];
      return [
        ...prev,
        {
          id: `lang-${Date.now()}`,
          role: 'assistant',
          content: `**${langCfg.name} (${langCfg.nativeName})** — ${langCfg.welcomeMessage.split('.')[0]}.`,
          timestamp: new Date().toISOString(),
        },
      ];
    });
  };

  const fetchSidebarAvailability = async (svcId: string, dt: string) => {
    if (!svcId || !dt) return;
    setLoadingSlots(true);
    setSlotsError(null);
    try {
      const res = await api.getAvailability({ serviceId: svcId, date: dt });
      setSidebarSlots(res.slots);
      setAlternativeSlots(res.alternativeSlots);
    } catch (err) {
      setSlotsError(err instanceof Error ? err.message : 'Unable to check availability');
      setSidebarSlots([]);
      setAlternativeSlots([]);
    } finally {
      setLoadingSlots(false);
    }
  };

  useEffect(() => {
    if (selectedServiceId && selectedDate) {
      fetchSidebarAvailability(selectedServiceId, selectedDate);
    }
  }, [selectedServiceId, selectedDate]);

  // Sync sidebar when AI identifies a service or date
  useEffect(() => {
    if (context.service_id && context.service_id !== selectedServiceId) {
      setSelectedServiceId(context.service_id);
    }
    if (context.preferred_date && context.preferred_date !== selectedDate) {
      setSelectedDate(context.preferred_date);
    }
  }, [context.service_id, context.preferred_date]);

  const sendMessageToApi = async (
    userText: string | null,
    action?: ChatApiRequest['action']
  ) => {
    if (isSending) return;

    const nextHistory = [...messages];
    if (userText) {
      nextHistory.push({
        id: `user-${Date.now()}`,
        role: 'user',
        content: userText,
        timestamp: new Date().toISOString(),
      });
      setMessages(nextHistory);
      setInput('');
    }

    setIsSending(true);
    handleStopSpeaking();
    try {
      const res = await api.sendChat({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        context: { ...context, language },
        language,
        action,
      });

      if (onCapabilitiesUpdate && res.capabilities) {
        onCapabilitiesUpdate(res.capabilities);
      }
      if (res.policyRequirements) {
        setPolicyReqs(res.policyRequirements);
      }
      if (res.bookingResult || action?.type === 'decline_pending') {
        setOtpChallenge(null);
        setOtpCodeInput('');
        setPaymentTx(null);
        setVerificationError(null);
      }

      setContext({ ...res.context, language });
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          content: res.reply,
          timestamp: new Date().toISOString(),
          suggestedDoctors: res.suggestedDoctors,
          specialtyDiscovery: res.specialtyDiscovery,
          suggestedSlots: res.suggestedSlots,
          pendingConfirmation: res.pendingConfirmation,
          bookingResult: res.bookingResult,
          bookingsList: res.bookingsList,
          handoverRecommended: res.handoverRecommended,
          consentPromptRequired: res.consentPromptRequired,
          activeHold: res.activeHold,
        },
      ]);

      speakIfEnabled(res.reply, language);

      // Refresh sidebar slots whenever a booking/reschedule/cancel finishes
      if (res.bookingResult && selectedServiceId && selectedDate) {
        fetchSidebarAvailability(selectedServiceId, selectedDate);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach SmartBook AI';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `I ran into an issue: ${msg}`,
          timestamp: new Date().toISOString(),
          error: msg,
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      const prompt = initialPrompt;
      onConsumeInitialPrompt?.();
      sendMessageToApi(prompt);
    }
  }, [initialPrompt]);

  const handleReset = () => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    handleStopSpeaking();
    setVoiceNotice(null);
    setMessages([
      {
        ...WELCOME_MESSAGE,
        id: `welcome-${Date.now()}`,
        content: SUPPORTED_LANGUAGES[language].welcomeMessage,
        timestamp: new Date().toISOString(),
      },
    ]);
    setContext({ language });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    const trimmed = input.trim();
    if (!trimmed) return;
    sendMessageToApi(trimmed);
  };

  const activeLanguageConfig = SUPPORTED_LANGUAGES[language];
  const quickPrompts = activeLanguageConfig.quickPrompts;

  return (
    <div className="mx-auto grid max-w-7xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12 lg:px-8">
      {/* Main Conversational Chat Panel */}
      <section className="flex h-[calc(100vh-8.5rem)] min-h-[540px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-8">
        {/* Chat Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#0f213d] px-5 py-3.5 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-500/20 text-teal-300 ring-1 ring-teal-400/30">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold">SmartBook AI Receptionist</h2>
              <p className="text-xs text-slate-300">
                {capabilities?.aiMode === 'live'
                  ? `Connected to ${capabilities.aiProvider} with tool calling`
                  : 'Deterministic Demo AI • Live availability & atomic booking'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2 py-1 text-xs text-slate-200">
              <Languages className="h-3.5 w-3.5 text-teal-300" />
              <select
                aria-label="Conversation language"
                value={language}
                onChange={(e) => handleLanguageChange(e.target.value as SupportedLanguage)}
                className="bg-transparent text-xs font-medium text-white focus:outline-none"
              >
                {LANGUAGE_LIST.map((l) => (
                  <option key={l.code} value={l.code} className="bg-[#0f213d] text-white">
                    {l.nativeName} ({l.name})
                  </option>
                ))}
              </select>
            </label>

            {speechOutputSupported && (
              <button
                type="button"
                onClick={() => {
                  if (!voiceMuted) handleStopSpeaking();
                  setVoiceMuted((m) => !m);
                }}
                title={voiceMuted ? 'Unmute assistant voice' : 'Mute assistant voice'}
                className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/20"
              >
                {voiceMuted ? (
                  <>
                    <VolumeX className="h-3.5 w-3.5 text-amber-300" />
                    <span className="hidden sm:inline">Muted</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-teal-300" />
                    <span className="hidden sm:inline">Voice</span>
                  </>
                )}
              </button>
            )}

            {isSpeaking && (
              <button
                type="button"
                onClick={handleStopSpeaking}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-2.5 py-1.5 text-xs font-semibold text-rose-200 ring-1 ring-rose-400/30 transition hover:bg-rose-500/30"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop Speaking
              </button>
            )}

            {capabilities && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  capabilities.aiMode === 'live'
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : 'bg-amber-500/20 text-amber-200'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                {capabilities.aiMode === 'live' ? 'Live AI' : 'Demo Mode'}
              </span>
            )}
            <button
              onClick={handleReset}
              title="Start a new conversation"
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/20"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>
        </div>

        {/* Context Bar */}
        {(context.service_name || context.provider_name || context.preferred_date || context.full_name || context.booking_reference) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-5 py-2 text-xs text-slate-600">
            <span className="font-semibold text-[#0f213d]">Active context:</span>
            {context.service_name && (
              <span className="rounded-md bg-white px-2 py-0.5 font-medium ring-1 ring-slate-200">
                Service: {context.service_name}
              </span>
            )}
            {context.provider_name && (
              <span className="rounded-md bg-white px-2 py-0.5 font-medium ring-1 ring-slate-200">
                Doctor: {context.provider_name}
              </span>
            )}
            {context.preferred_date && (
              <span className="rounded-md bg-white px-2 py-0.5 font-medium ring-1 ring-slate-200">
                Date: {formatDateReadable(context.preferred_date)}
              </span>
            )}
            {context.selected_slot && (
              <span className="rounded-md bg-teal-50 px-2 py-0.5 font-medium text-teal-800 ring-1 ring-teal-200">
                Slot: {formatTime12(context.selected_slot.start_time)} ({context.selected_slot.provider_name})
              </span>
            )}
            {context.full_name && (
              <span className="rounded-md bg-white px-2 py-0.5 font-medium ring-1 ring-slate-200">
                Guest: {context.full_name}
              </span>
            )}
            {context.booking_reference && (
              <span className="rounded-md bg-white px-2 py-0.5 font-mono font-medium ring-1 ring-slate-200">
                Ref: {context.booking_reference}
              </span>
            )}
          </div>
        )}

        {/* Messages Feed */}
        <div className="scrollbar-thin flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const isLast = idx === messages.length - 1;
            return (
              <div
                key={msg.id}
                className={`flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                    isUser ? 'bg-teal-600 text-white' : 'bg-[#0f213d] text-teal-300'
                  }`}
                >
                  {isUser ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                </div>

                <div className={`max-w-[85%] space-y-3 ${isUser ? 'items-end text-right' : 'items-start'}`}>
                  <div
                    className={`rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-line ${
                      isUser
                        ? 'rounded-tr-sm bg-[#0f213d] text-white'
                        : msg.error
                          ? 'rounded-tl-sm border border-rose-200 bg-rose-50 text-rose-800'
                          : 'rounded-tl-sm border border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    {msg.content.split('**').map((part, i) =>
                      i % 2 === 1 ? (
                        <strong key={i} className="font-semibold">
                          {part}
                        </strong>
                      ) : (
                        <span key={i}>{part}</span>
                      )
                    )}
                  </div>

                  {/* Speciality Doctor Discovery Cards */}
                  {msg.suggestedDoctors && msg.suggestedDoctors.length > 0 && (
                    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-sm">
                      <p className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <Stethoscope className="h-3.5 w-3.5 text-teal-600" />
                        {msg.specialtyDiscovery || 'Matching'} Doctors — Select Doctor or Service
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {msg.suggestedDoctors.map((doc) => (
                          <button
                            key={doc.provider_id}
                            disabled={isSending}
                            onClick={() =>
                              sendMessageToApi(null, {
                                type: 'select_doctor',
                                providerId: doc.provider_id,
                              })
                            }
                            className="flex flex-col rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-left transition hover:border-teal-600 hover:bg-teal-50/40 disabled:opacity-50"
                          >
                            <span className="text-sm font-bold text-[#0f213d]">
                              {doc.provider_name}
                            </span>
                            <span className="mt-0.5 text-xs font-medium text-teal-700">
                              {doc.service_name}
                            </span>
                            <span className="mt-0.5 text-[11px] text-slate-500">
                              {doc.duration_minutes} mins
                            </span>
                          </button>
                        ))}
                        <button
                          disabled={isSending}
                          onClick={() =>
                            sendMessageToApi(null, {
                              type: 'select_doctor',
                              specialty: msg.specialtyDiscovery,
                              nextAvailable: true,
                            })
                          }
                          className="flex flex-col justify-center rounded-xl border border-teal-200 bg-teal-50/70 p-2.5 text-left transition hover:border-teal-600 hover:bg-teal-100/60 disabled:opacity-50"
                        >
                          <span className="text-sm font-bold text-teal-900">
                            Next Available Doctor
                          </span>
                          <span className="mt-0.5 text-xs text-teal-700">
                            Check earliest open {msg.specialtyDiscovery || ''} slot
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Interactive Suggested Slots */}
                  {msg.suggestedSlots && msg.suggestedSlots.length > 0 && (
                    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 text-left shadow-sm">
                      <p className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        <Clock className="h-3.5 w-3.5 text-teal-600" />
                        Verified Available Slots — Click to Select
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {msg.suggestedSlots.map((slot) => (
                          <button
                            key={slot.slot_id}
                            disabled={isSending}
                            onClick={() => sendMessageToApi(null, { type: 'select_slot', slot })}
                            className="flex flex-col rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-left transition hover:border-teal-600 hover:bg-teal-50/40 disabled:opacity-50"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-bold text-[#0f213d]">
                                {formatTime12(slot.start_time)}
                              </span>
                              <span className="rounded bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                                {slot.duration_minutes}m
                              </span>
                            </div>
                            <span className="mt-1 text-xs font-medium text-teal-700">
                              {formatDateReadable(slot.slot_date)} • {slot.service_name}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                              <Stethoscope className="h-3 w-3" />
                              {slot.provider_name}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* DPDP Privacy Consent Card */}
                  {msg.consentPromptRequired && isLast && !context.consent_record?.accepted && (
                    <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-4 text-left shadow-sm">
                      <p className="text-xs font-bold uppercase tracking-wide text-indigo-900">
                        Privacy Notice &amp; Explicit Consent (DPDP Act 2023)
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-700">
                        Before collecting your <strong>full name, email, and phone number</strong>,
                        please confirm your consent to use them solely for holding, confirming, and
                        managing this clinic appointment.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isSending}
                          onClick={async () => {
                            try {
                              const { consent } = await api.recordConsent({
                                accepted: true,
                                locale: language,
                              });
                              const nextCtx = { ...context, consent_record: consent, language };
                              setContext(nextCtx);
                              const res = await api.sendChat({
                                messages: messages.map((m) => ({
                                  role: m.role,
                                  content: m.content,
                                })),
                                context: nextCtx,
                                language,
                                consent: { accepted: true },
                                action: { type: 'grant_consent' },
                              });
                              setContext({ ...res.context, language });
                              setMessages((prev) => [
                                ...prev,
                                {
                                  id: `assistant-${Date.now()}`,
                                  role: 'assistant',
                                  content: res.reply,
                                  timestamp: new Date().toISOString(),
                                },
                              ]);
                            } catch {
                              // Keep flow safe if consent endpoint is unreachable
                            }
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f213d] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#19335c] disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 text-teal-300" />
                          I Consent &amp; Continue
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Clinic Staff Handover Notice */}
                  {msg.handoverRecommended && (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 text-left shadow-sm">
                      <p className="text-xs font-bold uppercase tracking-wide text-amber-900">
                        Clinic Reception Desk Handover
                      </p>
                      <p className="mt-1 text-xs text-amber-800">
                        Need direct staff help? Call our clinic desk at{' '}
                        <a href="tel:+918041239900" className="font-bold underline">
                          +91 80 4123 9900
                        </a>
                        .
                      </p>
                    </div>
                  )}

                  {/* Explicit Confirmation Card (with optional OTP & Sandbox Payment when required) */}
                  {msg.pendingConfirmation && isLast && (
                    <div className="rounded-2xl border border-teal-200 bg-teal-50/60 p-4 text-left shadow-sm space-y-3">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide text-teal-800">
                          Confirmation Required
                        </p>
                        <p className="mt-1 text-sm font-medium text-[#0f213d]">
                          {msg.pendingConfirmation.summary}
                        </p>
                      </div>

                      {verificationError && (
                        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                          {verificationError}
                        </div>
                      )}

                      {/* OTP Verification when required by clinic policy */}
                      {msg.pendingConfirmation.type === 'create_booking' && policyReqs.requireOtp && (
                        <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-[#0f213d]">
                              1. Phone Verification (OTP Test Mode)
                            </span>
                            {context.otp_verification_token ? (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                Verified
                              </span>
                            ) : null}
                          </div>
                          {!context.otp_verification_token && !otpChallenge && (
                            <button
                              type="button"
                              disabled={otpBusy}
                              onClick={async () => {
                                setOtpBusy(true);
                                setVerificationError(null);
                                try {
                                  const challenge = await api.requestOtp({
                                    phone: msg.pendingConfirmation!.phone || context.phone || '',
                                    hold_id: context.active_hold?.id,
                                    adapter_id: context.adapter_id,
                                    channel: 'sms',
                                  });
                                  setOtpChallenge(challenge);
                                } catch (err) {
                                  setVerificationError(
                                    err instanceof Error ? err.message : 'Unable to send OTP'
                                  );
                                } finally {
                                  setOtpBusy(false);
                                }
                              }}
                              className="rounded-lg bg-[#0f213d] px-3 py-1.5 font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
                            >
                              {otpBusy ? 'Sending OTP...' : 'Send Test-Mode OTP'}
                            </button>
                          )}
                          {!context.otp_verification_token && otpChallenge && (
                            <div className="space-y-2">
                              {otpChallenge.test_otp && (
                                <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-900 border border-amber-200">
                                  Test-Mode OTP for {otpChallenge.destination_masked}:{' '}
                                  <code className="font-bold">{otpChallenge.test_otp}</code>
                                </p>
                              )}
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  maxLength={6}
                                  placeholder="Enter 6-digit OTP"
                                  value={otpCodeInput}
                                  onChange={(e) => setOtpCodeInput(e.target.value)}
                                  className="w-40 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={otpBusy}
                                  onClick={async () => {
                                    setOtpBusy(true);
                                    setVerificationError(null);
                                    try {
                                      const res = await api.verifyOtp({
                                        challenge_id: otpChallenge.challenge_id,
                                        otp: otpCodeInput.trim(),
                                      });
                                      setContext((prev) => ({
                                        ...prev,
                                        otp_verified: true,
                                        otp_verification_token: res.verification_token,
                                      }));
                                    } catch (err) {
                                      const msgText =
                                        err instanceof Error ? err.message : 'OTP verification failed';
                                      setVerificationError(msgText);
                                      if (err instanceof ApiError && err.code === 'OTP_MAX_ATTEMPTS') {
                                        setOtpChallenge(null);
                                        setContext((prev) => ({
                                          ...prev,
                                          active_hold: undefined,
                                          pending_confirmation: undefined,
                                        }));
                                      }
                                    } finally {
                                      setOtpBusy(false);
                                    }
                                  }}
                                  className="rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                                >
                                  Verify OTP
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Sandbox Payment when required by clinic policy */}
                      {msg.pendingConfirmation.type === 'create_booking' &&
                        policyReqs.requirePayment &&
                        (!policyReqs.requireOtp || Boolean(context.otp_verification_token)) && (
                          <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-[#0f213d]">
                                Consultation Fee: INR {paymentTx?.amount_inr ?? policyReqs.feeInr ?? 500} (Razorpay Sandbox)
                              </span>
                              {context.payment_transaction_id ? (
                                <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                  Paid &amp; Verified
                                </span>
                              ) : null}
                            </div>

                            {!context.payment_transaction_id && !paymentTx && (
                              <button
                                type="button"
                                disabled={paymentBusy}
                                onClick={async () => {
                                  setPaymentBusy(true);
                                  setVerificationError(null);
                                  try {
                                    const res = await api.initiatePayment({
                                      service_id: msg.pendingConfirmation!.service_id!,
                                      hold_id: context.active_hold?.id,
                                      adapter_id: context.adapter_id,
                                    });
                                    setPaymentTx(res.transaction);
                                  } catch (err) {
                                    setVerificationError(
                                      err instanceof Error ? err.message : 'Unable to initiate payment'
                                    );
                                  } finally {
                                    setPaymentBusy(false);
                                  }
                                }}
                                className="rounded-lg bg-[#0f213d] px-3 py-1.5 font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
                              >
                                {paymentBusy ? 'Creating Order...' : 'Proceed to Sandbox Payment'}
                              </button>
                            )}

                            {!context.payment_transaction_id && paymentTx && (
                              <div className="space-y-2">
                                <p className="text-[11px] text-slate-500">
                                  Order: <code>{paymentTx.order_id}</code> (Backend HMAC verified)
                                </p>
                                <div className="flex flex-wrap gap-2">
                                  {(['succeeded', 'failed', 'timeout'] as const).map((outcome) => (
                                    <button
                                      key={outcome}
                                      type="button"
                                      disabled={paymentBusy}
                                      onClick={async () => {
                                        setPaymentBusy(true);
                                        setVerificationError(null);
                                        try {
                                          const res = await api.sandboxCheckout({
                                            transaction_id: paymentTx.id,
                                            checkout_token: paymentTx.checkout_token,
                                            outcome,
                                            adapter_id: context.adapter_id,
                                          });
                                          setPaymentTx(res.transaction);
                                          if (res.transaction.status === 'succeeded') {
                                            setContext((prev) => ({
                                              ...prev,
                                              payment_transaction_id: res.transaction.id,
                                            }));
                                          } else {
                                            setPaymentTx(null);
                                            setVerificationError(
                                              `Payment ${res.transaction.status}${
                                                res.hold_released
                                                  ? ' — temporary slot hold was released. Please choose a new slot.'
                                                  : '.'
                                              }`
                                            );
                                            if (res.hold_released) {
                                              setContext((prev) => ({
                                                ...prev,
                                                active_hold: undefined,
                                                pending_confirmation: undefined,
                                              }));
                                            }
                                          }
                                        } catch (err) {
                                          setVerificationError(
                                            err instanceof Error ? err.message : 'Payment error'
                                          );
                                        } finally {
                                          setPaymentBusy(false);
                                        }
                                      }}
                                      className={`rounded-lg px-3 py-1.5 font-semibold text-white disabled:opacity-50 ${
                                        outcome === 'succeeded'
                                          ? 'bg-teal-700 hover:bg-teal-800'
                                          : outcome === 'failed'
                                          ? 'bg-rose-700 hover:bg-rose-800'
                                          : 'bg-amber-700 hover:bg-amber-800'
                                      }`}
                                    >
                                      {outcome === 'succeeded'
                                        ? `Pay INR ${paymentTx.amount_inr} (Success)`
                                        : outcome === 'failed'
                                        ? 'Simulate Failure'
                                        : 'Simulate Timeout'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                      <div className="flex flex-wrap gap-2">
                        <button
                          disabled={
                            isSending ||
                            (msg.pendingConfirmation.type === 'create_booking' &&
                              ((policyReqs.requireOtp && !context.otp_verification_token) ||
                                (policyReqs.requirePayment && !context.payment_transaction_id)))
                          }
                          onClick={() => sendMessageToApi(null, { type: 'confirm_pending' })}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-teal-800 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Confirm &amp; Execute
                        </button>
                        <button
                          disabled={isSending}
                          onClick={() => sendMessageToApi(null, { type: 'decline_pending' })}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Cancel Request
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Confirmed/Updated Booking Card */}
                  {msg.bookingResult && (
                    <div className="text-left">
                      <BookingCard
                        booking={msg.bookingResult}
                        compact
                        onReschedule={(b) => sendMessageToApi(`Reschedule ${b.booking_reference}`)}
                        onCancel={(b) => sendMessageToApi(`Cancel ${b.booking_reference}`)}
                      />
                    </div>
                  )}

                  {/* Retrieved Bookings List */}
                  {msg.bookingsList && msg.bookingsList.length > 0 && (
                    <div className="space-y-2.5 text-left">
                      {msg.bookingsList.map((b) => (
                        <BookingCard
                          key={b.id}
                          booking={b}
                          compact
                          onReschedule={(bk) => sendMessageToApi(`Reschedule ${bk.booking_reference}`)}
                          onCancel={(bk) => sendMessageToApi(`Cancel ${bk.booking_reference}`)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {isSending && (
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#0f213d] text-teal-300">
                <Bot className="h-4 w-4" />
              </div>
              <div className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-medium text-slate-600">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-600" />
                Checking schedules &amp; thinking...
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Quick Prompts + Voice Status + Composer */}
        <div className="border-t border-slate-200 bg-slate-50/70 p-4">
          {(isListening || isSpeaking || isSending || voiceNotice) && (
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                {isListening && (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-rose-600" />
                    Listening ({activeLanguageConfig.name})... Speak, then review text before sending.
                  </span>
                )}
                {!isListening && isSending && (
                  <span className="inline-flex items-center gap-1.5 font-medium text-teal-700">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Processing request...
                  </span>
                )}
                {!isListening && !isSending && isSpeaking && (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-teal-700">
                    <Volume2 className="h-3.5 w-3.5 animate-pulse" />
                    Speaking response ({activeLanguageConfig.name})...
                  </span>
                )}
                {voiceNotice && !isListening && (
                  <span className="inline-flex items-center gap-1.5 text-amber-800">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                    {voiceNotice}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {isSpeaking && (
                  <button
                    type="button"
                    onClick={handleStopSpeaking}
                    className="rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
                  >
                    Stop Speaking
                  </button>
                )}
                {voiceNotice && (
                  <button
                    type="button"
                    onClick={() => setVoiceNotice(null)}
                    className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {quickPrompts.map((q) => (
              <button
                key={q}
                disabled={isSending}
                onClick={() => sendMessageToApi(q)}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-teal-500 hover:text-[#0f213d] disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="flex gap-2">
            <button
              type="button"
              onClick={handleToggleListening}
              disabled={isSending}
              aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
              aria-pressed={isListening}
              title={
                speechInputSupported
                  ? isListening
                    ? 'Stop listening'
                    : `Speak in ${activeLanguageConfig.name} (${activeLanguageConfig.speechLang})`
                  : 'Voice input unavailable in this browser — type instead'
              }
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-semibold transition focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none disabled:opacity-50 ${
                isListening
                  ? 'border-rose-300 bg-rose-600 text-white hover:bg-rose-700'
                  : speechInputSupported
                    ? 'border-slate-300 bg-white text-[#0f213d] hover:border-teal-600 hover:text-teal-700'
                    : 'border-slate-200 bg-slate-100 text-slate-400'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              <span className="hidden md:inline text-xs">{isListening ? 'Stop' : 'Speak'}</span>
            </button>

            <input
              type="text"
              aria-label="Appointment message input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Type or speak in ${activeLanguageConfig.name} (e.g. "${activeLanguageConfig.quickPrompts[0]}")`}
              className="flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f213d] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#163057] focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4 text-teal-400" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
          <p className="mt-2 text-[11px] text-slate-500">
            Speak or type your request—review voice text before sending. We only collect your name,
            email, and phone for booking. For medical emergencies, call <strong>108</strong> or{' '}
            <strong>112</strong>.
          </p>
        </div>
      </section>

      {/* Interactive Appointment Calendar & Live Availability Sidebar */}
      <aside className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-bold text-[#0f213d]">
              Live Availability
            </h3>
            <p className="text-xs text-slate-500">Real-time database slots by service &amp; date</p>
          </div>
          <Calendar className="h-5 w-5 text-teal-600" />
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700">Service</label>
            <select
              value={selectedServiceId}
              onChange={(e) => setSelectedServiceId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              {services.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.service_name} ({svc.duration_minutes}m)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Date</label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="scrollbar-thin mt-4 flex-1 space-y-3 overflow-y-auto pr-1">
          {loadingSlots ? (
            <div className="flex items-center justify-center py-10 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-teal-600" />
              Checking provider schedules...
            </div>
          ) : slotsError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertCircle className="h-4 w-4" />
                Availability Notice
              </div>
              <p className="mt-1">{slotsError}</p>
            </div>
          ) : sidebarSlots.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-600">
                {sidebarSlots.length} open slot{sidebarSlots.length === 1 ? '' : 's'} on{' '}
                {formatDateReadable(selectedDate)}
              </p>
              {sidebarSlots.map((slot) => (
                <button
                  key={slot.slot_id}
                  disabled={isSending}
                  onClick={() => sendMessageToApi(null, { type: 'select_slot', slot })}
                  className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-teal-600 hover:bg-teal-50/50"
                >
                  <div>
                    <div className="text-sm font-bold text-[#0f213d]">
                      {formatTime12(slot.start_time)} – {formatTime12(slot.end_time)}
                    </div>
                    <div className="text-xs text-slate-500">{slot.provider_name}</div>
                  </div>
                  <span className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-teal-700 ring-1 ring-teal-200">
                    Select
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                No open slots found on {formatDateReadable(selectedDate)}.
              </div>
              {alternativeSlots.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-600">
                    Next available alternatives:
                  </p>
                  {alternativeSlots.map((slot) => (
                    <button
                      key={slot.slot_id}
                      disabled={isSending}
                      onClick={() => sendMessageToApi(null, { type: 'select_slot', slot })}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition hover:border-teal-600"
                    >
                      <div>
                        <div className="text-xs font-semibold text-teal-700">
                          {formatDateReadable(slot.slot_date)}
                        </div>
                        <div className="text-sm font-bold text-[#0f213d]">
                          {formatTime12(slot.start_time)}
                        </div>
                        <div className="text-xs text-slate-500">{slot.provider_name}</div>
                      </div>
                      <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-[#0f213d]">
                        Pick
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
