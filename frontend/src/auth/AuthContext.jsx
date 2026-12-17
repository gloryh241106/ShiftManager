import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { api, ApiError } from '../lib/api';

const AuthContext = createContext(null);

/** Holds the signed-in account (from GET /api/me) for the whole app (UC-01). */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async () => {
    try {
      setUser(await api('/me'));
    } catch (err) {
      setUser(null);
      // UC-01 E3: a valid login for a disabled account or one without a role gets no session.
      if (err instanceof ApiError && err.status === 403) await supabase?.auth.signOut();
      throw err;
    }
  }, []);

  useEffect(() => {
    // UC-01 A1: reuse a valid session that already exists.
    async function restore() {
      const { data } = supabase ? await supabase.auth.getSession() : { data: {} };
      if (data?.session) await loadProfile().catch(() => {});
      setLoading(false);
    }
    restore();
  }, [loadProfile]);

  const login = useCallback(
    async (email, password) => {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await loadProfile();
    },
    [loadProfile],
  );

  // UC-01 A3: logout ends the session and clears local credentials (FR-03).
  const logout = useCallback(async () => {
    await supabase?.auth.signOut();
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, loading, login, logout }), [user, loading, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
