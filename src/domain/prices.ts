import type { PSecurity } from '../format/client_pb';
import { divide } from './rates';

export interface Price {
  /** x1e8 */
  value: bigint;
  day: number;
}

type Quoted = Pick<PSecurity, 'prices' | 'latest'>;

export function historicPrices(security: Quoted): Price[] {
  return security.prices
    .map((price) => ({ value: price.close, day: Number(price.date) }))
    .sort((a, b) => a.day - b.day);
}

/** Those of every price, historic or `latest`. */
const priceDays = (security: Quoted) =>
  [...security.prices, ...(security.latest ? [security.latest] : [])].map((price) => Number(price.date));

/** Infinity without prices. */
export const firstPriceDay = (security: Quoted) =>
  priceDays(security).reduce((first, day) => Math.min(first, day), Infinity);

/** The day of the newest price, historic or `latest`, up to `day`. */
export function lastPriceDay(security: PSecurity, day: number): number | undefined {
  const days = priceDays(security).filter((priced) => priced <= day);
  return days.length ? days.reduce((last, priced) => Math.max(last, priced)) : undefined;
}

/** The price of a security on a day; cheap when asked for ascending days. */
export function priceCursor(security: Quoted): (day: number) => Price {
  const prices = historicPrices(security);
  const latest = security.latest && { value: security.latest.close, day: Number(security.latest.date) };
  const last = prices.at(-1);
  let index = 0;

  return (day) => {
    if (latest && (!last || (day >= latest.day && latest.day >= last.day))) return latest;
    if (!last) return { value: 0n, day };
    if (index > 0 && prices[index]!.day > day) index = 0;
    while (index + 1 < prices.length && prices[index + 1]!.day <= day) index++;
    return prices[index]!;
  };
}

export function roundSignificant(value: bigint, digits: number): bigint {
  const excess = (value < 0n ? -value : value).toString().length - digits;
  if (excess <= 0) return value;
  const unit = 10n ** BigInt(excess);
  return divide(value, unit, 'up') * unit;
}

/** Cents of `shares` (x1e8) at `price` (x1e8), rounded in two steps like the desktop. */
export function marketValue(shares: bigint, price: bigint): bigint {
  return divide(roundSignificant(shares * price, 10), 10n ** 14n, 'up');
}
