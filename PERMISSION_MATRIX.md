# PERMISSION MATRIX

> สร้างอัตโนมัติจากตาราง `roles`, `permissions`, `role_permissions` ในฐานข้อมูล (migration `0008_reference_data.sql`) — ตรงกับที่ Backend บังคับใช้จริง

## Roles และ Data Scope

| ย่อ | Role | ชื่อไทย | Data scope | ความหมาย |
|---|---|---|---|---|
| SA | `super_admin` | ผู้ดูแลระบบสูงสุด | `all` | ทุกหน่วยงาน |
| EX | `executive` | ผู้บริหาร | `all` | ทุกหน่วยงาน |
| OM | `operations_manager` | ผู้จัดการฝ่ายปฏิบัติการ | `all` | ทุกหน่วยงาน |
| AM | `area_manager` | ผู้จัดการเขต | `assigned_sites` | เฉพาะหน่วยงานที่ได้รับมอบหมาย (user_site_access) |
| IN | `inspector` | สายตรวจ/ผู้ตรวจ | `assigned_sites` | เฉพาะหน่วยงานที่ได้รับมอบหมาย (user_site_access) |
| SS | `site_supervisor` | หัวหน้าหน่วย | `assigned_sites` | เฉพาะหน่วยงานที่ได้รับมอบหมาย (user_site_access) |
| SG | `security_guard` | พนักงานรักษาความปลอดภัย | `self` | เฉพาะข้อมูลของตนเอง (+ หน่วยงานประจำสำหรับรายงาน/เหตุการณ์) |
| HR | `hr_officer` | เจ้าหน้าที่บุคคล | `all` | ทุกหน่วยงาน |
| PO | `payroll_officer` | เจ้าหน้าที่เงินเดือน | `all` | ทุกหน่วยงาน |
| AC | `accountant` | นักบัญชี | `all` | ทุกหน่วยงาน |
| SO | `sales_officer` | เจ้าหน้าที่ขาย | `all` | ทุกหน่วยงาน |
| CV | `client_viewer` | ลูกค้า (ดูข้อมูล) | `client` | เฉพาะหน่วยงานของลูกค้าที่ผูกกับบัญชี |
| AI | `ai_operator` | เจ้าหน้าที่ศูนย์ AI | `all` | ทุกหน่วยงาน |

## สิทธิ์ราย Permission

● = มีสิทธิ์ • การตรวจสิทธิ์ทำที่ API ทุก endpoint (`assertPerm`) และกรองข้อมูลด้วย Data Scope ใน SQL (`scopeSql`) — ซ่อนเมนู/ปุ่มใน UI เป็นเพียงชั้นเสริม

| Module | Permission | คำอธิบาย | SA | EX | OM | AM | IN | SS | SG | HR | PO | AC | SO | CV | AI |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| admin | `audit:read` | ดู Audit Log | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| admin | `settings:manage` | จัดการค่าตั้งระบบและอัตรา | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| admin | `users:manage` | จัดการผู้ใช้ บทบาท และสิทธิ์ | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| ai | `ai:manage` | จัดการผู้ให้บริการและอุปกรณ์ AI | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| ai | `ai:operate` | รับทราบ/ยกระดับ/ปิดเหตุการณ์ AI | ● |  | ● | ● |  |  |  |  |  |  |  |  | ● |
| ai | `ai:read` | ดูเหตุการณ์ AI | ● | ● | ● | ● |  | ● |  |  |  |  |  |  | ● |
| billing | `billing:cancel` | ยกเลิกเอกสาร/ออกใบลดหนี้ | ● | ● |  |  |  |  |  |  |  | ● |  |  |  |
| billing | `billing:export` | ส่งออกลูกหนี้ | ● | ● |  |  |  |  |  |  |  | ● |  |  |  |
| billing | `billing:issue` | ออกเลขที่เอกสาร | ● |  |  |  |  |  |  |  |  | ● |  |  |  |
| billing | `billing:payment` | บันทึก/Void รับชำระ | ● |  |  |  |  |  |  |  |  | ● |  |  |  |
| billing | `billing:read` | ดูเอกสารวางบิล/ลูกหนี้ | ● | ● |  |  |  |  |  |  |  | ● | ● | ● |  |
| billing | `billing:write` | สร้างเอกสารฉบับร่าง | ● |  |  |  |  |  |  |  |  | ● |  |  |  |
| dashboard | `dashboard:view` | ดู Executive Dashboard | ● | ● | ● | ● |  |  |  | ● |  | ● |  |  |  |
| equipment | `equipment:read` | ดูอุปกรณ์ | ● | ● | ● | ● | ● | ● |  | ● |  |  |  |  |  |
| equipment | `equipment:write` | จัดการ/เบิกจ่าย/รับคืนอุปกรณ์ | ● |  | ● |  |  |  |  | ● |  |  |  |  |  |
| files | `files:upload` | อัปโหลดไฟล์แนบ | ● |  | ● | ● | ● | ● | ● | ● | ● | ● | ● |  | ● |
| hr | `employees:delete` | ลบพนักงาน | ● |  |  |  |  |  |  | ● |  |  |  |  |  |
| hr | `employees:export` | ส่งออกพนักงาน | ● | ● | ● |  |  |  |  | ● |  |  |  |  |  |
| hr | `employees:read` | ดูพนักงาน | ● | ● | ● | ● | ● | ● |  | ● | ● |  |  |  |  |
| hr | `employees:read_sensitive` | ดูเลขบัตรประชาชน/บัญชีธนาคารแบบเต็ม | ● |  |  |  |  |  |  | ● | ● |  |  |  |  |
| hr | `employees:write` | เพิ่ม/แก้ไขพนักงาน | ● |  | ● |  |  |  |  | ● |  |  |  |  |  |
| operations | `incidents:close` | อนุมัติปิดเหตุการณ์ | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |
| operations | `incidents:manage` | จัดการสถานะเหตุการณ์ | ● |  | ● | ● |  | ● |  |  |  |  |  |  |  |
| operations | `incidents:read` | ดูเหตุการณ์ | ● | ● | ● | ● | ● | ● | ● |  |  |  |  | ● | ● |
| operations | `incidents:report` | แจ้งเหตุการณ์ | ● |  | ● | ● | ● | ● | ● |  |  |  |  |  | ● |
| operations | `patrol:read` | ดูข้อมูลตรวจจุด | ● | ● | ● | ● | ● | ● | ● |  |  |  |  | ● |  |
| operations | `patrol:scan` | สแกนจุดตรวจ | ● |  | ● |  |  | ● | ● |  |  |  |  |  |  |
| operations | `patrol:write` | จัดการเส้นทาง/จุดตรวจ | ● |  | ● | ● |  |  |  |  |  |  |  |  |  |
| operations | `reports:acknowledge` | รับทราบรายงาน | ● |  | ● | ● |  |  |  |  |  |  |  |  |  |
| operations | `reports:read` | ดูรายงานประจำวัน/ส่งมอบเวร/บันทึกหน่วยงาน | ● | ● | ● | ● | ● | ● | ● |  |  |  |  | ● |  |
| operations | `reports:write` | บันทึกรายงานประจำวัน/ส่งมอบเวร/บันทึกหน่วยงาน | ● |  | ● | ● |  | ● | ● |  |  |  |  |  |  |
| org | `branches:read` | ดูสาขา | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |
| org | `branches:write` | จัดการสาขา | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| org | `clients:delete` | ลบลูกค้า | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| org | `clients:export` | ส่งออกลูกค้า | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| org | `clients:read` | ดูลูกค้า | ● | ● | ● | ● |  |  |  | ● |  | ● | ● |  |  |
| org | `clients:write` | เพิ่ม/แก้ไขลูกค้า | ● |  |  |  |  |  |  |  |  |  | ● |  |  |
| org | `contracts:approve` | อนุมัติ/ล็อกสัญญา | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| org | `contracts:read` | ดูสัญญา | ● | ● | ● | ● |  |  |  |  |  | ● | ● | ● |  |
| org | `contracts:write` | เพิ่ม/แก้ไขสัญญาฉบับร่าง | ● |  |  |  |  |  |  |  |  |  | ● |  |  |
| org | `sites:delete` | ลบหน่วยงาน | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| org | `sites:read` | ดูหน่วยงาน/โครงการ | ● | ● | ● | ● | ● | ● |  | ● | ● | ● | ● | ● | ● |
| org | `sites:write` | เพิ่ม/แก้ไขหน่วยงาน จุด และผลัด | ● |  | ● |  |  |  |  |  |  |  |  |  |  |
| payroll | `advances:approve` | อนุมัติ/ปฏิเสธเงินเบิก | ● |  | ● | ● |  |  |  |  | ● |  |  |  |  |
| payroll | `advances:manage` | ผูก/ถอด/หักเงินเบิกกับ Payroll | ● |  |  |  |  |  |  |  | ● |  |  |  |  |
| payroll | `advances:read` | ดูเงินเบิก | ● | ● | ● | ● |  | ● | ● |  | ● | ● |  |  |  |
| payroll | `advances:request` | สร้าง/ส่งคำขอเงินเบิก | ● |  | ● | ● |  | ● | ● |  |  |  |  |  |  |
| payroll | `payroll:approve` | อนุมัติ Payroll | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| payroll | `payroll:export` | ส่งออก Payroll | ● | ● |  |  |  |  |  |  | ● |  |  |  |  |
| payroll | `payroll:lock` | ล็อก Payroll | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| payroll | `payroll:pay` | บันทึกจ่าย Payroll | ● |  |  |  |  |  |  |  | ● | ● |  |  |  |
| payroll | `payroll:prepare` | สร้าง/คำนวณ/ตรวจทาน Payroll | ● |  |  |  |  |  |  |  | ● |  |  |  |  |
| payroll | `payroll:read` | ดูเงินเดือน (ตามขอบเขต) | ● | ● | ● |  |  |  | ● |  | ● | ● |  |  |  |
| payroll | `payroll:reverse` | Reverse Payroll | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| quality | `corrective:close` | ปิด Corrective Action | ● |  | ● | ● |  |  |  |  |  |  |  |  |  |
| quality | `corrective:read` | ดู Corrective Action | ● | ● | ● | ● | ● | ● |  |  |  |  |  | ● |  |
| quality | `corrective:write` | สร้าง/อัปเดต Corrective Action | ● |  | ● | ● | ● | ● |  |  |  |  |  |  |  |
| quality | `inspections:read` | ดูผลตรวจคุณภาพ | ● | ● | ● | ● | ● |  |  |  |  |  |  | ● |  |
| quality | `inspections:write` | บันทึกผลตรวจคุณภาพ | ● |  | ● | ● | ● |  |  |  |  |  |  |  |  |
| sales | `crm:read` | ดู CRM | ● | ● |  |  |  |  |  |  |  |  | ● |  |  |
| sales | `crm:write` | จัดการ CRM | ● |  |  |  |  |  |  |  |  |  | ● |  |  |
| sales | `quotations:approve` | ส่ง/ยืนยันใบเสนอราคา | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| sales | `quotations:read` | ดูใบเสนอราคา | ● | ● |  |  |  |  |  |  |  | ● | ● |  |  |
| sales | `quotations:write` | สร้าง/คำนวณใบเสนอราคา | ● |  |  |  |  |  |  |  |  |  | ● |  |  |
| workforce | `attendance:approve` | อนุมัติแก้ไขเวลาและปิดงวด | ● |  | ● | ● |  |  |  |  | ● |  |  |  |  |
| workforce | `attendance:checkin` | ลงเวลาเข้า-ออกงาน | ● |  |  |  |  | ● | ● |  |  |  |  |  |  |
| workforce | `attendance:read` | ดูการลงเวลา | ● | ● | ● | ● | ● | ● | ● | ● | ● |  |  |  |  |
| workforce | `attendance:write` | ขอแก้ไขเวลา/บันทึกแทน | ● |  | ● | ● |  | ● |  |  |  |  |  |  |  |
| workforce | `leave:approve` | อนุมัติใบลา | ● |  | ● | ● |  |  |  | ● |  |  |  |  |  |
| workforce | `leave:read` | ดูใบลา | ● | ● | ● | ● |  | ● | ● | ● | ● |  |  |  |  |
| workforce | `leave:request` | ยื่นใบลา | ● |  |  |  |  | ● | ● |  |  |  |  |  |  |
| workforce | `overtime:approve` | อนุมัติ OT | ● |  | ● | ● |  |  |  |  | ● |  |  |  |  |
| workforce | `overtime:read` | ดู OT | ● | ● | ● | ● |  | ● |  |  | ● |  |  |  |  |
| workforce | `overtime:request` | ขอ OT | ● |  |  |  |  | ● |  |  |  |  |  |  |  |
| workforce | `schedules:read` | ดูตารางเวร | ● | ● | ● | ● | ● | ● | ● | ● | ● |  |  |  |  |
| workforce | `schedules:write` | จัดตารางเวร | ● |  | ● | ● |  | ● |  |  |  |  |  |  |  |

## กฎเพิ่มเติมที่บังคับใน Backend

- **Segregation of Duties:** ผู้สร้างคำขอเงินเบิก/ใบลา/OT/แก้ไขเวลา อนุมัติรายการของตนเองไม่ได้; ผู้จัดทำหรือผู้ตรวจทาน Payroll อนุมัติรอบเดียวกันไม่ได้ (ยกเว้น Super Admin)
- **Super Admin:** กำหนดบทบาท Super Admin ได้เฉพาะ Super Admin; ห้ามปิด/ลบ Super Admin คนสุดท้าย; ห้ามลบ/ปิดบัญชีตนเอง
- **ข้อมูลส่วนบุคคล:** เลขบัตรประชาชน/เลขบัญชี เข้ารหัส AES-256-GCM แสดงเต็มเฉพาะ `employees:read_sensitive` และทุกครั้งที่เปิดดูจะบันทึก Audit Log (`view_sensitive`)
- **ส่งออกไฟล์โอนเงิน:** เลขบัญชีเต็มเฉพาะผู้มี `payroll:export` + `employees:read_sensitive`; ทุกการ export บันทึก Audit Log
- **การเข้าถึงข้ามหน่วยงาน:** ร้องขอ ID ของหน่วยงานที่ไม่มีสิทธิ์ ได้ 404 (ไม่เปิดเผยว่ามีข้อมูล)
- **ไฟล์แนบ:** ต้องมีสิทธิ์อ่าน/เขียนรายการต้นทาง + อยู่ใน Data Scope; URL ดาวน์โหลดมีอายุ 5 นาทีและผูกกับผู้ใช้
