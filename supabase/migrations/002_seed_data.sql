-- SmartBook AI: Sample Seed Data (Idempotent)
-- Generates services, providers, 7 days of availability slots from CURRENT_DATE, and sample bookings.

DO $$
DECLARE
  v_dental_checkup UUID := '11111111-1111-4111-8111-111111111101';
  v_teeth_cleaning UUID := '11111111-1111-4111-8111-111111111102';
  v_root_canal     UUID := '11111111-1111-4111-8111-111111111103';
  v_general_consult UUID := '11111111-1111-4111-8111-111111111104';
  v_physio         UUID := '11111111-1111-4111-8111-111111111105';

  v_dr_meera  UUID := '22222222-2222-4222-8222-222222222201';
  v_dr_arjun  UUID := '22222222-2222-4222-8222-222222222202';
  v_dr_kavya  UUID := '22222222-2222-4222-8222-222222222203';
  v_dr_rohan  UUID := '22222222-2222-4222-8222-222222222204';
  v_dr_sneha  UUID := '22222222-2222-4222-8222-222222222205';

  v_day_offset INT;
  v_slot_date DATE;
BEGIN
  INSERT INTO services (id, service_name, description, duration_minutes, is_active) VALUES
    (v_dental_checkup, 'Dental Checkup', 'Comprehensive oral exam, digital screening, and care plan.', 30, true),
    (v_teeth_cleaning, 'Teeth Cleaning', 'Ultrasonic scaling, polishing, and preventive gum care.', 45, true),
    (v_root_canal, 'Root Canal Consultation', 'Endodontic diagnostic evaluation and pain-relief planning.', 45, true),
    (v_general_consult, 'General Health Consultation', 'Primary care consultation for acute or routine concerns.', 30, true),
    (v_physio, 'Physiotherapy Session', 'Mobility assessment, guided therapy, and recovery plan.', 60, true)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO providers (id, provider_name, service_id, is_active) VALUES
    (v_dr_meera, 'Dr. Meera Nair', v_dental_checkup, true),
    (v_dr_arjun, 'Dr. Arjun Rao', v_teeth_cleaning, true),
    (v_dr_kavya, 'Dr. Kavya Iyer', v_root_canal, true),
    (v_dr_rohan, 'Dr. Rohan Kulkarni', v_general_consult, true),
    (v_dr_sneha, 'Dr. Sneha Hegde', v_physio, true)
  ON CONFLICT (id) DO NOTHING;

  -- Generate availability slots for the next 7 days starting tomorrow
  FOR v_day_offset IN 1..7 LOOP
    v_slot_date := CURRENT_DATE + v_day_offset;

    -- 30-min services: Dr. Meera & Dr. Rohan
    INSERT INTO availability_slots (provider_id, slot_date, start_time, end_time, status)
    VALUES
      (v_dr_meera, v_slot_date, '09:30', '10:00', 'available'),
      (v_dr_meera, v_slot_date, '11:00', '11:30', 'available'),
      (v_dr_meera, v_slot_date, '14:30', '15:00', 'available'),
      (v_dr_meera, v_slot_date, '17:30', '18:00', 'available'),
      (v_dr_meera, v_slot_date, '18:30', '19:00', 'available'),
      (v_dr_rohan, v_slot_date, '10:00', '10:30', 'available'),
      (v_dr_rohan, v_slot_date, '12:00', '12:30', 'available'),
      (v_dr_rohan, v_slot_date, '16:00', '16:30', 'available'),
      (v_dr_rohan, v_slot_date, '18:00', '18:30', 'available')
    ON CONFLICT (provider_id, slot_date, start_time) DO NOTHING;

    -- 45-min services: Dr. Arjun & Dr. Kavya
    INSERT INTO availability_slots (provider_id, slot_date, start_time, end_time, status)
    VALUES
      (v_dr_arjun, v_slot_date, '09:00', '09:45', 'available'),
      (v_dr_arjun, v_slot_date, '11:30', '12:15', 'available'),
      (v_dr_arjun, v_slot_date, '15:00', '15:45', 'available'),
      (v_dr_arjun, v_slot_date, '17:30', '18:15', 'available'),
      (v_dr_kavya, v_slot_date, '10:00', '10:45', 'available'),
      (v_dr_kavya, v_slot_date, '14:00', '14:45', 'available'),
      (v_dr_kavya, v_slot_date, '17:00', '17:45', 'available'),
      (v_dr_kavya, v_slot_date, '18:15', '19:00', 'available')
    ON CONFLICT (provider_id, slot_date, start_time) DO NOTHING;

    -- 60-min service: Dr. Sneha
    INSERT INTO availability_slots (provider_id, slot_date, start_time, end_time, status)
    VALUES
      (v_dr_sneha, v_slot_date, '09:00', '10:00', 'available'),
      (v_dr_sneha, v_slot_date, '11:00', '12:00', 'available'),
      (v_dr_sneha, v_slot_date, '15:00', '16:00', 'available'),
      (v_dr_sneha, v_slot_date, '17:30', '18:30', 'available')
    ON CONFLICT (provider_id, slot_date, start_time) DO NOTHING;
  END LOOP;

  -- Sample booking SB-1001 if not already present
  IF NOT EXISTS (SELECT 1 FROM bookings WHERE booking_reference = 'SB-1001') THEN
    PERFORM book_appointment(
      v_dental_checkup,
      v_dr_meera,
      NULL,
      CURRENT_DATE + 1,
      '11:00'::TIME,
      'Ananya Sharma',
      'ananya@example.com',
      '+91 9876543210',
      'SB-1001'
    );
  END IF;
END $$;
