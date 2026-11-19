# DATABASE SCHEMA

> PostgreSQL 16 • 64 tables • สร้างจาก migration `server/migrations/0001…0008` (รายละเอียดคอลัมน์ด้านล่างดึงจากฐานข้อมูลจริงหลัง migrate) • `!` = NOT NULL

## Requirement mapping (ตารางที่ Master Prompt กำหนด)

`users roles permissions user_roles clients client_contacts sites contracts employees employee_documents employee_training shifts posts schedules attendance leave_requests overtime daily_advances payroll_runs payroll_items patrol_routes patrol_points patrol_logs daily_reports incidents incident_actions handovers inspections corrective_actions equipment equipment_assignments quotations quotation_items invoices payments sales_opportunities ai_devices ai_events notifications attachments approvals audit_logs` — มีครบทุกตาราง (+ ตารางเสริม เช่น role_permissions, sessions, attendance_periods, payroll_adjustments, site_logs, document_sequences, settings_rates)

## Integrity constraints that protect business rules

| Rule (Master Prompt §6) | Enforcement |
|---|---|
| ห้ามเวรซ้อน | `schedules_no_overlap` EXCLUDE USING gist (employee_id =, tstzrange(start_at,end_at) &&) WHERE status not cancelled/swapped |
| เงินเบิกถูกหักซ้ำ | `daily_advances` CHECK (attached/deducted ⇔ payroll_run_id not null) + trigger `daily_advances_lock` (ห้ามย้ายรอบ, ผูกได้เฉพาะรอบ draft) + `payroll_items_no_double_regular` |
| Invoice Number ซ้ำ | `invoices_doc_no_uq` UNIQUE + `next_doc_no()` atomic counter + CHECK (issued ⇒ doc_no not null) |
| Employee Code ซ้ำ | `employees_code_uq` UNIQUE; เลขบัตรซ้ำ `employees_national_id_uq` (HMAC blind index) |
| Payroll Item ซ้ำ | UNIQUE (payroll_run_id, employee_id) + exclusion constraint ต่อช่วงงวด |
| ลบข้อมูลที่มี Transaction | FK `ON DELETE RESTRICT` ทั่วระบบ; ข้อมูลหลักใช้ soft delete (`deleted_at`); trigger ห้ามลบ payroll/invoice/payment ที่ไม่ใช่ draft |
| Approve โดยผู้ไม่มีสิทธิ์ | API permission + SoD; CHECK ให้มี approved_by/locked_by เมื่อสถานะ approved/locked |
| ข้อมูลที่ Lock | Payroll (`payroll_runs_lock`, `payroll_items_lock`), Invoice (`invoices_lock`, `invoice_items_lock`), Payment (`payments_lock`), Attendance งวดปิด (`attendance_period_lock`), Incident ปิด (`incidents_closed_lock`), Contract version (`contracts_lock`), Quotation ที่ส่งแล้ว (`quotations_lock`) |
| Audit log แก้ไม่ได้ | `audit_logs_no_update` BEFORE UPDATE OR DELETE |

## Triggers (business guards)

| Table | Trigger | Events | Timing |
|---|---|---|---|
| attendance | `attendance_period_lock` | INSERT/DELETE/UPDATE | BEFORE |
| audit_logs | `audit_logs_no_update` | DELETE/UPDATE | BEFORE |
| contracts | `contracts_lock` | UPDATE | BEFORE |
| corrective_actions | `corrective_actions_evidence` | UPDATE | BEFORE |
| daily_advances | `daily_advances_lock` | DELETE/UPDATE | BEFORE |
| incidents | `incidents_closed_lock` | UPDATE | BEFORE |
| invoice_items | `invoice_items_lock` | UPDATE/DELETE/INSERT | BEFORE |
| invoices | `invoices_lock` | DELETE/UPDATE | BEFORE |
| payments | `payments_lock` | UPDATE/DELETE | BEFORE |
| payments | `payments_sync` | UPDATE/INSERT | AFTER |
| payroll_adjustments | `payroll_adjustments_lock` | DELETE/INSERT/UPDATE | BEFORE |
| payroll_items | `payroll_items_lock` | DELETE/UPDATE/INSERT | BEFORE |
| payroll_runs | `payroll_runs_lock` | DELETE/UPDATE | BEFORE |
| quotations | `quotations_lock` | UPDATE | BEFORE |

## Tables

### Identity, RBAC & platform

**`users`** — id:uuid!, email:citext!, full_name:text!, phone:text, password_hash:text!, is_active:boolean!, must_change_password:boolean!, failed_login_count:integer!, locked_until:timestamptz, last_login_at:timestamptz, password_changed_at:timestamptz!, employee_id:uuid, client_id:uuid, created_at:timestamptz!, updated_at:timestamptz!, deleted_at:timestamptz

**`roles`** — id:uuid!, code:text!, name_th:text!, name_en:text!, data_scope:text!, sort_order:integer!, is_system:boolean!

**`permissions`** — id:uuid!, code:text!, module:text!, description:text!

**`role_permissions`** — role_id:uuid!, permission_id:uuid!

**`user_roles`** — user_id:uuid!, role_id:uuid!

**`user_site_access`** — user_id:uuid!, site_id:uuid!

**`sessions`** — id:uuid!, token_hash:text!, csrf_token:text!, user_id:uuid!, ip:text, user_agent:text, created_at:timestamptz!, last_seen_at:timestamptz!, expires_at:timestamptz!, revoked_at:timestamptz

**`password_reset_tokens`** — id:uuid!, user_id:uuid!, token_hash:text!, expires_at:timestamptz!, used_at:timestamptz, created_at:timestamptz!

**`email_outbox`** — id:uuid!, to_address:text!, subject:text!, body:text!, template:text, created_at:timestamptz!, sent_at:timestamptz, attempts:integer!, last_error:text

**`audit_logs`** — id:bigint!, occurred_at:timestamptz!, actor_user_id:uuid, actor_email:text, action:text!, entity_type:text!, entity_id:text, old_values:jsonb, new_values:jsonb, reason:text, ip:text, user_agent:text, session_id:uuid, request_id:text

**`approvals`** — id:uuid!, entity_type:text!, entity_id:uuid!, action:text!, from_status:text, to_status:text, decided_by:uuid!, decided_at:timestamptz!, comment:text

**`notifications`** — id:uuid!, user_id:uuid, permission:text, site_id:uuid, type:text!, severity:text!, title:text!, body:text, entity_type:text, entity_id:uuid, dedupe_key:text, created_at:timestamptz!, read_at:timestamptz

**`attachments`** — id:uuid!, entity_type:text!, entity_id:uuid!, site_id:uuid, category:text!, original_name:text!, stored_name:text!, mime_type:text!, size_bytes:integer!, sha256:text!, uploaded_by:uuid, created_at:timestamptz!, deleted_at:timestamptz, deleted_by:uuid

**`settings_rates`** — id:uuid!, key:text!, value:numeric!, effective_from:date!, description:text, created_by:uuid, created_at:timestamptz!

**`kpi_targets`** — id:uuid!, period_month:date!, metric:text!, target_value:numeric!, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`document_sequences`** — doc_type:text!, period_key:text!, last_value:integer!, updated_at:timestamptz!

**`schema_migrations`** — version:text!, checksum:text!, applied_at:timestamptz!

### Organization

**`branches`** — id:uuid!, code:text!, name:text!, address:text, phone:text, is_active:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`clients`** — id:uuid!, code:text!, name:text!, tax_id:text, branch_label:text, address:text, phone:text, email:text, industry:text, credit_term_days:integer!, status:text!, notes:text, created_by:uuid, updated_by:uuid, created_at:timestamptz!, updated_at:timestamptz!, deleted_at:timestamptz

**`client_contacts`** — id:uuid!, client_id:uuid!, name:text!, position:text, phone:text, email:text, is_primary:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`sites`** — id:uuid!, code:text!, client_id:uuid!, branch_id:uuid, name:text!, address:text, area:text, latitude:numeric, longitude:numeric, geofence_radius_m:integer!, required_headcount:integer!, area_manager_user_id:uuid, supervisor_user_id:uuid, start_date:date, status:text!, notes:text, created_by:uuid, updated_by:uuid, created_at:timestamptz!, updated_at:timestamptz!, deleted_at:timestamptz

**`contracts`** — id:uuid!, contract_no:text!, version:integer!, parent_contract_id:uuid, client_id:uuid!, site_id:uuid, title:text!, start_date:date!, end_date:date!, monthly_value:numeric!, guards_count:integer!, billing_day:integer!, payment_term_days:integer!, penalty_terms:text, status:text!, locked_at:timestamptz, locked_by:uuid, notes:text, created_by:uuid, updated_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`posts`** — id:uuid!, site_id:uuid!, code:text!, name:text!, description:text, latitude:numeric, longitude:numeric, is_active:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`shifts`** — id:uuid!, code:text!, name:text!, shift_type:text!, start_time:time without time zone!, end_time:time without time zone!, hours:numeric!, is_active:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`post_shift_requirements`** — id:uuid!, post_id:uuid!, shift_id:uuid!, headcount:integer!

### HR

**`employees`** — id:uuid!, employee_code:text!, prefix:text, first_name:text!, last_name:text!, nickname:text, national_id_enc:text, national_id_hash:text, national_id_last4:text, birth_date:date, gender:text, phone:text, email:text, address:text, position:text!, employment_type:text!, daily_wage:numeric!, monthly_salary:numeric!, position_allowance:numeric!, travel_allowance:numeric!, diligence_allowance:numeric!, bank_name:text, bank_account_enc:text, bank_account_last4:text, bank_account_name:text, emergency_contact_name:text, emergency_contact_phone:text, emergency_contact_relation:text, license_no:text, license_expiry:date, criminal_check_date:date, criminal_check_result:text, health_check_date:date, health_check_result:text, home_site_id:uuid, hire_date:date, resign_date:date, status:text!, status_reason:text, sso_enrolled:boolean!, tax_id:text, notes:text, created_by:uuid, updated_by:uuid, created_at:timestamptz!, updated_at:timestamptz!, deleted_at:timestamptz

**`employee_documents`** — id:uuid!, employee_id:uuid!, doc_type:text!, doc_no:text, issue_date:date, expiry_date:date, notes:text, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`employee_training`** — id:uuid!, employee_id:uuid!, course_name:text!, provider:text, training_date:date!, hours:numeric, result:text, certificate_no:text, expiry_date:date, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`employee_site_history`** — id:uuid!, employee_id:uuid!, site_id:uuid!, start_date:date!, end_date:date, note:text, created_by:uuid, created_at:timestamptz!

### Workforce & attendance

**`schedules`** — id:uuid!, site_id:uuid!, post_id:uuid, shift_id:uuid!, employee_id:uuid!, work_date:date!, start_at:timestamptz!, end_at:timestamptz!, assignment_type:text!, status:text!, replaced_employee_id:uuid, notes:text, created_by:uuid, updated_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`shift_swap_requests`** — id:uuid!, schedule_id:uuid!, from_employee_id:uuid!, to_employee_id:uuid!, reason:text!, status:text!, new_schedule_id:uuid, requested_by:uuid, decided_by:uuid, decided_at:timestamptz, decision_note:text, created_at:timestamptz!

**`leave_requests`** — id:uuid!, employee_id:uuid!, site_id:uuid, leave_type:text!, start_date:date!, end_date:date!, days:numeric!, reason:text!, status:text!, is_paid:boolean!, requested_by:uuid, decided_by:uuid, decided_at:timestamptz, decision_note:text, created_at:timestamptz!, updated_at:timestamptz!

**`overtime`** — id:uuid!, employee_id:uuid!, site_id:uuid!, schedule_id:uuid, work_date:date!, hours:numeric!, rate_multiplier:numeric!, reason:text!, status:text!, payroll_run_id:uuid, requested_by:uuid, decided_by:uuid, decided_at:timestamptz, decision_note:text, created_at:timestamptz!, updated_at:timestamptz!

**`attendance_periods`** — id:uuid!, period_start:date!, period_end:date!, status:text!, closed_by:uuid, closed_at:timestamptz, created_at:timestamptz!

**`attendance`** — id:uuid!, employee_id:uuid!, site_id:uuid!, schedule_id:uuid, work_date:date!, check_in_at:timestamptz, check_out_at:timestamptz, check_in_lat:numeric, check_in_lng:numeric, check_in_accuracy_m:numeric, check_in_distance_m:integer, within_geofence_in:boolean, check_out_lat:numeric, check_out_lng:numeric, check_out_distance_m:integer, within_geofence_out:boolean, check_in_photo_id:uuid, check_out_photo_id:uuid, device_info:text, source:text!, client_ref:uuid, late_minutes:integer!, early_leave_minutes:integer!, worked_minutes:integer!, status:text!, notes:text, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`attendance_corrections`** — id:uuid!, attendance_id:uuid, employee_id:uuid!, site_id:uuid!, schedule_id:uuid, work_date:date!, requested_check_in:timestamptz!, requested_check_out:timestamptz, reason:text!, status:text!, old_values:jsonb, requested_by:uuid, decided_by:uuid, decided_at:timestamptz, decision_note:text, created_at:timestamptz!

### Advances & payroll

**`daily_advances`** — id:uuid!, advance_no:text!, employee_id:uuid!, site_id:uuid!, request_date:date!, amount:numeric!, reason:text!, status:text!, payroll_run_id:uuid, submitted_by:uuid, submitted_at:timestamptz, approved_by:uuid, approved_at:timestamptz, rejected_by:uuid, rejected_at:timestamptz, reject_reason:text, cancelled_by:uuid, cancelled_at:timestamptz, cancel_reason:text, attached_by:uuid, attached_at:timestamptz, deducted_by:uuid, deducted_at:timestamptz, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`payroll_runs`** — id:uuid!, run_no:text!, run_type:text!, reverses_run_id:uuid, site_id:uuid, period_start:date!, period_end:date!, pay_date:date!, status:text!, employee_count:integer!, total_gross:numeric!, total_deduction:numeric!, total_net:numeric!, notes:text, calculated_at:timestamptz, created_by:uuid, reviewed_by:uuid, reviewed_at:timestamptz, approved_by:uuid, approved_at:timestamptz, paid_by:uuid, paid_at:timestamptz, locked_by:uuid, locked_at:timestamptz, reversed_by:uuid, reversed_at:timestamptz, reversal_reason:text, cancelled_by:uuid, cancelled_at:timestamptz, created_at:timestamptz!, updated_at:timestamptz!

**`payroll_items`** — id:uuid!, payroll_run_id:uuid!, employee_id:uuid!, site_id:uuid, run_type:text!, period_start:date!, period_end:date!, days_worked:numeric!, hours_worked:numeric!, regular_pay:numeric!, ot_hours:numeric!, ot_pay:numeric!, position_allowance:numeric!, travel_allowance:numeric!, diligence_allowance:numeric!, other_income:numeric!, gross_income:numeric!, advance_deduction:numeric!, absence_days:numeric!, absence_deduction:numeric!, late_minutes:integer!, late_deduction:numeric!, sso_employee:numeric!, sso_employer:numeric!, withholding_tax:numeric!, other_deduction:numeric!, total_deduction:numeric!, net_pay:numeric!, calc_detail:jsonb!, is_void:boolean!, created_at:timestamptz!

**`payroll_adjustments`** — id:uuid!, payroll_run_id:uuid!, employee_id:uuid!, adj_type:text!, amount:numeric!, reason:text!, source_run_id:uuid, created_by:uuid, created_at:timestamptz!

### Security operations

**`patrol_routes`** — id:uuid!, site_id:uuid!, name:text!, description:text, frequency_minutes:integer!, is_active:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`patrol_points`** — id:uuid!, route_id:uuid!, site_id:uuid!, code:text!, name:text!, qr_code:text!, latitude:numeric, longitude:numeric, sequence:integer!, is_active:boolean!, created_at:timestamptz!, updated_at:timestamptz!

**`patrol_logs`** — id:uuid!, route_id:uuid!, point_id:uuid!, site_id:uuid!, employee_id:uuid, scanned_at:timestamptz!, latitude:numeric, longitude:numeric, method:text!, result:text!, note:text, client_ref:uuid, recorded_by:uuid, created_at:timestamptz!

**`daily_reports`** — id:uuid!, report_no:text!, site_id:uuid!, report_date:date!, shift_id:uuid, manpower_planned:integer!, manpower_actual:integer!, summary:text!, issues:text, weather:text, status:text!, submitted_by:uuid, submitted_at:timestamptz, acknowledged_by:uuid, acknowledged_at:timestamptz, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`incidents`** — id:uuid!, incident_no:text!, site_id:uuid!, title:text!, category:text!, severity:text!, status:text!, occurred_at:timestamptz!, location_text:text, latitude:numeric, longitude:numeric, description:text!, people_involved:text, response_taken:text, root_cause:text, corrective_action:text, police_report_no:text, ai_event_id:uuid, reported_by:uuid, acknowledged_by:uuid, acknowledged_at:timestamptz, closed_by:uuid, closed_at:timestamptz, close_note:text, created_at:timestamptz!, updated_at:timestamptz!

**`incident_actions`** — id:uuid!, incident_id:uuid!, action_type:text!, from_status:text, to_status:text, note:text, created_by:uuid, created_at:timestamptz!

**`handovers`** — id:uuid!, site_id:uuid!, handover_at:timestamptz!, from_shift_id:uuid, to_shift_id:uuid, from_employee_id:uuid, to_employee_id:uuid, summary:text!, pending_issues:text, equipment_ok:boolean!, keys_ok:boolean!, status:text!, accepted_by:uuid, accepted_at:timestamptz, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`site_logs`** — id:uuid!, site_id:uuid!, log_type:text!, logged_at:timestamptz!, subject_name:text!, company:text, id_card_last4:text, vehicle_plate:text, purpose:text, host_name:text, item_description:text, time_in:timestamptz, time_out:timestamptz, status:text!, notes:text, recorded_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

### Quality & equipment

**`inspections`** — id:uuid!, inspection_no:text!, site_id:uuid!, inspection_type:text!, inspected_at:timestamptz!, inspector_user_id:uuid, score:numeric, checklist:jsonb!, findings:text, status:text!, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`corrective_actions`** — id:uuid!, ca_no:text!, site_id:uuid!, inspection_id:uuid, incident_id:uuid, title:text!, description:text, owner_user_id:uuid, due_date:date!, follow_up_date:date, status:text!, evidence_note:text, closed_by:uuid, closed_at:timestamptz, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`equipment`** — id:uuid!, asset_code:text!, category:text!, name:text!, serial_no:text, size:text, status:text!, site_id:uuid, purchase_date:date, cost:numeric, notes:text, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`equipment_assignments`** — id:uuid!, equipment_id:uuid!, employee_id:uuid, site_id:uuid, assigned_at:timestamptz!, assigned_by:uuid, expected_return:date, returned_at:timestamptz, returned_condition:text, received_by:uuid, notes:text

### Sales & billing

**`sales_opportunities`** — id:uuid!, opp_no:text!, client_id:uuid, prospect_name:text!, contact_name:text, contact_phone:text, contact_email:text, requirement:text, num_posts:integer, num_shifts:integer, survey_date:date, competitors:text, budget:numeric, expected_monthly_value:numeric, probability:integer!, stage:text!, next_action:text, next_action_date:date, owner_user_id:uuid, win_loss_reason:text, closed_at:timestamptz, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`opportunity_stage_history`** — id:uuid!, opportunity_id:uuid!, from_stage:text, to_stage:text!, note:text, changed_by:uuid, changed_at:timestamptz!

**`site_surveys`** — id:uuid!, opportunity_id:uuid, client_id:uuid, site_name:text!, address:text, survey_date:date!, surveyed_by:uuid, risk_points:text, num_posts:integer!, day_shift_guards:integer!, night_shift_guards:integer!, hours_per_shift:numeric!, recommendations:text, created_at:timestamptz!, updated_at:timestamptz!

**`quotations`** — id:uuid!, quotation_no:text!, version:integer!, client_id:uuid, opportunity_id:uuid, survey_id:uuid, customer_name:text!, title:text!, issue_date:date!, valid_until:date!, status:text!, costing_inputs:jsonb!, costing_result:jsonb!, total_cost:numeric!, target_margin:numeric!, subtotal:numeric!, vat_rate:numeric!, vat_amount:numeric!, grand_total:numeric!, profit:numeric!, notes:text, created_by:uuid, sent_at:timestamptz, decided_at:timestamptz, created_at:timestamptz!, updated_at:timestamptz!

**`quotation_items`** — id:uuid!, quotation_id:uuid!, line_no:integer!, description:text!, quantity:numeric!, unit:text!, unit_cost:numeric!, unit_price:numeric!, amount:numeric!, cost_breakdown:jsonb!

**`invoices`** — id:uuid!, doc_type:text!, doc_no:text, client_id:uuid!, site_id:uuid, contract_id:uuid, ref_invoice_id:uuid, issue_date:date!, due_date:date!, period_start:date, period_end:date, subtotal:numeric!, vat_rate:numeric!, vat_amount:numeric!, total:numeric!, wht_rate:numeric!, paid_amount:numeric!, credited_amount:numeric!, status:text!, is_disputed:boolean!, dispute_note:text, notes:text, issued_by:uuid, issued_at:timestamptz, cancelled_by:uuid, cancelled_at:timestamptz, cancel_reason:text, created_by:uuid, created_at:timestamptz!, updated_at:timestamptz!

**`invoice_items`** — id:uuid!, invoice_id:uuid!, line_no:integer!, description:text!, quantity:numeric!, unit:text!, unit_price:numeric!, amount:numeric!

**`payments`** — id:uuid!, payment_no:text!, invoice_id:uuid!, client_id:uuid!, payment_date:date!, amount:numeric!, wht_amount:numeric!, method:text!, reference:text, status:text!, voided_by:uuid, voided_at:timestamptz, void_reason:text, recorded_by:uuid, created_at:timestamptz!

**`debt_followups`** — id:uuid!, invoice_id:uuid!, followup_date:date!, method:text!, contact_person:text, note:text!, promised_pay_date:date, next_followup_date:date, created_by:uuid, created_at:timestamptz!

### AI security

**`ai_vendors`** — id:uuid!, code:text!, name:text!, adapter:text!, webhook_secret_enc:text, is_active:boolean!, notes:text, created_at:timestamptz!, updated_at:timestamptz!

**`ai_devices`** — id:uuid!, vendor_id:uuid!, site_id:uuid!, device_code:text!, device_type:text!, name:text!, location_text:text, latitude:numeric, longitude:numeric, status:text!, last_heartbeat_at:timestamptz, created_at:timestamptz!, updated_at:timestamptz!

**`ai_events`** — id:uuid!, vendor_id:uuid!, device_id:uuid, site_id:uuid!, external_event_id:text!, event_type:text!, severity:text!, occurred_at:timestamptz!, received_at:timestamptz!, description:text, evidence_url:text, payload:jsonb!, status:text!, escalation_level:integer!, acknowledged_by:uuid, acknowledged_at:timestamptz, escalated_by:uuid, escalated_at:timestamptz, resolved_by:uuid, resolved_at:timestamptz, resolution_note:text, incident_id:uuid

## Unique indexes

| Table | Index | Definition |
|---|---|---|
| ai_devices | `ai_devices_vendor_id_device_code_key` | `btree (vendor_id, device_code)` |
| ai_events | `ai_events_vendor_id_external_event_id_key` | `btree (vendor_id, external_event_id)` |
| ai_vendors | `ai_vendors_code_key` | `btree (code)` |
| attachments | `attachments_stored_name_key` | `btree (stored_name)` |
| attendance | `attendance_client_ref_uq` | `btree (client_ref) WHERE (client_ref IS NOT NULL)` |
| attendance | `attendance_schedule_uq` | `btree (schedule_id) WHERE (schedule_id IS NOT NULL)` |
| branches | `branches_code_key` | `btree (code)` |
| clients | `clients_code_uq` | `btree (code) WHERE (deleted_at IS NULL)` |
| contracts | `contracts_contract_no_version_key` | `btree (contract_no, version)` |
| corrective_actions | `corrective_actions_ca_no_key` | `btree (ca_no)` |
| daily_advances | `daily_advances_advance_no_key` | `btree (advance_no)` |
| daily_reports | `daily_reports_report_no_key` | `btree (report_no)` |
| daily_reports | `daily_reports_site_date_shift_uq` | `btree (site_id, report_date, shift_id)` |
| employees | `employees_code_uq` | `btree (employee_code)` |
| employees | `employees_national_id_uq` | `btree (national_id_hash) WHERE (national_id_hash IS NOT NULL)` |
| equipment | `equipment_asset_code_key` | `btree (asset_code)` |
| equipment_assignments | `equipment_assignments_open_uq` | `btree (equipment_id) WHERE (returned_at IS NULL)` |
| incidents | `incidents_incident_no_key` | `btree (incident_no)` |
| inspections | `inspections_inspection_no_key` | `btree (inspection_no)` |
| invoice_items | `invoice_items_invoice_id_line_no_key` | `btree (invoice_id, line_no)` |
| invoices | `invoices_doc_no_uq` | `btree (doc_no) WHERE (doc_no IS NOT NULL)` |
| kpi_targets | `kpi_targets_period_month_metric_key` | `btree (period_month, metric)` |
| notifications | `notifications_dedupe_key_key` | `btree (dedupe_key)` |
| password_reset_tokens | `password_reset_tokens_token_hash_key` | `btree (token_hash)` |
| patrol_logs | `patrol_logs_client_ref_uq` | `btree (client_ref) WHERE (client_ref IS NOT NULL)` |
| patrol_points | `patrol_points_qr_code_key` | `btree (qr_code)` |
| patrol_points | `patrol_points_route_id_code_key` | `btree (route_id, code)` |
| payments | `payments_payment_no_key` | `btree (payment_no)` |
| payroll_items | `payroll_items_payroll_run_id_employee_id_key` | `btree (payroll_run_id, employee_id)` |
| payroll_runs | `payroll_runs_one_reversal_uq` | `btree (reverses_run_id) WHERE (reverses_run_id IS NOT NULL)` |
| payroll_runs | `payroll_runs_run_no_key` | `btree (run_no)` |
| permissions | `permissions_code_key` | `btree (code)` |
| post_shift_requirements | `post_shift_requirements_post_id_shift_id_key` | `btree (post_id, shift_id)` |
| posts | `posts_site_id_code_key` | `btree (site_id, code)` |
| quotation_items | `quotation_items_quotation_id_line_no_key` | `btree (quotation_id, line_no)` |
| quotations | `quotations_quotation_no_key` | `btree (quotation_no)` |
| roles | `roles_code_key` | `btree (code)` |
| sales_opportunities | `sales_opportunities_opp_no_key` | `btree (opp_no)` |
| sessions | `sessions_token_hash_key` | `btree (token_hash)` |
| settings_rates | `settings_rates_key_effective_from_key` | `btree (key, effective_from)` |
| shift_swap_requests | `shift_swap_pending_uq` | `btree (schedule_id) WHERE (status = 'pending'::text)` |
| shifts | `shifts_code_key` | `btree (code)` |
| sites | `sites_code_uq` | `btree (code) WHERE (deleted_at IS NULL)` |
| users | `users_email_uq` | `btree (email) WHERE (deleted_at IS NULL)` |
| users | `users_employee_uq` | `btree (employee_id) WHERE ((employee_id IS NOT NULL) AND (deleted_at IS NULL))` |

## CHECK / UNIQUE / EXCLUDE constraints

| Table | Constraint | Type | Definition |
|---|---|---|---|
| ai_devices | `ai_devices_device_type_check` | CHECK | `CHECK ((device_type = ANY (ARRAY['ai_cctv'::text, 'face_access'::text, 'visitor_qr'::text, 'patrol_gps'::text, 'lpr'::text, 'fire_detection'::text, 'panic_butto` |
| ai_devices | `ai_devices_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['online'::text, 'offline'::text, 'maintenance'::text, 'retired'::text])))` |
| ai_devices | `ai_devices_vendor_id_device_code_key` | UNIQUE | `UNIQUE (vendor_id, device_code)` |
| ai_events | `ai_events_escalation_level_check` | CHECK | `CHECK (((escalation_level >= 0) AND (escalation_level <= 5)))` |
| ai_events | `ai_events_severity_check` | CHECK | `CHECK ((severity = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text])))` |
| ai_events | `ai_events_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['new'::text, 'acknowledged'::text, 'escalated'::text, 'resolved'::text, 'false_alarm'::text])))` |
| ai_events | `ai_events_vendor_id_external_event_id_key` | UNIQUE | `UNIQUE (vendor_id, external_event_id)` |
| ai_vendors | `ai_vendors_adapter_check` | CHECK | `CHECK ((adapter = ANY (ARRAY['generic'::text, 'cctv_ai'::text, 'lpr'::text, 'panic'::text, 'fire'::text])))` |
| ai_vendors | `ai_vendors_code_check` | CHECK | `CHECK ((code ~ '^[a-z0-9_\-]{2,40}$'::text))` |
| ai_vendors | `ai_vendors_code_key` | UNIQUE | `UNIQUE (code)` |
| attachments | `attachments_size_bytes_check` | CHECK | `CHECK ((size_bytes > 0))` |
| attachments | `attachments_stored_name_key` | UNIQUE | `UNIQUE (stored_name)` |
| attendance | `attendance_check` | CHECK | `CHECK (((check_out_at IS NULL) OR (check_in_at IS NULL) OR (check_out_at > check_in_at)))` |
| attendance | `attendance_early_leave_minutes_check` | CHECK | `CHECK ((early_leave_minutes >= 0))` |
| attendance | `attendance_late_minutes_check` | CHECK | `CHECK ((late_minutes >= 0))` |
| attendance | `attendance_source_check` | CHECK | `CHECK ((source = ANY (ARRAY['online'::text, 'offline'::text, 'manual'::text])))` |
| attendance | `attendance_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text, 'corrected'::text])))` |
| attendance | `attendance_worked_minutes_check` | CHECK | `CHECK ((worked_minutes >= 0))` |
| attendance_corrections | `attendance_corrections_check` | CHECK | `CHECK (((requested_check_out IS NULL) OR (requested_check_out > requested_check_in)))` |
| attendance_corrections | `attendance_corrections_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))` |
| attendance_periods | `attendance_periods_check` | CHECK | `CHECK ((period_end >= period_start))` |
| attendance_periods | `attendance_periods_no_overlap` | EXCLUDE | `EXCLUDE USING gist (daterange(period_start, period_end, '[]'::text) WITH &&)` |
| attendance_periods | `attendance_periods_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))` |
| branches | `branches_code_key` | UNIQUE | `UNIQUE (code)` |
| clients | `clients_credit_term_days_check` | CHECK | `CHECK (((credit_term_days >= 0) AND (credit_term_days <= 365)))` |
| clients | `clients_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text])))` |
| contracts | `contracts_billing_day_check` | CHECK | `CHECK (((billing_day >= 1) AND (billing_day <= 31)))` |
| contracts | `contracts_check` | CHECK | `CHECK ((end_date >= start_date))` |
| contracts | `contracts_contract_no_version_key` | UNIQUE | `UNIQUE (contract_no, version)` |
| contracts | `contracts_guards_count_check` | CHECK | `CHECK ((guards_count >= 0))` |
| contracts | `contracts_monthly_value_check` | CHECK | `CHECK ((monthly_value >= (0)::numeric))` |
| contracts | `contracts_payment_term_days_check` | CHECK | `CHECK (((payment_term_days >= 0) AND (payment_term_days <= 365)))` |
| contracts | `contracts_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'expired'::text, 'terminated'::text, 'superseded'::text])))` |
| contracts | `contracts_version_check` | CHECK | `CHECK ((version >= 1))` |
| corrective_actions | `corrective_actions_ca_no_key` | UNIQUE | `UNIQUE (ca_no)` |
| corrective_actions | `corrective_actions_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'pending_verification'::text, 'closed'::text, 'cancelled'::text])))` |
| daily_advances | `daily_advances_advance_no_key` | UNIQUE | `UNIQUE (advance_no)` |
| daily_advances | `daily_advances_amount_check` | CHECK | `CHECK (((amount > (0)::numeric) AND (amount <= (100000)::numeric)))` |
| daily_advances | `daily_advances_check` | CHECK | `CHECK (((status = ANY (ARRAY['attached'::text, 'deducted'::text])) = (payroll_run_id IS NOT NULL)))` |
| daily_advances | `daily_advances_check1` | CHECK | `CHECK (((status <> ALL (ARRAY['approved'::text, 'attached'::text, 'deducted'::text])) OR (approved_by IS NOT NULL)))` |
| daily_advances | `daily_advances_check2` | CHECK | `CHECK (((status <> 'deducted'::text) OR (deducted_at IS NOT NULL)))` |
| daily_advances | `daily_advances_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text, 'attached'::text, 'deducted'::text])))` |
| daily_reports | `daily_reports_manpower_actual_check` | CHECK | `CHECK ((manpower_actual >= 0))` |
| daily_reports | `daily_reports_manpower_planned_check` | CHECK | `CHECK ((manpower_planned >= 0))` |
| daily_reports | `daily_reports_report_no_key` | UNIQUE | `UNIQUE (report_no)` |
| daily_reports | `daily_reports_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'acknowledged'::text])))` |
| debt_followups | `debt_followups_method_check` | CHECK | `CHECK ((method = ANY (ARRAY['phone'::text, 'email'::text, 'visit'::text, 'letter'::text, 'line'::text])))` |
| document_sequences | `document_sequences_last_value_check` | CHECK | `CHECK ((last_value >= 0))` |
| employee_documents | `employee_documents_check` | CHECK | `CHECK (((expiry_date IS NULL) OR (issue_date IS NULL) OR (expiry_date >= issue_date)))` |
| employee_documents | `employee_documents_doc_type_check` | CHECK | `CHECK ((doc_type = ANY (ARRAY['id_card'::text, 'guard_license'::text, 'criminal_record'::text, 'health_check'::text, 'application'::text, 'employment_contract':` |
| employee_site_history | `employee_site_history_check` | CHECK | `CHECK (((end_date IS NULL) OR (end_date >= start_date)))` |
| employee_training | `employee_training_hours_check` | CHECK | `CHECK (((hours IS NULL) OR (hours > (0)::numeric)))` |
| employee_training | `employee_training_result_check` | CHECK | `CHECK ((result = ANY (ARRAY['passed'::text, 'failed'::text, 'attended'::text])))` |
| employees | `employees_criminal_check_result_check` | CHECK | `CHECK ((criminal_check_result = ANY (ARRAY['pending'::text, 'clear'::text, 'flagged'::text])))` |
| employees | `employees_daily_wage_check` | CHECK | `CHECK ((daily_wage >= (0)::numeric))` |
| employees | `employees_diligence_allowance_check` | CHECK | `CHECK ((diligence_allowance >= (0)::numeric))` |
| employees | `employees_employment_type_check` | CHECK | `CHECK ((employment_type = ANY (ARRAY['daily'::text, 'monthly'::text])))` |
| employees | `employees_gender_check` | CHECK | `CHECK ((gender = ANY (ARRAY['male'::text, 'female'::text, 'other'::text])))` |
| employees | `employees_health_check_result_check` | CHECK | `CHECK ((health_check_result = ANY (ARRAY['pending'::text, 'fit'::text, 'unfit'::text])))` |
| employees | `employees_monthly_salary_check` | CHECK | `CHECK ((monthly_salary >= (0)::numeric))` |
| employees | `employees_position_allowance_check` | CHECK | `CHECK ((position_allowance >= (0)::numeric))` |
| employees | `employees_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'resigned'::text, 'blacklisted'::text])))` |
| employees | `employees_travel_allowance_check` | CHECK | `CHECK ((travel_allowance >= (0)::numeric))` |
| equipment | `equipment_asset_code_key` | UNIQUE | `UNIQUE (asset_code)` |
| equipment | `equipment_category_check` | CHECK | `CHECK ((category = ANY (ARRAY['radio'::text, 'phone'::text, 'flashlight'::text, 'baton_light'::text, 'reflective_vest'::text, 'uniform'::text, 'guard_scan'::tex` |
| equipment | `equipment_cost_check` | CHECK | `CHECK (((cost IS NULL) OR (cost >= (0)::numeric)))` |
| equipment | `equipment_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['in_stock'::text, 'assigned'::text, 'repair'::text, 'lost'::text, 'retired'::text])))` |
| equipment_assignments | `equipment_assignments_check` | CHECK | `CHECK (((employee_id IS NOT NULL) OR (site_id IS NOT NULL)))` |
| equipment_assignments | `equipment_assignments_check1` | CHECK | `CHECK (((returned_at IS NULL) OR (returned_at >= assigned_at)))` |
| equipment_assignments | `equipment_assignments_returned_condition_check` | CHECK | `CHECK ((returned_condition = ANY (ARRAY['good'::text, 'damaged'::text, 'lost'::text])))` |
| handovers | `handovers_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text])))` |
| incident_actions | `incident_actions_action_type_check` | CHECK | `CHECK ((action_type = ANY (ARRAY['status_change'::text, 'note'::text, 'response'::text, 'evidence'::text, 'escalation'::text])))` |
| incidents | `incidents_category_check` | CHECK | `CHECK ((category = ANY (ARRAY['theft'::text, 'intrusion'::text, 'fire'::text, 'accident'::text, 'medical'::text, 'vandalism'::text, 'dispute'::text, 'suspicious` |
| incidents | `incidents_check` | CHECK | `CHECK (((status <> 'closed'::text) OR ((closed_by IS NOT NULL) AND (root_cause IS NOT NULL) AND (corrective_action IS NOT NULL))))` |
| incidents | `incidents_incident_no_key` | UNIQUE | `UNIQUE (incident_no)` |
| incidents | `incidents_severity_check` | CHECK | `CHECK ((severity = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'critical'::text])))` |
| incidents | `incidents_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['reported'::text, 'acknowledged'::text, 'responding'::text, 'controlled'::text, 'investigating'::text, 'closed'::text])))` |
| inspections | `inspections_inspection_no_key` | UNIQUE | `UNIQUE (inspection_no)` |
| inspections | `inspections_inspection_type_check` | CHECK | `CHECK ((inspection_type = ANY (ARRAY['site_audit'::text, 'surprise'::text, 'uniform'::text, 'attendance'::text, 'patrol'::text, 'report_accuracy'::text, 'client` |
| inspections | `inspections_score_check` | CHECK | `CHECK (((score IS NULL) OR ((score >= (0)::numeric) AND (score <= (100)::numeric))))` |
| inspections | `inspections_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'closed'::text])))` |
| invoice_items | `invoice_items_amount_check` | CHECK | `CHECK ((amount >= (0)::numeric))` |
| invoice_items | `invoice_items_invoice_id_line_no_key` | UNIQUE | `UNIQUE (invoice_id, line_no)` |
| invoice_items | `invoice_items_quantity_check` | CHECK | `CHECK ((quantity > (0)::numeric))` |
| invoice_items | `invoice_items_unit_price_check` | CHECK | `CHECK ((unit_price >= (0)::numeric))` |
| invoices | `invoices_check` | CHECK | `CHECK ((due_date >= issue_date))` |
| invoices | `invoices_check1` | CHECK | `CHECK (((status = 'draft'::text) OR (doc_no IS NOT NULL)))` |
| invoices | `invoices_check2` | CHECK | `CHECK (((doc_type <> 'credit_note'::text) OR (ref_invoice_id IS NOT NULL)))` |
| invoices | `invoices_check3` | CHECK | `CHECK (((paid_amount + credited_amount) <= (total + 0.01)))` |
| invoices | `invoices_credited_amount_check` | CHECK | `CHECK ((credited_amount >= (0)::numeric))` |
| invoices | `invoices_doc_type_check` | CHECK | `CHECK ((doc_type = ANY (ARRAY['billing_note'::text, 'invoice'::text, 'tax_invoice'::text, 'receipt'::text, 'credit_note'::text])))` |
| invoices | `invoices_paid_amount_check` | CHECK | `CHECK ((paid_amount >= (0)::numeric))` |
| invoices | `invoices_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'issued'::text, 'partially_paid'::text, 'paid'::text, 'cancelled'::text])))` |
| invoices | `invoices_subtotal_check` | CHECK | `CHECK ((subtotal >= (0)::numeric))` |
| invoices | `invoices_total_check` | CHECK | `CHECK ((total >= (0)::numeric))` |
| invoices | `invoices_vat_amount_check` | CHECK | `CHECK ((vat_amount >= (0)::numeric))` |
| invoices | `invoices_vat_rate_check` | CHECK | `CHECK (((vat_rate >= (0)::numeric) AND (vat_rate < (1)::numeric)))` |
| invoices | `invoices_wht_rate_check` | CHECK | `CHECK (((wht_rate >= (0)::numeric) AND (wht_rate < (1)::numeric)))` |
| kpi_targets | `kpi_targets_period_month_check` | CHECK | `CHECK ((EXTRACT(day FROM period_month) = (1)::numeric))` |
| kpi_targets | `kpi_targets_period_month_metric_key` | UNIQUE | `UNIQUE (period_month, metric)` |
| leave_requests | `leave_requests_check` | CHECK | `CHECK ((end_date >= start_date))` |
| leave_requests | `leave_requests_days_check` | CHECK | `CHECK ((days > (0)::numeric))` |
| leave_requests | `leave_requests_leave_type_check` | CHECK | `CHECK ((leave_type = ANY (ARRAY['sick'::text, 'personal'::text, 'annual'::text, 'maternity'::text, 'ordination'::text, 'military'::text, 'other'::text])))` |
| leave_requests | `leave_requests_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))` |
| notifications | `notifications_dedupe_key_key` | UNIQUE | `UNIQUE (dedupe_key)` |
| notifications | `notifications_severity_check` | CHECK | `CHECK ((severity = ANY (ARRAY['info'::text, 'warning'::text, 'critical'::text])))` |
| overtime | `overtime_hours_check` | CHECK | `CHECK (((hours > (0)::numeric) AND (hours <= (12)::numeric)))` |
| overtime | `overtime_rate_multiplier_check` | CHECK | `CHECK (((rate_multiplier >= (1)::numeric) AND (rate_multiplier <= (3)::numeric)))` |
| overtime | `overtime_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))` |
| password_reset_tokens | `password_reset_tokens_token_hash_key` | UNIQUE | `UNIQUE (token_hash)` |
| patrol_logs | `patrol_logs_method_check` | CHECK | `CHECK ((method = ANY (ARRAY['qr'::text, 'nfc'::text, 'gps'::text, 'manual'::text])))` |
| patrol_logs | `patrol_logs_result_check` | CHECK | `CHECK ((result = ANY (ARRAY['normal'::text, 'issue'::text])))` |
| patrol_points | `patrol_points_qr_code_key` | UNIQUE | `UNIQUE (qr_code)` |
| patrol_points | `patrol_points_route_id_code_key` | UNIQUE | `UNIQUE (route_id, code)` |
| patrol_routes | `patrol_routes_frequency_minutes_check` | CHECK | `CHECK (((frequency_minutes >= 10) AND (frequency_minutes <= 1440)))` |
| payments | `payments_amount_check` | CHECK | `CHECK ((amount > (0)::numeric))` |
| payments | `payments_method_check` | CHECK | `CHECK ((method = ANY (ARRAY['transfer'::text, 'cheque'::text, 'cash'::text, 'other'::text])))` |
| payments | `payments_payment_no_key` | UNIQUE | `UNIQUE (payment_no)` |
| payments | `payments_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['recorded'::text, 'voided'::text])))` |
| payments | `payments_wht_amount_check` | CHECK | `CHECK ((wht_amount >= (0)::numeric))` |
| payroll_adjustments | `payroll_adjustments_adj_type_check` | CHECK | `CHECK ((adj_type = ANY (ARRAY['income'::text, 'deduction'::text])))` |
| payroll_adjustments | `payroll_adjustments_amount_check` | CHECK | `CHECK ((amount > (0)::numeric))` |
| payroll_items | `payroll_items_no_double_regular` | EXCLUDE | `EXCLUDE USING gist (employee_id WITH =, daterange(period_start, period_end, '[]'::text) WITH &&) WHERE (((run_type = 'regular'::text) AND (NOT is_void)))` |
| payroll_items | `payroll_items_payroll_run_id_employee_id_key` | UNIQUE | `UNIQUE (payroll_run_id, employee_id)` |
| payroll_runs | `payroll_runs_check` | CHECK | `CHECK ((period_end >= period_start))` |
| payroll_runs | `payroll_runs_check1` | CHECK | `CHECK (((run_type = 'reversal'::text) = (reverses_run_id IS NOT NULL)))` |
| payroll_runs | `payroll_runs_check2` | CHECK | `CHECK (((status <> 'approved'::text) OR (approved_by IS NOT NULL)))` |
| payroll_runs | `payroll_runs_check3` | CHECK | `CHECK (((status <> 'locked'::text) OR (locked_by IS NOT NULL)))` |
| payroll_runs | `payroll_runs_run_no_key` | UNIQUE | `UNIQUE (run_no)` |
| payroll_runs | `payroll_runs_run_type_check` | CHECK | `CHECK ((run_type = ANY (ARRAY['regular'::text, 'adjustment'::text, 'reversal'::text])))` |
| payroll_runs | `payroll_runs_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'reviewed'::text, 'approved'::text, 'paid'::text, 'locked'::text, 'reversed'::text, 'cancelled'::text])))` |
| permissions | `permissions_code_key` | UNIQUE | `UNIQUE (code)` |
| post_shift_requirements | `post_shift_requirements_headcount_check` | CHECK | `CHECK (((headcount >= 1) AND (headcount <= 50)))` |
| post_shift_requirements | `post_shift_requirements_post_id_shift_id_key` | UNIQUE | `UNIQUE (post_id, shift_id)` |
| posts | `posts_site_id_code_key` | UNIQUE | `UNIQUE (site_id, code)` |
| quotation_items | `quotation_items_quantity_check` | CHECK | `CHECK ((quantity > (0)::numeric))` |
| quotation_items | `quotation_items_quotation_id_line_no_key` | UNIQUE | `UNIQUE (quotation_id, line_no)` |
| quotations | `quotations_check` | CHECK | `CHECK ((valid_until >= issue_date))` |
| quotations | `quotations_quotation_no_key` | UNIQUE | `UNIQUE (quotation_no)` |
| quotations | `quotations_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['draft'::text, 'sent'::text, 'accepted'::text, 'rejected'::text, 'expired'::text, 'cancelled'::text])))` |
| quotations | `quotations_target_margin_check` | CHECK | `CHECK (((target_margin >= (0)::numeric) AND (target_margin < (1)::numeric)))` |
| roles | `roles_code_key` | UNIQUE | `UNIQUE (code)` |
| roles | `roles_data_scope_check` | CHECK | `CHECK ((data_scope = ANY (ARRAY['all'::text, 'assigned_sites'::text, 'client'::text, 'self'::text])))` |
| sales_opportunities | `sales_opportunities_budget_check` | CHECK | `CHECK (((budget IS NULL) OR (budget >= (0)::numeric)))` |
| sales_opportunities | `sales_opportunities_check` | CHECK | `CHECK (((stage <> ALL (ARRAY['won'::text, 'lost'::text])) OR (win_loss_reason IS NOT NULL)))` |
| sales_opportunities | `sales_opportunities_expected_monthly_value_check` | CHECK | `CHECK (((expected_monthly_value IS NULL) OR (expected_monthly_value >= (0)::numeric)))` |
| sales_opportunities | `sales_opportunities_num_posts_check` | CHECK | `CHECK (((num_posts IS NULL) OR (num_posts >= 0)))` |
| sales_opportunities | `sales_opportunities_num_shifts_check` | CHECK | `CHECK (((num_shifts IS NULL) OR (num_shifts >= 0)))` |
| sales_opportunities | `sales_opportunities_opp_no_key` | UNIQUE | `UNIQUE (opp_no)` |
| sales_opportunities | `sales_opportunities_probability_check` | CHECK | `CHECK (((probability >= 0) AND (probability <= 100)))` |
| sales_opportunities | `sales_opportunities_stage_check` | CHECK | `CHECK ((stage = ANY (ARRAY['lead'::text, 'qualified'::text, 'survey'::text, 'costing'::text, 'proposal'::text, 'negotiation'::text, 'won'::text, 'lost'::text, '` |
| schedules | `schedules_assignment_type_check` | CHECK | `CHECK ((assignment_type = ANY (ARRAY['regular'::text, 'relief'::text, 'replacement'::text, 'overtime'::text])))` |
| schedules | `schedules_check` | CHECK | `CHECK ((end_at > start_at))` |
| schedules | `schedules_check1` | CHECK | `CHECK (((end_at - start_at) <= '24:00:00'::interval))` |
| schedules | `schedules_no_overlap` | EXCLUDE | `EXCLUDE USING gist (employee_id WITH =, tstzrange(start_at, end_at, '[)'::text) WITH &&) WHERE ((status <> ALL (ARRAY['cancelled'::text, 'swapped'::text])))` |
| schedules | `schedules_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['planned'::text, 'confirmed'::text, 'completed'::text, 'absent'::text, 'no_show'::text, 'leave'::text, 'cancelled'::text, 'swapped':` |
| sessions | `sessions_token_hash_key` | UNIQUE | `UNIQUE (token_hash)` |
| settings_rates | `settings_rates_key_effective_from_key` | UNIQUE | `UNIQUE (key, effective_from)` |
| shift_swap_requests | `shift_swap_requests_check` | CHECK | `CHECK ((from_employee_id <> to_employee_id))` |
| shift_swap_requests | `shift_swap_requests_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'cancelled'::text])))` |
| shifts | `shifts_code_key` | UNIQUE | `UNIQUE (code)` |
| shifts | `shifts_hours_check` | CHECK | `CHECK (((hours > (0)::numeric) AND (hours <= (24)::numeric)))` |
| shifts | `shifts_shift_type_check` | CHECK | `CHECK ((shift_type = ANY (ARRAY['day'::text, 'night'::text, 'other'::text])))` |
| site_logs | `site_logs_check` | CHECK | `CHECK (((time_out IS NULL) OR (time_in IS NULL) OR (time_out >= time_in)))` |
| site_logs | `site_logs_id_card_last4_check` | CHECK | `CHECK (((id_card_last4 IS NULL) OR (id_card_last4 ~ '^[0-9]{4}$'::text)))` |
| site_logs | `site_logs_log_type_check` | CHECK | `CHECK ((log_type = ANY (ARRAY['visitor'::text, 'vehicle'::text, 'contractor'::text, 'key'::text, 'parcel'::text, 'lost_found'::text, 'drill'::text])))` |
| site_logs | `site_logs_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))` |
| site_surveys | `site_surveys_day_shift_guards_check` | CHECK | `CHECK ((day_shift_guards >= 0))` |
| site_surveys | `site_surveys_hours_per_shift_check` | CHECK | `CHECK (((hours_per_shift > (0)::numeric) AND (hours_per_shift <= (24)::numeric)))` |
| site_surveys | `site_surveys_night_shift_guards_check` | CHECK | `CHECK ((night_shift_guards >= 0))` |
| site_surveys | `site_surveys_num_posts_check` | CHECK | `CHECK ((num_posts >= 0))` |
| sites | `sites_geofence_radius_m_check` | CHECK | `CHECK (((geofence_radius_m >= 20) AND (geofence_radius_m <= 5000)))` |
| sites | `sites_latitude_check` | CHECK | `CHECK (((latitude >= ('-90'::integer)::numeric) AND (latitude <= (90)::numeric)))` |
| sites | `sites_longitude_check` | CHECK | `CHECK (((longitude >= ('-180'::integer)::numeric) AND (longitude <= (180)::numeric)))` |
| sites | `sites_required_headcount_check` | CHECK | `CHECK ((required_headcount >= 0))` |
| sites | `sites_status_check` | CHECK | `CHECK ((status = ANY (ARRAY['preparing'::text, 'active'::text, 'suspended'::text, 'closed'::text])))` |
