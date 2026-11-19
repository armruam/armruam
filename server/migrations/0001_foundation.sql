-- 0001_foundation.sql
-- Extensions, helper functions, identity/RBAC tables, shared infrastructure tables.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- Helper: updated_at maintenance
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Document numbering (atomic, gap-tolerant, never duplicates)
-- ---------------------------------------------------------------------------
CREATE TABLE document_sequences (
  doc_type    text    NOT NULL,
  period_key  text    NOT NULL,
  last_value  integer NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_type, period_key)
);

-- next_doc_no('INV', 'INV', '2026') -> 'INV-2026-000001'
CREATE OR REPLACE FUNCTION next_doc_no(p_doc_type text, p_prefix text, p_period text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v integer;
BEGIN
  INSERT INTO document_sequences (doc_type, period_key, last_value)
  VALUES (p_doc_type, p_period, 1)
  ON CONFLICT (doc_type, period_key)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, 6, '0');
END $$;

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  actor_email   text,
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     text,
  old_values    jsonb,
  new_values    jsonb,
  reason        text,
  ip            text,
  user_agent    text,
  session_id    uuid,
  request_id    text
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, occurred_at DESC);
CREATE INDEX audit_logs_time_idx ON audit_logs (occurred_at DESC);

CREATE OR REPLACE FUNCTION audit_logs_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs เป็นข้อมูลแบบเพิ่มได้อย่างเดียว ห้ามแก้ไขหรือลบ' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_mutation();

-- ---------------------------------------------------------------------------
-- Identity & RBAC
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 citext NOT NULL,
  full_name             text NOT NULL,
  phone                 text,
  password_hash         text NOT NULL,
  is_active             boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT false,
  failed_login_count    integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  last_login_at         timestamptz,
  password_changed_at   timestamptz NOT NULL DEFAULT now(),
  employee_id           uuid,   -- FK added in 0002
  client_id             uuid,   -- FK added in 0002
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz
);
CREATE UNIQUE INDEX users_email_uq ON users (email) WHERE deleted_at IS NULL;
CREATE TRIGGER users_updated BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name_th     text NOT NULL,
  name_en     text NOT NULL,
  data_scope  text NOT NULL CHECK (data_scope IN ('all','assigned_sites','client','self')),
  sort_order  integer NOT NULL DEFAULT 0,
  is_system   boolean NOT NULL DEFAULT true
);

CREATE TABLE permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  module      text NOT NULL,
  description text NOT NULL
);

CREATE TABLE role_permissions (
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash    text NOT NULL UNIQUE,
  csrf_token    text NOT NULL,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip            text,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE password_reset_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_address  text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  template    text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);

-- ---------------------------------------------------------------------------
-- Attachments (private by default; served through authorised endpoint only)
-- ---------------------------------------------------------------------------
CREATE TABLE attachments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type    text NOT NULL,
  entity_id      uuid NOT NULL,
  site_id        uuid,
  category       text NOT NULL DEFAULT 'general',
  original_name  text NOT NULL,
  stored_name    text NOT NULL UNIQUE,
  mime_type      text NOT NULL,
  size_bytes     integer NOT NULL CHECK (size_bytes > 0),
  sha256         text NOT NULL,
  uploaded_by    uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  deleted_by     uuid REFERENCES users(id)
);
CREATE INDEX attachments_entity_idx ON attachments (entity_type, entity_id) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Approvals (generic decision log, complements audit_logs)
-- ---------------------------------------------------------------------------
CREATE TABLE approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type  text NOT NULL,
  entity_id    uuid NOT NULL,
  action       text NOT NULL,
  from_status  text,
  to_status    text,
  decided_by   uuid NOT NULL REFERENCES users(id),
  decided_at   timestamptz NOT NULL DEFAULT now(),
  comment      text
);
CREATE INDEX approvals_entity_idx ON approvals (entity_type, entity_id, decided_at DESC);

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
  permission   text,              -- broadcast to holders of this permission when user_id is null
  site_id      uuid,
  type         text NOT NULL,
  severity     text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  title        text NOT NULL,
  body         text,
  entity_type  text,
  entity_id    uuid,
  dedupe_key   text UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_perm_idx ON notifications (permission, created_at DESC);

-- ---------------------------------------------------------------------------
-- Business configuration with effective dates (rates, formulas)
-- ---------------------------------------------------------------------------
CREATE TABLE settings_rates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL,
  value           numeric(14,4) NOT NULL,
  effective_from  date NOT NULL,
  description     text,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, effective_from)
);

CREATE TABLE kpi_targets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_month  date NOT NULL CHECK (extract(day FROM period_month) = 1),
  metric        text NOT NULL,
  target_value  numeric(16,2) NOT NULL,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_month, metric)
);
CREATE TRIGGER kpi_targets_updated BEFORE UPDATE ON kpi_targets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
