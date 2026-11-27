export type SupportedLanguage = 'en' | 'kn' | 'ml' | 'hi' | 'ta';

export interface LanguageOption {
  code: SupportedLanguage;
  name: string;
  nativeName: string;
  speechLang: string;
  quickPrompts: string[];
  welcomeMessage: string;
}

export const SUPPORTED_LANGUAGES: Record<SupportedLanguage, LanguageOption> = {
  en: {
    code: 'en',
    name: 'English',
    nativeName: 'English',
    speechLang: 'en-IN',
    quickPrompts: [
      'Dental checkup tomorrow evening',
      'Teeth cleaning tomorrow morning',
      'Lookup my booking',
      'What services do you offer?',
    ],
    welcomeMessage:
      "Hello! I'm **SmartBook AI**, your virtual appointment receptionist. I can help you check real-time availability, book a new appointment, or retrieve, reschedule, or cancel an existing booking. What can I help you with today?",
  },
  kn: {
    code: 'kn',
    name: 'Kannada',
    nativeName: 'ಕನ್ನಡ',
    speechLang: 'kn-IN',
    quickPrompts: [
      'ನಾಳೆ ಸಂಜೆ ಹಲ್ಲಿನ ತಪಾಸಣೆ ಬೇಕು',
      'ನಾಳೆ ಬೆಳಿಗ್ಗೆ ಹಲ್ಲು ಸ್ವಚ್ಛಗೊಳಿಸುವಿಕೆ',
      'ನನ್ನ ಬುಕಿಂಗ್ ನೋಡಿ',
      'ಯಾವ ಸೇವೆಗಳು ಲಭ್ಯವಿವೆ?',
    ],
    welcomeMessage:
      'ನಮಸ್ಕಾರ! ನಾನು **SmartBook AI**, ನಿಮ್ಮ ವರ್ಚುವಲ್ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ರಿಸೆಪ್ಷನಿಸ್ಟ್. ಲಭ್ಯವಿರುವ ಸಮಯವನ್ನು ಪರಿಶೀಲಿಸಲು, ಹೊಸ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು, ಬದಲಾಯಿಸಲು ಅಥವಾ ರದ್ದುಗೊಳಿಸಲು ನಾನು ನಿಮಗೆ ಸಹಾಯ ಮಾಡಬಲ್ಲೆ. ಇಂದು ನಾನು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಲಿ?',
  },
  ml: {
    code: 'ml',
    name: 'Malayalam',
    nativeName: 'മലയാളം',
    speechLang: 'ml-IN',
    quickPrompts: [
      'നാളെ വൈകുന്നേരം ഡെന്റൽ ചെക്കപ്പ് വേണം',
      'നാളെ രാവിലെ പല്ല് ക്ലീനിംഗ്',
      'എന്റെ ബുക്കിംഗ് പരിശോധിക്കുക',
      'ലഭ്യമായ സേവനങ്ങൾ എന്തൊക്കെയാണ്?',
    ],
    welcomeMessage:
      'നമസ്കാരം! ഞാൻ **SmartBook AI**, നിങ്ങളുടെ വെർച്വൽ അപ്പോയിന്റ്മെന്റ് റിസപ്ഷനിസ്റ്റ് ആണ്. ലഭ്യമായ സമയങ്ങൾ പരിശോധിക്കാനും പുതിയ അപ്പോയിന്റ്മെന്റ് ബുക്ക് ചെയ്യാനും സമയം മാറ്റാനും റദ്ദാക്കാനും എനിക്ക് സഹായിക്കാനാകും. ഇന്ന് ഞാൻ എങ്ങനെ സഹായിക്കാം?',
  },
  hi: {
    code: 'hi',
    name: 'Hindi',
    nativeName: 'हिन्दी',
    speechLang: 'hi-IN',
    quickPrompts: [
      'मुझे कल शाम डेंटल चेकअप चाहिए',
      'कल सुबह दांतों की सफाई बुक करें',
      'मेरी बुकिंग देखें',
      'कौन-सी सेवाएँ उपलब्ध हैं?',
    ],
    welcomeMessage:
      'नमस्ते! मैं **SmartBook AI** हूँ, आपका वर्चुअल अपॉइंटमेंट रिसेप्शनिस्ट। मैं उपलब्ध स्लॉट जांचने, नया अपॉइंटमेंट बुक करने, रीशेड्यूल करने या रद्द करने में आपकी मदद कर सकता हूँ। आज मैं आपकी क्या सहायता कर सकता हूँ?',
  },
  ta: {
    code: 'ta',
    name: 'Tamil',
    nativeName: 'தமிழ்',
    speechLang: 'ta-IN',
    quickPrompts: [
      'நாளை மாலை பல் பரிசோதனை வேண்டும்',
      'நாளை காலை பல் சுத்தம் செய்யும் நேரம்',
      'என் முன்பதிவை பார்க்கவும்',
      'என்ன சேவைகள் உள்ளன?',
    ],
    welcomeMessage:
      'வணக்கம்! நான் **SmartBook AI**, உங்கள் மெய்நிகர் நேர ஒதுக்கீடு உதவியாளர். நேர இருப்பைச் சரிபார்க்கவும், புதிய நேரம் முன்பதிவு செய்யவும், மாற்றவும் அல்லது ரத்து செய்யவும் நான் உதவ முடியும். இன்று நான் உங்களுக்கு எப்படி உதவட்டும்?',
  },
};

export const LANGUAGE_LIST: LanguageOption[] = Object.values(SUPPORTED_LANGUAGES);

export function normalizeLanguage(lang?: string): SupportedLanguage {
  if (lang === 'kn' || lang === 'ml' || lang === 'hi' || lang === 'ta' || lang === 'en') {
    return lang;
  }
  return 'en';
}
