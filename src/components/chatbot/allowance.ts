/**
 * Visitor-facing countdown for an application allowance denial.
 * The reset instant comes from the server. This module only formats it.
 */

export interface AllowanceView {
  locked: boolean;
  countdown: string;
  availableAt: string;
}

export function formatCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  // Seconds keep a short wait visibly alive. A wait of an hour or more
  // stays on the minute so the line does not change every second.
  if (hours === 0 && (seconds > 0 || parts.length === 0)) {
    parts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
  }
  return parts.join(' ');
}

export function formatResetTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date);
  }
}

export function allowanceView(resetsAtIso: string, nowMs: number, timeZone: string): AllowanceView {
  const resetsAt = Date.parse(resetsAtIso);
  if (!Number.isFinite(resetsAt) || nowMs >= resetsAt) {
    return { locked: false, countdown: '', availableAt: '' };
  }
  return {
    locked: true,
    countdown: `Back in ${formatCountdown(resetsAt - nowMs)}`,
    availableAt: `Ready at ${formatResetTime(resetsAtIso, timeZone)}`,
  };
}

export function visitorTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
