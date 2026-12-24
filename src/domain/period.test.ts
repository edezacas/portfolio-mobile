import { describe, expect, it } from 'vitest';
import { periodStart, type Period } from './period';

const day = (iso: string) => Date.parse(iso) / 86_400_000;
const iso = (epochDay: number) => new Date(epochDay * 86_400_000).toISOString().slice(0, 10);
const start = (period: Period, today: string, first = '2000-01-10') =>
  iso(periodStart(period, day(today), day(first)));

describe('periodStart', () => {
  it.each<[Period, string, string]>([
    ['1M', '2025-12-24', '2025-11-24'],
    ['1M', '2025-03-31', '2025-02-28'],
    ['1M', '2024-03-31', '2024-02-29'],
    ['1M', '2025-01-15', '2024-12-15'],
    ['6M', '2025-08-31', '2025-02-28'],
    ['6M', '2025-03-15', '2024-09-15'],
    ['YTD', '2025-12-24', '2024-12-31'],
    ['YTD', '2025-01-01', '2024-12-31'],
    ['1A', '2025-12-24', '2024-12-24'],
    ['1A', '2028-02-29', '2027-02-28'],
    ['3A', '2028-02-29', '2025-02-28'],
    ['ALL', '2025-12-24', '2000-01-09'],
  ])('%s seen on %s starts on %s', (period, today, expected) => {
    expect(start(period, today)).toBe(expected);
  });

  it.each<Period>(['1M', '6M', 'YTD', '1A', '3A', 'ALL'])(
    'does not start %s before the day before the first transaction',
    (period) => {
      expect(start(period, '2025-12-24', '2025-12-20')).toBe('2025-12-19');
    },
  );

  it('does not start after today when the first transaction is in the future', () => {
    expect(start('1A', '2025-12-24', '2026-02-01')).toBe('2025-12-24');
  });
});
