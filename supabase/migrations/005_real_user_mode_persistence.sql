-- Migration 005: Real User Mode Persistence Extensions (Prepared for review — do NOT auto-apply without approval)
-- Adds clinic_settings table, payment_transactions checkout_token/mode columns,
-- consent_records clinic/patient references, and consistent RLS policies.

CREATE TABLE IF NOT EXISTS clinic_settings (
  clinic_id UUID PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_name TEXT NOT NULL,
  logo_url TEXT NOT NULL DEFAULT '',
  primary_color TEXT NOT NULL DEFAULT '#0f766e',
  welcome_message TEXT NOT NULL DEFAULT 'Hello! Book an appointment, check doctor availability, or manage your visit.',
  widget_position TEXT NOT NULL DEFAULT 'bottom-right' CHECK (widget_position IN ('bottom-right', 'bottom-left')),
  public_api_base_url TEXT NOT NULL DEFAULT '',
  reception_phone TEXT NOT NULL DEFAULT '+91 80 4123 9900',
  selected_adapter_id TEXT NOT NULL DEFAULT 'local-clinic',
  google_calendar_id TEXT NOT NULL DEFAULT '',
  fhir_base_url TEXT NOT NULL DEFAULT '',
  working_hours_start TEXT NOT NULL DEFAULT '09:00',
  working_hours_end TEXT NOT NULL DEFAULT '19:00',
  working_days INTEGER[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6],
  holiday_dates TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  default_fee_inr INTEGER NOT NULL DEFAULT 500 CHECK (default_fee_inr >= 0),
  service_fees_inr JSONB NOT NULL DEFAULT '{}'::jsonb,
  require_payment_before_confirm BOOLEAN NOT NULL DEFAULT false,
  require_otp_before_confirm BOOLEAN NOT NULL DEFAULT false,
  allow_rescheduling BOOLEAN NOT NULL DEFAULT true,
  allow_cancellation BOOLEAN NOT NULL DEFAULT true,
  reschedule_cutoff_hours INTEGER NOT NULL DEFAULT 2,
  cancellation_cutoff_hours INTEGER NOT NULL DEFAULT 2,
  faqs JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE clinic_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS clinic_settings_public_read ON clinic_settings;
CREATE POLICY clinic_settings_public_read ON clinic_settings
  FOR SELECT USING (true);

DROP POLICY IF EXISTS clinic_settings_admin_write ON clinic_settings;
CREATE POLICY clinic_settings_admin_write ON clinic_settings
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = clinic_settings.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = clinic_settings.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS checkout_token TEXT;

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live'));

ALTER TABLE consent_records
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE SET NULL;

ALTER TABLE consent_records
  ADD COLUMN IF NOT EXISTS patient_account_id UUID REFERENCES patient_accounts(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS patient_own_payments_select ON payment_transactions;
CREATE POLICY patient_own_payments_select ON payment_transactions
  FOR SELECT USING (
    booking_reference IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM bookings b
      JOIN customers c ON c.id = b.customer_id
      WHERE b.booking_reference = payment_transactions.booking_reference
        AND lower(c.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    )
  );

DROP POLICY IF EXISTS patient_self_insert ON patient_accounts;
CREATE POLICY patient_self_insert ON patient_accounts
  FOR INSERT WITH CHECK (auth.uid() = auth_user_id);
