'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  hasPermission,
  permissionsFor,
  scopeFor,
  type AuthSession,
  type LoginBody,
  type Permission,
  type PublicUser,
  type RecordScope,
} from '@re-crm/shared';
import { ApiClient } from '../lib/api/client';
import { createApi, type Api } from '../lib/api/endpoints';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthContextValue {
  status: AuthStatus;
  user: PublicUser | null;
  permissions: readonly Permission[];
  scope: RecordScope | null;
  /** True when a signed-in session was lost without the user asking (refresh failed). */
  sessionEnded: boolean;
  api: Api;
  login: (body: LoginBody) => Promise<void>;
  logout: () => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Refresh this long before the access token expires, so requests rarely hit a 401 first. */
const REFRESH_MARGIN_SECONDS = 60;

export function AuthProvider({ children, client }: { children: ReactNode; client?: ApiClient }) {
  const [apiClient] = useState(() => client ?? new ApiClient());
  const [api] = useState(() => createApi(apiClient));
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const wasAuthenticated = useRef(false);
  const explicitLogout = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Single place where the client's session feeds React state.
  useEffect(() => {
    const unsubscribe = apiClient.subscribe((session: AuthSession | null) => {
      clearTimeout(timer.current);
      if (session) {
        wasAuthenticated.current = true;
        setUser(session.user);
        setStatus('authenticated');
        setSessionEnded(false);
        const delayMs = Math.max(5, session.expiresIn - REFRESH_MARGIN_SECONDS) * 1000;
        timer.current = setTimeout(() => {
          apiClient.refresh().catch(() => undefined); // failure is handled by the 401 path / logout
        }, delayMs);
      } else {
        if (wasAuthenticated.current && !explicitLogout.current) setSessionEnded(true);
        wasAuthenticated.current = false;
        explicitLogout.current = false;
        setUser(null);
        setStatus('unauthenticated');
      }
    });
    return () => {
      unsubscribe();
      clearTimeout(timer.current);
    };
  }, [apiClient]);

  // Silent refresh on first load: the httpOnly refresh cookie turns into an in-memory access token.
  useEffect(() => {
    let cancelled = false;
    apiClient.refresh().catch(() => {
      // Dead session -> the client already published null. Network failure -> stay signed out.
      if (!cancelled) setStatus((s) => (s === 'loading' ? 'unauthenticated' : s));
    });
    return () => {
      cancelled = true;
    };
  }, [apiClient]);

  const login = useCallback((body: LoginBody) => api.login(body).then(() => undefined), [api]);

  const logout = useCallback(async () => {
    explicitLogout.current = true;
    try {
      await api.logout();
    } catch {
      // The local session is cleared either way (api.logout uses finally).
    }
  }, [api]);

  const roles = user?.roles;
  const permissions = useMemo(() => (roles ? permissionsFor(roles) : []), [roles]);
  const scope = useMemo(() => (roles ? scopeFor(roles) : null), [roles]);
  const can = useCallback(
    (permission: Permission) => (roles ? hasPermission(roles, permission) : false),
    [roles],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, permissions, scope, sessionEnded, api, login, logout, can }),
    [status, user, permissions, scope, sessionEnded, api, login, logout, can],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
