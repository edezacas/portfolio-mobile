import type { Period } from '../domain/period';

const PERIODS: [Period, string][] = [
  ['1M', '1M'],
  ['6M', '6M'],
  ['YTD', 'Este año'],
  ['1A', '1A'],
  ['3A', '3A'],
  ['ALL', 'Todo'],
];

/** What each one is called next to a figure. */
export const DURING: Record<Period, string> = {
  '1M': 'en el último mes',
  '6M': 'en los últimos 6 meses',
  YTD: 'este año',
  '1A': 'en el último año',
  '3A': 'en los últimos 3 años',
  ALL: 'desde el principio',
};

export function PeriodSelector({ period, onPeriod }: { period: Period; onPeriod(period: Period): void }) {
  return (
    <div role="group" aria-label="Periodo" className="periods">
      {PERIODS.map(([id, label]) => (
        <button key={id} type="button" aria-pressed={id === period} onClick={() => onPeriod(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}
