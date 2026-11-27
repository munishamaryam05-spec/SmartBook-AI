import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import cors from 'cors';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CLINIC_ID,
  type AdapterId,
  type ChatApiRequest,
  type SlotStatus,
} from '../shared/types';
import { getCapabilities, type AppConfig } from './config';
import { handleChatTurn } from './ai/orchestrator';
import {
  authenticateClinicAdminWithWorkspace,
  authenticatePatientWithAuth,
  authenticateSuperAdmin,
  logoutPatientWithAuth,
  refreshSupabaseSession,
  registerPatientWithAuth,
  requestPatientPasswordRecovery,
  verifyClinicAdminRequest,
  verifyPatientRequestAsync,
  verifySuperAdminRequest,
} from './auth/adminAuth';
import { AdapterRegistry } from './integrations/registry';
import { DomainError, type BookingRepository } from './repositories/types';
import { ClinicSettingsService } from './services/clinicSettingsService';
import { OpdQueueService } from './services/opdQueueService';
import { OtpService } from './services/otpService';
import { PaymentService } from './services/paymentService';
import { PrivacyAuditService } from './services/privacyAuditService';
import { WorkspaceService } from './services/workspaceService';

export function createApp(
  config: AppConfig,
  repo: BookingRepository,
  options?: {
    settingsPersistPath?: string | null;
    workspacePersistPath?: string | null;
    queuePersistPath?: string | null;
    supabaseClient?: SupabaseClient | null;
    patientAuthClient?: SupabaseClient;
  }
) {
  const app = express();
  const caps = getCapabilities(config);
  const supabaseClient: SupabaseClient | null =
    options?.supabaseClient !== undefined
      ? options.supabaseClient
      : caps.storageMode === 'supabase'
      ? createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;

  const adapters = new AdapterRegistry(repo, config);
  const otpService = new OtpService(config.otpSecret);
  const paymentService = new PaymentService(
    config.razorpayKeySecret,
    config.paymentWebhookSecret,
    supabaseClient
  );
  const privacyAudit = new PrivacyAuditService(supabaseClient);
  const clinicSettings = new ClinicSettingsService(
    options?.settingsPersistPath === undefined
      ? path.resolve(process.cwd(), 'server/data/clinic-settings.json')
      : options.settingsPersistPath,
    { supabase: supabaseClient, clinicId: DEFAULT_CLINIC_ID }
  );
  const workspace = new WorkspaceService(
    clinicSettings,
    options?.workspacePersistPath === undefined
      ? path.resolve(process.cwd(), 'server/data/workspace-db.json')
      : options.workspacePersistPath,
    supabaseClient
  );
  const opdQueue = new OpdQueueService(
    options?.queuePersistPath === undefined
      ? path.resolve(process.cwd(), 'server/data/opd-queue.json')
      : options.queuePersistPath,
    supabaseClient
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || config.corsOrigins.length === 0 || config.corsOrigins.includes(origin)) {
          cb(null, true);
        } else {
          cb(new DomainError('CORS_FORBIDDEN', `Origin "${origin}" is not allowed by CORS policy.`, 403));
        }
      },
    })
  );
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(express.static(path.resolve(process.cwd(), 'public')));

  app.get('/api/health', (_req, res) => {
    res.json(getCapabilities(config));
  });

  app.post('/api/auth/refresh', async (req, res, next) => {
    try {
      const roleRaw = String(req.body?.role || '');
      const role =
        roleRaw === 'patient' || roleRaw === 'clinic_admin' || roleRaw === 'super_admin'
          ? roleRaw
          : null;
      if (!role) {
        throw new DomainError('INVALID_ROLE', 'Valid workspace role is required for refresh.', 400);
      }
      const result = await refreshSupabaseSession(
        config,
        workspace,
        String(req.body?.refresh_token || ''),
        role,
        role === 'patient' ? options?.patientAuthClient : undefined
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/adapters', (_req, res) => {
    res.json({ adapters: adapters.listAdapters() });
  });

  app.get('/api/clinics', async (_req, res, next) => {
    try {
      const clinics = (await workspace.listClinicsAsync()).filter((c) => c.status === 'active');
      res.json({ clinics });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/clinic/settings', async (_req, res, next) => {
    try {
      const settings = await clinicSettings.syncFromSupabase();
      res.json({
        settings,
        adapters: adapters.listAdapters(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/services', async (req, res, next) => {
    try {
      const adapterId = req.query.adapterId
        ? String(req.query.adapterId)
        : clinicSettings.getSettings().selected_adapter_id;
      const adapter = adapters.getAdapter(adapterId);
      const data = await adapter.listServices();
      const enrichedServices = data.services.map((svc) => ({
        ...svc,
        fee_inr: clinicSettings.resolveServiceFee(svc.id, svc.fee_inr, svc.duration_minutes),
      }));
      res.json({ services: enrichedServices, providers: data.providers });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/availability', async (req, res, next) => {
    try {
      const settings = clinicSettings.getSettings();
      const adapter = adapters.getAdapter(
        req.query.adapterId ? String(req.query.adapterId) : settings.selected_adapter_id
      );
      const dateStr = req.query.date ? String(req.query.date) : undefined;
      if (dateStr) {
        const dateStatus = clinicSettings.isDateOpen(dateStr);
        if (!dateStatus.open) {
          res.json({
            requestedDate: dateStr,
            slots: [],
            alternativeSlots: [],
            message: dateStatus.reason,
          });
          return;
        }
      }
      const result = await adapter.getAvailableSlots({
        serviceId: req.query.serviceId ? String(req.query.serviceId) : undefined,
        date: dateStr,
        providerId: req.query.providerId ? String(req.query.providerId) : undefined,
        timeOfDay: req.query.timeOfDay ? String(req.query.timeOfDay) : undefined,
      });
      res.json({
        ...result,
        slots: result.slots.filter((s) => clinicSettings.isWithinWorkingHours(s.start_time)),
        alternativeSlots: result.alternativeSlots.filter(
          (s) =>
            clinicSettings.isDateOpen(s.slot_date).open &&
            clinicSettings.isWithinWorkingHours(s.start_time)
        ),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/slots/hold', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(req.body.adapter_id ? String(req.body.adapter_id) : undefined);
      const requestedTtl = req.body.ttl_seconds ? Number(req.body.ttl_seconds) : config.defaultHoldTtlSeconds;
      const ttlSeconds = Math.min(900, Math.max(1, Number.isFinite(requestedTtl) ? requestedTtl : 300));
      const hold = await adapter.holdSlot({
        slot_id: req.body.slot_id ? String(req.body.slot_id) : undefined,
        provider_id: String(req.body.provider_id || ''),
        service_id: String(req.body.service_id || ''),
        appointment_date: String(req.body.appointment_date || ''),
        start_time: String(req.body.start_time || ''),
        session_id: req.body.session_id ? String(req.body.session_id) : undefined,
        ttl_seconds: ttlSeconds,
      });
      privacyAudit.logEvent({
        event_type: 'slot_held',
        actor: 'patient',
        entity_type: 'slot_hold',
        entity_id: hold.id,
        adapter_id: adapter.id,
        summary: `Temporary hold placed for ${hold.appointment_date} at ${hold.start_time}`,
        metadata: { slot_id: hold.slot_id, ttl_seconds: ttlSeconds },
      });
      res.status(201).json({ hold, adapter_id: adapter.id });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/slots/hold/:holdId', async (req, res, next) => {
    try {
      const hold = await repo.getHold(String(req.params.holdId || ''));
      if (!hold) {
        throw new DomainError('HOLD_NOT_FOUND', 'Slot hold not found.', 404);
      }
      res.json({ hold });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/slots/hold/:holdId', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(req.query.adapterId ? String(req.query.adapterId) : undefined);
      const hold = await adapter.releaseHold(String(req.params.holdId || ''), 'client_released');
      if (!hold) {
        throw new DomainError('HOLD_NOT_FOUND', 'Slot hold not found.', 404);
      }
      privacyAudit.logEvent({
        event_type: 'slot_hold_released',
        actor: 'patient',
        entity_type: 'slot_hold',
        entity_id: hold.id,
        adapter_id: adapter.id,
        summary: `Temporary hold released (${hold.slot_id})`,
        metadata: { reason: 'client_released' },
      });
      res.json({ hold });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/consent', async (req, res, next) => {
    try {
      const consent = await privacyAudit.recordConsentAsync({
        accepted: req.body?.accepted === true,
        purpose: req.body?.purpose ? String(req.body.purpose) : undefined,
        session_id: req.body?.session_id ? String(req.body.session_id) : undefined,
        locale: req.body?.locale ? String(req.body.locale) : undefined,
        clinic_id: req.body?.clinic_id ? String(req.body.clinic_id) : undefined,
      });
      res.status(201).json({ consent });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/otp/request', async (req, res, next) => {
    try {
      const challenge = await otpService.requestOtp({
        phone: String(req.body.phone || ''),
        hold_id: req.body.hold_id ? String(req.body.hold_id) : undefined,
        adapter_id: req.body.adapter_id ? String(req.body.adapter_id) : undefined,
        channel: req.body.channel === 'whatsapp' ? 'whatsapp' : 'sms',
        ttl_seconds: req.body.ttl_seconds ? Number(req.body.ttl_seconds) : undefined,
      });
      privacyAudit.logEvent({
        event_type: 'otp_requested',
        actor: 'patient',
        entity_type: 'otp',
        entity_id: challenge.challenge_id,
        summary: `OTP challenge issued via ${req.body.channel === 'whatsapp' ? 'whatsapp' : 'sms'}`,
        metadata: { hold_id: challenge.hold_id || null, masked: challenge.destination_masked },
      });
      res.status(201).json(challenge);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/otp/verify', async (req, res, next) => {
    try {
      const outcome = otpService.verifyOtp({
        challenge_id: String(req.body.challenge_id || ''),
        otp: String(req.body.otp || ''),
      });
      if (!outcome.result.verified) {
        if (outcome.holdIdToRelease) {
          const holdAdapter = adapters.getAdapter(outcome.adapterId);
          await holdAdapter.releaseHold(outcome.holdIdToRelease, 'otp_max_attempts').catch(() => undefined);
          privacyAudit.logEvent({
            event_type: 'slot_hold_released',
            actor: 'system',
            entity_type: 'slot_hold',
            entity_id: outcome.holdIdToRelease,
            adapter_id: holdAdapter.id,
            summary: 'Slot hold auto-released after max OTP retries',
            metadata: { reason: 'otp_max_attempts' },
          });
        }
        privacyAudit.logEvent({
          event_type: 'otp_failed',
          actor: 'patient',
          entity_type: 'otp',
          entity_id: String(req.body.challenge_id || ''),
          summary: 'OTP verification failed maximum retry limit',
        });
        throw new DomainError(
          'OTP_MAX_ATTEMPTS',
          'Maximum OTP retry attempts reached. Any temporary slot hold was released.',
          429
        );
      }
      privacyAudit.logEvent({
        event_type: 'otp_verified',
        actor: 'patient',
        entity_type: 'otp',
        entity_id: String(req.body.challenge_id || ''),
        summary: 'OTP verification succeeded',
        metadata: { hold_id: outcome.result.hold_id || null },
      });
      res.json(outcome.result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/initiate', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(req.body.adapter_id ? String(req.body.adapter_id) : undefined);
      const { services } = await adapter.listServices();
      const service = services.find((s) => s.id === String(req.body.service_id || ''));
      if (!service) {
        throw new DomainError('SERVICE_NOT_FOUND', 'Service not found for payment initiation.', 404);
      }

      if (req.body.hold_id) {
        const hold = await repo.getHold(String(req.body.hold_id));
        if (hold && hold.status === 'expired') {
          throw new DomainError('HOLD_EXPIRED', 'Temporary slot hold expired before payment.', 409);
        }
        if (hold && hold.status !== 'active') {
          throw new DomainError('HOLD_INVALID', `Slot hold is "${hold.status}" and cannot be paid.`, 409);
        }
      }

      const effectiveFee = clinicSettings.resolveServiceFee(
        service.id,
        service.fee_inr,
        service.duration_minutes
      );
      const initiated = await paymentService.initiatePaymentAsync({
        service: { ...service, fee_inr: effectiveFee },
        hold_id: req.body.hold_id ? String(req.body.hold_id) : undefined,
        idempotency_key: req.body.idempotency_key ? String(req.body.idempotency_key) : undefined,
      });
      privacyAudit.logEvent({
        event_type: 'payment_initiated',
        actor: 'patient',
        entity_type: 'payment',
        entity_id: initiated.transaction.id,
        adapter_id: adapter.id,
        summary: `Sandbox payment initiated (INR ${initiated.transaction.amount_inr})`,
        metadata: {
          order_id: initiated.transaction.order_id,
          amount_inr: initiated.transaction.amount_inr,
          reused: initiated.reused,
        },
      });

      res.status(initiated.reused ? 200 : 201).json({
        transaction: initiated.transaction,
        reused: initiated.reused,
        key_id: config.razorpayKeyId || 'rzp_test_sandbox',
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/verify', async (req, res, next) => {
    try {
      const result = await paymentService.verifyPaymentAsync({
        transaction_id: String(req.body.transaction_id || ''),
        order_id: String(req.body.order_id || ''),
        payment_id: req.body.payment_id ? String(req.body.payment_id) : undefined,
        signature: req.body.signature ? String(req.body.signature) : undefined,
        outcome:
          req.body.outcome === 'failed' || req.body.outcome === 'timeout'
            ? req.body.outcome
            : undefined,
        failure_reason: req.body.failure_reason ? String(req.body.failure_reason) : undefined,
      });

      if (result.holdIdToRelease) {
        const holdAdapter = adapters.getAdapter(req.body.adapter_id ? String(req.body.adapter_id) : undefined);
        await holdAdapter.releaseHold(result.holdIdToRelease, `payment_${result.transaction.status}`).catch(() => undefined);
        privacyAudit.logEvent({
          event_type: 'slot_hold_released',
          actor: 'system',
          entity_type: 'slot_hold',
          entity_id: result.holdIdToRelease,
          adapter_id: holdAdapter.id,
          summary: `Slot hold released after payment ${result.transaction.status}`,
        });
      }
      privacyAudit.logEvent({
        event_type: result.transaction.status === 'succeeded' ? 'payment_succeeded' : 'payment_failed',
        actor: 'patient',
        entity_type: 'payment',
        entity_id: result.transaction.id,
        summary: `Payment ${result.transaction.status} (${result.transaction.order_id})`,
        metadata: { amount_inr: result.transaction.amount_inr },
      });

      res.json({ transaction: result.transaction, hold_released: Boolean(result.holdIdToRelease) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/sandbox-checkout', async (req, res, next) => {
    try {
      const outcomeRaw = String(req.body.outcome || 'succeeded');
      const outcome =
        outcomeRaw === 'failed' || outcomeRaw === 'timeout' ? outcomeRaw : 'succeeded';
      const result = await paymentService.simulateSandboxCheckoutAsync({
        transaction_id: String(req.body.transaction_id || ''),
        checkout_token: String(req.body.checkout_token || ''),
        outcome,
      });

      if (result.holdIdToRelease) {
        const holdAdapter = adapters.getAdapter(req.body.adapter_id ? String(req.body.adapter_id) : undefined);
        await holdAdapter.releaseHold(result.holdIdToRelease, `payment_${outcome}`).catch(() => undefined);
        privacyAudit.logEvent({
          event_type: 'slot_hold_released',
          actor: 'system',
          entity_type: 'slot_hold',
          entity_id: result.holdIdToRelease,
          adapter_id: holdAdapter.id,
          summary: `Slot hold released after sandbox payment ${outcome}`,
        });
      }
      privacyAudit.logEvent({
        event_type: outcome === 'succeeded' ? 'payment_succeeded' : 'payment_failed',
        actor: 'patient',
        entity_type: 'payment',
        entity_id: result.transaction.id,
        summary: `Sandbox checkout ${outcome} (${result.transaction.order_id})`,
      });

      res.json({ transaction: result.transaction, hold_released: Boolean(result.holdIdToRelease) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/payments/webhook', async (req, res, next) => {
    try {
      const rawBody = (req as Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
      const headerSig = req.headers['x-razorpay-signature']
        ? String(req.headers['x-razorpay-signature'])
        : undefined;
      const result = await paymentService.processWebhookAsync(rawBody, headerSig, {
        event: req.body?.event ? String(req.body.event) : undefined,
        order_id: req.body?.order_id ? String(req.body.order_id) : undefined,
        payment_id: req.body?.payment_id ? String(req.body.payment_id) : undefined,
        reason: req.body?.reason ? String(req.body.reason) : undefined,
      });

      if (result.holdIdToRelease) {
        const holdAdapter = adapters.getAdapter(req.body?.adapter_id ? String(req.body.adapter_id) : undefined);
        await holdAdapter
          .releaseHold(result.holdIdToRelease, `webhook_${result.transaction.status}`)
          .catch(() => undefined);
        privacyAudit.logEvent({
          event_type: 'slot_hold_released',
          actor: 'webhook',
          entity_type: 'slot_hold',
          entity_id: result.holdIdToRelease,
          adapter_id: holdAdapter.id,
          summary: `Slot hold released by payment webhook (${result.transaction.status})`,
        });
      }
      privacyAudit.logEvent({
        event_type: result.transaction.status === 'succeeded' ? 'payment_succeeded' : 'payment_failed',
        actor: 'webhook',
        entity_type: 'payment',
        entity_id: result.transaction.id,
        summary: `Webhook verified for order ${result.transaction.order_id}: ${result.transaction.status}`,
      });

      res.json({ received: true, transaction: result.transaction });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bookings', async (req, res, next) => {
    try {
      const settings = clinicSettings.getSettings();
      const adapter = adapters.getAdapter(
        req.body.adapter_id ? String(req.body.adapter_id) : settings.selected_adapter_id
      );
      const input = {
        service_id: String(req.body.service_id || ''),
        provider_id: String(req.body.provider_id || ''),
        slot_id: req.body.slot_id ? String(req.body.slot_id) : undefined,
        hold_id: req.body.hold_id ? String(req.body.hold_id) : undefined,
        consent_id: req.body.consent_id ? String(req.body.consent_id) : undefined,
        otp_verification_token: req.body.otp_verification_token
          ? String(req.body.otp_verification_token)
          : undefined,
        payment_transaction_id: req.body.payment_transaction_id
          ? String(req.body.payment_transaction_id)
          : undefined,
        appointment_date: String(req.body.appointment_date || ''),
        start_time: String(req.body.start_time || ''),
        full_name: String(req.body.full_name || ''),
        email: String(req.body.email || ''),
        phone: String(req.body.phone || ''),
      };

      if (req.body.is_walk_in !== true && input.appointment_date && input.start_time) {
        clinicSettings.assertPolicyAllowsBooking(input.appointment_date, input.start_time);
      }

      if (req.body.require_consent === true || input.consent_id) {
        await privacyAudit.assertValidConsentAsync(input.consent_id);
      }

      const mustCheckOtp =
        req.body.require_otp === true ||
        Boolean(input.otp_verification_token) ||
        (settings.require_otp_before_confirm && req.body.is_walk_in !== true);
      if (mustCheckOtp) {
        if (!input.otp_verification_token) {
          throw new DomainError(
            'OTP_REQUIRED',
            'OTP phone verification is required before confirming this appointment.',
            401
          );
        }
        const verifiedToken = otpService.verifySignedToken(input.otp_verification_token, input.phone);
        if (verifiedToken.hold_id && input.hold_id && verifiedToken.hold_id !== input.hold_id) {
          throw new DomainError('OTP_HOLD_MISMATCH', 'OTP verification does not match slot hold.', 401);
        }
      }

      const mustCheckPayment =
        req.body.require_payment === true ||
        Boolean(input.payment_transaction_id) ||
        (settings.require_payment_before_confirm && req.body.is_walk_in !== true);
      if (mustCheckPayment) {
        if (!input.payment_transaction_id) {
          throw new DomainError(
            'PAYMENT_REQUIRED',
            'Verified payment is required before confirming this booking.',
            402
          );
        }
        await paymentService.assertPaidForBookingAsync({
          transaction_id: input.payment_transaction_id,
          service_id: input.service_id,
          hold_id: input.hold_id,
        });
      }

      let booking;
      try {
        booking = await adapter.confirmBooking(input);
      } catch (err) {
        if (
          err instanceof DomainError &&
          (err.code === 'GOOGLE_CALENDAR_ERROR' || err.code === 'FHIR_REST_ERROR')
        ) {
          privacyAudit.logEvent({
            event_type: 'integration_error',
            actor: 'system',
            entity_type: 'booking',
            adapter_id: adapter.id,
            summary: `External adapter failure (${err.code}) during booking`,
          });
          throw new DomainError(
            err.code,
            `The clinic calendar integration is temporarily unavailable. Please call reception at ${settings.reception_phone} for immediate assistance.`,
            502
          );
        }
        throw err;
      }
      if (input.payment_transaction_id) {
        await paymentService.linkBookingReferenceAsync(
          input.payment_transaction_id,
          booking.booking_reference
        );
      }
      privacyAudit.logEvent({
        event_type: 'booking_created',
        actor: 'patient',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        adapter_id: adapter.id,
        summary: `Appointment ${booking.booking_reference} confirmed on ${booking.appointment_date} at ${booking.start_time}`,
        metadata: {
          service_id: booking.service_id,
          provider_id: booking.provider_id,
          consent_verified: Boolean(input.consent_id),
          otp_verified: Boolean(input.otp_verification_token),
          payment_verified: Boolean(input.payment_transaction_id),
        },
      });
      res.status(201).json({ booking, adapter_id: adapter.id });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/bookings/lookup', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(req.query.adapterId ? String(req.query.adapterId) : undefined);
      const bookings = await adapter.lookupBookings({
        bookingReference: req.query.reference ? String(req.query.reference) : undefined,
        contact: req.query.contact ? String(req.query.contact) : undefined,
      });
      res.json({ bookings });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bookings/:reference/reschedule', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(
        req.body.adapter_id
          ? String(req.body.adapter_id)
          : req.query.adapterId
          ? String(req.query.adapterId)
          : undefined
      );
      const ref = String(req.params.reference || '');
      const existingList = await adapter.lookupBookings({ bookingReference: ref });
      if (existingList[0]) {
        clinicSettings.assertPolicyAllowsModification(
          'reschedule',
          existingList[0].appointment_date,
          existingList[0].start_time
        );
      }
      if (req.body.appointment_date && req.body.start_time) {
        clinicSettings.assertPolicyAllowsBooking(
          String(req.body.appointment_date),
          String(req.body.start_time)
        );
      }
      const booking = await adapter.rescheduleBooking({
        booking_reference: ref,
        appointment_date: String(req.body.appointment_date || ''),
        start_time: String(req.body.start_time || ''),
        provider_id: req.body.provider_id ? String(req.body.provider_id) : undefined,
        slot_id: req.body.slot_id ? String(req.body.slot_id) : undefined,
      });
      privacyAudit.logEvent({
        event_type: 'booking_rescheduled',
        actor: 'patient',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        adapter_id: adapter.id,
        summary: `Appointment ${booking.booking_reference} rescheduled to ${booking.appointment_date} at ${booking.start_time}`,
        metadata: { provider_id: booking.provider_id },
      });
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/bookings/:reference/cancel', async (req, res, next) => {
    try {
      const adapter = adapters.getAdapter(
        req.body?.adapter_id
          ? String(req.body.adapter_id)
          : req.query.adapterId
          ? String(req.query.adapterId)
          : undefined
      );
      const ref = String(req.params.reference || '');
      const existingList = await adapter.lookupBookings({ bookingReference: ref });
      if (existingList[0]) {
        clinicSettings.assertPolicyAllowsModification(
          'cancel',
          existingList[0].appointment_date,
          existingList[0].start_time
        );
      }
      const booking = await adapter.cancelBooking(ref);
      privacyAudit.logEvent({
        event_type: 'booking_cancelled',
        actor: 'patient',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        adapter_id: adapter.id,
        summary: `Appointment ${booking.booking_reference} cancelled`,
      });
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/chat', async (req, res, next) => {
    try {
      const payload = req.body as ChatApiRequest;
      if (payload.consent?.accepted === true && !payload.context?.consent_record) {
        const consent = privacyAudit.recordConsent({
          accepted: true,
          purpose: payload.consent.purpose,
          locale: payload.language || payload.context?.language,
        });
        payload.context = { ...(payload.context || {}), consent_record: consent };
      }

      // Backend OTP & Payment enforcement when confirming a new booking via chat
      const lastText = [...(payload.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
      const isChatBookingConfirm =
        payload.context?.pending_confirmation?.type === 'create_booking' &&
        (payload.action?.type === 'confirm_pending' ||
          /^(yes|confirm|ok|okay|sure|proceed|book)\b/i.test(lastText.trim()));

      if (isChatBookingConfirm) {
        const settings = clinicSettings.getSettings();
        const pending = payload.context!.pending_confirmation!;
        if (pending.appointment_date && pending.start_time) {
          clinicSettings.assertPolicyAllowsBooking(pending.appointment_date, pending.start_time);
        }
        if (settings.require_otp_before_confirm || payload.context?.otp_verification_token) {
          if (!payload.context?.otp_verification_token) {
            throw new DomainError(
              'OTP_REQUIRED',
              'OTP phone verification is required before confirming this booking.',
              401
            );
          }
          const verifiedToken = otpService.verifySignedToken(
            payload.context.otp_verification_token,
            pending.phone
          );
          if (
            verifiedToken.hold_id &&
            payload.context.active_hold?.id &&
            verifiedToken.hold_id !== payload.context.active_hold.id
          ) {
            throw new DomainError('OTP_HOLD_MISMATCH', 'OTP verification does not match active slot hold.', 401);
          }
        }
        if (settings.require_payment_before_confirm || payload.context?.payment_transaction_id) {
          if (!payload.context?.payment_transaction_id) {
            throw new DomainError(
              'PAYMENT_REQUIRED',
              'Verified payment is required before confirming this booking.',
              402
            );
          }
          paymentService.assertPaidForBooking({
            transaction_id: payload.context.payment_transaction_id,
            service_id: pending.service_id || '',
            hold_id: payload.context.active_hold?.id,
          });
        }
      }

      const response = await handleChatTurn(config, repo, payload, adapters, clinicSettings);
      if (response.bookingResult) {
        if (payload.context?.payment_transaction_id && response.bookingResult.status === 'confirmed') {
          await paymentService.linkBookingReferenceAsync(
            payload.context.payment_transaction_id,
            response.bookingResult.booking_reference
          );
        }
        const evt =
          response.bookingResult.status === 'cancelled'
            ? 'booking_cancelled'
            : response.toolsExecuted?.includes('reschedule_booking')
            ? 'booking_rescheduled'
            : 'booking_created';
        privacyAudit.logEvent({
          event_type: evt,
          actor: 'ai_agent',
          entity_type: 'booking',
          entity_id: response.bookingResult.booking_reference,
          adapter_id: response.context.adapter_id,
          summary: `AI turn ${evt.replace('_', ' ')} (${response.bookingResult.booking_reference})`,
        });
      }
      res.json(response);
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // WORKSPACE 1: PATIENT PORTAL ROUTES (Authenticated & Owner-Isolated)
  // ============================================================================
  const requirePatient = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const verified = await verifyPatientRequestAsync(
        config,
        workspace,
        req.headers.authorization,
        options?.patientAuthClient
      );
      (req as Request & { patientUser?: typeof verified.patient }).patientUser = verified.patient;
      next();
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/patient/register', async (req, res, next) => {
    try {
      const result = await registerPatientWithAuth(
        config,
        workspace,
        {
          full_name: String(req.body.full_name || ''),
          email: String(req.body.email || ''),
          phone: String(req.body.phone || ''),
          password: String(req.body.password || ''),
          preferred_language: req.body.preferred_language,
        },
        options?.patientAuthClient
      );
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/patient/login', async (req, res, next) => {
    try {
      const result = await authenticatePatientWithAuth(
        config,
        workspace,
        String(req.body.email || ''),
        String(req.body.password || ''),
        options?.patientAuthClient
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/patient/logout', async (req, res, next) => {
    try {
      const result = await logoutPatientWithAuth(
        config,
        req.headers.authorization,
        options?.patientAuthClient
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/patient/forgot-password', async (req, res, next) => {
    try {
      const result = await requestPatientPasswordRecovery(
        config,
        String(req.body.email || ''),
        req.body.redirect_to ? String(req.body.redirect_to) : undefined,
        options?.patientAuthClient
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/patient/me', requirePatient, (req, res) => {
    const patient = (req as Request & { patientUser: ReturnType<typeof workspace.getPatientById> })
      .patientUser;
    res.json({ patient });
  });

  app.patch('/api/patient/me', requirePatient, async (req, res, next) => {
    try {
      const current = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      const updated = await workspace.updatePatientProfileAsync(current.id, {
        full_name: req.body.full_name,
        phone: req.body.phone,
        preferred_language: req.body.preferred_language,
        notifications_enabled: req.body.notifications_enabled,
      });
      res.json({ patient: updated });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/patient/appointments', requirePatient, async (req, res, next) => {
    try {
      const patient = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      let bookings: Awaited<ReturnType<typeof repo.lookupBookings>> = [];
      try {
        bookings = await repo.lookupBookings({ contact: patient.email });
      } catch (err) {
        if (!(err instanceof DomainError && err.code === 'BOOKING_NOT_FOUND')) {
          throw err;
        }
      }
      // Strictly filter by exact email match
      const ownBookings = bookings.filter(
        (b) => b.customer.email.toLowerCase() === patient.email.toLowerCase()
      );
      const todayIso = new Date().toISOString().slice(0, 10);
      const upcoming = ownBookings.filter(
        (b) => b.status === 'confirmed' && b.appointment_date >= todayIso
      );
      const completed = ownBookings.filter((b) => b.status === 'completed');
      const cancelled = ownBookings.filter((b) => b.status === 'cancelled');
      const notifications = ownBookings.slice(0, 8).map((b) => ({
        id: `notif-${b.booking_reference}`,
        booking_reference: b.booking_reference,
        status: b.status,
        message:
          b.status === 'confirmed'
            ? `Confirmed: ${b.service.service_name} with ${b.provider.provider_name} on ${b.appointment_date} at ${b.start_time}.`
            : b.status === 'completed'
            ? `Completed visit (${b.booking_reference}): ${b.service.service_name}.`
            : `Cancelled (${b.booking_reference}): ${b.service.service_name}.`,
        created_at: b.created_at,
      }));
      res.json({
        appointments: ownBookings,
        upcoming,
        completed,
        cancelled,
        notifications,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/patient/appointments/:reference/reschedule', requirePatient, async (req, res, next) => {
    try {
      const patient = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      const ref = String(req.params.reference || '');
      const found = await repo.lookupBookings({ bookingReference: ref });
      if (
        !found[0] ||
        found[0].customer.email.toLowerCase() !== patient.email.toLowerCase()
      ) {
        throw new DomainError(
          'FORBIDDEN',
          'You can only reschedule your own appointments.',
          403
        );
      }
      const targetClinicId = found[0].service.clinic_id || DEFAULT_CLINIC_ID;
      const cSettings = await workspace.getSettingsServiceForClinicAsync(targetClinicId);
      cSettings.assertPolicyAllowsModification(
        'reschedule',
        found[0].appointment_date,
        found[0].start_time
      );
      if (req.body.appointment_date && req.body.start_time) {
        cSettings.assertPolicyAllowsBooking(
          String(req.body.appointment_date),
          String(req.body.start_time)
        );
      }
      const booking = await repo.rescheduleBooking({
        booking_reference: ref,
        appointment_date: String(req.body.appointment_date || ''),
        start_time: String(req.body.start_time || ''),
        provider_id: req.body.provider_id ? String(req.body.provider_id) : undefined,
        slot_id: req.body.slot_id ? String(req.body.slot_id) : undefined,
      });
      privacyAudit.logEvent({
        event_type: 'booking_rescheduled',
        actor: 'patient',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        clinic_id: targetClinicId,
        summary: `Patient rescheduled ${booking.booking_reference} to ${booking.appointment_date} at ${booking.start_time}`,
      });
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/patient/appointments/:reference/cancel', requirePatient, async (req, res, next) => {
    try {
      const patient = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      const ref = String(req.params.reference || '');
      const found = await repo.lookupBookings({ bookingReference: ref });
      if (
        !found[0] ||
        found[0].customer.email.toLowerCase() !== patient.email.toLowerCase()
      ) {
        throw new DomainError(
          'FORBIDDEN',
          'You can only cancel your own appointments.',
          403
        );
      }
      const targetClinicId = found[0].service.clinic_id || DEFAULT_CLINIC_ID;
      const cSettings = await workspace.getSettingsServiceForClinicAsync(targetClinicId);
      cSettings.assertPolicyAllowsModification(
        'cancel',
        found[0].appointment_date,
        found[0].start_time
      );
      const booking = await repo.cancelBooking(ref);
      privacyAudit.logEvent({
        event_type: 'booking_cancelled',
        actor: 'patient',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        clinic_id: targetClinicId,
        summary: `Patient cancelled ${booking.booking_reference}`,
      });
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/patient/payments', requirePatient, async (req, res, next) => {
    try {
      const patient = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      let bookings: Awaited<ReturnType<typeof repo.lookupBookings>> = [];
      try {
        bookings = await repo.lookupBookings({ contact: patient.email });
      } catch (err) {
        if (!(err instanceof DomainError && err.code === 'BOOKING_NOT_FOUND')) {
          throw err;
        }
      }
      const ownRefs = bookings
        .filter((b) => b.customer.email.toLowerCase() === patient.email.toLowerCase())
        .map((b) => b.booking_reference);
      const payments = await paymentService.listTransactionsForBookingRefsAsync(ownRefs);
      res.json({ payments });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/patient/queue', requirePatient, async (req, res, next) => {
    try {
      const patient = (req as Request & { patientUser: NonNullable<ReturnType<typeof workspace.getPatientById>> })
        .patientUser;
      let bookings: Awaited<ReturnType<typeof repo.lookupBookings>> = [];
      try {
        bookings = await repo.lookupBookings({ contact: patient.email });
      } catch (err) {
        if (!(err instanceof DomainError && err.code === 'BOOKING_NOT_FOUND')) {
          throw err;
        }
      }
      const ownBookings = bookings.filter(
        (b) => b.customer.email.toLowerCase() === patient.email.toLowerCase()
      );
      const clinicIds = Array.from(
        new Set(ownBookings.map((b) => b.service.clinic_id || DEFAULT_CLINIC_ID))
      );
      const allClinicBookingsByClinic = new Map<string, typeof ownBookings>();
      for (const cid of clinicIds) {
        const dash = await repo.getAdminDashboard(cid);
        allClinicBookingsByClinic.set(cid, dash.bookings);
      }
      const queue = await opdQueue.getPatientLiveQueue({
        ownBookings,
        allClinicBookingsByClinic,
      });
      const queueNotifications = queue
        .filter((q) => q.turn_approaching)
        .map((q) => ({
          id: `queue-notif-${q.booking_reference}`,
          booking_reference: q.booking_reference,
          status: q.queue_status || 'waiting',
          message:
            q.queue_status === 'in_consultation'
              ? `It is your turn now! ${q.provider_name} is ready for token ${q.queue_token} (${q.booking_reference}).`
              : `Your turn is approaching (${q.queue_token}) with ${q.provider_name}. ${q.patients_ahead} checked-in patient(s) ahead (Est. ~${q.estimated_wait_minutes} min).`,
          created_at: q.last_updated_at,
        }));
      res.json({ queue, notifications: queueNotifications });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // WORKSPACE 2: CLINIC ADMIN ROUTES (Clinic-Scoped Isolation)
  // ============================================================================
  app.post('/api/admin/login', async (req, res, next) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        throw new DomainError('MISSING_CREDENTIALS', 'Email and password are required.', 400);
      }
      const result = await authenticateClinicAdminWithWorkspace(config, workspace, email, password);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  const requireAdmin = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const auth = await verifyClinicAdminRequest(config, workspace, req.headers.authorization);
      (req as Request & { clinicAuth?: typeof auth }).clinicAuth = auth;
      next();
    } catch (err) {
      next(err);
    }
  };

  const assertClinicOwnership = async (
    req: Request,
    entityType: 'slot' | 'service' | 'provider' | 'booking',
    idOrRef: string
  ): Promise<string> => {
    const auth = (req as Request & { clinicAuth: { clinic_id: string; role: string } }).clinicAuth;
    if (auth.role === 'super_admin') return auth.clinic_id;
    if (repo.getEntityClinicId) {
      const ownerClinic = await repo.getEntityClinicId(entityType, idOrRef);
      if (ownerClinic && ownerClinic !== auth.clinic_id) {
        throw new DomainError(
          'CLINIC_ACCESS_DENIED',
          'You do not have permission to access another clinic’s records.',
          403
        );
      }
    }
    return auth.clinic_id;
  };

  app.get('/api/admin/dashboard', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const data = await repo.getAdminDashboard(auth.clinic_id);
      const clinic = await workspace.getClinicAsync(auth.clinic_id);
      res.json({ ...data, clinic });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/admin/audit-logs', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string; role: string } }).clinicAuth;
      const logs = await privacyAudit.listLogsAsync({
        event_type: req.query.event_type ? String(req.query.event_type) : undefined,
        clinic_id: auth.role === 'super_admin' ? undefined : auth.clinic_id,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/admin/queue', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const dateStr = req.query.date
        ? String(req.query.date)
        : new Date().toISOString().slice(0, 10);
      const providerId = req.query.providerId ? String(req.query.providerId) : undefined;
      if (providerId) {
        await assertClinicOwnership(req, 'provider', providerId);
      }
      const dash = await repo.getAdminDashboard(auth.clinic_id);
      const queues = await opdQueue.getAdminDoctorQueues({
        clinicId: auth.clinic_id,
        appointmentDate: dateStr,
        providers: dash.providers,
        services: dash.services,
        bookings: dash.bookings,
        providerId,
      });
      res.json({ date: dateStr, queues });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/queue/check-in', requireAdmin, async (req, res, next) => {
    try {
      const ref = String(req.body?.booking_reference || '').trim().toUpperCase();
      if (!ref) {
        throw new DomainError('INVALID_BOOKING_REFERENCE', 'Booking reference is required for check-in.', 400);
      }
      const found = await repo.lookupBookings({ bookingReference: ref });
      if (!found[0]) {
        throw new DomainError('BOOKING_NOT_FOUND', `Booking "${ref}" not found.`, 404);
      }
      const clinicId = await assertClinicOwnership(req, 'booking', ref);
      const entry = await opdQueue.checkInPatient(found[0]);
      await privacyAudit.logEventAsync({
        event_type: 'booking_rescheduled',
        actor: 'admin',
        entity_type: 'booking',
        entity_id: ref,
        clinic_id: clinicId,
        summary: `OPD check-in recorded for ${ref} (Token ${entry.queue_token})`,
      });
      res.status(201).json({ entry });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/queue/:entryId/status', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const status = String(req.body?.status || '') as
        | 'waiting'
        | 'in_consultation'
        | 'completed'
        | 'no_show';
      if (!['waiting', 'in_consultation', 'completed', 'no_show'].includes(status)) {
        throw new DomainError('INVALID_STATUS', 'Invalid OPD queue status.', 400);
      }
      const entry = await opdQueue.updateQueueStatus(
        auth.clinic_id,
        String(req.params.entryId),
        status
      );
      await privacyAudit.logEventAsync({
        event_type: 'booking_rescheduled',
        actor: 'admin',
        entity_type: 'booking',
        entity_id: entry.booking_reference,
        clinic_id: auth.clinic_id,
        summary: `OPD queue ${entry.queue_token} (${entry.booking_reference}) updated to ${status}`,
      });
      res.json({ entry });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/queue/advance', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const providerId = String(req.body?.provider_id || '');
      const appointmentDate = String(
        req.body?.appointment_date || new Date().toISOString().slice(0, 10)
      );
      if (!providerId) {
        throw new DomainError('PROVIDER_REQUIRED', 'provider_id is required to advance queue.', 400);
      }
      await assertClinicOwnership(req, 'provider', providerId);
      const dash = await repo.getAdminDashboard(auth.clinic_id);
      const cancelledIds = new Set(
        dash.bookings.filter((b) => b.status === 'cancelled').map((b) => b.id)
      );
      const result = await opdQueue.advanceDoctorQueue(
        auth.clinic_id,
        providerId,
        appointmentDate,
        cancelledIds
      );
      await privacyAudit.logEventAsync({
        event_type: 'booking_rescheduled',
        actor: 'admin',
        entity_type: 'provider',
        entity_id: providerId,
        clinic_id: auth.clinic_id,
        summary: `OPD queue advanced for provider ${providerId} on ${appointmentDate}`,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/admin/clinic/settings', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const svc = await workspace.getSettingsServiceForClinicAsync(auth.clinic_id);
      res.json({
        settings: svc.getSettings(),
        adapters: adapters.listAdapters(),
        secretsStatus: {
          supabaseConfigured: Boolean(config.supabaseUrl && config.supabaseServiceRoleKey),
          googleCalendarTokenConfigured: Boolean(config.googleCalendarAccessToken),
          razorpayConfigured: Boolean(config.razorpayKeyId && process.env.RAZORPAY_KEY_SECRET),
          geminiConfigured: Boolean(config.geminiApiKey),
          openaiConfigured: Boolean(config.openaiApiKey),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/clinic/settings', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const svc = await workspace.getSettingsServiceForClinicAsync(auth.clinic_id);
      const updated = await svc.updateSettingsAsync(req.body || {});
      await privacyAudit.logEventAsync({
        event_type: 'admin_settings_updated',
        actor: 'admin',
        entity_type: 'service',
        clinic_id: auth.clinic_id,
        adapter_id: updated.selected_adapter_id,
        summary: `Admin updated clinic settings (${updated.clinic_name}, adapter=${updated.selected_adapter_id})`,
      });
      res.json({ settings: updated });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/integrations/test', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const svc = await workspace.getSettingsServiceForClinicAsync(auth.clinic_id);
      const adapterId = String(
        req.body?.adapter_id || svc.getSettings().selected_adapter_id
      ) as AdapterId;
      const result = await adapters.testConnection(adapterId, {
        google_calendar_id:
          req.body?.google_calendar_id !== undefined
            ? String(req.body.google_calendar_id)
            : undefined,
        fhir_base_url:
          req.body?.fhir_base_url !== undefined ? String(req.body.fhir_base_url) : undefined,
      });
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/slots/:slotId', requireAdmin, async (req, res, next) => {
    try {
      const slotId = String(req.params.slotId);
      const clinicId = await assertClinicOwnership(req, 'slot', slotId);
      const status = String(req.body.status || '') as SlotStatus;
      if (!['available', 'blocked'].includes(status)) {
        throw new DomainError('INVALID_STATUS', 'Slot status must be "available" or "blocked".', 400);
      }
      const slot = await repo.updateSlotStatus(slotId, status);
      privacyAudit.logEvent({
        event_type: 'admin_slot_updated',
        actor: 'admin',
        entity_type: 'slot',
        entity_id: slot.id,
        clinic_id: clinicId,
        summary: `Admin set slot ${slot.slot_date} ${slot.start_time} to ${slot.status}`,
        metadata: { status: slot.status },
      });
      res.json({ slot });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/slots', requireAdmin, async (req, res, next) => {
    try {
      const providerId = String(req.body.provider_id || '');
      const clinicId = await assertClinicOwnership(req, 'provider', providerId);
      const slot = await repo.createSlot({
        provider_id: providerId,
        slot_date: String(req.body.slot_date || ''),
        start_time: String(req.body.start_time || ''),
        end_time: String(req.body.end_time || ''),
      });
      privacyAudit.logEvent({
        event_type: 'admin_slot_updated',
        actor: 'admin',
        entity_type: 'slot',
        entity_id: slot.id,
        clinic_id: clinicId,
        summary: `Admin created slot ${slot.slot_date} ${slot.start_time}-${slot.end_time}`,
      });
      res.status(201).json({ slot });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/services', requireAdmin, async (req, res, next) => {
    try {
      const auth = (req as Request & { clinicAuth: { clinic_id: string } }).clinicAuth;
      const service = await repo.createService({
        clinic_id: auth.clinic_id,
        service_name: String(req.body.service_name || ''),
        description: String(req.body.description || ''),
        duration_minutes: Number(req.body.duration_minutes || 30),
      });
      privacyAudit.logEvent({
        event_type: 'admin_service_updated',
        actor: 'admin',
        entity_type: 'service',
        entity_id: service.id,
        clinic_id: auth.clinic_id,
        summary: `Admin created service "${service.service_name}"`,
      });
      res.status(201).json({ service });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/services/:serviceId', requireAdmin, async (req, res, next) => {
    try {
      const serviceId = String(req.params.serviceId);
      const clinicId = await assertClinicOwnership(req, 'service', serviceId);
      const service = await repo.toggleServiceActive(serviceId, Boolean(req.body.is_active));
      privacyAudit.logEvent({
        event_type: 'admin_service_updated',
        actor: 'admin',
        entity_type: 'service',
        entity_id: service.id,
        clinic_id: clinicId,
        summary: `Admin ${service.is_active ? 'activated' : 'deactivated'} service "${service.service_name}"`,
      });
      res.json({ service });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/providers', requireAdmin, async (req, res, next) => {
    try {
      const serviceId = String(req.body.service_id || '');
      const clinicId = await assertClinicOwnership(req, 'service', serviceId);
      const provider = await repo.createProvider({
        provider_name: String(req.body.provider_name || ''),
        service_id: serviceId,
      });
      privacyAudit.logEvent({
        event_type: 'admin_provider_updated',
        actor: 'admin',
        entity_type: 'provider',
        entity_id: provider.id,
        clinic_id: clinicId,
        summary: `Admin added provider "${provider.provider_name}"`,
      });
      res.status(201).json({ provider });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/providers/:providerId', requireAdmin, async (req, res, next) => {
    try {
      const providerId = String(req.params.providerId);
      const clinicId = await assertClinicOwnership(req, 'provider', providerId);
      const provider = await repo.toggleProviderActive(providerId, Boolean(req.body.is_active));
      privacyAudit.logEvent({
        event_type: 'admin_provider_updated',
        actor: 'admin',
        entity_type: 'provider',
        entity_id: provider.id,
        clinic_id: clinicId,
        summary: `Admin ${provider.is_active ? 'activated' : 'deactivated'} provider "${provider.provider_name}"`,
      });
      res.json({ provider });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/admin/bookings/:reference', requireAdmin, async (req, res, next) => {
    try {
      const ref = String(req.params.reference);
      const clinicId = await assertClinicOwnership(req, 'booking', ref);
      const status = String(req.body.status || '');
      if (status !== 'completed' && status !== 'cancelled') {
        throw new DomainError('INVALID_STATUS', 'Admin booking status must be "completed" or "cancelled".', 400);
      }
      const booking = await repo.adminUpdateBookingStatus(ref, status);
      privacyAudit.logEvent({
        event_type: 'admin_booking_updated',
        actor: 'admin',
        entity_type: 'booking',
        entity_id: booking.booking_reference,
        clinic_id: clinicId,
        summary: `Admin marked booking ${booking.booking_reference} as ${status}`,
        metadata: { status },
      });
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  });

  // ============================================================================
  // WORKSPACE 3: SUPER ADMIN ROUTES (Platform-Level Management)
  // ============================================================================
  app.post('/api/super-admin/login', async (req, res, next) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        throw new DomainError('MISSING_CREDENTIALS', 'Email and password are required.', 400);
      }
      const result = await authenticateSuperAdmin(config, email, password);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  const requireSuperAdmin = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      await verifySuperAdminRequest(config, req.headers.authorization);
      next();
    } catch (err) {
      next(err);
    }
  };

  app.get('/api/super-admin/overview', requireSuperAdmin, async (_req, res, next) => {
    try {
      const clinics = await workspace.listClinicsAsync();
      const memberships = await workspace.listMembershipsAsync();
      const allBookings = repo.getAllBookings
        ? await repo.getAllBookings()
        : (await repo.getAdminDashboard()).bookings;
      const allPayments = (await paymentService.listAllTransactionsAsync()).filter(
        (p) => p.status === 'succeeded'
      );
      const paymentByRef = new Map(
        allPayments
          .filter((p) => p.booking_reference)
          .map((p) => [p.booking_reference!.toUpperCase(), p.amount_inr])
      );

      const clinicStats = clinics.map((clinic) => {
        const cBookings = allBookings.filter(
          (b) => (b.service.clinic_id || DEFAULT_CLINIC_ID) === clinic.id
        );
        const revenueInr = cBookings.reduce(
          (sum, b) => sum + (paymentByRef.get(b.booking_reference.toUpperCase()) || 0),
          0
        );
        return {
          clinic,
          totalAppointments: cBookings.length,
          confirmedAppointments: cBookings.filter((b) => b.status === 'confirmed').length,
          completedAppointments: cBookings.filter((b) => b.status === 'completed').length,
          cancelledAppointments: cBookings.filter((b) => b.status === 'cancelled').length,
          revenueInr,
          adminCount: memberships.filter((m) => m.clinic_id === clinic.id && m.is_active).length,
        };
      });

      res.json({
        platformStats: {
          totalClinics: clinics.length,
          activeClinics: clinics.filter((c) => c.status === 'active').length,
          pendingClinics: clinics.filter((c) => c.status === 'pending').length,
          suspendedClinics: clinics.filter((c) => c.status === 'suspended').length,
          totalAppointments: allBookings.length,
          confirmedAppointments: allBookings.filter((b) => b.status === 'confirmed').length,
          completedAppointments: allBookings.filter((b) => b.status === 'completed').length,
          cancelledAppointments: allBookings.filter((b) => b.status === 'cancelled').length,
          totalPatients: await workspace.countPatientsAsync(),
          totalRevenueInr: allPayments.reduce((sum, p) => sum + p.amount_inr, 0),
        },
        clinicStats,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/super-admin/clinics', requireSuperAdmin, async (_req, res, next) => {
    try {
      res.json({
        clinics: await workspace.listClinicsAsync(),
        memberships: await workspace.listMembershipsAsync(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/super-admin/clinics', requireSuperAdmin, async (req, res, next) => {
    try {
      const created = await workspace.createClinicAsync({
        name: String(req.body.name || ''),
        city: String(req.body.city || 'Bengaluru'),
        contact_email: String(req.body.contact_email || ''),
        contact_phone: String(req.body.contact_phone || ''),
        subscription_plan: req.body.subscription_plan,
        status: req.body.status,
        admin_name: req.body.admin_name,
      });
      await privacyAudit.logEventAsync({
        event_type: 'admin_settings_updated',
        actor: 'admin',
        entity_type: 'service',
        clinic_id: created.clinic.id,
        summary: `Super Admin registered clinic "${created.clinic.name}" (${created.clinic.status})`,
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/super-admin/clinics/:clinicId', requireSuperAdmin, async (req, res, next) => {
    try {
      const clinic = await workspace.updateClinicAsync(String(req.params.clinicId), req.body || {});
      await privacyAudit.logEventAsync({
        event_type: 'admin_settings_updated',
        actor: 'admin',
        entity_type: 'service',
        clinic_id: clinic.id,
        summary: `Super Admin updated clinic "${clinic.name}" (status=${clinic.status}, plan=${clinic.subscription_plan}, billing=${clinic.billing_status})`,
      });
      res.json({ clinic });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/super-admin/memberships', requireSuperAdmin, async (req, res, next) => {
    try {
      const clinicId = req.query.clinicId ? String(req.query.clinicId) : undefined;
      res.json({ memberships: await workspace.listMembershipsAsync(clinicId) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/super-admin/memberships', requireSuperAdmin, async (req, res, next) => {
    try {
      const membership = await workspace.addMembershipAsync({
        clinic_id: String(req.body.clinic_id || ''),
        email: String(req.body.email || ''),
        full_name: String(req.body.full_name || ''),
        role: req.body.role === 'receptionist' ? 'receptionist' : 'clinic_admin',
      });
      res.status(201).json({ membership });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/super-admin/memberships/:membershipId', requireSuperAdmin, async (req, res, next) => {
    try {
      const membership = await workspace.toggleMembershipAsync(
        String(req.params.membershipId),
        Boolean(req.body.is_active)
      );
      res.json({ membership });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/super-admin/audit-logs', requireSuperAdmin, async (req, res, next) => {
    try {
      const logs = await privacyAudit.listLogsAsync({
        event_type: req.query.event_type ? String(req.query.event_type) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : 100,
      });
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR' });
  });

  return app;
}
