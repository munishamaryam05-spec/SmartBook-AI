import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CLINIC_ID, type PatientAccount, type WorkspaceRole } from '../../shared/types';
import type { SupportedLanguage } from '../../shared/languages';
import { getCapabilities, type AppConfig } from '../config';
import { isValidEmail, isValidPhone } from '../lib/time';
import { DomainError } from '../repositories/types';
import type { WorkspaceService } from '../services/workspaceService';

interface DemoTokenPayload {
  email: string;
  role?: WorkspaceRole;
  clinic_id?: string;
  patient_id?: string;
  exp: number;
}

function signDemoToken(
  email: string,
  secret: string,
  extra?: { role?: WorkspaceRole; clinic_id?: string; patient_id?: string }
): string {
  const payload: DemoTokenPayload = {
    email,
    role: extra?.role || 'clinic_admin',
    clinic_id: extra?.clinic_id,
    patient_id: extra?.patient_id,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyDemoToken(token: string, secret: string): DemoTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as DemoTokenPayload;
    if (!payload.email || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function authenticateAdminLogin(
  config: AppConfig,
  email: string,
  password: string
): Promise<{
  token: string;
  refresh_token?: string;
  expires_at?: number;
  email: string;
  authMode: 'supabase' | 'demo';
}> {
  const cleanEmail = email.trim().toLowerCase();
  const caps = getCapabilities(config);

  if (caps.authMode === 'supabase') {
    const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });
    if (error || !data.session || !data.user) {
      throw new DomainError('UNAUTHORIZED', error?.message || 'Invalid credentials', 401);
    }

    const userEmail = (data.user.email || '').toLowerCase();
    const isAdminRole = data.user.app_metadata?.role === 'admin';
    const isAllowedEmail =
      config.adminEmails.length === 0 || config.adminEmails.includes(userEmail);

    if (!isAdminRole && !isAllowedEmail) {
      throw new DomainError('FORBIDDEN', 'Account is not authorized for Admin access.', 403);
    }

    return {
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      email: userEmail,
      authMode: 'supabase',
    };
  }

  // Demo Auth Mode
  if (cleanEmail !== config.demoAdminEmail || password !== config.demoAdminPassword) {
    throw new DomainError('UNAUTHORIZED', 'Invalid admin email or password.', 401);
  }

  return {
    token: signDemoToken(cleanEmail, config.adminSessionSecret),
    email: cleanEmail,
    authMode: 'demo',
  };
}

export async function verifyAdminRequest(config: AppConfig, authHeader?: string): Promise<string> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHORIZED', 'Missing admin authorization token.', 401);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const caps = getCapabilities(config);

  if (caps.authMode === 'supabase') {
    const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired Supabase session.', 401);
    }
    const userEmail = (data.user.email || '').toLowerCase();
    const isAdminRole = data.user.app_metadata?.role === 'admin';
    const isAllowedEmail =
      config.adminEmails.length === 0 || config.adminEmails.includes(userEmail);
    if (!isAdminRole && !isAllowedEmail) {
      throw new DomainError('FORBIDDEN', 'Admin access denied.', 403);
    }
    return userEmail;
  }

  const payload = verifyDemoToken(token, config.adminSessionSecret);
  if (!payload) {
    throw new DomainError('UNAUTHORIZED', 'Invalid or expired demo admin token.', 401);
  }
  if (payload.role && payload.role !== 'clinic_admin' && payload.role !== 'super_admin') {
    throw new DomainError('FORBIDDEN', 'Clinic Admin role required.', 403);
  }
  return payload.email;
}

export async function authenticateClinicAdminWithWorkspace(
  config: AppConfig,
  workspace: WorkspaceService,
  email: string,
  password: string
): Promise<{
  token: string;
  refresh_token?: string;
  expires_at?: number;
  email: string;
  clinic_id: string;
  clinic_name: string;
  role: 'clinic_admin';
  authMode: 'supabase' | 'demo';
}> {
  const cleanEmail = email.trim().toLowerCase();
  const membership = await workspace.resolveMembershipByEmailAsync(cleanEmail);
  const clinicId = membership?.clinic_id || DEFAULT_CLINIC_ID;
  const clinic = await workspace.assertClinicActiveAsync(clinicId);

  const caps = getCapabilities(config);
  if (caps.authMode === 'supabase') {
    const supabase = createStatelessSupabaseAuthClient(config);
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });
    if (error || !data.session || !data.user) {
      throw new DomainError('UNAUTHORIZED', error?.message || 'Invalid credentials', 401);
    }
    const userEmail = (data.user.email || '').toLowerCase();
    const isAdminRole = data.user.app_metadata?.role === 'admin';
    const isAllowedEmail =
      config.adminEmails.length === 0 || config.adminEmails.includes(userEmail);
    if (!isAdminRole && !isAllowedEmail && !membership) {
      throw new DomainError('FORBIDDEN', 'Account is not authorized for Clinic Admin access.', 403);
    }
    return {
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      email: userEmail,
      clinic_id: clinic.id,
      clinic_name: clinic.name,
      role: 'clinic_admin',
      authMode: 'supabase',
    };
  }

  const isPrimaryDemo =
    cleanEmail === config.demoAdminEmail && password === config.demoAdminPassword;
  const isMemberDemo = Boolean(membership) && password === config.demoAdminPassword;
  if (!isPrimaryDemo && !isMemberDemo) {
    throw new DomainError('UNAUTHORIZED', 'Invalid clinic admin email or password.', 401);
  }

  return {
    token: signDemoToken(cleanEmail, config.adminSessionSecret, {
      role: 'clinic_admin',
      clinic_id: clinic.id,
    }),
    email: cleanEmail,
    clinic_id: clinic.id,
    clinic_name: clinic.name,
    role: 'clinic_admin',
    authMode: 'demo',
  };
}

export async function verifyClinicAdminRequest(
  config: AppConfig,
  workspace: WorkspaceService,
  authHeader?: string
): Promise<{ email: string; clinic_id: string; role: 'clinic_admin' | 'super_admin' }> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHORIZED', 'Missing clinic admin authorization token.', 401);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const caps = getCapabilities(config);

  if (caps.authMode === 'supabase') {
    const supabase = createStatelessSupabaseAuthClient(config);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired Supabase session.', 401);
    }
    const email = (data.user.email || '').toLowerCase();
    const mem = await workspace.resolveMembershipByEmailAsync(email);
    const isAdminRole = data.user.app_metadata?.role === 'admin';
    const isAllowedEmail =
      config.adminEmails.length === 0 || config.adminEmails.includes(email);
    if (!isAdminRole && !isAllowedEmail && !mem) {
      throw new DomainError('FORBIDDEN', 'Clinic Admin access denied.', 403);
    }
    return {
      email,
      clinic_id: mem?.clinic_id || DEFAULT_CLINIC_ID,
      role: 'clinic_admin',
    };
  }

  const payload = verifyDemoToken(token, config.adminSessionSecret);
  if (!payload) {
    throw new DomainError('UNAUTHORIZED', 'Invalid or expired clinic admin token.', 401);
  }
  if (payload.role === 'patient') {
    throw new DomainError('FORBIDDEN', 'Patient accounts cannot access Clinic Admin APIs.', 403);
  }
  const mem = workspace.resolveMembershipByEmail(payload.email);
  const clinicId = payload.clinic_id || mem?.clinic_id || DEFAULT_CLINIC_ID;
  return {
    email: payload.email,
    clinic_id: clinicId,
    role: payload.role === 'super_admin' ? 'super_admin' : 'clinic_admin',
  };
}

export async function authenticateSuperAdmin(
  config: AppConfig,
  email: string,
  password: string
): Promise<{
  token: string;
  refresh_token?: string;
  expires_at?: number;
  email: string;
  role: 'super_admin';
  authMode: 'supabase' | 'demo';
}> {
  const cleanEmail = email.trim().toLowerCase();
  const caps = getCapabilities(config);

  if (caps.authMode === 'supabase') {
    const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });
    if (error || !data.session || !data.user) {
      throw new DomainError('UNAUTHORIZED', error?.message || 'Invalid credentials', 401);
    }
    const userEmail = (data.user.email || '').toLowerCase();
    const isSuper =
      data.user.app_metadata?.role === 'super_admin' ||
      config.superAdminEmails.includes(userEmail);
    if (!isSuper) {
      throw new DomainError('FORBIDDEN', 'Super Admin access denied.', 403);
    }
    return {
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      email: userEmail,
      role: 'super_admin',
      authMode: 'supabase',
    };
  }

  if (
    cleanEmail !== config.demoSuperAdminEmail ||
    password !== config.demoSuperAdminPassword
  ) {
    throw new DomainError('UNAUTHORIZED', 'Invalid Super Admin credentials.', 401);
  }

  return {
    token: signDemoToken(cleanEmail, config.adminSessionSecret, { role: 'super_admin' }),
    email: cleanEmail,
    role: 'super_admin',
    authMode: 'demo',
  };
}

export async function verifySuperAdminRequest(
  config: AppConfig,
  authHeader?: string
): Promise<{ email: string; role: 'super_admin' }> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHORIZED', 'Missing Super Admin authorization token.', 401);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const caps = getCapabilities(config);

  if (caps.authMode === 'supabase') {
    const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      throw new DomainError('UNAUTHORIZED', 'Invalid or expired session.', 401);
    }
    const userEmail = (data.user.email || '').toLowerCase();
    const isSuper =
      data.user.app_metadata?.role === 'super_admin' ||
      config.superAdminEmails.includes(userEmail);
    if (!isSuper) {
      throw new DomainError('FORBIDDEN', 'Super Admin role required.', 403);
    }
    return { email: userEmail, role: 'super_admin' };
  }

  const payload = verifyDemoToken(token, config.adminSessionSecret);
  if (!payload) {
    throw new DomainError('UNAUTHORIZED', 'Invalid or expired Super Admin token.', 401);
  }
  if (payload.role !== 'super_admin') {
    throw new DomainError('FORBIDDEN', 'Super Admin role required.', 403);
  }
  return { email: payload.email, role: 'super_admin' };
}

export function issuePatientToken(config: AppConfig, patient: PatientAccount): string {
  return signDemoToken(patient.email, config.adminSessionSecret, {
    role: 'patient',
    patient_id: patient.id,
  });
}

export function verifyPatientRequest(
  config: AppConfig,
  workspace: WorkspaceService,
  authHeader?: string
): { patient: PatientAccount; role: 'patient' } {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHORIZED', 'Missing patient authorization token.', 401);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifyDemoToken(token, config.adminSessionSecret);
  if (!payload) {
    throw new DomainError('UNAUTHORIZED', 'Invalid or expired patient session.', 401);
  }
  if (payload.role !== 'patient' || !payload.patient_id) {
    throw new DomainError('FORBIDDEN', 'Patient account token required.', 403);
  }
  const patient = workspace.getPatientById(payload.patient_id);
  if (!patient) {
    throw new DomainError('UNAUTHORIZED', 'Patient account not found.', 401);
  }
  return { patient, role: 'patient' };
}

function createStatelessSupabaseAuthClient(config: AppConfig): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function registerPatientWithAuth(
  config: AppConfig,
  workspace: WorkspaceService,
  input: {
    full_name: string;
    email: string;
    phone: string;
    password: string;
    preferred_language?: SupportedLanguage;
  },
  authClientOverride?: SupabaseClient
): Promise<{
  token: string;
  refresh_token?: string;
  expires_at?: number;
  patient: PatientAccount;
  authMode: 'supabase' | 'demo';
  requiresEmailConfirmation?: boolean;
}> {
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    const patient = workspace.registerPatient(input);
    const token = issuePatientToken(config, patient);
    return { token, patient, authMode: 'demo' };
  }

  const fullName = input.full_name.trim();
  const cleanEmail = input.email.trim().toLowerCase();
  const phone = input.phone.trim();
  if (fullName.length < 2) {
    throw new DomainError('INVALID_NAME', 'Full name must be at least 2 characters.');
  }
  if (!isValidEmail(cleanEmail)) {
    throw new DomainError('INVALID_EMAIL', 'Please enter a valid email address.');
  }
  if (!isValidPhone(phone)) {
    throw new DomainError('INVALID_PHONE', 'Please enter a valid phone number.');
  }
  if (!input.password || input.password.length < 6) {
    throw new DomainError('WEAK_PASSWORD', 'Password must be at least 6 characters.');
  }

  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password: input.password,
    options: {
      data: {
        full_name: fullName,
        phone,
        preferred_language: input.preferred_language || 'en',
        role: 'patient',
      },
    },
  });

  if (error) {
    const msg = error.message || 'Registration failed.';
    if (/already|exists|registered/i.test(msg)) {
      throw new DomainError('EMAIL_EXISTS', 'An account with this email already exists.', 409);
    }
    throw new DomainError('REGISTRATION_FAILED', msg, 400);
  }
  if (!data.user) {
    throw new DomainError('REGISTRATION_FAILED', 'Unable to register patient account.', 400);
  }

  const patient = await workspace.upsertPatientFromSupabaseAuth({
    auth_user_id: data.user.id,
    email: cleanEmail,
    full_name: fullName,
    phone,
    preferred_language: input.preferred_language,
  });

  return {
    token: data.session?.access_token || '',
    refresh_token: data.session?.refresh_token,
    expires_at: data.session?.expires_at,
    patient,
    authMode: 'supabase',
    requiresEmailConfirmation: !data.session?.access_token,
  };
}

export async function authenticatePatientWithAuth(
  config: AppConfig,
  workspace: WorkspaceService,
  email: string,
  password: string,
  authClientOverride?: SupabaseClient
): Promise<{
  token: string;
  refresh_token?: string;
  expires_at?: number;
  patient: PatientAccount;
  authMode: 'supabase' | 'demo';
}> {
  const cleanEmail = email.trim().toLowerCase();
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    const patient = workspace.authenticatePatient(cleanEmail, password);
    const token = issuePatientToken(config, patient);
    return { token, patient, authMode: 'demo' };
  }

  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });
  if (error || !data.session || !data.user) {
    throw new DomainError('UNAUTHORIZED', error?.message || 'Invalid patient email or password.', 401);
  }

  const patient = await workspace.upsertPatientFromSupabaseAuth({
    auth_user_id: data.user.id,
    email: data.user.email || cleanEmail,
    full_name:
      typeof data.user.user_metadata?.full_name === 'string'
        ? data.user.user_metadata.full_name
        : undefined,
    phone:
      typeof data.user.user_metadata?.phone === 'string'
        ? data.user.user_metadata.phone
        : undefined,
  });

  return {
    token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
    patient,
    authMode: 'supabase',
  };
}

export async function verifyPatientRequestAsync(
  config: AppConfig,
  workspace: WorkspaceService,
  authHeader?: string,
  authClientOverride?: SupabaseClient
): Promise<{ patient: PatientAccount; role: 'patient' }> {
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    return verifyPatientRequest(config, workspace, authHeader);
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new DomainError('UNAUTHORIZED', 'Missing patient authorization token.', 401);
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    throw new DomainError('UNAUTHORIZED', 'Invalid or expired Supabase patient session.', 401);
  }

  const appRole = data.user.app_metadata?.role;
  if (appRole === 'admin' || appRole === 'clinic_admin' || appRole === 'super_admin') {
    throw new DomainError('FORBIDDEN', 'Patient account token required.', 403);
  }

  let patient = await workspace.getPatientByAuthUserIdAsync(data.user.id);
  if (!patient) {
    patient = await workspace.upsertPatientFromSupabaseAuth({
      auth_user_id: data.user.id,
      email: data.user.email || '',
      full_name:
        typeof data.user.user_metadata?.full_name === 'string'
          ? data.user.user_metadata.full_name
          : undefined,
      phone:
        typeof data.user.user_metadata?.phone === 'string'
          ? data.user.user_metadata.phone
          : undefined,
    });
  }
  return { patient, role: 'patient' };
}

export async function logoutPatientWithAuth(
  config: AppConfig,
  authHeader?: string,
  authClientOverride?: SupabaseClient
): Promise<{ ok: boolean; authMode: 'supabase' | 'demo' }> {
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    return { ok: true, authMode: 'demo' };
  }
  const token =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  if (token && config.supabaseServiceRoleKey && !authClientOverride) {
    const adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await adminClient.auth.admin.signOut(token).catch(() => undefined);
  } else {
    await supabase.auth.signOut().catch(() => undefined);
  }
  return { ok: true, authMode: 'supabase' };
}

export async function requestPatientPasswordRecovery(
  config: AppConfig,
  email: string,
  redirectTo?: string,
  authClientOverride?: SupabaseClient
): Promise<{ ok: boolean; message: string; authMode: 'supabase' | 'demo' }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) {
    throw new DomainError('INVALID_EMAIL', 'Please enter a valid email address.');
  }
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    return {
      ok: true,
      message: 'Password recovery is only active when Supabase Auth is configured.',
      authMode: 'demo',
    };
  }
  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  const { error } = await supabase.auth.resetPasswordForEmail(
    cleanEmail,
    redirectTo ? { redirectTo } : undefined
  );
  if (error) {
    throw new DomainError('PASSWORD_RECOVERY_FAILED', error.message, 400);
  }
  return {
    ok: true,
    message: 'If an account exists for this email, a password reset link has been sent.',
    authMode: 'supabase',
  };
}

export async function refreshSupabaseSession(
  config: AppConfig,
  workspace: WorkspaceService,
  refreshToken: string,
  targetRole: 'patient' | 'clinic_admin' | 'super_admin',
  authClientOverride?: SupabaseClient
): Promise<{
  token: string;
  refresh_token: string;
  expires_at?: number;
  email: string;
  role: 'patient' | 'clinic_admin' | 'super_admin';
  clinic_id?: string;
  clinic_name?: string;
  patient?: PatientAccount;
  authMode: 'supabase';
}> {
  const caps = getCapabilities(config);
  if (caps.authMode !== 'supabase') {
    throw new DomainError(
      'SESSION_REFRESH_UNAVAILABLE',
      'Demo session expired. Please sign in again.',
      401
    );
  }
  const cleanRefresh = String(refreshToken || '').trim();
  if (!cleanRefresh) {
    throw new DomainError('UNAUTHORIZED', 'Missing refresh token.', 401);
  }

  const supabase = authClientOverride || createStatelessSupabaseAuthClient(config);
  const { data, error } = await supabase.auth.refreshSession({ refresh_token: cleanRefresh });
  if (error || !data.session || !data.user) {
    throw new DomainError(
      'UNAUTHORIZED',
      error?.message || 'Invalid or expired refresh token. Please sign in again.',
      401
    );
  }

  const userEmail = (data.user.email || '').toLowerCase();
  const appRole = data.user.app_metadata?.role;

  if (targetRole === 'patient') {
    if (appRole === 'admin' || appRole === 'clinic_admin' || appRole === 'super_admin') {
      throw new DomainError('FORBIDDEN', 'Patient account token required.', 403);
    }
    const patient = await workspace.upsertPatientFromSupabaseAuth({
      auth_user_id: data.user.id,
      email: userEmail,
      full_name:
        typeof data.user.user_metadata?.full_name === 'string'
          ? data.user.user_metadata.full_name
          : undefined,
      phone:
        typeof data.user.user_metadata?.phone === 'string'
          ? data.user.user_metadata.phone
          : undefined,
    });
    return {
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      email: userEmail,
      role: 'patient',
      patient,
      authMode: 'supabase',
    };
  }

  if (targetRole === 'super_admin') {
    const isSuper = appRole === 'super_admin' || config.superAdminEmails.includes(userEmail);
    if (!isSuper) {
      throw new DomainError('FORBIDDEN', 'Super Admin role required.', 403);
    }
    return {
      token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at,
      email: userEmail,
      role: 'super_admin',
      authMode: 'supabase',
    };
  }

  const membership = await workspace.resolveMembershipByEmailAsync(userEmail);
  const clinicId = membership?.clinic_id || DEFAULT_CLINIC_ID;
  const clinic = await workspace.assertClinicActiveAsync(clinicId);
  const isAdminRole = appRole === 'admin';
  const isAllowedEmail =
    config.adminEmails.length === 0 || config.adminEmails.includes(userEmail);
  if (!isAdminRole && !isAllowedEmail && !membership) {
    throw new DomainError('FORBIDDEN', 'Clinic Admin access denied.', 403);
  }
  return {
    token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
    email: userEmail,
    role: 'clinic_admin',
    clinic_id: clinic.id,
    clinic_name: clinic.name,
    authMode: 'supabase',
  };
}
