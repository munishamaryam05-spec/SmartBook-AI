import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../config';
import { createApp } from '../app';
import { DemoBookingRepository } from '../repositories/demoRepository';

function createMemoryRepo() {
  return new DemoBookingRepository(null);
}

function createDemoTestConfig() {
  return {
    ...loadConfig(),
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    aiProviderSetting: 'demo' as const,
  };
}

test('Patient Portal enforces strict owner isolation and blocks cross-patient access', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo, {
    settingsPersistPath: null,
    workspacePersistPath: null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. Unauthenticated /api/patient/me rejected
    const unauth = await fetch(`${baseUrl}/api/patient/me`);
    assert.equal(unauth.status, 401);

    // 2. Demo patient Ananya signs in and sees her own booking SB-1001
    const loginA = await fetch(`${baseUrl}/api/patient/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ananya@example.com', password: 'patient-demo-123' }),
    });
    assert.equal(loginA.status, 200);
    const { token: tokenA } = (await loginA.json()) as { token: string };

    const apptsA = (await (
      await fetch(`${baseUrl}/api/patient/appointments`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      })
    ).json()) as { appointments: Array<{ booking_reference: string }> };
    assert.equal(apptsA.appointments.length, 1);
    assert.equal(apptsA.appointments[0].booking_reference, 'SB-1001');

    // 3. Register Patient B -> sees 0 bookings and gets 403 trying to cancel/reschedule SB-1001
    const regB = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Rahul Nair',
        email: 'rahul.portal@example.com',
        phone: '+91 9812345678',
        password: 'secure-pass-123',
      }),
    });
    assert.equal(regB.status, 201);
    const { token: tokenB } = (await regB.json()) as { token: string };

    const apptsB = (await (
      await fetch(`${baseUrl}/api/patient/appointments`, {
        headers: { Authorization: `Bearer ${tokenB}` },
      })
    ).json()) as { appointments: Array<{ booking_reference: string }> };
    assert.equal(apptsB.appointments.length, 0);

    const stealCancel = await fetch(`${baseUrl}/api/patient/appointments/SB-1001/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(stealCancel.status, 403);

    // Patient token cannot access Clinic Admin or Super Admin routes (403)
    const patientToAdmin = await fetch(`${baseUrl}/api/admin/dashboard`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(patientToAdmin.status, 403);

    const patientToSuper = await fetch(`${baseUrl}/api/super-admin/overview`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(patientToSuper.status, 403);

    // Patient A can update own profile preferences
    const patchProfile = await fetch(`${baseUrl}/api/patient/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ preferred_language: 'kn', notifications_enabled: false }),
    });
    assert.equal(patchProfile.status, 200);
    const { patient: updatedA } = (await patchProfile.json()) as {
      patient: { preferred_language: string; notifications_enabled: boolean };
    };
    assert.equal(updatedA.preferred_language, 'kn');
    assert.equal(updatedA.notifications_enabled, false);
  } finally {
    server.close();
  }
});

test('Clinic Admin workspaces are strictly isolated per clinic and Super Admin manages platform clinics', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo, {
    settingsPersistPath: null,
    workspacePersistPath: null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. Clinic 1 Admin login
    const login1 = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    assert.equal(login1.status, 200);
    const { token: token1, clinic_id: clinic1Id } = (await login1.json()) as {
      token: string;
      clinic_id: string;
    };

    // 2. Clinic 2 Admin login (indiranagar-admin@smartbook.ai)
    const login2 = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'indiranagar-admin@smartbook.ai',
        password: config.demoAdminPassword,
      }),
    });
    assert.equal(login2.status, 200);
    const { token: token2, clinic_id: clinic2Id } = (await login2.json()) as {
      token: string;
      clinic_id: string;
    };
    assert.notEqual(clinic1Id, clinic2Id);

    // Clinic 1 sees only Clinic 1 services/bookings; Clinic 2 sees only Indiranagar Dental Exam
    const dash1 = (await (
      await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: { Authorization: `Bearer ${token1}` },
      })
    ).json()) as {
      services: Array<{ id: string; service_name: string }>;
      bookings: Array<{ booking_reference: string }>;
      slots: Array<{ id: string }>;
    };
    assert.equal(
      dash1.services.some((s) => s.service_name === 'Indiranagar Dental Exam'),
      false
    );
    assert.equal(dash1.bookings.some((b) => b.booking_reference === 'SB-1001'), true);

    const dash2 = (await (
      await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: { Authorization: `Bearer ${token2}` },
      })
    ).json()) as {
      services: Array<{ id: string; service_name: string }>;
      bookings: Array<{ booking_reference: string }>;
    };
    assert.equal(dash2.services.length, 1);
    assert.equal(dash2.services[0].service_name, 'Indiranagar Dental Exam');
    assert.equal(dash2.bookings.length, 0);

    // Clinic 2 Admin CANNOT mutate Clinic 1's slot or booking -> 403 CLINIC_ACCESS_DENIED
    const crossSlotMut = await fetch(`${baseUrl}/api/admin/slots/${dash1.slots[0].id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ status: 'blocked' }),
    });
    assert.equal(crossSlotMut.status, 403);

    const crossBookingMut = await fetch(`${baseUrl}/api/admin/bookings/SB-1001`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ status: 'completed' }),
    });
    assert.equal(crossBookingMut.status, 403);

    // Clinic Admin CANNOT access Super Admin routes -> 403
    const adminToSuper = await fetch(`${baseUrl}/api/super-admin/overview`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    assert.equal(adminToSuper.status, 403);

    // 3. Super Admin login & platform governance
    const superLogin = await fetch(`${baseUrl}/api/super-admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: config.demoSuperAdminEmail,
        password: config.demoSuperAdminPassword,
      }),
    });
    assert.equal(superLogin.status, 200);
    const { token: superToken } = (await superLogin.json()) as { token: string };

    const ovRes = await fetch(`${baseUrl}/api/super-admin/overview`, {
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(ovRes.status, 200);
    const ov = (await ovRes.json()) as {
      platformStats: { totalClinics: number; activeClinics: number };
      clinicStats: Array<{ clinic: { id: string } }>;
    };
    assert.equal(ov.platformStats.totalClinics, 2);
    assert.equal(ov.clinicStats.length, 2);

    // Register a new clinic + suspend + reactivate
    const createClinicRes = await fetch(`${baseUrl}/api/super-admin/clinics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
      body: JSON.stringify({
        name: 'Koramangala Ortho Center',
        city: 'Bengaluru',
        contact_email: 'ortho@smartbook.ai',
        contact_phone: '+91 80 4111 2233',
        subscription_plan: 'enterprise',
      }),
    });
    assert.equal(createClinicRes.status, 201);
    const { clinic: newClinic } = (await createClinicRes.json()) as {
      clinic: { id: string; status: string };
    };

    const suspendRes = await fetch(`${baseUrl}/api/super-admin/clinics/${newClinic.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
      body: JSON.stringify({ status: 'suspended', billing_status: 'past_due' }),
    });
    assert.equal(suspendRes.status, 200);
    const { clinic: suspended } = (await suspendRes.json()) as {
      clinic: { status: string; billing_status: string };
    };
    assert.equal(suspended.status, 'suspended');
    assert.equal(suspended.billing_status, 'past_due');

    // 4. Verify Clinic 2 service/provider/slot/booking inherit Clinic 2 clinic_id & stay isolated from Clinic 1
    const c2SvcRes = await fetch(`${baseUrl}/api/admin/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({
        service_name: 'Indiranagar Root Canal',
        description: 'Clinic 2 specialist care',
        duration_minutes: 30,
      }),
    });
    assert.equal(c2SvcRes.status, 201);
    const { service: c2Svc } = (await c2SvcRes.json()) as {
      service: { id: string; clinic_id: string };
    };
    assert.equal(c2Svc.clinic_id, clinic2Id);

    const c2ProvRes = await fetch(`${baseUrl}/api/admin/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({
        provider_name: 'Dr. Kavitha Rao',
        service_id: c2Svc.id,
      }),
    });
    assert.equal(c2ProvRes.status, 201);
    const { provider: c2Prov } = (await c2ProvRes.json()) as {
      provider: { id: string; clinic_id: string };
    };
    assert.equal(c2Prov.clinic_id, clinic2Id);

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const c2SlotRes = await fetch(`${baseUrl}/api/admin/slots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({
        provider_id: c2Prov.id,
        slot_date: tomorrow,
        start_time: '15:00',
        end_time: '15:30',
      }),
    });
    assert.equal(c2SlotRes.status, 201);
    const { slot: c2Slot } = (await c2SlotRes.json()) as { slot: { id: string } };

    const c2BookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: c2Svc.id,
        provider_id: c2Prov.id,
        slot_id: c2Slot.id,
        appointment_date: tomorrow,
        start_time: '15:00',
        full_name: 'Clinic2 Patient',
        email: 'clinic2.patient@example.com',
        phone: '+91 9845098765',
      }),
    });
    assert.equal(c2BookRes.status, 201);
    const { booking: c2Booking } = (await c2BookRes.json()) as {
      booking: { booking_reference: string };
    };
    assert.equal(
      await repo.getEntityClinicId('booking', c2Booking.booking_reference),
      clinic2Id
    );

    // Clinic 1 Admin cannot see or mutate Clinic 2's booking
    const dash1After = (await (
      await fetch(`${baseUrl}/api/admin/dashboard`, {
        headers: { Authorization: `Bearer ${token1}` },
      })
    ).json()) as { bookings: Array<{ booking_reference: string }> };
    assert.equal(
      dash1After.bookings.some((b) => b.booking_reference === c2Booking.booking_reference),
      false
    );
    const c1MutateC2 = await fetch(
      `${baseUrl}/api/admin/bookings/${c2Booking.booking_reference}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
        body: JSON.stringify({ status: 'completed' }),
      }
    );
    assert.equal(c1MutateC2.status, 403);
  } finally {
    server.close();
  }
});
