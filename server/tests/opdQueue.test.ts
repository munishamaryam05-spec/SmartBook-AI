import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CLINIC_ID } from '../../shared/types';
import { createApp } from '../app';
import { loadConfig } from '../config';
import { DemoBookingRepository } from '../repositories/demoRepository';
import { OpdQueueService } from '../services/opdQueueService';
import { SECOND_DEMO_CLINIC_ID } from '../services/workspaceService';

test('Live OPD Queue & Doctor Availability Tracker: check-in, tokens, advancement, isolation, and Demo JSON persistence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartbook-queue-'));
  const queueJsonPath = path.join(tmpDir, 'opd-queue.json');

  const config = {
    ...loadConfig(),
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    aiProviderSetting: 'demo' as const,
  };
  const repo = new DemoBookingRepository(null);
  const app = createApp(config, repo, {
    settingsPersistPath: null,
    workspacePersistPath: null,
    queuePersistPath: queueJsonPath,
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Login Clinic 1 Admin and Clinic 2 Admin
    const admin1Login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    const { token: admin1Token } = (await admin1Login.json()) as { token: string };

    const admin2Login = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'indiranagar-admin@smartbook.ai',
        password: config.demoAdminPassword,
      }),
    });
    const { token: admin2Token } = (await admin2Login.json()) as { token: string };

    // Register Patient A (Ananya already seeded, register Patient 1 and Patient 2 for clean queue)
    const regP1 = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Queue Patient One',
        email: 'qp1@example.com',
        phone: '+91 9876500001',
        password: 'patient-pass-1',
      }),
    });
    const { token: p1Token } = (await regP1.json()) as { token: string };

    const regP2 = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Queue Patient Two',
        email: 'qp2@example.com',
        phone: '+91 9876500002',
        password: 'patient-pass-2',
      }),
    });
    const { token: p2Token } = (await regP2.json()) as { token: string };

    const regP3 = await fetch(`${baseUrl}/api/patient/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Queue Patient Three',
        email: 'qp3@example.com',
        phone: '+91 9876500003',
        password: 'patient-pass-3',
      }),
    });
    const { token: p3Token } = (await regP3.json()) as { token: string };

    // Book 3 appointments for the same doctor & date
    const svcRes = await fetch(`${baseUrl}/api/services`);
    const { services } = (await svcRes.json()) as { services: Array<{ id: string }> };
    const availRes = await fetch(`${baseUrl}/api/availability?serviceId=${services[0].id}`);
    const avail = (await availRes.json()) as {
      slots: Array<{ id: string; provider_id: string; slot_date: string; start_time: string }>;
    };
    const sameDocDateSlots = avail.slots.filter(
      (s) => s.provider_id === avail.slots[0].provider_id && s.slot_date === avail.slots[0].slot_date
    );
    assert.ok(sameDocDateSlots.length >= 3);

    const bookFor = async (name: string, email: string, phone: string, slot: typeof sameDocDateSlots[0]) => {
      const res = await fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: services[0].id,
          provider_id: slot.provider_id,
          slot_id: slot.id,
          appointment_date: slot.slot_date,
          start_time: slot.start_time,
          full_name: name,
          email,
          phone,
        }),
      });
      assert.equal(res.status, 201);
      const data = (await res.json()) as { booking: { booking_reference: string } };
      return data.booking.booking_reference;
    };

    const ref1 = await bookFor('Queue Patient One', 'qp1@example.com', '+91 9876500001', sameDocDateSlots[0]);
    const ref2 = await bookFor('Queue Patient Two', 'qp2@example.com', '+91 9876500002', sameDocDateSlots[1]);
    const ref3 = await bookFor('Queue Patient Three', 'qp3@example.com', '+91 9876500003', sameDocDateSlots[2]);
    const targetDate = sameDocDateSlots[0].slot_date;
    const targetProviderId = sameDocDateSlots[0].provider_id;

    // Doctor is not claimed free before clinic updates consultation status
    const p1PreQueue = await fetch(`${baseUrl}/api/patient/queue`, {
      headers: { Authorization: `Bearer ${p1Token}` },
    });
    const p1PreData = (await p1PreQueue.json()) as {
      queue: Array<{ checked_in: boolean; doctor_status: string }>;
    };
    assert.equal(p1PreData.queue[0].checked_in, false);
    assert.equal(p1PreData.queue[0].doctor_status, 'Awaiting Check-In');

    // Check in all 3 patients -> Q-001, Q-002, Q-003
    const ci1 = await fetch(`${baseUrl}/api/admin/queue/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ booking_reference: ref1 }),
    });
    assert.equal(ci1.status, 201);
    const { entry: e1 } = (await ci1.json()) as { entry: { id: string; queue_token: string } };
    assert.equal(e1.queue_token, 'Q-001');

    // Duplicate check-in prevention
    const ci1Dup = await fetch(`${baseUrl}/api/admin/queue/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ booking_reference: ref1 }),
    });
    assert.equal(ci1Dup.status, 409);

    const ci2 = await fetch(`${baseUrl}/api/admin/queue/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ booking_reference: ref2 }),
    });
    const { entry: e2 } = (await ci2.json()) as { entry: { id: string; queue_token: string } };
    assert.equal(e2.queue_token, 'Q-002');

    const ci3 = await fetch(`${baseUrl}/api/admin/queue/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ booking_reference: ref3 }),
    });
    const { entry: e3 } = (await ci3.json()) as { entry: { id: string; queue_token: string } };
    assert.equal(e3.queue_token, 'Q-003');

    // Clinic 2 cannot mutate Clinic 1's queue entry
    const crossClinic = await fetch(`${baseUrl}/api/admin/queue/${e1.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin2Token}` },
      body: JSON.stringify({ status: 'in_consultation' }),
    });
    assert.equal(crossClinic.status, 403);

    // Patient 3 sees 2 patients ahead, estimated wait > 0, and NO other patient's identity
    const p3QueueRes = await fetch(`${baseUrl}/api/patient/queue`, {
      headers: { Authorization: `Bearer ${p3Token}` },
    });
    const p3QueueText = await p3QueueRes.text();
    assert.equal(p3QueueText.includes('Queue Patient One'), false);
    assert.equal(p3QueueText.includes('qp1@example.com'), false);
    const p3QueueData = JSON.parse(p3QueueText) as {
      queue: Array<{
        queue_token: string;
        patients_ahead: number;
        estimated_wait_minutes: number;
        is_estimate: boolean;
      }>;
    };
    assert.equal(p3QueueData.queue[0].queue_token, 'Q-003');
    assert.equal(p3QueueData.queue[0].patients_ahead, 2);
    assert.ok(p3QueueData.queue[0].estimated_wait_minutes > 0);
    assert.equal(p3QueueData.queue[0].is_estimate, true);

    // Advance queue -> Q-001 enters in_consultation
    const adv1 = await fetch(`${baseUrl}/api/admin/queue/advance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ provider_id: targetProviderId, appointment_date: targetDate }),
    });
    assert.equal(adv1.status, 200);
    const adv1Data = (await adv1.json()) as {
      startedEntry: { queue_token: string; queue_status: string };
    };
    assert.equal(adv1Data.startedEntry.queue_token, 'Q-001');
    assert.equal(adv1Data.startedEntry.queue_status, 'in_consultation');

    // Patient 2 gets turn_approaching notification when 0 waiting patients are ahead
    const p2QueueRes = await fetch(`${baseUrl}/api/patient/queue`, {
      headers: { Authorization: `Bearer ${p2Token}` },
    });
    const p2QueueData = (await p2QueueRes.json()) as {
      queue: Array<{ patients_ahead: number; turn_approaching: boolean }>;
      notifications: Array<{ message: string }>;
    };
    assert.equal(p2QueueData.queue[0].patients_ahead, 0);
    assert.equal(p2QueueData.queue[0].turn_approaching, true);
    assert.equal(p2QueueData.notifications.length, 1);

    // Mark Q-002 as no-show -> excluded from Patient 3's active waiting count
    const ns2 = await fetch(`${baseUrl}/api/admin/queue/${e2.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ status: 'no_show' }),
    });
    assert.equal(ns2.status, 200);

    // Invalid transition from terminal no_show -> waiting rejected (409)
    const invalidTrans = await fetch(`${baseUrl}/api/admin/queue/${e2.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ status: 'waiting' }),
    });
    assert.equal(invalidTrans.status, 409);

    // Advance queue -> Q-001 completed, Q-003 enters in_consultation
    const adv2 = await fetch(`${baseUrl}/api/admin/queue/advance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin1Token}` },
      body: JSON.stringify({ provider_id: targetProviderId, appointment_date: targetDate }),
    });
    assert.equal(adv2.status, 200);
    const adv2Data = (await adv2.json()) as {
      completedEntry: { queue_token: string; queue_status: string };
      startedEntry: { queue_token: string; queue_status: string };
    };
    assert.equal(adv2Data.completedEntry.queue_token, 'Q-001');
    assert.equal(adv2Data.completedEntry.queue_status, 'completed');
    assert.equal(adv2Data.startedEntry.queue_token, 'Q-003');
    assert.equal(adv2Data.startedEntry.queue_status, 'in_consultation');

    // Verify Demo Mode JSON persistence survives reload
    assert.equal(fs.existsSync(queueJsonPath), true);
    const reloadedQueueSvc = new OpdQueueService(queueJsonPath);
    const adminDash = await repo.getAdminDashboard(DEFAULT_CLINIC_ID);
    const reloadedSummaries = await reloadedQueueSvc.getAdminDoctorQueues({
      clinicId: DEFAULT_CLINIC_ID,
      appointmentDate: targetDate,
      providers: adminDash.providers,
      services: adminDash.services,
      bookings: adminDash.bookings,
      providerId: targetProviderId,
    });
    assert.equal(reloadedSummaries[0].completed_count, 1);
    assert.equal(reloadedSummaries[0].no_show_count, 1);
    assert.equal(reloadedSummaries[0].in_consultation_count, 1);
    assert.equal(e3.queue_token, 'Q-003');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OpdQueueService supports Supabase repository persistence compatibility', async () => {
  const rows: Array<Record<string, unknown>> = [];
  const makeBuilder = () => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: Record<string, unknown> | null = null;
    let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
    const b = {
      select: () => b,
      insert: (d: Record<string, unknown>) => {
        op = 'insert';
        payload = d;
        return b;
      },
      update: (d: Record<string, unknown>) => {
        op = 'update';
        payload = d;
        return b;
      },
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return b;
      },
      order: () => b,
      single: () => {
        singleMode = 'single';
        return b;
      },
      maybeSingle: () => {
        singleMode = 'maybeSingle';
        return b;
      },
      then: (resolve: (v: unknown) => void) => {
        if (op === 'insert' && payload) {
          rows.push({ ...payload });
          return Promise.resolve(resolve({ data: payload, error: null }));
        }
        if (op === 'update' && payload) {
          const idx = rows.findIndex((r) => filters.every((f) => f(r)));
          if (idx >= 0) rows[idx] = { ...rows[idx], ...payload };
          return Promise.resolve(resolve({ data: idx >= 0 ? rows[idx] : null, error: null }));
        }
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        if (singleMode === 'maybeSingle') {
          return Promise.resolve(resolve({ data: matched[0] || null, error: null }));
        }
        if (singleMode === 'single') {
          return Promise.resolve(resolve({ data: matched[0] || null, error: null }));
        }
        return Promise.resolve(resolve({ data: matched, error: null }));
      },
    };
    return b;
  };
  const mockSupabase = { from: () => makeBuilder() } as unknown as SupabaseClient;

  const svc = new OpdQueueService(null, mockSupabase);
  const repo = new DemoBookingRepository(null);
  const dash = await repo.getAdminDashboard(SECOND_DEMO_CLINIC_ID);
  const slot = dash.slots[0];
  const booking = await repo.createBooking({
    service_id: dash.services[0].id,
    provider_id: dash.providers[0].id,
    slot_id: slot.id,
    appointment_date: slot.slot_date,
    start_time: slot.start_time,
    full_name: 'Supabase Queue Patient',
    email: 'sbq@example.com',
    phone: '+91 9876543210',
  });

  const entry = await svc.checkInPatient(booking);
  assert.equal(entry.queue_token, 'Q-001');
  assert.equal(rows.length, 1);

  const updated = await svc.updateQueueStatus(SECOND_DEMO_CLINIC_ID, entry.id, 'in_consultation');
  assert.equal(updated.queue_status, 'in_consultation');
  assert.equal(rows[0].queue_status, 'in_consultation');
});
