-- 0006_commercial.sql
-- CRM pipeline, site survey, quotation/costing, billing & accounts receivable.

CREATE TABLE sales_opportunities (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opp_no                  text NOT NULL UNIQUE,
  client_id               uuid REFERENCES clients(id) ON DELETE RESTRICT,
  prospect_name           text NOT NULL,
  contact_name            text,
  contact_phone           text,
  contact_email           text,
  requirement             text,
  num_posts               integer CHECK (num_posts IS NULL OR num_posts >= 0),
  num_shifts              integer CHECK (num_shifts IS NULL OR num_shifts >= 0),
  survey_date             date,
  competitors             text,
  budget                  numeric(14,2) CHECK (budget IS NULL OR budget >= 0),
  expected_monthly_value  numeric(14,2) CHECK (expected_monthly_value IS NULL OR expected_monthly_value >= 0),
  probability             integer NOT NULL DEFAULT 10 CHECK (probability BETWEEN 0 AND 100),
  stage                   text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead','qualified','survey','costing','proposal','negotiation','won','lost','mobilization')),
  next_action             text,
  next_action_date        date,
  owner_user_id           uuid REFERENCES users(id),
  win_loss_reason         text,
  closed_at               timestamptz,
  created_by              uuid REFERENCES users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (stage NOT IN ('won','lost') OR win_loss_reason IS NOT NULL)
);
CREATE INDEX sales_opportunities_stage_idx ON sales_opportunities (stage);
CREATE TRIGGER sales_opportunities_updated BEFORE UPDATE ON sales_opportunities FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE opportunity_stage_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id  uuid NOT NULL REFERENCES sales_opportunities(id) ON DELETE CASCADE,
  from_stage      text,
  to_stage        text NOT NULL,
  note            text,
  changed_by      uuid REFERENCES users(id),
  changed_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site_surveys (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id   uuid REFERENCES sales_opportunities(id) ON DELETE RESTRICT,
  client_id        uuid REFERENCES clients(id) ON DELETE RESTRICT,
  site_name        text NOT NULL,
  address          text,
  survey_date      date NOT NULL,
  surveyed_by      uuid REFERENCES users(id),
  risk_points      text,
  num_posts        integer NOT NULL DEFAULT 1 CHECK (num_posts >= 0),
  day_shift_guards integer NOT NULL DEFAULT 0 CHECK (day_shift_guards >= 0),
  night_shift_guards integer NOT NULL DEFAULT 0 CHECK (night_shift_guards >= 0),
  hours_per_shift  numeric(4,1) NOT NULL DEFAULT 12 CHECK (hours_per_shift > 0 AND hours_per_shift <= 24),
  recommendations  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER site_surveys_updated BEFORE UPDATE ON site_surveys FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE quotations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_no     text NOT NULL UNIQUE,
  version          integer NOT NULL DEFAULT 1,
  client_id        uuid REFERENCES clients(id) ON DELETE RESTRICT,
  opportunity_id   uuid REFERENCES sales_opportunities(id) ON DELETE RESTRICT,
  survey_id        uuid REFERENCES site_surveys(id) ON DELETE RESTRICT,
  customer_name    text NOT NULL,
  title            text NOT NULL,
  issue_date       date NOT NULL DEFAULT current_date,
  valid_until      date NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','expired','cancelled')),
  costing_inputs   jsonb NOT NULL DEFAULT '{}'::jsonb,
  costing_result   jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_cost       numeric(14,2) NOT NULL DEFAULT 0,
  target_margin    numeric(5,4) NOT NULL DEFAULT 0.20 CHECK (target_margin >= 0 AND target_margin < 1),
  subtotal         numeric(14,2) NOT NULL DEFAULT 0,
  vat_rate         numeric(5,4) NOT NULL DEFAULT 0.07,
  vat_amount       numeric(14,2) NOT NULL DEFAULT 0,
  grand_total      numeric(14,2) NOT NULL DEFAULT 0,
  profit           numeric(14,2) NOT NULL DEFAULT 0,
  notes            text,
  created_by       uuid REFERENCES users(id),
  sent_at          timestamptz,
  decided_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_until >= issue_date)
);
CREATE TRIGGER quotations_updated BEFORE UPDATE ON quotations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION quotations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND
     (NEW.costing_inputs, NEW.total_cost, NEW.subtotal, NEW.vat_amount, NEW.grand_total, NEW.target_margin, NEW.customer_name, NEW.client_id)
     IS DISTINCT FROM
     (OLD.costing_inputs, OLD.total_cost, OLD.subtotal, OLD.vat_amount, OLD.grand_total, OLD.target_margin, OLD.customer_name, OLD.client_id) THEN
    RAISE EXCEPTION 'ใบเสนอราคาที่ส่งแล้วห้ามแก้ไขราคา ให้สร้างเวอร์ชันใหม่' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotations_lock BEFORE UPDATE ON quotations FOR EACH ROW EXECUTE FUNCTION quotations_guard();

CREATE TABLE quotation_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_id    uuid NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  line_no         integer NOT NULL,
  description     text NOT NULL,
  quantity        numeric(10,2) NOT NULL CHECK (quantity > 0),
  unit            text NOT NULL DEFAULT 'อัตรา',
  unit_cost       numeric(14,2) NOT NULL DEFAULT 0,
  unit_price      numeric(14,2) NOT NULL DEFAULT 0,
  amount          numeric(14,2) NOT NULL DEFAULT 0,
  cost_breakdown  jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (quotation_id, line_no)
);

CREATE TABLE invoices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type           text NOT NULL CHECK (doc_type IN ('billing_note','invoice','tax_invoice','receipt','credit_note')),
  doc_no             text,             -- assigned atomically at issue time
  client_id          uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  site_id            uuid REFERENCES sites(id) ON DELETE RESTRICT,
  contract_id        uuid REFERENCES contracts(id) ON DELETE RESTRICT,
  ref_invoice_id     uuid REFERENCES invoices(id) ON DELETE RESTRICT,
  issue_date         date NOT NULL DEFAULT current_date,
  due_date           date NOT NULL,
  period_start       date,
  period_end         date,
  subtotal           numeric(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  vat_rate           numeric(5,4) NOT NULL DEFAULT 0.07 CHECK (vat_rate >= 0 AND vat_rate < 1),
  vat_amount         numeric(14,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total              numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  wht_rate           numeric(5,4) NOT NULL DEFAULT 0.03 CHECK (wht_rate >= 0 AND wht_rate < 1),
  paid_amount        numeric(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  credited_amount    numeric(14,2) NOT NULL DEFAULT 0 CHECK (credited_amount >= 0),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','partially_paid','paid','cancelled')),
  is_disputed        boolean NOT NULL DEFAULT false,
  dispute_note       text,
  notes              text,
  issued_by          uuid REFERENCES users(id),
  issued_at          timestamptz,
  cancelled_by       uuid REFERENCES users(id),
  cancelled_at       timestamptz,
  cancel_reason      text,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (due_date >= issue_date),
  CHECK (status = 'draft' OR doc_no IS NOT NULL),
  CHECK (doc_type <> 'credit_note' OR ref_invoice_id IS NOT NULL),
  CHECK (paid_amount + credited_amount <= total + 0.01)
);
-- Invoice Number ไม่ซ้ำ
CREATE UNIQUE INDEX invoices_doc_no_uq ON invoices (doc_no) WHERE doc_no IS NOT NULL;
CREATE INDEX invoices_client_idx ON invoices (client_id, issue_date DESC);
CREATE INDEX invoices_status_due_idx ON invoices (status, due_date);
CREATE TRIGGER invoices_updated BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'ลบได้เฉพาะเอกสารฉบับร่าง เอกสารที่ออกแล้วต้องยกเลิกหรือออกใบลดหนี้' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'เอกสาร % ถูกยกเลิกแล้ว ห้ามแก้ไข', OLD.doc_no USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'draft' AND
     (NEW.doc_type, NEW.doc_no, NEW.client_id, NEW.site_id, NEW.issue_date, NEW.subtotal, NEW.vat_rate, NEW.vat_amount, NEW.total, NEW.ref_invoice_id)
     IS DISTINCT FROM
     (OLD.doc_type, OLD.doc_no, OLD.client_id, OLD.site_id, OLD.issue_date, OLD.subtotal, OLD.vat_rate, OLD.vat_amount, OLD.total, OLD.ref_invoice_id) THEN
    RAISE EXCEPTION 'เอกสาร % ออกแล้ว ห้ามแก้ไขยอดหรือเลขที่ ให้ใช้ใบลดหนี้/ยกเลิก', OLD.doc_no USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_lock BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_guard();

CREATE TABLE invoice_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  line_no     integer NOT NULL,
  description text NOT NULL,
  quantity    numeric(10,2) NOT NULL CHECK (quantity > 0),
  unit        text NOT NULL DEFAULT 'เดือน',
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  amount      numeric(14,2) NOT NULL CHECK (amount >= 0),
  UNIQUE (invoice_id, line_no)
);

CREATE OR REPLACE FUNCTION invoice_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; iid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN iid := OLD.invoice_id; ELSE iid := NEW.invoice_id; END IF;
  SELECT status INTO st FROM invoices WHERE id = iid;
  IF st IS NOT NULL AND st <> 'draft' THEN
    RAISE EXCEPTION 'รายการในเอกสารที่ออกแล้วห้ามแก้ไข' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_items_lock BEFORE INSERT OR UPDATE OR DELETE ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_items_guard();

CREATE TABLE payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no    text NOT NULL UNIQUE,
  invoice_id    uuid NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  client_id     uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  payment_date  date NOT NULL,
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  wht_amount    numeric(14,2) NOT NULL DEFAULT 0 CHECK (wht_amount >= 0),
  method        text NOT NULL CHECK (method IN ('transfer','cheque','cash','other')),
  reference     text,
  status        text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','voided')),
  voided_by     uuid REFERENCES users(id),
  voided_at     timestamptz,
  void_reason   text,
  recorded_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_invoice_idx ON payments (invoice_id);

CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ห้ามลบรายการรับชำระ ให้ใช้ Void พร้อมเหตุผล' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'voided' THEN
    RAISE EXCEPTION 'รายการรับชำระถูก Void แล้ว' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.invoice_id, NEW.amount, NEW.wht_amount, NEW.payment_date, NEW.payment_no) IS DISTINCT FROM
     (OLD.invoice_id, OLD.amount, OLD.wht_amount, OLD.payment_date, OLD.payment_no) THEN
    RAISE EXCEPTION 'ห้ามแก้ไขรายการรับชำระ ให้ Void แล้วบันทึกใหม่' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_lock BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION payments_guard();

-- Keep invoices.paid_amount and status consistent with recorded payments
CREATE OR REPLACE FUNCTION payments_sync_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv invoices%ROWTYPE; paid numeric(14,2);
BEGIN
  SELECT * INTO inv FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  SELECT coalesce(sum(amount + wht_amount), 0) INTO paid FROM payments WHERE invoice_id = NEW.invoice_id AND status = 'recorded';
  IF paid + inv.credited_amount > inv.total + 0.01 THEN
    RAISE EXCEPTION 'ยอดรับชำระเกินยอดคงค้างของเอกสาร' USING ERRCODE = 'P0001';
  END IF;
  UPDATE invoices SET
    paid_amount = paid,
    status = CASE
      WHEN paid + credited_amount >= total - 0.005 THEN 'paid'
      WHEN paid > 0 THEN 'partially_paid'
      ELSE 'issued' END
  WHERE id = NEW.invoice_id;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_sync AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payments_sync_invoice();

CREATE TABLE debt_followups (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id          uuid NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  followup_date       date NOT NULL DEFAULT current_date,
  method              text NOT NULL CHECK (method IN ('phone','email','visit','letter','line')),
  contact_person      text,
  note                text NOT NULL,
  promised_pay_date   date,
  next_followup_date  date,
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX debt_followups_invoice_idx ON debt_followups (invoice_id, followup_date DESC);
