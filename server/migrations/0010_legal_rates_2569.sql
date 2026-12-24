-- 0010_legal_rates_2569.sql
-- Statutory rate schedule already published in the Royal Gazette (effective-dated, editable in Settings).
-- SSO wage cap (Ministerial Regulation on min/max wage base for s.33 contributions B.E. 2568, given 11 Dec 2568):
--   2026-01-01..2028-12-31 = 17,500 (already in 0008), 2029-01-01..2031-12-31 = 20,000, from 2032-01-01 = 23,000.

INSERT INTO settings_rates (key, value, effective_from, description) VALUES
  ('sso_wage_cap', 20000, '2029-01-01',
   'เพดานค่าจ้างประกันสังคม ม.33 ปี 2572–2574 (กฎกระทรวงกำหนดค่าจ้างขั้นต่ำและขั้นสูงที่ใช้เป็นฐานคำนวณเงินสมทบ พ.ศ. 2568)'),
  ('sso_wage_cap', 23000, '2032-01-01',
   'เพดานค่าจ้างประกันสังคม ม.33 ปี 2575 เป็นต้นไป (กฎกระทรวงกำหนดค่าจ้างขั้นต่ำและขั้นสูงที่ใช้เป็นฐานคำนวณเงินสมทบ พ.ศ. 2568)')
ON CONFLICT (key, effective_from) DO NOTHING;
