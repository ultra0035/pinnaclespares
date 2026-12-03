import React, { useState } from 'react';
import { Lock, Mail, ArrowRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface StaffOption {
  name: string;
  email: string;
  role: 'cashier' | 'manager' | 'owner';
}

const DEMO_ACCOUNTS: StaffOption[] = [
  { name: 'Sacha', email: 'sacha@pinnaclespares.co.za', role: 'cashier' },
  { name: 'Lauren', email: 'lauren@pinnaclespares.co.za', role: 'cashier' },
  { name: 'Shop Manager', email: 'manager@pinnaclespares.co.za', role: 'manager' },
  { name: 'Owner', email: 'owner@pinnaclespares.co.za', role: 'owner' },
];

export function LoginView() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const staffList = DEMO_ACCOUNTS;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(email.trim(), password);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F6F3] flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-12 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        {/* Left brand panel */}
        <div className="md:col-span-5 bg-[#10241E] text-white p-8 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-teal-300/90">
              Strijdom Park · Till 1
            </p>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-white">
              Pinnacle Spares
            </h1>
            <p className="mt-2 text-sm text-white/75 leading-relaxed">
              Motorcycle parts Point of Sale, quoting, stock movements, and account ledger management.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-white/15">
            <p className="text-xs font-medium text-white/70 mb-3">
              Staff accounts (click to fill email)
            </p>
            <div className="space-y-1.5">
              {staffList.map((s) => (
                <button
                  key={s.email}
                  type="button"
                  onClick={() => {
                    setEmail(s.email);
                    setError('');
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-lg bg-white/5 hover:bg-white/10 transition-colors flex items-center justify-between gap-2 min-h-[44px]"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{s.name}</div>
                    <div className="text-xs text-white/60 truncate font-mono">{s.email}</div>
                  </div>
                  <span className="text-xs text-teal-300 capitalize shrink-0">{s.role}</span>
                </button>
              ))}
            </div>
            <p className="mt-4 text-xs text-white/60 leading-relaxed">
              Default seed password: <span className="font-mono text-white/90">pinnacle123</span>
              <br />
              Manager approval PIN: <span className="font-mono text-white/90">1234</span>
            </p>
          </div>
        </div>

        {/* Right sign-in form */}
        <div className="md:col-span-7 p-8 md:p-10 flex flex-col justify-center">
          <h2 className="text-xl font-semibold text-gray-900">Sign in to till</h2>
          <p className="mt-1 text-sm text-gray-500">
            Enter your staff email and password to start your shift.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-5 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-gray-700 mb-1.5">
                Email address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-email"
                  type="email"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="sacha@pinnaclespares.co.za"
                  className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-gray-300 bg-white text-sm text-gray-900 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-gray-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-gray-300 bg-white text-sm text-gray-900 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[46px] px-5 py-2.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] disabled:opacity-60 text-white font-medium text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{loading ? 'Signing in...' : 'Sign in'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <p className="mt-8 text-xs text-gray-400">
            304 Tungsten Road, Strijdom Park · South African Rand (R) · Non-VAT
          </p>
        </div>
      </div>
    </div>
  );
}
