import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { createConverter, missingRate, requiredCurrencies, UnsupportedCurrencyError, type EcbRates } from './rates';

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

  it('needs the currencies of the base, the transactions and what they touch; the rest are optional', () => {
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
    expect(needed.sort()).toEqual(['CHF', 'DKK', 'GBP', 'NOK', 'PLN', 'SEK', 'USD']);
    expect(optional.sort()).toEqual(['ILS', 'THB', 'ZAR']);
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
