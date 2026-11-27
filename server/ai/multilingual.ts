import type { SupportedLanguage } from '../../shared/languages';
import type { AvailableSlotOption, BookingWithDetails, Provider, Service } from '../../shared/types';
import { addDaysIso, getTodayIso, isValidIsoDate } from '../lib/time';

/** Converts Kannada, Malayalam, Devanagari, and Tamil numerals to ASCII 0-9. */
export function normalizeDigits(input: string): string {
  const ranges: Array<[number, number]> = [
    [0x0ce6, 0x0cef], // Kannada
    [0x0d66, 0x0d6f], // Malayalam
    [0x0966, 0x096f], // Devanagari (Hindi)
    [0x0be6, 0x0bef], // Tamil
  ];
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    let replaced = ch;
    for (const [start, end] of ranges) {
      if (code >= start && code <= end) {
        replaced = String(code - start);
        break;
      }
    }
    out += replaced;
  }
  return out;
}

export function format12(hhmm: string): string {
  const [hStr, mStr] = hhmm.slice(0, 5).split(':');
  const h = Number(hStr);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${suffix}`;
}

export function isConfirmMessage(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (/^(yes|yep|yeah|confirm|confirmed|sure|ok|okay|go ahead|book it|proceed|do it)\b/i.test(lower)) {
    return true;
  }
  return /(ಹೌದು|ದೃಢೀಕರಿಸಿ|ಖಚಿತ|ಸರಿ|ಬುಕ್ ಮಾಡಿ|hawdu|howdu|അതെ|സ്ഥിരീകരിക്കുക|ശരി|ഉറപ്പിക്കുക|athe|हाँ|हां|कन्फर्म|पुष्टि|ठीक|बुक करें|haan|ஆம்|உறுதி|சரி|aam|aamam)/i.test(
    lower
  );
}

export function isDeclineMessage(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (/^(no|nope|cancel|stop|nevermind|never mind|abort|don't)\b/i.test(lower)) {
    return true;
  }
  return /(ಬೇಡ|ಇಲ್ಲ|beda|illa|വേണ്ട|ഇല്ല|venda|नहीं|मत|nahi|nahin|வேண்டாம்|இல்லை|vendaam|illai)/i.test(
    lower
  );
}

export function detectMultilingualIntent(
  text: string
): 'cancel' | 'reschedule' | 'lookup' | 'services' | 'book' | null {
  const lower = text.toLowerCase();

  if (
    /\bcancel\b/.test(lower) ||
    /(ರದ್ದು|raddumaadi|റദ്ദാ|ക്യാൻസൽ|रद्द|कैंसिल|ரத்து|கேன்சல்)/i.test(lower)
  ) {
    return 'cancel';
  }
  if (
    /\breschedule\b|\bmove\b|\bchange\b/.test(lower) ||
    /(ಬದಲಾಯಿಸಿ|ಬದಲಿಸಿ|ಮರುನಿಗದಿ|badalisi|മാറ്റുക|മാറ്റണം|റീഷെഡ്യൂൾ|बदल|रीशेड्यूल|மாற்ற|மாற்று|ரீஷெட்யூல்)/i.test(
      lower
    )
  ) {
    return 'reschedule';
  }
  if (
    /\blookup\b|\bfind\b|\bview\b|\bcheck my\b|\bmy booking\b|\bstatus\b/.test(lower) ||
    /(ನನ್ನ ಬುಕಿಂಗ್|ಬುಕಿಂಗ್ ನೋಡಿ|ಪರಿಶೀಲಿಸಿ|ಹುಡುಕಿ|എന്റെ ബുക്കിംഗ്|പരിശോധിക്കുക|കാണുക|मेरी बुकिंग|बुकिंग देखें|जांचें|खोजें|என் முன்பதிவு|முன்பதிவை பார்க்க|சரிபார்)/i.test(
      lower
    )
  ) {
    return 'lookup';
  }
  if (
    /\bservice(s)?\b|\bwhat do you offer\b|\bmenu\b/.test(lower) ||
    /(ಸೇವೆಗಳು|ಯಾವ ಸೇವೆ|സേവനങ്ങൾ|सेवाएँ|सेवाएं|சேவைகள்)/i.test(lower)
  ) {
    return 'services';
  }
  if (
    /\bbook\b|\bappointment\b|\bneed\b|\bschedule\b|\bavailab/.test(lower) ||
    /(ಅಪಾಯಿಂಟ್|ಬುಕ್|ಬೇಕು|ബുക്ക്|അപ്പോയിന്റ്മെന്റ്|വേണം|बुक|अपॉइंटमेंट|चाहिए|முன்பதிவு|நேரம்|வேண்டும்)/i.test(
      lower
    )
  ) {
    return 'book';
  }
  return null;
}

export function parseMultilingualDate(
  rawText: string,
  lang: SupportedLanguage
): { date?: string; pastError?: string } {
  const text = normalizeDigits(rawText);
  const lower = text.toLowerCase();
  const today = getTodayIso();

  // Yesterday across languages
  if (
    /\byesterday\b/.test(lower) ||
    /(ನಿನ್ನೆ|ninne|ഇന്നലെ|innale|बीता कल|நேற்று|netru)/i.test(lower)
  ) {
    return { pastError: localizeText(lang, 'pastDateError') };
  }

  // Day after tomorrow
  if (
    /\bday after tomorrow\b/.test(lower) ||
    /(ನಾಡಿದ್ದು|naadiddu|മറ്റന്നാൾ|mattannaal|परसों|parson|நாளை மறுநாள்)/i.test(lower)
  ) {
    return { date: addDaysIso(today, 2) };
  }

  // Today
  if (
    /\btoday\b/.test(lower) ||
    /(ಇಂದು|ಇವತ್ತು|indu|ivattu|ഇന്ന്|innu|आज|aaj|இன்று|indru)/i.test(lower)
  ) {
    return { date: today };
  }

  // Tomorrow (in Hindi appointment context, कल = tomorrow)
  if (
    /\btomorrow\b/.test(lower) ||
    /(ನಾಳೆ|naale|നാളെ|कल|kal|நாளை|naalai)/i.test(lower)
  ) {
    return { date: addDaysIso(today, 1) };
  }

  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    if (!isValidIsoDate(isoMatch[1])) {
      return {
        pastError: localizeText(lang, 'invalidCalendarDate', { date: isoMatch[1] }),
      };
    }
    if (isoMatch[1] < today) {
      return {
        pastError: localizeText(lang, 'pastSpecificDate', { date: isoMatch[1] }),
      };
    }
    return { date: isoMatch[1] };
  }

  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  for (let i = 0; i < weekdays.length; i++) {
    if (new RegExp(`\\b${weekdays[i]}\\b`).test(lower)) {
      const now = new Date();
      const diff = (i - now.getDay() + 7) % 7 || 7;
      return { date: addDaysIso(today, diff) };
    }
  }

  return {};
}

export function parseMultilingualTimeOfDay(
  text: string
): 'morning' | 'afternoon' | 'evening' | undefined {
  const lower = text.toLowerCase();
  if (
    /\bmorning\b/.test(lower) ||
    /(ಬೆಳಿಗ್ಗೆ|ಬೆಳಗ್ಗೆ|beligge|രാവിലെ|ravile|सुबह|subah|காலை|kaalai)/i.test(lower)
  ) {
    return 'morning';
  }
  if (
    /\bafternoon\b/.test(lower) ||
    /(ಮಧ್ಯಾಹ್ನ|madhyahna|ഉച്ചയ്ക്ക്|ഉച്ച|uchaykku|दोपहर|dopahar|மதியம்|madhiyam)/i.test(lower)
  ) {
    return 'afternoon';
  }
  if (
    /\bevening\b|\bnight\b/.test(lower) ||
    /(ಸಂಜೆ|ರಾತ್ರಿ|sanje|വൈകുന്നേരം|വൈകിട്ട്|രാത്രി|vaikunneram|vaikitt|शाम|रात|shaam|மாலை|இரவு|maalai)/i.test(
      lower
    )
  ) {
    return 'evening';
  }
  return undefined;
}

export function matchMultilingualService(
  rawText: string,
  services: Service[]
): { matched?: Service; ambiguousCategory?: string } {
  const lower = rawText.toLowerCase();

  for (const s of services) {
    if (lower.includes(s.service_name.toLowerCase())) {
      return { matched: s };
    }
  }

  // Teeth Cleaning
  if (
    /\bclean(ing)?\b/.test(lower) ||
    /(ಹಲ್ಲು ಸ್ವಚ್ಛ|ಹಲ್ಲಿನ ಸ್ವಚ್ಛ|ಹಲ್ಲು ಕ್ಲೀನಿಂಗ್|പല്ല് ക്ലീനിംഗ്|പല്ല് വൃത്തി|दांतों की सफाई|दांत सफाई|टीथ क्लीनिंग|பல் சுத்தம்|பற்கள் சுத்தம்)/i.test(
      lower
    )
  ) {
    return { matched: services.find((s) => s.service_name.toLowerCase().includes('cleaning')) };
  }

  // Root Canal
  if (
    /\broot\s*canal\b/.test(lower) ||
    /(ರೂಟ್ ಕೆನಾಲ್|റൂട്ട് കനാൽ|रूट कैनाल|ரூட் கனால்)/i.test(lower)
  ) {
    return { matched: services.find((s) => s.service_name.toLowerCase().includes('root canal')) };
  }

  // Dental Checkup
  if (
    /\bcheck\s*up\b|\bcheckup\b/.test(lower) ||
    /(ಹಲ್ಲಿನ ತಪಾಸಣೆ|ಹಲ್ಲು ತಪಾಸಣೆ|ಡೆಂಟಲ್ ಚೆಕಪ್|ഡെന്റൽ ചെക്കപ്പ്|പല്ല് പരിശോധന|डेंटल चेकअप|दांतों की जांच|दांत की जांच|பல் பரிசோதனை|டெண்டல் செக்கப்)/i.test(
      lower
    )
  ) {
    return { matched: services.find((s) => s.service_name.toLowerCase().includes('checkup')) };
  }

  // Physiotherapy
  if (
    /\bphysio(therapy)?\b/.test(lower) ||
    /(ಫಿಸಿಯೋ|ഫിസിയോ|फिजियो|பிசியோ)/i.test(lower)
  ) {
    return { matched: services.find((s) => s.service_name.toLowerCase().includes('physio')) };
  }

  // General Health Consultation
  if (
    /\bgeneral\b|\bprimary\b|\bphysician\b|\bdoctor\b/.test(lower) ||
    /(ಸಾಮಾನ್ಯ ಆರೋಗ್ಯ|ಜನರಲ್|ವೈದ್ಯ|ജനറൽ|പൊതു ആരോഗ്യ|जनरल|सामान्य स्वास्थ्य|डॉक्टर|பொது மருத்துவ|ஜெனரல்)/i.test(
      lower
    )
  ) {
    return { matched: services.find((s) => s.service_name.toLowerCase().includes('general')) };
  }

  // Ambiguous dental category
  if (
    /\bdental\b|\bdentist\b|\btooth\b|\bteeth\b/.test(lower) ||
    /(ಹಲ್ಲು|ಹಲ್ಲಿನ|ದಂತ|ಡೆಂಟಲ್|പല്ല്|ഡെന്റൽ|ദന്ത|दांत|दांतों|दंत|डेंटल|பல்|பற்கள்|டெண்டல்)/i.test(
      lower
    )
  ) {
    return { ambiguousCategory: 'dental' };
  }

  return {};
}

export function localizeText(
  lang: SupportedLanguage,
  key: string,
  vars: Record<string, string | number> = {}
): string {
  const fmt = (tpl: string) =>
    tpl.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));

  const dict: Record<SupportedLanguage, Record<string, string>> = {
    en: {
      pastDateError: 'Cannot book or check appointments in the past (yesterday).',
      invalidCalendarDate:
        'The date "{date}" is not a valid calendar date. Please provide a valid date in YYYY-MM-DD format.',
      pastSpecificDate: 'The date {date} is in the past. Please choose today or a future date.',
      pendingCancelled:
        'No problem—I have cancelled that pending {type} request. Nothing was changed. How else can I help?',
      servicesIntro: 'Here are the services we currently offer:\n\n{list}\n\nWhich service would you like to book?',
      askRefCancel:
        'I can help you cancel an appointment. Please share your booking reference (e.g. `SB-1001`) or your email/phone number.',
      askRefReschedule:
        'I can help reschedule your appointment. Please provide your booking reference (e.g. `SB-1001`) or your email/phone number.',
      askRefLookup:
        'Please share your booking reference (e.g. `SB-1001`) or the email/phone used when booking.',
      notFound:
        'I could not find any appointments matching those details. Please double-check your booking reference or contact info.',
      foundBookings: 'I found {count} appointment(s) for you:',
      alreadyCancelled: 'Booking **{ref}** is already cancelled.',
      confirmCancelPrompt:
        'I located booking **{ref}** ({service} on {date} at {time}). Please confirm if you would like me to cancel it.',
      confirmCancelSummary: 'Cancel {service} ({ref}) on {date} at {time}?',
      readyReschedule:
        'Ready to reschedule **{ref}** to **{date}** at **{time}** with {provider}. Please confirm below to apply this change.',
      rescheduleSummary: 'Reschedule {ref} to {date} at {time} with {provider}?',
      rescheduleSlots:
        'Here are the available slots to reschedule **{ref}** ({service}) on **{date}**. Select one to continue:',
      rescheduleAlternatives:
        'No open slots were found on {date}, so here are the next available alternatives for **{service}**:',
      ambiguousDental:
        'Sure! Which type of dental consultation would you like? We offer {options}.',
      askService: "I'd be happy to help book an appointment! Which service are you looking for?\n\n{list}",
      askDate:
        'Great, let\'s book a **{service}**. What date works best for you (for example, tomorrow or YYYY-MM-DD)?',
      timeUnavailable:
        'The time you requested isn\'t available for **{service}** on **{date}**. Here are the verified available slots—please select one:',
      availableSlots:
        'Here are the available **{service}** slots on **{date}**. Please choose a time slot:',
      alternativeSlots:
        'Sorry, no **{service}** slots match **{date}**. Here are the closest verified alternatives:',
      noSlotsAtAll:
        'There are currently no open slots for **{service}** around {date}. Would you like to check a different date or another service?',
      askContact:
        'You selected **{service}** on **{date}** at **{time}** with {provider}. To prepare your booking, please share your **{missing}**.',
      slotJustTaken: 'That slot was just taken! Please pick another verified slot below:',
      confirmBookingSummary:
        'Book {service} with {provider} on {date} at {time} for {name} ({email}, {phone})?',
      confirmBookingPrompt:
        'Please confirm your appointment details below:\n- **Service:** {service}\n- **Provider:** {provider}\n- **Date & Time:** {date} at {time}\n- **Patient:** {name} ({email}, {phone})\n\nReply **Confirm** or click **Confirm & Execute** to finalize.',
      bookingConfirmed:
        'Your appointment is confirmed! Your booking reference is **{ref}**. Please save this reference if you ever need to view, reschedule, or cancel your visit.',
      rescheduleConfirmed:
        'Your appointment **{ref}** has been rescheduled to **{date}** at **{time}** with {provider}.',
      cancelConfirmed:
        'Appointment **{ref}** has been cancelled and the slot is now released.',
      noPending: 'There is no pending action to confirm right now.',
      missingFullName: 'full name',
      missingEmail: 'email address',
      missingPhone: 'phone number',
      emergencyNotice:
        '⚠️ **Medical Emergency Notice:** SmartBook AI only schedules routine clinic appointments and cannot handle emergencies. If you or someone nearby is experiencing severe chest pain, breathing difficulty, heavy bleeding, unconsciousness, or an urgent emergency, please call **108** or **112** immediately or visit the nearest hospital emergency department.',
      noDiagnosisNotice:
        'I cannot provide medical diagnoses, prescribe medication, or give clinical advice. I can help you book a routine consultation with a clinic doctor—let me know which service or doctor you would like to schedule.',
      specialtyDoctorClarify:
        'Here are our **{specialty}** doctors and the service each provides:\n\n{doctors}\n\nWhich type of {specialtyLower} service or doctor would you like, or would you prefer the **Next Available Doctor**?',
      doctorSelectedAskDate:
        'Got it—I selected **{provider}** ({service}). What date would you like to check (for example, tomorrow or YYYY-MM-DD)?',
      nextAvailableSlots:
        'Here are the earliest verified available slots for **{specialty}** on **{date}**:',
      nextAvailableNone:
        'No open **{specialty}** slots were found on **{date}**. Here are the closest upcoming alternatives:',
    },
    kn: {
      pastDateError: 'ಹಿಂದಿನ ದಿನಾಂಕಕ್ಕೆ (ನಿನ್ನೆ) ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು ಸಾಧ್ಯವಿಲ್ಲ.',
      invalidCalendarDate: '"{date}" ಮಾನ್ಯವಾದ ದಿನಾಂಕವಲ್ಲ. ದಯವಿಟ್ಟು YYYY-MM-DD ರೂಪದಲ್ಲಿ ಸರಿಯಾದ ದಿನಾಂಕ ನೀಡಿ.',
      pastSpecificDate: '{date} ಹಿಂದಿನ ದಿನಾಂಕವಾಗಿದೆ. ದಯವಿಟ್ಟು ಇಂದಿನ ಅಥವಾ ಮುಂದಿನ ದಿನಾಂಕವನ್ನು ಆಯ್ಕೆಮಾಡಿ.',
      pendingCancelled: 'ಸರಿ, ಬಾಕಿ ಇದ್ದ ವಿನಂತಿಯನ್ನು ರದ್ದುಗೊಳಿಸಲಾಗಿದೆ. ಯಾವುದೇ ಬದಲಾವಣೆ ಮಾಡಲಾಗಿಲ್ಲ. ಬೇರೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಲಿ?',
      servicesIntro: 'ನಾವು ನೀಡುವ ಸೇವೆಗಳು ಇಲ್ಲಿವೆ:\n\n{list}\n\nನೀವು ಯಾವ ಸೇವೆಯನ್ನು ಬುಕ್ ಮಾಡಲು ಬಯಸುತ್ತೀರಿ?',
      askRefCancel: 'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ರದ್ದುಗೊಳಿಸಲು ದಯವಿಟ್ಟು ನಿಮ್ಮ ಬುಕಿಂಗ್ ರೆಫರೆನ್ಸ್ (ಉದಾ: `SB-1001`) ಅಥವಾ ಇಮೇಲ್/ಫೋನ್ ಸಂಖ್ಯೆ ನೀಡಿ.',
      askRefReschedule: 'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಸಮಯ ಬದಲಿಸಲು ದಯವಿಟ್ಟು ನಿಮ್ಮ ಬುಕಿಂಗ್ ರೆಫರೆನ್ಸ್ (ಉದಾ: `SB-1001`) ಅಥವಾ ಇಮೇಲ್/ಫೋನ್ ಸಂಖ್ಯೆ ನೀಡಿ.',
      askRefLookup: 'ದಯವಿಟ್ಟು ನಿಮ್ಮ ಬುಕಿಂಗ್ ರೆಫರೆನ್ಸ್ (`SB-1001`) ಅಥವಾ ಬುಕ್ ಮಾಡಿದ ಇಮೇಲ್/ಫೋನ್ ನೀಡಿ.',
      notFound: 'ಈ ವಿವರಗಳಿಗೆ ಹೊಂದುವ ಯಾವುದೇ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಕಂಡುಬಂದಿಲ್ಲ. ದಯವಿಟ್ಟು ಪರಿಶೀಲಿಸಿ.',
      foundBookings: 'ನಿಮ್ಮ {count} ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್(ಗಳು) ಕಂಡುಬಂದಿವೆ:',
      alreadyCancelled: 'ಬುಕಿಂಗ್ **{ref}** ಈಗಾಗಲೇ ರದ್ದುಗೊಂಡಿದೆ.',
      confirmCancelPrompt: 'ಬುಕಿಂಗ್ **{ref}** ({service}, {date} ರಂದು {time}) ಕಂಡುಬಂದಿದೆ. ದಯವಿಟ್ಟು ರದ್ದುಗೊಳಿಸಲು ದೃಢೀಕರಿಸಿ.',
      confirmCancelSummary: '{date} ರಂದು {time} ಕ್ಕೆ ಇರುವ {service} ({ref}) ರದ್ದುಗೊಳಿಸಬೇಕೇ?',
      readyReschedule: '**{ref}** ಅನ್ನು **{date}** ರಂದು **{time}** ಕ್ಕೆ ({provider}) ಬದಲಾಯಿಸಲು ಸಿದ್ಧವಾಗಿದೆ. ದಯವಿಟ್ಟು ದೃಢೀಕರಿಸಿ.',
      rescheduleSummary: '{ref} ಅನ್ನು {date} ರಂದು {time} ಕ್ಕೆ ({provider}) ಬದಲಾಯಿಸಬೇಕೇ?',
      rescheduleSlots: '**{ref}** ({service}) ಗಾಗಿ **{date}** ರಂದು ಲಭ್ಯವಿರುವ ಸಮಯಗಳು ಇಲ್ಲಿವೆ. ಒಂದನ್ನು ಆಯ್ಕೆಮಾಡಿ:',
      rescheduleAlternatives: '{date} ರಂದು ಸಮಯ ಲಭ್ಯವಿಲ್ಲ. **{service}** ಗಾಗಿ ಮುಂದಿನ ಲಭ್ಯವಿರುವ ಸಮಯಗಳು ಇಲ್ಲಿವೆ:',
      ambiguousDental: 'ಖಂಡಿತ! ನಿಮಗೆ ಯಾವ ರೀತಿಯ ದಂತ ಸೇವೆ ಬೇಕು? ನಾವು {options} ಸೇವೆಗಳನ್ನು ನೀಡುತ್ತೇವೆ.',
      askService: 'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು ಸಂತೋಷ! ನಿಮಗೆ ಯಾವ ಸೇವೆ ಬೇಕು?\n\n{list}',
      askDate: 'ಸರಿ, **{service}** ಬುಕ್ ಮಾಡೋಣ. ನಿಮಗೆ ಯಾವ ದಿನಾಂಕ ಸೂಕ್ತವಾಗಿದೆ (ಉದಾಹರಣೆಗೆ ನಾಳೆ ಅಥವಾ YYYY-MM-DD)?',
      timeUnavailable: 'ನೀವು ಕೇಳಿದ ಸಮಯ **{date}** ರಂದು **{service}** ಗಾಗಿ ಲಭ್ಯವಿಲ್ಲ. ಲಭ್ಯವಿರುವ ಸಮಯಗಳಿಂದ ಒಂದನ್ನು ಆಯ್ಕೆಮಾಡಿ:',
      availableSlots: '**{date}** ರಂದು **{service}** ಗಾಗಿ ಲಭ್ಯವಿರುವ ಸಮಯಗಳು ಇಲ್ಲಿವೆ. ದಯವಿಟ್ಟು ಆಯ್ಕೆಮಾಡಿ:',
      alternativeSlots: 'ಕ್ಷಮಿಸಿ, **{date}** ರಂದು **{service}** ಸ್ಲಾಟ್‌ಗಳು ಲಭ್ಯವಿಲ್ಲ. ಹತ್ತಿರದ ಇತರ ಸಮಯಗಳು ಇಲ್ಲಿವೆ:',
      noSlotsAtAll: '{date} ಸುತ್ತಮುತ್ತ **{service}** ಗಾಗಿ ಯಾವುದೇ ಖಾಲಿ ಸಮಯಗಳಿಲ್ಲ. ಬೇರೆ ದಿನಾಂಕವನ್ನು ನೋಡೋಣವೇ?',
      askContact: 'ನೀವು **{date}** ರಂದು **{time}** ಕ್ಕೆ **{service}** ({provider}) ಆಯ್ಕೆಮಾಡಿದ್ದೀರಿ. ಬುಕಿಂಗ್ ಪೂರ್ಣಗೊಳಿಸಲು ದಯವಿಟ್ಟು ನಿಮ್ಮ **{missing}** ನೀಡಿ.',
      slotJustTaken: 'ಆ ಸಮಯ ಈಗಷ್ಟೇ ಬುಕ್ ಆಗಿದೆ! ದಯವಿಟ್ಟು ಕೆಳಗಿನ ಮತ್ತೊಂದು ಸಮಯವನ್ನು ಆಯ್ಕೆಮಾಡಿ:',
      confirmBookingSummary: '{name} ({email}, {phone}) ಅವರಿಗಾಗಿ {date} ರಂದು {time} ಕ್ಕೆ {provider} ಜೊತೆ {service} ಬುಕ್ ಮಾಡಬೇಕೇ?',
      confirmBookingPrompt:
        'ದಯವಿಟ್ಟು ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ವಿವರಗಳನ್ನು ದೃಢೀಕರಿಸಿ:\n- **ಸೇವೆ:** {service}\n- **ವೈದ್ಯರು:** {provider}\n- **ದಿನಾಂಕ ಮತ್ತು ಸಮಯ:** {date}, {time}\n- **ರೋಗಿ:** {name} ({email}, {phone})\n\nಪೂರ್ಣಗೊಳಿಸಲು **Confirm** ಎಂದು ಉತ್ತರಿಸಿ ಅಥವಾ **Confirm & Execute** ಒತ್ತಿರಿ.',
      bookingConfirmed:
        'ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದೃಢೀಕರಿಸಲ್ಪಟ್ಟಿದೆ! ನಿಮ್ಮ ಬುಕಿಂಗ್ ರೆಫರೆನ್ಸ್ **{ref}**. ದಯವಿಟ್ಟು ಇದನ್ನು ಸುರಕ್ಷಿತವಾಗಿ ಇರಿಸಿಕೊಳ್ಳಿ.',
      rescheduleConfirmed:
        'ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ **{ref}** ಅನ್ನು **{date}** ರಂದು **{time}** ಕ್ಕೆ ({provider}) ಯಶಸ್ವಿಯಾಗಿ ಬದಲಾಯಿಸಲಾಗಿದೆ.',
      cancelConfirmed: 'ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ **{ref}** ರದ್ದುಗೊಳಿಸಲಾಗಿದೆ ಮತ್ತು ಆ ಸಮಯ ಮತ್ತೆ ಲಭ್ಯವಿದೆ.',
      noPending: 'ಪ್ರಸ್ತುತ ದೃಢೀಕರಿಸಲು ಯಾವುದೇ ಬಾಕಿ ಕ್ರಿಯೆ ಇಲ್ಲ.',
      missingFullName: 'ಪೂರ್ಣ ಹೆಸರು',
      missingEmail: 'ಇಮೇಲ್ ವಿಳಾಸ',
      missingPhone: 'ಫೋನ್ ಸಂಖ್ಯೆ',
      emergencyNotice:
        '⚠️ **ತುರ್ತು ವೈದ್ಯಕೀಯ ಸೂಚನೆ:** SmartBook AI ಕೇವಲ ಸಾಮಾನ್ಯ ಕ್ಲಿನಿಕ್ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್‌ಗಳನ್ನು ಮಾತ್ರ ನಿಗದಿಪಡಿಸುತ್ತದೆ. ತೀವ್ರ ಎದೆ ನೋವು, ಉಸಿರಾಟದ ತೊಂದರೆ, ಅತಿಯಾದ ರಕ್ತಸ್ರಾವ ಅಥವಾ ಯಾವುದೇ ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಿದ್ದರೆ ದಯವಿಟ್ಟು ತಕ್ಷಣ **108** ಅಥವಾ **112** ಕ್ಕೆ ಕರೆ ಮಾಡಿ ಅಥವಾ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಯ ತುರ್ತು ವಿಭಾಗಕ್ಕೆ ಭೇಟಿ ನೀಡಿ.',
      noDiagnosisNotice:
        'ನಾನು ವೈದ್ಯಕೀಯ ರೋಗನಿರ್ಣಯ ಅಥವಾ ಚಿಕಿತ್ಸಾ ಸಲಹೆ ನೀಡಲು ಸಾಧ್ಯವಿಲ್ಲ. ಆದರೆ ಕ್ಲಿನಿಕ್ ವೈದ್ಯರೊಂದಿಗೆ ಸಾಮಾನ್ಯ ಸಮಾಲೋಚನೆ ಬುಕ್ ಮಾಡಲು ನಾನು ಸಹಾಯ ಮಾಡಬಲ್ಲೆ.',
      specialtyDoctorClarify:
        'ನಮ್ಮ **{specialty}** ವಿಭಾಗದ ವೈದ್ಯರು ಮತ್ತು ಅವರು ನೀಡುವ ಸೇವೆಗಳು ಇಲ್ಲಿವೆ:\n\n{doctors}\n\nನಿಮಗೆ ಯಾವ ಸೇವೆ ಅಥವಾ ವೈದ್ಯರು ಬೇಕು, ಅಥವಾ **Next Available Doctor** ಆಯ್ಕೆ ಮಾಡಬೇಕೇ?',
      doctorSelectedAskDate:
        'ಸರಿ—**{provider}** ({service}) ಆಯ್ಕೆಮಾಡಲಾಗಿದೆ. ನಿಮಗೆ ಯಾವ ದಿನಾಂಕ ಸೂಕ್ತವಾಗಿದೆ (ಉದಾ: ನಾಳೆ ಅಥವಾ YYYY-MM-DD)?',
      nextAvailableSlots:
        '**{date}** ರಂದು **{specialty}** ವಿಭಾಗದಲ್ಲಿ ಲಭ್ಯವಿರುವ ಮೊದಲ ಸಮಯಗಳು ಇಲ್ಲಿವೆ:',
      nextAvailableNone:
        '**{date}** ರಂದು **{specialty}** ವಿಭಾಗದಲ್ಲಿ ಸಮಯ ಲಭ್ಯವಿಲ್ಲ. ಮುಂದಿನ ಲಭ್ಯವಿರುವ ಆಯ್ಕೆಗಳು ಇಲ್ಲಿವೆ:',
    },
    ml: {
      pastDateError: 'കഴിഞ്ഞ തീയതിയിൽ (ഇന്നലെ) അപ്പോയിന്റ്മെന്റ് ബുക്ക് ചെയ്യാൻ കഴിയില്ല.',
      invalidCalendarDate: '"{date}" സാധുവായ തീയതിയല്ല. YYYY-MM-DD ഫോർമാറ്റിൽ ശരിയായ തീയതി നൽകുക.',
      pastSpecificDate: '{date} കഴിഞ്ഞ തീയതിയാണ്. ദയവായി ഇന്നത്തെയോ ഭാവിയിലെയോ തീയതി തിരഞ്ഞെടുക്കുക.',
      pendingCancelled: 'ശരി, ആ അഭ്യർത്ഥന റദ്ദാക്കിയിട്ടുണ്ട്. മാറ്റങ്ങളൊന്നും വരുത്തിയിട്ടില്ല. ഇനി എങ്ങനെ സഹായിക്കാം?',
      servicesIntro: 'ഞങ്ങൾ നൽകുന്ന സേവനങ്ങൾ ഇവയാണ്:\n\n{list}\n\nഏത് സേവനമാണ് ബുക്ക് ചെയ്യേണ്ടത്?',
      askRefCancel: 'അപ്പോയിന്റ്മെന്റ് റദ്ദാക്കാൻ നിങ്ങളുടെ ബുക്കിംഗ് റഫറൻസ് (ഉദാ: `SB-1001`) അല്ലെങ്കിൽ ഇമെയിൽ/ഫോൺ നൽകുക.',
      askRefReschedule: 'സമയം മാറ്റാൻ നിങ്ങളുടെ ബുക്കിംഗ് റഫറൻസ് (ഉദാ: `SB-1001`) അല്ലെങ്കിൽ ഇമെയിൽ/ഫോൺ നൽകുക.',
      askRefLookup: 'നിങ്ങളുടെ ബുക്കിംഗ് റഫറൻസ് (`SB-1001`) അല്ലെങ്കിൽ ബുക്ക് ചെയ്ത ഇമെയിൽ/ഫോൺ നൽകുക.',
      notFound: 'ഈ വിവരങ്ങളുമായി പൊരുത്തപ്പെടുന്ന അപ്പോയിന്റ്മെന്റുകളൊന്നും കണ്ടെത്താനായില്ല.',
      foundBookings: 'നിങ്ങളുടെ {count} അപ്പോയിന്റ്മെന്റ്(കൾ) കണ്ടെത്തി:',
      alreadyCancelled: 'ബുക്കിംഗ് **{ref}** ഇതിനകം റദ്ദാക്കിയതാണ്.',
      confirmCancelPrompt: 'ബുക്കിംഗ് **{ref}** ({service}, {date} തീയതി {time}) കണ്ടെത്തി. റദ്ദാക്കണമെന്ന് സ്ഥിരീകരിക്കുക.',
      confirmCancelSummary: '{date} തീയതി {time}-നുള്ള {service} ({ref}) റദ്ദാക്കണോ?',
      readyReschedule: '**{ref}** എന്നത് **{date}** തീയതി **{time}**-ലേക്ക് ({provider}) മാറ്റാൻ തയ്യാറാണ്. ദയവായി സ്ഥിരീകരിക്കുക.',
      rescheduleSummary: '{ref} എന്നത് {date} തീയതി {time}-ലേക്ക് ({provider}) മാറ്റണോ?',
      rescheduleSlots: '**{ref}** ({service}) മാറ്റുന്നതിനായി **{date}** തീയതിയിൽ ലഭ്യമായ സമയങ്ങൾ ഇവയാണ്. ഒരെണ്ണം തിരഞ്ഞെടുക്കുക:',
      rescheduleAlternatives: '{date} തീയതിയിൽ ഒഴിവുകളില്ല. **{service}**-നുള്ള അടുത്ത ലഭ്യമായ സമയങ്ങൾ ഇവയാണ്:',
      ambiguousDental: 'തീർച്ചയായും! ഏത് തരത്തിലുള്ള ദന്ത പരിശോധനയാണ് വേണ്ടത്? ഞങ്ങൾ {options} നൽകുന്നുണ്ട്.',
      askService: 'അപ്പോയിന്റ്മെന്റ് ബുക്ക് ചെയ്യാൻ സന്തോഷമുണ്ട്! ഏത് സേവനമാണ് വേണ്ടത്?\n\n{list}',
      askDate: 'ശരി, നമുക്ക് **{service}** ബുക്ക് ചെയ്യാം. ഏത് തീയതിയാണ് അനുയോജ്യം (ഉദാ: നാളെ അല്ലെങ്കിൽ YYYY-MM-DD)?',
      timeUnavailable: 'നിങ്ങൾ ആവശ്യപ്പെട്ട സമയം **{date}** തീയതി **{service}**-ന് ലഭ്യമല്ല. താഴെയുള്ള ലഭ്യമായ സമയങ്ങളിൽ ഒന്ന് തിരഞ്ഞെടുക്കുക:',
      availableSlots: '**{date}** തീയതി **{service}**-നായി ലഭ്യമായ സമയങ്ങൾ ഇവയാണ്. ഒരെണ്ണം തിരഞ്ഞെടുക്കുക:',
      alternativeSlots: 'ക്ഷമിക്കണം, **{date}** തീയതിയിൽ **{service}** സ്ലോട്ടുകളൊന്നും ലഭ്യമല്ല. അടുത്തുള്ള മറ്റ് സമയങ്ങൾ ഇവയാണ്:',
      noSlotsAtAll: '{date}-ന് ചുറ്റുമുള്ള ദിവസങ്ങളിൽ **{service}** സ്ലോട്ടുകളൊന്നും ലഭ്യമല്ല. മറ്റൊരു തീയതി പരിശോധിക്കണോ?',
      askContact: 'നിങ്ങൾ **{date}** തീയതി **{time}**-ന് **{service}** ({provider}) തിരഞ്ഞെടുത്തു. ബുക്കിംഗ് തയ്യാറാക്കാൻ നിങ്ങളുടെ **{missing}** നൽകുക.',
      slotJustTaken: 'ആ സമയം ഇപ്പോൾ ബുക്ക് ചെയ്യപ്പെട്ടു! ദയവായി താഴെയുള്ള മറ്റൊരു സമയം തിരഞ്ഞെടുക്കുക:',
      confirmBookingSummary: '{name} ({email}, {phone})-നായി {date} തീയതി {time}-ന് {provider}-നൊപ്പം {service} ബുക്ക് ചെയ്യണോ?',
      confirmBookingPrompt:
        'ദയവായി നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് വിവരങ്ങൾ സ്ഥിരീകരിക്കുക:\n- **സേവനം:** {service}\n- **ഡോക്ടർ:** {provider}\n- **തീയതിയും സമയവും:** {date}, {time}\n- **രോഗി:** {name} ({email}, {phone})\n\nപൂർത്തിയാക്കാൻ **Confirm** എന്ന് മറുപടി നൽകുക അല്ലെങ്കിൽ **Confirm & Execute** ക്ലിക്ക് ചെയ്യുക.',
      bookingConfirmed:
        'നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് സ്ഥിരീകരിച്ചു! ബുക്കിംഗ് റഫറൻസ് **{ref}** ആണ്. ഭാവിയിൽ പരിശോധിക്കാനോ മാറ്റാനോ ഇത് സൂക്ഷിക്കുക.',
      rescheduleConfirmed:
        'നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് **{ref}** എന്നത് **{date}** തീയതി **{time}**-ലേക്ക് ({provider}) വിജയകരമായി മാറ്റിയിരിക്കുന്നു.',
      cancelConfirmed: 'അപ്പോയിന്റ്മെന്റ് **{ref}** റദ്ദാക്കിയിരിക്കുന്നു, ആ സമയം വീണ്ടും ലഭ്യമാണ്.',
      noPending: 'ഇപ്പോൾ സ്ഥിരീകരിക്കാൻ നടപടികളൊന്നും ബാക്കിയില്ല.',
      missingFullName: 'പൂർണ്ണ പേര്',
      missingEmail: 'ഇമെയിൽ വിലാസം',
      missingPhone: 'ഫോൺ നമ്പർ',
      emergencyNotice:
        '⚠️ **അടിയന്തര വൈദ്യസഹായ അറിയിപ്പ്:** SmartBook AI സാധാരണ ക്ലിനിക്ക് അപ്പോയിന്റ്മെന്റുകൾ മാത്രമാണ് ബുക്ക് ചെയ്യുന്നത്. കടുത്ത നെഞ്ചുവേദന, ശ്വാസതടസ്സം, അമിത രക്തസ്രാവം അല്ലെങ്കിൽ അടിയന്തര സാഹചര്യം ഉണ്ടെങ്കിൽ ദയവായി ഉടൻ **108** അല്ലെങ്കിൽ **112**-ൽ വിളിക്കുക അല്ലെങ്കിൽ അടുത്തുള്ള എമർജൻസി വിഭാഗത്തിൽ എത്തുക.',
      noDiagnosisNotice:
        'എനിക്ക് രോഗനിർണയമോ വൈദ്യോപദേശമോ നൽകാൻ കഴിയില്ല. എന്നാൽ ക്ലിനിക്ക് ഡോക്ടറുമായി അപ്പോയിന്റ്മെന്റ് ബുക്ക് ചെയ്യാൻ സഹായിക്കാനാകും.',
      specialtyDoctorClarify:
        'ഞങ്ങളുടെ **{specialty}** വിഭാഗത്തിലെ ഡോക്ടർമാരും അവർ നൽകുന്ന സേവനങ്ങളും ഇവയാണ്:\n\n{doctors}\n\nഏത് സേവനം അല്ലെങ്കിൽ ഡോക്ടറാണ് വേണ്ടത്, അതോ **Next Available Doctor** തിരഞ്ഞെടുക്കണോ?',
      doctorSelectedAskDate:
        'ശരി—**{provider}** ({service}) തിരഞ്ഞെടുത്തു. ഏത് തീയതിയാണ് പരിശോധിക്കേണ്ടത് (ഉദാ: നാളെ അല്ലെങ്കിൽ YYYY-MM-DD)?',
      nextAvailableSlots:
        '**{date}** തീയതിയിൽ **{specialty}** വിഭാഗത്തിൽ ലഭ്യമായ ഏറ്റവും അടുത്ത സമയങ്ങൾ ഇവയാണ്:',
      nextAvailableNone:
        '**{date}** തീയതിയിൽ **{specialty}** വിഭാഗത്തിൽ ഒഴിവുകളില്ല. അടുത്ത ലഭ്യമായ സമയങ്ങൾ ഇവയാണ്:',
    },
    hi: {
      pastDateError: 'बीते हुए कल के लिए अपॉइंटमेंट बुक या चेक नहीं किया जा सकता।',
      invalidCalendarDate: '"{date}" एक मान्य तारीख नहीं है। कृपया YYYY-MM-DD प्रारूप में सही तारीख दें।',
      pastSpecificDate: 'तारीख {date} बीत चुकी है। कृपया आज या आने वाली कोई तारीख चुनें।',
      pendingCancelled: 'ठीक है, मैंने उस लंबित अनुरोध को रद्द कर दिया है। कोई बदलाव नहीं किया गया। मैं आपकी और क्या मदद कर सकता हूँ?',
      servicesIntro: 'हमारी उपलब्ध सेवाएँ यहाँ हैं:\n\n{list}\n\nआप कौन-सी सेवा बुक करना चाहेंगे?',
      askRefCancel: 'अपॉइंटमेंट रद्द करने के लिए कृपया अपना बुकिंग रेफरेंस (जैसे `SB-1001`) या ईमेल/फ़ोन नंबर साझा करें।',
      askRefReschedule: 'अपॉइंटमेंट का समय बदलने के लिए कृपया अपना बुकिंग रेफरेंस (जैसे `SB-1001`) या ईमेल/फ़ोन नंबर दें।',
      askRefLookup: 'कृपया अपना बुकिंग रेफरेंस (`SB-1001`) या बुकिंग के समय दिया गया ईमेल/फ़ोन दर्ज करें।',
      notFound: 'इस जानकारी से मेल खाने वाला कोई अपॉइंटमेंट नहीं मिला। कृपया रेफरेंस या संपर्क विवरण जांचें।',
      foundBookings: 'मुझे आपके {count} अपॉइंटमेंट मिले:',
      alreadyCancelled: 'बुकिंग **{ref}** पहले से ही रद्द है।',
      confirmCancelPrompt: 'बुकिंग **{ref}** ({service}, {date} को {time}) मिल गई है। कृपया पुष्टि करें कि क्या आप इसे रद्द करना चाहते हैं।',
      confirmCancelSummary: '{date} को {time} बजे की {service} ({ref}) रद्द करें?',
      readyReschedule: '**{ref}** को **{date}** को **{time}** बजे ({provider}) पर रीशेड्यूल करने के लिए तैयार हैं। कृपया नीचे पुष्टि करें।',
      rescheduleSummary: '{ref} को {date} को {time} बजे ({provider}) पर रीशेड्यूल करें?',
      rescheduleSlots: '**{ref}** ({service}) को रीशेड्यूल करने के लिए **{date}** के उपलब्ध स्लॉट यहाँ हैं। कृपया एक चुनें:',
      rescheduleAlternatives: '{date} को कोई खाली स्लॉट नहीं मिला, इसलिए **{service}** के लिए अगले उपलब्ध विकल्प यहाँ हैं:',
      ambiguousDental: 'ज़रूर! आप किस प्रकार का डेंटल परामर्श लेना चाहेंगे? हमारे पास {options} उपलब्ध हैं।',
      askService: 'मुझे अपॉइंटमेंट बुक करने में खुशी होगी! आप कौन-सी सेवा चाहते हैं?\n\n{list}',
      askDate: 'बढ़िया, आइए **{service}** बुक करें। आपके लिए कौन-सी तारीख सही रहेगी (जैसे कल या YYYY-MM-DD)?',
      timeUnavailable: 'आपका माँगा गया समय **{date}** को **{service}** के लिए उपलब्ध नहीं है। कृपया नीचे दिए गए उपलब्ध स्लॉट्स में से चुनें:',
      availableSlots: '**{date}** को **{service}** के उपलब्ध स्लॉट यहाँ हैं। कृपया एक समय चुनें:',
      alternativeSlots: 'माफ़ कीजिए, **{date}** को **{service}** का कोई स्लॉट नहीं मिला। सबसे नज़दीकी विकल्प यहाँ हैं:',
      noSlotsAtAll: '{date} के आसपास **{service}** के लिए कोई स्लॉट उपलब्ध नहीं है। क्या आप कोई दूसरी तारीख देखना चाहेंगे?',
      askContact: 'आपने **{date}** को **{time}** बजे **{service}** ({provider}) चुना है। बुकिंग तैयार करने के लिए कृपया अपना **{missing}** बताएं।',
      slotJustTaken: 'वह स्लॉट अभी-अभी बुक हो गया! कृपया नीचे से कोई दूसरा उपलब्ध स्लॉट चुनें:',
      confirmBookingSummary: '{name} ({email}, {phone}) के लिए {date} को {time} बजे {provider} के साथ {service} बुक करें?',
      confirmBookingPrompt:
        'कृपया अपने अपॉइंटमेंट का विवरण कन्फर्म करें:\n- **सेवा:** {service}\n- **डॉक्टर:** {provider}\n- **तारीख और समय:** {date}, {time}\n- **मरीज़:** {name} ({email}, {phone})\n\nपूरा करने के लिए **Confirm** लिखें या **Confirm & Execute** बटन दबाएँ।',
      bookingConfirmed:
        'आपका अपॉइंटमेंट कन्फर्म हो गया है! आपका बुकिंग रेफरेंस **{ref}** है। कृपया भविष्य के लिए इसे सहेज लें।',
      rescheduleConfirmed:
        'आपका अपॉइंटमेंट **{ref}** सफलतापूर्वक **{date}** को **{time}** बजे ({provider}) पर रीशेड्यूल हो गया है।',
      cancelConfirmed: 'अपॉइंटमेंट **{ref}** रद्द कर दिया गया है और यह स्लॉट फिर से उपलब्ध है।',
      noPending: 'अभी पुष्टि करने के लिए कोई लंबित अनुरोध नहीं है।',
      missingFullName: 'पूरा नाम',
      missingEmail: 'ईमेल पता',
      missingPhone: 'फ़ोन नंबर',
      emergencyNotice:
        '⚠️ **आपातकालीन सूचना:** SmartBook AI केवल नियमित क्लिनिक अपॉइंटमेंट बुक करता है और आपातकालीन देखभाल का विकल्प नहीं है। यदि आपको गंभीर सीने में दर्द, सांस लेने में कठिनाई, अत्यधिक रक्तस्राव या कोई आपात स्थिति है, तो कृपया तुरंत **108** या **112** पर कॉल करें या नजदीकी अस्पताल के इमरजेंसी विभाग में जाएँ।',
      noDiagnosisNotice:
        'मैं चिकित्सीय निदान (diagnosis) या दवा की सलाह नहीं दे सकता। मैं क्लिनिक के डॉक्टर के साथ नियमित अपॉइंटमेंट बुक करने में आपकी मदद कर सकता हूँ।',
      specialtyDoctorClarify:
        'हमारे **{specialty}** विशेषज्ञ डॉक्टर और उनकी सेवाएँ यहाँ हैं:\n\n{doctors}\n\nआप कौन-सी सेवा या डॉक्टर चुनना चाहेंगे, या क्या आप **Next Available Doctor** देखना चाहते हैं?',
      doctorSelectedAskDate:
        'ठीक है—मैंने **{provider}** ({service}) को चुना है। आप किस तारीख के स्लॉट देखना चाहेंगे (जैसे कल या YYYY-MM-DD)?',
      nextAvailableSlots:
        '**{date}** को **{specialty}** के लिए सबसे पहले उपलब्ध स्लॉट यहाँ हैं:',
      nextAvailableNone:
        '**{date}** को **{specialty}** के लिए कोई स्लॉट खाली नहीं है। सबसे नज़दीकी उपलब्ध विकल्प यहाँ हैं:',
    },
    ta: {
      pastDateError: 'கடந்த தேதிக்கு (நேற்று) முன்பதிவு செய்யவோ சரிபார்க்கவோ முடியாது.',
      invalidCalendarDate: '"{date}" செல்லுபடியாகும் தேதி அல்ல. YYYY-MM-DD வடிவத்தில் சரியான தேதியை வழங்கவும்.',
      pastSpecificDate: '{date} கடந்த தேதியாகும். தயவுசெய்து இன்றைய அல்லது எதிர்கால தேதியைத் தேர்ந்தெடுக்கவும்.',
      pendingCancelled: 'சரி, நிலுவையில் இருந்த கோரிக்கையை ரத்து செய்துவிட்டேன். எந்த மாற்றமும் செய்யப்படவில்லை. வேறு என்ன உதவ வேண்டும்?',
      servicesIntro: 'தற்போது உள்ள சேவைகள்:\n\n{list}\n\nஎந்த சேவையை முன்பதிவு செய்ய விரும்புகிறீர்கள்?',
      askRefCancel: 'முன்பதிவை ரத்து செய்ய உங்கள் முன்பதிவு எண் (எ.கா: `SB-1001`) அல்லது மின்னஞ்சல்/தொலைபேசி எண்ணை வழங்கவும்.',
      askRefReschedule: 'நேரத்தை மாற்ற உங்கள் முன்பதிவு எண் (எ.கா: `SB-1001`) அல்லது மின்னஞ்சல்/தொலைபேசி எண்ணை வழங்கவும்.',
      askRefLookup: 'உங்கள் முன்பதிவு எண் (`SB-1001`) அல்லது முன்பதிவு செய்த மின்னஞ்சல்/தொலைபேசியை உள்ளிடவும்.',
      notFound: 'இந்த விவரங்களுக்குப் பொருந்தும் முன்பதிவு எதுவும் கிடைக்கவில்லை. தயவுசெய்து சரிபார்க்கவும்.',
      foundBookings: 'உங்கள் {count} முன்பதிவு(கள்) கிடைத்தன:',
      alreadyCancelled: 'முன்பதிவு **{ref}** ஏற்கனவே ரத்து செய்யப்பட்டுள்ளது.',
      confirmCancelPrompt: 'முன்பதிவு **{ref}** ({service}, {date} அன்று {time}) கிடைத்தது. ரத்து செய்ய உறுதிப்படுத்தவும்.',
      confirmCancelSummary: '{date} அன்று {time} மணிக்கு உள்ள {service} ({ref}) முன்பதிவை ரத்து செய்யவா?',
      readyReschedule: '**{ref}** முன்பதிவை **{date}** அன்று **{time}** மணிக்கு ({provider}) மாற்றத் தயாராக உள்ளது. உறுதிப்படுத்தவும்.',
      rescheduleSummary: '{ref} முன்பதிவை {date} அன்று {time} மணிக்கு ({provider}) மாற்றவா?',
      rescheduleSlots: '**{ref}** ({service}) மாற்ற **{date}** அன்று உள்ள நேரங்கள் இங்கே. ஒன்றைத் தேர்ந்தெடுக்கவும்:',
      rescheduleAlternatives: '{date} அன்று நேரங்கள் இல்லை. **{service}**-க்கான அடுத்த கிடைக்கும் நேரங்கள் இங்கே:',
      ambiguousDental: 'நிச்சயமாக! எந்த வகையான பல் மருத்துவ ஆலோசனை வேண்டும்? எங்களிடம் {options} உள்ளன.',
      askService: 'நேரம் முன்பதிவு செய்ய உதவுகிறேன்! எந்த சேவை வேண்டும்?\n\n{list}',
      askDate: 'சரி, **{service}** முன்பதிவு செய்வோம். எந்த தேதி உங்களுக்கு வசதியாக இருக்கும் (எ.கா: நாளை அல்லது YYYY-MM-DD)?',
      timeUnavailable: 'நீங்கள் கேட்ட நேரம் **{date}** அன்று **{service}**-க்கு இல்லை. கீழே உள்ள கிடைக்கும் நேரங்களில் ஒன்றைத் தேர்ந்தெடுக்கவும்:',
      availableSlots: '**{date}** அன்று **{service}**-க்காக கிடைக்கும் நேரங்கள் இங்கே. ஒன்றைத் தேர்ந்தெடுக்கவும்:',
      alternativeSlots: 'மன்னிக்கவும், **{date}** அன்று **{service}** நேரங்கள் இல்லை. அருகிலுள்ள மாற்று நேரங்கள் இங்கே:',
      noSlotsAtAll: '{date} சுற்றியுள்ள நாட்களில் **{service}** நேரங்கள் இல்லை. வேறு தேதியைப் பார்க்கலாமா?',
      askContact: '**{date}** அன்று **{time}** மணிக்கு **{service}** ({provider}) தேர்ந்தெடுத்துள்ளீர்கள். முன்பதிவைத் தயாரிக்க உங்கள் **{missing}** தகவலைப் பகிரவும்.',
      slotJustTaken: 'அந்த நேரம் இப்போதுதான் முன்பதிவு செய்யப்பட்டது! கீழே உள்ள வேறு நேரத்தைத் தேர்ந்தெடுக்கவும்:',
      confirmBookingSummary: '{name} ({email}, {phone}) என்பவருக்கு {date} அன்று {time} மணிக்கு {provider} உடன் {service} முன்பதிவு செய்யவா?',
      confirmBookingPrompt:
        'உங்கள் முன்பதிவு விவரங்களை உறுதிப்படுத்தவும்:\n- **சேவை:** {service}\n- **மருத்துவர்:** {provider}\n- **தேதி மற்றும் நேரம்:** {date}, {time}\n- **நோயாளி:** {name} ({email}, {phone})\n\nமுடிக்க **Confirm** எனப் பதிலளிக்கவும் அல்லது **Confirm & Execute** பொத்தானை அழுத்தவும்.',
      bookingConfirmed:
        'உங்கள் முன்பதிவு உறுதி செய்யப்பட்டது! உங்கள் முன்பதிவு எண் **{ref}**. எதிர்காலத் தேவைக்காக இதைச் சேமித்து வைக்கவும்.',
      rescheduleConfirmed:
        'உங்கள் முன்பதிவு **{ref}** வெற்றிகரமாக **{date}** அன்று **{time}** மணிக்கு ({provider}) மாற்றப்பட்டது.',
      cancelConfirmed: 'முன்பதிவு **{ref}** ரத்து செய்யப்பட்டு, அந்த நேரம் மீண்டும் விடுவிக்கப்பட்டுள்ளது.',
      noPending: 'தற்போது உறுதிப்படுத்த நிலுவையில் உள்ள செயல் எதுவுமில்லை.',
      missingFullName: 'முழுப் பெயர்',
      missingEmail: 'மின்னஞ்சல் முகவரி',
      missingPhone: 'தொலைபேசி எண்',
      emergencyNotice:
        '⚠️ **அவசர மருத்துவ அறிவிப்பு:** SmartBook AI வழக்கமான கிளினிக் நேர ஒதுக்கீடுகளுக்கு மட்டுமே உதவுகிறது; அவசர சிகிச்சைக்கு அல்ல. கடுமையான நெஞ்சு வலி, மூச்சுத் திணறல், அதிக இரத்தப்போக்கு அல்லது அவசர நிலை இருந்தால் உடனே **108** அல்லது **112** எண்ணை அழைக்கவும் அல்லது அருகிலுள்ள அவசர சிகிச்சைப் பிரிவிற்குச் செல்லவும்.',
      noDiagnosisNotice:
        'என்னால் மருத்துவ நோய் கண்டறிதல் அல்லது மருந்து ஆலோசனை வழங்க முடியாது. கிளினிக் மருத்துவருடன் ஆலோசனை நேரம் முன்பதிவு செய்ய உதவ முடியும்.',
      specialtyDoctorClarify:
        'எங்கள் **{specialty}** மருத்துவர்கள் மற்றும் அவர்கள் வழங்கும் சேவைகள் இங்கே:\n\n{doctors}\n\nஎந்த சேவை அல்லது மருத்துவர் வேண்டும், அல்லது **Next Available Doctor** வேண்டுமா?',
      doctorSelectedAskDate:
        'சரி—**{provider}** ({service}) தேர்ந்தெடுக்கப்பட்டது. எந்தத் தேதிக்கு நேரம் பார்க்க வேண்டும் (எ.கா: நாளை அல்லது YYYY-MM-DD)?',
      nextAvailableSlots:
        '**{date}** அன்று **{specialty}** பிரிவில் முதலில் கிடைக்கும் நேரங்கள் இங்கே:',
      nextAvailableNone:
        '**{date}** அன்று **{specialty}** பிரிவில் நேரங்கள் இல்லை. அடுத்த கிடைக்கும் மாற்று நேரங்கள் இங்கே:',
    },
  };

  const table = dict[lang] || dict.en;
  return fmt(table[key] || dict.en[key] || key);
}

export function buildSlotSelectedPrompt(
  lang: SupportedLanguage,
  slot: AvailableSlotOption,
  missingFields: string[]
): string {
  const sep = lang === 'en' ? ', ' : ', ';
  return localizeText(lang, 'askContact', {
    service: slot.service_name,
    date: slot.slot_date,
    time: format12(slot.start_time),
    provider: slot.provider_name,
    missing: missingFields.join(sep),
  });
}

export function formatBookingSummaryForConfirm(
  lang: SupportedLanguage,
  booking: BookingWithDetails
): string {
  return localizeText(lang, 'confirmCancelSummary', {
    service: booking.service.service_name,
    ref: booking.booking_reference,
    date: booking.appointment_date,
    time: format12(booking.start_time),
  });
}

export function isEmergencyMessage(text: string): boolean {
  return /\b(emergency|chest pain|heart attack|stroke|can't breathe|cannot breathe|difficulty breathing|shortness of breath|severe bleeding|heavy bleeding|unconscious|seizure|suicide|poisoning|ambulance)\b|ತುರ್ತು|ಎದೆ ನೋವು|ಉಸಿರಾಟದ ತೊಂದರೆ|അടിയന്തര|നെഞ്ചുവേദന|ശ്വാസതടസ്സം|आपातकाल|सीने में दर्द|सांस लेने में|अत्यधिक रक्तस्राव|அவசர|நெஞ்சு வலி|மூச்சுத் திணறல்/i.test(
    text
  );
}

export function isMedicalDiagnosisQuestion(text: string): boolean {
  return /\b(diagnose|diagnosis|what disease|what medicine|prescribe|prescription|what tablet|should i take|do i have cancer|do i have infection|medical advice)\b/i.test(
    text
  );
}

export function matchProviderFromText(
  rawText: string,
  providers: Provider[],
  services: Service[]
): { provider?: Provider; service?: Service } {
  const lower = rawText.toLowerCase();
  for (const p of providers) {
    const cleanFull = p.provider_name.toLowerCase();
    const withoutTitle = cleanFull.replace(/^dr\.?\s+/i, '').trim();
    const firstName = withoutTitle.split(/\s+/)[0];
    if (
      lower.includes(cleanFull) ||
      (withoutTitle.length >= 4 && lower.includes(withoutTitle)) ||
      (firstName.length >= 4 && new RegExp(`\\b(?:dr\\.?|doctor)\\s+${firstName}\\b`, 'i').test(lower))
    ) {
      const service = services.find((s) => s.id === p.service_id);
      return { provider: p, service };
    }
  }
  return {};
}

export function getServiceSpecialty(service: Service): string {
  if (service.category) return service.category;
  const lower = service.service_name.toLowerCase();
  if (/dental|teeth|tooth|root\s*canal/.test(lower)) return 'Dental';
  if (/physio|rehab/.test(lower)) return 'Rehabilitation';
  if (/general|primary|health/.test(lower)) return 'Primary Care';
  return 'General Clinic';
}

export function detectSpeciality(rawText: string): string | null {
  const lower = rawText.toLowerCase();
  if (
    /\bdental\b|\bdentist\b|\btooth\b|\bteeth\b/.test(lower) ||
    /(ಹಲ್ಲು|ಹಲ್ಲಿನ|ದಂತ|ಡೆಂಟಲ್|പല്ല്|ഡെന്റൽ|ദന്ത|दांत|दांतों|दंत|डेंटल|பல்|பற்கள்|டெண்டல்)/i.test(
      lower
    )
  ) {
    return 'Dental';
  }
  if (
    /\brehab(ilitation)?\b|\bphysiotherapist\b/.test(lower)
  ) {
    return 'Rehabilitation';
  }
  if (/\bprimary\s*care\b|\bgeneral\s*(medicine|doctor|physician)\b/.test(lower)) {
    return 'Primary Care';
  }
  return null;
}

export function isNextAvailableRequest(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  return (
    /\b(next\s+available|earliest|first\s+available|any\s+doctor|anyone\s+available|whoever\s+is\s+available)\b/i.test(
      lower
    ) ||
    /(ಮುಂದಿನ ಲಭ್ಯ|ಯಾರಾದರೂ|അടുത്ത ലഭ്യമായ|ഏതെങ്കിലും ഡോക്ടർ|अगला उपलब्ध|कोई भी डॉक्टर|அடுத்த கிடைக்கும்|யாராவது)/i.test(
      lower
    )
  );
}
