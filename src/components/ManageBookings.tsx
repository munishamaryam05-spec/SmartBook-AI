import React, { useState } from 'react';
import {
  Search,
  RefreshCw,
  XCircle,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Calendar,
  Clock,
} from 'lucide-react';
import type { AvailableSlotOption, BookingWithDetails } from '../../shared/types';
import { api } from '../lib/api';
import { formatDateReadable, formatTime12, getTomorrowIsoDate } from '../lib/format';
import { BookingCard } from './BookingCard';

export const ManageBookings: React.FC = () => {
  const [queryType, setQueryType] = useState<'reference' | 'contact'>('reference');
  const [queryValue, setQueryValue] = useState('');
  const [bookings, setBookings] = useState<BookingWithDetails[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Reschedule modal/panel state
  const [reschedulingBooking, setReschedulingBooking] = useState<BookingWithDetails | null>(null);
  const [newDate, setNewDate] = useState(getTomorrowIsoDate());
  const [availableSlots, setAvailableSlots] = useState<AvailableSlotOption[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedNewSlot, setSelectedNewSlot] = useState<AvailableSlotOption | null>(null);

  // Cancel confirmation state
  const [cancellingBooking, setCancellingBooking] = useState<BookingWithDetails | null>(null);
  const [mutating, setMutating] = useState(false);

  const handleLookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = queryValue.trim();
    if (!trimmed) {
      setError('Please enter a booking reference (e.g. SB-1001) or your email / phone.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setSearched(true);
    try {
      const res = await api.lookupBookings(
        queryType === 'reference' ? { bookingReference: trimmed } : { contact: trimmed }
      );
      setBookings(res.bookings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lookup failed');
      setBookings([]);
    } finally {
      setLoading(false);
    }
  };

  const loadSlotsForReschedule = async (booking: BookingWithDetails, dateStr: string) => {
    setLoadingSlots(true);
    setSelectedNewSlot(null);
    setError(null);
    try {
      const res = await api.getAvailability({
        serviceId: booking.service_id,
        date: dateStr,
      });
      setAvailableSlots(res.slots);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch slots');
      setAvailableSlots([]);
    } finally {
      setLoadingSlots(false);
    }
  };

  const startReschedule = (booking: BookingWithDetails) => {
    setCancellingBooking(null);
    setReschedulingBooking(booking);
    setNewDate(booking.appointment_date);
    setError(null);
    setSuccessMsg(null);
    loadSlotsForReschedule(booking, booking.appointment_date);
  };

  const confirmReschedule = async () => {
    if (!reschedulingBooking || !selectedNewSlot) return;
    setMutating(true);
    setError(null);
    try {
      const res = await api.rescheduleBooking(reschedulingBooking.booking_reference, {
        appointment_date: selectedNewSlot.slot_date,
        start_time: selectedNewSlot.start_time,
        provider_id: selectedNewSlot.provider_id,
        slot_id: selectedNewSlot.slot_id,
      });
      setBookings((prev) =>
        prev.map((b) =>
          b.booking_reference === res.booking.booking_reference ? res.booking : b
        )
      );
      setSuccessMsg(
        `Appointment ${res.booking.booking_reference} rescheduled to ${formatDateReadable(
          res.booking.appointment_date
        )} at ${formatTime12(res.booking.start_time)}.`
      );
      setReschedulingBooking(null);
      setSelectedNewSlot(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reschedule appointment');
    } finally {
      setMutating(false);
    }
  };

  const confirmCancel = async () => {
    if (!cancellingBooking) return;
    setMutating(true);
    setError(null);
    try {
      const res = await api.cancelBooking(cancellingBooking.booking_reference);
      setBookings((prev) =>
        prev.map((b) =>
          b.booking_reference === res.booking.booking_reference ? res.booking : b
        )
      );
      setSuccessMsg(`Appointment ${res.booking.booking_reference} has been cancelled.`);
      setCancellingBooking(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel appointment');
    } finally {
      setMutating(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="font-display text-2xl font-bold text-[#0f213d]">
          Manage Your Appointment
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Look up an existing appointment using your booking reference or contact details to view,
          reschedule, or cancel it.
        </p>

        <form onSubmit={handleLookup} className="mt-5 space-y-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setQueryType('reference')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                queryType === 'reference'
                  ? 'bg-[#0f213d] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Booking Reference
            </button>
            <button
              type="button"
              onClick={() => setQueryType('contact')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                queryType === 'contact'
                  ? 'bg-[#0f213d] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Email or Phone
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={queryValue}
                onChange={(e) => {
                  setQueryValue(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={
                  queryType === 'reference'
                    ? 'Enter booking ID (e.g. SB-1001)'
                    : 'Enter email or phone (e.g. priya@example.com)'
                }
                className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-4 pl-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0f213d] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#163057] disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 text-teal-400" />}
              Find Appointment
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Demo tip: try reference <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">SB-1001</code> or email{' '}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">ananya@example.com</code>.
          </p>
        </form>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Cancel Explicit Confirmation Banner */}
      {cancellingBooking && (
        <div className="rounded-2xl border border-rose-200 bg-white p-5 shadow-sm">
          <h3 className="font-display text-base font-bold text-rose-800">
            Confirm Cancellation
          </h3>
          <p className="mt-1 text-sm text-slate-600">
            Are you sure you want to cancel{' '}
            <strong>{cancellingBooking.service.service_name}</strong> (Ref:{' '}
            <span className="font-mono font-semibold">{cancellingBooking.booking_reference}</span>)
            on {formatDateReadable(cancellingBooking.appointment_date)} at{' '}
            {formatTime12(cancellingBooking.start_time)}? This frees the time slot immediately.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              disabled={mutating}
              onClick={confirmCancel}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
            >
              {mutating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
              Yes, Cancel Appointment
            </button>
            <button
              disabled={mutating}
              onClick={() => setCancellingBooking(null)}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Keep Appointment
            </button>
          </div>
        </div>
      )}

      {/* Reschedule Panel */}
      {reschedulingBooking && (
        <div className="rounded-2xl border border-teal-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-bold text-[#0f213d]">
                Reschedule {reschedulingBooking.booking_reference}
              </h3>
              <p className="text-xs text-slate-500">
                {reschedulingBooking.service.service_name} ({reschedulingBooking.service.duration_minutes} mins)
              </p>
            </div>
            <button
              onClick={() => setReschedulingBooking(null)}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800"
            >
              Close
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">New Date</label>
              <div className="relative mt-1">
                <Calendar className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="date"
                  value={newDate}
                  onChange={(e) => {
                    setNewDate(e.target.value);
                    loadSlotsForReschedule(reschedulingBooking, e.target.value);
                  }}
                  className="rounded-xl border border-slate-300 py-2 pr-3 pl-9 text-sm focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="mt-4">
            {loadingSlots ? (
              <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
                Loading verified available slots...
              </div>
            ) : availableSlots.length === 0 ? (
              <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
                No available slots on {formatDateReadable(newDate)}. Try another date.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                {availableSlots.map((slot) => {
                  const selected = selectedNewSlot?.slot_id === slot.slot_id;
                  return (
                    <button
                      key={slot.slot_id}
                      onClick={() => setSelectedNewSlot(slot)}
                      className={`rounded-xl border p-3 text-left transition ${
                        selected
                          ? 'border-teal-600 bg-teal-50 ring-2 ring-teal-600/20'
                          : 'border-slate-200 bg-slate-50/70 hover:border-teal-400'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-sm font-bold text-[#0f213d]">
                        <Clock className="h-3.5 w-3.5 text-teal-600" />
                        {formatTime12(slot.start_time)}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-600">{slot.provider_name}</div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedNewSlot && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/60 p-3">
              <span className="text-xs font-medium text-[#0f213d]">
                Confirm move to <strong>{formatDateReadable(selectedNewSlot.slot_date)}</strong> at{' '}
                <strong>{formatTime12(selectedNewSlot.start_time)}</strong> with{' '}
                {selectedNewSlot.provider_name}?
              </span>
              <button
                disabled={mutating}
                onClick={confirmReschedule}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-teal-800 disabled:opacity-50"
              >
                {mutating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Confirm Reschedule
              </button>
            </div>
          )}
        </div>
      )}

      {/* Results */}
      {searched && !loading && bookings.length === 0 && !error && (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No appointments matched your search. Double-check the booking reference or contact details.
        </div>
      )}

      {bookings.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2">
          {bookings.map((b) => (
            <BookingCard
              key={b.id}
              booking={b}
              onReschedule={startReschedule}
              onCancel={(bk) => {
                setReschedulingBooking(null);
                setCancellingBooking(bk);
                setError(null);
                setSuccessMsg(null);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};
