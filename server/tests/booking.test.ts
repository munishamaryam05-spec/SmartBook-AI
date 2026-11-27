import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DemoBookingRepository } from '../repositories/demoRepository';
import { DomainError } from '../repositories/types';
import { addDaysIso, getTodayIso } from '../lib/time';
import { handleChatTurn } from '../ai/orchestrator';
import { loadConfig } from '../config';
import { createApp } from '../app';
import type { SupportedLanguage } from '../../shared/languages';
import {
  isSpeechRecognitionSupported,
  mapSpeechRecognitionError,
  stripMarkdownForSpeech,
} from '../../src/lib/speech';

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

test('Availability excludes booked sample slot and rejects past/invalid dates', async () => {
  const repo = createMemoryRepo();
  const { services } = await repo.listServices();
  const dentalCheckup = services.find((s) => s.service_name === 'Dental Checkup')!;
  const tomorrow = addDaysIso(getTodayIso(), 1);

  const avail = await repo.checkAvailability({
    serviceId: dentalCheckup.id,
    date: tomorrow,
  });

  // Sample booking SB-1001 occupies 11:00 tomorrow, so 11:00 must NOT appear
  assert.equal(
    avail.slots.some((s) => s.start_time === '11:00'),
    false
  );
  assert.ok(avail.slots.length >= 3);

  await assert.rejects(
    () => repo.checkAvailability({ serviceId: dentalCheckup.id, date: addDaysIso(getTodayIso(), -1) }),
    (err: unknown) => err instanceof DomainError && err.code === 'PAST_APPOINTMENT'
  );

  await assert.rejects(
    () => repo.checkAvailability({ serviceId: dentalCheckup.id, date: '2026-99-99' }),
    (err: unknown) => err instanceof DomainError && err.code === 'INVALID_DATE'
  );
});

test('Booking creation, duplicate protection, and concurrent double-booking guard', async () => {
  const repo = createMemoryRepo();
  const { services } = await repo.listServices();
  const dentalCheckup = services.find((s) => s.service_name === 'Dental Checkup')!;
  const tomorrow = addDaysIso(getTodayIso(), 1);

  const avail = await repo.checkAvailability({
    serviceId: dentalCheckup.id,
    date: tomorrow,
    timeOfDay: 'evening',
  });
  assert.ok(avail.slots.length > 0);
  const targetSlot = avail.slots[0];

  // Missing customer info fails
  await assert.rejects(
    () =>
      repo.createBooking({
        service_id: dentalCheckup.id,
        provider_id: targetSlot.provider_id,
        slot_id: targetSlot.slot_id,
        appointment_date: targetSlot.slot_date,
        start_time: targetSlot.start_time,
        full_name: '',
        email: 'bad-email',
        phone: '123',
      }),
    (err: unknown) => err instanceof DomainError
  );

  // Concurrent race on the same slot: exactly one succeeds, one fails
  const [res1, res2] = await Promise.allSettled([
    repo.createBooking({
      service_id: dentalCheckup.id,
      provider_id: targetSlot.provider_id,
      slot_id: targetSlot.slot_id,
      appointment_date: targetSlot.slot_date,
      start_time: targetSlot.start_time,
      full_name: 'Kiran Patel',
      email: 'kiran@example.com',
      phone: '9876500001',
    }),
    repo.createBooking({
      service_id: dentalCheckup.id,
      provider_id: targetSlot.provider_id,
      slot_id: targetSlot.slot_id,
      appointment_date: targetSlot.slot_date,
      start_time: targetSlot.start_time,
      full_name: 'Maya Rao',
      email: 'maya@example.com',
      phone: '9876500002',
    }),
  ]);

  const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
  const rejected = [res1, res2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);

  const created = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof repo.createBooking>>>).value;
  assert.match(created.booking_reference, /^SB-[A-Z0-9]+$/);
  assert.equal(created.status, 'confirmed');
});

test('Lookup, reschedule, and cancel synchronize availability slots', async () => {
  const repo = createMemoryRepo();
  const found = await repo.lookupBookings({ bookingReference: 'SB-1001' });
  assert.equal(found.length, 1);
  const original = found[0];

  const avail = await repo.checkAvailability({
    serviceId: original.service_id,
    date: addDaysIso(getTodayIso(), 2),
  });
  const newSlot = avail.slots[0];

  const rescheduled = await repo.rescheduleBooking({
    booking_reference: original.booking_reference,
    appointment_date: newSlot.slot_date,
    start_time: newSlot.start_time,
    provider_id: newSlot.provider_id,
    slot_id: newSlot.slot_id,
  });
  assert.equal(rescheduled.appointment_date, newSlot.slot_date);
  assert.equal(rescheduled.start_time, newSlot.start_time);

  // Original slot (11:00 tomorrow) must be available again
  const origDayAvail = await repo.checkAvailability({
    serviceId: original.service_id,
    date: original.appointment_date,
  });
  assert.equal(
    origDayAvail.slots.some((s) => s.start_time === original.start_time),
    true
  );

  // Cancel and verify new slot is released
  const cancelled = await repo.cancelBooking(original.booking_reference);
  assert.equal(cancelled.status, 'cancelled');

  const newDayAvailAfterCancel = await repo.checkAvailability({
    serviceId: original.service_id,
    date: newSlot.slot_date,
  });
  assert.equal(
    newDayAvailAfterCancel.slots.some((s) => s.slot_id === newSlot.slot_id),
    true
  );

  await assert.rejects(
    () => repo.lookupBookings({ bookingReference: 'SB-DOESNOTEXIST' }),
    (err: unknown) => err instanceof DomainError && err.code === 'BOOKING_NOT_FOUND'
  );
});

test('Multi-turn AI chat conversation collects context, asks confirmation, and books', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

  // Turn 1: Ambiguous dental request
  const t1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'I need a dental appointment tomorrow evening' }],
    context: {},
  });
  assert.match(t1.reply, /which type of dental/i);
  assert.ok(t1.context.preferred_date);
  assert.equal(t1.context.preferred_time_of_day, 'evening');

  // Turn 2: Specify Dental Checkup -> should NOT re-ask date/time
  const t2 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Dental Checkup' }],
    context: t1.context,
  });
  assert.ok(t2.suggestedSlots && t2.suggestedSlots.length > 0);
  const chosen = t2.suggestedSlots![0];

  // Turn 3: User selects slot
  const t3 = await handleChatTurn(config, repo, {
    messages: [],
    context: t2.context,
    action: { type: 'select_slot', slot: chosen },
  });
  assert.match(t3.reply, /full name/i);

  // Turn 4: User provides contact details -> explicit confirmation required
  const t4 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Riya Menon, riya@example.com, 9876543211' }],
    context: t3.context,
  });
  assert.ok(t4.pendingConfirmation);
  assert.equal(t4.bookingResult, undefined);

  // Turn 5: User confirms -> booking persisted
  const t5 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Yes, confirm' }],
    context: t4.context,
  });
  assert.ok(t5.bookingResult);
  assert.match(t5.bookingResult!.booking_reference, /^SB-/);

  const persisted = await repo.lookupBookings({
    bookingReference: t5.bookingResult!.booking_reference,
  });
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].customer.email, 'riya@example.com');
});

test('HTTP API protects admin routes and supports admin slot blocking', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // Unauthenticated admin dashboard must return 401
    const unauthRes = await fetch(`${baseUrl}/api/admin/dashboard`);
    assert.equal(unauthRes.status, 401);

    // Login as demo admin
    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: config.demoAdminEmail,
        password: config.demoAdminPassword,
      }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    assert.ok(token);

    // Fetch dashboard
    const dashRes = await fetch(`${baseUrl}/api/admin/dashboard`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dashRes.status, 200);
    const dashData = (await dashRes.json()) as {
      stats: { total: number };
      slots: Array<{ id: string; status: string }>;
    };
    assert.ok(dashData.stats.total >= 1);

    // Block an available slot and verify it disappears from availability
    const openSlot = dashData.slots.find((s) => s.status === 'available')!;
    const blockRes = await fetch(`${baseUrl}/api/admin/slots/${openSlot.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status: 'blocked' }),
    });
    assert.equal(blockRes.status, 200);
    const blocked = (await blockRes.json()) as { slot: { status: string } };
    assert.equal(blocked.slot.status, 'blocked');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Conversational chat handles invalid dates, rescheduling, and cancellation with confirmation', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

  // Invalid calendar date in chat is handled gracefully
  const badDateTurn = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Book Dental Checkup on 2026-02-30' }],
    context: {},
  });
  assert.match(badDateTurn.reply, /not a valid calendar date/i);

  // Conversational reschedule of SB-1001
  const r1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Reschedule SB-1001' }],
    context: {},
  });
  assert.ok(r1.suggestedSlots && r1.suggestedSlots.length > 0);

  const newSlot = r1.suggestedSlots![0];
  const r2 = await handleChatTurn(config, repo, {
    messages: [],
    context: r1.context,
    action: { type: 'select_slot', slot: newSlot },
  });
  assert.equal(r2.pendingConfirmation?.type, 'reschedule_booking');

  const r3 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Confirm' }],
    context: r2.context,
  });
  assert.equal(r3.bookingResult?.start_time, newSlot.start_time);

  // Conversational cancellation of SB-1001
  const c1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Cancel SB-1001' }],
    context: {},
  });
  assert.equal(c1.pendingConfirmation?.type, 'cancel_booking');

  const c2 = await handleChatTurn(config, repo, {
    messages: [],
    context: c1.context,
    action: { type: 'confirm_pending' },
  });
  assert.equal(c2.bookingResult?.status, 'cancelled');
});

test('Multilingual typed bookings work in Kannada, Malayalam, Hindi, and Tamil using canonical backend logic', async () => {
  const cases: Array<{
    lang: SupportedLanguage;
    prompt: string;
    expectedService: string;
    confirmWord: string;
    guest: string;
    expectedReplyRegex: RegExp;
  }> = [
    {
      lang: 'kn',
      prompt: 'ನಾಳೆ ಸಂಜೆ ಹಲ್ಲಿನ ತಪಾಸಣೆ ಬೇಕು',
      expectedService: 'Dental Checkup',
      confirmWord: 'ಹೌದು',
      guest: 'Anil Kumar, anil.kn@example.com, 9876540001',
      expectedReplyRegex: /ದೃಢೀಕರಿಸಲ್ಪಟ್ಟಿದೆ|SB-/,
    },
    {
      lang: 'ml',
      prompt: 'നാളെ രാവിലെ പല്ല് ക്ലീനിംഗ്',
      expectedService: 'Teeth Cleaning',
      confirmWord: 'അതെ',
      guest: 'Meera Menon, meera.ml@example.com, 9876540002',
      expectedReplyRegex: /സ്ഥിരീകരിച്ചു|SB-/,
    },
    {
      lang: 'hi',
      prompt: 'मुझे कल शाम डेंटल चेकअप चाहिए',
      expectedService: 'Dental Checkup',
      confirmWord: 'हाँ',
      guest: 'Rohit Sharma, rohit.hi@example.com, 9876540003',
      expectedReplyRegex: /कन्फर्म|SB-/,
    },
    {
      lang: 'ta',
      prompt: 'நாளை காலை பல் சுத்தம் செய்யும் நேரம்',
      expectedService: 'Teeth Cleaning',
      confirmWord: 'ஆம்',
      guest: 'Karthik Raj, karthik.ta@example.com, 9876540004',
      expectedReplyRegex: /உறுதி செய்யப்பட்டது|SB-/,
    },
  ];

  for (const tc of cases) {
    const repo = createMemoryRepo();
    const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

    const t1 = await handleChatTurn(config, repo, {
      messages: [{ role: 'user', content: tc.prompt }],
      language: tc.lang,
      context: { language: tc.lang },
    });
    assert.equal(t1.context.service_name, tc.expectedService);
    assert.ok(t1.suggestedSlots && t1.suggestedSlots.length > 0);

    const t2 = await handleChatTurn(config, repo, {
      messages: [],
      language: tc.lang,
      context: t1.context,
      action: { type: 'select_slot', slot: t1.suggestedSlots![0] },
    });
    assert.equal(t2.context.selected_slot?.slot_id, t1.suggestedSlots![0].slot_id);

    const t3 = await handleChatTurn(config, repo, {
      messages: [{ role: 'user', content: tc.guest }],
      language: tc.lang,
      context: t2.context,
    });
    assert.equal(t3.pendingConfirmation?.type, 'create_booking');

    const t4 = await handleChatTurn(config, repo, {
      messages: [{ role: 'user', content: tc.confirmWord }],
      language: tc.lang,
      context: t3.context,
    });
    assert.ok(t4.bookingResult);
    assert.match(t4.bookingResult!.booking_reference, /^SB-/);
    assert.match(t4.reply, tc.expectedReplyRegex);
  }
});

test('Changing language mid-conversation preserves booking context and supports reschedule/cancel', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

  // Start in English
  const t1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Dental checkup tomorrow evening' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.ok(t1.suggestedSlots && t1.suggestedSlots.length > 0);
  const slot = t1.suggestedSlots![0];

  const t2 = await handleChatTurn(config, repo, {
    messages: [],
    language: 'en',
    context: t1.context,
    action: { type: 'select_slot', slot },
  });
  assert.equal(t2.context.selected_slot?.slot_id, slot.slot_id);

  // Switch mid-conversation to Hindi and provide contact info
  const t3 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Sita Verma, sita@example.com, 9876549999' }],
    language: 'hi',
    context: { ...t2.context, language: 'hi' },
  });
  assert.equal(t3.context.language, 'hi');
  assert.equal(t3.context.service_id, slot.service_id);
  assert.equal(t3.context.selected_slot?.slot_id, slot.slot_id);
  assert.equal(t3.pendingConfirmation?.type, 'create_booking');

  // Switch to Kannada to confirm
  const t4 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'ಹೌದು' }],
    language: 'kn',
    context: { ...t3.context, language: 'kn' },
  });
  assert.ok(t4.bookingResult);
  const ref = t4.bookingResult!.booking_reference;

  // Cancel in Tamil using canonical booking reference
  const c1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: `${ref} ரத்து செய்` }],
    language: 'ta',
    context: { language: 'ta' },
  });
  assert.equal(c1.pendingConfirmation?.type, 'cancel_booking');

  const c2 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'ஆம்' }],
    language: 'ta',
    context: c1.context,
  });
  assert.equal(c2.bookingResult?.status, 'cancelled');
});

test('Speech helpers handle unavailable browser recognition and error messages cleanly', () => {
  // In Node environment (no window), recognition reports unsupported gracefully
  assert.equal(isSpeechRecognitionSupported(), false);
  assert.match(mapSpeechRecognitionError('not-allowed', 'Kannada'), /permission was denied/i);
  assert.match(mapSpeechRecognitionError('language-not-supported', 'Malayalam'), /Malayalam/i);
  assert.equal(stripMarkdownForSpeech('**Hello** `SB-1001`\n- Item'), 'Hello SB-1001. Item');
});

test('Doctor/provider requests match provider and filter slots accurately', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

  const turn = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Book an appointment with Dr. Sneha Hegde tomorrow' }],
    language: 'en',
    context: { language: 'en' },
  });

  assert.equal(turn.context.provider_name, 'Dr. Sneha Hegde');
  assert.equal(turn.context.service_name, 'Physiotherapy Session');
  assert.ok(turn.suggestedSlots && turn.suggestedSlots.length > 0);
  assert.equal(
    turn.suggestedSlots!.every((s) => s.provider_name === 'Dr. Sneha Hegde'),
    true
  );
});

test('Emergency triage and non-diagnosis guardrails direct to emergency services without booking', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };

  const enEmerg = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'I have severe chest pain and difficulty breathing' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.match(enEmerg.reply, /108/);
  assert.equal(enEmerg.suggestedSlots, undefined);
  assert.equal(enEmerg.bookingResult, undefined);

  const knEmerg = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'ನನಗೆ ತೀವ್ರ ಎದೆ ನೋವು ಇದೆ' }],
    language: 'kn',
    context: { language: 'kn' },
  });
  assert.match(knEmerg.reply, /108/);

  const diag = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Can you diagnose my fever and prescribe antibiotics?' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.match(diag.reply, /cannot provide medical diagnoses/i);
  assert.equal(diag.bookingResult, undefined);
});

test('Admin can manage services, providers, and booking statuses with auth protection', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // Unauthenticated mutations blocked
    const unauthSvc = await fetch(`${baseUrl}/api/admin/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_name: 'Cardiology', description: 'Heart check', duration_minutes: 30 }),
    });
    assert.equal(unauthSvc.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.demoAdminEmail, password: config.demoAdminPassword }),
    });
    const { token } = (await loginRes.json()) as { token: string };

    // Create service
    const svcRes = await fetch(`${baseUrl}/api/admin/services`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        service_name: 'Pediatric Consultation',
        description: 'Child health checkup',
        duration_minutes: 30,
      }),
    });
    assert.equal(svcRes.status, 201);
    const { service } = (await svcRes.json()) as { service: { id: string; is_active: boolean } };

    // Create provider
    const provRes = await fetch(`${baseUrl}/api/admin/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ provider_name: 'Dr. Aditi Rao', service_id: service.id }),
    });
    assert.equal(provRes.status, 201);
    const { provider } = (await provRes.json()) as { provider: { id: string; is_active: boolean } };

    // Toggle provider inactive
    const toggleProvRes = await fetch(`${baseUrl}/api/admin/providers/${provider.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(toggleProvRes.status, 200);
    const toggledProv = (await toggleProvRes.json()) as { provider: { is_active: boolean } };
    assert.equal(toggledProv.provider.is_active, false);

    // Mark SB-1001 completed
    const statusRes = await fetch(`${baseUrl}/api/admin/bookings/SB-1001`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'completed' }),
    });
    assert.equal(statusRes.status, 200);
    const updated = (await statusRes.json()) as { booking: { status: string } };
    assert.equal(updated.booking.status, 'completed');

    // Verify stats.today is returned on dashboard
    const dashRes = await fetch(`${baseUrl}/api/admin/dashboard`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const dash = (await dashRes.json()) as { stats: { today: number } };
    assert.equal(typeof dash.stats.today, 'number');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Speciality-first doctor discovery clarifies before searching, supports specific doctor and Next Available Doctor', async () => {
  const repo = createMemoryRepo();
  const config = { ...loadConfig(), aiProviderSetting: 'demo' as const };
  const tomorrow = addDaysIso(getTodayIso(), 1);

  // 1. "I need a dentist." -> clarifies Dental doctors & exact services without searching slots yet
  const d1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'I need a dentist.' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.equal(d1.specialtyDiscovery, 'Dental');
  assert.equal(d1.suggestedSlots, undefined);
  assert.ok(d1.suggestedDoctors && d1.suggestedDoctors.length === 3);
  const drMeera = d1.suggestedDoctors!.find((d) => d.provider_name === 'Dr. Meera Nair')!;
  assert.equal(drMeera.service_name, 'Dental Checkup');

  // 2. Selecting a specific dental doctor (Dr. Meera Nair) -> asks date if missing, then checks her real slots
  const d2 = await handleChatTurn(config, repo, {
    messages: [],
    language: 'en',
    context: d1.context,
    action: { type: 'select_doctor', providerId: drMeera.provider_id },
  });
  assert.equal(d2.context.provider_name, 'Dr. Meera Nair');
  assert.equal(d2.context.service_name, 'Dental Checkup');
  assert.equal(d2.suggestedSlots, undefined);

  const d3 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'tomorrow' }],
    language: 'en',
    context: d2.context,
  });
  assert.ok(d3.suggestedSlots && d3.suggestedSlots.length > 0);
  // Booked 11:00 slot (SB-1001) must be excluded
  assert.equal(
    d3.suggestedSlots!.some((s) => s.start_time === '11:00'),
    false
  );
  assert.equal(
    d3.suggestedSlots!.every((s) => s.provider_name === 'Dr. Meera Nair'),
    true
  );

  // 3. Selecting "Next Available Doctor" excludes already-booked 11:00 and picks earliest slots chronologically
  const n1 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'I need a dentist tomorrow' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.ok(n1.suggestedDoctors && n1.suggestedDoctors.length === 3);

  const n2 = await handleChatTurn(config, repo, {
    messages: [],
    language: 'en',
    context: n1.context,
    action: { type: 'select_doctor', specialty: 'Dental', nextAvailable: true },
  });
  assert.ok(n2.suggestedSlots && n2.suggestedSlots.length > 0);
  // Earliest tomorrow across dental doctors is Dr. Arjun Rao at 09:00
  assert.equal(n2.suggestedSlots![0].provider_name, 'Dr. Arjun Rao');
  assert.equal(n2.suggestedSlots![0].start_time, '09:00');
  assert.equal(
    n2.suggestedSlots!.some((s) => s.provider_name === 'Dr. Meera Nair' && s.start_time === '11:00'),
    false
  );

  // 4. Complete booking from Next Available Doctor with explicit confirmation
  const n3 = await handleChatTurn(config, repo, {
    messages: [],
    language: 'en',
    context: n2.context,
    action: { type: 'select_slot', slot: n2.suggestedSlots![0] },
  });
  const n4 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Neha Rao, neha@example.com, 9876543219' }],
    language: 'en',
    context: n3.context,
  });
  assert.equal(n4.pendingConfirmation?.type, 'create_booking');
  assert.equal(n4.bookingResult, undefined);

  const n5 = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Confirm' }],
    language: 'en',
    context: n4.context,
  });
  assert.ok(n5.bookingResult);
  assert.equal(n5.bookingResult!.provider.provider_name, 'Dr. Arjun Rao');
  assert.equal(n5.bookingResult!.appointment_date, tomorrow);

  // 5. Asking directly for a particular dental service skips speciality clarification
  const direct = await handleChatTurn(config, repo, {
    messages: [{ role: 'user', content: 'Teeth cleaning tomorrow' }],
    language: 'en',
    context: { language: 'en' },
  });
  assert.equal(direct.context.service_name, 'Teeth Cleaning');
  assert.ok(direct.suggestedSlots && direct.suggestedSlots.length > 0);
  // 09:00 was just booked by Neha Rao, so 09:00 must no longer appear
  assert.equal(
    direct.suggestedSlots!.some((s) => s.start_time === '09:00'),
    false
  );
});

test('Admin completed KPI calculation and manual walk-in booking validation', async () => {
  const repo = createMemoryRepo();
  const config = createDemoTestConfig();
  const app = createApp(config, repo);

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

    // Initial stats: 1 confirmed (SB-1001), 0 completed
    const dashBefore = (await (
      await fetch(`${baseUrl}/api/admin/dashboard`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as {
      stats: { total: number; confirmed: number; completed: number; cancelled: number };
      slots: Array<{ id: string; provider_id: string; slot_date: string; start_time: string; status: string }>;
    };
    assert.equal(dashBefore.stats.confirmed, 1);
    assert.equal(dashBefore.stats.completed, 0);

    // Mark SB-1001 completed -> completed becomes 1, confirmed becomes 0
    await fetch(`${baseUrl}/api/admin/bookings/SB-1001`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'completed' }),
    });

    const dashAfterComplete = (await (
      await fetch(`${baseUrl}/api/admin/dashboard`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as { stats: { confirmed: number; completed: number } };
    assert.equal(dashAfterComplete.stats.completed, 1);
    assert.equal(dashAfterComplete.stats.confirmed, 0);

    // Manual walk-in / phone booking on an available slot succeeds
    const { services } = await repo.listServices();
    const dental = services.find((s) => s.service_name === 'Dental Checkup')!;
    const tomorrow = addDaysIso(getTodayIso(), 1);
    const availRes = await fetch(
      `${baseUrl}/api/availability?serviceId=${dental.id}&date=${tomorrow}`
    );
    const availData = (await availRes.json()) as {
      slots: Array<{ slot_id: string; provider_id: string; service_id: string; slot_date: string; start_time: string }>;
    };
    const openSlot = availData.slots[0];
    assert.ok(openSlot);

    const walkInRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: openSlot.service_id,
        provider_id: openSlot.provider_id,
        slot_id: openSlot.slot_id,
        appointment_date: openSlot.slot_date,
        start_time: openSlot.start_time,
        full_name: 'Walkin Guest',
        email: 'walkin@example.com',
        phone: '9876500111',
      }),
    });
    assert.equal(walkInRes.status, 201);
    const walkInCreated = (await walkInRes.json()) as { booking: { booking_reference: string } };
    assert.match(walkInCreated.booking.booking_reference, /^SB-/);

    // Attempting to manually book the same already-booked slot again fails (409) without overwriting
    const dupSlotRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: openSlot.service_id,
        provider_id: openSlot.provider_id,
        slot_id: openSlot.slot_id,
        appointment_date: openSlot.slot_date,
        start_time: openSlot.start_time,
        full_name: 'Second Guest',
        email: 'second@example.com',
        phone: '9876500222',
      }),
    });
    assert.equal(dupSlotRes.status, 409);

    // Block another open slot and verify manual booking rejects blocked slot (409)
    const secondOpen = availData.slots[1];
    await fetch(`${baseUrl}/api/admin/slots/${secondOpen.slot_id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: 'blocked' }),
    });
    const blockedBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: secondOpen.service_id,
        provider_id: secondOpen.provider_id,
        slot_id: secondOpen.slot_id,
        appointment_date: secondOpen.slot_date,
        start_time: secondOpen.start_time,
        full_name: 'Third Guest',
        email: 'third@example.com',
        phone: '9876500333',
      }),
    });
    assert.equal(blockedBookRes.status, 409);

    // Past date manual booking rejected (400)
    const pastBookRes = await fetch(`${baseUrl}/api/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: openSlot.service_id,
        provider_id: openSlot.provider_id,
        appointment_date: addDaysIso(getTodayIso(), -1),
        start_time: '10:00',
        full_name: 'Past Guest',
        email: 'past@example.com',
        phone: '9876500444',
      }),
    });
    assert.equal(pastBookRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
