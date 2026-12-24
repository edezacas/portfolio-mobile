import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { PSecuritySchema } from '../format/client_pb';
import { lastPriceDay, marketValue, priceCursor } from './prices';

const security = (prices: [number, number][], latest?: [number, number]) =>
  create(PSecuritySchema, {
    prices: prices.map(([date, close]) => ({ date: BigInt(date), close: BigInt(close) })),
    latest: latest && { date: BigInt(latest[0]), close: BigInt(latest[1]) },
  });

const at = (subject: ReturnType<typeof security>, day: number) => priceCursor(subject)(day);

describe('day of the last price', () => {
  it('is the newest of the history and `latest` up to the day', () => {
    expect(lastPriceDay(security([[20, 200], [10, 100]]), 99)).toBe(20);
    expect(lastPriceDay(security([[10, 100], [20, 200]], [25, 250]), 25)).toBe(25);
    expect(lastPriceDay(security([[10, 100], [20, 200]], [25, 250]), 24)).toBe(20);
    expect(lastPriceDay(security([[10, 100], [30, 300]], [20, 250]), 29)).toBe(20);
    expect(lastPriceDay(security([], [25, 250]), 30)).toBe(25);
    expect(lastPriceDay(security([[10, 100]]), 9)).toBeUndefined();
  });
});

describe('price of a day', () => {
  const unordered = security([[20, 200], [10, 100], [30, 300]]);

  it('is the latest historic price on or before the day, the first one before it', () => {
    expect(at(unordered, 5)).toEqual({ value: 100n, day: 10 });
    expect(at(unordered, 20)).toEqual({ value: 200n, day: 20 });
    expect(at(unordered, 29)).toEqual({ value: 200n, day: 20 });
    expect(at(unordered, 99)).toEqual({ value: 300n, day: 30 });
  });

  it('can be asked for an earlier day after a later one', () => {
    const cursor = priceCursor(unordered);
    expect(cursor(30).value).toBe(300n);
    expect(cursor(10).value).toBe(100n);
  });

  it('is `latest` from its date on, unless it is older than the history', () => {
    const newer = security([[10, 100], [20, 200]], [25, 250]);
    expect(at(newer, 24)).toEqual({ value: 200n, day: 20 });
    expect(at(newer, 25)).toEqual({ value: 250n, day: 25 });
    expect(at(security([[10, 100]], [10, 111]), 10).value).toBe(111n);
    expect(at(security([[10, 100], [30, 300]], [20, 250]), 99).value).toBe(300n);
  });

  it('is `latest` without history, and 0 without anything', () => {
    expect(at(security([], [25, 250]), 1)).toEqual({ value: 250n, day: 25 });
    expect(at(security([]), 7)).toEqual({ value: 0n, day: 7 });
  });
});

describe('market value', () => {
  it('rounds to 10 significant digits and then to cents', () => {
    // 1 share at 123456789.05: eleven digits, the last one a tie
    expect(marketValue(100_000_000n, 12_345_678_905_000_000n)).toBe(12_345_678_910n);
    // 499.99999999 shares at 0.00001 are 0.49999999999 cents: 10 digits make it 0.5 cents
    expect(marketValue(49_999_999_999n, 1000n)).toBe(1n);
    expect(marketValue(100_000_000n, 500_000n)).toBe(1n);
    expect(marketValue(100_000_000n, 499_999n)).toBe(0n);
    expect(marketValue(-100_000_000n, 500_000n)).toBe(-1n);
  });
});
