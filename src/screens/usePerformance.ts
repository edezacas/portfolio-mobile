import { useMemo } from 'react';
import { firstTransactionDay, performance, securityPerformance } from '../domain/performance';
import { periodStart, type Period } from '../domain/period';
import { priceHistory, securityGain } from '../domain/position';
import type { PClient, PSecurity } from '../format/client_pb';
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
  return useMemo(
    () =>
      securityPerformance(
        client,
        converter.with(currency),
        uuid,
        securityPeriodStart(client, period, today),
        today,
      ).accumulated.at(-1)!,
    [client, converter, period, uuid, currency, today],
  );
}

/** What a security of the file has earned over the same period, in the given currency. */
export function useSecurityGain({ client, converter }: OpenFile, period: Period, uuid: string, currency: string) {
  const today = todayDay();
  return useMemo(
    () => securityGain(client, converter.with(currency), uuid, securityPeriodStart(client, period, today), today),
    [client, converter, period, uuid, currency, today],
  );
}

/** The price of a security of the file on each day of the same period, in the given currency. */
export function useSecurityPrices({ client, converter }: OpenFile, period: Period, security: PSecurity, currency: string) {
  const today = todayDay();
  return useMemo(
    () => priceHistory(security, converter.with(currency), securityPeriodStart(client, period, today), today),
    [client, converter, period, security, currency, today],
  );
}

/** That of the whole file, which has transactions if it holds a security. */
const securityPeriodStart = (client: PClient, period: Period, today: number) =>
  periodStart(period, today, firstTransactionDay(client)!);
