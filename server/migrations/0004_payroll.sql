-- 0004_payroll.sql
-- Payroll runs, items, adjustments and daily advances with lock/reversal guards.

CREATE TABLE payroll_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_no           text NOT NULL UNIQUE,
  run_type         text NOT NULL DEFAULT 'regular' CHECK (run_type IN ('regular','adjustment','reversal')),
  reverses_run_id  uuid REFERENCES payroll_runs(id) ON DELETE RESTRICT,
  site_id          uuid REFERENCES sites(id) ON DELETE RESTRICT,  -- NULL = all sites
  period_start     date NOT NULL,
  period_end       date NOT NULL,
  pay_date         date NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reviewed','approved','paid','locked','reversed','cancelled')),
  employee_count   integer NOT NULL DEFAULT 0,
  total_gross      numeric(14,2) NOT NULL DEFAULT 0,
  total_deduction  numeric(14,2) NOT NULL DEFAULT 0,
  total_net        numeric(14,2) NOT NULL DEFAULT 0,
  notes            text,
  calculated_at    timestamptz,
  created_by       uuid REFERENCES users(id),
  reviewed_by      uuid REFERENCES users(id),
  reviewed_at      timestamptz,
  approved_by      uuid REFERENCES users(id),
  approved_at      timestamptz,
  paid_by          uuid REFERENCES users(id),
  paid_at          timestamptz,
  locked_by        uuid REFERENCES users(id),
  locked_at        timestamptz,
  reversed_by      uuid REFERENCES users(id),
  reversed_at      timestamptz,
  reversal_reason  text,
  cancelled_by     uuid REFERENCES users(id),
  cancelled_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CHECK ((run_type = 'reversal') = (reverses_run_id IS NOT NULL)),
  CHECK (status <> 'approved' OR approved_by IS NOT NULL),
  CHECK (status <> 'locked' OR locked_by IS NOT NULL)
);
CREATE UNIQUE INDEX payroll_runs_one_reversal_uq ON payroll_runs (reverses_run_id) WHERE reverses_run_id IS NOT NULL;
CREATE INDEX payroll_runs_period_idx ON payroll_runs (period_start, period_end);
CREATE TRIGGER payroll_runs_updated BEFORE UPDATE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Payroll run state guard (DB-level, independent of application code)
CREATE OR REPLACE FUNCTION payroll_runs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'ลบได้เฉพาะรอบเงินเดือนสถานะ draft' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('reversed','cancelled') THEN
    RAISE EXCEPTION 'รอบเงินเดือน % อยู่ในสถานะ % ห้ามแก้ไข', OLD.run_no, OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'locked' THEN
    IF NEW.status <> 'reversed'
       OR (NEW.period_start, NEW.period_end, NEW.pay_date, NEW.total_gross, NEW.total_deduction, NEW.total_net, NEW.employee_count)
          IS DISTINCT FROM (OLD.period_start, OLD.period_end, OLD.pay_date, OLD.total_gross, OLD.total_deduction, OLD.total_net, OLD.employee_count) THEN
      RAISE EXCEPTION 'รอบเงินเดือน % ล็อกแล้ว ต้องใช้ Reversal/Adjustment เท่านั้น', OLD.run_no USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.status IN ('approved','paid') AND NEW.status NOT IN ('approved','paid','locked','reversed','reviewed','draft') THEN
    RAISE EXCEPTION 'การเปลี่ยนสถานะไม่ถูกต้อง' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('approved','paid') AND
     (NEW.total_gross, NEW.total_deduction, NEW.total_net, NEW.employee_count)
     IS DISTINCT FROM (OLD.total_gross, OLD.total_deduction, OLD.total_net, OLD.employee_count) THEN
    RAISE EXCEPTION 'รอบเงินเดือนที่อนุมัติแล้วห้ามแก้ยอด' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_runs_lock BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION payroll_runs_guard();

CREATE TABLE payroll_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_run_id       uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id          uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id              uuid REFERENCES sites(id),
  run_type             text NOT NULL,
  period_start         date NOT NULL,
  period_end           date NOT NULL,
  days_worked          numeric(6,2) NOT NULL DEFAULT 0,
  hours_worked         numeric(8,2) NOT NULL DEFAULT 0,
  regular_pay          numeric(12,2) NOT NULL DEFAULT 0,
  ot_hours             numeric(8,2) NOT NULL DEFAULT 0,
  ot_pay               numeric(12,2) NOT NULL DEFAULT 0,
  position_allowance   numeric(12,2) NOT NULL DEFAULT 0,
  travel_allowance     numeric(12,2) NOT NULL DEFAULT 0,
  diligence_allowance  numeric(12,2) NOT NULL DEFAULT 0,
  other_income         numeric(12,2) NOT NULL DEFAULT 0,
  gross_income         numeric(12,2) NOT NULL DEFAULT 0,
  advance_deduction    numeric(12,2) NOT NULL DEFAULT 0,
  absence_days         numeric(6,2) NOT NULL DEFAULT 0,
  absence_deduction    numeric(12,2) NOT NULL DEFAULT 0,
  late_minutes         integer NOT NULL DEFAULT 0,
  late_deduction       numeric(12,2) NOT NULL DEFAULT 0,
  sso_employee         numeric(12,2) NOT NULL DEFAULT 0,
  sso_employer         numeric(12,2) NOT NULL DEFAULT 0,
  withholding_tax      numeric(12,2) NOT NULL DEFAULT 0,
  other_deduction      numeric(12,2) NOT NULL DEFAULT 0,
  total_deduction      numeric(12,2) NOT NULL DEFAULT 0,
  net_pay              numeric(12,2) NOT NULL DEFAULT 0,
  calc_detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_void              boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payroll_run_id, employee_id),
  -- An employee may appear in only one non-void regular payroll for any overlapping period
  CONSTRAINT payroll_items_no_double_regular EXCLUDE USING gist (
    employee_id WITH =,
    daterange(period_start, period_end, '[]') WITH &&
  ) WHERE (run_type = 'regular' AND NOT is_void)
);
CREATE INDEX payroll_items_emp_idx ON payroll_items (employee_id, period_start);

CREATE OR REPLACE FUNCTION payroll_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; rid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN rid := OLD.payroll_run_id; ELSE rid := NEW.payroll_run_id; END IF;
  SELECT status INTO st FROM payroll_runs WHERE id = rid;
  IF st IS NULL THEN  -- parent being deleted via cascade (draft only, guarded on runs)
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF st = 'draft' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- Non-draft: the only permitted change is voiding (during reversal/cancel)
  IF TG_OP = 'UPDATE' AND NEW.is_void = true AND OLD.is_void = false
     AND (to_jsonb(NEW) - 'is_void') = (to_jsonb(OLD) - 'is_void') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'รายการเงินเดือนในรอบสถานะ % ห้ามแก้ไขโดยตรง ต้องใช้ Adjustment หรือ Reversal', st USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER payroll_items_lock BEFORE INSERT OR UPDATE OR DELETE ON payroll_items FOR EACH ROW EXECUTE FUNCTION payroll_items_guard();

CREATE TABLE payroll_adjustments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_run_id   uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id      uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  adj_type         text NOT NULL CHECK (adj_type IN ('income','deduction')),
  amount           numeric(12,2) NOT NULL CHECK (amount > 0),
  reason           text NOT NULL,
  source_run_id    uuid REFERENCES payroll_runs(id),
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_adjustments_run_idx ON payroll_adjustments (payroll_run_id, employee_id);

CREATE OR REPLACE FUNCTION payroll_adjustments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; rid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN rid := OLD.payroll_run_id; ELSE rid := NEW.payroll_run_id; END IF;
  SELECT status INTO st FROM payroll_runs WHERE id = rid;
  IF st IS NOT NULL AND st <> 'draft' THEN
    RAISE EXCEPTION 'เพิ่ม/แก้ Adjustment ได้เฉพาะรอบเงินเดือนสถานะ draft' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_adjustments_lock BEFORE INSERT OR UPDATE OR DELETE ON payroll_adjustments
  FOR EACH ROW EXECUTE FUNCTION payroll_adjustments_guard();

ALTER TABLE overtime ADD CONSTRAINT overtime_payroll_run_fk FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id) ON DELETE SET NULL;

CREATE TABLE daily_advances (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  advance_no        text NOT NULL UNIQUE,
  employee_id       uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id           uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  request_date      date NOT NULL,
  amount            numeric(10,2) NOT NULL CHECK (amount > 0 AND amount <= 100000),
  reason            text NOT NULL,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected','cancelled','attached','deducted')),
  payroll_run_id    uuid REFERENCES payroll_runs(id) ON DELETE RESTRICT,
  submitted_by      uuid REFERENCES users(id),
  submitted_at      timestamptz,
  approved_by       uuid REFERENCES users(id),
  approved_at       timestamptz,
  rejected_by       uuid REFERENCES users(id),
  rejected_at       timestamptz,
  reject_reason     text,
  cancelled_by      uuid REFERENCES users(id),
  cancelled_at      timestamptz,
  cancel_reason     text,
  attached_by       uuid REFERENCES users(id),
  attached_at       timestamptz,
  deducted_by       uuid REFERENCES users(id),
  deducted_at       timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- เงินเบิกที่ผูกกับ payroll ต้องมี payroll_run_id เสมอ และผูกได้เพียงรอบเดียว
  CHECK ((status IN ('attached','deducted')) = (payroll_run_id IS NOT NULL)),
  CHECK (status NOT IN ('approved','attached','deducted') OR approved_by IS NOT NULL),
  CHECK (status <> 'deducted' OR deducted_at IS NOT NULL)
);
CREATE INDEX daily_advances_emp_idx ON daily_advances (employee_id, request_date);
CREATE INDEX daily_advances_run_idx ON daily_advances (payroll_run_id);
CREATE INDEX daily_advances_status_idx ON daily_advances (status);
CREATE TRIGGER daily_advances_updated BEFORE UPDATE ON daily_advances FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION daily_advances_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('draft') THEN
      RAISE EXCEPTION 'ลบได้เฉพาะเงินเบิกสถานะ draft (สถานะอื่นให้ใช้ยกเลิก)' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  -- amount / employee immutable after submission
  IF OLD.status NOT IN ('draft') AND (NEW.amount, NEW.employee_id) IS DISTINCT FROM (OLD.amount, OLD.employee_id) THEN
    RAISE EXCEPTION 'ห้ามแก้ไขจำนวนเงินหรือพนักงานหลังส่งคำขอแล้ว' USING ERRCODE = 'P0001';
  END IF;
  -- attaching / detaching only while target payroll run is draft
  IF NEW.payroll_run_id IS DISTINCT FROM OLD.payroll_run_id THEN
    IF NEW.payroll_run_id IS NOT NULL THEN
      SELECT status INTO st FROM payroll_runs WHERE id = NEW.payroll_run_id;
      IF st <> 'draft' THEN
        RAISE EXCEPTION 'ผูกเงินเบิกได้เฉพาะรอบเงินเดือนสถานะ draft' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.payroll_run_id IS NOT NULL THEN
        RAISE EXCEPTION 'เงินเบิกนี้ผูกกับรอบเงินเดือนอื่นแล้ว ห้ามหักซ้ำ' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      SELECT status INTO st FROM payroll_runs WHERE id = OLD.payroll_run_id;
      IF st NOT IN ('draft','reversed','cancelled') THEN
        RAISE EXCEPTION 'ถอดเงินเบิกได้เฉพาะรอบเงินเดือนสถานะ draft หรือที่ถูก Reverse แล้ว' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER daily_advances_lock BEFORE UPDATE OR DELETE ON daily_advances FOR EACH ROW EXECUTE FUNCTION daily_advances_guard();
