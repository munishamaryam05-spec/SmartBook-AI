import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { Provider, Service, SystemCapabilities } from '../shared/types';
import { api } from './lib/api';
import { Navbar, type AppView } from './components/Navbar';
import { HomePage } from './components/HomePage';
import { ChatAssistant } from './components/ChatAssistant';
import { ManageBookings } from './components/ManageBookings';
import { AdminDashboard } from './components/AdminDashboard';
import { PatientPortal } from './components/PatientPortal';
import { SuperAdminDashboard } from './components/SuperAdminDashboard';
import { AccessCenter, SettingsPage } from './components/AccessCenter';

export const App: React.FC = () => {
  const [activeView, setActiveView] = useState<AppView>(() => {
    const saved = sessionStorage.getItem('smartbook_active_view');
    return saved === 'home' ||
      saved === 'assistant' ||
      saved === 'manage' ||
      saved === 'patient' ||
      saved === 'admin' ||
      saved === 'superadmin' ||
      saved === 'signin' ||
      saved === 'getstarted' ||
      saved === 'settings'
      ? saved
      : 'home';
  });

  useEffect(() => {
    sessionStorage.setItem('smartbook_active_view', activeView);
  }, [activeView]);
  const [settingsReturnView, setSettingsReturnView] = useState<AppView>('home');
  const navigate = (view: AppView) => {
    if (view === 'settings') setSettingsReturnView(activeView);
    setActiveView(view);
  };
  const [services, setServices] = useState<Service[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [pendingChatPrompt, setPendingChatPrompt] = useState<string | undefined>(undefined);

  const loadBootstrap = useCallback(async () => {
    setConnectionError(null);
    try {
      const [caps, svcData] = await Promise.all([api.getCapabilities(), api.getServices()]);
      setCapabilities(caps);
      setServices(svcData.services);
      setProviders(svcData.providers);
    } catch (err) {
      setConnectionError(
        err instanceof Error
          ? err.message
          : 'Unable to connect to the SmartBook AI backend.'
      );
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const handleStartBooking = (initialPrompt?: string) => {
    if (initialPrompt) {
      setPendingChatPrompt(initialPrompt);
    }
    setActiveView('assistant');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Navbar
        activeView={activeView}
        onNavigate={navigate}
        capabilities={capabilities}
      />

      <main className="flex-1">
        {connectionError && (
          <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{connectionError}</span>
              </div>
              <button
                onClick={loadBootstrap}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry Connection
              </button>
            </div>
          </div>
        )}
        {activeView === 'signin' && <AccessCenter mode="signin" onNavigate={setActiveView} />}
        {activeView === 'getstarted' && <AccessCenter mode="getstarted" onNavigate={setActiveView} />}
        {activeView === 'settings' && <SettingsPage onBack={() => setActiveView(settingsReturnView)} />}
        {activeView === 'home' && (
          <HomePage
            services={services}
            providers={providers}
            onStartBooking={handleStartBooking}
            onNavigate={navigate}
          />
        )}
        {activeView === 'assistant' && (
          <ChatAssistant
            services={services}
            capabilities={capabilities}
            initialPrompt={pendingChatPrompt}
            onConsumeInitialPrompt={() => setPendingChatPrompt(undefined)}
            onCapabilitiesUpdate={setCapabilities}
          />
        )}
        {activeView === 'manage' && <ManageBookings />}
        {activeView === 'patient' && (
          <PatientPortal capabilities={capabilities} services={services} providers={providers} onStartBooking={handleStartBooking} />
        )}
        {activeView === 'admin' && (
          <AdminDashboard capabilities={capabilities} onCatalogChange={loadBootstrap} />
        )}
        {activeView === 'superadmin' && <SuperAdminDashboard />}
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
        SmartBook AI • Foxwel.ai Hackathon PS1 MVP •{' '}
        {capabilities
          ? `${capabilities.aiMode === 'live' ? `Live AI (${capabilities.aiProvider})` : 'Demo AI Mode'} • ${
              capabilities.storageMode === 'supabase' ? 'Supabase PostgreSQL' : 'Local Demo Store'
            }`
          : 'Connecting to backend...'}
      </footer>
    </div>
  );
};

export default App;
