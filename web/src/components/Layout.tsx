import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { label } from '../lib/labels';
import { pendingCount } from '../lib/offline';
import { cx } from './ui';

export interface NavItem {
  to: string;
  label: string;
  perm?: string[];
  icon?: string;
}
export interface NavGroup {
  title: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    title: 'ภาพรวม',
    items: [
      { to: '/', label: 'Executive Dashboard', perm: ['dashboard:view'], icon: '📊' },
      { to: '/me', label: 'งานของฉัน', perm: ['attendance:checkin', 'schedules:read'], icon: '🧑‍✈️' },
      { to: '/notifications', label: 'การแจ้งเตือน', icon: '🔔' },
    ],
  },
  {
    title: 'ลูกค้าและโครงการ',
    items: [
      { to: '/branches', label: 'สาขา', perm: ['branches:read', 'branches:write'], icon: '🏬' },
      { to: '/clients', label: 'ลูกค้า', perm: ['clients:read'], icon: '🏢' },
      { to: '/client-contacts', label: 'ผู้ติดต่อลูกค้า', perm: ['clients:read'], icon: '📇' },
      { to: '/sites', label: 'หน่วยงาน/โครงการ', perm: ['sites:read'], icon: '📍' },
      { to: '/posts', label: 'จุดปฏิบัติงาน', perm: ['sites:read'], icon: '🚧' },
      { to: '/post-requirements', label: 'อัตรากำลังต่อจุด', perm: ['sites:read'], icon: '👥' },
      { to: '/contracts', label: 'สัญญาบริการ', perm: ['contracts:read'], icon: '📄' },
    ],
  },
  {
    title: 'บุคคล (HR)',
    items: [
      { to: '/employees', label: 'พนักงาน', perm: ['employees:read'], icon: '🪪' },
      { to: '/employee-documents', label: 'เอกสารพนักงาน', perm: ['employees:read'], icon: '🗂️' },
      { to: '/employee-training', label: 'ประวัติอบรม', perm: ['employees:read'], icon: '🎓' },
      { to: '/hr/expiring', label: 'เอกสารใกล้หมดอายุ', perm: ['employees:read'], icon: '⏰' },
    ],
  },
  {
    title: 'ตารางเวรและเวลา',
    items: [
      { to: '/schedules', label: 'ตารางเวร', perm: ['schedules:read'], icon: '📅' },
      { to: '/schedules/planner', label: 'วางแผน/อัตรากำลังขาด', perm: ['schedules:write'], icon: '🧮' },
      { to: '/shift-swaps', label: 'สลับเวร', perm: ['schedules:read'], icon: '🔁' },
      { to: '/leave-requests', label: 'ใบลา', perm: ['leave:read'], icon: '🏖️' },
      { to: '/overtime', label: 'OT', perm: ['overtime:read'], icon: '⏱️' },
      { to: '/attendance', label: 'การลงเวลา', perm: ['attendance:read'], icon: '🕘' },
      { to: '/attendance-corrections', label: 'แก้ไขเวลา', perm: ['attendance:read'], icon: '✏️' },
      { to: '/attendance-periods', label: 'ปิดงวดเวลา', perm: ['attendance:approve'], icon: '🔒' },
      { to: '/shifts', label: 'ผลัดการทำงาน', perm: ['sites:write'], icon: '🌓' },
    ],
  },
  {
    title: 'เงินเบิกและเงินเดือน',
    items: [
      { to: '/advances', label: 'เงินเบิกรายวัน', perm: ['advances:read'], icon: '💵' },
      { to: '/payroll', label: 'Payroll', perm: ['payroll:prepare', 'payroll:approve', 'payroll:pay', 'payroll:lock'], icon: '🧾' },
      { to: '/me/payslips', label: 'สลิปเงินเดือนของฉัน', perm: ['payroll:read'], icon: '📃' },
    ],
  },
  {
    title: 'ปฏิบัติการรักษาความปลอดภัย',
    items: [
      { to: '/incidents', label: 'Incident Report', perm: ['incidents:read'], icon: '🚨' },
      { to: '/daily-reports', label: 'รายงานประจำวัน', perm: ['reports:read'], icon: '📝' },
      { to: '/handovers', label: 'ส่งมอบเวร', perm: ['reports:read'], icon: '🤝' },
      { to: '/site-logs', label: 'บันทึกหน่วยงาน', perm: ['reports:read'], icon: '📒' },
      { to: '/patrol/scan', label: 'สแกนจุดตรวจ', perm: ['patrol:scan'], icon: '📷' },
      { to: '/patrol-routes', label: 'เส้นทางตรวจ', perm: ['patrol:read'], icon: '🗺️' },
      { to: '/patrol-points', label: 'จุดตรวจ (QR)', perm: ['patrol:read'], icon: '🔳' },
      { to: '/patrol-logs', label: 'ประวัติตรวจจุด', perm: ['patrol:read'], icon: '🧭' },
    ],
  },
  {
    title: 'คุณภาพและอุปกรณ์',
    items: [
      { to: '/inspections', label: 'ตรวจคุณภาพ', perm: ['inspections:read'], icon: '✅' },
      { to: '/corrective-actions', label: 'Corrective Action', perm: ['corrective:read'], icon: '🛠️' },
      { to: '/equipment', label: 'อุปกรณ์/เครื่องแบบ', perm: ['equipment:read'], icon: '📻' },
      { to: '/equipment-assignments', label: 'ประวัติเบิก-คืน', perm: ['equipment:read'], icon: '📦' },
    ],
  },
  {
    title: 'ขายและบัญชี',
    items: [
      { to: '/crm', label: 'CRM / Sales Pipeline', perm: ['crm:read'], icon: '📈' },
      { to: '/site-surveys', label: 'สำรวจหน้างาน', perm: ['crm:read'], icon: '🔍' },
      { to: '/quotations', label: 'ใบเสนอราคา/Costing', perm: ['quotations:read'], icon: '🧮' },
      { to: '/invoices', label: 'เอกสารวางบิล/Invoice', perm: ['billing:read'], icon: '🧾' },
      { to: '/payments', label: 'รับชำระ', perm: ['billing:read'], icon: '💳' },
      { to: '/ar-aging', label: 'ลูกหนี้ (Aging)', perm: ['billing:read'], icon: '📉' },
    ],
  },
  {
    title: 'AI Security',
    items: [
      { to: '/ai', label: 'Command Center', perm: ['ai:read'], icon: '🛰️' },
      { to: '/ai-events', label: 'เหตุการณ์ AI', perm: ['ai:read'], icon: '⚠️' },
      { to: '/ai-devices', label: 'อุปกรณ์ AI', perm: ['ai:read'], icon: '📹' },
      { to: '/ai-vendors', label: 'Integration Adapter', perm: ['ai:manage'], icon: '🔌' },
    ],
  },
  {
    title: 'ผู้ดูแลระบบ',
    items: [
      { to: '/admin/users', label: 'ผู้ใช้งาน', perm: ['users:manage'], icon: '👤' },
      { to: '/admin/permissions', label: 'Permission Matrix', perm: ['users:manage', 'audit:read'], icon: '🛡️' },
      { to: '/admin/audit', label: 'Audit Log', perm: ['audit:read'], icon: '🔎' },
      { to: '/admin/settings', label: 'ค่าตั้งระบบ/อัตรา', perm: ['settings:manage'], icon: '⚙️' },
    ],
  },
];

export function Layout() {
  const { me, can, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const [queued, setQueued] = useState(0);
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const t = setInterval(async () => setQueued(await pendingCount()), 5000);
    void pendingCount().then(setQueued);
    return () => clearInterval(t);
  }, []);
  const { data: notif } = useQuery({
    queryKey: ['notifications-unread'],
    queryFn: () => api<{ data: Row[] }>('/notifications', { query: { unread: 1 } }),
    refetchInterval: 60_000,
    enabled: !!me,
  });
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(...i.perm)) })).filter((g) => g.items.length);
  const unread = notif?.data.length ?? 0;

  const sidebar: ReactNode = (
    <nav className="flex h-full flex-col overflow-y-auto bg-rsc-950 px-3 pb-6 pt-4 text-slate-200" aria-label="เมนูหลัก">
      <div className="mb-4 flex items-center gap-2 px-2">
        <img src="/icon.svg" alt="" className="h-9 w-9" />
        <div>
          <p className="text-sm font-bold text-white">RSC Security</p>
          <p className="text-[11px] text-slate-400">Management System</p>
        </div>
      </div>
      {groups.map((g) => (
        <div key={g.title} className="mb-3">
          <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.title}</p>
          {g.items.map((i) => (
            <NavLink
              key={i.to}
              to={i.to}
              end={i.to === '/' || i.to === '/me' || i.to === '/schedules' || i.to === '/payroll'}
              className={({ isActive }) => cx('flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm', isActive ? 'bg-rsc-800 font-medium text-white' : 'hover:bg-white/10')}
            >
              <span aria-hidden>{i.icon}</span>
              {i.label}
              {i.to === '/notifications' && unread > 0 && <span className="ml-auto rounded-full bg-red-500 px-1.5 text-[10px] text-white">{unread}</span>}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw]">{sidebar}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur sm:px-6">
          <button className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)} aria-label="เปิดเมนู" data-testid="menu-btn">
            ☰
          </button>
          <p className="min-w-0 truncate text-sm font-semibold text-rsc-900 sm:text-base">
            <span className="sm:hidden">RSC Security</span>
            <span className="hidden sm:inline">บริษัท รักษาความปลอดภัย รวมพล เซฟตี้ คอนโทรล จำกัด</span>
          </p>
          <div className="ml-auto flex items-center gap-2">
            {queued > 0 && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800" title="รายการรอส่งเมื่อออนไลน์">
                ⏳ รอส่ง {queued}
              </span>
            )}
            <button className="relative rounded-lg p-2 hover:bg-slate-100" onClick={() => nav('/notifications')} aria-label="การแจ้งเตือน">
              🔔{unread > 0 && <span className="absolute -right-0.5 -top-0.5 rounded-full bg-red-500 px-1 text-[10px] text-white">{unread}</span>}
            </button>
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium text-slate-800">{me?.user.full_name}</p>
              <p className="text-[11px] text-slate-500">{me?.roles.map((r) => label('role', r)).join(', ')}</p>
            </div>
            <button className="whitespace-nowrap rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50" onClick={() => nav('/account')} aria-label="บัญชีของฉัน">
              <span className="sm:hidden">👤</span>
              <span className="hidden sm:inline">บัญชี</span>
            </button>
            <button className="whitespace-nowrap rounded-lg bg-slate-800 px-2 py-1 text-xs text-white hover:bg-slate-900" onClick={() => void logout().then(() => nav('/login'))} data-testid="logout-btn" aria-label="ออกจากระบบ">
              <span className="sm:hidden">ออก</span>
              <span className="hidden sm:inline">ออกจากระบบ</span>
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6">
          <Outlet />
        </main>
        <footer className="border-t bg-white px-6 py-3 text-center text-[11px] text-slate-400">
          RSC Security Management System • สายด่วน 24 ชม. 081-828-0799 • www.raumpol.com
        </footer>
      </div>
    </div>
  );
}
