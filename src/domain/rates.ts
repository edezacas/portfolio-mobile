import type { PClient, PSecurity } from '../format/client_pb';
import { priceCursor } from './prices';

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

/** Far longer than any gap between the publications of a currency that is still published. */
const DISCONTINUED_AFTER_DAYS = 10;

/**
 * The day up to which every currency still published has rates. One whose last rate is well behind that of the
 * newest one no longer is, and does not count. Undefined without rates.
 */
export function publishedUntil(ecb: EcbRates): number | undefined {
  const last = Object.values(ecb).flatMap((series) => series.slice(-1).map((entry) => entry.day));
  const newest = Math.max(...last);
  return last.length ? Math.min(...last.filter((day) => day >= newest - DISCONTINUED_AFTER_DAYS)) : undefined;
}

export class UnsupportedCurrencyError extends Error {
  constructor(readonly currency: string) {
    super(`No hay tipo de cambio para ${currency}`);
    this.name = 'UnsupportedCurrencyError';
  }
}

/** The names under which the ECB has the currencies quoted in hundredths. */
const MINOR_UNITS: Record<string, string> = { GBX: 'GBP', ILA: 'ILS', ZAC: 'ZAR' };
const ecbName = (currency: string) => MINOR_UNITS[currency] ?? currency;

/** Those of the history that the desktop downloads; the ECB's API also has remains of others. */
const ECB_CURRENCIES = (
  'AUD BGN BRL CAD CHF CNY CZK DKK EEK GBP HKD HRK HUF IDR ILS INR ISK JPY KRW LTL LVL MXN MYR NOK NZD ' +
  'PHP PLN RON RUB SEK SGD THB TRY USD ZAR'
).split(' ');

/**
 * The currencies the desktop knows, in the order of the hash set in which it looks for the next one to visit: among
 * paths of the same weight, that order decides. Taken from the desktop in English (US).
 */
export const CURRENCY_ORDER = (
  'FJD MXN STD LVL SCR CDF BBD GTQ CLP HNL UGX ZAR TND STN SLE CUC BSD SLL SDG IQD CUP GMD TWD RSD DOP KMF MYR FKP ' +
  'XOF GEL UYU MAD CVE TOP OMR AZN PGK KES SEK BTN UAH GNF MZN ERN SVC ARS QAR IRR NLG THB UZS XPF CNY MRU BDT LYD ' +
  'BMD BUK KWD PHP RUB PYG ISK JMD BEF ESP COP MKD USD DZD PAB SGD ETB VED KGS SOS VEF VUV LAK BND ZMK XAF ILA LRD ' +
  'CHF ATS HRK ITL DJF ALL VES ZMW TZS VND AUD ILS GHS GYD KPW KHR BOB MDL IDR KYD AMD BWP SHP TRY LBP TJS JOD AED ' +
  'RWF HKD EUR LSL DKK CAD BGN MMK EEK NOK SYP ZWG MUR ZWL GIP RON LKR NGN CZK IEP CRC PKR GRD XCD HTG ANG XCG BHD ' +
  'PTE KZT SZL SRD LTL SAR TTD YER MVR AFN INR AWG NPR KRW MNT JPY AOA PLN GBP SBD BYN HUF BYR GBX LUF BIF MWK MGA ' +
  'FIM BZD DEM BAM MOP EGP NAD SSP NIO PEN WST NZD TMT FRF BRL ZAC'
).split(' ');

/** The fixed rates of the desktop, as [from, to, rate]. */
const FIXED_RATES: [string, string, string][] = [
  ['EUR', 'ATS', '13.7603'],
  ['EUR', 'BEF', '40.3399'],
  ['EUR', 'DEM', '1.95583'],
  ['EUR', 'ESP', '166.386'],
  ['EUR', 'FIM', '5.94573'],
  ['EUR', 'FRF', '6.55957'],
  ['EUR', 'GRD', '340.75'],
  ['EUR', 'IEP', '0.787564'],
  ['EUR', 'ITL', '1936.27'],
  ['EUR', 'LUF', '40.3399'],
  ['EUR', 'NLG', '2.20371'],
  ['EUR', 'PTE', '200.482'],
  ['USD', 'AED', '3.6725'],
  ['GBX', 'GBP', '0.01'],
  ['ILA', 'ILS', '0.01'],
  ['ZAC', 'ZAR', '0.01'],
];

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

/** One step from a currency into another. */
interface Step {
  from: string;
  to: string;
  weight: number;
  /** the currency whose ECB rates this step reads */
  ecb?: string;
  rate(day: number): Rate;
}

/**
 * Every step there is, in the desktop's order (ECB, fixed, securities of the file), each followed by its inverse,
 * which is heavier.
 */
function steps(ecb: [string, Step['rate']][], securities: PSecurity[]): Step[] {
  const direct: Step[] = [
    ...ecb.map(([currency, rate]) => ({ from: 'EUR', to: currency, weight: 2, ecb: currency, rate })),
    ...FIXED_RATES.map(([from, to, value]) => {
      const fixed = parseDecimal(value);
      return { from, to, weight: 2, rate: () => fixed };
    }),
    ...securities.flatMap((security) => {
      const { currencyCode: from, targetCurrencyCode: to, latest } = security;
      const prices = security.prices.filter((price) => price.close !== 0n);
      const newest = latest?.close ? latest : undefined;
      // one without prices, for instance just created, must not stand in the way of another path
      if (!from || !to || (prices.length === 0 && !newest)) return [];
      const desktop = priceCursor(security);
      const quoted = priceCursor({ prices, latest: newest });
      // where the desktop's price is 0 it takes a rate of 1: then the price is chosen again without the zeros
      const value = (day: number) => desktop(day).value || quoted(day).value;
      return [{ from, to, weight: 1, rate: (day: number) => ({ unscaled: value(day), scale: 8 }) }];
    }),
  ];
  return direct.flatMap((step) => [
    step,
    {
      from: step.to,
      to: step.from,
      weight: step.weight + 2,
      ecb: step.ecb,
      rate: (day: number) => {
        const { unscaled, scale } = step.rate(day);
        return { unscaled: divide(10n ** BigInt(10 + scale), unscaled, 'down'), scale: 10 };
      },
    },
  ]);
}

/** The lightest path from a currency to every other one it reaches, as the desktop picks it. */
function pathsFrom(all: Step[], source: string): Map<string, Step[]> {
  const paths = new Map<string, Step[]>([[source, []]]);
  const weights = new Map([[source, 0]]);
  const visited = new Set<string>();
  for (;;) {
    let node: string | undefined;
    // only the currencies the desktop knows are visited, and of the nearest ones the first in its order
    for (const currency of CURRENCY_ORDER) {
      const weight = weights.get(currency);
      if (weight === undefined || visited.has(currency)) continue;
      if (node === undefined || weight < weights.get(node)!) node = currency;
    }
    if (node === undefined) return paths;
    visited.add(node);
    for (const step of all) {
      if (step.from !== node || visited.has(step.to)) continue;
      const weight = weights.get(node)! + step.weight;
      // only a strictly lighter path replaces the one found first
      if (weight < (weights.get(step.to) ?? Infinity)) {
        weights.set(step.to, weight);
        paths.set(step.to, [...paths.get(node)!, step]);
      }
    }
  }
}

/** `securities` are those of the file: the ones with a target currency are exchange rates. */
export function createConverter(ecb: EcbRates, termCurrency: string, securities: PSecurity[] = []): Converter {
  const series = Object.entries(ecb).flatMap(([currency, entries]): [string, Step['rate']][] => {
    if (entries.length === 0) return [];
    let parsed: { day: number; rate: Rate }[] | undefined;
    /** The rate of the day, else of the previous one, else the first one. */
    const lookup = (day: number) => {
      parsed ??= entries.map((entry) => ({ day: entry.day, rate: parseDecimal(entry.rate) }));
      let low = 0;
      let high = parsed.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (parsed[middle]!.day <= day) low = middle;
        else high = middle - 1;
      }
      return parsed[low]!.rate;
    };
    return [[currency, lookup]];
  });
  const all = steps(series, securities);
  const found = new Map<string, Map<string, Step[]>>();

  function paths(currency: string) {
    let from = found.get(currency);
    if (!from) found.set(currency, (from = pathsFrom(all, currency)));
    return from;
  }

  function converterTo(term: string): Converter {
    // every security of a currency asks for the same rate, and valuations go day by day: the last one is enough
    const last = new Map<string, { day: number; rate: Rate }>();

    /** The exact product of the steps of the path, which is the same on every day. */
    function rate(day: number, currency: string): Rate {
      if (currency === term) return { unscaled: 1n, scale: 0 };
      const known = last.get(currency);
      if (known?.day === day) return known.rate;

      const path = paths(currency).get(term);
      if (!path) {
        throw new UnsupportedCurrencyError(ecbName(paths(currency).has('EUR') ? term : currency));
      }
      let unscaled = 1n;
      let scale = 0;
      for (const step of path) {
        const next = step.rate(day);
        unscaled *= next.unscaled;
        scale += next.scale;
      }
      const found = { unscaled, scale };
      last.set(currency, { day, rate: found });
      return found;
    }

    const converter: Converter = {
      termCurrency: term,
      rate,
      convert(day, currency, amount) {
        if (currency === term) return amount;
        if (amount === 0n) return 0n;
        const { unscaled, scale } = rate(day, currency);
        return divide(amount * unscaled, 10n ** BigInt(scale), 'down');
      },
      with: (other) => (other === term ? converter : converterTo(other)),
    };
    return converter;
  }
  return converterTo(termCurrency);
}

function parseDecimal(value: string): Rate {
  const [integer, fraction = ''] = value.split('.');
  return { unscaled: BigInt(integer + fraction), scale: fraction.length };
}

/**
 * The currencies of a file that need a rate into its base currency. It cannot be valued without the `needed` ones:
 * those of the transactions and those of the accounts and securities in them. The `optional` ones are of what
 * nothing uses yet.
 */
export function requiredCurrencies(client: PClient): { needed: string[]; optional: string[] } {
  const used = new Set(
    client.transactions.flatMap((transaction) => [transaction.account, transaction.otherAccount, transaction.security]),
  );
  const all = [...client.accounts, ...client.securities];
  const others = (currencies: (string | undefined)[]) =>
    [...new Set(currencies)].filter(
      (currency): currency is string => !!currency && currency !== client.baseCurrency,
    );
  const needed = others([
    ...all.filter((item) => used.has(item.uuid)).map((item) => item.currencyCode),
    ...client.transactions.flatMap((transaction) => [
      transaction.currencyCode,
      ...transaction.units.flatMap((unit) => [unit.currencyCode, unit.fxCurrencyCode]),
    ]),
  ]);
  const optional = others(all.map((item) => item.currencyCode)).filter((currency) => !needed.includes(currency));
  return { needed, optional };
}

/**
 * The ECB currencies that some path between two currencies of the file reads, since movements are also converted
 * between currencies other than the base one. `essential` if the needed ones cannot be valued as the desktop does
 * without them.
 */
export function ecbRequest(client: PClient): { currencies: string[]; essential: boolean } {
  const { needed, optional } = requiredCurrencies(client);
  // only which steps exist matters here, not their rates
  const all = steps(
    ECB_CURRENCIES.map((currency) => [currency, () => ({ unscaled: 1n, scale: 0 })]),
    client.securities,
  );
  const inFile = [client.baseCurrency, ...needed, ...optional];
  const currencies = new Set<string>();
  let essential = false;
  for (const from of inFile) {
    const paths = pathsFrom(all, from);
    for (const to of inFile) {
      for (const { ecb } of paths.get(to) ?? []) {
        if (!ecb) continue;
        currencies.add(ecb);
        essential ||= to === client.baseCurrency && needed.includes(from);
      }
    }
  }
  return { currencies: [...currencies], essential };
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
