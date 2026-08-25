'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, auth } from '@/lib/api';
import type { User } from '@/lib/types';

/**
 * Session state for the client.
 *
 * The tokens themselves live in httpOnly cookies and are never visible here —
 * this context only mirrors *who* is signed in, resolved by calling /auth/me on
 * mount. That means there is no token in localStorage for an XSS to steal, and
 * the server remains the single source of truth about the session.
 */
interface AuthContextValue {
  user: User | null;
  /** True until the initial /auth/me call settles. */
  initialising: boolean;
  login: (input: { email: string; password: string }) => Promise<void>;
  register: (input: { email: string; password: string; displayName: string }) => Promise<void>;
  logout: () => Promise<void>;
  /** Re-reads the profile, e.g. after an upload changes the storage figure. */
  refresh: () => Promise<void>;
  setUser: (user: User) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [initialising, setInitialising] = useState(true);
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const profile = await auth.me();
        if (!cancelled) setUser(profile);
      } catch (error) {
        // A 401 here is the normal "not signed in" case, not a failure.
        if (!cancelled && !(error instanceof ApiError && error.status === 401)) {
          console.error('Failed to restore session', error);
        }
      } finally {
        if (!cancelled) setInitialising(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (input: { email: string; password: string }) => {
    setUser(await auth.login(input));
  }, []);

  const register = useCallback(
    async (input: { email: string; password: string; displayName: string }) => {
      setUser(await auth.register(input));
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await auth.logout();
    } finally {
      // Clear locally even if the request failed: the user asked to sign out,
      // and leaving a stale profile on screen would be worse than a stale cookie.
      setUser(null);
      router.replace('/login');
      router.refresh();
    }
  }, [router]);

  const refresh = useCallback(async () => {
    try {
      setUser(await auth.me());
    } catch {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, initialising, login, register, logout, refresh, setUser }),
    [user, initialising, login, register, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}
