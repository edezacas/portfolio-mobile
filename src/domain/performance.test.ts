import { readFileSync } from 'node:fs';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { beforeAll, describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type, PTransactionUnit_Type as Unit, type PClient } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { holdings } from './holdings';
import { firstTransactionDay, performance, securityPerformance } from './performance';
import { createConverter } from './rates';

const json = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}`, 'utf8'));
const DAY = 20000;
const at = (day: number) => timestampFromDate(new Date(day * 86_400_000 + 23 * 3_600_000));
const price = (day: number, close: bigint) => ({ date: BigInt(day), close });
const SHARE = 100_000_000n;
const PRICE = 100_000_000n;
const eur = createConverter({ USD: [{ day: 1, rate: '2' }] }, 'EUR');

type Client = MessageInitShape<typeof PClientSchema>;
type Transaction = NonNullable<Client['transactions']>[number];
const client = (init: Client) =>
  create(PClientSchema, {
    baseCurrency: 'EUR',
    accounts: [
      { uuid: 'cash', currencyCode: 'EUR' },
      { uuid: 'other', currencyCode: 'USD' },
    ],
    portfolios: [{ uuid: 'a' }, { uuid: 'b' }],
    ...init,
  });
const cash = (type: Type, day: number, amount: bigint, rest: Partial<Transaction> = {}) =>
  ({ type, account: 'cash', currencyCode: 'EUR', amount, date: at(day), ...rest }) as Transaction;

describe('performance', () => {
  it('reports the gain in cash, not the value', () => {
    const result = performance(
      client({
        securities: [{ uuid: 's', currencyCode: 'EUR', prices: [price(DAY, 100n * PRICE), price(DAY + 1, 110n * PRICE)] }],
        transactions: [
          cash(Type.DEPOSIT, DAY, 100_000n),
          cash(Type.PURCHASE, DAY, 100_000n, { portfolio: 'a', security: 's', shares: 10n * SHARE }),
          cash(Type.DEPOSIT, DAY + 2, 50_000n),
        ],
      }),
      eur,
      DAY,
      DAY + 2,
    );
    expect(result.days).toEqual([DAY, DAY + 1, DAY + 2]);
    expect(result.totals).toEqual([100_000n, 110_000n, 160_000n]);
    expect(result.cash).toEqual([0n, 10_000n, 10_000n]);
    expect(result.accumulated[1]).toBeCloseTo(0.1, 12);
    expect(result.accumulated[2]).toBeCloseTo(0.1, 12);
  });

  it('ignores the flows of the first day and yields 0 when there was nothing to grow', () => {
    const result = performance(
      client({ transactions: [cash(Type.DEPOSIT, DAY, 100n), cash(Type.REMOVAL, DAY + 1, 100n)] }),
      eur,
      DAY - 1,
      DAY + 1,
    );
    expect(result.accumulated).toEqual([0, 0, 0]);
    expect(result.cash).toEqual([0n, 0n, 0n]);
    expect(performance(client({ transactions: [cash(Type.DEPOSIT, DAY, 100n)] }), eur, DAY, DAY + 1).cash).toEqual([0n, 0n]);
  });

  it('counts deliveries and removals as external flows, converted', () => {
    const result = performance(
      client({
        securities: [{ uuid: 's', currencyCode: 'USD', prices: [price(DAY, 10n * PRICE)] }],
        transactions: [
          cash(Type.DEPOSIT, DAY, 1000n),
          cash(Type.INBOUND_DELIVERY, DAY + 1, 2000n, { portfolio: 'a', security: 's', shares: 4n * SHARE, currencyCode: 'USD' }),
          cash(Type.OUTBOUND_DELIVERY, DAY + 2, 500n, { portfolio: 'a', security: 's', shares: SHARE, currencyCode: 'USD' }),
          cash(Type.REMOVAL, DAY + 3, 200n),
        ],
      }),
      eur,
      DAY,
      DAY + 3,
    );
    expect(result.totals).toEqual([1000n, 3000n, 2500n, 2300n]);
    // (3000 + 0) / (1000 + 1000) - 1, then (2500 + 250) / 3000 - 1
    expect(result.accumulated[1]).toBeCloseTo(0.5, 12);
    expect(result.accumulated[2]).toBeCloseTo(1.5 * (2750 / 3000) - 1, 12);
    expect(result.accumulated[3]).toBeCloseTo(result.accumulated[2]!, 12);
    expect(result.cash).toEqual([0n, 1000n, 750n, 750n]);
  });

  it.each([
    [Type.DEPOSIT, 100n],
    [Type.INTEREST, 100n],
    [Type.DIVIDEND, 100n],
    [Type.TAX_REFUND, 100n],
    [Type.FEE_REFUND, 100n],
    [Type.SALE, 100n],
    [Type.REMOVAL, -100n],
    [Type.INTEREST_CHARGE, -100n],
    [Type.TAX, -100n],
    [Type.FEE, -100n],
    [Type.PURCHASE, -100n],
  ])('moves the balance for type %i by %i', (type, change) => {
    // purchases and sales name a security; without shares it has no value of its own
    const transaction = cash(type, DAY + 1, 100n, { portfolio: 'a', security: 's' });
    const transactions = [cash(Type.DEPOSIT, DAY, 1000n), transaction];
    const result = performance(client({ securities: [{ uuid: 's' }], transactions }), eur, DAY, DAY + 1);
    expect(result.totals[1]).toBe(1000n + change);
    expect(result.cash[1]).toBe(type === Type.DEPOSIT || type === Type.REMOVAL ? 0n : change);
  });

  it('moves a cash transfer to the other account, with the amount received when it differs', () => {
    const transfer = (units: Transaction['units']) =>
      performance(
        client({ transactions: [cash(Type.DEPOSIT, DAY, 1000n), cash(Type.CASH_TRANSFER, DAY + 1, 100n, { otherAccount: 'other', units })] }),
        eur,
        DAY,
        DAY + 1,
      ).totals[1];
    expect(transfer([])).toBe(950n);
    expect(transfer([{ type: Unit.GROSS_VALUE, amount: 100n, currencyCode: 'EUR', fxAmount: 300n, fxCurrencyCode: 'USD' }])).toBe(1050n);
  });

  it('adds up the shares of all portfolios before valuing them', () => {
    const result = performance(
      client({
        securities: [{ uuid: 's', currencyCode: 'EUR', prices: [price(DAY, PRICE / 100n)] }],
        transactions: ['a', 'b'].map((portfolio) => cash(Type.INBOUND_DELIVERY, DAY, 0n, { portfolio, security: 's', shares: SHARE / 2n })),
      }),
      eur,
      DAY,
      DAY,
    );
    expect(result.totals).toEqual([1n]);
  });

  it('finds the day of the first transaction', () => {
    const transactions = [cash(Type.DEPOSIT, DAY, 1n), cash(Type.DEPOSIT, DAY - 4, 1n)];
    expect(firstTransactionDay(client({ transactions }))).toBe(DAY - 4);
    expect(firstTransactionDay(client({}))).toBeUndefined();
  });

  describe('with the rates of the file, as the desktop computes it', () => {
    const fixture = json('fx.json');

    it.each([0, 1, 2])('over interval %i', async (index) => {
      const bytes = new Uint8Array(readFileSync('test/fixtures/fx.portfolio'));
      const { client: fx } = await openPortfolioFile(bytes, 'contraseña-ñ1');
      const expected = fixture.intervals[index];
      const result = performance(fx, createConverter(json('fx-rates.json'), 'EUR', fx.securities), expected.start, expected.end);

      expect(result.totals.map(Number)).toEqual(expected.totals);
      expect(result.cash.map(Number)).toEqual(expected.cash);
      expect(result.accumulated).toHaveLength(expected.accumulated.length);
      result.accumulated.forEach((value, i) => expect(Math.abs(value - expected.accumulated[i])).toBeLessThan(1e-9));
    });
  });

  describe('as the desktop computes it', () => {
    const fixture = json('multi.json');
    const converter = createConverter(json('multi-rates.json'), 'EUR');
    let multi: PClient;
    beforeAll(async () => {
      multi = (await openPortfolioFile(new Uint8Array(readFileSync('test/fixtures/multi.portfolio')), 'contraseña-ñ1')).client;
    });

    it.each([0, 1, 2])('over interval %i', (index) => {
      const expected = fixture.intervals[index];
      const result = performance(multi, converter, expected.start, expected.end);

      expect(result.days).toEqual(expected.days);
      expect(result.totals.map(Number)).toEqual(expected.totals);
      expect(result.cash.map(Number)).toEqual(expected.cash);
      expect(result.accumulated).toHaveLength(expected.accumulated.length);
      result.accumulated.forEach((value, i) => expect(Math.abs(value - expected.accumulated[i])).toBeLessThan(1e-9));
    });

    it('matches the total of the holdings on every day', () => {
      const expected = fixture.intervals[0];
      expect(expected.days.map((day: number) => Number(holdings(multi, converter, day).total))).toEqual(expected.totals);
    });
  });
});

describe('securityPerformance', () => {
  it.each(['multi', 'fx'])('returns what the desktop does, in both currencies, in %s', async (name) => {
    const { client: file } = await openPortfolioFile(new Uint8Array(readFileSync(`test/fixtures/${name}.portfolio`)), 'contraseña-ñ1');
    const converter = createConverter(json(`${name}-rates.json`), 'EUR', file.securities);

    for (const { start, end, securities } of json(`${name}.json`).intervals) {
      for (const [uuid, returns] of Object.entries<Record<string, { accumulated: number }>>(securities)) {
        for (const [currency, expected] of Object.entries(returns)) {
          const { accumulated } = securityPerformance(file, converter.with(currency), uuid, start, end);
          expect(accumulated.at(-1), `${uuid} in ${currency} from ${start} to ${end}`).toBeCloseTo(expected.accumulated, 9);
        }
      }
    }
  });
});
