import type { PClient } from '../format/client_pb';

/** Units of each currency for 1 EUR, ascending by epoch day. */
export type EcbRates = Record<string, { day: number; rate: string }[]>;

export interface Rate {
  unscaled: bigint;
  scale: number;
}

export interface Converter {
  termCurrency: string;
  convert(day: number, currency: string, amount: bigint): bigint;
  rate(day: number, currency: string): Rate;
  with(termCurrency: string): Converter;
}

export class UnsupportedCurrencyError extends Error {
  constructor(readonly currency: string) {
    super(`No hay tipo de cambio para ${currency}`);
    this.name = 'UnsupportedCurrencyError';
  }
}

/** Currencies quoted in hundredths of an ECB currency. */
const MINOR_UNITS: Record<string, string> = { GBX: 'GBP', ILA: 'ILS', ZAC: 'ZAR' };

export type TieRule = 'up' | 'down' | 'even';

/** Integer division by a positive divisor; ties go away from zero ('up'), toward it ('down') or to even. */
export function divide(dividend: bigint, divisor: bigint, ties: TieRule): bigint {
  const quotient = dividend / divisor;
  const remainder = dividend % divisor;
  const twice = 2n * (remainder < 0n ? -remainder : remainder);
  const tieAway = ties === 'up' || (ties === 'even' && quotient % 2n !== 0n);
  if (twice < divisor || (twice === divisor && !tieAway)) return quotient;
  return dividend < 0n ? quotient - 1n : quotient + 1n;
}

export function createConverter(ecb: EcbRates, termCurrency: string): Converter {
  const cache = new Map<string, { day: number; rate: Rate }[]>();

  /** The EUR->currency rate of the day, else of the previous one, else the first one. */
  function lookup(currency: string, day: number): Rate {
    let series = cache.get(currency);
    if (!series) {
      series = (ecb[currency] ?? []).map((entry) => ({ day: entry.day, rate: parseDecimal(entry.rate) }));
      cache.set(currency, series);
    }
    if (series.length === 0) throw new UnsupportedCurrencyError(currency);

    let low = 0;
    let high = series.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (series[middle]!.day <= day) low = middle;
      else high = middle - 1;
    }
    return series[low]!.rate;
  }

  function rate(day: number, currency: string): Rate {
    if (currency === termCurrency) return { unscaled: 1n, scale: 0 };

    const from = MINOR_UNITS[currency] ?? currency;
    const to = MINOR_UNITS[termCurrency] ?? termCurrency;
    let unscaled = 1n;
    let scale = from === currency ? 0 : 2;
    if (from !== to) {
      if (from !== 'EUR') {
        const inverse = lookup(from, day);
        unscaled = divide(10n ** BigInt(10 + inverse.scale), inverse.unscaled, 'down');
        scale += 10;
      }
      if (to !== 'EUR') {
        const direct = lookup(to, day);
        unscaled *= direct.unscaled;
        scale += direct.scale;
      }
    }
    if (to !== termCurrency) unscaled *= 100n;
    return { unscaled, scale };
  }

  const converter: Converter = {
    termCurrency,
    rate,
    convert(day, currency, amount) {
      if (currency === termCurrency) return amount;
      if (amount === 0n) return 0n;
      const { unscaled, scale } = rate(day, currency);
      return divide(amount * unscaled, 10n ** BigInt(scale), 'down');
    },
    with: (other) => (other === termCurrency ? converter : createConverter(ecb, other)),
  };
  return converter;
}

function parseDecimal(value: string): Rate {
  const [integer, fraction = ''] = value.split('.');
  return { unscaled: BigInt(integer + fraction), scale: fraction.length };
}

/**
 * The ECB currencies of a file. It cannot be valued without the `needed` ones: the base currency, those of the
 * transactions and those of the accounts and securities in them. The `optional` ones are of what nothing uses yet.
 */
export function requiredCurrencies(client: PClient): { needed: string[]; optional: string[] } {
  const used = new Set(
    client.transactions.flatMap((transaction) => [transaction.account, transaction.otherAccount, transaction.security]),
  );
  const all = [...client.accounts, ...client.securities];
  const needed = ecbCurrencies([
    client.baseCurrency,
    ...all.filter((item) => used.has(item.uuid)).map((item) => item.currencyCode),
    ...client.transactions.flatMap((transaction) => [
      transaction.currencyCode,
      ...transaction.units.flatMap((unit) => [unit.currencyCode, unit.fxCurrencyCode]),
    ]),
  ]);
  const optional = ecbCurrencies(all.map((item) => item.currencyCode)).filter((currency) => !needed.includes(currency));
  return { needed, optional };
}

/** As the ECB names them, without repetitions and without the euro, which needs no rate. */
function ecbCurrencies(currencies: (string | undefined)[]): string[] {
  const names = new Set(currencies.map((currency) => (currency ? (MINOR_UNITS[currency] ?? currency) : 'EUR')));
  names.delete('EUR');
  return [...names];
}

/** The currency that keeps the converter from valuing `currency`, if any. */
export function missingRate(converter: Converter, currency: string | undefined): string | undefined {
  if (!currency) return undefined;
  try {
    converter.rate(0, currency);
  } catch (error) {
    if (error instanceof UnsupportedCurrencyError) return error.currency;
    throw error;
  }
  return undefined;
}
