-- Migration 006: Live OPD Queue & Doctor Availability Tracker (Prepared for review — do NOT auto-apply without approval)
-- Isolated table for checked-in OPD queue tokens and statuses, keeping appointment status separate.

CREATE TABLE IF NOT EXISTS opd_queue_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  booking_reference TEXT NOT NULL,
  provider_id UUID NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  provider_name TEXT NOT NULL,
  service_id UUID NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  service_name TEXT NOT NULL,
  appointment_date DATE NOT NULL,
  start_time TIME NOT NULL,
  queue_token TEXT NOT NULL,
  token_number INTEGER NOT NULL CHECK (token_number > 0),
  queue_status TEXT NOT NULL DEFAULT 'waiting' CHECK (queue_status IN ('waiting', 'in_consultation', 'completed', 'no_show')),
  avg_consultation_minutes INTEGER NOT NULL DEFAULT 15 CHECK (avg_consultation_minutes > 0),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  consultation_started_at TIMESTAMPTZ,
  consultation_ended_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (booking_id),
  UNIQUE (clinic_id, provider_id, appointment_date, queue_token)
);

CREATE INDEX IF NOT EXISTS idx_opd_queue_clinic_provider_date
  ON opd_queue_entries (clinic_id, provider_id, appointment_date, token_number);

ALTER TABLE opd_queue_entries ENABLE ROW LEVEL SECURITY;

-- Clinic admins can view and manage only their own clinic's OPD queue
DROP POLICY IF EXISTS clinic_opd_queue_admin_all ON opd_queue_entries;
CREATE POLICY clinic_opd_queue_admin_all ON opd_queue_entries
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = opd_queue_entries.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM clinic_memberships cm
      WHERE cm.clinic_id = opd_queue_entries.clinic_id
        AND lower(cm.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
        AND cm.is_active = true
    )
  );

-- Patients can read only their own checked-in queue entry (never other patients)
DROP POLICY IF EXISTS patient_own_opd_queue_select ON opd_queue_entries;
CREATE POLICY patient_own_opd_queue_select ON opd_queue_entries
  FOR SELECT USING (
    EXISTS (
      SELECT 1
      FROM bookings b
      JOIN customers c ON c.id = b.customer_id
      WHERE b.id = opd_queue_entries.booking_id
        AND lower(c.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    )
  );
