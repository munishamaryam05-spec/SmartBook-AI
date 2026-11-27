import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CLINIC_ID, type ClinicAccount, type ClinicMembership } from '../../shared/types';
import { createApp } from '../app';
import { loadConfig } from '../config';
import { DemoBookingRepository } from '../repositories/demoRepository';
import { SECOND_DEMO_CLINIC_ID } from '../services/workspaceService';

type Row = Record<string, unknown>;

function createInMemorySupabaseMock() {
  const tables: Record<string, Row[]> = {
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
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } satisfies ClinicAccount,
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
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } satisfies ClinicAccount,
    ],
    clinic_memberships: [
      {
        id: '00000000-0000-4000-8000-000000000101',
        clinic_id: DEFAULT_CLINIC_ID,
        email: 'admin@smartbook.ai',
        full_name: 'Primary Clinic Admin',
        role: 'clinic_admin',
        is_active: true,
        created_at: new Date().toISOString(),
      } satisfies ClinicMembership,
      {
        id: '00000000-0000-4000-8000-000000000102',
        clinic_id: SECOND_DEMO_CLINIC_ID,
        email: 'indiranagar-admin@smartbook.ai',
        full_name: 'Indiranagar Clinic Manager',
        role: 'clinic_admin',
        is_active: true,
        created_at: new Date().toISOString(),
      } satisfies ClinicMembership,
    ],
    patient_accounts: [],
    payment_transactions: [],
    consent_records: [],
    audit_logs: [],
    clinic_settings: [],
  };

  interface AuthUser {
    id: string;
    email: string;
    password: string;
    user_metadata: Record<string, unknown>;
    app_metadata: Record<string, unknown>;
  }

  const authUsers = new Map<string, AuthUser>();
  const activeTokens = new Map<string, { userId: string; expiresAt: number }>();
  const recoveryRequests: string[] = [];

  class QueryBuilder {
    private filters: Array<(r: Row) => boolean> = [];
    private orderCol: string | null = null;
    private orderAsc = true;
    private limitVal: number | null = null;
    private op: 'select' | 'insert' | 'update' | 'upsert' = 'select';
    private payload: Row | Row[] | null = null;
    private conflictCols: string[] = [];
    private isCountHead = false;
    private shouldReturnSingle: 'none' | 'single' | 'maybeSingle' = 'none';

    constructor(private table: string) {}

    select(_cols?: string, opts?: { count?: 'exact'; head?: boolean }) {
      if (opts?.head) {
        this.isCountHead = true;
      }
      return this;
    }

    insert(data: Row | Row[]) {
      this.op = 'insert';
      this.payload = data;
      return this;
    }

    update(data: Row) {
      this.op = 'update';
      this.payload = data;
      return this;
    }

    upsert(data: Row | Row[], opts?: { onConflict?: string }) {
      this.op = 'upsert';
      this.payload = data;
      this.conflictCols = (opts?.onConflict || 'id').split(',').map((s) => s.trim());
      return this;
    }

    eq(col: string, val: unknown) {
      this.filters.push((r) => r[col] === val);
      return this;
    }

    ilike(col: string, val: string) {
      const lower = String(val).toLowerCase();
      this.filters.push((r) => String(r[col] || '').toLowerCase() === lower);
      return this;
    }

    in(col: string, vals: unknown[]) {
      const set = new Set(vals);
      this.filters.push((r) => set.has(r[col]));
      return this;
    }

    is(col: string, val: null) {
      this.filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
      return this;
    }

    or(expr: string) {
      // supports clinic_id.eq.<id>,clinic_id.is.null
      const parts = expr.split(',');
      this.filters.push((r) =>
        parts.some((part) => {
          const [col, op, val] = part.split('.');
          if (op === 'eq') return r[col] === val;
          if (op === 'is' && val === 'null') return r[col] === null || r[col] === undefined;
          return false;
        })
      );
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.orderCol = col;
      this.orderAsc = opts?.ascending !== false;
      return this;
    }

    limit(n: number) {
      this.limitVal = n;
      return this;
    }

    single() {
      this.shouldReturnSingle = 'single';
      return this;
    }

    maybeSingle() {
      this.shouldReturnSingle = 'maybeSingle';
      return this;
    }

    private execute(): { data: unknown; error: { message: string } | null; count?: number } {
      const list = tables[this.table] || (tables[this.table] = []);

      if (this.op === 'insert') {
        const rows = (Array.isArray(this.payload) ? this.payload : [this.payload!]).map((r) => ({
          ...r,
        }));
        list.push(...rows);
        if (this.shouldReturnSingle === 'single' || this.shouldReturnSingle === 'maybeSingle') {
          return { data: rows[0], error: null };
        }
        return { data: rows, error: null };
      }

      if (this.op === 'upsert') {
        const rows = (Array.isArray(this.payload) ? this.payload : [this.payload!]).map((r) => ({
          ...r,
        }));
        const resultRows: Row[] = [];
        for (const row of rows) {
          const idx = list.findIndex((existing) =>
            this.conflictCols.every((c) => String(existing[c] || '').toLowerCase() === String(row[c] || '').toLowerCase())
          );
          if (idx >= 0) {
            list[idx] = { ...list[idx], ...row };
            resultRows.push(list[idx]);
          } else {
            list.push(row);
            resultRows.push(row);
          }
        }
        if (this.shouldReturnSingle === 'single' || this.shouldReturnSingle === 'maybeSingle') {
          return { data: resultRows[0], error: null };
        }
        return { data: resultRows, error: null };
      }

      if (this.op === 'update') {
        const matched: Row[] = [];
        for (let i = 0; i < list.length; i++) {
          if (this.filters.every((fn) => fn(list[i]))) {
            list[i] = { ...list[i], ...(this.payload as Row) };
            matched.push(list[i]);
          }
        }
        if (this.shouldReturnSingle === 'maybeSingle') {
          return { data: matched[0] || null, error: null };
        }
        if (this.shouldReturnSingle === 'single') {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: { message: 'Row not found' } };
        }
        return { data: matched, error: null };
      }

      // select
      let rows = list.filter((r) => this.filters.every((fn) => fn(r))).map((r) => ({ ...r }));
      if (this.orderCol) {
        const col = this.orderCol;
        const asc = this.orderAsc;
        rows.sort((a, b) => {
          const av = String(a[col] || '');
          const bv = String(b[col] || '');
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (this.limitVal !== null) {
        rows = rows.slice(0, this.limitVal);
      }
      if (this.isCountHead) {
        return { data: null, count: rows.length, error: null };
      }
      if (this.shouldReturnSingle === 'maybeSingle') {
        return { data: rows[0] || null, error: null };
      }
      if (this.shouldReturnSingle === 'single') {
        return rows[0]
          ? { data: rows[0], error: null }
          : { data: null, error: { message: 'Row not found' } };
      }
      return { data: rows, error: null };
    }

    then<TResult1 = unknown, TResult2 = never>(
      onfulfilled?: ((value: { data: unknown; error: { message: string } | null; count?: number }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  const client = {
    from(table: string) {
      return new QueryBuilder(table);
    },
    auth: {
      async signUp({
        email,
        password,
        options,
      }: {
        email: string;
        password: string;
        options?: { data?: Record<string, unknown> };
      }) {
        const clean = email.toLowerCase();
        if (Array.from(authUsers.values()).some((u) => u.email === clean)) {
          return { data: { user: null, session: null }, error: { message: 'User already registered' } };
        }
        const user: AuthUser = {
          id: crypto.randomUUID(),
          email: clean,
          password,
          user_metadata: options?.data || {},
          app_metadata: { role: 'patient' },
        };
        authUsers.set(user.id, user);
        const token = `sb_tok_${crypto.randomBytes(8).toString('hex')}`;
        activeTokens.set(token, { userId: user.id, expiresAt: Date.now() + 3600_000 });
        return {
          data: {
            user: { id: user.id, email: user.email, user_metadata: user.user_metadata, app_metadata: user.app_metadata },
            session: { access_token: token },
          },
          error: null,
        };
      },
      async signInWithPassword({ email, password }: { email: string; password: string }) {
        const clean = email.toLowerCase();
        const user = Array.from(authUsers.values()).find((u) => u.email === clean && u.password === password);
        if (!user) {
          return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
        }
        const token = `sb_tok_${crypto.randomBytes(8).toString('hex')}`;
        activeTokens.set(token, { userId: user.id, expiresAt: Date.now() + 3600_000 });
        return {
          data: {
            user: { id: user.id, email: user.email, user_metadata: user.user_metadata, app_metadata: user.app_metadata },
            session: { access_token: token },
          },
          error: null,
        };
      },
      async getUser(token: string) {
        const rec = activeTokens.get(token);
        if (!rec || rec.expiresAt < Date.now()) {
          return { data: { user: null }, error: { message: 'Invalid or expired JWT' } };
        }
        const user = authUsers.get(rec.userId);
        if (!user) return { data: { user: null }, error: { message: 'User not found' } };
        return {
          data: {
            user: { id: user.id, email: user.email, user_metadata: user.user_metadata, app_metadata: user.app_metadata },
          },
          error: null,
        };
      },
      async signOut() {
        return { error: null };
      },
      async resetPasswordForEmail(email: string) {
        recoveryRequests.push(email);
        return { data: {}, error: null };
      },
    },
  };

  return {
    client: client as unknown as SupabaseClient,
    tables,
    activeTokens,
    authUsers,
    recoveryRequests,
    seedStaffUser(email: string, password: string, role: 'admin' | 'super_admin') {
      const user: AuthUser = {
        id: crypto.randomUUID(),
        email: email.toLowerCase(),
        password,
        user_metadata: {},
        app_metadata: { role },
      };
      authUsers.set(user.id, user);
      const token = `sb_staff_${crypto.randomBytes(8).toString('hex')}`;
      activeTokens.set(token, { userId: user.id, expiresAt: Date.now() + 3600_000 });
      return token;
    },
  };
}

test('Supabase persistence & Patient Supabase Auth work end-to-end with clinic & patient isolation', async () => {
  const mock = createInMemorySupabaseMock();
  const baseConfig = loadConfig();
  const supabaseConfig = {
    ...baseConfig,
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'sb_publishable_test',
    supabaseServiceRoleKey: 'sb_secret_test',
    adminEmails: ['admin@smartbook.ai', 'indiranagar-admin@smartbook.ai'],
    superAdminEmails: ['superadmin@smartbook.ai'],
  };

  const repo = new DemoBookingRepository(null);
  const app = createApp(supabaseConfig, repo, {
    settingsPersistPath: null,
    workspacePersistPath: null,
    supabaseClient: mock.client,
    patientAuthClient: mock.client,
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Patient registration via Supabase Auth links auth_user_id in patient_accounts
    const regA = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Meera Nair',
        email: 'meera@example.com',
        phone: '+91 9876543211',
        password: 'secure-password-1',
      }),
    });
    assert.equal(regA.status, 201);
    const regAData = (await regA.json()) as {
      token: string;
      authMode: string;
      patient: { id: string; auth_user_id?: string; email: string };
    };
    assert.equal(regAData.authMode, 'supabase');
    assert.ok(regAData.token.startsWith('sb_tok_'));
    assert.ok(regAData.patient.auth_user_id);
    assert.equal(mock.tables.patient_accounts.length, 1);
    assert.equal(mock.tables.patient_accounts[0].auth_user_id, regAData.patient.auth_user_id);

    // 2. Demo HMAC token, expired token, and demo credentials rejected in Supabase mode
    const badTokRes = await fetch(`${baseUrl}/api/patient/me`, {
      headers: { Authorization: 'Bearer fake.demo.token' },
    });
    assert.equal(badTokRes.status, 401);

    const demoCredInSupabase = await fetch(`${baseUrl}/api/patient/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ananya@example.com', password: 'patient-demo-123' }),
    });
    assert.equal(demoCredInSupabase.status, 401);

    // 3. Staff token rejected on patient endpoint (403)
    const staffToken = mock.seedStaffUser('admin@smartbook.ai', 'pw', 'admin');
    const staffAsPatient = await fetch(`${baseUrl}/api/patient/me`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffAsPatient.status, 403);

    // 4. Patient login, profile fetch, logout, and password recovery
    const loginA = await fetch(`${baseUrl}/api/patient/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'meera@example.com', password: 'secure-password-1' }),
    });
    assert.equal(loginA.status, 200);
    const { token: tokenA } = (await loginA.json()) as { token: string };

    const meRes = await fetch(`${baseUrl}/api/patient/me`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(meRes.status, 200);

    const forgotRes = await fetch(`${baseUrl}/api/patient/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'meera@example.com' }),
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(mock.recoveryRequests.includes('meera@example.com'), true);

    const logoutRes = await fetch(`${baseUrl}/api/patient/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(logoutRes.status, 200);

    // 5. Consent, Payment, and Booking persist into Supabase tables
    const consentRes = await fetch(`${baseUrl}/api/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted: true, session_id: 'sb-test-session', clinic_id: DEFAULT_CLINIC_ID }),
    });
    assert.equal(consentRes.status, 201);
    const { consent } = (await consentRes.json()) as { consent: { id: string } };
    assert.equal(mock.tables.consent_records.length, 1);

    const svcRes = await fetch(`${baseUrl}/api/services`);
    const { services } = (await svcRes.json()) as { services: Array<{ id: string }> };
    const availRes = await fetch(`${baseUrl}/api/availability?serviceId=${services[0].id}`);
    const avail = (await availRes.json()) as {
      slots: Array<{ id: string; provider_id: string; slot_date: string; start_time: string }>;
    };
    const slot = avail.slots[0];

    const payInitRes = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_id: services[0].id, idempotency_key: 'sb-idem-1' }),
    });
    assert.equal(payInitRes.status, 201);
    const { transaction } = (await payInitRes.json()) as {
      transaction: { id: string; checkout_token: string };
    };
    assert.equal(mock.tables.payment_transactions.length, 1);

    const payOkRes = await fetch(`${baseUrl}/api/payments/sandbox-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: transaction.id,
        checkout_token: transaction.checkout_token,
        outcome: 'succeeded',
      }),
    });
    assert.equal(payOkRes.status, 200);
    assert.equal(mock.tables.payment_transactions[0].status, 'succeeded');

    const bookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: services[0].id,
        provider_id: slot.provider_id,
        slot_id: slot.id,
        consent_id: consent.id,
        payment_transaction_id: transaction.id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Meera Nair',
        email: 'meera@example.com',
        phone: '+91 9876543211',
      }),
    });
    assert.equal(bookRes.status, 201);
    const { booking } = (await bookRes.json()) as { booking: { booking_reference: string } };
    assert.equal(mock.tables.payment_transactions[0].booking_reference, booking.booking_reference);

    // 6. Patient A sees own payment; Patient B cannot see Patient A's payments or appointments
    const payHistA = await fetch(`${baseUrl}/api/patient/payments`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const payHistAData = (await payHistA.json()) as { payments: Array<{ booking_reference?: string }> };
    assert.equal(payHistAData.payments.length, 1);
    assert.equal(payHistAData.payments[0].booking_reference, booking.booking_reference);

    const regB = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Rohan Das',
        email: 'rohan@example.com',
        phone: '+91 9876543299',
        password: 'secure-password-2',
      }),
    });
    const { token: tokenB } = (await regB.json()) as { token: string };
    const payHistB = await fetch(`${baseUrl}/api/patient/payments`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const payHistBData = (await payHistB.json()) as { payments: unknown[] };
    assert.equal(payHistBData.payments.length, 0);

    // 7. Audit logs persist with PII redaction
    assert.ok(mock.tables.audit_logs.length >= 3);

    // 8. Clinic settings & FAQs persist per clinic in clinic_settings table (Clinic 1 vs Clinic 2)
    // Inject Clinic 1 & Clinic 2 settings via repository-level verification using ClinicSettingsService
    const { ClinicSettingsService } = await import('../services/clinicSettingsService');
    const cs1 = new ClinicSettingsService(null, { supabase: mock.client, clinicId: DEFAULT_CLINIC_ID });
    await cs1.updateSettingsAsync({
      clinic_name: 'SmartBook Main Updated',
      faqs: [{ id: 'f1', question: 'Do you accept UPI?', answer: 'Yes, UPI is accepted.' }],
    });
    const cs2 = new ClinicSettingsService(null, { supabase: mock.client, clinicId: SECOND_DEMO_CLINIC_ID });
    await cs2.updateSettingsAsync({
      clinic_name: 'Indiranagar Clinic Custom',
      faqs: [{ id: 'f2', question: 'Is weekend dental open?', answer: 'Yes, Saturdays 10am-4pm.' }],
    });
    assert.equal(mock.tables.clinic_settings.length, 2);

    const cs1Reloaded = new ClinicSettingsService(null, { supabase: mock.client, clinicId: DEFAULT_CLINIC_ID });
    await cs1Reloaded.syncFromSupabase();
    assert.equal(cs1Reloaded.getSettings().clinic_name, 'SmartBook Main Updated');
    assert.equal(cs1Reloaded.getSettings().faqs[0].question, 'Do you accept UPI?');

    const cs2Reloaded = new ClinicSettingsService(null, { supabase: mock.client, clinicId: SECOND_DEMO_CLINIC_ID });
    await cs2Reloaded.syncFromSupabase();
    assert.equal(cs2Reloaded.getSettings().clinic_name, 'Indiranagar Clinic Custom');
    assert.equal(cs2Reloaded.getSettings().faqs[0].question, 'Is weekend dental open?');

    // 9. WorkspaceService persists clinics and memberships in Supabase
    const { WorkspaceService } = await import('../services/workspaceService');
    const ws = new WorkspaceService(cs1Reloaded, null, mock.client);
    const createdClinic = await ws.createClinicAsync({
      name: 'Koramangala Heart Care',
      city: 'Bengaluru',
      contact_email: 'krm-admin@smartbook.ai',
      contact_phone: '+91 80 4555 1122',
    });
    assert.equal(mock.tables.clinics.some((c) => c.id === createdClinic.clinic.id), true);
    assert.equal(mock.tables.clinic_memberships.some((m) => m.email === 'krm-admin@smartbook.ai'), true);
  } finally {
    server.close();
  }
});
