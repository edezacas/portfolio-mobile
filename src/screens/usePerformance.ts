import { useMemo } from 'react';
import { firstTransactionDay, performance, securityPerformance } from '../domain/performance';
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

/** The return of a security of the file over the same period, in the given currency. */
export function useSecurityReturn({ client, converter }: OpenFile, period: Period, uuid: string, currency: string) {
  const today = todayDay();
  return useMemo(() => {
    // a file with a security in it has transactions
    const start = periodStart(period, today, firstTransactionDay(client)!);
    return securityPerformance(client, converter.with(currency), uuid, start, today).accumulated.at(-1)!;
  }, [client, converter, period, uuid, currency, today]);
}
