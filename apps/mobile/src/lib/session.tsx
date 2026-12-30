import { createContext, use, useCallback, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { api, ApiError, type User } from './api';
import { getItem, setItem } from './storage';

const TOKEN_KEY = 'mobilebank.token';

interface SessionValue {
  token: string | null;
  user: User | null;
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName?: string) => Promise<void>;
  signOut: () => void;
  /** Called after settings changes that return a new token or user. */
  updateSession: (next: { token?: string; user?: User }) => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession() {
  const value = use(SessionContext);
  if (!value) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}

export function SessionProvider({ children }: PropsWithChildren) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setLoading] = useState(true);

  const persist = useCallback((t: string | null) => {
    setToken(t);
    void setItem(TOKEN_KEY, t);
  }, []);

  // Restore a saved session, dropping it if the API says it's no longer valid (expired, password changed).
  useEffect(() => {
    (async () => {
      const saved = await getItem(TOKEN_KEY);
      if (saved) {
        try {
          const { user: u } = await api.me(saved);
          setToken(saved);
          setUser(u);
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) await setItem(TOKEN_KEY, null);
          else setToken(saved);
        }
      }
      setLoading(false);
    })();
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      token,
      user,
      isLoading,
      signIn: async (email, password) => {
        const s = await api.login(email, password);
        setUser(s.user);
        persist(s.token);
      },
      register: async (email, password, displayName) => {
        const s = await api.register(email, password, displayName);
        setUser(s.user);
        persist(s.token);
      },
      signOut: () => {
        setUser(null);
        persist(null);
      },
      updateSession: (next) => {
        if (next.user) setUser(next.user);
        if (next.token) persist(next.token);
      },
    }),
    [token, user, isLoading, persist],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}
