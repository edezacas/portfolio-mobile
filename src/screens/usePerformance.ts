import { useMemo } from 'react';
import { firstTransactionDay, performance } from '../domain/performance';
import { periodStart, type Period } from '../domain/period';
import { todayDay } from '../ui/formatters';
import type { OpenFile } from '../usePortfolioFiles';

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
