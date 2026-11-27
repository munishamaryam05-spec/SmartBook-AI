import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, CreditCard, Loader2, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';
import type { AvailableSlotOption, BookingWithDetails, PaymentTransaction, Provider, Service } from '../../shared/types';
import { api } from '../lib/api';
import { formatTime12 } from '../lib/format';

interface Props {
  services: Service[];
  providers: Provider[];
  patient: { full_name: string; email: string; phone: string };
  onBooked: (booking: BookingWithDetails) => void;
}

export const DirectBooking: React.FC<Props> = ({ services, providers, patient, onBooked }) => {
  const [serviceId, setServiceId] = useState(services[0]?.id || '');
  const [providerId, setProviderId] = useState('');
  const [date, setDate] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10);
  });
  const [slots, setSlots] = useState<AvailableSlotOption[]>([]);
  const [selected, setSelected] = useState<AvailableSlotOption | null>(null);
  const [fee, setFee] = useState(500);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [transaction, setTransaction] = useState<PaymentTransaction | null>(null);
  const [booking, setBooking] = useState<BookingWithDetails | null>(null);

  const service = useMemo(() => services.find(s => s.id === serviceId), [services, serviceId]);
  const matchingProviders = useMemo(() => providers.filter(p => !serviceId || p.service_id === serviceId), [providers, serviceId]);

  useEffect(() => {
    if (!providerId || !matchingProviders.some(p => p.id === providerId)) setProviderId(matchingProviders[0]?.id || '');
  }, [serviceId, matchingProviders, providerId]);

  useEffect(() => {
    api.getClinicSettings().then(({ settings }) => {
      const serviceFee = serviceId ? settings.service_fees_inr?.[serviceId] : undefined;
      setFee(typeof serviceFee === 'number' ? serviceFee : (settings.default_fee_inr || 500));
    }).catch(() => setFee(typeof service?.fee_inr === 'number' ? service.fee_inr : 500));
  }, [serviceId, service?.fee_inr]);

  const findSlots = async () => {
    setLoadingSlots(true); setError(''); setSelected(null); setTransaction(null); setNotice('');
    try {
      const result = await api.getAvailability({ serviceId, providerId: providerId || undefined, date });
      setSlots(result.slots.length ? result.slots : result.alternativeSlots);
      if (!result.slots.length && !result.alternativeSlots.length) setNotice(result.message || 'No appointments are available on this date. Try another date.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load availability.'); }
    finally { setLoadingSlots(false); }
  };

  const payAndBook = async (outcome: 'succeeded' | 'failed' = 'succeeded') => {
    if (!selected || !service) return;
    setBusy(true); setError(''); setNotice('');
    let holdId: string | undefined;
    try {
      const held = await api.holdSlot({ slot_id: selected.slot_id, provider_id: selected.provider_id, service_id: service.id, appointment_date: selected.slot_date, start_time: selected.start_time, ttl_seconds: 600 });
      holdId = held.hold.id;
      const initiated = await api.initiatePayment({ service_id: service.id, hold_id: holdId, idempotency_key: `direct-${holdId}` });
      setTransaction(initiated.transaction);
      const checkout = await api.sandboxCheckout({ transaction_id: initiated.transaction.id, checkout_token: initiated.transaction.checkout_token, outcome });
      setTransaction(checkout.transaction);
      if (outcome === 'failed' || checkout.transaction.status !== 'succeeded') {
        setError('Sandbox payment was not successful. Your appointment has not been confirmed. Please retry payment.');
        return;
      }
      const result = await api.createBooking({
        service_id: service.id, provider_id: selected.provider_id, slot_id: selected.slot_id,
        hold_id: holdId, payment_transaction_id: checkout.transaction.id,
        appointment_date: selected.slot_date, start_time: selected.start_time,
        full_name: patient.full_name, email: patient.email, phone: patient.phone,
        require_payment: true,
      });
      setBooking(result.booking);
      setNotice(`Payment successful. Appointment ${result.booking.booking_reference} is confirmed.`);
      onBooked(result.booking);
    } catch (e) {
      if (holdId && !transaction) await api.releaseHold(holdId).catch(() => undefined);
      setError(e instanceof Error ? e.message : 'Booking or payment failed. Please try again.');
    } finally { setBusy(false); }
  };

  if (booking && transaction) return <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6">
    <div className="flex items-center gap-2 text-emerald-800 font-bold"><CheckCircle2 /> Appointment confirmed</div>
    <p className="mt-3 text-sm text-slate-700">Booking reference: <strong>{booking.booking_reference}</strong></p>
    <p className="mt-1 text-sm text-slate-700">Payment: <strong>SUCCESSFUL · Sandbox</strong> — ₹{transaction.amount_inr}</p>
    <p className="mt-1 text-xs text-slate-600">Payment ID: {transaction.payment_id || 'Sandbox payment'}</p>
    <button className="mt-4 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white" onClick={() => { setBooking(null); setTransaction(null); setSelected(null); setSlots([]); }}>Book another appointment</button>
  </div>;

  return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div><h2 className="text-lg font-bold text-[#0f213d]">Book an appointment directly</h2><p className="text-xs text-slate-500">Choose a service and available slot. No AI receptionist required.</p></div>
    <div className="grid gap-3 md:grid-cols-2">
      <label className="text-xs font-semibold text-slate-600">Service<select value={serviceId} onChange={e => setServiceId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm">{services.map(s => <option key={s.id} value={s.id}>{s.service_name}</option>)}</select></label>
      <label className="text-xs font-semibold text-slate-600">Doctor<select value={providerId} onChange={e => setProviderId(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm"><option value="">Any available doctor</option>{matchingProviders.map(p => <option key={p.id} value={p.id}>{p.provider_name}</option>)}</select></label>
      <label className="text-xs font-semibold text-slate-600">Appointment date<input type="date" min={new Date().toISOString().slice(0,10)} value={date} onChange={e => setDate(e.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm" /></label>
      <div className="rounded-xl bg-teal-50 p-3"><p className="text-xs text-teal-800">Consultation fee</p><p className="text-2xl font-bold text-[#0f213d]">₹{fee}</p><p className="text-[11px] text-slate-500">Clinic configured fee · sandbox checkout</p></div>
    </div>
    <button onClick={findSlots} disabled={!serviceId || loadingSlots} className="inline-flex items-center gap-2 rounded-xl bg-[#0f213d] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{loadingSlots ? <Loader2 className="h-4 w-4 animate-spin"/> : <CalendarDays className="h-4 w-4"/>} Find available slots</button>
    {slots.length > 0 && <div><p className="mb-2 text-sm font-semibold text-slate-700">Choose a time</p><div className="grid gap-2 sm:grid-cols-3">{slots.map(slot => <button key={slot.slot_id} onClick={() => setSelected(slot)} className={`rounded-xl border p-3 text-left text-sm ${selected?.slot_id === slot.slot_id ? 'border-teal-600 bg-teal-50 ring-1 ring-teal-600' : 'border-slate-200 hover:border-teal-500'}`}><strong>{formatTime12(slot.start_time)}</strong><span className="block text-xs text-slate-500">{slot.provider_name}</span></button>)}</div></div>}
    {selected && <div className="rounded-xl border border-teal-200 bg-teal-50 p-4"><div className="flex items-center justify-between"><div><p className="text-sm font-bold text-[#0f213d]">Selected appointment</p><p className="text-xs text-slate-600">{selected.slot_date} · {formatTime12(selected.start_time)} · {selected.provider_name}</p></div><p className="text-lg font-bold">₹{fee}</p></div><button disabled={busy} onClick={() => payAndBook('succeeded')} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin"/> : <CreditCard className="h-4 w-4"/>} {busy ? 'Processing sandbox payment…' : 'Proceed to Payment · ₹' + fee}</button><p className="mt-2 text-center text-[11px] text-slate-500">Demo sandbox payment only. No real money is charged.</p><button disabled={busy} onClick={() => payAndBook('failed')} className="mt-2 w-full text-xs font-semibold text-rose-700 underline">Simulate failed payment (for testing)</button></div>}
    {notice && <p className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4"/>{notice}</p>}
    {error && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><p className="flex items-center gap-2"><AlertCircle className="h-4 w-4"/>{error}</p>{transaction?.status === 'failed' && selected && <button disabled={busy} onClick={() => payAndBook('succeeded')} className="mt-2 inline-flex items-center gap-2 font-bold underline"><RefreshCw className="h-3.5 w-3.5"/> Retry payment</button>}</div>}
  </section>;
};
