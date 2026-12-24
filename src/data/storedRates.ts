import type { EcbRates } from '../domain/rates';

/** One entry per file: the path follows. */
export const RATES_KEY_PREFIX = 'portfolio.rates:';

/** The downloaded ECB rates of the currencies `asked`. */
export interface Rates {
  ecb: EcbRates;
  asked: string[];
}

export function loadRates(path: string): Rates | undefined {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RATES_KEY_PREFIX + path) ?? 'null');
    const { ecb, asked } = (stored ?? {}) as { ecb?: unknown; asked?: unknown };
    if (!Array.isArray(asked) || !asked.every((currency) => typeof currency === 'string')) return undefined;
    if (typeof ecb !== 'object' || ecb === null) return undefined;
    return {
      asked,
      ecb: Object.fromEntries(Object.entries(ecb).map(([currency, series]) => [currency, decode(series)])),
    };
  } catch {
    return undefined;
  }
}

/** If they do not fit, whatever was stored before stays. */
export function storeRates(path: string, { asked, ecb }: Rates): void {
  try {
    const compact = Object.fromEntries(Object.entries(ecb).map(([currency, series]) => [currency, encode(series)]));
    localStorage.setItem(RATES_KEY_PREFIX + path, JSON.stringify({ asked, ecb: compact }));
  } catch {
    // they are only there to show the file sooner
  }
}

/**
 * A whole history has thousands of days: each is stored as the days since the previous one, the first since the
 * epoch, and its rate.
 */
function encode(series: EcbRates[string]): string {
  return series.map(({ day, rate }, index) => `${day - (series[index - 1]?.day ?? 0)}:${rate}`).join(' ');
}

/** Throws on anything that `encode` does not write. */
function decode(series: unknown): EcbRates[string] {
  let day = 0;
  return (series as string).split(' ').map((entry) => {
    const [, days, rate] = /^(\d+):(\d+(?:\.\d+)?)$/.exec(entry) ?? [];
    // a rate of 0 would make its inverse divide by zero
    if (!(Number(rate) > 0)) throw new Error('not stored rates');
    day += Number(days);
    return { day, rate: rate! };
  });
}

export function forgetRates(path: string): void {
  localStorage.removeItem(RATES_KEY_PREFIX + path);
}
