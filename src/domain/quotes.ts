import { create } from '@bufbuild/protobuf';
import {
  PFullHistoricalPriceSchema,
  PHistoricalPriceSchema,
  type PClient,
  type PSecurity,
} from '../format/client_pb';
import { shareEntries } from './holdings';
import { historicPrices, type Price } from './prices';

/** The identifier of Yahoo Finance among the desktop's sources of prices. */
const YAHOO = 'YAHOO';

/** The periods in which the desktop asks for prices, each for when fewer days than these are missing. */
const RANGES: [number, string][] = [
  [25, '1mo'],
  [75, '3mo'],
  [150, '6mo'],
  [300, '1y'],
  [600, '2y'],
  [1500, '5y'],
  [3000, '10y'],
  [6000, '20y'],
  [Infinity, '30y'],
];

export interface QuoteRequest {
  uuid: string;
  name: string;
  currency: string | undefined;
  symbol: string;
  range: string;
}

export interface Quotes {
  /** one a day, ascending */
  prices: Price[];
  latest?: Price;
}

/** What to ask Yahoo for: the securities of the file that take their prices from there and are held or not retired. */
export function quoteRequests(client: PClient, today: number): QuoteRequest[] {
  const shares = new Map<string, bigint>();
  for (const entry of shareEntries(client)) {
    shares.set(entry.security, (shares.get(entry.security) ?? 0n) + entry.shares);
  }
  return client.securities.flatMap((security) => {
    const { uuid, name, currencyCode: currency, tickerSymbol: symbol, feed, isRetired } = security;
    if (feed !== YAHOO || !symbol || (isRetired && !shares.get(uuid))) return [];
    const missing = today - (historicPrices(security).at(-1)?.day ?? -Infinity);
    return [{ uuid, name, currency, symbol, range: RANGES.find(([days]) => missing < days)?.[1] ?? '30y' }];
  });
}

/** Reads an answer of Yahoo as the desktop does. Undefined without any price up to `today`. */
export function parseChart(text: string | null, currency: string | undefined, today: number): Quotes | undefined {
  try {
    const { meta, timestamp = [], indicators } = JSON.parse(text!).chart.result[0];
    const closes: (number | null)[] = indicators.quote[0].close ?? [];
    const days = new Map<number, Price>();
    const add = (to: Map<number, Price>, seconds: number, price: number | null | undefined) => {
      const day = localDay(seconds, meta.exchangeTimezoneName);
      if (price && price > 0 && day <= today) to.set(day, { day, value: inCurrency(price, meta.currency, currency) });
    };
    // the desktop drops what single precision adds to the closing prices, but not to the latest one, which has none
    closes.forEach((close, index) => add(days, timestamp[index], close && Math.round(close * 1e4) / 1e4));
    const last = new Map<number, Price>();
    add(last, meta.regularMarketTime, meta.regularMarketPrice);

    const [latest] = last.values();
    const prices = [...days.values()].sort((a, b) => a.day - b.day);
    return prices.length || latest ? { prices, latest } : undefined;
  } catch {
    // an error, or an answer in another form
    return undefined;
  }
}

/** The epoch day at the exchange. */
function localDay(seconds: number, timeZone: string): number {
  // the Canadian format is the ISO one
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return Date.parse(date.format(seconds * 1000)) / 86_400_000;
}

/** x1e8. London quotes in pence, whatever the currency of the security. */
function inCurrency(price: number, quoted: string, currency: string | undefined): bigint {
  const value = BigInt(Math.round(price * 1e8));
  if (quoted === 'GBP' && currency === 'GBX') return value * 100n;
  if (quoted === 'GBp' && currency === 'GBP') return value / 100n;
  return value;
}

/**
 * A copy of the file with the quotes of each security, by uuid. Like in the desktop, they fill the missing days and
 * replace only the last one, whose price may be from before the exchange closed.
 */
export function withQuotes(client: PClient, quotes: ReadonlyMap<string, Quotes>): PClient {
  if (quotes.size === 0) return client;
  return {
    ...client,
    securities: client.securities.map((security) => {
      const own = quotes.get(security.uuid);
      return own ? { ...security, prices: merged(security, own.prices), latest: newest(security, own.latest) } : security;
    }),
  };
}

function merged(security: PSecurity, quotes: Price[]) {
  const days = new Map(historicPrices(security).map((price) => [price.day, price]));
  const last = Math.max(...days.keys());
  for (const quote of quotes) {
    if (!days.get(quote.day)?.value || quote.day === last) days.set(quote.day, quote);
  }
  return [...days.values()]
    .sort((a, b) => a.day - b.day)
    .map(({ day, value }) => create(PHistoricalPriceSchema, { date: BigInt(day), close: value }));
}

function newest({ latest, latestFeed }: PSecurity, quote: Price | undefined) {
  const fromElsewhere = latestFeed && latestFeed !== YAHOO;
  if (!quote || fromElsewhere || (latest && Number(latest.date) > quote.day)) return latest;
  return create(PFullHistoricalPriceSchema, { date: BigInt(quote.day), close: quote.value });
}
