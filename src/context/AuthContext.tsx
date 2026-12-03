import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { StaffUser, UserRole } from '../types';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from '../lib/api';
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

  const logout = useCallback(() => {
    resetRealtimeClient();
    setAuthToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
  }, [logout]);

  const login = useCallback(async (email: string, password: string) => {
    resetRealtimeClient();
    const res = await apiRequest<{ token: string; user: StaffUser }>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setAuthToken(res.token);
    setUser(res.user);
  }, []);

  const role = user?.role;
  const isManagerOrOwner = role === 'manager' || role === 'owner';
  const isOwner = role === 'owner';
  const canSeeCosts = isManagerOrOwner;

  const hasRole = useCallback(
    (...roles: UserRole[]) => (user ? roles.includes(user.role) : false),
    [user]
  );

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
