import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ResourcePage, type ResourceConfig } from './components/resource';
import { Forbidden, Loading } from './components/ui';
import { useAuth } from './lib/auth';
import { AccountPage, ForgotPasswordPage, homeFor, LoginPage, ResetPasswordPage } from './pages/auth';
import { AiCommandCenterPage, AuditLogPage, ExpiringDocsPage, PermissionMatrixPage, SchedulePlannerPage, SettingsPage, UsersPage } from './pages/admin';
import { DashboardPage } from './pages/dashboard';
import { EmployeesPage } from './pages/hr';
import { IncidentsPage } from './pages/operations';
import { PayrollRunDetailPage, PayrollRunsPage } from './pages/payroll';
import { ArAgingPage, CrmPage, InvoiceDetailPage, InvoiceEditorPage, InvoicesPage, QuotationDetailPage, QuotationEditorPage, QuotationsPage } from './pages/sales';
import { MePage, NotificationsPage, PatrolScanPage, PayslipsPage } from './pages/self';
import * as C from './resources';

const resourceRoutes: [string, ResourceConfig][] = [
  ['branches', C.branchesConfig],
  ['clients', C.clientsConfig],
  ['client-contacts', C.contactsConfig],
  ['sites', C.sitesConfig],
  ['posts', C.postsConfig],
  ['post-requirements', C.requirementsConfig],
  ['shifts', C.shiftsConfig],
  ['contracts', C.contractsConfig],
  ['employee-documents', C.empDocsConfig],
  ['employee-training', C.trainingConfig],
  ['schedules', C.schedulesConfig],
  ['shift-swaps', C.swapsConfig],
  ['leave-requests', C.leaveConfig],
  ['overtime', C.overtimeConfig],
  ['attendance', C.attendanceConfig],
  ['attendance-corrections', C.correctionsConfig],
  ['attendance-periods', C.periodsConfig],
  ['advances', C.advancesConfig],
  ['daily-reports', C.dailyReportsConfig],
  ['handovers', C.handoversConfig],
  ['site-logs', C.siteLogsConfig],
  ['patrol-routes', C.patrolRoutesConfig],
  ['patrol-points', C.patrolPointsConfig],
  ['patrol-logs', C.patrolLogsConfig],
  ['inspections', C.inspectionsConfig],
  ['corrective-actions', C.correctiveConfig],
  ['equipment', C.equipmentConfig],
  ['equipment-assignments', C.assignmentsConfig],
  ['site-surveys', C.surveysConfig],
  ['payments', C.paymentsConfig],
  ['ai-events', C.aiEventsConfig],
  ['ai-devices', C.aiDevicesConfig],
  ['ai-vendors', C.aiVendorsConfig],
];

function Protected() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading text="กำลังตรวจสอบการเข้าสู่ระบบ..." />;
  if (!me) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (me.user.must_change_password && loc.pathname !== '/account') return <Navigate to="/account?force=1" replace />;
  return <Layout />;
}

function Home() {
  const { me, can } = useAuth();
  if (!can('dashboard:view')) return <Navigate to={homeFor(me!)} replace />;
  return <DashboardPage />;
}

function Guard({ perm, children }: { perm: string[]; children: React.ReactNode }) {
  const { can } = useAuth();
  return can(...perm) ? <>{children}</> : <Forbidden />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<Protected />}>
        <Route index element={<Home />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="me" element={<MePage />} />
        <Route path="me/payslips" element={<PayslipsPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="employees" element={<EmployeesPage />} />
        <Route path="hr/expiring" element={<Guard perm={['employees:read']}><ExpiringDocsPage /></Guard>} />
        <Route path="schedules/planner" element={<Guard perm={['schedules:write']}><SchedulePlannerPage /></Guard>} />
        <Route path="payroll" element={<PayrollRunsPage />} />
        <Route path="payroll/:id" element={<Guard perm={['payroll:prepare', 'payroll:approve', 'payroll:pay', 'payroll:lock']}><PayrollRunDetailPage /></Guard>} />
        <Route path="incidents" element={<IncidentsPage />} />
        <Route path="patrol/scan" element={<Guard perm={['patrol:scan']}><PatrolScanPage /></Guard>} />
        <Route path="crm" element={<Guard perm={['crm:read']}><CrmPage /></Guard>} />
        <Route path="quotations" element={<QuotationsPage />} />
        <Route path="quotations/new" element={<Guard perm={['quotations:write']}><QuotationEditorPage /></Guard>} />
        <Route path="quotations/:id" element={<Guard perm={['quotations:read']}><QuotationDetailPage /></Guard>} />
        <Route path="quotations/:id/edit" element={<Guard perm={['quotations:write']}><QuotationEditorPage /></Guard>} />
        <Route path="invoices" element={<InvoicesPage />} />
        <Route path="invoices/new" element={<Guard perm={['billing:write']}><InvoiceEditorPage /></Guard>} />
        <Route path="invoices/:id" element={<Guard perm={['billing:read']}><InvoiceDetailPage /></Guard>} />
        <Route path="invoices/:id/edit" element={<Guard perm={['billing:write']}><InvoiceEditorPage /></Guard>} />
        <Route path="ar-aging" element={<Guard perm={['billing:read']}><ArAgingPage /></Guard>} />
        <Route path="ai" element={<Guard perm={['ai:read']}><AiCommandCenterPage /></Guard>} />
        <Route path="admin/users" element={<UsersPage />} />
        <Route path="admin/permissions" element={<Guard perm={['users:manage', 'audit:read']}><PermissionMatrixPage /></Guard>} />
        <Route path="admin/audit" element={<Guard perm={['audit:read']}><AuditLogPage /></Guard>} />
        <Route path="admin/settings" element={<Guard perm={['settings:manage']}><SettingsPage /></Guard>} />
        {resourceRoutes.map(([path, cfg]) => (
          <Route key={path} path={path} element={<ResourcePage config={cfg} />} />
        ))}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

function NotFound() {
  return (
    <div className="py-16 text-center" data-testid="not-found">
      <p className="text-4xl">🧭</p>
      <p className="mt-2 font-semibold">ไม่พบหน้าที่ต้องการ</p>
    </div>
  );
}
