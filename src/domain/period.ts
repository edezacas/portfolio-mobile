export type Period = '1M' | '6M' | 'YTD' | '1A' | '3A' | 'ALL';

const DAY_MS = 86_400_000;
const MONTHS = { '1M': 1, '6M': 6, '1A': 12, '3A': 36 };

/** The first day of the period that ends today, never before the day preceding the first transaction. */
export function periodStart(period: Period, today: number, firstDay: number): number {
  const earliest = firstDay - 1;
  const start = period === 'ALL' ? earliest : period === 'YTD' ? endOfLastYear(today) : monthsBefore(today, MONTHS[period]);
  return Math.min(today, Math.max(start, earliest));
}

const endOfLastYear = (day: number) => Date.UTC(new Date(day * DAY_MS).getUTCFullYear() - 1, 11, 31) / DAY_MS;

/** The same day of an earlier month, or its last day when that month is shorter. */
function monthsBefore(day: number, months: number): number {
  const date = new Date(day * DAY_MS);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), lastOfMonth)) / DAY_MS;
}
