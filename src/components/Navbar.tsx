import React from 'react';
import {
  CalendarCheck2,
  MessageSquare,
  ShieldCheck,
  ClipboardList,
  Sparkles,
  Database,
  UserCheck,
  ShieldAlert,
} from 'lucide-react';
import type { SystemCapabilities } from '../../shared/types';

export type AppView = 'home' | 'assistant' | 'manage' | 'patient' | 'admin' | 'superadmin';

interface NavbarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  capabilities: SystemCapabilities | null;
}

export const Navbar: React.FC<NavbarProps> = ({ activeView, onNavigate, capabilities }) => {
  const navItems: Array<{ id: AppView; label: string; icon: React.ReactNode }> = [
    { id: 'home', label: 'Home', icon: <CalendarCheck2 className="h-4 w-4" /> },
    { id: 'assistant', label: 'AI Receptionist', icon: <MessageSquare className="h-4 w-4" /> },
    { id: 'manage', label: 'My Bookings', icon: <ClipboardList className="h-4 w-4" /> },
    { id: 'patient', label: 'Patient Portal', icon: <UserCheck className="h-4 w-4" /> },
    { id: 'admin', label: 'Clinic Admin', icon: <ShieldCheck className="h-4 w-4" /> },
    { id: 'superadmin', label: 'Super Admin', icon: <ShieldAlert className="h-4 w-4" /> },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6 lg:px-8">
        <button
          onClick={() => onNavigate('home')}
          className="flex items-center gap-2.5 text-left transition hover:opacity-90"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0f213d] text-white shadow-sm">
            <CalendarCheck2 className="h-5 w-5 text-teal-400" />
          </div>
          <div>
            <span className="font-display text-lg font-bold tracking-tight text-[#0f213d]">
              SmartBook <span className="text-teal-600">AI</span>
            </span>
            <p className="hidden text-[11px] font-medium text-slate-500 sm:block">
              Virtual Appointment Receptionist
            </p>
          </div>
        </button>

        <nav className="flex items-center gap-1 rounded-xl bg-slate-100/80 p-1">
          {navItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onNavigate(item.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? 'bg-[#0f213d] text-white shadow-sm'
                    : 'text-slate-600 hover:bg-white hover:text-[#0f213d]'
                }`}
              >
                {item.icon}
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden items-center gap-2 lg:flex">
          {capabilities && (
            <>
              <span
                title={`AI Provider: ${capabilities.aiProvider}`}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                  capabilities.aiMode === 'live'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                <Sparkles className="h-3 w-3" />
                {capabilities.aiMode === 'live' ? `Live AI (${capabilities.aiProvider})` : 'Demo AI Mode'}
              </span>
              <span
                title={`Database: ${capabilities.storageMode}`}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                  capabilities.storageMode === 'supabase'
                    ? 'border-teal-200 bg-teal-50 text-teal-700'
                    : 'border-slate-200 bg-slate-100 text-slate-700'
                }`}
              >
                <Database className="h-3 w-3" />
                {capabilities.storageMode === 'supabase' ? 'Supabase DB' : 'Local Demo DB'}
              </span>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
