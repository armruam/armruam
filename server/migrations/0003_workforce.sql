-- 0003_workforce.sql
-- Scheduling, leave, overtime, attendance.

CREATE TABLE schedules (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id               uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  post_id               uuid REFERENCES posts(id) ON DELETE RESTRICT,
  shift_id              uuid NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
  employee_id           uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  work_date             date NOT NULL,
  start_at              timestamptz NOT NULL,
  end_at                timestamptz NOT NULL,
  assignment_type       text NOT NULL DEFAULT 'regular' CHECK (assignment_type IN ('regular','relief','replacement','overtime')),
  status                text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','confirmed','completed','absent','no_show','leave','cancelled','swapped')),
  replaced_employee_id  uuid REFERENCES employees(id),
  notes                 text,
  created_by            uuid REFERENCES users(id),
  updated_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at),
  CHECK (end_at - start_at <= interval '24 hours'),
  -- ห้ามจัดเวรซ้อน: one employee cannot hold two active schedules whose time ranges overlap
  CONSTRAINT schedules_no_overlap EXCLUDE USING gist (
    employee_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status NOT IN ('cancelled','swapped'))
);
CREATE INDEX schedules_site_date_idx ON schedules (site_id, work_date);
CREATE INDEX schedules_emp_date_idx ON schedules (employee_id, work_date);
CREATE TRIGGER schedules_updated BEFORE UPDATE ON schedules FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE shift_swap_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id       uuid NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
  from_employee_id  uuid NOT NULL REFERENCES employees(id),
  to_employee_id    uuid NOT NULL REFERENCES employees(id),
  reason            text NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  new_schedule_id   uuid REFERENCES schedules(id),
  requested_by      uuid REFERENCES users(id),
  decided_by        uuid REFERENCES users(id),
  decided_at        timestamptz,
  decision_note     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (from_employee_id <> to_employee_id)
);
CREATE UNIQUE INDEX shift_swap_pending_uq ON shift_swap_requests (schedule_id) WHERE status = 'pending';

CREATE TABLE leave_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id       uuid REFERENCES sites(id),
  leave_type    text NOT NULL CHECK (leave_type IN ('sick','personal','annual','maternity','ordination','military','other')),
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  days          numeric(5,1) NOT NULL CHECK (days > 0),
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  is_paid       boolean NOT NULL DEFAULT false,
  requested_by  uuid REFERENCES users(id),
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX leave_requests_emp_idx ON leave_requests (employee_id, start_date);
CREATE TRIGGER leave_requests_updated BEFORE UPDATE ON leave_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE overtime (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id          uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  schedule_id      uuid REFERENCES schedules(id),
  work_date        date NOT NULL,
  hours            numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 12),
  rate_multiplier  numeric(4,2) NOT NULL DEFAULT 1.5 CHECK (rate_multiplier >= 1 AND rate_multiplier <= 3),
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  payroll_run_id   uuid,  -- FK added in 0004
  requested_by     uuid REFERENCES users(id),
  decided_by       uuid REFERENCES users(id),
  decided_at       timestamptz,
  decision_note    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX overtime_emp_date_idx ON overtime (employee_id, work_date);
CREATE TRIGGER overtime_updated BEFORE UPDATE ON overtime FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE attendance_periods (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by     uuid REFERENCES users(id),
  closed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CONSTRAINT attendance_periods_no_overlap EXCLUDE USING gist (daterange(period_start, period_end, '[]') WITH &&)
);

CREATE TABLE attendance (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id           uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id               uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  schedule_id           uuid REFERENCES schedules(id) ON DELETE RESTRICT,
  work_date             date NOT NULL,
  check_in_at           timestamptz,
  check_out_at          timestamptz,
  check_in_lat          numeric(9,6),
  check_in_lng          numeric(9,6),
  check_in_accuracy_m   numeric(8,2),
  check_in_distance_m   integer,
  within_geofence_in    boolean,
  check_out_lat         numeric(9,6),
  check_out_lng         numeric(9,6),
  check_out_distance_m  integer,
  within_geofence_out   boolean,
  check_in_photo_id     uuid REFERENCES attachments(id),
  check_out_photo_id    uuid REFERENCES attachments(id),
  device_info           text,
  source                text NOT NULL DEFAULT 'online' CHECK (source IN ('online','offline','manual')),
  client_ref            uuid,          -- idempotency key from mobile offline queue
  late_minutes          integer NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  early_leave_minutes   integer NOT NULL DEFAULT 0 CHECK (early_leave_minutes >= 0),
  worked_minutes        integer NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','corrected')),
  notes                 text,
  created_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (check_out_at IS NULL OR check_in_at IS NULL OR check_out_at > check_in_at)
);
CREATE UNIQUE INDEX attendance_client_ref_uq ON attendance (client_ref) WHERE client_ref IS NOT NULL;
CREATE UNIQUE INDEX attendance_schedule_uq ON attendance (schedule_id) WHERE schedule_id IS NOT NULL;
CREATE INDEX attendance_emp_date_idx ON attendance (employee_id, work_date);
CREATE INDEX attendance_site_date_idx ON attendance (site_id, work_date);
CREATE TRIGGER attendance_updated BEFORE UPDATE ON attendance FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Closed attendance periods are locked.
CREATE OR REPLACE FUNCTION attendance_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d date;
BEGIN
  IF TG_OP = 'DELETE' THEN d := OLD.work_date; ELSE d := NEW.work_date; END IF;
  IF EXISTS (SELECT 1 FROM attendance_periods p WHERE p.status = 'closed' AND d BETWEEN p.period_start AND p.period_end) THEN
    RAISE EXCEPTION 'งวดเวลาทำงานวันที่ % ปิดงวดแล้ว ห้ามแก้ไข', d USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.work_date <> NEW.work_date AND EXISTS (
      SELECT 1 FROM attendance_periods p WHERE p.status = 'closed' AND OLD.work_date BETWEEN p.period_start AND p.period_end) THEN
    RAISE EXCEPTION 'งวดเวลาทำงานเดิมปิดงวดแล้ว ห้ามแก้ไข' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_period_lock BEFORE INSERT OR UPDATE OR DELETE ON attendance
  FOR EACH ROW EXECUTE FUNCTION attendance_period_guard();

CREATE TABLE attendance_corrections (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_id        uuid REFERENCES attendance(id) ON DELETE RESTRICT,
  employee_id          uuid NOT NULL REFERENCES employees(id),
  site_id              uuid NOT NULL REFERENCES sites(id),
  schedule_id          uuid REFERENCES schedules(id),
  work_date            date NOT NULL,
  requested_check_in   timestamptz NOT NULL,
  requested_check_out  timestamptz,
  reason               text NOT NULL,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  old_values           jsonb,
  requested_by         uuid REFERENCES users(id),
  decided_by           uuid REFERENCES users(id),
  decided_at           timestamptz,
  decision_note        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (requested_check_out IS NULL OR requested_check_out > requested_check_in)
);
CREATE INDEX attendance_corrections_emp_idx ON attendance_corrections (employee_id, work_date);
