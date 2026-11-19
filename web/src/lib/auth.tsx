import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, onUnauthorized, setCsrf } from './api';

export interface Me {
  user: { id: string; email: string; full_name: string; employee_id: string | null; client_id: string | null; must_change_password: boolean; employee_code?: string; employee_name?: string };
  roles: string[];
  permissions: string[];
  scope: { mode: string; siteIds: string[]; employeeId: string | null; clientId: string | null };
  csrfToken: string;
}

interface AuthState {
  me: Me | null;
  loading: boolean;
  can: (...perms: string[]) => boolean;
  login: (email: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
  refresh: (attempt?: number) => Promise<void>;
  setMe: (m: Me) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const setMe = useCallback((m: Me) => {
    setCsrf(m.csrfToken);
    setMeState(m);
  }, []);

  const refresh = useCallback(
    async (attempt = 0): Promise<void> => {
      try {
        const r = await api<{ data: Me }>('/auth/me');
        setMe(r.data);
        setLoading(false);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'PASSWORD_CHANGE_REQUIRED') return setLoading(false);
        // Only a real 401 ends the session. Transient errors (429/5xx/network) must not log the user out.
        if (e instanceof ApiError && e.status === 401) {
          setMeState(null);
          setLoading(false);
          return;
        }
        if (attempt < 4) {
          await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
          return refresh(attempt + 1);
        }
        setLoading(false);
      }
    },
    [setMe],
  );

  useEffect(() => {
    void refresh();
    return onUnauthorized(() => setMeState(null));
  }, [refresh]);

  const value = useMemo<AuthState>(
    () => ({
      me,
      loading,
      can: (...perms) => !!me && perms.some((p) => me.permissions.includes(p)),
      login: async (email, password) => {
        const r = await api<{ data: Me }>('/auth/login', { body: { email, password } });
        setMe(r.data);
        return r.data;
      },
      logout: async () => {
        try {
          await api('/auth/logout', { method: 'POST' });
        } finally {
          setMeState(null);
        }
      },
      refresh,
      setMe,
    }),
    [me, loading, refresh, setMe],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside provider');
  return c;
}
