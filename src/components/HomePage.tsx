import React, { useMemo, useState } from 'react';
import {
  ArrowRight, CalendarCheck, MessageCircle, ShieldCheck,
  CheckCircle2, Stethoscope, Search, HeartPulse, Video, Building2,
} from 'lucide-react';
import type { Provider, Service } from '../../shared/types';
import type { AppView } from './Navbar';

interface HomePageProps {
  services: Service[];
  providers: Provider[];
  onStartBooking: (initialPrompt?: string) => void;
  onNavigate: (view: AppView) => void;
}

export const HomePage: React.FC<HomePageProps> = ({ services, providers, onStartBooking, onNavigate }) => {
  const [doctorQuery, setDoctorQuery] = useState('');
  const [specialtyFilter, setSpecialtyFilter] = useState('all');
  const activeProviders = useMemo(() => providers.filter((provider) => provider.is_active), [providers]);
  const specialtyFor = (provider: Provider) => {
    const service = services.find((item) => item.id === provider.service_id);
    return provider.specialty || service?.category || service?.service_name || 'General care';
  };
  const specialties = useMemo(() => Array.from(new Set(activeProviders.map(specialtyFor))).sort(), [activeProviders, services]);
  const filteredProviders = useMemo(() => activeProviders.filter((provider) => {
    const service = services.find((item) => item.id === provider.service_id);
    const specialty = specialtyFor(provider);
    const matches = `${provider.provider_name} ${specialty} ${service?.service_name || ''}`.toLowerCase().includes(doctorQuery.trim().toLowerCase());
    return matches && (specialtyFilter === 'all' || specialty === specialtyFilter);
  }), [activeProviders, services, doctorQuery, specialtyFilter]);

  return (
    <div className="sb-home">
      <section className="sb-hero-wrap sb-welcome-hero">
        <div className="sb-hero-grid">
          <div className="sb-hero-copy">
            <div className="sb-eyebrow"><span className="sb-eyebrow-icon"><HeartPulse /></span> WELCOME TO SMARTBOOK AI</div>
            <h1>Your health journey starts with <em>better care.</em></h1>
            <p className="sb-hero-lede">Find trusted care, connect with clinics and book appointments without the usual back-and-forth. Your healthcare journey, made simpler with SmartBook AI.</p>
            <div className="sb-hero-actions">
              <button className="sb-button sb-button-primary" onClick={() => onNavigate('getstarted')}>Get started <ArrowRight /></button>
              <button className="sb-button sb-button-light" onClick={() => document.getElementById('smartbook-demo')?.scrollIntoView({ behavior: 'smooth' })}>Explore the demo <CalendarCheck /></button>
            </div>
            <div className="sb-trust-row">
              <span><CheckCircle2 /> Find doctors & clinics</span>
              <span><CheckCircle2 /> Book at your convenience</span>
              <span><CheckCircle2 /> Manage your visits</span>
            </div>
          </div>
          <div className="sb-welcome-photo-wrap">
            <img className="sb-welcome-photo" src="https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?auto=format&fit=crop&w=1200&q=85" alt="Healthcare professional speaking with a patient in a bright clinic" />
            <div className="sb-photo-caption"><span className="sb-photo-caption-icon"><HeartPulse /></span><div><strong>Care that fits your life</strong><small>Discover a simpler way to manage appointments</small></div></div>
            <div className="sb-photo-floating"><ShieldCheck /><span>Private & secure booking</span></div>
          </div>
        </div>
      </section>

      <section id="smartbook-demo" className="sb-demo-section">
        <div className="sb-demo-copy">
          <span className="sb-kicker">TAKE A LOOK AROUND</span>
          <h2>Not ready to create an account?</h2>
          <p>Explore the SmartBook AI demo first. Try the AI receptionist, see how appointment booking works and discover the clinic experience using sample data.</p>
          <button className="sb-button sb-button-primary" onClick={() => onStartBooking()}>Explore demo mode <ArrowRight /></button>
          <small>Demo mode uses sample information. You do not need to create an account.</small>
        </div>
        <div className="sb-demo-points">
          <div><span><MessageCircle /></span><div><strong>Meet the AI receptionist</strong><small>Ask about appointments in a natural conversation.</small></div></div>
          <div><span><CalendarCheck /></span><div><strong>See the booking journey</strong><small>Explore services, doctors and available slots.</small></div></div>
          <div><span><Building2 /></span><div><strong>Explore clinic tools</strong><small>Preview how clinics manage their daily schedule.</small></div></div>
        </div>
      </section>

      <section id="how-it-works" className="sb-steps-section">
        <div className="sb-section-heading"><div><span className="sb-kicker">A BETTER BOOKING EXPERIENCE</span><h2>From searching to scheduled.</h2><p>Everything you need to arrange your visit, without the back-and-forth.</p></div></div>
        <div className="sb-step-grid">
          <article className="sb-step-card"><span className="sb-step-number">01</span><span className="sb-step-icon"><MessageCircle /></span><h3>Tell us what you need</h3><p>Chat naturally with the AI receptionist about the care or appointment you're looking for.</p></article>
          <article className="sb-step-card"><span className="sb-step-number">02</span><span className="sb-step-icon"><CalendarCheck /></span><h3>Choose a convenient time</h3><p>See available slots based on provider schedules and appointment duration.</p></article>
          <article className="sb-step-card"><span className="sb-step-number">03</span><span className="sb-step-icon"><CheckCircle2 /></span><h3>You're booked</h3><p>Get a booking reference, then return any time to manage your appointment.</p></article>
        </div>
      </section>

      <section id="find-doctors" className="sb-doctors-section">
        <div className="sb-section-heading sb-doctor-heading"><div><span className="sb-kicker">MEET YOUR CARE TEAM</span><h2>Find the right doctor.</h2><p>Explore the available providers and start your appointment request.</p></div><span className="sb-count-pill">{filteredProviders.length} available</span></div>
        <div className="sb-doctor-filters"><label className="sb-search-field"><Search /><input aria-label="Search doctors" value={doctorQuery} onChange={(event) => setDoctorQuery(event.target.value)} placeholder="Search by doctor or speciality" /></label><select aria-label="Filter doctors by speciality" value={specialtyFilter} onChange={(event) => setSpecialtyFilter(event.target.value)}><option value="all">All specialities</option>{specialties.map((specialty) => <option key={specialty} value={specialty}>{specialty}</option>)}</select></div>
        {filteredProviders.length ? <div className="sb-doctor-grid">{filteredProviders.map((provider) => {
          const service = services.find((item) => item.id === provider.service_id);
          return <article className="sb-doctor-card" key={provider.id}><div className="sb-doctor-top"><span className="sb-doctor-avatar"><Stethoscope /></span><span className="sb-available-label"><i /> Available</span></div><h3>{provider.provider_name}</h3><p className="sb-doctor-specialty">{specialtyFor(provider)}</p><div className="sb-doctor-meta"><span>{service?.service_name || 'Consultation'}</span><strong>{service?.fee_inr != null ? `₹${service.fee_inr}` : 'Fee on request'}</strong></div><button className="sb-doctor-book" onClick={() => onStartBooking(`I would like to book an appointment with ${provider.provider_name}`)}>Book with doctor <ArrowRight /></button></article>;
        })}</div> : <div className="sb-empty-doctors"><Stethoscope /><strong>No doctors match your search yet</strong><span>Try another name or speciality.</span></div>}
      </section>

      <section className="sb-bottom-cta"><div className="sb-cta-icon"><Video /></div><div><span className="sb-kicker">NEED A HAND?</span><h2>Ready to make your next appointment?</h2><p>Create your patient account or continue to your clinic workspace.</p></div><button className="sb-button sb-button-primary" onClick={() => onNavigate('getstarted')}>Get started <ArrowRight /></button></section>
      <div className="sb-quick-links"><button onClick={() => onNavigate('manage')}>Manage an existing booking <ArrowRight /></button><button onClick={() => onNavigate('patient')}>Open patient portal <ArrowRight /></button></div>
    </div>
  );
};
