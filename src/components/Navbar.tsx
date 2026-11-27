import React, { useEffect, useState } from 'react';
import { CalendarCheck2, Search, ListChecks, LogIn, UserCircle, ChevronDown, Settings, LogOut } from 'lucide-react';
import type { SystemCapabilities } from '../../shared/types';

export type AppView = 'home' | 'assistant' | 'manage' | 'patient' | 'admin' | 'superadmin' | 'signin' | 'getstarted' | 'settings';
interface NavbarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  capabilities: SystemCapabilities | null;
}

const getAccount = (view: AppView) => {
  if (view === 'patient' && localStorage.getItem('smartbook_patient_token')) return { role: 'Patient', name: 'My account' };
  if (view === 'admin' && localStorage.getItem('smartbook_admin_token')) return { role: 'Clinic Admin', name: localStorage.getItem('smartbook_admin_email') || 'Clinic Admin' };
  if (view === 'superadmin' && localStorage.getItem('smartbook_superadmin_token')) return { role: 'Platform Admin', name: 'Super Admin' };
  if (view === 'settings') {
    if (localStorage.getItem('smartbook_patient_token')) return { role: 'Patient', name: 'My account' };
    if (localStorage.getItem('smartbook_admin_token')) return { role: 'Clinic Admin', name: localStorage.getItem('smartbook_admin_email') || 'Clinic Admin' };
    if (localStorage.getItem('smartbook_superadmin_token')) return { role: 'Platform Admin', name: 'Super Admin' };
  }
  return null;
};

export const Navbar: React.FC<NavbarProps> = ({ activeView, onNavigate }) => {
  const [account, setAccount] = useState(() => getAccount(activeView));
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const refresh = () => setAccount(getAccount(activeView));
    refresh();
    window.addEventListener('smartbook-auth-changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('smartbook-auth-changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [activeView]);

  const handleSignOut = () => {
    localStorage.removeItem('smartbook_patient_token');
    localStorage.removeItem('smartbook_admin_token');
    localStorage.removeItem('smartbook_admin_email');
    localStorage.removeItem('smartbook_superadmin_token');
    setAccount(null);
    setMenuOpen(false);
    window.dispatchEvent(new Event('smartbook-auth-changed'));
    onNavigate('home');
  };

  const isPublicHome = activeView === 'home';
  return (
    <header className="sb-header">
      <div className="sb-header-inner">
        <button className="sb-brand" onClick={() => onNavigate('home')} aria-label="SmartBook AI home">
          <span className="sb-brand-mark"><CalendarCheck2 /></span>
          <span className="sb-brand-copy"><strong>smartbook<span>ai</span></strong><small>Care, without the wait.</small></span>
        </button>
        <nav className="sb-nav" aria-label="Main navigation">
          <button onClick={() => onNavigate('home')} className={`sb-nav-link ${isPublicHome ? 'is-active' : ''}`}><CalendarCheck2 /><span>Home</span></button>
          <button onClick={() => { onNavigate('home'); window.setTimeout(() => document.getElementById('find-doctors')?.scrollIntoView({ behavior: 'smooth' }), 80); }} className="sb-nav-link"><Search /><span>Find doctors</span></button>
          <button onClick={() => { onNavigate('home'); window.setTimeout(() => document.getElementById('how-it-works')?.scrollIntoView({ behavior: 'smooth' }), 80); }} className="sb-nav-link"><ListChecks /><span>How it works</span></button>
        </nav>
        <div className="sb-header-actions">
          {account ? (
            <div className="relative">
              <button className="sb-header-action" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)}>
                <UserCircle /><span>{account.name}</span><ChevronDown />
              </button>
              {menuOpen && <div className="absolute right-0 top-full z-50 mt-2 w-56 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                <div className="border-b border-slate-100 px-3 py-2"><p className="text-sm font-semibold text-slate-900">{account.name}</p><p className="text-xs text-slate-500">{account.role}</p></div>
                <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50" onClick={() => { setMenuOpen(false); onNavigate('settings'); }}><Settings className="h-4 w-4"/> Settings & preferences</button>
                <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-rose-600 hover:bg-rose-50" onClick={handleSignOut}><LogOut className="h-4 w-4"/> Sign out</button>
              </div>}
            </div>
          ) : (
            <button className="sb-header-action" onClick={() => onNavigate('signin')}><LogIn /><span>Sign in</span></button>
          )}
        </div>
      </div>
    </header>
  );
};
