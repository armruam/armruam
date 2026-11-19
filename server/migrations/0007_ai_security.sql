-- 0007_ai_security.sql
-- Vendor-agnostic AI Security integration layer (Adapter pattern).

CREATE TABLE ai_vendors (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_\-]{2,40}$'),
  name                text NOT NULL,
  adapter             text NOT NULL DEFAULT 'generic' CHECK (adapter IN ('generic','cctv_ai','lpr','panic','fire')),
  webhook_secret_enc  text,            -- AES-GCM encrypted HMAC secret
  is_active           boolean NOT NULL DEFAULT true,
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER ai_vendors_updated BEFORE UPDATE ON ai_vendors FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE ai_devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id          uuid NOT NULL REFERENCES ai_vendors(id) ON DELETE RESTRICT,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  device_code        text NOT NULL,
  device_type        text NOT NULL CHECK (device_type IN ('ai_cctv','face_access','visitor_qr','patrol_gps','lpr','fire_detection','panic_button','incident_app','drone','command_center')),
  name               text NOT NULL,
  location_text      text,
  latitude           numeric(9,6),
  longitude          numeric(9,6),
  status             text NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline','maintenance','retired')),
  last_heartbeat_at  timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, device_code)
);
CREATE INDEX ai_devices_site_idx ON ai_devices (site_id);
CREATE TRIGGER ai_devices_updated BEFORE UPDATE ON ai_devices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE ai_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id          uuid NOT NULL REFERENCES ai_vendors(id) ON DELETE RESTRICT,
  device_id          uuid REFERENCES ai_devices(id) ON DELETE RESTRICT,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  external_event_id  text NOT NULL,
  event_type         text NOT NULL,
  severity           text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  occurred_at        timestamptz NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  description        text,
  evidence_url       text,
  payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
  status             text NOT NULL DEFAULT 'new' CHECK (status IN ('new','acknowledged','escalated','resolved','false_alarm')),
  escalation_level   integer NOT NULL DEFAULT 0 CHECK (escalation_level BETWEEN 0 AND 5),
  acknowledged_by    uuid REFERENCES users(id),
  acknowledged_at    timestamptz,
  escalated_by       uuid REFERENCES users(id),
  escalated_at       timestamptz,
  resolved_by        uuid REFERENCES users(id),
  resolved_at        timestamptz,
  resolution_note    text,
  incident_id        uuid REFERENCES incidents(id),
  UNIQUE (vendor_id, external_event_id)   -- idempotent webhook ingestion
);
CREATE INDEX ai_events_site_time_idx ON ai_events (site_id, occurred_at DESC);
CREATE INDEX ai_events_status_idx ON ai_events (status, severity);

ALTER TABLE incidents ADD CONSTRAINT incidents_ai_event_fk FOREIGN KEY (ai_event_id) REFERENCES ai_events(id);
