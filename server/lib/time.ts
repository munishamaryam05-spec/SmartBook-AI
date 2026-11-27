import crypto from 'node:crypto';

export function getTodayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return getTodayIso(dt);
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function normalizeTimeHHMM(value: string): string {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return '';
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function timeToMinutes(hhmm: string): number {
  const normalized = normalizeTimeHHMM(hhmm);
  if (!normalized) return -1;
  const [h, m] = normalized.split(':').map(Number);
  return h * 60 + m;
}

export function addMinutesToTime(hhmm: string, durationMinutes: number): string {
  const mins = timeToMinutes(hhmm);
  if (mins < 0) return '';
  const total = mins + durationMinutes;
  if (total >= 24 * 60) return '';
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function timeRangesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string
): boolean {
  const a1 = timeToMinutes(startA);
  const a2 = timeToMinutes(endA);
  const b1 = timeToMinutes(startB);
  const b2 = timeToMinutes(endB);
  return a1 < b2 && b1 < a2;
}

export function isPastDateTime(isoDate: string, startTimeHHMM?: string, now = new Date()): boolean {
  const today = getTodayIso(now);
  if (isoDate < today) return true;
  if (isoDate > today) return false;
  if (!startTimeHHMM) return false;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const slotMinutes = timeToMinutes(startTimeHHMM);
  return slotMinutes <= nowMinutes;
}

export function matchesTimeOfDay(startTimeHHMM: string, timeOfDay?: string): boolean {
  if (!timeOfDay) return true;
  const mins = timeToMinutes(startTimeHHMM);
  const lower = timeOfDay.toLowerCase();
  if (lower === 'morning') return mins >= 6 * 60 && mins < 12 * 60;
  if (lower === 'afternoon') return mins >= 12 * 60 && mins < 17 * 60;
  if (lower === 'evening') return mins >= 17 * 60 && mins <= 22 * 60;
  return true;
}

export function generateBookingReference(): string {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SB-${suffix}`;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}
