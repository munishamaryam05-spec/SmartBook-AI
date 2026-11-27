import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CLINIC_ID, type PatientPaymentSummary, PaymentTransaction, Service } from '../../shared/types';
import { DomainError } from '../repositories/types';

export function resolveServiceFeeInr(service?: Pick<Service, 'fee_inr' | 'duration_minutes'>): number {
  if (typeof service?.fee_inr === 'number' && service.fee_inr >= 0) {
    return service.fee_inr;
  }
  if (service?.duration_minutes && service.duration_minutes >= 60) return 900;
  if (service?.duration_minutes && service.duration_minutes >= 45) return 800;
  return 500;
}

export class PaymentService {
  private transactions = new Map<string, PaymentTransaction>();
  private idempotencyIndex = new Map<string, string>();

  constructor(
    private keySecret: string,
    private webhookSecret: string,
    private supabase: SupabaseClient | null = null
  ) {}

  private mapRow(row: Record<string, unknown>): PaymentTransaction {
    return {
      id: String(row.id),
      gateway: 'razorpay_sandbox',
      order_id: String(row.order_id),
      payment_id: row.payment_id ? String(row.payment_id) : undefined,
      amount_inr: Number(row.amount_inr || 0),
      currency: 'INR',
      status: row.status as PaymentTransaction['status'],
      hold_id: row.hold_id ? String(row.hold_id) : undefined,
      service_id: row.service_id ? String(row.service_id) : '',
      booking_reference: row.booking_reference ? String(row.booking_reference) : undefined,
      idempotency_key: row.idempotency_key ? String(row.idempotency_key) : undefined,
      checkout_token: row.checkout_token ? String(row.checkout_token) : '',
      mode: 'sandbox',
      failure_reason: row.failure_reason ? String(row.failure_reason) : undefined,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private async getTransactionByIdDb(id: string): Promise<PaymentTransaction | null> {
    if (!this.supabase) return this.transactions.get(id) || null;
    const { data, error } = await this.supabase
      .from('payment_transactions')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to fetch payment transaction: ${error.message}`, 500);
    }
    return data ? this.mapRow(data as Record<string, unknown>) : null;
  }

  private async updateTransactionDb(tx: PaymentTransaction): Promise<void> {
    this.transactions.set(tx.id, tx);
    if (!this.supabase) return;
    const { error } = await this.supabase
      .from('payment_transactions')
      .update({
        status: tx.status,
        payment_id: tx.payment_id || null,
        booking_reference: tx.booking_reference || null,
        failure_reason: tx.failure_reason || null,
        updated_at: tx.updated_at,
      })
      .eq('id', tx.id);
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to update payment transaction: ${error.message}`, 500);
    }
  }

  computeOrderSignature(orderId: string, paymentId: string): string {
    return crypto
      .createHmac('sha256', this.keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
  }

  computeWebhookSignature(rawPayload: string): string {
    return crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawPayload)
      .digest('hex');
  }

  private safeEqualHex(actual: string, expected: string): boolean {
    const cleanActual = actual.trim();
    if (!cleanActual || cleanActual.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(cleanActual, 'hex'), Buffer.from(expected, 'hex'));
    } catch {
      return false;
    }
  }

  initiatePayment(input: {
    service: Service;
    hold_id?: string;
    idempotency_key?: string;
  }): { transaction: PaymentTransaction; reused: boolean } {
    if (!input.service?.id) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Valid service is required for payment.', 404);
    }

    const cleanKey = input.idempotency_key?.trim();
    if (cleanKey && this.idempotencyIndex.has(cleanKey)) {
      const existingId = this.idempotencyIndex.get(cleanKey)!;
      const existing = this.transactions.get(existingId);
      if (existing && (existing.status === 'initiated' || existing.status === 'succeeded')) {
        return { transaction: { ...existing }, reused: true };
      }
    }

    const now = new Date().toISOString();
    const tx: PaymentTransaction = {
      id: crypto.randomUUID(),
      gateway: 'razorpay_sandbox',
      order_id: `order_${crypto.randomBytes(8).toString('hex')}`,
      amount_inr: resolveServiceFeeInr(input.service),
      currency: 'INR',
      status: 'initiated',
      hold_id: input.hold_id,
      service_id: input.service.id,
      idempotency_key: cleanKey,
      checkout_token: crypto.randomBytes(24).toString('hex'),
      mode: 'sandbox',
      created_at: now,
      updated_at: now,
    };

    this.transactions.set(tx.id, tx);
    if (cleanKey) {
      this.idempotencyIndex.set(cleanKey, tx.id);
    }

    return { transaction: { ...tx }, reused: false };
  }

  verifyPayment(input: {
    transaction_id: string;
    order_id: string;
    payment_id?: string;
    signature?: string;
    outcome?: 'succeeded' | 'failed' | 'timeout';
    failure_reason?: string;
  }): { transaction: PaymentTransaction; holdIdToRelease?: string } {
    const tx = this.transactions.get(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.order_id !== String(input.order_id || '')) {
      throw new DomainError('ORDER_MISMATCH', 'Payment order_id does not match transaction.', 400);
    }

    if (tx.booking_reference) {
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'This payment has already been used to confirm an appointment.',
        409
      );
    }

    if (tx.status === 'succeeded') {
      if (input.payment_id && tx.payment_id === input.payment_id) {
        return { transaction: { ...tx } };
      }
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'Payment has already succeeded for this order.',
        409
      );
    }

    if (input.outcome === 'failed' || input.outcome === 'timeout') {
      tx.status = input.outcome;
      tx.failure_reason =
        input.failure_reason ||
        (input.outcome === 'timeout'
          ? 'Payment gateway confirmation timed out.'
          : 'Payment was declined in sandbox.');
      tx.updated_at = new Date().toISOString();
      return {
        transaction: { ...tx },
        holdIdToRelease: tx.hold_id,
      };
    }

    const paymentId = String(input.payment_id || '').trim();
    const signature = String(input.signature || '').trim();
    if (!paymentId || !signature) {
      throw new DomainError(
        'INVALID_PAYMENT_SIGNATURE',
        'Backend payment verification requires valid payment_id and HMAC signature.',
        401
      );
    }

    const expectedSig = this.computeOrderSignature(tx.order_id, paymentId);
    if (!this.safeEqualHex(signature, expectedSig)) {
      tx.status = 'failed';
      tx.failure_reason = 'HMAC signature verification failed.';
      tx.updated_at = new Date().toISOString();
      throw new DomainError(
        'INVALID_PAYMENT_SIGNATURE',
        'Payment signature verification failed.',
        401
      );
    }

    tx.status = 'succeeded';
    tx.payment_id = paymentId;
    tx.updated_at = new Date().toISOString();
    return { transaction: { ...tx } };
  }

  simulateSandboxCheckout(input: {
    transaction_id: string;
    checkout_token: string;
    outcome: 'succeeded' | 'failed' | 'timeout';
  }): { transaction: PaymentTransaction; holdIdToRelease?: string } {
    const tx = this.transactions.get(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.mode !== 'sandbox') {
      throw new DomainError('SANDBOX_DISABLED', 'Sandbox simulator is disabled in live mode.', 403);
    }
    if (!input.checkout_token || tx.checkout_token !== input.checkout_token) {
      throw new DomainError('INVALID_CHECKOUT_TOKEN', 'Invalid sandbox checkout session token.', 401);
    }

    if (input.outcome === 'succeeded') {
      const paymentId = `pay_${crypto.randomBytes(8).toString('hex')}`;
      const sig = this.computeOrderSignature(tx.order_id, paymentId);
      return this.verifyPayment({
        transaction_id: tx.id,
        order_id: tx.order_id,
        payment_id: paymentId,
        signature: sig,
      });
    }

    return this.verifyPayment({
      transaction_id: tx.id,
      order_id: tx.order_id,
      outcome: input.outcome,
    });
  }

  processWebhook(
    rawPayload: string,
    headerSignature: string | undefined,
    body: {
      event?: string;
      order_id?: string;
      payment_id?: string;
      reason?: string;
    }
  ): { transaction: PaymentTransaction; holdIdToRelease?: string } {
    const expected = this.computeWebhookSignature(rawPayload);
    if (!headerSignature || !this.safeEqualHex(headerSignature, expected)) {
      throw new DomainError('INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature mismatch.', 401);
    }

    const orderId = String(body.order_id || '');
    const tx = Array.from(this.transactions.values()).find((t) => t.order_id === orderId);
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', `No transaction for order "${orderId}".`, 404);
    }

    const evt = String(body.event || '').toLowerCase();
    if (evt === 'payment.captured') {
      if (tx.status === 'succeeded') {
        return { transaction: { ...tx } };
      }
      tx.status = 'succeeded';
      tx.payment_id = body.payment_id || tx.payment_id || `pay_wh_${crypto.randomBytes(6).toString('hex')}`;
      tx.updated_at = new Date().toISOString();
      return { transaction: { ...tx } };
    }

    if (evt === 'payment.failed' || evt === 'payment.timeout') {
      tx.status = evt === 'payment.timeout' ? 'timeout' : 'failed';
      tx.failure_reason = body.reason || `Gateway webhook reported ${evt}`;
      tx.updated_at = new Date().toISOString();
      return { transaction: { ...tx }, holdIdToRelease: tx.hold_id };
    }

    throw new DomainError('UNSUPPORTED_WEBHOOK_EVENT', `Unsupported webhook event "${evt}".`, 400);
  }

  assertPaidForBooking(input: {
    transaction_id: string;
    service_id: string;
    hold_id?: string;
  }): PaymentTransaction {
    const tx = this.transactions.get(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.status !== 'succeeded') {
      throw new DomainError(
        'PAYMENT_NOT_VERIFIED',
        `Payment status is "${tx.status}". Appointment cannot be confirmed until payment succeeds.`,
        402
      );
    }
    if (tx.service_id !== input.service_id) {
      throw new DomainError(
        'PAYMENT_SERVICE_MISMATCH',
        'Payment transaction does not match selected service.',
        409
      );
    }
    if (tx.booking_reference) {
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'Payment has already been applied to an existing booking.',
        409
      );
    }
    if (tx.hold_id && input.hold_id && tx.hold_id !== input.hold_id) {
      throw new DomainError(
        'PAYMENT_HOLD_MISMATCH',
        'Payment transaction does not match active slot hold.',
        409
      );
    }
    return { ...tx };
  }

  linkBookingReference(transactionId: string, bookingReference: string): void {
    const tx = this.transactions.get(transactionId);
    if (tx) {
      tx.booking_reference = bookingReference;
      tx.updated_at = new Date().toISOString();
    }
  }

  private toSummary(tx: PaymentTransaction): PatientPaymentSummary {
    return {
      id: tx.id,
      order_id: tx.order_id,
      payment_id: tx.payment_id,
      amount_inr: tx.amount_inr,
      currency: tx.currency,
      status: tx.status,
      booking_reference: tx.booking_reference,
      service_id: tx.service_id,
      mode: tx.mode,
      created_at: tx.created_at,
    };
  }

  listTransactionsForBookingRefs(bookingRefs: string[]): PatientPaymentSummary[] {
    const set = new Set(bookingRefs.map((r) => r.toUpperCase()));
    return Array.from(this.transactions.values())
      .filter((tx) => tx.booking_reference && set.has(tx.booking_reference.toUpperCase()))
      .map((tx) => this.toSummary(tx));
  }

  listAllTransactions(): PatientPaymentSummary[] {
    return Array.from(this.transactions.values()).map((tx) => this.toSummary(tx));
  }

  async initiatePaymentAsync(input: {
    service: Service;
    hold_id?: string;
    idempotency_key?: string;
  }): Promise<{ transaction: PaymentTransaction; reused: boolean }> {
    if (!this.supabase) return this.initiatePayment(input);
    if (!input.service?.id) {
      throw new DomainError('SERVICE_NOT_FOUND', 'Valid service is required for payment.', 404);
    }

    const cleanKey = input.idempotency_key?.trim();
    if (cleanKey) {
      const { data: existingRow, error: existingErr } = await this.supabase
        .from('payment_transactions')
        .select('*')
        .eq('idempotency_key', cleanKey)
        .maybeSingle();
      if (existingErr) {
        throw new DomainError('DATABASE_ERROR', `Failed to check payment idempotency: ${existingErr.message}`, 500);
      }
      if (existingRow) {
        const existing = this.mapRow(existingRow as Record<string, unknown>);
        if (existing.status === 'initiated' || existing.status === 'succeeded') {
          this.transactions.set(existing.id, existing);
          return { transaction: { ...existing }, reused: true };
        }
      }
    }

    const now = new Date().toISOString();
    const tx: PaymentTransaction = {
      id: crypto.randomUUID(),
      gateway: 'razorpay_sandbox',
      order_id: `order_${crypto.randomBytes(8).toString('hex')}`,
      amount_inr: resolveServiceFeeInr(input.service),
      currency: 'INR',
      status: 'initiated',
      hold_id: input.hold_id,
      service_id: input.service.id,
      idempotency_key: cleanKey,
      checkout_token: crypto.randomBytes(24).toString('hex'),
      mode: 'sandbox',
      created_at: now,
      updated_at: now,
    };

    const { error } = await this.supabase.from('payment_transactions').insert({
      id: tx.id,
      gateway: tx.gateway,
      order_id: tx.order_id,
      amount_inr: tx.amount_inr,
      currency: tx.currency,
      status: tx.status,
      hold_id: tx.hold_id || null,
      service_id: tx.service_id,
      clinic_id: input.service.clinic_id || DEFAULT_CLINIC_ID,
      idempotency_key: tx.idempotency_key || null,
      checkout_token: tx.checkout_token,
      mode: tx.mode,
      created_at: tx.created_at,
      updated_at: tx.updated_at,
    });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to create payment transaction: ${error.message}`, 500);
    }

    this.transactions.set(tx.id, tx);
    if (cleanKey) this.idempotencyIndex.set(cleanKey, tx.id);
    return { transaction: { ...tx }, reused: false };
  }

  async verifyPaymentAsync(input: {
    transaction_id: string;
    order_id: string;
    payment_id?: string;
    signature?: string;
    outcome?: 'succeeded' | 'failed' | 'timeout';
    failure_reason?: string;
  }): Promise<{ transaction: PaymentTransaction; holdIdToRelease?: string }> {
    if (!this.supabase) return this.verifyPayment(input);
    const tx = await this.getTransactionByIdDb(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.order_id !== String(input.order_id || '')) {
      throw new DomainError('ORDER_MISMATCH', 'Payment order_id does not match transaction.', 400);
    }
    if (tx.booking_reference) {
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'This payment has already been used to confirm an appointment.',
        409
      );
    }
    if (tx.status === 'succeeded') {
      if (input.payment_id && tx.payment_id === input.payment_id) {
        return { transaction: { ...tx } };
      }
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'Payment has already succeeded for this order.',
        409
      );
    }

    if (input.outcome === 'failed' || input.outcome === 'timeout') {
      tx.status = input.outcome;
      tx.failure_reason =
        input.failure_reason ||
        (input.outcome === 'timeout'
          ? 'Payment gateway confirmation timed out.'
          : 'Payment was declined in sandbox.');
      tx.updated_at = new Date().toISOString();
      await this.updateTransactionDb(tx);
      return { transaction: { ...tx }, holdIdToRelease: tx.hold_id };
    }

    const paymentId = String(input.payment_id || '').trim();
    const signature = String(input.signature || '').trim();
    if (!paymentId || !signature) {
      throw new DomainError(
        'INVALID_PAYMENT_SIGNATURE',
        'Backend payment verification requires valid payment_id and HMAC signature.',
        401
      );
    }

    const expectedSig = this.computeOrderSignature(tx.order_id, paymentId);
    if (!this.safeEqualHex(signature, expectedSig)) {
      tx.status = 'failed';
      tx.failure_reason = 'HMAC signature verification failed.';
      tx.updated_at = new Date().toISOString();
      await this.updateTransactionDb(tx);
      throw new DomainError(
        'INVALID_PAYMENT_SIGNATURE',
        'Payment signature verification failed.',
        401
      );
    }

    tx.status = 'succeeded';
    tx.payment_id = paymentId;
    tx.updated_at = new Date().toISOString();
    await this.updateTransactionDb(tx);
    return { transaction: { ...tx } };
  }

  async simulateSandboxCheckoutAsync(input: {
    transaction_id: string;
    checkout_token: string;
    outcome: 'succeeded' | 'failed' | 'timeout';
  }): Promise<{ transaction: PaymentTransaction; holdIdToRelease?: string }> {
    if (!this.supabase) return this.simulateSandboxCheckout(input);
    const tx = await this.getTransactionByIdDb(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.mode !== 'sandbox') {
      throw new DomainError('SANDBOX_DISABLED', 'Sandbox simulator is disabled in live mode.', 403);
    }
    if (!input.checkout_token || tx.checkout_token !== input.checkout_token) {
      throw new DomainError('INVALID_CHECKOUT_TOKEN', 'Invalid sandbox checkout session token.', 401);
    }
    if (input.outcome === 'succeeded') {
      const paymentId = `pay_${crypto.randomBytes(8).toString('hex')}`;
      const sig = this.computeOrderSignature(tx.order_id, paymentId);
      return this.verifyPaymentAsync({
        transaction_id: tx.id,
        order_id: tx.order_id,
        payment_id: paymentId,
        signature: sig,
      });
    }
    return this.verifyPaymentAsync({
      transaction_id: tx.id,
      order_id: tx.order_id,
      outcome: input.outcome,
    });
  }

  async processWebhookAsync(
    rawPayload: string,
    headerSignature: string | undefined,
    body: {
      event?: string;
      order_id?: string;
      payment_id?: string;
      reason?: string;
    }
  ): Promise<{ transaction: PaymentTransaction; holdIdToRelease?: string }> {
    if (!this.supabase) return this.processWebhook(rawPayload, headerSignature, body);
    const expected = this.computeWebhookSignature(rawPayload);
    if (!headerSignature || !this.safeEqualHex(headerSignature, expected)) {
      throw new DomainError('INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature mismatch.', 401);
    }

    const orderId = String(body.order_id || '');
    const { data, error } = await this.supabase
      .from('payment_transactions')
      .select('*')
      .eq('order_id', orderId)
      .maybeSingle();
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to look up webhook order: ${error.message}`, 500);
    }
    if (!data) {
      throw new DomainError('PAYMENT_NOT_FOUND', `No transaction for order "${orderId}".`, 404);
    }
    const tx = this.mapRow(data as Record<string, unknown>);
    const evt = String(body.event || '').toLowerCase();
    if (evt === 'payment.captured') {
      if (tx.status === 'succeeded') {
        return { transaction: { ...tx } };
      }
      tx.status = 'succeeded';
      tx.payment_id = body.payment_id || tx.payment_id || `pay_wh_${crypto.randomBytes(6).toString('hex')}`;
      tx.updated_at = new Date().toISOString();
      await this.updateTransactionDb(tx);
      return { transaction: { ...tx } };
    }
    if (evt === 'payment.failed' || evt === 'payment.timeout') {
      tx.status = evt === 'payment.timeout' ? 'timeout' : 'failed';
      tx.failure_reason = body.reason || `Gateway webhook reported ${evt}`;
      tx.updated_at = new Date().toISOString();
      await this.updateTransactionDb(tx);
      return { transaction: { ...tx }, holdIdToRelease: tx.hold_id };
    }
    throw new DomainError('UNSUPPORTED_WEBHOOK_EVENT', `Unsupported webhook event "${evt}".`, 400);
  }

  async assertPaidForBookingAsync(input: {
    transaction_id: string;
    service_id: string;
    hold_id?: string;
  }): Promise<PaymentTransaction> {
    if (!this.supabase) return this.assertPaidForBooking(input);
    const tx = await this.getTransactionByIdDb(String(input.transaction_id || ''));
    if (!tx) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment transaction was not found.', 404);
    }
    if (tx.status !== 'succeeded') {
      throw new DomainError(
        'PAYMENT_NOT_VERIFIED',
        `Payment status is "${tx.status}". Appointment cannot be confirmed until payment succeeds.`,
        402
      );
    }
    if (tx.service_id !== input.service_id) {
      throw new DomainError(
        'PAYMENT_SERVICE_MISMATCH',
        'Payment transaction does not match selected service.',
        409
      );
    }
    if (tx.booking_reference) {
      throw new DomainError(
        'DUPLICATE_PAYMENT',
        'Payment has already been applied to an existing booking.',
        409
      );
    }
    if (tx.hold_id && input.hold_id && tx.hold_id !== input.hold_id) {
      throw new DomainError(
        'PAYMENT_HOLD_MISMATCH',
        'Payment transaction does not match active slot hold.',
        409
      );
    }
    return { ...tx };
  }

  async linkBookingReferenceAsync(transactionId: string, bookingReference: string): Promise<void> {
    if (!this.supabase) {
      this.linkBookingReference(transactionId, bookingReference);
      return;
    }
    const now = new Date().toISOString();
    const { error } = await this.supabase
      .from('payment_transactions')
      .update({ booking_reference: bookingReference, updated_at: now })
      .eq('id', transactionId)
      .is('booking_reference', null);
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to link payment to booking: ${error.message}`, 500);
    }
    const cached = this.transactions.get(transactionId);
    if (cached) {
      cached.booking_reference = bookingReference;
      cached.updated_at = now;
    }
  }

  async listTransactionsForBookingRefsAsync(bookingRefs: string[]): Promise<PatientPaymentSummary[]> {
    if (!this.supabase) return this.listTransactionsForBookingRefs(bookingRefs);
    if (bookingRefs.length === 0) return [];
    const { data, error } = await this.supabase
      .from('payment_transactions')
      .select('*')
      .in('booking_reference', bookingRefs)
      .order('created_at', { ascending: false });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to fetch patient payments: ${error.message}`, 500);
    }
    return ((data || []) as Record<string, unknown>[]).map((r) => this.toSummary(this.mapRow(r)));
  }

  async listAllTransactionsAsync(): Promise<PatientPaymentSummary[]> {
    if (!this.supabase) return this.listAllTransactions();
    const { data, error } = await this.supabase
      .from('payment_transactions')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) {
      throw new DomainError('DATABASE_ERROR', `Failed to fetch all payments: ${error.message}`, 500);
    }
    return ((data || []) as Record<string, unknown>[]).map((r) => this.toSummary(this.mapRow(r)));
  }
}
