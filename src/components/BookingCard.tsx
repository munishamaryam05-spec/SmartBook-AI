import React from 'react';
import { Calendar, Clock, User, Stethoscope, CheckCircle2, XCircle, RefreshCw, Hash } from 'lucide-react';
import type { BookingWithDetails } from '../../shared/types';
import { formatDateReadable, formatTime12 } from '../lib/format';

interface BookingCardProps {
  booking: BookingWithDetails;
  onReschedule?: (booking: BookingWithDetails) => void;
  onCancel?: (booking: BookingWithDetails) => void;
  compact?: boolean;
}

export const BookingCard: React.FC<BookingCardProps> = ({
  booking,
  onReschedule,
  onCancel,
  compact = false,
}) => {
  const statusStyles: Record<string, string> = {
    confirmed: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    cancelled: 'border-rose-200 bg-rose-50 text-rose-700',
    rescheduled: 'border-amber-200 bg-amber-50 text-amber-700',
    completed: 'border-slate-200 bg-slate-100 text-slate-700',
  };

  return (
    <div
      className={`rounded-2xl border border-slate-200 bg-white shadow-sm transition ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md bg-[#0f213d] px-2.5 py-1 font-mono text-xs font-semibold text-white">
              <Hash className="h-3 w-3 text-teal-400" />
              {booking.booking_reference}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${
                statusStyles[booking.status] || statusStyles.confirmed
              }`}
            >
              {booking.status === 'confirmed' ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : booking.status === 'cancelled' ? (
                <XCircle className="h-3 w-3" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              {booking.status}
            </span>
          </div>
          <h4 className="mt-2 font-display text-base font-bold text-[#0f213d]">
            {booking.service.service_name}
          </h4>
        </div>

        <div className="text-right text-xs text-slate-500">
          <span>{booking.service.duration_minutes} mins</span>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2.5 text-sm text-slate-700 sm:grid-cols-2">
        <div className="flex items-center gap-2">
          <Calendar className="h-4 w-4 shrink-0 text-teal-600" />
          <span className="font-medium">{formatDateReadable(booking.appointment_date)}</span>
        </div>
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 shrink-0 text-teal-600" />
          <span>
            {formatTime12(booking.start_time)} – {formatTime12(booking.end_time)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Stethoscope className="h-4 w-4 shrink-0 text-slate-400" />
          <span>{booking.provider.provider_name}</span>
        </div>
        <div className="flex items-center gap-2">
          <User className="h-4 w-4 shrink-0 text-slate-400" />
          <span className="truncate" title={`${booking.customer.full_name} (${booking.customer.email})`}>
            {booking.customer.full_name}
          </span>
        </div>
      </div>

      {(onReschedule || onCancel) && booking.status === 'confirmed' && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {onReschedule && (
            <button
              onClick={() => onReschedule(booking)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#0f213d] transition hover:border-teal-600 hover:text-teal-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reschedule
            </button>
          )}
          {onCancel && (
            <button
              onClick={() => onCancel(booking)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel Appointment
            </button>
          )}
        </div>
      )}
    </div>
  );
};
