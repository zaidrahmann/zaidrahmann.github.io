/**
 * Visitor-facing countdown for an application allowance denial.
 * The reset instant comes from the server. This module only formats it.
 */

export const ALLOWANCE_HEADING = 'Assistant temporarily unavailable';

export const ALLOWANCE_DESCRIPTION =
  'The portfolio assistant has reached its current usage allowance. It will be available again soon.';

export const ALLOWANCE_SERVER_MESSAGE =
  'The portfolio assistant has reached its current usage allowance. Thank you for your interest! Please check back when the allowance resets.';

export const ALLOWANCE_REASSURANCE =
  'Your conversation is still here. Come back when the assistant is available.';

export const ALLOWANCE_COUNTDOWN_LABEL = 'Available again in';

export interface AllowanceView {
  locked: boolean;
  /** Zero-padded HH:MM:SS remaining until the server reset. */
  countdown: string;
  /** Date and time of the reset in the visitor's timezone. */
  availableAt: string;
  /** Long name of that same timezone, such as "Bangladesh Standard Time". */
  timeZoneName: string;
}

export function formatClock(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function formatResetTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date);
  }
}

export function formatTimeZoneName(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      timeZone: zone,
      timeZoneName: 'long',
    }).formatToParts(date);
    return parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
  };
  try {
    return read(timeZone);
  } catch {
    try {
      return read('UTC');
    } catch {
      return '';
    }
  }
}

/**
 * The designed allowance sentence replaces the server's longer line.
 * A different denial, such as the contact directory, keeps its own sentence.
 */
export function allowanceDescription(serverMessage: string): string {
  const text = serverMessage.trim();
  if (!text || text === ALLOWANCE_SERVER_MESSAGE) return ALLOWANCE_DESCRIPTION;
  return text;
}

export function allowanceView(resetsAtIso: string, nowMs: number, timeZone: string): AllowanceView {
  const resetsAt = Date.parse(resetsAtIso);
  if (!Number.isFinite(resetsAt) || nowMs >= resetsAt) {
    return { locked: false, countdown: '', availableAt: '', timeZoneName: '' };
  }
  return {
    locked: true,
    countdown: formatClock(resetsAt - nowMs),
    availableAt: formatResetTime(resetsAtIso, timeZone),
    timeZoneName: formatTimeZoneName(resetsAtIso, timeZone),
  };
}

export function visitorTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
