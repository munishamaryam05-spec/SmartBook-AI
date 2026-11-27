export interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string };
    };
  };
}

export interface BrowserSpeechRecognitionErrorEvent {
  error: string;
  message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\n+/g, '. ')
    .trim();
}

export function pickVoiceForLanguage(speechLang: string): {
  voice: SpeechSynthesisVoice | null;
  matched: boolean;
} {
  if (!isSpeechSynthesisSupported()) return { voice: null, matched: false };
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) {
    return { voice: null, matched: false };
  }

  const targetLower = speechLang.toLowerCase();
  const base = targetLower.split('-')[0];

  const exact = voices.find((v) => v.lang.toLowerCase() === targetLower);
  if (exact) return { voice: exact, matched: true };

  const prefix = voices.find((v) => v.lang.toLowerCase().startsWith(`${base}-`) || v.lang.toLowerCase() === base);
  if (prefix) return { voice: prefix, matched: true };

  return { voice: null, matched: false };
}

export function stopSpeaking(): void {
  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speakAssistantText(
  text: string,
  speechLang: string,
  callbacks: {
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (msg: string) => void;
  }
): { started: boolean; voiceAvailable: boolean } {
  if (!isSpeechSynthesisSupported()) {
    return { started: false, voiceAvailable: false };
  }

  const clean = stripMarkdownForSpeech(text);
  if (!clean) {
    return { started: false, voiceAvailable: true };
  }

  window.speechSynthesis.cancel();

  const { voice, matched } = pickVoiceForLanguage(speechLang);
  const voicesLoaded = window.speechSynthesis.getVoices().length > 0;
  // If voices are loaded and none match the requested non-English language, skip speaking in wrong accent
  if (voicesLoaded && !matched && !speechLang.toLowerCase().startsWith('en')) {
    return { started: false, voiceAvailable: false };
  }

  const utterance = new SpeechSynthesisUtterance(clean);
  utterance.lang = speechLang;
  if (voice) {
    utterance.voice = voice;
  }
  utterance.rate = 1;
  utterance.onstart = () => callbacks.onStart?.();
  utterance.onend = () => callbacks.onEnd?.();
  utterance.onerror = () => callbacks.onError?.('Unable to play voice response in this browser.');

  window.speechSynthesis.speak(utterance);
  return { started: true, voiceAvailable: matched || !voicesLoaded || speechLang.toLowerCase().startsWith('en') };
}

export function mapSpeechRecognitionError(errorCode: string, langLabel: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. You can allow mic access in browser settings or type your message below.';
    case 'no-speech':
      return 'No speech was detected. Please try speaking again or type your request.';
    case 'audio-capture':
      return 'No microphone was found on this device. Please use text input instead.';
    case 'language-not-supported':
      return `Browser speech recognition does not support ${langLabel} on this device. You can still type in ${langLabel} below.`;
    case 'network':
      return 'Browser speech recognition service encountered a network error. Please use text input instead.';
    default:
      return `Voice recognition stopped (${errorCode}). Please review the text box or type your request.`;
  }
}
