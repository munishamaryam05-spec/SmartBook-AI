import dotenv from 'dotenv';
import type { SystemCapabilities } from '../shared/types';

dotenv.config();

export interface AppConfig {
  port: number;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  adminEmails: string[];
  demoAdminEmail: string;
  demoAdminPassword: string;
  superAdminEmails: string[];
  demoSuperAdminEmail: string;
  demoSuperAdminPassword: string;
  adminSessionSecret: string;
  aiProviderSetting: 'auto' | 'gemini' | 'openai' | 'demo';
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  otpSecret: string;
  paymentWebhookSecret: string;
  razorpayKeyId: string;
  razorpayKeySecret: string;
  googleCalendarId: string;
  googleCalendarAccessToken: string;
  fhirBaseUrl: string;
  defaultHoldTtlSeconds: number;
  corsOrigins: string[];
  publicApiUrl: string;
}

export function loadConfig(): AppConfig {
  const forceDemoMode = (process.env.DEMO_MODE || '').toLowerCase() === 'true';
  const providerRaw = (process.env.AI_PROVIDER || 'auto').toLowerCase();
  const aiProviderSetting =
    providerRaw === 'gemini' || providerRaw === 'openai' || providerRaw === 'demo'
      ? providerRaw
      : 'auto';

  return {
    port: Number(process.env.PORT || 3001),
    supabaseUrl: forceDemoMode ? '' : (process.env.SUPABASE_URL || '').trim(),
    supabaseAnonKey: forceDemoMode ? '' : (process.env.SUPABASE_ANON_KEY || '').trim(),
    supabaseServiceRoleKey: forceDemoMode ? '' : (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    adminEmails: (process.env.ADMIN_EMAILS || 'admin@smartbook.ai')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    demoAdminEmail: (process.env.DEMO_ADMIN_EMAIL || 'admin@smartbook.ai').trim().toLowerCase(),
    demoAdminPassword: process.env.DEMO_ADMIN_PASSWORD || 'smartbook-admin',
    superAdminEmails: (process.env.SUPER_ADMIN_EMAILS || 'superadmin@smartbook.ai')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    demoSuperAdminEmail: (
      process.env.DEMO_SUPER_ADMIN_EMAIL || 'superadmin@smartbook.ai'
    )
      .trim()
      .toLowerCase(),
    demoSuperAdminPassword: process.env.DEMO_SUPER_ADMIN_PASSWORD || 'smartbook-superadmin',
    adminSessionSecret:
      process.env.ADMIN_SESSION_SECRET || 'smartbook-hackathon-dev-secret-do-not-use-in-prod',
    aiProviderSetting,
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim(),
    openaiModel: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
    otpSecret: (process.env.OTP_SECRET || 'smartbook-dev-otp-hmac-secret').trim(),
    paymentWebhookSecret: (
      process.env.PAYMENT_WEBHOOK_SECRET || 'smartbook-dev-webhook-hmac-secret'
    ).trim(),
    razorpayKeyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    razorpayKeySecret: (
      process.env.RAZORPAY_KEY_SECRET || 'smartbook-dev-razorpay-sandbox-secret'
    ).trim(),
    googleCalendarId: (process.env.GOOGLE_CALENDAR_ID || '').trim(),
    googleCalendarAccessToken: (process.env.GOOGLE_CALENDAR_ACCESS_TOKEN || '').trim(),
    fhirBaseUrl: (process.env.FHIR_BASE_URL || '').trim(),
    defaultHoldTtlSeconds: Math.max(60, Number(process.env.SLOT_HOLD_TTL_SECONDS || 300)),
    corsOrigins: (process.env.CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    publicApiUrl: (process.env.PUBLIC_API_URL || '').trim().replace(/\/$/, ''),
  };
}

export function getCapabilities(config: AppConfig): SystemCapabilities {
  const hasSupabase = Boolean(config.supabaseUrl && config.supabaseServiceRoleKey);
  const hasSupabaseAuth = Boolean(config.supabaseUrl && config.supabaseAnonKey);

  let aiMode: 'live' | 'demo' = 'demo';
  let aiProvider = 'Deterministic Demo AI';

  if (config.aiProviderSetting === 'gemini' && config.geminiApiKey) {
    aiMode = 'live';
    aiProvider = `Gemini (${config.geminiModel})`;
  } else if (config.aiProviderSetting === 'openai' && config.openaiApiKey) {
    aiMode = 'live';
    aiProvider = `OpenAI (${config.openaiModel})`;
  } else if (config.aiProviderSetting === 'auto') {
    if (config.geminiApiKey) {
      aiMode = 'live';
      aiProvider = `Gemini (${config.geminiModel})`;
    } else if (config.openaiApiKey) {
      aiMode = 'live';
      aiProvider = `OpenAI (${config.openaiModel})`;
    }
  }

  return {
    aiMode,
    aiProvider,
    storageMode: hasSupabase ? 'supabase' : 'demo',
    authMode: hasSupabase && hasSupabaseAuth ? 'supabase' : 'demo',
    adapters: [
      {
        id: 'local-clinic',
        name: 'SmartBook Clinic Repository',
        mode: hasSupabase ? 'live' : 'local',
        description: hasSupabase
          ? 'PostgreSQL / Supabase atomic clinic schedule'
          : 'Local clinic appointment & slot schedule',
      },
      {
        id: 'google-calendar',
        name: 'Google Calendar Adapter',
        mode:
          config.googleCalendarId && config.googleCalendarAccessToken ? 'live' : 'sandbox',
        description:
          config.googleCalendarId && config.googleCalendarAccessToken
            ? 'Live Google Calendar API integration'
            : 'Simulated Google Calendar free/busy & event sync',
      },
      {
        id: 'fhir-rest',
        name: 'FHIR R4 / External Clinic REST Adapter',
        mode: config.fhirBaseUrl ? 'live' : 'sandbox',
        description: config.fhirBaseUrl
          ? 'Connected external FHIR R4 Appointment endpoint'
          : 'Simulated FHIR R4 Patient/Slot/Appointment REST clinic server',
      },
    ],
    paymentSandboxEnabled: true,
    otpTestModeEnabled: true,
  };
}
