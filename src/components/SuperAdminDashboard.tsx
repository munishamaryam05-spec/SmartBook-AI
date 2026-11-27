import React, { useEffect, useState } from 'react';
import {
  Building2,
  ShieldAlert,
  Users,
  BarChart3,
  FileText,
  LogOut,
  Plus,
  Loader2,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import type {
  AuditLogEntry,
  BillingStatus,
  ClinicMembership,
  ClinicStatus,
  SubscriptionPlan,
  SuperAdminOverview,
} from '../../shared/types';
import { api } from '../lib/api';

export const SuperAdminDashboard: React.FC = () => {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem('smartbook_superadmin_token')
  );
  const [emailInput, setEmailInput] = useState('superadmin@smartbook.ai');
  const [passwordInput, setPasswordInput] = useState('smartbook-superadmin');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [overview, setOverview] = useState<SuperAdminOverview | null>(null);
  const [memberships, setMemberships] = useState<ClinicMembership[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [tab, setTab] = useState<'overview' | 'admins' | 'audit'>('overview');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Register new clinic form
  const [newClinicName, setNewClinicName] = useState('');
  const [newClinicCity, setNewClinicCity] = useState('Bengaluru');
  const [newClinicEmail, setNewClinicEmail] = useState('');
  const [newClinicPhone, setNewClinicPhone] = useState('');
  const [newClinicPlan, setNewClinicPlan] = useState<SubscriptionPlan>('starter');

  // Add clinic admin membership form
  const [memClinicId, setMemClinicId] = useState('');
  const [memName, setMemName] = useState('');
  const [memEmail, setMemEmail] = useState('');
  const [memRole, setMemRole] = useState<'clinic_admin' | 'receptionist'>('clinic_admin');

  const handleLogout = () => {
    localStorage.removeItem('smartbook_superadmin_token');
    setToken(null);
    setOverview(null);
  };

  const loadData = async (authToken: string) => {
    setLoading(true);
    try {
      const [ov, clinicsData, logsData] = await Promise.all([
        api.getSuperAdminOverview(authToken),
        api.getSuperAdminClinics(authToken),
        api.getSuperAdminAuditLogs(authToken, 80),
      ]);
      setOverview(ov);
      setMemberships(clinicsData.memberships);
      setAuditLogs(logsData.logs);
      if (!memClinicId && ov.clinicStats[0]) {
        setMemClinicId(ov.clinicStats[0].clinic.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load Super Admin platform';
      if (msg.toLowerCase().includes('token') || msg.toLowerCase().includes('unauthorized') || msg.toLowerCase().includes('forbidden')) {
        handleLogout();
      }
      setBanner({ type: 'err', text: msg });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      loadData(token);
    }
  }, [token]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await api.superAdminLogin(emailInput.trim(), passwordInput);
      localStorage.setItem('smartbook_superadmin_token', res.token);
      setToken(res.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Super Admin sign in failed');
    } finally {
      setAuthLoading(false);
    }
  };

  if (!token) {
    return (
      <div className="mx-auto max-w-md px-4 py-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0f213d] text-amber-300">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#0f213d]">
                Platform Super Admin
              </h1>
              <p className="text-xs text-slate-500">
                Manage onboarded clinics, subscriptions, billing status, and platform RBAC.
              </p>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <strong>Demo Super Admin:</strong> <code>superadmin@smartbook.ai</code> /{' '}
            <code>smartbook-superadmin</code>
          </div>

          {authError && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">Super Admin Email</label>
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Password</label>
              <input
                type="password"
                required
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={authLoading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#0f213d] py-2.5 text-sm font-semibold text-white hover:bg-[#19335c] disabled:opacity-50"
            >
              {authLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Sign In to Platform Console
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
            <ShieldAlert className="h-3.5 w-3.5" />
            Platform Super Admin Workspace
          </span>
          <h1 className="mt-2 font-display text-2xl font-bold text-[#0f213d]">
            SmartBook AI Platform Console
          </h1>
          <p className="text-xs text-slate-500">
            Multi-clinic governance, subscriptions, billing status, and platform-wide audit monitoring.
          </p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign Out
        </button>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            banner.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            {banner.text}
          </span>
          <button type="button" onClick={() => setBanner(null)} className="font-bold">
            &times;
          </button>
        </div>
      )}

      {overview && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {[
            ['Total Clinics', overview.platformStats.totalClinics],
            ['Active Clinics', overview.platformStats.activeClinics],
            ['Total Appointments', overview.platformStats.totalAppointments],
            ['Registered Patients', overview.platformStats.totalPatients],
            ['Sandbox Revenue', `INR ${overview.platformStats.totalRevenueInr}`],
          ].map(([label, value]) => (
            <div
              key={String(label)}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
            >
              <p className="text-xs font-medium text-slate-500">{label}</p>
              <p className="mt-1 font-display text-2xl font-bold text-[#0f213d]">{value}</p>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          ['overview', 'Clinics & Analytics', <BarChart3 className="h-3.5 w-3.5" />],
          ['admins', `Clinic Admins (${memberships.length})`, <Users className="h-3.5 w-3.5" />],
          ['audit', `Platform Audit (${auditLogs.length})`, <FileText className="h-3.5 w-3.5" />],
        ].map(([id, label, icon]) => (
          <button
            key={String(id)}
            type="button"
            onClick={() => setTab(id as typeof tab)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition ${
              tab === id
                ? 'bg-[#0f213d] text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:text-[#0f213d]'
            }`}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>

      {loading && !overview ? (
        <div className="flex items-center justify-center py-12 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-teal-600" />
          Loading platform analytics...
        </div>
      ) : tab === 'overview' && overview ? (
        <div className="space-y-6">
          {/* Register New Clinic */}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!token) return;
              try {
                const res = await api.createSuperAdminClinic(token, {
                  name: newClinicName,
                  city: newClinicCity,
                  contact_email: newClinicEmail,
                  contact_phone: newClinicPhone,
                  subscription_plan: newClinicPlan,
                });
                setBanner({
                  type: 'ok',
                  text: `Registered clinic "${res.clinic.name}" with admin ${res.membership.email}.`,
                });
                setNewClinicName('');
                setNewClinicEmail('');
                setNewClinicPhone('');
                await loadData(token);
              } catch (err) {
                setBanner({
                  type: 'err',
                  text: err instanceof Error ? err.message : 'Unable to register clinic',
                });
              }
            }}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
          >
            <h2 className="font-display text-base font-bold text-[#0f213d] flex items-center gap-2">
              <Building2 className="h-4 w-4 text-teal-600" />
              Register New Clinic Account
            </h2>
            <div className="grid gap-3 sm:grid-cols-5">
              <input
                type="text"
                required
                placeholder="Clinic Name"
                value={newClinicName}
                onChange={(e) => setNewClinicName(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                placeholder="City"
                value={newClinicCity}
                onChange={(e) => setNewClinicCity(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                type="email"
                required
                placeholder="Admin Email"
                value={newClinicEmail}
                onChange={(e) => setNewClinicEmail(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                type="tel"
                required
                placeholder="Contact Phone"
                value={newClinicPhone}
                onChange={(e) => setNewClinicPhone(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <div className="flex gap-2">
                <select
                  value={newClinicPlan}
                  onChange={(e) => setNewClinicPlan(e.target.value as SubscriptionPlan)}
                  className="rounded-xl border border-slate-300 px-2 py-2 text-xs"
                >
                  <option value="starter">Starter</option>
                  <option value="growth">Growth</option>
                  <option value="enterprise">Enterprise</option>
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded-xl bg-teal-700 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </div>
          </form>

          {/* Clinics Table */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm overflow-x-auto">
            <h2 className="font-display text-lg font-bold text-[#0f213d] mb-3">
              Registered Clinics &amp; Subscriptions
            </h2>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Clinic</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Plan</th>
                  <th className="py-2 pr-3">Billing</th>
                  <th className="py-2 pr-3">Bookings</th>
                  <th className="py-2 pr-3">Revenue</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.clinicStats.map(({ clinic, totalAppointments, revenueInr }) => (
                  <tr key={clinic.id}>
                    <td className="py-3 pr-3">
                      <p className="font-bold text-[#0f213d]">{clinic.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {clinic.city} • {clinic.contact_email}
                      </p>
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 font-semibold uppercase ${
                          clinic.status === 'active'
                            ? 'bg-emerald-100 text-emerald-800'
                            : clinic.status === 'pending'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {clinic.status}
                      </span>
                    </td>
                    <td className="py-3 pr-3">
                      <select
                        value={clinic.subscription_plan}
                        onChange={async (e) => {
                          if (!token) return;
                          await api.updateSuperAdminClinic(token, clinic.id, {
                            subscription_plan: e.target.value as SubscriptionPlan,
                          });
                          await loadData(token);
                        }}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      >
                        <option value="starter">Starter</option>
                        <option value="growth">Growth</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </td>
                    <td className="py-3 pr-3">
                      <select
                        value={clinic.billing_status}
                        onChange={async (e) => {
                          if (!token) return;
                          await api.updateSuperAdminClinic(token, clinic.id, {
                            billing_status: e.target.value as BillingStatus,
                          });
                          await loadData(token);
                        }}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      >
                        <option value="trial">Trial</option>
                        <option value="active">Active</option>
                        <option value="past_due">Past Due</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </td>
                    <td className="py-3 pr-3 font-semibold">{totalAppointments}</td>
                    <td className="py-3 pr-3">INR {revenueInr}</td>
                    <td className="py-3">
                      <button
                        type="button"
                        onClick={async () => {
                          if (!token) return;
                          const nextStatus: ClinicStatus =
                            clinic.status === 'active' ? 'suspended' : 'active';
                          await api.updateSuperAdminClinic(token, clinic.id, {
                            status: nextStatus,
                          });
                          await loadData(token);
                        }}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                          clinic.status === 'active'
                            ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                            : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        }`}
                      >
                        {clinic.status === 'active' ? 'Suspend' : 'Approve / Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'admins' ? (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!token) return;
              try {
                await api.addSuperAdminMembership(token, {
                  clinic_id: memClinicId,
                  email: memEmail,
                  full_name: memName,
                  role: memRole,
                });
                setMemEmail('');
                setMemName('');
                setBanner({ type: 'ok', text: 'Clinic administrator membership added.' });
                await loadData(token);
              } catch (err) {
                setBanner({
                  type: 'err',
                  text: err instanceof Error ? err.message : 'Unable to add membership',
                });
              }
            }}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm grid gap-3 sm:grid-cols-5"
          >
            <select
              value={memClinicId}
              onChange={(e) => setMemClinicId(e.target.value)}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            >
              {(overview?.clinicStats || []).map(({ clinic }) => (
                <option key={clinic.id} value={clinic.id}>
                  {clinic.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              required
              placeholder="Staff Name"
              value={memName}
              onChange={(e) => setMemName(e.target.value)}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
            <input
              type="email"
              required
              placeholder="Staff Email"
              value={memEmail}
              onChange={(e) => setMemEmail(e.target.value)}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
            <select
              value={memRole}
              onChange={(e) => setMemRole(e.target.value as 'clinic_admin' | 'receptionist')}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
            >
              <option value="clinic_admin">Clinic Admin</option>
              <option value="receptionist">Receptionist</option>
            </select>
            <button
              type="submit"
              className="rounded-xl bg-[#0f213d] px-3 py-2 text-xs font-semibold text-white hover:bg-[#19335c]"
            >
              Grant Access
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-2">
            {memberships.map((m) => (
              <div
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs"
              >
                <div>
                  <span className="font-bold text-[#0f213d]">{m.full_name}</span> ({m.email}) —{' '}
                  <span className="uppercase text-teal-700 font-semibold">{m.role}</span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    if (!token) return;
                    await api.toggleSuperAdminMembership(token, m.id, !m.is_active);
                    await loadData(token);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    m.is_active ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {m.is_active ? 'Revoke' : 'Enable'}
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm overflow-x-auto">
          <h2 className="font-display text-lg font-bold text-[#0f213d] mb-3">
            Platform-Wide Audit Logs
          </h2>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3">Actor</th>
                <th className="py-2">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((l) => (
                <tr key={l.id}>
                  <td className="py-2 pr-3 font-mono text-[11px]">
                    {new Date(l.created_at).toLocaleTimeString()}
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] font-semibold">{l.event_type}</td>
                  <td className="py-2 pr-3">{l.actor}</td>
                  <td className="py-2">{l.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
