import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { historicPrices, priceCursor } from './prices';
import { parseChart, quoteRequests, withQuotes } from './quotes';

const day = (date: string) => Date.parse(date) / 86_400_000;
const TODAY = day('2026-12-24');

/** What Yahoo answered for SAN.MC on 2026-12-24, without the fields nobody reads. */
const SANTANDER = {
  meta: { currency: 'EUR', regularMarketTime: 1798117438, exchangeTimezoneName: 'Europe/Madrid', regularMarketPrice: 10.74 },
  timestamp: [1797580800, 1797840000, 1797926400, 1798012800, 1798099200],
  indicators: {
    quote: [{ close: [10.251999855041504, 10.430000305175781, 10.539999961853027, 10.633999824523926, 10.739999771118164] }],
  },
};
const chart = (result: unknown) => JSON.stringify({ chart: { result: [result], error: null } });

type Init = NonNullable<Parameters<typeof create<typeof PClientSchema>>[1]>;
type Security = NonNullable<Init['securities']>[number];
const security = (init: Partial<Security> = {}) => ({
  uuid: 'san',
  name: 'Santander',
  currencyCode: 'EUR',
  tickerSymbol: 'SAN.MC',
  feed: 'YAHOO',
  prices: [{ date: BigInt(day('2026-12-21')), close: 1_000_000_000n }],
  ...init,
});
const client = (...securities: ReturnType<typeof security>[]) =>
  create(PClientSchema, { baseCurrency: 'EUR', securities: securities as Security[] });

describe('quoteRequests', () => {
  const symbols = (...securities: ReturnType<typeof security>[]) =>
    quoteRequests(client(...securities), TODAY).map(({ symbol }) => symbol);

  it('asks for the securities that take their prices from Yahoo', () => {
    expect(
      symbols(
        security(),
        security({ tickerSymbol: 'OTHER', feed: 'PORTFOLIO-REPORT' }),
        security({ tickerSymbol: 'NONE', feed: undefined }),
        security({ tickerSymbol: '' }),
      ),
    ).toEqual(['SAN.MC']);
  });

  it('leaves out the retired ones, unless they are still held', () => {
    const file = client(
      security({ uuid: 'held', tickerSymbol: 'HELD', isRetired: true }),
      security({ uuid: 'sold', tickerSymbol: 'SOLD', isRetired: true }),
    );
    const trade = (uuid: string, type: Type, date: string) =>
      ({ type, portfolio: 'p', security: uuid, shares: 1n, date: timestampFromDate(new Date(date)) });
    file.transactions = create(PClientSchema, {
      transactions: [
        trade('held', Type.PURCHASE, '2026-01-02'),
        trade('sold', Type.PURCHASE, '2026-01-02'),
        trade('sold', Type.SALE, '2026-02-02'),
      ],
    }).transactions;
    expect(quoteRequests(file, TODAY).map(({ symbol }) => symbol)).toEqual(['HELD']);
  });

  // the periods in which the desktop asks for them
  it.each([
    [0, '1mo'], [24, '1mo'], [25, '3mo'], [74, '3mo'], [75, '6mo'], [150, '1y'], [300, '2y'], [600, '5y'],
    [1500, '10y'], [3000, '20y'], [6000, '30y'],
  ])('after %i days without prices asks for %s', (days, range) => {
    const prices = [{ date: BigInt(TODAY - days), close: 1n }];
    expect(quoteRequests(client(security({ prices })), TODAY)[0]!.range).toBe(range);
  });

  it('asks for everything when there is no price', () => {
    expect(quoteRequests(client(security({ prices: [] })), TODAY)[0]!.range).toBe('30y');
  });
});

describe('parseChart', () => {
  it('reads the closing prices, rounded like the desktop, and the latest one', () => {
    expect(parseChart(chart(SANTANDER), 'EUR', TODAY)).toEqual({
      prices: [
        { day: day('2026-12-18'), value: 1_025_200_000n },
        { day: day('2026-12-21'), value: 1_043_000_000n },
        { day: day('2026-12-22'), value: 1_054_000_000n },
        { day: day('2026-12-23'), value: 1_063_400_000n },
        { day: day('2026-12-24'), value: 1_074_000_000n },
      ],
      latest: { day: day('2026-12-24'), value: 1_074_000_000n },
    });
  });

  it('takes the day of the exchange, not the one in UTC', () => {
    // 2026-12-23T23:00Z is already the 24th in Tokyo
    const time = Date.parse('2026-12-23T23:00Z') / 1000;
    const tokyo = {
      meta: { currency: 'JPY', regularMarketTime: time, exchangeTimezoneName: 'Asia/Tokyo', regularMarketPrice: 100 },
      timestamp: [time],
      indicators: { quote: [{ close: [100] }] },
    };
    const { prices, latest } = parseChart(chart(tokyo), 'JPY', TODAY)!;
    expect([prices[0]!.day, latest!.day]).toEqual([day('2026-12-24'), day('2026-12-24')]);
  });

  it('skips the days without a price and those yet to come', () => {
    const { timestamp, meta } = SANTANDER;
    const gaps = { meta, timestamp, indicators: { quote: [{ close: [null, 10, 0, 11, 12] }] } };
    const { prices, latest } = parseChart(chart(gaps), 'EUR', day('2026-12-23'))!;
    expect(prices.map((price) => price.day)).toEqual([day('2026-12-21'), day('2026-12-23')]);
    expect(latest).toBeUndefined();
  });

  it.each([
    ['GBp', 'GBP', 1.2705],
    ['GBP', 'GBX', 12705],
    ['GBp', 'GBX', 127.05],
  ])('turns a price in %s into %s', (quoted, own, expected) => {
    const london = {
      meta: { currency: quoted, regularMarketTime: 1798116488, exchangeTimezoneName: 'Europe/London', regularMarketPrice: 127.05 },
      timestamp: [1798099200],
      indicators: { quote: [{ close: [127.05000305175781] }] },
    };
    const value = BigInt(Math.round(expected * 1e8));
    const { prices, latest } = parseChart(chart(london), own, TODAY)!;
    expect([prices[0]!.value, latest!.value]).toEqual([value, value]);
  });

  it.each([
    ['nothing', null],
    ['no JSON', '<html>'],
    ['an unknown symbol', '{"chart":{"result":null,"error":{"code":"Not Found"}}}'],
    ['no price at all', chart({ meta: SANTANDER.meta, indicators: { quote: [{}] } })],
  ])('has no quotes in %s', (_, text) => expect(parseChart(text, 'EUR', day('2026-12-01'))).toBeUndefined());
});

describe('withQuotes', () => {
  const quotes = (latest = '2026-12-24') =>
    new Map([
      [
        'san',
        {
          prices: [
            { day: day('2026-12-18'), value: 1n },
            { day: day('2026-12-21'), value: 2n },
            { day: day('2026-12-22'), value: 3n },
          ],
          latest: { day: day(latest), value: 4n },
        },
      ],
    ]);
  const own = [
    { date: BigInt(day('2026-12-17')), close: 100n },
    { date: BigInt(day('2026-12-18')), close: 200n },
    { date: BigInt(day('2026-12-21')), close: 300n },
  ];

  it('adds the missing days and replaces only the last one, which may not have been a closing price', () => {
    const [priced] = withQuotes(client(security({ prices: own })), quotes()).securities;
    expect(historicPrices(priced!)).toEqual([
      { day: day('2026-12-17'), value: 100n },
      { day: day('2026-12-18'), value: 200n },
      { day: day('2026-12-21'), value: 2n },
      { day: day('2026-12-22'), value: 3n },
    ]);
    expect(priceCursor(priced!)(TODAY)).toEqual({ day: TODAY, value: 4n });
  });

  it('leaves the file as it was, and the other securities untouched', () => {
    const file = client(security({ prices: own }), security({ uuid: 'other' }));
    const priced = withQuotes(file, quotes());
    expect(file.securities[0]!.prices).toHaveLength(3);
    expect(file.securities[0]!.latest).toBeUndefined();
    expect(priced.securities[1]).toBe(file.securities[1]);
  });

  it.each([
    ['a newer latest price of the file', { latest: { date: BigInt(TODAY), close: 9n } }, '2026-12-23'],
    ['the latest price of another source', { latestFeed: 'MANUAL', latest: { date: BigInt(day('2026-12-22')), close: 9n } }, '2026-12-24'],
  ])('keeps %s', (_, init, latest) => {
    expect(withQuotes(client(security(init)), quotes(latest)).securities[0]!.latest!.close).toBe(9n);
  });
});
