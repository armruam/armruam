-- 0002_organization_hr.sql
-- Branches, clients, sites, contracts, posts, shifts, employees.

CREATE TABLE branches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  address     text,
  phone       text,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER branches_updated BEFORE UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE clients (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              text NOT NULL,
  name              text NOT NULL,
  tax_id            text,
  branch_label      text,          -- e.g. "สำนักงานใหญ่" for tax invoice header
  address           text,
  phone             text,
  email             text,
  industry          text,
  credit_term_days  integer NOT NULL DEFAULT 30 CHECK (credit_term_days BETWEEN 0 AND 365),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  notes             text,
  created_by        uuid REFERENCES users(id),
  updated_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);
CREATE UNIQUE INDEX clients_code_uq ON clients (code) WHERE deleted_at IS NULL;
CREATE INDEX clients_name_idx ON clients (name);
CREATE TRIGGER clients_updated BEFORE UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE client_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name        text NOT NULL,
  position    text,
  phone       text,
  email       text,
  is_primary  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_contacts_client_idx ON client_contacts (client_id);
CREATE TRIGGER client_contacts_updated BEFORE UPDATE ON client_contacts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE sites (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL,
  client_id             uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  branch_id             uuid REFERENCES branches(id) ON DELETE RESTRICT,
  name                  text NOT NULL,
  address               text,
  area                  text,              -- พื้นที่ / zone used for dashboard filter
  latitude              numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude             numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  geofence_radius_m     integer NOT NULL DEFAULT 200 CHECK (geofence_radius_m BETWEEN 20 AND 5000),
  required_headcount    integer NOT NULL DEFAULT 0 CHECK (required_headcount >= 0),
  area_manager_user_id  uuid REFERENCES users(id),
  supervisor_user_id    uuid REFERENCES users(id),
  start_date            date,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('preparing','active','suspended','closed')),
  notes                 text,
  created_by            uuid REFERENCES users(id),
  updated_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz
);
CREATE UNIQUE INDEX sites_code_uq ON sites (code) WHERE deleted_at IS NULL;
CREATE INDEX sites_client_idx ON sites (client_id);
CREATE TRIGGER sites_updated BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_site_access (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id  uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, site_id)
);
CREATE INDEX user_site_access_site_idx ON user_site_access (site_id);

ALTER TABLE users ADD CONSTRAINT users_client_fk FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT;

CREATE TABLE contracts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_no         text NOT NULL,
  version             integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  parent_contract_id  uuid REFERENCES contracts(id) ON DELETE RESTRICT,
  client_id           uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  site_id             uuid REFERENCES sites(id) ON DELETE RESTRICT,
  title               text NOT NULL,
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  monthly_value       numeric(14,2) NOT NULL DEFAULT 0 CHECK (monthly_value >= 0),
  guards_count        integer NOT NULL DEFAULT 0 CHECK (guards_count >= 0),
  billing_day         integer NOT NULL DEFAULT 25 CHECK (billing_day BETWEEN 1 AND 31),
  payment_term_days   integer NOT NULL DEFAULT 30 CHECK (payment_term_days BETWEEN 0 AND 365),
  penalty_terms       text,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','expired','terminated','superseded')),
  locked_at           timestamptz,
  locked_by           uuid REFERENCES users(id),
  notes               text,
  created_by          uuid REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  UNIQUE (contract_no, version)
);
CREATE INDEX contracts_client_idx ON contracts (client_id);
CREATE INDEX contracts_site_idx ON contracts (site_id);
CREATE TRIGGER contracts_updated BEFORE UPDATE ON contracts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Locked (activated) contract versions are immutable except status transitions.
CREATE OR REPLACE FUNCTION contracts_lock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.locked_at IS NOT NULL THEN
    IF (NEW.contract_no, NEW.version, NEW.client_id, NEW.site_id, NEW.title, NEW.start_date, NEW.end_date,
        NEW.monthly_value, NEW.guards_count, NEW.billing_day, NEW.payment_term_days, NEW.penalty_terms)
       IS DISTINCT FROM
       (OLD.contract_no, OLD.version, OLD.client_id, OLD.site_id, OLD.title, OLD.start_date, OLD.end_date,
        OLD.monthly_value, OLD.guards_count, OLD.billing_day, OLD.payment_term_days, OLD.penalty_terms) THEN
      RAISE EXCEPTION 'สัญญาที่ล็อกแล้วห้ามแก้ไข ให้สร้างเวอร์ชันใหม่' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contracts_lock BEFORE UPDATE ON contracts FOR EACH ROW EXECUTE FUNCTION contracts_lock_guard();

CREATE TABLE posts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  code         text NOT NULL,
  name         text NOT NULL,
  description  text,
  latitude     numeric(9,6),
  longitude    numeric(9,6),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, code)
);
CREATE TRIGGER posts_updated BEFORE UPDATE ON posts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE shifts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  shift_type  text NOT NULL CHECK (shift_type IN ('day','night','other')),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  hours       numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 24),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER shifts_updated BEFORE UPDATE ON shifts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE post_shift_requirements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id    uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  shift_id   uuid NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
  headcount  integer NOT NULL DEFAULT 1 CHECK (headcount BETWEEN 1 AND 50),
  UNIQUE (post_id, shift_id)
);

CREATE TABLE employees (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code             text NOT NULL,
  prefix                    text,
  first_name                text NOT NULL,
  last_name                 text NOT NULL,
  nickname                  text,
  national_id_enc           text,          -- AES-256-GCM ciphertext
  national_id_hash          text,          -- HMAC for uniqueness lookup
  national_id_last4         text,
  birth_date                date,
  gender                    text CHECK (gender IN ('male','female','other')),
  phone                     text,
  email                     text,
  address                   text,
  position                  text NOT NULL DEFAULT 'พนักงานรักษาความปลอดภัย',
  employment_type           text NOT NULL DEFAULT 'daily' CHECK (employment_type IN ('daily','monthly')),
  daily_wage                numeric(10,2) NOT NULL DEFAULT 0 CHECK (daily_wage >= 0),
  monthly_salary            numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
  position_allowance        numeric(10,2) NOT NULL DEFAULT 0 CHECK (position_allowance >= 0),
  travel_allowance          numeric(10,2) NOT NULL DEFAULT 0 CHECK (travel_allowance >= 0),
  diligence_allowance       numeric(10,2) NOT NULL DEFAULT 0 CHECK (diligence_allowance >= 0),
  bank_name                 text,
  bank_account_enc          text,
  bank_account_last4        text,
  bank_account_name         text,
  emergency_contact_name    text,
  emergency_contact_phone   text,
  emergency_contact_relation text,
  license_no                text,
  license_expiry            date,
  criminal_check_date       date,
  criminal_check_result     text CHECK (criminal_check_result IN ('pending','clear','flagged')),
  health_check_date         date,
  health_check_result       text CHECK (health_check_result IN ('pending','fit','unfit')),
  home_site_id              uuid REFERENCES sites(id) ON DELETE RESTRICT,
  hire_date                 date,
  resign_date               date,
  status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','resigned','blacklisted')),
  status_reason             text,
  sso_enrolled              boolean NOT NULL DEFAULT true,
  tax_id                    text,
  notes                     text,
  created_by                uuid REFERENCES users(id),
  updated_by                uuid REFERENCES users(id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  deleted_at                timestamptz
);
CREATE UNIQUE INDEX employees_code_uq ON employees (employee_code);
CREATE UNIQUE INDEX employees_national_id_uq ON employees (national_id_hash) WHERE national_id_hash IS NOT NULL;
CREATE INDEX employees_home_site_idx ON employees (home_site_id);
CREATE INDEX employees_status_idx ON employees (status);
CREATE INDEX employees_license_expiry_idx ON employees (license_expiry);
CREATE TRIGGER employees_updated BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE users ADD CONSTRAINT users_employee_fk FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX users_employee_uq ON users (employee_id) WHERE employee_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE employee_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  doc_type       text NOT NULL CHECK (doc_type IN ('id_card','guard_license','criminal_record','health_check','application','employment_contract','house_registration','education','other')),
  doc_no         text,
  issue_date     date,
  expiry_date    date,
  notes          text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (expiry_date IS NULL OR issue_date IS NULL OR expiry_date >= issue_date)
);
CREATE INDEX employee_documents_emp_idx ON employee_documents (employee_id);
CREATE INDEX employee_documents_expiry_idx ON employee_documents (expiry_date);
CREATE TRIGGER employee_documents_updated BEFORE UPDATE ON employee_documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE employee_training (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id     uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  course_name     text NOT NULL,
  provider        text,
  training_date   date NOT NULL,
  hours           numeric(6,2) CHECK (hours IS NULL OR hours > 0),
  result          text CHECK (result IN ('passed','failed','attended')),
  certificate_no  text,
  expiry_date     date,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employee_training_emp_idx ON employee_training (employee_id);
CREATE TRIGGER employee_training_updated BEFORE UPDATE ON employee_training FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE employee_site_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id      uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  start_date   date NOT NULL,
  end_date     date,
  note         text,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX employee_site_history_emp_idx ON employee_site_history (employee_id, start_date DESC);
