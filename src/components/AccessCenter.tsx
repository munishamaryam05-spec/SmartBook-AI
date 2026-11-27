import React from 'react';
import { ArrowRight, UserRound, Building2, ShieldCheck } from 'lucide-react';
import type { AppView } from './Navbar';

export const AccessCenter: React.FC<{ mode: 'signin' | 'getstarted'; onNavigate: (view: AppView) => void }> = ({ mode, onNavigate }) => (
  <section className="sb-access-page">
    <div className="sb-access-shell">
      <span className="sb-kicker">{mode === 'signin' ? 'WELCOME BACK' : 'GET STARTED WITH SMARTBOOK AI'}</span>
      <h1>{mode === 'signin' ? 'Choose your workspace.' : 'How would you like to use SmartBook?'}</h1>
      <p>{mode === 'signin' ? 'Sign in to continue to your appointments or clinic workspace.' : 'Choose the experience that matches your role. You can manage your account after signing in.'}</p>
      <div className="sb-access-grid">
        <button className="sb-access-card" onClick={() => onNavigate('patient')}>
          <span className="sb-access-icon"><UserRound /></span><strong>Patient</strong>
          <small>Book appointments, manage visits, update your profile and preferences.</small>
          <span className="sb-access-action">{mode === 'signin' ? 'Patient sign in' : 'Create patient account'} <ArrowRight /></span>
        </button>
        <button className="sb-access-card" onClick={() => onNavigate('admin')}>
          <span className="sb-access-icon"><Building2 /></span><strong>Clinic Admin</strong>
          <small>Manage clinic appointments, doctors, schedules and operations.</small>
          <span className="sb-access-action">{mode === 'signin' ? 'Admin sign in' : 'Clinic access'} <ArrowRight /></span>
        </button>
      </div>
      <div className="sb-access-security"><ShieldCheck /> Platform Super Admin access remains restricted and is not available through public registration.</div>
      <button className="sb-access-back" onClick={() => onNavigate('home')}>Back to homepage</button>
    </div>
  </section>
);

export const SettingsPage: React.FC<{ onBack?: () => void }> = ({ onBack }) => {
  const [language, setLanguage] = React.useState(() => localStorage.getItem('smartbook_language') || 'en');
  const [theme, setTheme] = React.useState(() => localStorage.getItem('smartbook_theme') || 'light');
  const [reminders, setReminders] = React.useState(() => localStorage.getItem('smartbook_reminders') !== 'off');
  const languages = [{value:'en',label:'English'},{value:'kn',label:'ಕನ್ನಡ — Kannada'},{value:'ml',label:'മലയാളം — Malayalam'},{value:'hi',label:'हिन्दी — Hindi'},{value:'ta',label:'தமிழ் — Tamil'}];
  return <section className="sb-settings-page"><div className="sb-settings-wrap"><span className="sb-kicker">PREFERENCES</span><h1>Settings</h1><p>Personalise your SmartBook AI experience on this device.</p>{onBack && <button type="button" onClick={onBack} className="mb-4 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">Back to dashboard</button>}
    <article className="sb-settings-card"><h2>Language & region</h2><p>Choose the language you prefer for the application.</p><label htmlFor="sb-language">Display language</label><select id="sb-language" value={language} onChange={e => {setLanguage(e.target.value);localStorage.setItem('smartbook_language',e.target.value);}}>{languages.map(l=><option key={l.value} value={l.value}>{l.label}</option>)}</select><small>Your preference is saved on this device. Full translation coverage requires translated interface content and language-aware AI responses.</small></article>
    <article className="sb-settings-card"><h2>Appearance</h2><p>Choose how SmartBook AI appears.</p><div className="sb-settings-options"><button className={theme==='light'?'selected':''} onClick={()=>{setTheme('light');localStorage.setItem('smartbook_theme','light')}}>Light mode</button><button className={theme==='dark'?'selected':''} onClick={()=>{setTheme('dark');localStorage.setItem('smartbook_theme','dark')}}>Dark mode</button><button className={theme==='system'?'selected':''} onClick={()=>{setTheme('system');localStorage.setItem('smartbook_theme','system')}}>System default</button></div><small>Theme preference is saved. Dark-mode styling can be expanded across all workspace components.</small></article>
    <article className="sb-settings-card"><h2>Notifications</h2><p>Control appointment reminder preferences.</p><label className="sb-settings-toggle"><span><strong>Appointment reminders</strong><small>Allow reminder preferences to be used by supported notification channels.</small></span><input type="checkbox" checked={reminders} onChange={e=>{setReminders(e.target.checked);localStorage.setItem('smartbook_reminders',e.target.checked?'on':'off')}} /></label></article>
    <article className="sb-settings-card"><h2>Privacy & account security</h2><p>Account-specific details such as your name, phone number and password are managed after signing in to your Patient Portal or Clinic Admin workspace.</p></article>
  </div></section>;
};
