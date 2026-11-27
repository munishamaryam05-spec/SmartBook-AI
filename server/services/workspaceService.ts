import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CLINIC_ID,
  type ClinicAccount,
  type ClinicMembership,
  type ClinicStatus,
  type PatientAccount,
  type SubscriptionPlan,
} from '../../shared/types';
import type { SupportedLanguage } from '../../shared/languages';
import { isValidEmail, isValidPhone } from '../lib/time';
import { DomainError } from '../repositories/types';
import { ClinicSettingsService } from './clinicSettingsService';

export const SECOND_DEMO_CLINIC_ID = '00000000-0000-4000-8000-000000000002';

interface StoredPatientRecord extends PatientAccount {
  password_salt: string;
  password_hash: string;
}

interface WorkspaceDbState {
  clinics: ClinicAccount[];
  memberships: ClinicMembership[];
  patients: StoredPatientRecord[];
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPasswordHash(password: string, salt: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashPassword(password, salt), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function buildSeedWorkspaceState(): WorkspaceDbState {
  const now = new Date().toISOString();
  const sampleSalt = 'smartbook-demo-patient-salt';
  return {
    clinics: [
      {
        id: DEFAULT_CLINIC_ID,
        name: 'SmartBook Multispecialty Clinic',
        slug: 'smartbook-main',
        city: 'Bengaluru',
        contact_email: 'admin@smartbook.ai',
        contact_phone: '+91 80 4123 9900',
        status: 'active',
        subscription_plan: 'growth',
        billing_status: 'active',
        created_at: now,
        updated_at: now,
      },
      {
        id: SECOND_DEMO_CLINIC_ID,
        name: 'Indiranagar Dental & Wellness',
        slug: 'indiranagar-dental',
        city: 'Bengaluru',
        contact_email: 'indiranagar-admin@smartbook.ai',
        contact_phone: '+91 80 4999 2211',
        status: 'active',
        subscription_plan: 'starter',
        billing_status: 'trial',
        created_at: now,
        updated_at: now,
      },
    ],
    memberships: [
      {
        id: 'mem-main-admin',
        clinic_id: DEFAULT_CLINIC_ID,
        email: 'admin@smartbook.ai',
        full_name: 'Primary Clinic Receptionist',
        role: 'clinic_admin',
        is_active: true,
        created_at: now,
      },
      {
        id: 'mem-clinic2-admin',
        clinic_id: SECOND_DEMO_CLINIC_ID,
        email: 'indiranagar-admin@smartbook.ai',
        full_name: 'Indiranagar Clinic Manager',
        role: 'clinic_admin',
        is_active: true,
        created_at: now,
      },
    ],
    patients: [
      {
        id: '33333333-3333-4333-8333-333333333301',
        full_name: 'Ananya Sharma',
        email: 'ananya@example.com',
        phone: '+91 9876543210',
        preferred_language: 'en',
        notifications_enabled: true,
        password_salt: sampleSalt,
        password_hash: hashPassword('patient-demo-123', sampleSalt),
        created_at: now,
        updated_at: now,
      },
    ],
  };
}

export class WorkspaceService {
  private state: WorkspaceDbState;
  private persistPath: string | null;
  private supabase: SupabaseClient | null;
  private clinicSettingsMap = new Map<string, ClinicSettingsService>();

  constructor(
    mainClinicSettings: ClinicSettingsService,
    persistPath: string | null = path.resolve(process.cwd(), 'server/data/workspace-db.json'),
    supabase: SupabaseClient | null = null
  ) {
    this.persistPath = persistPath;
    this.supabase = supabase;
    this.clinicSettingsMap.set(DEFAULT_CLINIC_ID, mainClinicSettings);

    if (this.supabase) {
      this.state = { clinics: [], memberships: [], patients: [] };
      return;
    }

    if (persistPath && fs.existsSync(persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(persistPath, 'utf-8')) as WorkspaceDbState;
        this.state = {
          clinics: Array.isArray(parsed.clinics) ? parsed.clinics : buildSeedWorkspaceState().clinics,
          memberships: Array.isArray(parsed.memberships)
            ? parsed.memberships
            : buildSeedWorkspaceState().memberships,
          patients: Array.isArray(parsed.patients)
            ? parsed.patients
            : buildSeedWorkspaceState().patients,
        };
      } catch {
        this.state = buildSeedWorkspaceState();
        this.save();
      }
    } else {
      this.state = buildSeedWorkspaceState();
      this.save();
    }
  }

  private save(): void {
    if (this.supabase || !this.persistPath) return;
    fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
    fs.writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), 'utf-8');
  }

  private toPublicPatient(p: StoredPatientRecord): PatientAccount {
    return {
      id: p.id,
      full_name: p.full_name,
      email: p.email,
      phone: p.phone,
      preferred_language: p.preferred_language,
      notifications_enabled: p.notifications_enabled,
      created_at: p.created_at,
      updated_at: p.updated_at,
    };
  }

  // --- Clinics & Memberships ---
  listClinics(): ClinicAccount[] {
    return this.state.clinics.map((c) => ({ ...c }));
  }

  getClinic(clinicId: string): ClinicAccount | null {
    const found = this.state.clinics.find((c) => c.id === clinicId);
    return found ? { ...found } : null;
  }

  assertClinicActive(clinicId: string): ClinicAccount {
    const clinic = this.state.clinics.find((c) => c.id === clinicId);
    if (!clinic) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic account was not found.', 404);
    }
    if (clinic.status !== 'active') {
      throw new DomainError(
        'CLINIC_SUSPENDED',
        `Clinic "${clinic.name}" is currently ${clinic.status}.`,
        403
      );
    }
    return { ...clinic };
  }

  createClinic(input: {
    name: string;
    city: string;
    contact_email: string;
    contact_phone: string;
    subscription_plan?: SubscriptionPlan;
    status?: ClinicStatus;
    admin_name?: string;
  }): { clinic: ClinicAccount; membership: ClinicMembership } {
    const name = input.name.trim();
    const email = input.contact_email.trim().toLowerCase();
    if (name.length < 3) {
      throw new DomainError('INVALID_CLINIC_NAME', 'Clinic name must be at least 3 characters.');
    }
    if (!isValidEmail(email)) {
      throw new DomainError('INVALID_EMAIL', 'Valid clinic contact email is required.');
    }
    if (!isValidPhone(input.contact_phone)) {
      throw new DomainError('INVALID_PHONE', 'Valid clinic contact phone is required.');
    }

    const baseSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    const slug = `${baseSlug || 'clinic'}-${crypto.randomBytes(2).toString('hex')}`;
    const now = new Date().toISOString();

    const clinic: ClinicAccount = {
      id: crypto.randomUUID(),
      name,
      slug,
      city: input.city.trim() || 'Bengaluru',
      contact_email: email,
      contact_phone: input.contact_phone.trim(),
      status: input.status || 'active',
      subscription_plan: input.subscription_plan || 'starter',
      billing_status: 'trial',
      created_at: now,
      updated_at: now,
    };
    this.state.clinics.push(clinic);

    const membership: ClinicMembership = {
      id: `mem-${crypto.randomUUID().slice(0, 8)}`,
      clinic_id: clinic.id,
      email,
      full_name: input.admin_name?.trim() || `${name} Admin`,
      role: 'clinic_admin',
      is_active: true,
      created_at: now,
    };
    this.state.memberships.push(membership);
    this.save();

    return { clinic: { ...clinic }, membership: { ...membership } };
  }

  updateClinic(
    clinicId: string,
    patch: Partial<Pick<ClinicAccount, 'name' | 'status' | 'subscription_plan' | 'billing_status' | 'city'>>
  ): ClinicAccount {
    const clinic = this.state.clinics.find((c) => c.id === clinicId);
    if (!clinic) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic was not found.', 404);
    }
    if (patch.name !== undefined && patch.name.trim().length >= 3) {
      clinic.name = patch.name.trim();
    }
    if (patch.city !== undefined && patch.city.trim()) {
      clinic.city = patch.city.trim();
    }
    if (patch.status && ['pending', 'active', 'suspended'].includes(patch.status)) {
      clinic.status = patch.status;
    }
    if (patch.subscription_plan && ['starter', 'growth', 'enterprise'].includes(patch.subscription_plan)) {
      clinic.subscription_plan = patch.subscription_plan;
    }
    if (patch.billing_status && ['trial', 'active', 'past_due', 'cancelled'].includes(patch.billing_status)) {
      clinic.billing_status = patch.billing_status;
    }
    clinic.updated_at = new Date().toISOString();
    this.save();
    return { ...clinic };
  }

  listMemberships(clinicId?: string): ClinicMembership[] {
    const list = clinicId
      ? this.state.memberships.filter((m) => m.clinic_id === clinicId)
      : this.state.memberships;
    return list.map((m) => ({ ...m }));
  }

  addMembership(input: {
    clinic_id: string;
    email: string;
    full_name: string;
    role?: 'clinic_admin' | 'receptionist';
  }): ClinicMembership {
    const clinic = this.state.clinics.find((c) => c.id === input.clinic_id);
    if (!clinic) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic not found.', 404);
    }
    const cleanEmail = input.email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      throw new DomainError('INVALID_EMAIL', 'Valid email is required.');
    }
    const existing = this.state.memberships.find(
      (m) => m.clinic_id === input.clinic_id && m.email.toLowerCase() === cleanEmail
    );
    if (existing) {
      existing.is_active = true;
      existing.full_name = input.full_name.trim() || existing.full_name;
      existing.role = input.role || existing.role;
      this.save();
      return { ...existing };
    }
    const mem: ClinicMembership = {
      id: `mem-${crypto.randomUUID().slice(0, 8)}`,
      clinic_id: input.clinic_id,
      email: cleanEmail,
      full_name: input.full_name.trim() || 'Clinic Staff',
      role: input.role || 'clinic_admin',
      is_active: true,
      created_at: new Date().toISOString(),
    };
    this.state.memberships.push(mem);
    this.save();
    return { ...mem };
  }

  toggleMembership(membershipId: string, isActive: boolean): ClinicMembership {
    const mem = this.state.memberships.find((m) => m.id === membershipId);
    if (!mem) {
      throw new DomainError('MEMBERSHIP_NOT_FOUND', 'Clinic membership not found.', 404);
    }
    mem.is_active = isActive;
    this.save();
    return { ...mem };
  }

  resolveMembershipByEmail(email: string): ClinicMembership | null {
    const clean = email.trim().toLowerCase();
    const found = this.state.memberships.find(
      (m) => m.email.toLowerCase() === clean && m.is_active
    );
    return found ? { ...found } : null;
  }

  getSettingsServiceForClinic(clinicId: string): ClinicSettingsService {
    const id = clinicId || DEFAULT_CLINIC_ID;
    let svc = this.clinicSettingsMap.get(id);
    if (!svc) {
      const clinic = this.getClinic(id);
      svc = new ClinicSettingsService(null);
      if (clinic) {
        svc.updateSettings({
          clinic_name: clinic.name,
          reception_phone: clinic.contact_phone,
        });
      }
      this.clinicSettingsMap.set(id, svc);
    }
    return svc;
  }

  // --- Patient Portal Accounts ---
  registerPatient(input: {
    full_name: string;
    email: string;
    phone: string;
    password: string;
    preferred_language?: SupportedLanguage;
  }): PatientAccount {
    const fullName = input.full_name.trim();
    const email = input.email.trim().toLowerCase();
    const phone = input.phone.trim();
    if (fullName.length < 2) {
      throw new DomainError('INVALID_NAME', 'Full name must be at least 2 characters.');
    }
    if (!isValidEmail(email)) {
      throw new DomainError('INVALID_EMAIL', 'Please enter a valid email address.');
    }
    if (!isValidPhone(phone)) {
      throw new DomainError('INVALID_PHONE', 'Please enter a valid phone number.');
    }
    if (!input.password || input.password.length < 6) {
      throw new DomainError('WEAK_PASSWORD', 'Password must be at least 6 characters.');
    }
    if (this.state.patients.some((p) => p.email.toLowerCase() === email)) {
      throw new DomainError('EMAIL_EXISTS', 'An account with this email already exists.', 409);
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const record: StoredPatientRecord = {
      id: crypto.randomUUID(),
      full_name: fullName,
      email,
      phone,
      preferred_language: input.preferred_language || 'en',
      notifications_enabled: true,
      password_salt: salt,
      password_hash: hashPassword(input.password, salt),
      created_at: now,
      updated_at: now,
    };
    this.state.patients.push(record);
    this.save();
    return this.toPublicPatient(record);
  }

  authenticatePatient(email: string, password: string): PatientAccount {
    const clean = email.trim().toLowerCase();
    const found = this.state.patients.find((p) => p.email.toLowerCase() === clean);
    if (!found || !verifyPasswordHash(password, found.password_salt, found.password_hash)) {
      throw new DomainError('UNAUTHORIZED', 'Invalid patient email or password.', 401);
    }
    return this.toPublicPatient(found);
  }

  getPatientById(patientId: string): PatientAccount | null {
    const found = this.state.patients.find((p) => p.id === patientId);
    return found ? this.toPublicPatient(found) : null;
  }

  updatePatientProfile(
    patientId: string,
    patch: Partial<Pick<PatientAccount, 'full_name' | 'phone' | 'preferred_language' | 'notifications_enabled'>>
  ): PatientAccount {
    const found = this.state.patients.find((p) => p.id === patientId);
    if (!found) {
      throw new DomainError('PATIENT_NOT_FOUND', 'Patient account not found.', 404);
    }
    if (patch.full_name !== undefined) {
      const name = patch.full_name.trim();
      if (name.length < 2) throw new DomainError('INVALID_NAME', 'Full name must be at least 2 characters.');
      found.full_name = name;
    }
    if (patch.phone !== undefined) {
      if (!isValidPhone(patch.phone)) {
        throw new DomainError('INVALID_PHONE', 'Please enter a valid phone number.');
      }
      found.phone = patch.phone.trim();
    }
    if (patch.preferred_language !== undefined) {
      found.preferred_language = patch.preferred_language;
    }
    if (patch.notifications_enabled !== undefined) {
      found.notifications_enabled = Boolean(patch.notifications_enabled);
    }
    found.updated_at = new Date().toISOString();
    this.save();
    return this.toPublicPatient(found);
  }

  countPatients(): number {
    return this.state.patients.length;
  }

  // --- Supabase Async Persistence Methods (delegate to local in Demo Mode) ---

  private mapPatientRow(row: Record<string, unknown>): PatientAccount {
    return {
      id: String(row.id),
      auth_user_id: row.auth_user_id ? String(row.auth_user_id) : undefined,
      full_name: String(row.full_name),
      email: String(row.email),
      phone: String(row.phone || ''),
      preferred_language: (row.preferred_language as SupportedLanguage) || 'en',
      notifications_enabled: row.notifications_enabled !== false,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  async listClinicsAsync(): Promise<ClinicAccount[]> {
    if (!this.supabase) return this.listClinics();
    const { data, error } = await this.supabase
      .from('clinics')
      .select('*')
      .order('created_at', { ascending: true });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to list clinics: ${error.message}`, 500);
    }
    return (data || []) as ClinicAccount[];
  }

  async getClinicAsync(clinicId: string): Promise<ClinicAccount | null> {
    if (!this.supabase) return this.getClinic(clinicId);
    const { data, error } = await this.supabase
      .from('clinics')
      .select('*')
      .eq('id', clinicId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to load clinic: ${error.message}`, 500);
    }
    return (data as ClinicAccount) || null;
  }

  async assertClinicActiveAsync(clinicId: string): Promise<ClinicAccount> {
    if (!this.supabase) return this.assertClinicActive(clinicId);
    const clinic = await this.getClinicAsync(clinicId);
    if (!clinic) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic account was not found.', 404);
    }
    if (clinic.status !== 'active') {
      throw new DomainError(
        'CLINIC_SUSPENDED',
        `Clinic "${clinic.name}" is currently ${clinic.status}.`,
        403
      );
    }
    return clinic;
  }

  async createClinicAsync(input: {
    name: string;
    city: string;
    contact_email: string;
    contact_phone: string;
    subscription_plan?: SubscriptionPlan;
    status?: ClinicStatus;
    admin_name?: string;
  }): Promise<{ clinic: ClinicAccount; membership: ClinicMembership }> {
    if (!this.supabase) return this.createClinic(input);
    const name = input.name.trim();
    const email = input.contact_email.trim().toLowerCase();
    if (name.length < 3) {
      throw new DomainError('INVALID_CLINIC_NAME', 'Clinic name must be at least 3 characters.');
    }
    if (!isValidEmail(email)) {
      throw new DomainError('INVALID_EMAIL', 'Valid clinic contact email is required.');
    }
    if (!isValidPhone(input.contact_phone)) {
      throw new DomainError('INVALID_PHONE', 'Valid clinic contact phone is required.');
    }

    const baseSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    const slug = `${baseSlug || 'clinic'}-${crypto.randomBytes(2).toString('hex')}`;
    const now = new Date().toISOString();

    const clinic: ClinicAccount = {
      id: crypto.randomUUID(),
      name,
      slug,
      city: input.city.trim() || 'Bengaluru',
      contact_email: email,
      contact_phone: input.contact_phone.trim(),
      status: input.status || 'active',
      subscription_plan: input.subscription_plan || 'starter',
      billing_status: 'trial',
      created_at: now,
      updated_at: now,
    };

    const { error: clinicErr } = await this.supabase.from('clinics').insert(clinic);
    if (clinicErr) {
      throw new DomainError('DATABASE_ERROR', `Failed to create clinic: ${clinicErr.message}`, 500);
    }

    const membership: ClinicMembership = {
      id: crypto.randomUUID(),
      clinic_id: clinic.id,
      email,
      full_name: input.admin_name?.trim() || `${name} Admin`,
      role: 'clinic_admin',
      is_active: true,
      created_at: now,
    };
    const { error: memErr } = await this.supabase.from('clinic_memberships').insert(membership);
    if (memErr) {
      throw new DomainError('DATABASE_ERROR', `Failed to create clinic membership: ${memErr.message}`, 500);
    }

    return { clinic, membership };
  }

  async updateClinicAsync(
    clinicId: string,
    patch: Partial<Pick<ClinicAccount, 'name' | 'status' | 'subscription_plan' | 'billing_status' | 'city'>>
  ): Promise<ClinicAccount> {
    if (!this.supabase) return this.updateClinic(clinicId, patch);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined && patch.name.trim().length >= 3) {
      updates.name = patch.name.trim();
    }
    if (patch.city !== undefined && patch.city.trim()) {
      updates.city = patch.city.trim();
    }
    if (patch.status && ['pending', 'active', 'suspended'].includes(patch.status)) {
      updates.status = patch.status;
    }
    if (patch.subscription_plan && ['starter', 'growth', 'enterprise'].includes(patch.subscription_plan)) {
      updates.subscription_plan = patch.subscription_plan;
    }
    if (patch.billing_status && ['trial', 'active', 'past_due', 'cancelled'].includes(patch.billing_status)) {
      updates.billing_status = patch.billing_status;
    }

    const { data, error } = await this.supabase
      .from('clinics')
      .update(updates)
      .eq('id', clinicId)
      .select('*')
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to update clinic: ${error.message}`, 500);
    }
    if (!data) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic was not found.', 404);
    }
    return data as ClinicAccount;
  }

  async listMembershipsAsync(clinicId?: string): Promise<ClinicMembership[]> {
    if (!this.supabase) return this.listMemberships(clinicId);
    let query = this.supabase
      .from('clinic_memberships')
      .select('*')
      .order('created_at', { ascending: true });
    if (clinicId) {
      query = query.eq('clinic_id', clinicId);
    }
    const { data, error } = await query;
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to list memberships: ${error.message}`, 500);
    }
    return (data || []) as ClinicMembership[];
  }

  async addMembershipAsync(input: {
    clinic_id: string;
    email: string;
    full_name: string;
    role?: 'clinic_admin' | 'receptionist';
  }): Promise<ClinicMembership> {
    if (!this.supabase) return this.addMembership(input);
    const clinic = await this.getClinicAsync(input.clinic_id);
    if (!clinic) {
      throw new DomainError('CLINIC_NOT_FOUND', 'Clinic not found.', 404);
    }
    const cleanEmail = input.email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      throw new DomainError('INVALID_EMAIL', 'Valid email is required.');
    }
    const membership: ClinicMembership = {
      id: crypto.randomUUID(),
      clinic_id: input.clinic_id,
      email: cleanEmail,
      full_name: input.full_name.trim() || 'Clinic Staff',
      role: input.role || 'clinic_admin',
      is_active: true,
      created_at: new Date().toISOString(),
    };
    const { data, error } = await this.supabase
      .from('clinic_memberships')
      .upsert(membership, { onConflict: 'clinic_id,email' })
      .select('*')
      .single();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to save membership: ${error.message}`, 500);
    }
    return data as ClinicMembership;
  }

  async toggleMembershipAsync(membershipId: string, isActive: boolean): Promise<ClinicMembership> {
    if (!this.supabase) return this.toggleMembership(membershipId, isActive);
    const { data, error } = await this.supabase
      .from('clinic_memberships')
      .update({ is_active: isActive })
      .eq('id', membershipId)
      .select('*')
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to update membership: ${error.message}`, 500);
    }
    if (!data) {
      throw new DomainError('MEMBERSHIP_NOT_FOUND', 'Clinic membership not found.', 404);
    }
    return data as ClinicMembership;
  }

  async resolveMembershipByEmailAsync(email: string): Promise<ClinicMembership | null> {
    if (!this.supabase) return this.resolveMembershipByEmail(email);
    const clean = email.trim().toLowerCase();
    const { data, error } = await this.supabase
      .from('clinic_memberships')
      .select('*')
      .ilike('email', clean)
      .eq('is_active', true)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to resolve membership: ${error.message}`, 500);
    }
    return (data as ClinicMembership) || null;
  }

  async getSettingsServiceForClinicAsync(clinicId: string): Promise<ClinicSettingsService> {
    const id = clinicId || DEFAULT_CLINIC_ID;
    let svc = this.clinicSettingsMap.get(id);
    if (!svc) {
      const clinic = await this.getClinicAsync(id);
      svc = new ClinicSettingsService(null, { supabase: this.supabase, clinicId: id });
      if (clinic) {
        svc.updateSettings({
          clinic_name: clinic.name,
          reception_phone: clinic.contact_phone,
        });
      }
      this.clinicSettingsMap.set(id, svc);
    }
    if (this.supabase) {
      await svc.syncFromSupabase();
    }
    return svc;
  }

  async upsertPatientFromSupabaseAuth(input: {
    auth_user_id: string;
    email: string;
    full_name?: string;
    phone?: string;
    preferred_language?: SupportedLanguage;
  }): Promise<PatientAccount> {
    if (!this.supabase) {
      throw new DomainError('CONFIG_ERROR', 'Supabase client not configured for auth sync.', 500);
    }
    const cleanEmail = input.email.trim().toLowerCase();
    const { data: byAuth, error: byAuthErr } = await this.supabase
      .from('patient_accounts')
      .select('*')
      .eq('auth_user_id', input.auth_user_id)
      .maybeSingle();
    if (byAuthErr) {
      throw new DomainError('DATABASE_ERROR', `Failed to look up patient account: ${byAuthErr.message}`, 500);
    }
    if (byAuth) {
      return this.mapPatientRow(byAuth as Record<string, unknown>);
    }

    const { data: byEmail, error: byEmailErr } = await this.supabase
      .from('patient_accounts')
      .select('*')
      .ilike('email', cleanEmail)
      .maybeSingle();
    if (byEmailErr) {
      throw new DomainError('DATABASE_ERROR', `Failed to look up patient by email: ${byEmailErr.message}`, 500);
    }
    if (byEmail) {
      const { data: linked, error: linkErr } = await this.supabase
        .from('patient_accounts')
        .update({ auth_user_id: input.auth_user_id, updated_at: new Date().toISOString() })
        .eq('id', (byEmail as { id: string }).id)
        .select('*')
        .single();
      if (linkErr) {
        throw new DomainError('DATABASE_ERROR', `Failed to link patient auth user: ${linkErr.message}`, 500);
      }
      return this.mapPatientRow(linked as Record<string, unknown>);
    }

    const now = new Date().toISOString();
    const newRow = {
      id: crypto.randomUUID(),
      auth_user_id: input.auth_user_id,
      full_name: (input.full_name || cleanEmail.split('@')[0] || 'Patient').trim(),
      email: cleanEmail,
      phone: (input.phone || '').trim(),
      preferred_language: input.preferred_language || 'en',
      notifications_enabled: true,
      created_at: now,
      updated_at: now,
    };
    const { data: created, error: createErr } = await this.supabase
      .from('patient_accounts')
      .insert(newRow)
      .select('*')
      .single();
    if (createErr) {
      throw new DomainError('DATABASE_ERROR', `Failed to create patient account: ${createErr.message}`, 500);
    }
    return this.mapPatientRow(created as Record<string, unknown>);
  }

  async getPatientByAuthUserIdAsync(authUserId: string): Promise<PatientAccount | null> {
    if (!this.supabase) return null;
    const { data, error } = await this.supabase
      .from('patient_accounts')
      .select('*')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to fetch patient account: ${error.message}`, 500);
    }
    return data ? this.mapPatientRow(data as Record<string, unknown>) : null;
  }

  async updatePatientProfileAsync(
    patientId: string,
    patch: Partial<Pick<PatientAccount, 'full_name' | 'phone' | 'preferred_language' | 'notifications_enabled'>>
  ): Promise<PatientAccount> {
    if (!this.supabase) return this.updatePatientProfile(patientId, patch);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.full_name !== undefined) {
      const name = patch.full_name.trim();
      if (name.length < 2) throw new DomainError('INVALID_NAME', 'Full name must be at least 2 characters.');
      updates.full_name = name;
    }
    if (patch.phone !== undefined) {
      if (!isValidPhone(patch.phone)) {
        throw new DomainError('INVALID_PHONE', 'Please enter a valid phone number.');
      }
      updates.phone = patch.phone.trim();
    }
    if (patch.preferred_language !== undefined) {
      updates.preferred_language = patch.preferred_language;
    }
    if (patch.notifications_enabled !== undefined) {
      updates.notifications_enabled = Boolean(patch.notifications_enabled);
    }
    const { data, error } = await this.supabase
      .from('patient_accounts')
      .update(updates)
      .eq('id', patientId)
      .select('*')
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to update patient profile: ${error.message}`, 500);
    }
    if (!data) {
      throw new DomainError('PATIENT_NOT_FOUND', 'Patient account not found.', 404);
    }
    return this.mapPatientRow(data as Record<string, unknown>);
  }

  async countPatientsAsync(): Promise<number> {
    if (!this.supabase) return this.countPatients();
    const { count, error } = await this.supabase
      .from('patient_accounts')
      .select('id', { count: 'exact', head: true });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to count patients: ${error.message}`, 500);
    }
    return count || 0;
  }
}
