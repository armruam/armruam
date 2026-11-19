import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth, type Me } from '../lib/auth';
import { Button, Card, Field, inputCls, PageHeader, useToast } from '../components/ui';

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-rsc-950 via-rsc-900 to-rsc-700 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center text-white">
          <img src="/icon.svg" alt="RSC" className="mb-3 h-16 w-16" />
          <h1 className="text-xl font-bold">RSC Security Management System</h1>
          <p className="mt-1 text-sm text-rsc-100">บริษัท รักษาความปลอดภัย รวมพล เซฟตี้ คอนโทรล จำกัด</p>
        </div>
        <div className="rounded-2xl bg-white p-6 shadow-xl">{children}</div>
        <p className="mt-6 text-center text-xs text-rsc-100">สายด่วน 24 ชั่วโมง 081-828-0799, 092-789-4528</p>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErr('กรุณากรอกอีเมลและรหัสผ่าน');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const me = await login(email.trim(), password);
      const from = (loc.state as { from?: string })?.from;
      nav(me.user.must_change_password ? '/account?force=1' : from ?? homeFor(me), { replace: true });
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h2 className="text-lg font-semibold text-slate-800">เข้าสู่ระบบ</h2>
        {err && (
          <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="login-error">
            {err}
          </div>
        )}
        <Field label="อีเมล" required>
          <input className={inputCls()} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} name="email" />
        </Field>
        <Field label="รหัสผ่าน" required>
          <input className={inputCls()} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} name="password" />
        </Field>
        <Button type="submit" className="w-full" size="lg" loading={busy} data-testid="login-btn">
          เข้าสู่ระบบ
        </Button>
        <p className="text-center text-sm">
          <Link className="text-rsc-700 hover:underline" to="/forgot-password">
            ลืมรหัสผ่าน?
          </Link>
        </p>
      </form>
    </Shell>
  );
}

export function homeFor(me: Me) {
  if (me.permissions.includes('dashboard:view')) return '/';
  if (me.permissions.includes('attendance:checkin')) return '/me';
  if (me.permissions.includes('ai:read')) return '/ai';
  if (me.permissions.includes('incidents:read')) return '/incidents';
  if (me.permissions.includes('crm:read')) return '/crm';
  if (me.permissions.includes('employees:read')) return '/employees';
  return '/notifications';
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Shell>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await api<{ message: string }>('/auth/password-reset/request', { body: { email } });
            setMsg(r.message);
          } catch (e2) {
            setMsg(e2 instanceof Error ? e2.message : 'เกิดข้อผิดพลาด');
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 className="text-lg font-semibold">ลืมรหัสผ่าน</h2>
        {msg && <div className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">{msg}</div>}
        <Field label="อีเมลที่ใช้เข้าสู่ระบบ" required>
          <input className={inputCls()} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          ส่งลิงก์รีเซ็ตรหัสผ่าน
        </Button>
        <p className="text-center text-sm">
          <Link className="text-rsc-700 hover:underline" to="/login">
            กลับไปหน้าเข้าสู่ระบบ
          </Link>
        </p>
      </form>
    </Shell>
  );
}

export function ResetPasswordPage() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Shell>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pw !== pw2) return setErr('รหัสผ่านไม่ตรงกัน');
          setBusy(true);
          try {
            await api('/auth/password-reset/confirm', { body: { token: sp.get('token') ?? '', newPassword: pw } });
            nav('/login', { replace: true });
          } catch (e2) {
            setErr(e2 instanceof Error ? e2.message : 'เกิดข้อผิดพลาด');
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 className="text-lg font-semibold">ตั้งรหัสผ่านใหม่</h2>
        {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        <Field label="รหัสผ่านใหม่" required hint="อย่างน้อย 10 ตัวอักษร มีทั้งตัวอักษรและตัวเลข">
          <input className={inputCls()} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </Field>
        <Field label="ยืนยันรหัสผ่านใหม่" required>
          <input className={inputCls()} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          บันทึกรหัสผ่าน
        </Button>
      </form>
    </Shell>
  );
}

export function AccountPage() {
  const { me, setMe } = useAuth();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title="บัญชีของฉัน" subtitle={`${me?.user.full_name} • ${me?.user.email}`} />
      {sp.get('force') && <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">กรุณาเปลี่ยนรหัสผ่านก่อนเริ่มใช้งานระบบ</div>}
      <Card title="เปลี่ยนรหัสผ่าน">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (pw !== pw2) return setErr('รหัสผ่านใหม่ไม่ตรงกัน');
            setBusy(true);
            setErr('');
            try {
              const r = await api<{ data: Me }>('/auth/change-password', { body: { currentPassword: cur, newPassword: pw } });
              setMe(r.data);
              toast('เปลี่ยนรหัสผ่านแล้ว (ออกจากระบบอุปกรณ์อื่นทั้งหมด)');
              setCur('');
              setPw('');
              setPw2('');
              if (sp.get('force')) nav(homeFor(r.data), { replace: true });
            } catch (e2) {
              setErr(e2 instanceof Error ? e2.message : 'เกิดข้อผิดพลาด');
            } finally {
              setBusy(false);
            }
          }}
        >
          {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
          <Field label="รหัสผ่านปัจจุบัน" required>
            <input className={inputCls()} type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="รหัสผ่านใหม่" required hint="อย่างน้อย 10 ตัวอักษร มีทั้งตัวอักษรและตัวเลข">
            <input className={inputCls()} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="ยืนยันรหัสผ่านใหม่" required>
            <input className={inputCls()} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button type="submit" loading={busy}>
            เปลี่ยนรหัสผ่าน
          </Button>
        </form>
      </Card>
    </div>
  );
}
