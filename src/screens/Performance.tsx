import { useMemo } from 'react';
import { holdings } from '../domain/holdings';
import { firstTransactionDay, performance } from '../domain/performance';
import { periodStart, type Period } from '../domain/period';
import { formatDay, formatPercent, formatSignedMoney, todayDay } from '../ui/formatters';
import { LineChart } from '../ui/LineChart';
import { PeriodSelector } from '../ui/PeriodSelector';
import type { OpenFile, ScreenProps } from '../usePortfolioFiles';

export const NO_TRANSACTIONS = 'Este fichero todavía no tiene operaciones.';

/** The performance of the file over the period that ends today; undefined without transactions. */
export function usePerformance({ client, converter }: OpenFile, period: Period) {
  const today = todayDay();
  return useMemo(() => {
    const first = firstTransactionDay(client);
    if (first === undefined) return undefined;
    return performance(client, converter, periodStart(period, today, first), today);
  }, [client, converter, period, today]);
}

/** The date of the prices that value the file today, as in the holdings; undefined with nothing held. */
export function usePricesDay({ client, converter }: OpenFile) {
  const today = todayDay();
  return useMemo(() => holdings(client, converter, today).pricesDay, [client, converter, today]);
}

export function PerformanceScreen({ file, period, onPeriod }: ScreenProps) {
  const result = usePerformance(file, period);
  const pricesDay = usePricesDay(file);
  if (!result) return <p>{NO_TRANSACTIONS}</p>;

  const currency = file.client.baseCurrency;
  const money = (cents: number, decimals?: number) => formatSignedMoney(BigInt(Math.round(cents)), currency, decimals);

  return (
    <>
      <PeriodSelector period={period} onPeriod={onPeriod} />
      {pricesDay !== undefined && (
        <div className="summary">
          <p className="secondary">Precios a {formatDay(pricesDay)}</p>
        </div>
      )}
      <section aria-labelledby="accumulated">
        <header className="heading">
          <h2 id="accumulated">Rentabilidad (%)</h2>
        </header>
        <div className="card panel">
          <p className="total" data-testid="figure">
            {formatPercent(result.accumulated.at(-1)!)}
          </p>
          <LineChart
            label="Rentabilidad (%)"
            series={[{ name: 'Rentabilidad', color: 'var(--series-1)', days: result.days, values: result.accumulated }]}
            format={formatPercent}
            formatTick={(value) => formatPercent(value, 0)}
            unit={0.01}
          />
        </div>
      </section>
      <section aria-labelledby="cash">
        <header className="heading">
          <h2 id="cash">Ganancia ({currency})</h2>
        </header>
        <div className="card panel">
          <p className="total" data-testid="figure">
            {formatSignedMoney(result.cash.at(-1)!, currency)}
          </p>
          <p className="secondary">Ganancia del periodo, sin ingresos ni retiradas; no es el valor de la cartera.</p>
          <LineChart
            label={`Ganancia (${currency})`}
            series={[{ name: 'Ganancia', color: 'var(--series-1)', days: result.days, values: result.cash.map(Number) }]}
            format={money}
            formatTick={(value) => money(value, 0)}
            unit={1000}
          />
        </div>
      </section>
    </>
  );
}
