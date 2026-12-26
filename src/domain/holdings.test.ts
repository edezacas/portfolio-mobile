import { readFileSync } from 'node:fs';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { beforeAll, describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type, PTransactionUnit_Type as Unit, type PClient } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { holdings } from './holdings';
import { createConverter } from './rates';

const json = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}`, 'utf8'));
const DAY = 20000;
const at = (day: number) => timestampFromDate(new Date(day * 86_400_000 + 10 * 3_600_000));
const price = (day: number, close: bigint) => ({ date: BigInt(day), close });
const SHARE = 100_000_000n;
const PRICE = 100_000_000n;
const eur = createConverter({ USD: [{ day: 1, rate: '2' }, { day: DAY, rate: '4' }] }, 'EUR');

type Client = MessageInitShape<typeof PClientSchema>;
const client = (init: Client) =>
  create(PClientSchema, {
    baseCurrency: 'EUR',
    accounts: [{ uuid: 'cash', name: 'Cash', currencyCode: 'EUR' }],
    portfolios: [
      { uuid: 'a', name: 'A' },
      { uuid: 'b', name: 'B' },
    ],
    ...init,
  });

describe('holdings', () => {
  it('lists positions per portfolio and accounts with a balance', () => {
    const result = holdings(
      client({
        accounts: [
          { uuid: 'cash', name: 'Cash', currencyCode: 'USD' },
          { uuid: 'empty', name: 'Empty', currencyCode: 'EUR' },
        ],
        portfolios: [
          { uuid: 'a', name: 'A' },
          { uuid: 'b', name: 'B' },
          { uuid: 'none', name: 'None' },
        ],
        securities: [
          { uuid: 's', name: 'Stock', currencyCode: 'USD', prices: [price(DAY - 3, 10n * PRICE)] },
          { uuid: 'sold', name: 'Sold', currencyCode: 'EUR', prices: [price(DAY - 1, PRICE)] },
        ],
        transactions: [
          { type: Type.DEPOSIT, account: 'cash', currencyCode: 'USD', amount: 4000n, date: at(DAY - 9) },
          { type: Type.INBOUND_DELIVERY, portfolio: 'a', security: 's', shares: 10n * SHARE, date: at(DAY - 9) },
          { type: Type.SECURITY_TRANSFER, portfolio: 'a', otherPortfolio: 'b', security: 's', shares: 4n * SHARE, date: at(DAY - 8) },
          { type: Type.INBOUND_DELIVERY, portfolio: 'a', security: 'sold', shares: SHARE, date: at(DAY - 9) },
          { type: Type.OUTBOUND_DELIVERY, portfolio: 'a', security: 'sold', shares: SHARE, date: at(DAY) },
          // after the day
          { type: Type.INBOUND_DELIVERY, portfolio: 'none', security: 's', shares: SHARE, date: at(DAY + 1) },
        ],
      }),
      eur,
      DAY,
    );

    const stock = { uuid: 's', name: 'Stock', price: 10n * PRICE, priceDay: DAY - 3, currency: 'USD' };
    expect(result).toEqual({
      portfolios: [
        { uuid: 'a', name: 'A', positions: [{ ...stock, shares: 6n * SHARE, value: 6000n, baseValue: 1500n }], subtotal: 1500n },
        { uuid: 'b', name: 'B', positions: [{ ...stock, shares: 4n * SHARE, value: 4000n, baseValue: 1000n }], subtotal: 1000n },
      ],
      accounts: [{ uuid: 'cash', name: 'Cash', currency: 'USD', balance: 4000n, baseValue: 1000n }],
      total: 3500n,
      pricesDay: DAY - 3,
    });
  });

  it('converts through the currency the desktop takes when two paths weigh the same', () => {
    const converter = createConverter(
      { HKD: [{ day: 1, rate: '9.1650' }], USD: [{ day: 1, rate: '1.1780' }] },
      'EUR',
      create(PClientSchema, {
        securities: [
          { currencyCode: 'HKD', targetCurrencyCode: 'TWD', prices: [price(DAY, (403n * PRICE) / 100n)] },
          { currencyCode: 'USD', targetCurrencyCode: 'TWD', prices: [price(DAY, (315n * PRICE) / 10n)] },
        ],
      }).securities,
    );
    const result = holdings(
      client({
        accounts: [{ uuid: 'cash', name: 'Cash', currencyCode: 'TWD' }],
        securities: [{ uuid: 's', currencyCode: 'TWD', prices: [price(DAY, 1490n * PRICE)] }],
        transactions: [
          { type: Type.DEPOSIT, account: 'cash', currencyCode: 'TWD', amount: 510_000_00n, date: at(DAY) },
          { type: Type.INBOUND_DELIVERY, portfolio: 'a', security: 's', shares: 1000n * SHARE, date: at(DAY) },
        ],
      }),
      converter,
      DAY,
    );

    // via USD; via HKD it would be 54149.25
    expect(result.total).toBe(53_898_19n);
  });

  it('values each security once over all portfolios in the total', () => {
    const result = holdings(
      client({
        securities: [{ uuid: 's', currencyCode: 'EUR', prices: [price(DAY, PRICE / 100n)] }],
        transactions: ['a', 'b'].map((portfolio) => ({
          type: Type.INBOUND_DELIVERY, portfolio, security: 's', shares: SHARE / 2n, date: at(DAY),
        })),
      }),
      eur,
      DAY,
    );
    expect(result.portfolios.map((p) => p.subtotal)).toEqual([1n, 1n]);
    expect(result.total).toBe(1n);
  });

  it('dates the prices with the most recent one', () => {
    const result = holdings(
      client({
        securities: [
          { uuid: 'old', currencyCode: 'EUR', prices: [price(DAY - 5, PRICE)] },
          { uuid: 'new', currencyCode: 'EUR', prices: [price(DAY - 2, PRICE)] },
        ],
        transactions: ['new', 'old'].map((security) => ({
          type: Type.INBOUND_DELIVERY, portfolio: 'a', security, shares: SHARE, date: at(DAY - 9),
        })),
      }),
      eur,
      DAY,
    );
    expect(result.pricesDay).toBe(DAY - 2);
    expect(holdings(client({}), eur, DAY).pricesDay).toBeUndefined();
  });

  describe('without any price', () => {
    const security = { uuid: 's', currencyCode: 'USD' };
    const only = (init: Client) => holdings(client({ securities: [security], ...init }), eur, DAY).portfolios[0]!.positions[0]!;
    const trade = { portfolio: 'a', account: 'cash', security: 's', shares: 2n * SHARE };

    it('takes the gross price of the last transaction, without fees and taxes', () => {
      const position = only({
        transactions: [
          { ...trade, type: Type.PURCHASE, currencyCode: 'USD', amount: 9999n, date: at(DAY - 5) },
          {
            ...trade, type: Type.PURCHASE, currencyCode: 'USD', amount: 2100n, date: at(DAY - 2),
            units: [
              { type: Unit.FEE, amount: 60n, currencyCode: 'USD' },
              { type: Unit.TAX, amount: 40n, currencyCode: 'USD' },
            ],
          },
        ],
      });
      expect(position).toMatchObject({ price: 10n * PRICE, priceDay: DAY - 2, value: 4000n });
    });

    it('takes the latest one by time of day, then by amount', () => {
      const buy = (amount: bigint, hour: number) => ({
        ...trade, type: Type.PURCHASE, currencyCode: 'USD', amount,
        date: timestampFromDate(new Date((DAY - 1) * 86_400_000 + hour * 3_600_000)),
      });
      expect(only({ transactions: [buy(1600n, 15), buy(2000n, 9)] }).price).toBe(8n * PRICE);
      expect(only({ transactions: [buy(2000n, 9), buy(1600n, 9)] }).price).toBe(10n * PRICE);
    });

    it('adds fees back on a sale', () => {
      const position = only({
        transactions: [
          { ...trade, type: Type.PURCHASE, shares: 3n * SHARE, currencyCode: 'USD', amount: 100n, date: at(DAY - 5) },
          {
            ...trade, type: Type.SALE, shares: SHARE, currencyCode: 'USD', amount: 900n, date: at(DAY - 1),
            units: [{ type: Unit.FEE, amount: 100n, currencyCode: 'USD' }],
          },
        ],
      });
      expect(position.price).toBe(10n * PRICE);
    });

    it('takes the amount in the security currency the transaction carries', () => {
      const position = only({
        transactions: [
          {
            ...trade, type: Type.PURCHASE, currencyCode: 'EUR', amount: 1000n, date: at(DAY - 2),
            units: [{ type: Unit.GROSS_VALUE, amount: 1000n, currencyCode: 'EUR', fxAmount: 1800n, fxCurrencyCode: 'USD' }],
          },
        ],
      });
      expect(position.price).toBe(9n * PRICE);
    });

    it('else converts at the date of the transaction', () => {
      const position = only({
        transactions: [{ ...trade, type: Type.PURCHASE, currencyCode: 'EUR', amount: 1000n, date: at(DAY - 2) }],
      });
      expect(position.price).toBe(10n * PRICE);
    });
  });

  describe('as the desktop computes them', () => {
    const fixture = json('multi.json');
    let multi: PClient;
    beforeAll(async () => {
      multi = (await openPortfolioFile(new Uint8Array(readFileSync('test/fixtures/multi.portfolio')), 'contraseña-ñ1')).client;
    });

    it.each([0, 1])('at date %i', (index) => {
      const { securities: _, ...expected } = fixture.holdings[index];
      const result = holdings(multi, createConverter(json('multi-rates.json'), 'EUR'), expected.day);

      expect({
        day: expected.day,
        portfolios: result.portfolios.map((portfolio) => ({
          uuid: portfolio.uuid,
          positions: portfolio.positions
            .map((p) => ({
              uuid: p.uuid,
              shares: Number(p.shares),
              price: Number(p.price),
              priceDay: p.priceDay,
              value: Number(p.value),
              baseValue: Number(p.baseValue),
            }))
            .sort((x, y) => x.uuid.localeCompare(y.uuid)),
          subtotal: Number(portfolio.subtotal),
        })),
        accounts: result.accounts.map((a) => ({ uuid: a.uuid, balance: Number(a.balance), baseValue: Number(a.baseValue) })),
        total: Number(result.total),
      }).toEqual(expected);
    });
  });
});

describe('holdings with the rates of the file', () => {
  it.each([0, 1])('on day %i of the desktop', async (index) => {
    const bytes = new Uint8Array(readFileSync('test/fixtures/fx.portfolio'));
    const { client } = await openPortfolioFile(bytes, 'contraseña-ñ1');
    const expected = json('fx.json').holdings[index];
    const result = holdings(client, createConverter(json('fx-rates.json'), 'EUR', client.securities), expected.day);

    expect(Number(result.total)).toBe(expected.total);
    expect(result.accounts.map((a) => [a.uuid, Number(a.balance), Number(a.baseValue)])).toEqual(
      expected.accounts.map((a: Record<string, unknown>) => [a.uuid, a.balance, a.baseValue]),
    );
    const positions = result.portfolios.map((portfolio) => ({
      uuid: portfolio.uuid,
      subtotal: Number(portfolio.subtotal),
      positions: portfolio.positions
        .map((p) => [p.uuid, Number(p.shares), Number(p.price), p.priceDay, Number(p.value), Number(p.baseValue)])
        .sort(),
    }));
    expect(positions).toEqual(
      expected.portfolios.map((portfolio: { uuid: string; subtotal: number; positions: Record<string, unknown>[] }) => ({
        uuid: portfolio.uuid,
        subtotal: portfolio.subtotal,
        positions: portfolio.positions.map((p) => [p.uuid, p.shares, p.price, p.priceDay, p.value, p.baseValue]).sort(),
      })),
    );
  });
});
