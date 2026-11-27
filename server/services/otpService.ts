import crypto from 'node:crypto';
import type { OtpChallengeResult, OtpVerifyResult } from '../../shared/types';
import { isValidPhone } from '../lib/time';
import { DomainError } from '../repositories/types';

export interface SmsOtpProvider {
  readonly channel: 'sms' | 'whatsapp';
  readonly mode: 'test' | 'live';
  sendOtp(input: {
    phone: string;
    otp: string;
    channel?: 'sms' | 'whatsapp';
  }): Promise<{ delivered: boolean; previewOtp?: string }>;
}

/**
 * Test-mode SMS/WhatsApp provider for local & hackathon verification.
 * Returns previewOtp only in explicit test mode so frontends can display a sandbox toast,
 * while backend state still stores and verifies only the salted HMAC-SHA256 digest.
 */
export class TestModeSmsProvider implements SmsOtpProvider {
  readonly channel = 'sms' as const;
  readonly mode = 'test' as const;

  async sendOtp(input: {
    phone: string;
    otp: string;
    channel?: 'sms' | 'whatsapp';
  }): Promise<{ delivered: boolean; previewOtp?: string }> {
    if (!isValidPhone(input.phone)) {
      throw new DomainError('INVALID_PHONE', 'Valid phone number is required for OTP delivery.');
    }
    return {
      delivered: true,
      previewOtp: input.otp,
    };
  }
}

interface StoredOtpChallenge {
  id: string;
  phoneNormalized: string;
  otpHmacHex: string;
  salt: string;
  expiresAtMs: number;
  attempts: number;
  maxAttempts: number;
  verified: boolean;
  locked: boolean;
  holdId?: string;
  adapterId?: string;
  channel: 'sms' | 'whatsapp';
}

interface VerifiedOtpTokenPayload {
  challenge_id: string;
  phone: string;
  hold_id?: string;
  exp: number;
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `***-***-${digits.slice(-4)}`;
}

export class OtpService {
  private challenges = new Map<string, StoredOtpChallenge>();

  constructor(
    private secret: string,
    private provider: SmsOtpProvider = new TestModeSmsProvider()
  ) {}

  private computeOtpDigest(challengeId: string, salt: string, otp: string): string {
    return crypto
      .createHmac('sha256', this.secret)
      .update(`${challengeId}:${salt}:${otp.trim()}`)
      .digest('hex');
  }

  private signVerificationToken(payload: VerifiedOtpTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(`otp-token:${encoded}`).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifySignedToken(token: string, expectedPhone?: string): VerifiedOtpTokenPayload {
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new DomainError('INVALID_OTP_TOKEN', 'Invalid OTP verification token.', 401);
    }
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.secret)
      .update(`otp-token:${encoded}`)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new DomainError('INVALID_OTP_TOKEN', 'OTP verification signature mismatch.', 401);
    }
    let payload: VerifiedOtpTokenPayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as VerifiedOtpTokenPayload;
    } catch {
      throw new DomainError('INVALID_OTP_TOKEN', 'Malformed OTP verification token.', 401);
    }
    if (!payload.exp || payload.exp < Date.now()) {
      throw new DomainError('OTP_TOKEN_EXPIRED', 'OTP verification token has expired.', 401);
    }
    if (expectedPhone) {
      const normalized = expectedPhone.replace(/\D/g, '');
      if (normalized && payload.phone !== normalized) {
        throw new DomainError('OTP_PHONE_MISMATCH', 'Verified phone does not match booking phone.', 401);
      }
    }
    return payload;
  }

  async requestOtp(input: {
    phone: string;
    hold_id?: string;
    adapter_id?: string;
    channel?: 'sms' | 'whatsapp';
    ttl_seconds?: number;
    max_attempts?: number;
  }): Promise<OtpChallengeResult> {
    if (!input.phone || !isValidPhone(input.phone)) {
      throw new DomainError('INVALID_PHONE', 'Please enter a valid phone number (minimum 7 digits).');
    }

    const challengeId = crypto.randomUUID();
    const salt = crypto.randomBytes(16).toString('hex');
    const otp = crypto.randomInt(100000, 1000000).toString();
    const ttlSeconds = Math.min(600, Math.max(1, Number(input.ttl_seconds ?? 300)));
    const maxAttempts = Math.min(5, Math.max(1, Number(input.max_attempts ?? 3)));
    const expiresAtMs = Date.now() + ttlSeconds * 1000;
    const channel = input.channel === 'whatsapp' ? 'whatsapp' : 'sms';

    const record: StoredOtpChallenge = {
      id: challengeId,
      phoneNormalized: input.phone.replace(/\D/g, ''),
      otpHmacHex: this.computeOtpDigest(challengeId, salt, otp),
      salt,
      expiresAtMs,
      attempts: 0,
      maxAttempts,
      verified: false,
      locked: false,
      holdId: input.hold_id,
      adapterId: input.adapter_id,
      channel,
    };

    this.challenges.set(challengeId, record);
    const delivery = await this.provider.sendOtp({ phone: input.phone, otp, channel });

    return {
      challenge_id: challengeId,
      destination_masked: maskPhone(input.phone),
      expires_at: new Date(expiresAtMs).toISOString(),
      max_attempts: maxAttempts,
      mode: 'test',
      test_otp: delivery.previewOtp,
      hold_id: input.hold_id,
    };
  }

  verifyOtp(input: { challenge_id: string; otp: string }): {
    result: OtpVerifyResult;
    holdIdToRelease?: string;
    adapterId?: string;
  } {
    const challenge = this.challenges.get(String(input.challenge_id || ''));
    if (!challenge) {
      throw new DomainError('OTP_CHALLENGE_NOT_FOUND', 'OTP challenge not found. Request a new code.', 404);
    }
    if (challenge.locked) {
      throw new DomainError(
        'OTP_MAX_ATTEMPTS',
        'Maximum OTP retry attempts reached. Any held slot was released.',
        429
      );
    }
    if (challenge.verified) {
      throw new DomainError('OTP_ALREADY_USED', 'This OTP challenge has already been verified.', 409);
    }
    if (Date.now() > challenge.expiresAtMs) {
      challenge.locked = true;
      throw new DomainError('OTP_EXPIRED', 'OTP has expired. Please request a new code.', 410);
    }

    const candidate = String(input.otp || '').trim();
    if (!/^\d{6}$/.test(candidate)) {
      challenge.attempts += 1;
      const remaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
      if (challenge.attempts >= challenge.maxAttempts) {
        challenge.locked = true;
        return {
          result: {
            verified: false,
            verification_token: '',
            expires_at: new Date(challenge.expiresAtMs).toISOString(),
            attempts_remaining: 0,
            hold_id: challenge.holdId,
          },
          holdIdToRelease: challenge.holdId,
          adapterId: challenge.adapterId,
        };
      }
      throw new DomainError(
        'OTP_INVALID',
        `Enter a valid 6-digit OTP (${remaining} attempt${remaining === 1 ? '' : 's'} remaining).`,
        400
      );
    }

    const actualHex = this.computeOtpDigest(challenge.id, challenge.salt, candidate);
    const a = Buffer.from(actualHex, 'hex');
    const b = Buffer.from(challenge.otpHmacHex, 'hex');
    const match = a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!match) {
      challenge.attempts += 1;
      const remaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
      if (challenge.attempts >= challenge.maxAttempts) {
        challenge.locked = true;
        return {
          result: {
            verified: false,
            verification_token: '',
            expires_at: new Date(challenge.expiresAtMs).toISOString(),
            attempts_remaining: 0,
            hold_id: challenge.holdId,
          },
          holdIdToRelease: challenge.holdId,
          adapterId: challenge.adapterId,
        };
      }
      throw new DomainError(
        'OTP_MISMATCH',
        `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        401
      );
    }

    challenge.verified = true;
    const tokenExp = Date.now() + 1000 * 60 * 15; // 15 min booking confirmation token
    const token = this.signVerificationToken({
      challenge_id: challenge.id,
      phone: challenge.phoneNormalized,
      hold_id: challenge.holdId,
      exp: tokenExp,
    });

    return {
      result: {
        verified: true,
        verification_token: token,
        expires_at: new Date(tokenExp).toISOString(),
        attempts_remaining: Math.max(0, challenge.maxAttempts - challenge.attempts),
        hold_id: challenge.holdId,
      },
    };
  }
}
