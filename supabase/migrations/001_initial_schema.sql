-- SmartBook AI: Initial PostgreSQL / Supabase Migration
-- Includes tables, constraints, indexes, overlap exclusion, and atomic RPCs.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 1. Customers
CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  email TEXT NOT NULL CHECK (position('@' in email) > 1),
  phone TEXT NOT NULL CHECK (char_length(regexp_replace(phone, '\D', '', 'g')) >= 7),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_email_lower ON customers (lower(email));
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers (phone);

-- 2. Services
CREATE TABLE IF NOT EXISTS services (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  service_name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 480),
  is_active BOOLEAN NOT NULL DEFAULT true
);

-- 3. Providers
CREATE TABLE IF NOT EXISTS providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name TEXT NOT NULL,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_providers_service_id ON providers (service_id);

-- 4. Availability Slots
CREATE TABLE IF NOT EXISTS availability_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id UUID NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  slot_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'booked', 'blocked')),
  CONSTRAINT chk_slot_time_order CHECK (end_time > start_time)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_slots_provider_date_start
  ON availability_slots (provider_id, slot_date, start_time);

CREATE INDEX IF NOT EXISTS idx_slots_lookup
  ON availability_slots (slot_date, status, provider_id);

ALTER TABLE availability_slots
  DROP CONSTRAINT IF EXISTS no_overlapping_slots_per_provider;

ALTER TABLE availability_slots
  ADD CONSTRAINT no_overlapping_slots_per_provider
  EXCLUDE USING gist (
    provider_id WITH =,
    tsrange(slot_date + start_time, slot_date + end_time, '[)') WITH &&
  );

-- 5. Bookings
CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_reference TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  provider_id UUID NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  appointment_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled', 'rescheduled', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_booking_time_order CHECK (end_time > start_time)
);

CREATE INDEX IF NOT EXISTS idx_bookings_customer_id ON bookings (customer_id);
CREATE INDEX IF NOT EXISTS idx_bookings_provider_date ON bookings (provider_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_bookings_reference ON bookings (booking_reference);

-- Database-level protection against double bookings & overlapping confirmed appointments
ALTER TABLE bookings
  DROP CONSTRAINT IF EXISTS no_overlapping_confirmed_bookings;

ALTER TABLE bookings
  ADD CONSTRAINT no_overlapping_confirmed_bookings
  EXCLUDE USING gist (
    provider_id WITH =,
    tsrange(appointment_date + start_time, appointment_date + end_time, '[)') WITH &&
  )
  WHERE (status = 'confirmed');

-- Enable Row Level Security (backend uses service_role key; public reads allowed for catalog/slots)
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE services ENABLE ROW LEVEL SECURITY;
ALTER TABLE providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE availability_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read active services" ON services;
CREATE POLICY "Public read active services" ON services FOR SELECT USING (is_active = true);

DROP POLICY IF EXISTS "Public read active providers" ON providers;
CREATE POLICY "Public read active providers" ON providers FOR SELECT USING (is_active = true);

DROP POLICY IF EXISTS "Public read available slots" ON availability_slots;
CREATE POLICY "Public read available slots" ON availability_slots FOR SELECT USING (status = 'available');

-- Atomic Booking RPC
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
BEGIN
  IF p_appointment_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'PAST_APPOINTMENT: Cannot book an appointment in the past';
  END IF;

  SELECT * INTO v_service FROM services WHERE id = p_service_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SERVICE_NOT_FOUND: Selected service is unavailable';
  END IF;

  SELECT * INTO v_provider FROM providers
   WHERE id = p_provider_id AND service_id = p_service_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROVIDER_NOT_FOUND: Selected provider is unavailable for this service';
  END IF;

  v_end_time := p_start_time + make_interval(mins => v_service.duration_minutes);

  -- Lock the availability slot row
  IF p_slot_id IS NOT NULL THEN
    SELECT * INTO v_slot FROM availability_slots
     WHERE id = p_slot_id
     FOR UPDATE;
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

  -- Upsert customer by email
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

  -- Prevent duplicate booking by same customer for same service/date/time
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

  -- Recheck overlapping confirmed bookings for provider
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

-- Atomic Reschedule RPC
CREATE OR REPLACE FUNCTION reschedule_appointment(
  p_booking_reference TEXT,
  p_new_provider_id UUID,
  p_new_slot_id UUID,
  p_new_date DATE,
  p_new_start_time TIME
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_booking bookings%ROWTYPE;
  v_service services%ROWTYPE;
  v_provider providers%ROWTYPE;
  v_customer customers%ROWTYPE;
  v_new_slot availability_slots%ROWTYPE;
  v_new_end_time TIME;
  v_target_provider_id UUID;
BEGIN
  IF p_new_date < CURRENT_DATE THEN
    RAISE EXCEPTION 'PAST_APPOINTMENT: Cannot reschedule to a past date';
  END IF;

  SELECT * INTO v_booking FROM bookings
   WHERE booking_reference = upper(trim(p_booking_reference))
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_NOT_FOUND: Invalid booking reference';
  END IF;

  IF v_booking.status = 'cancelled' THEN
    RAISE EXCEPTION 'BOOKING_CANCELLED: Cancelled appointments cannot be rescheduled';
  END IF;

  SELECT * INTO v_service FROM services WHERE id = v_booking.service_id;
  v_target_provider_id := COALESCE(p_new_provider_id, v_booking.provider_id);

  SELECT * INTO v_provider FROM providers
   WHERE id = v_target_provider_id AND service_id = v_booking.service_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROVIDER_NOT_FOUND: Selected provider cannot perform this service';
  END IF;

  v_new_end_time := p_new_start_time + make_interval(mins => v_service.duration_minutes);

  IF p_new_slot_id IS NOT NULL THEN
    SELECT * INTO v_new_slot FROM availability_slots WHERE id = p_new_slot_id FOR UPDATE;
  ELSE
    SELECT * INTO v_new_slot FROM availability_slots
     WHERE provider_id = v_target_provider_id
       AND slot_date = p_new_date
       AND start_time = p_new_start_time
     FOR UPDATE;
  END IF;

  IF NOT FOUND OR v_new_slot.status <> 'available' THEN
    RAISE EXCEPTION 'SLOT_UNAVAILABLE: Target time slot is unavailable';
  END IF;

  IF v_new_slot.end_time < v_new_end_time THEN
    RAISE EXCEPTION 'DURATION_EXCEEDS_SLOT: Target slot is shorter than required service duration';
  END IF;

  IF EXISTS (
    SELECT 1 FROM bookings
     WHERE id <> v_booking.id
       AND provider_id = v_target_provider_id
       AND status = 'confirmed'
       AND tsrange(appointment_date + start_time, appointment_date + end_time, '[)')
           && tsrange(p_new_date + p_new_start_time, p_new_date + v_new_end_time, '[)')
  ) THEN
    RAISE EXCEPTION 'SLOT_OVERLAP: Target time overlaps another confirmed booking';
  END IF;

  -- Release old booked slot if present
  UPDATE availability_slots
     SET status = 'available'
   WHERE provider_id = v_booking.provider_id
     AND slot_date = v_booking.appointment_date
     AND start_time = v_booking.start_time
     AND status = 'booked';

  -- Occupy new slot
  UPDATE availability_slots SET status = 'booked' WHERE id = v_new_slot.id;

  -- Update booking
  UPDATE bookings
     SET provider_id = v_target_provider_id,
         appointment_date = p_new_date,
         start_time = p_new_start_time,
         end_time = v_new_end_time,
         status = 'confirmed'
   WHERE id = v_booking.id
   RETURNING * INTO v_booking;

  SELECT * INTO v_customer FROM customers WHERE id = v_booking.customer_id;

  RETURN jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'customer', to_jsonb(v_customer),
    'service', to_jsonb(v_service),
    'provider', to_jsonb(v_provider)
  );
END;
$$;

-- Atomic Cancel RPC
CREATE OR REPLACE FUNCTION cancel_appointment(p_booking_reference TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_booking bookings%ROWTYPE;
  v_service services%ROWTYPE;
  v_provider providers%ROWTYPE;
  v_customer customers%ROWTYPE;
BEGIN
  SELECT * INTO v_booking FROM bookings
   WHERE booking_reference = upper(trim(p_booking_reference))
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_NOT_FOUND: Invalid booking reference';
  END IF;

  IF v_booking.status = 'cancelled' THEN
    RAISE EXCEPTION 'ALREADY_CANCELLED: This appointment is already cancelled';
  END IF;

  UPDATE bookings SET status = 'cancelled' WHERE id = v_booking.id RETURNING * INTO v_booking;

  UPDATE availability_slots
     SET status = 'available'
   WHERE provider_id = v_booking.provider_id
     AND slot_date = v_booking.appointment_date
     AND start_time = v_booking.start_time
     AND status = 'booked';

  SELECT * INTO v_customer FROM customers WHERE id = v_booking.customer_id;
  SELECT * INTO v_service FROM services WHERE id = v_booking.service_id;
  SELECT * INTO v_provider FROM providers WHERE id = v_booking.provider_id;

  RETURN jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'customer', to_jsonb(v_customer),
    'service', to_jsonb(v_service),
    'provider', to_jsonb(v_provider)
  );
END;
$$;
