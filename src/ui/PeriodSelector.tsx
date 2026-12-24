import type { Period } from '../domain/period';

const PERIODS: [Period, string][] = [
  ['1M', '1M'],
  ['6M', '6M'],
  ['YTD', 'Este año'],
  ['1A', '1A'],
  ['3A', '3A'],
  ['ALL', 'Todo'],
];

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
