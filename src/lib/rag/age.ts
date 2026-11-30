/**
 * Completed-years age from a calendar date of birth.
 *
 * The birthdate is stored as year/month/day, never as a Date. A date-only
 * string such as "2001-03-31" is parsed as those three numbers. It is not
 * passed to Date.parse, which would treat it as UTC midnight and can move
 * the calendar day in timezones behind UTC.
 *
 * "Today" is the calendar date of a request instant in Asia/Dhaka. The
 * portfolio describes a person who studies and works in Dhaka, and Vercel
 * runs in UTC. Using the server's local getters would turn the age over at
 * 06:00 in Dhaka instead of at local midnight. Bangladesh does not observe
 * daylight saving time, so Asia/Dhaka is a fixed UTC+6 offset.
 *
 * A 29 February birthday is treated as reached on 1 March in non-leap years,
 * because that calendar has no 29 February. The comparison is the same
 * month/day test used for every other birthday.
 */

export const PORTFOLIO_TIME_ZONE = 'Asia/Dhaka';

export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month < 1 || month > 12) return 0;
  return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month] ?? 0;
}

export function isValidCalendarDate(value: CalendarDate): boolean {
  if (!Number.isInteger(value.year) || !Number.isInteger(value.month) || !Number.isInteger(value.day)) {
    return false;
  }
  if (value.year < 1 || value.year > 9999) return false;
  const maxDay = daysInMonth(value.year, value.month);
  return value.day >= 1 && value.day <= maxDay;
}

/**
 * Accept a { year, month, day } object or a YYYY-MM-DD string.
 * Anything else, including a UTC datetime string, is rejected.
 */
export function parseCalendarDate(value: unknown): CalendarDate | null {
  if (typeof value === 'string') {
    const match = DATE_ONLY.exec(value.trim());
    if (!match) return null;
    return acceptNumbers(Number(match[1]), Number(match[2]), Number(match[3]));
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const year = record['year'];
  const month = record['month'];
  const day = record['day'];
  if (typeof year !== 'number' || typeof month !== 'number' || typeof day !== 'number') return null;
  return acceptNumbers(year, month, day);
}

function acceptNumbers(year: number, month: number, day: number): CalendarDate | null {
  const date = { year, month, day };
  return isValidCalendarDate(date) ? date : null;
}

export function formatCalendarDate(date: CalendarDate): string {
  const month = MONTHS[date.month - 1];
  if (!month || !isValidCalendarDate(date)) return '';
  return `${date.day} ${month} ${date.year}`;
}

export function calendarDateInTimeZone(instant: Date, timeZone: string): CalendarDate | null {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) return null;

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(instant);
  } catch {
    return null;
  }

  const year = partNumber(parts, 'year');
  const month = partNumber(parts, 'month');
  const day = partNumber(parts, 'day');
  if (year == null || month == null || day == null) return null;
  return acceptNumbers(year, month, day);
}

function partNumber(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): number | null {
  const raw = parts.find((part) => part.type === type)?.value;
  if (!raw || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

function isBefore(left: CalendarDate, right: CalendarDate): boolean {
  if (left.year !== right.year) return left.year < right.year;
  if (left.month !== right.month) return left.month < right.month;
  return left.day < right.day;
}

/**
 * Completed years from birth to today. Returns null when either date is
 * invalid or today is before the birthdate.
 */
export function calculateAge(birth: CalendarDate, today: CalendarDate): number | null {
  if (!isValidCalendarDate(birth) || !isValidCalendarDate(today)) return null;
  if (isBefore(today, birth)) return null;

  let age = today.year - birth.year;
  const birthdayReached =
    today.month > birth.month || (today.month === birth.month && today.day >= birth.day);
  if (!birthdayReached) age -= 1;
  return age;
}

export function ageAtInstant(
  birth: CalendarDate,
  instant: Date,
  timeZone = PORTFOLIO_TIME_ZONE,
): number | null {
  const today = calendarDateInTimeZone(instant, timeZone);
  if (!today) return null;
  return calculateAge(birth, today);
}
