import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../config';
import { createApp } from '../app';
import { addDaysIso, getTodayIso } from '../lib/time';
import { DemoBookingRepository } from '../repositories/demoRepository';
import { AdapterRegistry } from '../integrations/registry';
import { executeToolCall } from '../ai/tools';
import { handleChatTurn } from '../ai/orchestrator';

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

test('Common integration layer supports LocalClinic, GoogleCalendar, and FHIR R4 adapters end-to-end', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const registry = new AdapterRegistry(repo, config);
  const tomorrow = addDaysIso(getTodayIso(), 1);

  assert.equal(registry.listAdapters().length, 3);

  for (const adapterId of ['google-calendar', 'fhir-rest'] as const) {
    const adapter = registry.getAdapter(adapterId);
    const { services } = await adapter.listServices();
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;

    const avail = await adapter.getAvailableSlots({ serviceId: dental.id, date: tomorrow });
    assert.ok(avail.slots.length > 0, `Expected open slots on ${adapterId}`);
    const slot = avail.slots[0];

    const patient = await adapter.findOrCreatePatient({
      full_name: 'Kiran Shetty',
      email: 'kiran@example.com',
      phone: '+91 9876543219',
    });
    assert.equal(patient.created, true);

    const hold = await adapter.holdSlot({
      slot_id: slot.slot_id,
      provider_id: slot.provider_id,
      service_id: slot.service_id,
      appointment_date: slot.slot_date,
      start_time: slot.start_time,
    });
    assert.equal(hold.status, 'active');

    // Held slot must not show as available while hold is active
    const duringHoldAvail = await adapter.getAvailableSlots({
      serviceId: dental.id,
      date: tomorrow,
      providerId: slot.provider_id,
    });
    assert.equal(
      duringHoldAvail.slots.some((s) => s.start_time === slot.start_time),
      false
    );

    const booked = await adapter.confirmBooking({
      service_id: slot.service_id,
      provider_id: slot.provider_id,
      slot_id: slot.slot_id,
      hold_id: hold.id,
      appointment_date: slot.slot_date,
      start_time: slot.start_time,
      full_name: 'Kiran Shetty',
      email: 'kiran@example.com',
      phone: '+91 9876543219',
    });
    assert.equal(booked.status, 'confirmed');

    const lookedUp = await adapter.lookupBookings({ bookingReference: booked.booking_reference });
    assert.equal(lookedUp.length, 1);

    const secondSlot = duringHoldAvail.slots[0];
    const rescheduled = await adapter.rescheduleBooking({
      booking_reference: booked.booking_reference,
      appointment_date: secondSlot.slot_date,
      start_time: secondSlot.start_time,
      provider_id: secondSlot.provider_id,
      slot_id: secondSlot.slot_id,
    });
    assert.equal(rescheduled.start_time, secondSlot.start_time);

    const cancelled = await adapter.cancelBooking(booked.booking_reference);
    assert.equal(cancelled.status, 'cancelled');
  }

  // Verify AI tool execution routes through ClinicIntegrationAdapter (e.g., fhir-rest)
  const fhirAdapter = registry.getAdapter('fhir-rest');
  const toolServices = (await executeToolCall(fhirAdapter, 'list_services', {})) as {
    services: Array<{ id: string; service_name: string }>;
  };
  assert.ok(toolServices.services.length > 0);

  // Verify chat turn works seamlessly with non-local adapterId
  const chatTurn = await handleChatTurn(
    config,
    repo,
    {
      adapterId: 'google-calendar',
      messages: [{ role: 'user', content: 'Book Dental Checkup tomorrow' }],
    },
    registry
  );
  assert.equal(chatTurn.context.adapter_id, 'google-calendar');
  assert.ok((chatTurn.suggestedSlots?.length || 0) > 0);
});

test('HTTP /api/adapters lists registered integration adapters', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const res = await fetch(`http://localhost:${port}/api/adapters`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as { adapters: Array<{ id: string }> };
    assert.deepEqual(
      data.adapters.map((a) => a.id),
      ['local-clinic', 'google-calendar', 'fhir-rest']
    );
  } finally {
    server.close();
  }
});

test('Temporary slot holds prevent concurrent double-booking and auto-expire safely', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const svcRes = await fetch(`${baseUrl}/api/services`);
    const { services } = (await svcRes.json()) as { services: Array<{ id: string; service_name: string }> };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;

    const availRes = await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`);
    const availData = (await availRes.json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    const slot = availData.slots[0];

    // 1. Concurrent hold race: only one succeeds, second gets 409
    const holdPayload = {
      slot_id: slot.slot_id,
      provider_id: slot.provider_id,
      service_id: slot.service_id,
      appointment_date: slot.slot_date,
      start_time: slot.start_time,
      ttl_seconds: 1,
    };

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/slots/hold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(holdPayload),
      }),
      fetch(`${baseUrl}/api/slots/hold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(holdPayload),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const winnerBody = (await (r1.status === 201 ? r1 : r2).json()) as { hold: { id: string } };
    const holdId = winnerBody.hold.id;

    // 2. Direct booking without matching hold_id must be blocked while hold is active
    const stealRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...holdPayload,
        full_name: 'Intruder Patient',
        email: 'intruder@example.com',
        phone: '+91 9811111111',
      }),
    });
    assert.equal(stealRes.status, 409);

    // 3. Wait for TTL expiry (1.1s) -> confirming expired hold is rejected & slot returns to available
    await new Promise((r) => setTimeout(r, 1100));

    const expiredBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...holdPayload,
        hold_id: holdId,
        full_name: 'Late Patient',
        email: 'late@example.com',
        phone: '+91 9822222222',
      }),
    });
    assert.equal(expiredBookRes.status, 409);
    const expiredErr = (await expiredBookRes.json()) as { code: string };
    assert.equal(expiredErr.code, 'HOLD_EXPIRED');

    // Slot is open again after expiry
    const postExpiryAvail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as { slots: Array<{ slot_id: string }> };
    assert.equal(
      postExpiryAvail.slots.some((s) => s.slot_id === slot.slot_id),
      true
    );

    // 4. Create fresh hold and manually release via DELETE -> immediately available
    const hold2Res = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...holdPayload, ttl_seconds: 120 }),
    });
    assert.equal(hold2Res.status, 201);
    const hold2Data = (await hold2Res.json()) as { hold: { id: string } };

    const relRes = await fetch(`${baseUrl}/api/slots/hold/${hold2Data.hold.id}`, {
      method: 'DELETE',
    });
    assert.equal(relRes.status, 200);

    // Confirming with released hold returns 409 HOLD_RELEASED
    const relBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...holdPayload,
        hold_id: hold2Data.hold.id,
        full_name: 'Released Patient',
        email: 'released@example.com',
        phone: '+91 9833333333',
      }),
    });
    assert.equal(relBookRes.status, 409);
    const relErr = (await relBookRes.json()) as { code: string };
    assert.equal(relErr.code, 'HOLD_RELEASED');
  } finally {
    server.close();
  }
});

test('OTP verification handles test-mode delivery, retry lockout with hold release, and signed confirmation token', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const { services } = (await (await fetch(`${baseUrl}/api/services`)).json()) as {
      services: Array<{ id: string; service_name: string }>;
    };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;
    const avail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    const slot = avail.slots[0];

    // 1. Place temporary hold and request OTP
    const holdRes = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot_id: slot.slot_id,
        provider_id: slot.provider_id,
        service_id: slot.service_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        ttl_seconds: 120,
      }),
    });
    assert.equal(holdRes.status, 201);
    const { hold } = (await holdRes.json()) as { hold: { id: string } };

    const otpReq1 = await fetch(`${baseUrl}/api/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '+91 9876501234',
        hold_id: hold.id,
        channel: 'whatsapp',
      }),
    });
    assert.equal(otpReq1.status, 201);
    const challenge1 = (await otpReq1.json()) as {
      challenge_id: string;
      destination_masked: string;
      test_otp: string;
      mode: string;
    };
    assert.equal(challenge1.mode, 'test');
    assert.match(challenge1.test_otp, /^\d{6}$/);
    assert.equal(challenge1.destination_masked.endsWith('1234'), true);

    const wrongOtp = challenge1.test_otp === '000000' ? '999999' : '000000';

    // Attempt 1 & 2 wrong
    for (const expectedStatus of [401, 401]) {
      const bad = await fetch(`${baseUrl}/api/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge1.challenge_id, otp: wrongOtp }),
      });
      assert.equal(bad.status, expectedStatus);
    }

    // Attempt 3 wrong -> 429 lockout AND held slot automatically released!
    const lockedRes = await fetch(`${baseUrl}/api/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id: challenge1.challenge_id, otp: wrongOtp }),
    });
    assert.equal(lockedRes.status, 429);

    const holdAfterLock = await repo.getHold(hold.id);
    assert.equal(holdAfterLock?.status, 'released');

    // 2. Fresh hold + correct OTP -> verified token allows booking; tampered token fails 401
    const hold2Res = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot_id: slot.slot_id,
        provider_id: slot.provider_id,
        service_id: slot.service_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        ttl_seconds: 120,
      }),
    });
    const { hold: hold2 } = (await hold2Res.json()) as { hold: { id: string } };

    const otpReq2 = await fetch(`${baseUrl}/api/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+91 9876501234', hold_id: hold2.id }),
    });
    const challenge2 = (await otpReq2.json()) as { challenge_id: string; test_otp: string };

    const verifyOk = await fetch(`${baseUrl}/api/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id: challenge2.challenge_id, otp: challenge2.test_otp }),
    });
    assert.equal(verifyOk.status, 200);
    const { verification_token } = (await verifyOk.json()) as {
      verified: boolean;
      verification_token: string;
    };

    // Tampered token rejected
    const tamperedRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot.service_id,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
        hold_id: hold2.id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Meena Patel',
        email: 'meena@example.com',
        phone: '+91 9876501234',
        require_otp: true,
        otp_verification_token: `${verification_token}tampered`,
      }),
    });
    assert.equal(tamperedRes.status, 401);

    // Valid token confirms appointment
    const bookOk = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot.service_id,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
        hold_id: hold2.id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Meena Patel',
        email: 'meena@example.com',
        phone: '+91 9876501234',
        require_otp: true,
        otp_verification_token: verification_token,
      }),
    });
    assert.equal(bookOk.status, 201);
  } finally {
    server.close();
  }
});

test('Payment sandbox enforces backend HMAC/webhook verification, releases holds on failure/timeout, and prevents duplicate confirmations', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const { services } = (await (await fetch(`${baseUrl}/api/services`)).json()) as {
      services: Array<{ id: string; service_name: string; fee_inr?: number }>;
    };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;
    const avail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    const slot1 = avail.slots[0];
    const slot2 = avail.slots[1];

    // 1. Initiate payment for hold1 and test tampered signature + timeout hold release
    const hold1Res = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot_id: slot1.slot_id,
        provider_id: slot1.provider_id,
        service_id: slot1.service_id,
        appointment_date: slot1.slot_date,
        start_time: slot1.start_time,
      }),
    });
    const { hold: hold1 } = (await hold1Res.json()) as { hold: { id: string } };

    const init1Res = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot1.service_id,
        hold_id: hold1.id,
        idempotency_key: 'idem-key-001',
      }),
    });
    assert.equal(init1Res.status, 201);
    const init1 = (await init1Res.json()) as {
      transaction: { id: string; order_id: string; amount_inr: number; checkout_token: string };
    };
    assert.equal(init1.transaction.amount_inr, 500);

    // Same idempotency_key returns existing order instead of creating duplicate
    const init1DupRes = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot1.service_id,
        hold_id: hold1.id,
        idempotency_key: 'idem-key-001',
      }),
    });
    assert.equal(init1DupRes.status, 200);
    const init1Dup = (await init1DupRes.json()) as { transaction: { id: string }; reused: boolean };
    assert.equal(init1Dup.reused, true);
    assert.equal(init1Dup.transaction.id, init1.transaction.id);

    // Tampered frontend signature MUST reject (401)
    const fakeVerifyRes = await fetch(`${baseUrl}/api/payments/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: init1.transaction.id,
        order_id: init1.transaction.order_id,
        payment_id: 'pay_fake_001',
        signature: 'deadbeef',
      }),
    });
    assert.equal(fakeVerifyRes.status, 401);

    // Booking with unverified/failed payment rejected (402)
    const unpaidBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot1.service_id,
        provider_id: slot1.provider_id,
        slot_id: slot1.slot_id,
        hold_id: hold1.id,
        appointment_date: slot1.slot_date,
        start_time: slot1.start_time,
        full_name: 'Vikram Nair',
        email: 'vikram@example.com',
        phone: '+91 9845001122',
        require_payment: true,
        payment_transaction_id: init1.transaction.id,
      }),
    });
    assert.equal(unpaidBookRes.status, 402);

    // Timeout via sandbox checkout releases hold1 automatically
    const timeoutRes = await fetch(`${baseUrl}/api/payments/sandbox-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: init1.transaction.id,
        checkout_token: init1.transaction.checkout_token,
        outcome: 'timeout',
      }),
    });
    assert.equal(timeoutRes.status, 200);
    const timeoutData = (await timeoutRes.json()) as {
      transaction: { status: string };
      hold_released: boolean;
    };
    assert.equal(timeoutData.transaction.status, 'timeout');
    assert.equal(timeoutData.hold_released, true);
    assert.equal((await repo.getHold(hold1.id))?.status, 'released');

    // 2. Webhook verification rejects tampered signature & confirms captured payment for slot2
    const hold2Res = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot_id: slot2.slot_id,
        provider_id: slot2.provider_id,
        service_id: slot2.service_id,
        appointment_date: slot2.slot_date,
        start_time: slot2.start_time,
      }),
    });
    const { hold: hold2 } = (await hold2Res.json()) as { hold: { id: string } };

    const init2Res = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_id: slot2.service_id, hold_id: hold2.id }),
    });
    const init2 = (await init2Res.json()) as {
      transaction: { id: string; order_id: string; checkout_token: string };
    };

    const badWhRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': 'invalid-hmac',
      },
      body: JSON.stringify({ event: 'payment.captured', order_id: init2.transaction.order_id }),
    });
    assert.equal(badWhRes.status, 401);

    // Complete sandbox payment & confirm booking
    const payOkRes = await fetch(`${baseUrl}/api/payments/sandbox-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: init2.transaction.id,
        checkout_token: init2.transaction.checkout_token,
        outcome: 'succeeded',
      }),
    });
    assert.equal(payOkRes.status, 200);

    const bookPaidRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot2.service_id,
        provider_id: slot2.provider_id,
        slot_id: slot2.slot_id,
        hold_id: hold2.id,
        appointment_date: slot2.slot_date,
        start_time: slot2.start_time,
        full_name: 'Sonia Rao',
        email: 'sonia@example.com',
        phone: '+91 9845003344',
        require_payment: true,
        payment_transaction_id: init2.transaction.id,
      }),
    });
    assert.equal(bookPaidRes.status, 201);

    // Replay same payment_transaction_id on another booking must fail with 409 DUPLICATE_PAYMENT
    const slot3 = avail.slots[2];
    const replayRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot3.service_id,
        provider_id: slot3.provider_id,
        slot_id: slot3.slot_id,
        appointment_date: slot3.slot_date,
        start_time: slot3.start_time,
        full_name: 'Sonia Rao',
        email: 'sonia@example.com',
        phone: '+91 9845003344',
        require_payment: true,
        payment_transaction_id: init2.transaction.id,
      }),
    });
    assert.equal(replayRes.status, 409);
  } finally {
    server.close();
  }
});

test('DPDP explicit consent, PII-redacted admin audit logs, and AI staff handover guardrail work end-to-end', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const { services } = (await (await fetch(`${baseUrl}/api/services`)).json()) as {
      services: Array<{ id: string; service_name: string }>;
    };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;
    const avail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    const slot = avail.slots[0];

    // 1. Declining consent is rejected with 400 CONSENT_REQUIRED
    const noConsentRes = await fetch(`${baseUrl}/api/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted: false }),
    });
    assert.equal(noConsentRes.status, 400);

    // 2. Booking requiring consent fails without consent_id
    const missingConsentBook = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot.service_id,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Aditi Rao',
        email: 'aditi@example.com',
        phone: '+91 9845007788',
        require_consent: true,
      }),
    });
    assert.equal(missingConsentBook.status, 400);
    const missingErr = (await missingConsentBook.json()) as { code: string };
    assert.equal(missingErr.code, 'CONSENT_REQUIRED');

    // 3. Grant explicit consent, request OTP, and confirm booking
    const consentRes = await fetch(`${baseUrl}/api/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted: true, locale: 'en' }),
    });
    assert.equal(consentRes.status, 201);
    const { consent } = (await consentRes.json()) as {
      consent: { id: string; accepted: boolean; recorded_at: string };
    };
    assert.equal(consent.accepted, true);
    assert.ok(consent.recorded_at);

    const otpRes = await fetch(`${baseUrl}/api/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+91 9845007788' }),
    });
    const otpData = (await otpRes.json()) as { test_otp: string };

    const bookedRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot.service_id,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
        consent_id: consent.id,
        require_consent: true,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Aditi Rao',
        email: 'aditi@example.com',
        phone: '+91 9845007788',
      }),
    });
    assert.equal(bookedRes.status, 201);

    // 4. Audit logs require admin auth and NEVER expose OTP values or raw PII
    const unauthLogs = await fetch(`${baseUrl}/api/admin/audit-logs`);
    assert.equal(unauthLogs.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    const { token } = (await loginRes.json()) as { token: string };

    const logsRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logsRes.status, 200);
    const logsText = await logsRes.text();
    const { logs } = JSON.parse(logsText) as {
      logs: Array<{ event_type: string }>;
    };
    assert.equal(logs.some((l) => l.event_type === 'consent_recorded'), true);
    assert.equal(logs.some((l) => l.event_type === 'otp_requested'), true);
    assert.equal(logs.some((l) => l.event_type === 'booking_created'), true);
    assert.equal(logsText.includes(otpData.test_otp), false);
    assert.equal(logsText.includes('aditi@example.com'), false);
    assert.equal(logsText.includes('9845007788'), false);

    // 5. Staff handover guardrail triggers on uncertain/human-escalation request
    const handoverRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'I have an insurance claim and want to talk to a receptionist' }],
        language: 'en',
      }),
    });
    assert.equal(handoverRes.status, 200);
    const handoverData = (await handoverRes.json()) as {
      handoverRecommended?: boolean;
      reply: string;
    };
    assert.equal(handoverData.handoverRecommended, true);
    assert.match(handoverData.reply, /reception desk/i);
  } finally {
    server.close();
  }
});

test('Embeddable widget assets serve safely without secrets and complete full Hold -> Consent -> OTP -> Payment -> Confirm flow', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const widgetRes = await fetch(`${baseUrl}/widget.js`);
    assert.equal(widgetRes.status, 200);
    const widgetJs = await widgetRes.text();
    assert.match(widgetJs, /attachShadow/);
    assert.match(widgetJs, /SmartBookWidget/);
    assert.equal(widgetJs.includes('SUPABASE_SERVICE_ROLE_KEY'), false);
    assert.equal(widgetJs.includes('RAZORPAY_KEY_SECRET'), false);
    assert.equal(widgetJs.includes('OTP_SECRET'), false);

    const demoRes = await fetch(`${baseUrl}/clinic-embed-demo.html`);
    assert.equal(demoRes.status, 200);
    const demoHtml = await demoRes.text();
    assert.match(demoHtml, /\/widget\.js/);
    assert.match(demoHtml, /Bengaluru Dental/);

    // Complete guided widget API workflow end-to-end
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const { services } = (await (await fetch(`${baseUrl}/api/services`)).json()) as {
      services: Array<{ id: string; service_name: string }>;
    };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;
    const { slots } = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    const slot = slots[0];

    const holdRes = await fetch(`${baseUrl}/api/slots/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot_id: slot.slot_id,
        provider_id: slot.provider_id,
        service_id: slot.service_id,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
      }),
    });
    assert.equal(holdRes.status, 201);
    const { hold } = (await holdRes.json()) as { hold: { id: string } };

    const consentRes = await fetch(`${baseUrl}/api/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted: true, locale: 'en' }),
    });
    assert.equal(consentRes.status, 201);
    const { consent } = (await consentRes.json()) as { consent: { id: string } };

    const otpReq = await fetch(`${baseUrl}/api/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+91 9876543211', hold_id: hold.id }),
    });
    const challenge = (await otpReq.json()) as { challenge_id: string; test_otp: string };
    const otpVer = await fetch(`${baseUrl}/api/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_id: challenge.challenge_id, otp: challenge.test_otp }),
    });
    const { verification_token } = (await otpVer.json()) as { verification_token: string };

    const payInit = await fetch(`${baseUrl}/api/payments/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_id: slot.service_id, hold_id: hold.id }),
    });
    const { transaction } = (await payInit.json()) as {
      transaction: { id: string; checkout_token: string };
    };
    const payDone = await fetch(`${baseUrl}/api/payments/sandbox-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: transaction.id,
        checkout_token: transaction.checkout_token,
        outcome: 'succeeded',
      }),
    });
    assert.equal(payDone.status, 200);

    const bookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: slot.service_id,
        provider_id: slot.provider_id,
        slot_id: slot.slot_id,
        hold_id: hold.id,
        consent_id: consent.id,
        otp_verification_token: verification_token,
        payment_transaction_id: transaction.id,
        require_consent: true,
        require_otp: true,
        require_payment: true,
        appointment_date: slot.slot_date,
        start_time: slot.start_time,
        full_name: 'Widget Patient',
        email: 'widget@example.com',
        phone: '+91 9876543211',
      }),
    });
    assert.equal(bookRes.status, 201);
    const { booking } = (await bookRes.json()) as { booking: { booking_reference: string } };
    assert.match(booking.booking_reference, /^SB-/);
  } finally {
    server.close();
  }
});

test('Clinic onboarding, booking policies, adapter connection diagnostics, and CORS production rules work cleanly', async () => {
  const repo = createMemoryRepo();
  const config = {
    ...createDemoTestConfig(),
    corsOrigins: ['https://clinic.example.com'],
  };
  const app = createApp(config, repo, { settingsPersistPath: null });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. CORS allows configured origin and blocks disallowed origin
    const allowedOriginRes = await fetch(`${baseUrl}/api/clinic/settings`, {
      headers: { Origin: 'https://clinic.example.com' },
    });
    assert.equal(allowedOriginRes.status, 200);
    assert.equal(
      allowedOriginRes.headers.get('access-control-allow-origin'),
      'https://clinic.example.com'
    );

    const blockedOriginRes = await fetch(`${baseUrl}/api/clinic/settings`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedOriginRes.status, 403);

    // 2. Admin login + settings validation & persistence + adapter diagnostics
    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    const { token } = (await loginRes.json()) as { token: string };

    // Invalid hex color rejected
    const badColorRes = await fetch(`${baseUrl}/api/admin/clinic/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ primary_color: 'javascript:alert(1)' }),
    });
    assert.equal(badColorRes.status, 400);

    // Configure clinic branding, holiday, fee, and cancellation policy
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const dayAfter = addDaysIso(getTodayIso(), 2);
    const patchRes = await fetch(`${baseUrl}/api/admin/clinic/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clinic_name: 'Namma Health Clinic',
        primary_color: '#1d4ed8',
        default_fee_inr: 750,
        holiday_dates: [tomorrow],
        allow_cancellation: false,
        require_payment_before_confirm: true,
      }),
    });
    assert.equal(patchRes.status, 200);

    // Public settings reflect branding without exposing secrets
    const pubSettingsRes = await fetch(`${baseUrl}/api/clinic/settings`);
    const pubSettingsText = await pubSettingsRes.text();
    const pubData = JSON.parse(pubSettingsText) as {
      settings: { clinic_name: string; primary_color: string };
    };
    assert.equal(pubData.settings.clinic_name, 'Namma Health Clinic');
    assert.equal(pubData.settings.primary_color, '#1d4ed8');
    assert.equal(pubSettingsText.includes('razorpayKeySecret'), false);

    // Test connection diagnostics for local, google-calendar, fhir-rest
    for (const adapterId of ['local-clinic', 'google-calendar', 'fhir-rest'] as const) {
      const diagRes = await fetch(`${baseUrl}/api/admin/integrations/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ adapter_id: adapterId }),
      });
      assert.equal(diagRes.status, 200);
      const { result } = (await diagRes.json()) as {
        result: { adapter_id: string; status: string };
      };
      assert.equal(result.adapter_id, adapterId);
    }

    // 3. Holiday blocks availability & booking on tomorrow
    const { services } = (await (await fetch(`${baseUrl}/api/services`)).json()) as {
      services: Array<{ id: string; service_name: string; fee_inr?: number }>;
    };
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;

    const holidayAvail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`)
    ).json()) as { slots: unknown[]; message?: string };
    assert.equal(holidayAvail.slots.length, 0);
    assert.match(holidayAvail.message || '', /holiday/i);

    // Day after tomorrow is open, and online booking enforces require_payment_before_confirm (402)
    const openAvail = (await (
      await fetch(`${baseUrl}/api/availability?serviceId=${dental.id}&date=${dayAfter}`)
    ).json()) as {
      slots: Array<{
        slot_id: string;
        provider_id: string;
        service_id: string;
        slot_date: string;
        start_time: string;
      }>;
    };
    assert.ok(openAvail.slots.length > 0);
    const openSlot = openAvail.slots[0];

    const unpaidOnline = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: openSlot.service_id,
        provider_id: openSlot.provider_id,
        slot_id: openSlot.slot_id,
        appointment_date: openSlot.slot_date,
        start_time: openSlot.start_time,
        full_name: 'Online Patient',
        email: 'online@example.com',
        phone: '+91 9845009999',
      }),
    });
    assert.equal(unpaidOnline.status, 402);

    // Receptionist walk-in override still works cleanly
    const walkInOk = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: openSlot.service_id,
        provider_id: openSlot.provider_id,
        slot_id: openSlot.slot_id,
        appointment_date: openSlot.slot_date,
        start_time: openSlot.start_time,
        full_name: 'WalkIn Patient',
        email: 'walkin@example.com',
        phone: '+91 9845008888',
        is_walk_in: true,
      }),
    });
    assert.equal(walkInOk.status, 201);
    const { booking: walkInBooking } = (await walkInOk.json()) as {
      booking: { booking_reference: string };
    };

    // Self-service cancellation blocked when allow_cancellation=false
    const cancelBlocked = await fetch(
      `${baseUrl}/api/bookings/${walkInBooking.booking_reference}/cancel`,
      { method: 'POST' }
    );
    assert.equal(cancelBlocked.status, 403);
  } finally {
    server.close();
  }
});

test('Clinic FAQ CRUD, FAQ-before-handover AI matching, safety guardrails, and Chat OTP + Payment verification work end-to-end', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo, { settingsPersistPath: null });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    const { token } = (await loginRes.json()) as { token: string };

    // 1. Add custom FAQ and enable OTP + Payment requirements for chat
    const saveFaqRes = await fetch(`${baseUrl}/api/admin/clinic/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        require_otp_before_confirm: true,
        require_payment_before_confirm: true,
        faqs: [
          {
            id: 'faq-ins',
            question: 'Do you accept Star Health cashless insurance?',
            answer: 'Yes, Star Health cashless claims are accepted at the reception desk.',
          },
          {
            id: 'faq-chest-bait',
            question: 'What if I have chest pain?',
            answer: 'This bait FAQ must never override emergency escalation.',
          },
        ],
      }),
    });
    assert.equal(saveFaqRes.status, 200);

    // 2. FAQ answers clinic question before falling back to staff handover
    const faqChat = (await (
      await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'Do you accept Star Health insurance?' }],
          language: 'en',
        }),
      })
    ).json()) as { reply: string; handoverRecommended?: boolean };
    assert.match(faqChat.reply, /Star Health cashless/i);
    assert.notEqual(faqChat.handoverRecommended, true);

    // 3. Emergency guardrail MUST still take precedence over any FAQ
    const emergencyChat = (await (
      await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'I have severe chest pain right now' }],
          language: 'en',
        }),
      })
    ).json()) as { reply: string };
    assert.match(emergencyChat.reply, /108|112/);

    // 4. Chat booking with OTP + Payment required:
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const step1 = (await (
      await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: `Book Dental Checkup on ${tomorrow}` }],
          language: 'en',
        }),
      })
    ).json()) as {
      context: Record<string, unknown>;
      suggestedSlots: Array<{ slot_id: string; provider_id: string; service_id: string; slot_date: string; start_time: string }>;
    };
    const slot = step1.suggestedSlots[0];

    const step2 = (await (
      await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [],
          context: step1.context,
          action: { type: 'select_slot', slot },
        }),
      })
    ).json()) as {
      context: { active_hold?: { id: string } };
      policyRequirements?: { requireOtp: boolean; requirePayment: boolean };
    };
    assert.equal(step2.policyRequirements?.requireOtp, true);
    assert.equal(step2.policyRequirements?.requirePayment, true);
    const holdId = step2.context.active_hold!.id;

    const step3 = (await (
      await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'Asha Menon, asha@example.com, 9876543218' }],
          context: step2.context,
        }),
      })
    ).json()) as { context: Record<string, unknown>; pendingConfirmation?: { type: string } };
    assert.equal(step3.pendingConfirmation?.type, 'create_booking');

    // Confirm without OTP -> 401 OTP_REQUIRED
    const noOtpRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [],
        context: step3.context,
        action: { type: 'confirm_pending' },
      }),
    });
    assert.equal(noOtpRes.status, 401);

    // Verify OTP
    const otpReq = (await (
      await fetch(`${baseUrl}/api/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '9876543218', hold_id: holdId }),
      })
    ).json()) as { challenge_id: string; test_otp: string };
    const otpVer = (await (
      await fetch(`${baseUrl}/api/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge_id: otpReq.challenge_id, otp: otpReq.test_otp }),
      })
    ).json()) as { verification_token: string };

    const ctxWithOtp = { ...step3.context, otp_verification_token: otpVer.verification_token };

    // Confirm with OTP but without Payment -> 402 PAYMENT_REQUIRED
    const noPayRes = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [],
        context: ctxWithOtp,
        action: { type: 'confirm_pending' },
      }),
    });
    assert.equal(noPayRes.status, 402);

    // Initiate & complete sandbox payment
    const payInit = (await (
      await fetch(`${baseUrl}/api/payments/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_id: slot.service_id, hold_id: holdId }),
      })
    ).json()) as { transaction: { id: string; checkout_token: string } };

    const payOk = await fetch(`${baseUrl}/api/payments/sandbox-checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction_id: payInit.transaction.id,
        checkout_token: payInit.transaction.checkout_token,
        outcome: 'succeeded',
      }),
    });
    assert.equal(payOk.status, 200);

    const ctxReady = { ...ctxWithOtp, payment_transaction_id: payInit.transaction.id };
    const finalConfirm = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [],
        context: ctxReady,
        action: { type: 'confirm_pending' },
      }),
    });
    assert.equal(finalConfirm.status, 200);
    const finalData = (await finalConfirm.json()) as {
      bookingResult?: { booking_reference: string; status: string };
    };
    assert.match(finalData.bookingResult?.booking_reference || '', /^SB-/);
    assert.equal(finalData.bookingResult?.status, 'confirmed');
  } finally {
    server.close();
  }
});

test('Live LLM tool loops (Gemini and OpenAI) execute backend tools and ground slots via mocked HTTP', async () => {
  const { runGeminiToolLoop, runOpenAIToolLoop } = await import('../ai/liveProviders');
  const { loadConfig } = await import('../config');
  const repo = new DemoBookingRepository(null);
  const { services } = await repo.listServices();
  const dentalSvc = services.find((s) => s.service_name.includes('Dental'))!;
  const tomorrow = addDaysIso(getTodayIso(), 1);
  const originalFetch = globalThis.fetch;

  try {
    let geminiStep = 0;
    globalThis.fetch = (async () => {
      geminiStep++;
      if (geminiStep === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              { content: { parts: [{ functionCall: { name: 'list_services', args: {} } }] } },
            ],
          }),
          { status: 200 }
        );
      }
      if (geminiStep === 2) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'check_availability',
                        args: { service_id: dentalSvc.id, date: tomorrow },
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: `Here are the available Dental Checkup slots for ${tomorrow}.` }],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const cfg = {
      ...loadConfig(),
      geminiApiKey: 'test-gemini-key',
      openaiApiKey: 'test-openai-key',
    };
    const gemRes = await runGeminiToolLoop(
      cfg,
      repo,
      [{ role: 'user', content: 'Book a dental checkup tomorrow' }],
      { language: 'en' }
    );
    assert.deepEqual(gemRes.toolsExecuted, ['list_services', 'check_availability']);
    assert.ok((gemRes.suggestedSlots?.length || 0) > 0);
    assert.match(gemRes.reply, /Dental Checkup/);

    let openaiStep = 0;
    globalThis.fetch = (async () => {
      openaiStep++;
      if (openaiStep === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      function: {
                        name: 'check_availability',
                        arguments: JSON.stringify({ service_id: dentalSvc.id, date: tomorrow }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: `Available slots found for ${tomorrow}. Please choose one.`,
                tool_calls: [],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const oaiRes = await runOpenAIToolLoop(
      cfg,
      repo,
      [{ role: 'user', content: 'Show dental slots tomorrow' }],
      { language: 'en' }
    );
    assert.deepEqual(oaiRes.toolsExecuted, ['check_availability']);
    assert.ok((oaiRes.suggestedSlots?.length || 0) > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
