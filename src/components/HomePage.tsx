import React from 'react';
import {
  ArrowRight,
  CalendarCheck,
  Clock,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
  CheckCircle2,
  Stethoscope,
  RefreshCw,
} from 'lucide-react';
import type { Provider, Service } from '../../shared/types';
import type { AppView } from './Navbar';

interface HomePageProps {
  services: Service[];
  providers: Provider[];
  onStartBooking: (initialPrompt?: string) => void;
  onNavigate: (view: AppView) => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  services,
  providers,
  onStartBooking,
  onNavigate,
}) => {
  const steps = [
    {
      step: '01',
      title: 'Describe What You Need',
      description:
        'Chat naturally with SmartBook AI—share the service, preferred date, and time window in plain English.',
      icon: <MessageSquareText className="h-5 w-5 text-teal-600" />,
    },
    {
      step: '02',
      title: 'Live Slot Verification',
      description:
        'The backend queries real provider schedules, accounts for appointment duration, and prevents double bookings.',
      icon: <CalendarCheck className="h-5 w-5 text-teal-600" />,
    },
    {
      step: '03',
      title: 'Confirm & Manage Anytime',
      description:
        'Receive a unique booking reference instantly. Retrieve, reschedule, or cancel with explicit confirmation.',
      icon: <RefreshCw className="h-5 w-5 text-teal-600" />,
    },
  ];

  return (
    <div className="space-y-16 pb-16">
      {/* Hero Section */}
      <section className="border-b border-slate-200/80 bg-white">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-12 lg:items-center lg:px-8 lg:py-20">
          <div className="lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">
              <Sparkles className="h-3.5 w-3.5 text-teal-600" />
              AI-Powered Virtual Receptionist
            </div>
            <h1 className="mt-4 font-display text-4xl font-extrabold tracking-tight text-[#0f213d] sm:text-5xl">
              Book, reschedule &amp; manage appointments in natural conversation.
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg">
              <strong className="font-semibold text-[#0f213d]">SmartBook AI</strong> checks real
              provider availability, enforces conflict-free scheduling, and confirms your booking
              with an instant reference ID—no phone hold times required.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                onClick={() => onStartBooking()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0f213d] px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#163057]"
              >
                Start Booking
                <ArrowRight className="h-4 w-4 text-teal-400" />
              </button>
              <button
                onClick={() => onNavigate('manage')}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3.5 text-sm font-semibold text-[#0f213d] transition hover:border-teal-600 hover:text-teal-700"
              >
                Manage Existing Booking
              </button>
              <button
                onClick={() => onNavigate('admin')}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-3.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-[#0f213d]"
              >
                <ShieldCheck className="h-4 w-4 text-slate-500" />
                Admin Dashboard
              </button>
            </div>

            <div className="mt-8 flex flex-wrap gap-6 text-xs font-medium text-slate-500">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-teal-600" />
                Real-time availability verification
              </span>
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-teal-600" />
                Transactional double-booking guard
              </span>
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-teal-600" />
                Instant booking reference
              </span>
            </div>
          </div>

          {/* Interactive Preview Card */}
          <div className="lg:col-span-5">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-5 shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-teal-500" />
                  <span className="text-xs font-semibold text-[#0f213d]">
                    Try a Quick Request
                  </span>
                </div>
                <span className="text-[11px] font-medium text-slate-500">Click to launch</span>
              </div>

              <div className="mt-4 space-y-2.5">
                {[
                  'I need a dental checkup tomorrow evening',
                  'Book teeth cleaning tomorrow morning',
                  'Check physiotherapy availability for tomorrow',
                  'I want to reschedule or cancel my appointment',
                ].map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => onStartBooking(prompt)}
                    className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-left text-sm font-medium text-slate-700 transition hover:border-teal-500 hover:text-[#0f213d] hover:shadow-sm"
                  >
                    <span>&ldquo;{prompt}&rdquo;</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-teal-600" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Services Overview */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-bold text-[#0f213d] sm:text-3xl">
              Available Services
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Select any service to check verified provider slots or book directly via SmartBook AI.
            </p>
          </div>
          <button
            onClick={() => onStartBooking()}
            className="text-sm font-semibold text-teal-700 hover:text-teal-800"
          >
            Open AI Receptionist &rarr;
          </button>
        </div>

        <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((service) => {
            const serviceProviders = providers.filter((p) => p.service_id === service.id);
            return (
              <div
                key={service.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-teal-300 hover:shadow-md"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-[#0f213d]">
                      <Clock className="h-3 w-3 text-teal-600" />
                      {service.duration_minutes} mins
                    </span>
                    {service.category && (
                      <span className="text-xs font-medium text-slate-500">{service.category}</span>
                    )}
                  </div>
                  <h3 className="mt-3 font-display text-lg font-bold text-[#0f213d]">
                    {service.service_name}
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    {service.description}
                  </p>
                </div>

                <div className="mt-5 border-t border-slate-100 pt-3">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Stethoscope className="h-3.5 w-3.5 text-teal-600" />
                    <span>
                      {serviceProviders.length > 0
                        ? serviceProviders.map((p) => p.provider_name).join(', ')
                        : 'Assigned specialist'}
                    </span>
                  </div>
                  <button
                    onClick={() =>
                      onStartBooking(`I would like to book ${service.service_name} tomorrow`)
                    }
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-teal-700"
                  >
                    Book {service.service_name}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* How It Works */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl border border-slate-200 bg-white p-8 shadow-sm sm:p-10">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-bold text-[#0f213d] sm:text-3xl">
              How SmartBook AI Works
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              Built for reliability: every slot suggested and booking confirmed is backed by
              real-time database checks.
            </p>
          </div>

          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {steps.map((item) => (
              <div
                key={item.step}
                className="rounded-2xl border border-slate-100 bg-slate-50/70 p-6"
              >
                <div className="flex items-center justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
                    {item.icon}
                  </div>
                  <span className="font-mono text-xs font-bold text-slate-400">{item.step}</span>
                </div>
                <h3 className="mt-4 font-display text-base font-bold text-[#0f213d]">
                  {item.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{item.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
