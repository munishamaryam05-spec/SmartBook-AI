-- Migration 004: Three-Workspace Multi-Clinic & RBAC Extensions (Prepared for review — do NOT auto-apply without approval)
-- Adds clinics, clinic_memberships, patient_accounts, clinic_id scoping, and Row Level Security policies.

CREATE TABLE IF NOT EXISTS clinics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  city TEXT NOT NULL DEFAULT 'Bengaluru',
  contact_email TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended')),
  subscription_plan TEXT NOT NULL DEFAULT 'growth' CHECK (subscription_plan IN ('starter', 'growth', 'enterprise')),
  billing_status TEXT NOT NULL DEFAULT 'active' CHECK (billing_status IN ('trial', 'active', 'past_due', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO clinics (id, name, slug, city, contact_email, contact_phone, status, subscription_plan, billing_status)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'SmartBook Multispecialty Clinic',
  'smartbook-main',
  'Bengaluru',
  'admin@smartbook.ai',
  '+91 80 4123 9900',
  'active',
  'growth',
  'active'
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS clinic_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'clinic_admin' CHECK (role IN ('clinic_admin', 'receptionist')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (clinic_id, email)
);

CREATE TABLE IF NOT EXISTS patient_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  preferred_language TEXT DEFAULT 'en',
  notifications_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE services
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE DEFAULT '00000000-0000-4000-8000-000000000001';

ALTER TABLE providers
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE DEFAULT '00000000-0000-4000-8000-000000000001';

ALTER TABLE availability_slots
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE DEFAULT '00000000-0000-4000-8000-000000000001';

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE DEFAULT '00000000-0000-4000-8000-000000000001';

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS patient_account_id UUID REFERENCES patient_accounts(id) ON DELETE SET NULL;

ALTER TABLE payment_transactions
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE SET NULL DEFAULT '00000000-0000-4000-8000-000000000001';

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id) ON DELETE SET NULL;

ALTER TABLE clinics ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_accounts ENABLE ROW LEVEL SECURITY;

-- Patients can read/update only their own account row
DROP POLICY IF EXISTS patient_self_select ON patient_accounts;
CREATE POLICY patient_self_select ON patient_accounts
  FOR SELECT USING (auth.uid() = auth_user_id);

DROP POLICY IF EXISTS patient_self_update ON patient_accounts;
CREATE POLICY patient_self_update ON patient_accounts
  FOR UPDATE USING (auth.uid() = auth_user_id);

-- Clinic admins can view their own clinic and memberships
DROP POLICY IF EXISTS clinic_member_select ON clinics;
CREATE POLICY clinic_member_select ON clinics
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = clinics.id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

DROP POLICY IF EXISTS clinic_membership_self_select ON clinic_memberships;
CREATE POLICY clinic_membership_self_select ON clinic_memberships
  FOR SELECT USING (
    lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

-- Patients can read only their own bookings; clinic admins can read their own clinic's bookings
DROP POLICY IF EXISTS bookings_owner_or_clinic_select ON bookings;
CREATE POLICY bookings_owner_or_clinic_select ON bookings
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM customers c
      WHERE c.id = bookings.customer_id
        AND lower(c.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    )
    OR EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = bookings.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

-- Public read of active clinic catalog (services, providers, slots)
DROP POLICY IF EXISTS services_public_read ON services;
CREATE POLICY services_public_read ON services FOR SELECT USING (true);

DROP POLICY IF EXISTS providers_public_read ON providers;
CREATE POLICY providers_public_read ON providers FOR SELECT USING (true);

DROP POLICY IF EXISTS slots_public_read ON availability_slots;
CREATE POLICY slots_public_read ON availability_slots FOR SELECT USING (true);

-- Clinic admins can view their own clinic's audit logs and payments
DROP POLICY IF EXISTS clinic_audit_select ON audit_logs;
CREATE POLICY clinic_audit_select ON audit_logs
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = audit_logs.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

DROP POLICY IF EXISTS clinic_payments_select ON payment_transactions;
CREATE POLICY clinic_payments_select ON payment_transactions
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = payment_transactions.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

-- Multi-clinic atomic booking RPC: copies clinic_id from the selected service while preserving all 001 safeguards
CREATE OR REPLACE FUNCTION book_appointment(
  p_service_id UUID,
  p_provider_id UUID,
  p_slot_id UUID,
  p_appointment_date DATE,
  p_start_time TIME,
  p_full_name TEXT,
  p_email TEXT,
  p_phone TEXT,
  p_booking_reference TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_service services%ROWTYPE;
  v_provider providers%ROWTYPE;
  v_slot availability_slots%ROWTYPE;
  v_customer customers%ROWTYPE;
  v_booking bookings%ROWTYPE;
  v_end_time TIME;
  v_clinic_id UUID;
BEGIN
  IF p_appointment_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'PAST_APPOINTMENT: Cannot book an appointment in the past';
  END IF;

  SELECT * INTO v_service FROM services WHERE id = p_service_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SERVICE_NOT_FOUND: Selected service is unavailable';
  END IF;

  v_clinic_id := COALESCE(v_service.clinic_id, '00000000-0000-4000-8000-000000000001'::UUID);

  SELECT * INTO v_provider FROM providers
   WHERE id = p_provider_id AND service_id = p_service_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROVIDER_NOT_FOUND: Selected provider is unavailable for this service';
  END IF;

  v_end_time := p_start_time + make_interval(mins => v_service.duration_minutes);

  IF p_slot_id IS NOT NULL THEN
    SELECT * INTO v_slot FROM availability_slots WHERE id = p_slot_id FOR UPDATE;
  ELSE
    SELECT * INTO v_slot FROM availability_slots
     WHERE provider_id = p_provider_id
       AND slot_date = p_appointment_date
       AND start_time = p_start_time
     FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SLOT_NOT_FOUND: Requested time slot does not exist';
  END IF;

  IF v_slot.status <> 'available' THEN
    RAISE EXCEPTION 'SLOT_UNAVAILABLE: This time slot is no longer available';
  END IF;

  IF v_slot.provider_id <> p_provider_id OR v_slot.slot_date <> p_appointment_date OR v_slot.start_time <> p_start_time THEN
    RAISE EXCEPTION 'SLOT_MISMATCH: Slot details do not match provider, date, or time';
  END IF;

  IF v_slot.end_time < v_end_time THEN
    RAISE EXCEPTION 'DURATION_EXCEEDS_SLOT: Slot duration is shorter than required service duration';
  END IF;

  SELECT * INTO v_customer FROM customers WHERE lower(email) = lower(trim(p_email)) FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO customers (full_name, email, phone)
    VALUES (trim(p_full_name), lower(trim(p_email)), trim(p_phone))
    RETURNING * INTO v_customer;
  ELSE
    UPDATE customers
       SET full_name = trim(p_full_name),
           phone = trim(p_phone)
     WHERE id = v_customer.id
     RETURNING * INTO v_customer;
  END IF;

  IF EXISTS (
    SELECT 1 FROM bookings
     WHERE customer_id = v_customer.id
       AND service_id = p_service_id
       AND appointment_date = p_appointment_date
       AND start_time = p_start_time
       AND status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_BOOKING: You already have a confirmed booking for this time';
  END IF;

  IF EXISTS (
    SELECT 1 FROM bookings
     WHERE provider_id = p_provider_id
       AND status = 'confirmed'
       AND tsrange(appointment_date + start_time, appointment_date + end_time, '[)')
           && tsrange(p_appointment_date + p_start_time, p_appointment_date + v_end_time, '[)')
  ) THEN
    RAISE EXCEPTION 'SLOT_OVERLAP: Provider already has a confirmed overlapping booking';
  END IF;

  UPDATE availability_slots SET status = 'booked' WHERE id = v_slot.id;

  INSERT INTO bookings (
    clinic_id,
    booking_reference,
    customer_id,
    service_id,
    provider_id,
    appointment_date,
    start_time,
    end_time,
    status
  )
  VALUES (
    v_clinic_id,
    p_booking_reference,
    v_customer.id,
    p_service_id,
    p_provider_id,
    p_appointment_date,
    p_start_time,
    v_end_time,
    'confirmed'
  )
  RETURNING * INTO v_booking;

  RETURN jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'customer', to_jsonb(v_customer),
    'service', to_jsonb(v_service),
    'provider', to_jsonb(v_provider)
  );
END;
$$;
