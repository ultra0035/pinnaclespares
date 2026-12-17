import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { StaffUser, UserRole } from '../types';
import { apiRequest, getAuthToken, setAuthToken, setUnauthorizedHandler } from '../lib/api';
import { resetRealtimeClient } from '../lib/realtime';

interface AuthContextValue {
  user: StaffUser | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  canSeeCosts: boolean;
  isManagerOrOwner: boolean;
  isOwner: boolean;
  hasRole: (...roles: UserRole[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<StaffUser | null>(null);
  const [restoring, setRestoring] = useState<boolean>(() => Boolean(getAuthToken()));

  const logout = useCallback(() => {
    resetRealtimeClient();
    setAuthToken(null);
    setUser(null);
    setRestoring(false);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
  }, [logout]);

  useEffect(() => {
    const token = getAuthToken();
    if (!token) {
      setRestoring(false);
      return;
    }
    let cancelled = false;
    apiRequest<{ user: StaffUser }>('/auth/me')
      .then((res) => {
        if (!cancelled) {
          setUser(res.user);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuthToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRestoring(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    resetRealtimeClient();
    const res = await apiRequest<{ token: string; user: StaffUser }>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setAuthToken(res.token);
    setUser(res.user);
    setRestoring(false);
  }, []);

  const role = user?.role;
  const isManagerOrOwner = role === 'manager' || role === 'owner';
  const isOwner = role === 'owner';
  const canSeeCosts = isManagerOrOwner;

  const hasRole = useCallback(
    (...roles: UserRole[]) => (user ? roles.includes(user.role) : false),
    [user]
  );

  if (restoring) {
    return null;
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        login,
        logout,
        canSeeCosts,
        isManagerOrOwner,
        isOwner,
        hasRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
