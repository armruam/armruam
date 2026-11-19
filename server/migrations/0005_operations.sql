-- 0005_operations.sql
-- Security operations, quality control, equipment.

CREATE TABLE patrol_routes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  name               text NOT NULL,
  description        text,
  frequency_minutes  integer NOT NULL DEFAULT 120 CHECK (frequency_minutes BETWEEN 10 AND 1440),
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER patrol_routes_updated BEFORE UPDATE ON patrol_routes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE patrol_points (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id   uuid NOT NULL REFERENCES patrol_routes(id) ON DELETE RESTRICT,
  site_id    uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  code       text NOT NULL,
  name       text NOT NULL,
  qr_code    text NOT NULL UNIQUE,
  latitude   numeric(9,6),
  longitude  numeric(9,6),
  sequence   integer NOT NULL DEFAULT 1,
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (route_id, code)
);
CREATE TRIGGER patrol_points_updated BEFORE UPDATE ON patrol_points FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE patrol_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id     uuid NOT NULL REFERENCES patrol_routes(id) ON DELETE RESTRICT,
  point_id     uuid NOT NULL REFERENCES patrol_points(id) ON DELETE RESTRICT,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  employee_id  uuid REFERENCES employees(id),
  scanned_at   timestamptz NOT NULL DEFAULT now(),
  latitude     numeric(9,6),
  longitude    numeric(9,6),
  method       text NOT NULL DEFAULT 'qr' CHECK (method IN ('qr','nfc','gps','manual')),
  result       text NOT NULL DEFAULT 'normal' CHECK (result IN ('normal','issue')),
  note         text,
  client_ref   uuid,
  recorded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX patrol_logs_client_ref_uq ON patrol_logs (client_ref) WHERE client_ref IS NOT NULL;
CREATE INDEX patrol_logs_site_time_idx ON patrol_logs (site_id, scanned_at DESC);

CREATE TABLE daily_reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_no         text NOT NULL UNIQUE,
  site_id           uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  report_date       date NOT NULL,
  shift_id          uuid REFERENCES shifts(id),
  manpower_planned  integer NOT NULL DEFAULT 0 CHECK (manpower_planned >= 0),
  manpower_actual   integer NOT NULL DEFAULT 0 CHECK (manpower_actual >= 0),
  summary           text NOT NULL,
  issues            text,
  weather           text,
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','acknowledged')),
  submitted_by      uuid REFERENCES users(id),
  submitted_at      timestamptz,
  acknowledged_by   uuid REFERENCES users(id),
  acknowledged_at   timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX daily_reports_site_date_shift_uq ON daily_reports (site_id, report_date, shift_id);
CREATE TRIGGER daily_reports_updated BEFORE UPDATE ON daily_reports FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE incidents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_no        text NOT NULL UNIQUE,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  title              text NOT NULL,
  category           text NOT NULL CHECK (category IN ('theft','intrusion','fire','accident','medical','vandalism','dispute','suspicious','equipment','alarm','other')),
  severity           text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  status             text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported','acknowledged','responding','controlled','investigating','closed')),
  occurred_at        timestamptz NOT NULL,
  location_text      text,
  latitude           numeric(9,6),
  longitude          numeric(9,6),
  description        text NOT NULL,
  people_involved    text,
  response_taken     text,
  root_cause         text,
  corrective_action  text,
  police_report_no   text,
  ai_event_id        uuid,
  reported_by        uuid REFERENCES users(id),
  acknowledged_by    uuid REFERENCES users(id),
  acknowledged_at    timestamptz,
  closed_by          uuid REFERENCES users(id),
  closed_at          timestamptz,
  close_note         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'closed' OR (closed_by IS NOT NULL AND root_cause IS NOT NULL AND corrective_action IS NOT NULL))
);
CREATE INDEX incidents_site_time_idx ON incidents (site_id, occurred_at DESC);
CREATE INDEX incidents_status_idx ON incidents (status);
CREATE TRIGGER incidents_updated BEFORE UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION incidents_closed_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'เหตุการณ์ % ปิดแล้ว ห้ามแก้ไข', OLD.incident_no USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER incidents_closed_lock BEFORE UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION incidents_closed_guard();

CREATE TABLE incident_actions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  uuid NOT NULL REFERENCES incidents(id) ON DELETE RESTRICT,
  action_type  text NOT NULL CHECK (action_type IN ('status_change','note','response','evidence','escalation')),
  from_status  text,
  to_status    text,
  note         text,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX incident_actions_incident_idx ON incident_actions (incident_id, created_at);

CREATE TABLE handovers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id           uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  handover_at       timestamptz NOT NULL DEFAULT now(),
  from_shift_id     uuid REFERENCES shifts(id),
  to_shift_id       uuid REFERENCES shifts(id),
  from_employee_id  uuid REFERENCES employees(id),
  to_employee_id    uuid REFERENCES employees(id),
  summary           text NOT NULL,
  pending_issues    text,
  equipment_ok      boolean NOT NULL DEFAULT true,
  keys_ok           boolean NOT NULL DEFAULT true,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')),
  accepted_by       uuid REFERENCES users(id),
  accepted_at       timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX handovers_site_idx ON handovers (site_id, handover_at DESC);
CREATE TRIGGER handovers_updated BEFORE UPDATE ON handovers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Visitor / Vehicle / Contractor / Key / Parcel / Lost&Found / Emergency drill logs share one structure.
CREATE TABLE site_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  log_type         text NOT NULL CHECK (log_type IN ('visitor','vehicle','contractor','key','parcel','lost_found','drill')),
  logged_at        timestamptz NOT NULL DEFAULT now(),
  subject_name     text NOT NULL,
  company          text,
  id_card_last4    text CHECK (id_card_last4 IS NULL OR id_card_last4 ~ '^[0-9]{4}$'),
  vehicle_plate    text,
  purpose          text,
  host_name        text,
  item_description text,
  time_in          timestamptz,
  time_out         timestamptz,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  notes            text,
  recorded_by      uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (time_out IS NULL OR time_in IS NULL OR time_out >= time_in)
);
CREATE INDEX site_logs_site_type_idx ON site_logs (site_id, log_type, logged_at DESC);
CREATE TRIGGER site_logs_updated BEFORE UPDATE ON site_logs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE inspections (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inspection_no      text NOT NULL UNIQUE,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  inspection_type    text NOT NULL CHECK (inspection_type IN ('site_audit','surprise','uniform','attendance','patrol','report_accuracy','client_complaint')),
  inspected_at       timestamptz NOT NULL DEFAULT now(),
  inspector_user_id  uuid REFERENCES users(id),
  score              numeric(5,2) CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  checklist          jsonb NOT NULL DEFAULT '[]'::jsonb,
  findings           text,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','closed')),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inspections_site_idx ON inspections (site_id, inspected_at DESC);
CREATE TRIGGER inspections_updated BEFORE UPDATE ON inspections FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE corrective_actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ca_no           text NOT NULL UNIQUE,
  site_id         uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  inspection_id   uuid REFERENCES inspections(id) ON DELETE RESTRICT,
  incident_id     uuid REFERENCES incidents(id) ON DELETE RESTRICT,
  title           text NOT NULL,
  description     text,
  owner_user_id   uuid REFERENCES users(id),
  due_date        date NOT NULL,
  follow_up_date  date,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','pending_verification','closed','cancelled')),
  evidence_note   text,
  closed_by       uuid REFERENCES users(id),
  closed_at       timestamptz,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX corrective_actions_site_idx ON corrective_actions (site_id, status);
CREATE TRIGGER corrective_actions_updated BEFORE UPDATE ON corrective_actions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ห้ามปิด Corrective Action หากไม่มีหลักฐานยืนยัน (ไฟล์แนบ + บันทึกหลักฐาน)
CREATE OR REPLACE FUNCTION corrective_actions_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'Corrective Action ปิดแล้ว ห้ามแก้ไข' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'closed' THEN
    IF coalesce(trim(NEW.evidence_note), '') = '' OR NOT EXISTS (
      SELECT 1 FROM attachments a
      WHERE a.entity_type = 'corrective-actions' AND a.entity_id = NEW.id AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'ไม่สามารถปิด Corrective Action ได้ ต้องมีไฟล์หลักฐานและบันทึกหลักฐานยืนยัน' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER corrective_actions_evidence BEFORE UPDATE ON corrective_actions FOR EACH ROW EXECUTE FUNCTION corrective_actions_evidence_guard();

CREATE TABLE equipment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_code     text NOT NULL UNIQUE,
  category       text NOT NULL CHECK (category IN ('radio','phone','flashlight','baton_light','reflective_vest','uniform','guard_scan','access_card','key','first_aid','other')),
  name           text NOT NULL,
  serial_no      text,
  size           text,
  status         text NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock','assigned','repair','lost','retired')),
  site_id        uuid REFERENCES sites(id) ON DELETE RESTRICT,
  purchase_date  date,
  cost           numeric(12,2) CHECK (cost IS NULL OR cost >= 0),
  notes          text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX equipment_status_idx ON equipment (status, category);
CREATE TRIGGER equipment_updated BEFORE UPDATE ON equipment FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE equipment_assignments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id       uuid NOT NULL REFERENCES equipment(id) ON DELETE RESTRICT,
  employee_id        uuid REFERENCES employees(id) ON DELETE RESTRICT,
  site_id            uuid REFERENCES sites(id) ON DELETE RESTRICT,
  assigned_at        timestamptz NOT NULL DEFAULT now(),
  assigned_by        uuid REFERENCES users(id),
  expected_return    date,
  returned_at        timestamptz,
  returned_condition text CHECK (returned_condition IN ('good','damaged','lost')),
  received_by        uuid REFERENCES users(id),
  notes              text,
  CHECK (employee_id IS NOT NULL OR site_id IS NOT NULL),
  CHECK (returned_at IS NULL OR returned_at >= assigned_at)
);
CREATE UNIQUE INDEX equipment_assignments_open_uq ON equipment_assignments (equipment_id) WHERE returned_at IS NULL;
CREATE INDEX equipment_assignments_emp_idx ON equipment_assignments (employee_id);
