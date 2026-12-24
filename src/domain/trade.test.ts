import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { describe, expect, it } from 'vitest';
import {
  PAccountSchema,
  PClientSchema,
  PPortfolioSchema,
  PSecuritySchema,
  PTransaction_Type as Type,
  PTransactionUnit_Type as Unit,
} from '../format/client_pb';
import { createConverter } from './rates';
import {
  buildTransaction,
  parseDecimal,
  tradableSecurities,
  tradeDefaults,
  tradeTotals,
  validateTrade,
  type TradeInput,
} from './trade';

const DAY = 20000;
const NOW = new Date('2026-12-24T13:45:12.000Z');
const SHARE = 100_000_000n;
const n = (text: string) => parseDecimal(text)!;

const eurAccount = create(PAccountSchema, { uuid: 'eur', name: 'EUR', currencyCode: 'EUR' });
const portfolio = create(PPortfolioSchema, { uuid: 'p', name: 'P', referenceAccount: 'eur' });
const eurSecurity = create(PSecuritySchema, { uuid: 's-eur', name: 'E', currencyCode: 'EUR' });
const usdSecurity = create(PSecuritySchema, { uuid: 's-usd', name: 'U', currencyCode: 'USD' });

const input = (changes: Partial<TradeInput> = {}): TradeInput => ({
  type: 'buy',
  portfolio,
  account: eurAccount,
  security: eurSecurity,
  day: DAY,
  shares: n('10'),
  price: n('104,50'),
  ...changes,
});
const forex = (changes: Partial<TradeInput> = {}) =>
  input({ security: usdSecurity, shares: n('2'), price: n('100'), exchangeRate: n('0.9365'), ...changes });

describe('parseDecimal', () => {
  it('reads a comma or a dot as the decimal separator, keeping the decimals as typed', () => {
    expect(parseDecimal('12,5')).toEqual({ unscaled: 125n, scale: 1 });
    expect(parseDecimal('12.5')).toEqual({ unscaled: 125n, scale: 1 });
    expect(parseDecimal('1.234')).toEqual({ unscaled: 1234n, scale: 3 });
    expect(parseDecimal('0,0200')).toEqual({ unscaled: 200n, scale: 4 });
    expect(parseDecimal('7')).toEqual({ unscaled: 7n, scale: 0 });
  });

  it.each(['1.234,5', '1,234.5', '1.2.3', '', '-1', '+1', '1e3', ' 1', '1 000', 'abc', ',', '12€'])(
    'rejects %j',
    (text) => expect(parseDecimal(text)).toBeNull(),
  );
});

describe('tradeTotals', () => {
  it('adds fees and taxes to a purchase and takes them from a sale', () => {
    expect(tradeTotals(input({ fees: n('5') }))).toEqual({ gross: 104500n, convertedGross: 104500n, total: 105000n });
    expect(tradeTotals(input({ fees: n('5'), taxes: n('20') })).total).toBe(107000n);
    expect(tradeTotals(input({ type: 'sell', fees: n('5'), taxes: n('20') })).total).toBe(102000n);
  });

  it('converts the gross value from the security currency into the account currency', () => {
    expect(tradeTotals(forex({ fees: n('1') }))).toEqual({ gross: 20000n, convertedGross: 18730n, total: 18830n });
  });

  it('ignores a rate when the currencies match', () => {
    expect(tradeTotals(input({ exchangeRate: n('2') })).convertedGross).toBe(104500n);
  });

  it('rounds the converted value to the nearest cent in both directions', () => {
    const converted = (rate: string) => tradeTotals(forex({ shares: n('1'), exchangeRate: n(rate) })).convertedGross;
    expect(converted('0.912345')).toBe(9123n);
    expect(converted('0.912367')).toBe(9124n);
  });

  it('rounds in floating point like the desktop', () => {
    // 1.005 is slightly below one hundred and a half cents as a double
    expect(tradeTotals(input({ shares: n('1'), price: n('1.005') })).gross).toBe(100n);
    expect(tradeTotals(input({ shares: n('0.5'), price: n('0.25') })).gross).toBe(13n);
    expect(tradeTotals(forex({ shares: n('1'), price: n('1'), exchangeRate: n('1.005') })).convertedGross).toBe(100n);
  });

  it('counts what is still missing as zero and never shows a negative total', () => {
    expect(tradeTotals(input({ shares: null, fees: n('5') }))).toEqual({ gross: 0n, convertedGross: 0n, total: 500n });
    expect(tradeTotals(forex({ exchangeRate: null })).convertedGross).toBe(0n);
    expect(tradeTotals(input({ type: 'sell', shares: n('1'), price: n('1'), fees: n('5') })).total).toBe(0n);
  });
});

describe('validateTrade', () => {
  const errors = (changes: Partial<TradeInput>, base = input) => validateTrade(base(changes), DAY);

  it('accepts complete purchases and sales, today and before', () => {
    expect(errors({})).toEqual([]);
    expect(errors({ type: 'sell', day: DAY - 1, fees: n('0'), taxes: n('0,5') })).toEqual([]);
    expect(errors({}, forex)).toEqual([]);
  });

  it('requires portfolio, account, security, day, shares and price', () => {
    expect(
      errors({ portfolio: undefined, account: undefined, security: undefined, day: NaN, shares: null, price: null }),
    ).toEqual(
      ['portfolio', 'account', 'security', 'day', 'shares', 'price'].map((field) => ({ field, code: 'required' })),
    );
    expect(errors({ day: undefined })).toEqual([{ field: 'day', code: 'required' }]);
  });

  it('rejects a day after today', () => {
    expect(errors({ day: DAY + 1 })).toEqual([{ field: 'day', code: 'future' }]);
  });

  it('wants positive shares, price and rate', () => {
    expect(errors({ shares: n('0') })).toEqual([{ field: 'shares', code: 'not-positive' }]);
    expect(errors({ price: n('0,00') })).toEqual([{ field: 'price', code: 'not-positive' }]);
    expect(errors({ exchangeRate: n('0') }, forex)).toEqual([{ field: 'exchangeRate', code: 'not-positive' }]);
  });

  it('requires a rate only when the currencies differ', () => {
    expect(errors({ exchangeRate: undefined }, forex)).toEqual([{ field: 'exchangeRate', code: 'required' }]);
    expect(errors({ exchangeRate: n('0') })).toEqual([]);
  });

  it('limits the decimals, not counting trailing zeros', () => {
    const tooMany = (field: string) => [{ field, code: 'too-many-decimals' }];
    expect(errors({ shares: n('1,12345678') })).toEqual([]);
    expect(errors({ shares: n('1,500000000') })).toEqual([]);
    expect(errors({ shares: n('1,123456789') })).toEqual(tooMany('shares'));
    expect(errors({ fees: n('1,23'), taxes: n('1,230') })).toEqual([]);
    expect(errors({ fees: n('1,234') })).toEqual(tooMany('fees'));
    expect(errors({ taxes: n('0,001') })).toEqual(tooMany('taxes'));
    expect(errors({ exchangeRate: n('0,9123456789') }, forex)).toEqual([]);
    expect(errors({ exchangeRate: n('0,91234567891') }, forex)).toEqual(tooMany('exchangeRate'));
  });

  it('rejects unreadable or negative fees and taxes', () => {
    expect(errors({ fees: null })).toEqual([{ field: 'fees', code: 'invalid' }]);
    expect(errors({ taxes: { unscaled: -1n, scale: 0 } })).toEqual([{ field: 'taxes', code: 'negative' }]);
  });

  it('wants a positive gross value, converted value and total', () => {
    const nothing = [{ field: 'total', code: 'not-positive' }];
    // fees would make the total positive although the shares are worth no cent
    expect(errors({ shares: n('0,00000001'), price: n('1'), fees: n('5') })).toEqual(nothing);
    expect(errors({ shares: n('1'), price: n('0,01'), exchangeRate: n('0,1'), fees: n('5') }, forex)).toEqual(nothing);
    expect(errors({ type: 'sell', shares: n('1'), price: n('5'), fees: n('5') })).toEqual(nothing);
    expect(errors({ type: 'sell', shares: n('1'), price: n('5'), taxes: n('6') })).toEqual(nothing);
  });
});

describe('buildTransaction', () => {
  it('records a purchase in the account currency at midnight, without optional fields', () => {
    const transaction = buildTransaction(input({ fees: n('5') }), NOW);
    expect(transaction).toMatchObject({
      type: Type.PURCHASE,
      portfolio: 'p',
      account: 'eur',
      security: 's-eur',
      shares: 10n * SHARE,
      amount: 105000n,
      currencyCode: 'EUR',
      date: { seconds: 1_728_000_000n, nanos: 0 },
      updatedAt: timestampFromDate(NOW),
      otherUpdatedAt: timestampFromDate(NOW),
    });
    expect(transaction.units).toMatchObject([{ type: Unit.FEE, amount: 500n, currencyCode: 'EUR' }]);
    expect(transaction.units).toHaveLength(1);
    for (const field of ['note', 'source', 'otherAccount', 'otherPortfolio', 'exDate'] as const)
      expect(transaction[field]).toBeUndefined();
  });

  it('gives every movement two different new identifiers', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const [first, second] = [buildTransaction(input(), NOW), buildTransaction(input(), NOW)];
    const ids = [first.uuid, first.otherUuid, second.uuid, second.otherUuid];
    for (const id of ids) expect(id).toMatch(uuid);
    expect(new Set(ids).size).toBe(4);
  });

  it('records a sale with fee and tax units and no gross value unit', () => {
    const transaction = buildTransaction(input({ type: 'sell', fees: n('5'), taxes: n('20') }), NOW);
    expect(transaction.type).toBe(Type.SALE);
    expect(transaction.amount).toBe(102000n);
    expect(transaction.units.map((unit) => [unit.type, unit.amount])).toEqual([
      [Unit.FEE, 500n],
      [Unit.TAX, 2000n],
    ]);
  });

  it('has no units for zero fees and taxes in one currency', () => {
    expect(buildTransaction(input({ fees: n('0'), taxes: n('0,00') }), NOW).units).toEqual([]);
  });

  it('adds the gross value unit when the currencies differ', () => {
    const transaction = buildTransaction(forex(), NOW);
    expect(transaction.currencyCode).toBe('EUR');
    expect(transaction.amount).toBe(18730n);
    expect(transaction.units).toHaveLength(1);
    expect(transaction.units[0]).toMatchObject({
      type: Unit.GROSS_VALUE,
      amount: 18730n,
      currencyCode: 'EUR',
      fxAmount: 20000n,
      fxCurrencyCode: 'USD',
      fxRateToBase: { scale: 4, precision: 4, value: new Uint8Array([0x24, 0x95]) },
    });
  });

  it.each([
    ['0,0127', 3, [0x7f]],
    ['0,0128', 3, [0x00, 0x80]],
    ['0,0200', 3, [0x00, 0xc8]],
    ['3,2768', 5, [0x00, 0x80, 0x00]],
    ['6,5535', 5, [0x00, 0xff, 0xff]],
    ['6,5536', 5, [0x01, 0x00, 0x00]],
  ])('encodes the rate %s like Java', (rate, precision, bytes) => {
    const unit = buildTransaction(forex({ exchangeRate: n(rate) }), NOW).units[0]!;
    expect(unit.fxRateToBase).toMatchObject({ scale: 4, precision, value: new Uint8Array(bytes) });
  });

  it('refuses an incomplete or worthless movement', () => {
    expect(() => buildTransaction(input({ shares: null }), NOW)).toThrow();
    expect(() => buildTransaction(input({ type: 'sell', fees: n('2000') }), NOW)).toThrow();
  });
});

describe('tradeDefaults', () => {
  const at = (day: number) => timestampFromDate(new Date(day * 86_400_000 + 10 * 3_600_000));
  const price = (day: number, close: bigint) => ({ date: BigInt(day), close });
  const trade = (type: Type, day: number, shares: bigint, changes = {}) => ({
    type,
    date: at(day),
    portfolio: 'p',
    account: 'eur',
    security: 's-usd',
    currencyCode: 'EUR',
    shares: shares * SHARE,
    amount: 1000n,
    ...changes,
  });
  const client = (
    init: { securities?: MessageInitShape<typeof PSecuritySchema>[]; transactions?: ReturnType<typeof trade>[] } = {},
  ) =>
    create(PClientSchema, {
      baseCurrency: 'EUR',
      accounts: [
        { uuid: 'eur', currencyCode: 'EUR' },
        { uuid: 'usd', currencyCode: 'USD' },
      ],
      portfolios: [{ uuid: 'p', referenceAccount: 'eur' }, { uuid: 'q' }],
      securities: [
        {
          uuid: 's-usd',
          currencyCode: 'USD',
          prices: [price(DAY - 2, 10_000_000_000n), price(DAY + 1, 12_000_000_000n)],
        },
      ],
      transactions: [
        trade(Type.PURCHASE, DAY - 5, 10n),
        trade(Type.SALE, DAY, 3n),
        trade(Type.PURCHASE, DAY + 1, 100n),
        trade(Type.PURCHASE, DAY - 5, 50n, { portfolio: 'q' }),
        trade(Type.PURCHASE, DAY - 5, 7n, { security: 's-other' }),
      ],
      ...init,
    });
  const converter = createConverter({ USD: [{ day: 1, rate: '1.25' }, { day: DAY + 1, rate: '2' }] }, 'EUR');
  const selection = { type: 'buy', portfolioUuid: 'p', securityUuid: 's-usd', day: DAY } as const;

  it('proposes the reference account, the price and the rate of the day and the shares held', () => {
    const defaults = tradeDefaults(client(), converter, selection);
    expect(defaults.account?.uuid).toBe('eur');
    expect(defaults.price).toEqual({ unscaled: 10_000_000_000n, scale: 8 });
    // 1 / 1.25, from the security currency into the account currency
    expect(defaults.exchangeRate).toEqual({ unscaled: 8_000_000_000n, scale: 10 });
    expect(defaults.shares).toBe(7n * SHARE);
  });

  it('proposes the rate stored in the file', () => {
    const securities = [
      { uuid: 's-usd', name: 'U', currencyCode: 'USD' },
      { uuid: 'x', name: 'EUR/USD', currencyCode: 'EUR', targetCurrencyCode: 'USD', prices: [price(DAY, 160_000_000n)] },
    ];
    const file = client({ securities });
    const rates = createConverter({ USD: [{ day: 1, rate: '1.25' }] }, 'EUR', file.securities);
    // 1 / 1.6
    expect(tradeDefaults(file, rates, selection).exchangeRate).toEqual({ unscaled: 6_250_000_000n, scale: 10 });
  });

  it('has no rate when the currencies match', () => {
    expect(tradeDefaults(client(), converter, { ...selection, accountUuid: 'usd' }).exchangeRate).toBeNull();
  });

  it('keeps the rate within the ten decimals that a movement accepts', () => {
    const securities = [{ uuid: 's-gbx', name: 'G', currencyCode: 'GBX' }];
    const pounds = createConverter({ GBP: [{ day: 1, rate: '1.09' }] }, 'EUR');
    const { exchangeRate } = tradeDefaults(client({ securities }), pounds, { ...selection, securityUuid: 's-gbx' });
    // 0.01 / 1.09 = 0.009174311927
    expect(exchangeRate).toEqual({ unscaled: 91743119n, scale: 10 });
  });

  it('leaves out what it cannot know', () => {
    const securities = [{ uuid: 's-usd', name: 'U', currencyCode: 'TWD' }];
    const unknown = tradeDefaults(client({ securities }), converter, selection);
    expect(unknown).toMatchObject({ price: null, exchangeRate: null });
    const without = tradeDefaults(client(), converter, { ...selection, portfolioUuid: 'q' });
    expect(without).toMatchObject({ account: undefined, exchangeRate: null });
  });

  it('takes the price of a sale from the last movement when the security has no prices', () => {
    const securities = [{ uuid: 's-usd', name: 'U', currencyCode: 'EUR' }];
    const transactions = [trade(Type.PURCHASE, DAY - 5, 10n, { amount: 25000n })];
    const unpriced = client({ securities, transactions });
    expect(tradeDefaults(unpriced, converter, { ...selection, type: 'sell' }).price).toEqual({
      unscaled: 2_500_000_000n,
      scale: 8,
    });
    expect(tradeDefaults(unpriced, converter, selection).price).toBeNull();
  });
});

describe('tradableSecurities', () => {
  it('lists the active securities with a currency and no target currency, by name', () => {
    const client = create(PClientSchema, {
      securities: [
        { uuid: '1', name: 'Zeta', currencyCode: 'EUR' },
        { uuid: '2', name: 'Índice', currencyCode: undefined },
        { uuid: '3', name: 'EUR/USD', currencyCode: 'EUR', targetCurrencyCode: 'USD' },
        { uuid: '4', name: 'Retirada', currencyCode: 'EUR', isRetired: true },
        { uuid: '5', name: 'Ñu', currencyCode: 'USD' },
        { uuid: '6', name: 'alfa', currencyCode: 'EUR' },
      ],
    });
    expect(tradableSecurities(client).map((security) => security.name)).toEqual(['alfa', 'Ñu', 'Zeta']);
  });
});
