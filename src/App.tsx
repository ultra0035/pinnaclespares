import React, { useState, useEffect, useCallback } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  FileText,
  Package,
  Users,
  Truck,
  ClipboardList,
  Calculator,
  BarChart3,
  ShieldCheck,
  ShieldAlert,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useRealtimeStatus } from './hooks/useNeonRealtime';
import { LoginView } from './components/LoginView';
import { DashboardView } from './components/DashboardView';
import { PosView } from './components/PosView';
import { QuotesView } from './components/QuotesView';
import { StockView } from './components/StockView';
import { CustomersView } from './components/CustomersView';
import { SuppliersView } from './components/SuppliersView';
import { PurchasingView } from './components/PurchasingView';
import { CashUpView } from './components/CashUpView';
import { ReportsView } from './components/ReportsView';
import { UsersView } from './components/UsersView';
import type { NavSection, StockItem, UserRole } from './types';

interface NavItem {
  id: NavSection;
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, roles: ['cashier', 'manager', 'owner'] },
  { id: 'pos', label: 'New sale', path: '/pos', icon: ShoppingCart, roles: ['cashier', 'manager', 'owner'] },
  { id: 'quotes', label: 'Quotes', path: '/quotes', icon: FileText, roles: ['cashier', 'manager', 'owner'] },
  { id: 'stock', label: 'Stock', path: '/stock', icon: Package, roles: ['cashier', 'manager', 'owner'] },
  { id: 'customers', label: 'Customers', path: '/customers', icon: Users, roles: ['cashier', 'manager', 'owner'] },
  { id: 'suppliers', label: 'Suppliers', path: '/suppliers', icon: Truck, roles: ['cashier', 'manager', 'owner'] },
  { id: 'purchasing', label: 'Purchasing', path: '/purchasing', icon: ClipboardList, roles: ['manager', 'owner'] },
  { id: 'cashup', label: 'Cash-up', path: '/cashup', icon: Calculator, roles: ['manager', 'owner'] },
  { id: 'reports', label: 'Reports', path: '/reports', icon: BarChart3, roles: ['manager', 'owner'] },
  { id: 'users', label: 'Users', path: '/users', icon: ShieldCheck, roles: ['owner'] },
];

interface ResolvedRoute {
  section: NavSection;
  requiredRoles: UserRole[];
  label: string;
}

function resolveRouteFromPathname(rawPath: string): ResolvedRoute {
  const path = (rawPath || '/').toLowerCase().replace(/\/+$/, '') || '/';
  if (path === '/' || path === '/dashboard') {
    return { section: 'dashboard', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Dashboard' };
  }
  if (path === '/pos' || path === '/new-sale') {
    return { section: 'pos', requiredRoles: ['cashier', 'manager', 'owner'], label: 'New sale' };
  }
  if (path === '/quotes' || path === '/sales') {
    return { section: 'quotes', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Quotes & Sales' };
  }
  if (path === '/stock' || path === '/items') {
    return { section: 'stock', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Stock' };
  }
  if (path === '/customers') {
    return { section: 'customers', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Customers' };
  }
  if (path === '/suppliers') {
    return { section: 'suppliers', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Suppliers' };
  }
  if (path === '/avg-cost-test' || path === '/purchasing/avg-cost-test') {
    return { section: 'purchasing', requiredRoles: ['owner'], label: 'Avg Cost Test' };
  }
  if (path === '/purchasing' || path === '/purchase-orders' || path === '/grvs') {
    return { section: 'purchasing', requiredRoles: ['manager', 'owner'], label: 'Purchasing' };
  }
  if (path === '/cashup' || path === '/cash-up') {
    return { section: 'cashup', requiredRoles: ['manager', 'owner'], label: 'Cash-up' };
  }
  if (path === '/reports/margin' || path === '/reports/margin-by-item') {
    return { section: 'reports', requiredRoles: ['owner'], label: 'Margin Report' };
  }
  if (path === '/reports' || path.startsWith('/reports/')) {
    return { section: 'reports', requiredRoles: ['manager', 'owner'], label: 'Reports' };
  }
  if (path === '/users' || path.startsWith('/users/')) {
    return { section: 'users', requiredRoles: ['owner'], label: 'User Management' };
  }
  return { section: 'dashboard', requiredRoles: ['cashier', 'manager', 'owner'], label: 'Dashboard' };
}

function WorkspaceShell() {
  const { user, logout, hasRole } = useAuth();
  const realtimeStatus = useRealtimeStatus();
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/dashboard'
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Cross-screen deep-link handoff state
  const [posQuoteId, setPosQuoteId] = useState<number | null>(null);
  const [stockItemId, setStockItemId] = useState<number | null>(null);
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [poPrefillItem, setPoPrefillItem] = useState<StockItem | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback(
    (section: NavSection) => {
      const target = NAV_ITEMS.find((i) => i.id === section);
      if (!target || !hasRole(...target.roles)) {
        if (window.location.pathname !== '/dashboard') {
          window.history.pushState({}, '', '/dashboard');
        }
        setPathname('/dashboard');
        setSidebarOpen(false);
        return;
      }
      if (window.location.pathname !== target.path) {
        window.history.pushState({}, '', target.path);
      }
      setPathname(target.path);
      setSidebarOpen(false);
    },
    [hasRole]
  );

  if (!user) {
    return <LoginView />;
  }

  const allowedNav = NAV_ITEMS.filter((item) => hasRole(...item.roles));
  const resolved = resolveRouteFromPathname(pathname);
  const isRouteAllowed = hasRole(...resolved.requiredRoles);
  const currentSection: NavSection | null = isRouteAllowed ? resolved.section : null;

  return (
    <div className="min-h-screen bg-[#F4F6F3] flex">
      {/* Mobile / Tablet Drawer Backdrop */}
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/40 lg:hidden no-print"
        />
      )}

      {/* Left Dark Green Sidebar (#10241E) */}
      <aside
        className={`no-print fixed lg:sticky top-0 left-0 z-40 h-screen w-60 bg-[#10241E] text-white flex flex-col shrink-0 transition-transform duration-150 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="px-5 py-5 border-b border-white/10 flex items-center justify-between">
          <div>
            <div className="text-base font-bold tracking-tight text-white">Pinnacle Spares</div>
            <div className="text-[11px] text-white/60 mt-0.5 flex items-center gap-2">
              <span>Strijdom Park · Till 1</span>
              {realtimeStatus !== 'disabled' && (
                <span
                  title={`Neon Realtime: ${realtimeStatus}`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                    realtimeStatus === 'live'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : realtimeStatus === 'connecting' || realtimeStatus === 'stale'
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'bg-red-500/20 text-red-200'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      realtimeStatus === 'live'
                        ? 'bg-emerald-400'
                        : realtimeStatus === 'connecting' || realtimeStatus === 'stale'
                          ? 'bg-amber-400'
                          : 'bg-red-400'
                    }`}
                  />
                  {realtimeStatus === 'live'
                    ? 'Live'
                    : realtimeStatus === 'connecting'
                      ? 'Syncing'
                      : realtimeStatus === 'stale'
                        ? 'Stale'
                        : 'Offline'}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1.5 text-white/70 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {allowedNav.map((item) => {
            const Icon = item.icon;
            const active = currentSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#0F766E] text-white'
                    : 'text-white/80 hover:bg-[#1A362E] hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10">
          <div className="mb-3">
            <div className="text-sm font-medium text-white truncate">{user.name}</div>
            <div className="text-xs text-white/60 capitalize">{user.role}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              window.history.replaceState({}, '', '/dashboard');
              setPathname('/dashboard');
              logout();
            }}
            className="w-full min-h-[44px] px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Tablet / Mobile Top Bar */}
        <header className="no-print lg:hidden sticky top-0 z-20 bg-[#10241E] text-white px-4 h-14 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
            className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center text-white cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-bold text-sm">Pinnacle Spares</span>
          <span className="text-xs text-white/75">{user.name}</span>
        </header>

        <main className="flex-1 p-5 md:p-7 max-w-[1440px] w-full mx-auto">
          {!isRouteAllowed && (
            <div className="max-w-lg mx-auto mt-16 bg-white rounded-xl border border-red-200 p-7 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-red-50 text-red-700 mx-auto flex items-center justify-center">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-gray-900">Access restricted</h1>
                <p className="text-sm text-gray-600 mt-1.5">
                  Your <span className="font-semibold capitalize">{user.role}</span> account does not have
                  permission to view <span className="font-medium text-gray-900">{resolved.label}</span>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('dashboard')}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer"
              >
                Return to Dashboard
              </button>
            </div>
          )}

          {currentSection === 'dashboard' && (
            <DashboardView
              onNavigate={navigate}
              onOpenQuote={(id) => {
                setPosQuoteId(id);
                navigate('pos');
              }}
              onOpenCustomer={(id) => {
                setCustomerId(id);
                navigate('customers');
              }}
              onOpenItem={(id) => {
                setStockItemId(id);
                navigate('stock');
              }}
            />
          )}

          {currentSection === 'pos' && (
            <PosView
              initialQuoteId={posQuoteId}
              onClearInitialQuote={() => setPosQuoteId(null)}
            />
          )}

          {currentSection === 'quotes' && (
            <QuotesView
              onOpenQuoteInPos={(id) => {
                setPosQuoteId(id);
                navigate('pos');
              }}
              onNewQuote={() => {
                setPosQuoteId(null);
                navigate('pos');
              }}
            />
          )}

          {currentSection === 'stock' && (
            <StockView
              initialItemId={stockItemId}
              onClearInitialItem={() => setStockItemId(null)}
              onCreatePOForItem={
                hasRole('manager', 'owner')
                  ? (item) => {
                      setPoPrefillItem(item);
                      navigate('purchasing');
                    }
                  : undefined
              }
            />
          )}

          {currentSection === 'customers' && (
            <CustomersView
              initialCustomerId={customerId}
              onClearInitialCustomer={() => setCustomerId(null)}
            />
          )}

          {currentSection === 'suppliers' && <SuppliersView />}

          {currentSection === 'purchasing' && hasRole('manager', 'owner') && (
            <PurchasingView
              prefillItem={poPrefillItem}
              onClearPrefill={() => setPoPrefillItem(null)}
            />
          )}

          {currentSection === 'cashup' && hasRole('manager', 'owner') && <CashUpView />}

          {currentSection === 'reports' && hasRole('manager', 'owner') && <ReportsView />}

          {currentSection === 'users' && hasRole('owner') && <UsersView />}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
