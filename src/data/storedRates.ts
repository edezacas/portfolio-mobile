import type { EcbRates } from '../domain/rates';

/** One entry per file: the path follows. */
export const RATES_KEY_PREFIX = 'portfolio.rates:';

/** The downloaded ECB rates of the currencies `asked`, from `from` (epoch day) on. */
export interface Rates {
  ecb: EcbRates;
  asked: string[];
  from: number;
}

export function loadRates(path: string): Rates | undefined {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RATES_KEY_PREFIX + path) ?? 'null');
    return isRates(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** If they do not fit, whatever was stored before stays. */
export function storeRates(path: string, rates: Rates): void {
  try {
    localStorage.setItem(RATES_KEY_PREFIX + path, JSON.stringify(rates));
  } catch {
    // they are only there to show the file sooner
  }
}

export function forgetRates(path: string): void {
  localStorage.removeItem(RATES_KEY_PREFIX + path);
}

function isRates(value: unknown): value is Rates {
  const { ecb, asked, from } = (value ?? {}) as Partial<Rates>;
  return (
    Array.isArray(asked) &&
    asked.every((currency) => typeof currency === 'string') &&
    Number.isInteger(from) &&
    typeof ecb === 'object' &&
    ecb !== null &&
    Object.values(ecb).every(
      (series) =>
        Array.isArray(series) &&
        series.every(
          (entry) =>
            Number.isInteger(entry?.day) &&
            typeof entry.rate === 'string' &&
            /^\d+(\.\d+)?$/.test(entry.rate) &&
            Number(entry.rate) > 0,
        ),
    )
  );
}
