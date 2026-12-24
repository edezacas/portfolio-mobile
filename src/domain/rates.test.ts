import { readFileSync } from 'node:fs';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import {
  createConverter,
  CURRENCY_ORDER,
  ecbRequest,
  missingRate,
  publishedUntil,
  requiredCurrencies,
  UnsupportedCurrencyError,
  type EcbRates,
  type Rate,
} from './rates';

const ecb: EcbRates = {
  USD: [
    { day: 100, rate: '1.5' },
    { day: 101, rate: '1.51' },
    { day: 104, rate: '1.1' },
  ],
  GBP: [{ day: 100, rate: '0.8' }],
};

describe('rates', () => {
  it('uses the rate of the day, else the previous one, else the first one', () => {
    const toUsd = createConverter(ecb, 'USD');
    expect(toUsd.convert(101, 'EUR', 1000n)).toBe(1510n);
    expect(toUsd.convert(103, 'EUR', 1000n)).toBe(1510n);
    expect(toUsd.convert(104, 'EUR', 1000n)).toBe(1100n);
    expect(toUsd.convert(50, 'EUR', 1000n)).toBe(1500n);
  });

  it('leaves amounts in the term currency untouched', () => {
    expect(createConverter({}, 'EUR').convert(100, 'EUR', 123n)).toBe(123n);
  });

  it('rounds ties toward zero, also for negative amounts', () => {
    const toUsd = createConverter(ecb, 'USD');
    expect(toUsd.convert(100, 'EUR', 3n)).toBe(4n);
    expect(toUsd.convert(100, 'EUR', -3n)).toBe(-4n);
    expect(toUsd.convert(100, 'EUR', 1n)).toBe(1n);
    expect(toUsd.convert(101, 'EUR', 1n)).toBe(2n);
    expect(toUsd.convert(101, 'EUR', -1n)).toBe(-2n);
  });

  it('inverts with 10 decimals, ties toward zero', () => {
    expect(createConverter(ecb, 'EUR').rate(104, 'USD')).toEqual({ unscaled: 9090909091n, scale: 10 });
    // 1/2048 = 0.00048828125
    const tie = createConverter({ USD: [{ day: 1, rate: '2048' }] }, 'EUR');
    expect(tie.rate(1, 'USD')).toEqual({ unscaled: 4882812n, scale: 10 });
  });

  it('chains through EUR without rounding in between', () => {
    const toGbp = createConverter({ USD: [{ day: 1, rate: '3' }], GBP: [{ day: 1, rate: '0.9' }] }, 'GBP');
    // 5 * 0.3333333333 * 0.9 = 1.4999999999; rounding in EUR first would give 2
    expect(toGbp.convert(1, 'USD', 5n)).toBe(1n);
  });

  it('treats the minor units as a hundredth of their currency', () => {
    const toEur = createConverter({ ...ecb, ILS: [{ day: 100, rate: '4' }], ZAR: [{ day: 100, rate: '20' }] }, 'EUR');
    expect(toEur.convert(100, 'GBX', 10000n)).toBe(125n);
    expect(toEur.convert(100, 'ILA', 10000n)).toBe(25n);
    expect(toEur.convert(100, 'ZAC', 10000n)).toBe(5n);
    expect(createConverter({}, 'GBP').convert(100, 'GBX', 1000n)).toBe(10n);
    expect(createConverter({}, 'GBX').convert(100, 'GBP', 10n)).toBe(1000n);
    expect(toEur.with('GBX').convert(100, 'EUR', 100n)).toBe(8000n);
    expect(toEur.with('GBX').termCurrency).toBe('GBX');
  });

  it('never assumes a rate for a currency without series', () => {
    const toEur = createConverter(ecb, 'EUR');
    expect(() => toEur.convert(100, 'CHF', 100n)).toThrow(UnsupportedCurrencyError);
    expect(() => toEur.rate(100, 'CHF')).toThrow('CHF');
    expect(() => createConverter(ecb, 'CHF').convert(100, 'EUR', 100n)).toThrow('CHF');
    expect(() => createConverter({ USD: [] }, 'EUR').convert(100, 'USD', 100n)).toThrow('USD');
  });

  it('needs a rate for the currencies of the transactions and what they touch; the rest are optional', () => {
    const client = create(PClientSchema, {
      baseCurrency: 'CHF',
      accounts: [
        { uuid: 'from', currencyCode: 'USD' },
        { uuid: 'to', currencyCode: 'DKK' },
        { uuid: 'idle', currencyCode: 'THB' },
        { uuid: 'euro', currencyCode: 'EUR' },
      ],
      securities: [
        { uuid: 'held', currencyCode: 'GBX' },
        { uuid: 'watched', currencyCode: 'ILA' },
        { uuid: 'pound', currencyCode: 'GBP' },
        { uuid: 'rand', currencyCode: 'ZAC' },
        { uuid: 'index' },
      ],
      transactions: [
        {
          type: Type.CASH_TRANSFER,
          account: 'from',
          otherAccount: 'to',
          security: 'held',
          currencyCode: 'SEK',
          units: [{ currencyCode: 'PLN', fxCurrencyCode: 'NOK' }],
        },
      ],
    });
    const { needed, optional } = requiredCurrencies(client);
    // the base currency needs none
    expect(needed.sort()).toEqual(['DKK', 'GBX', 'NOK', 'PLN', 'SEK', 'USD']);
    expect(optional.sort()).toEqual(['EUR', 'GBP', 'ILA', 'THB', 'ZAC']);
  });

  it('tells which currency a converter cannot value', () => {
    const toEur = createConverter(ecb, 'EUR');
    expect(missingRate(toEur, 'TWD')).toBe('TWD');
    expect(missingRate(toEur, 'ILA')).toBe('ILS');
    expect(missingRate(toEur, 'GBX')).toBeUndefined();
    expect(missingRate(toEur, 'EUR')).toBeUndefined();
    // an index has none
    expect(missingRate(toEur, '')).toBeUndefined();
    expect(missingRate(toEur, undefined)).toBeUndefined();
  });
});

const PRICE = 100_000_000;
type Security = MessageInitShape<typeof PClientSchema>['securities'];
const quoted = (days: [number, number][]) => days.map(([date, value]) => ({ date: BigInt(date), close: BigInt(Math.round(value * PRICE)) }));
/** A security that the desktop reads as the rates from `currencyCode` to `targetCurrencyCode`. */
const series = (currencyCode: string, targetCurrencyCode: string, ...days: [number, number][]) => ({
  currencyCode,
  targetCurrencyCode,
  prices: quoted(days),
});
const securities = (...list: NonNullable<Security>) => create(PClientSchema, { securities: list }).securities;

/** As a plain number, to compare digit by digit whatever the scale. */
function plain({ unscaled, scale }: Rate) {
  const digits = unscaled.toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  return `${digits.slice(0, point)}.${digits.slice(point)}`.replace(/\.?0*$/, '');
}

describe('rates stored in the file', () => {
  const rates: EcbRates = { USD: [{ day: 1, rate: '2' }], CHF: [{ day: 1, rate: '0.5' }] };
  const eurUsd = series('EUR', 'USD', [10, 1.25]);
  const usdTwd = series('USD', 'TWD', [10, 32]);
  const rate = (from: string, to: string, day: number, ...list: NonNullable<Security>) =>
    plain(createConverter(rates, to, securities(...list)).rate(day, from));

  it('come before those of the ECB, also inverted', () => {
    expect(rate('EUR', 'USD', 10, eurUsd)).toBe('1.25');
    expect(rate('USD', 'EUR', 10, eurUsd)).toBe('0.8');
  });

  it('chain with each other and with the ECB, by the lightest path', () => {
    // TWD to USD by the security (3) and on to EUR by the ECB (4)
    expect(rate('TWD', 'EUR', 10, usdTwd)).toBe('0.015625');
    // with both, neither step is the ECB's
    expect(rate('TWD', 'EUR', 10, usdTwd, eurUsd)).toBe('0.025');
    // two securities (2) before one series of the ECB (2) would be a tie: the ECB was there first
    expect(rate('EUR', 'USD', 10, series('EUR', 'JPY', [1, 100]), series('JPY', 'USD', [1, 0.03]))).toBe('2');
    // and the first of two securities of the same pair stays
    expect(rate('EUR', 'USD', 10, eurUsd, series('EUR', 'USD', [10, 3]))).toBe('1.25');
  });

  it('are searched from the nearest currency on, whatever the order of the desktop', () => {
    // FJD is the first of the order and ZAC the last: through ZAC, FJD is at 2, and directly, inverted, at 3
    const list = [
      series('FJD', 'TWD', [1, 4]),
      series('TWD', 'ZAC', [1, 2]),
      series('ZAC', 'FJD', [1, 3]),
      series('FJD', 'EUR', [1, 5]),
    ];
    expect(rate('TWD', 'EUR', 1, ...list)).toBe('30');
  });

  it('are inverted with 10 decimals before they are multiplied', () => {
    // 0.3333333333 squared, not 1/9
    expect(rate('TWD', 'EUR', 10, series('EUR', 'USD', [1, 3]), series('USD', 'TWD', [1, 3]))).toBe(
      '0.11111111108888888889',
    );
  });

  it('take the price of the day, `latest` included', () => {
    const withLatest = { ...series('EUR', 'USD', [10, 1.6]), latest: quoted([[20, 1.25]])[0] };
    expect(rate('USD', 'EUR', 19, withLatest)).toBe('0.625');
    expect(rate('USD', 'EUR', 20, withLatest)).toBe('0.8');
  });

  it('keep the same path on every day, also before the first price', () => {
    expect(rate('USD', 'EUR', 5, eurUsd)).toBe('0.8');
  });

  it('count also when their security is retired', () => {
    expect(rate('USD', 'EUR', 10, { ...eurUsd, isRetired: true })).toBe('0.8');
  });

  it.each([
    ['no prices', []],
    ['only prices of 0', [[10, 0]] as [number, number][]],
  ])('leave the next path to a security with %s', (_, days) => {
    expect(rate('USD', 'EUR', 10, series('EUR', 'USD', ...days))).toBe('0.5');
  });

  it('ignore a price of 0 among others', () => {
    expect(rate('USD', 'EUR', 20, series('EUR', 'USD', [10, 1.25], [20, 0]))).toBe('0.8');
    expect(rate('USD', 'EUR', 20, { ...eurUsd, latest: quoted([[20, 0]])[0] })).toBe('0.8');
  });

  it('choose the price of the day among all of them, and again without the zeros only if it is 0', () => {
    // `latest` is older than the price of 0 that follows it, so the desktop does not use it before that day
    const dinar = {
      ...series('EUR', 'KWD', [19980, 0.858], [20010, 0]),
      latest: quoted([[19998, 0.757]])[0],
    };
    expect(rate('EUR', 'KWD', 20000, dinar)).toBe('0.858');
    expect(rate('EUR', 'KWD', 20010, dinar)).toBe('0.757');
  });

  it('take `latest` when the whole history is 0', () => {
    const dinar = { ...series('EUR', 'USD', [20010, 0]), latest: quoted([[19998, 0.757]])[0] };
    expect(rate('EUR', 'USD', 20010, dinar)).toBe('0.757');
  });

  it('serve the other converters made from this one', () => {
    const toEur = createConverter(rates, 'EUR', securities(eurUsd));
    expect(plain(toEur.with('USD').rate(10, 'EUR'))).toBe('1.25');
  });

  it('are those of the day and the term asked, whatever was asked before', () => {
    const toEur = createConverter(rates, 'EUR', securities(series('EUR', 'USD', [10, 1.25], [20, 1.6])));
    const toUsd = toEur.with('USD');
    expect(plain(toEur.rate(10, 'CHF'))).toBe('2');
    // 1 / 0.5 € and then 1.25 US$
    expect(plain(toUsd.rate(10, 'CHF'))).toBe('2.5');
    expect(plain(toEur.rate(10, 'CHF'))).toBe('2');
    expect(plain(toUsd.rate(20, 'CHF'))).toBe('3.2');
    expect(plain(toUsd.rate(10, 'CHF'))).toBe('2.5');
  });

  it('come with the fixed rates of the desktop', () => {
    expect(rate('USD', 'AED', 10)).toBe('3.6725');
    expect(rate('EUR', 'DEM', 10)).toBe('1.95583');
    // 1/3.6725 and 1/2, each with 10 decimals
    expect(rate('AED', 'EUR', 10)).toBe('0.1361470388');
    expect(() => createConverter({}, 'EUR').rate(10, 'AED')).toThrow('No hay tipo de cambio para AED');
  });

  it('neither start at nor go through a currency the desktop does not know', () => {
    const toXyz = series('TWD', 'XYZ', [10, 2]);
    const fromXyz = series('XYZ', 'EUR', [10, 3]);
    const toEur = createConverter(rates, 'EUR', securities(toXyz, fromXyz));
    expect(() => toEur.rate(10, 'XYZ')).toThrow('No hay tipo de cambio para XYZ');
    expect(() => toEur.rate(10, 'TWD')).toThrow('No hay tipo de cambio para TWD');
    // but a path may end there, as on the desktop
    expect(rate('EUR', 'XYZ', 10, series('EUR', 'XYZ', [10, 4]))).toBe('4');
  });

  it('are never 1 for lack of a path', () => {
    const toEur = createConverter(rates, 'EUR', securities(usdTwd));
    expect(() => toEur.rate(10, 'SEK')).toThrow(UnsupportedCurrencyError);
    expect(missingRate(toEur, 'TWD')).toBeUndefined();
    expect(() => createConverter(rates, 'SEK', securities(usdTwd)).rate(10, 'TWD')).toThrow('SEK');
  });
});

describe('what is asked to the ECB', () => {
  const request = (
    { baseCurrency = 'EUR', used = [] as string[], unused = [] as string[] },
    ...list: NonNullable<Security>
  ) => {
    const result = ecbRequest(
      create(PClientSchema, {
        baseCurrency,
        accounts: [...used.map((currencyCode) => ({ uuid: `used-${currencyCode}`, currencyCode })), ...unused.map((currencyCode) => ({ currencyCode }))],
        securities: list,
        transactions: used.map((currencyCode) => ({ account: `used-${currencyCode}`, currencyCode })),
      }),
    );
    return { currencies: result.currencies.sort(), essential: result.essential };
  };

  it('is what the paths of the file use, intermediate currencies included', () => {
    expect(request({ used: ['AED'] })).toEqual({ currencies: ['USD'], essential: true });
    expect(request({ used: ['TWD'] }, series('USD', 'TWD', [1, 32]))).toEqual({ currencies: ['USD'], essential: true });
    expect(request({ baseCurrency: 'CHF', used: ['EUR'] })).toEqual({ currencies: ['CHF'], essential: true });
  });

  it('is nothing when the file or the fixed rates have it all, or nobody does', () => {
    const nothing = { currencies: [], essential: false };
    expect(request({ used: ['USD'] }, series('EUR', 'USD', [1, 1.25]))).toEqual(nothing);
    expect(request({ used: ['TWD'] })).toEqual(nothing);
    expect(request({ baseCurrency: 'GBP', used: ['GBX'] })).toEqual(nothing);
  });

  it('covers the paths between currencies of the file, not only those to its base', () => {
    // to GBP the dollar goes by the security, but from EUR to USD the ECB is shorter
    const usdGbp = series('USD', 'GBP', [1, 0.8]);
    expect(request({ baseCurrency: 'GBP', used: ['EUR', 'USD'] }, usdGbp)).toEqual({
      currencies: ['GBP', 'USD'],
      essential: true,
    });
  });

  it('leaves out the currencies of the ECB that the desktop does not know', () => {
    for (const currency of ['CYP', 'MTL', 'ROL', 'SIT', 'SKK', 'TRL']) {
      expect(request({ used: [currency] })).toEqual({ currencies: [], essential: false });
    }
  });

  it('can be done without when only what nothing uses needs it', () => {
    expect(request({ unused: ['USD'] })).toEqual({ currencies: ['USD'], essential: false });
  });
});

describe('rates as the desktop chooses them', () => {
  const json = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}`, 'utf8'));

  it('gives every rate digit by digit', async () => {
    const bytes = new Uint8Array(readFileSync('test/fixtures/fx.portfolio'));
    const { client } = await openPortfolioFile(bytes, 'contraseña-ñ1');
    const converter = createConverter(json('fx-rates.json'), 'EUR', client.securities);
    const expected: { from: string; to: string; day: number; rate: string }[] = json('fx.json').rates;

    const found = expected.map((entry) => ({ ...entry, rate: plain(converter.with(entry.to).rate(entry.day, entry.from)) }));
    expect(found).toEqual(expected);
  });
});

describe('paths of the same weight', () => {
  interface Case {
    name: string;
    ecb: Record<string, string>;
    /** [from, to, price] */
    securities: [string, string, string][];
    from: string;
    to: string;
    rate: string;
  }
  const oracle: { order: string[]; day: number; cases: Case[] } = JSON.parse(
    readFileSync('test/fixtures/paths.json', 'utf8'),
  );

  it('are searched in the order of the desktop', () => {
    expect(CURRENCY_ORDER).toEqual(oracle.order);
  });

  it.each(oracle.cases)('take the one of the desktop: $name, $securities', (entry) => {
    const ecbRates = Object.fromEntries(
      Object.entries(entry.ecb).map(([currency, rate]) => [currency, [{ day: oracle.day, rate }]]),
    );
    const list = entry.securities.map(([from, to, price]) => series(from, to, [oracle.day, Number(price)]));
    const converter = createConverter(ecbRates, entry.to, securities(...list));
    expect(plain(converter.rate(oracle.day, entry.from))).toBe(entry.rate);
  });
});

describe('publishedUntil', () => {
  const until = (...lastDays: number[]) =>
    publishedUntil(Object.fromEntries(lastDays.map((day, index) => [`C${index}`, [{ day: 1, rate: '1' }, { day, rate: '1' }]])));

  it('is the oldest of the last days', () => expect(until(100, 98, 99)).toBe(98));

  it('ignores a currency more than ten days behind the newest one, which is no longer published', () => {
    expect(until(100, 90)).toBe(90);
    expect(until(100, 89)).toBe(100);
    expect(until(19356, 20445)).toBe(20445);
  });

  it('is nothing without rates', () => expect(publishedUntil({})).toBeUndefined());
});
